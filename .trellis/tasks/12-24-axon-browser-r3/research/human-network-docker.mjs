// Run via stdin in the Axon app working directory with node --import tsx --input-type=module.
// Synthetic actors, ephemeral test origins, real sibling containers and proxy. No model/API calls.
import './src/server/bootstrap-env.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { loadServerConfig } from './src/server/config.ts';
import { managedSandboxReleaseEnv } from './src/server/sandbox-release.ts';
import { ApprovalEngine, SessionApprovalStore } from './src/pi/approval-engine.ts';
import { BrowserRead } from './src/pi/browser-read.ts';
import { BrowserSnapshot } from './src/pi/browser-snapshot.ts';
import { ManagedBrowserManager } from './src/session/managed-browser-manager.ts';
import { DockerExecutionService } from './src/execution/docker.ts';
import { SandboxEgressProxy } from './src/execution/sandbox-network-proxy.ts';
import { sandboxAddressKind } from './src/execution/sandbox-private-network.ts';

const cfg = loadServerConfig(managedSandboxReleaseEnv());
assert.equal(cfg.managedBrowser.humanNetwork.policy, 'allow_public');
assert.equal(cfg.sandboxNetwork.policy, 'ask_unknown');
assert.equal(cfg.sandboxNetwork.privatePolicy, 'deny');
const ip = Object.values(networkInterfaces()).flat().find(i => i.family === 'IPv4' && sandboxAddressKind(i.address) === 'private')?.address;
assert(ip);
const root = await mkdtemp(join(cfg.dataDir, 'tmp', 'human-net-qa-'));
const site = createServer((req, res) => {
  if (req.url === '/redirect') return res.writeHead(302, { Location: '/page' }).end();
  const blocked = req.url === '/site403';
  res.writeHead(blocked ? 403 : 200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end(blocked ? '<title>Origin 403</title>' : '<title>QA page</title><img src="https://missing.qa.test/file.png">');
});
const instanceId = randomUUID();
const sessionId = randomUUID();
const owner = [sessionId, 'qa-user', 'qa-seat'];
const approvals = [];
const auth = toolName => {
  const engine = new ApprovalEngine({ mode: 'auto', store: new SessionApprovalStore(), authorize() {},
    reviewer: { async review(item) {
      const {host} = item.action.payload;
      approvals.push(toolName + ' ' + host);
      return { ...item, status: host === 'site.qa.test' ? 'approved' : 'rejected', approvedScope: 'session', resolvedAt: new Date().toISOString() };
    } },
  });
  return (input, signal) => engine.evaluateNetworkEgress({ ...input, toolName, toolCallId: input.exec.toolCallId, parameters: {} },
    { workspaceId: 'qa', sessionId, requestId: 'qa', seatId: owner[2], origin: { kind: 'main' }, authorize() {}, record() {} }, signal);
};
let manager, proxy, execution, sandbox;
try {
  await new Promise(resolve => site.listen(0, ip, resolve));
  const fixture = 'http://site.qa.test:' + site.address().port;
  // Only this isolated test process may reach its temporary fixture. No deployed config is modified.
  const net = { ...cfg.sandboxNetwork, privatePolicy: 'ask', allowPrivateTargets: [fixture] };
  const resolveDns = async host => {
    if (host === 'site.qa.test') return [{ address: ip, family: 4 }];
    if (host === 'www.baidu.com') return (await import('node:dns/promises')).lookup(host, { all: true, verbatim: true });
    throw new Error('fixture DNS failure');
  };
  manager = new ManagedBrowserManager({ instanceId, dataDir: root, sandboxNetwork: net, resolveDns,
    config: { ...cfg.managedBrowser, humanNetwork: { ...cfg.managedBrowser.humanNetwork, allowPrivateTargets: [fixture] } } });
  assert.equal((await manager.initialize()).available, true);
  const state = await manager.ensureInstance({ sessionId, actorUserId: owner[1], seatId: owner[2], workspaceId: 'qa' });
  const docker = (...args) => execFileSync('docker', args, {encoding:'utf8'}).trim();
  const name = docker('ps','--filter','name='+state.browserId,'--format','{{.Names}}');
  assert.equal(docker('inspect','-f','{{.HostConfig.NetworkMode}}',name), 'none');
  const notices = [];
  await manager.attachLiveViewClient(...owner, {connectionId: 'qa', sendBinary(){return true;}, close(){},
    sendJson(m) { if (m.type === 'notice') notices.push(m); } });
  const browser = manager.getAdapter(...owner);
  await browser.takeover();
  assert.equal((await browser.humanNavigate('goto',fixture+'/redirect')).title,'QA page');
  await new Promise(r=>setTimeout(r,400));
  assert(notices.some(n=>n.message.includes('missing.qa.test')));
  assert.equal((await browser.humanNavigate('goto',fixture+'/site403')).title,'Origin 403');
  assert.equal((await browser.humanNavigate('reload')).title,'Origin 403');
  assert.equal((await browser.humanNavigate('back')).title,'QA page');
  assert.equal((await browser.humanNavigate('forward')).title,'Origin 403');
  console.log('PASS isolated HTTP fixture: redirect, resource DNS, origin 403, reload, back, forward');
  await browser.handback(true);
  assert.equal(manager.activeProxyExecutionCount(),0);
  const ac = new AbortController();
  const detach = manager.attachAgentTurn(...owner, {requestId:'qa',turnEpoch:browser.currentEpoch, browserRead:new BrowserRead('qa',ac.signal),
    browserSnapshot:new BrowserSnapshot(ac.signal,'managed'),signal:ac.signal,abortTurn:()=>ac.abort()}, {authorize:auth('browser_open')});
  try {
    assert.equal((await browser.agentNavigate(fixture+'/page')).title,'QA page');
    assert(approvals.includes('browser_open site.qa.test'));
  } finally { detach(); ac.abort(); }
  console.log('PASS handback: agent requested its own network approval');
  await browser.takeover();
  const publicSite = 'https://www.baidu.com';
  const page = await browser.humanNavigate('goto', publicSite);
  assert.equal(new URL(page.url).origin, publicSite);
  assert(page.title.includes('百度'));
  assert(!approvals.includes('browser_open www.baidu.com'));
  await browser.handback(true);
  const turn = new AbortController();
  const stop = manager.attachAgentTurn(...owner, { requestId:'qa-public', turnEpoch:browser.currentEpoch,
    browserRead:new BrowserRead('qa-public',turn.signal),browserSnapshot:new BrowserSnapshot(turn.signal,'managed'),
    signal:turn.signal,abortTurn:()=>turn.abort() }, { authorize:auth('browser_open') });
  try {
    await assert.rejects(browser.agentNavigate(publicSite + '/?qa=' + randomUUID()));
    assert(approvals.includes('browser_open www.baidu.com'));
    console.log('PASS same public host: manual navigation succeeded, browser_open requested approval and respected rejection');
  } finally { stop(); turn.abort(); }
  await manager.close();
  manager = undefined;
  const workspaceDir = join(root,'files'), logsDir = join(root,'logs');
  await mkdir(workspaceDir); await mkdir(logsDir);
  proxy = await SandboxEgressProxy.start({ config:net, resolveDns, authorize:auth('bash') });
  execution = new DockerExecutionService({ ...cfg.execution, instanceId });
  assert.equal((await execution.initialize()).available, true);
  sandbox=execution.create({requestId:'net-qa',workspaceDir,logsDir,networkProxy:proxy});
  const token=sandbox.beginNetworkExecution({toolCallId:'qa',parameters:{}});
  let output='';
  try {
    const cmd = `python3 - <<'PY'
import urllib.request,urllib.error
assert b'QA page' in urllib.request.urlopen('${fixture}/page',timeout=10).read()
try:
    urllib.request.urlopen('https://www.baidu.com',timeout=10)
except urllib.error.URLError:
    print('sandbox-ok')
PY`;
    const result=await sandbox.exec(cmd, '/workspace',{execToken:token,timeout:25,onData:b=>{output+=b.toString();}});
    assert.equal(result.exitCode,0,output.slice(-300));
    assert(output.includes('sandbox-ok'));
    assert(approvals.includes('bash site.qa.test'));
    assert(approvals.includes('bash www.baidu.com'));
    console.log('PASS real Bash sandbox independently requested fixture and public domain approval', approvals);
  } finally { sandbox.endNetworkExecution(token); }
} finally {
  await manager?.close();
  await sandbox?.close();
  await execution?.close();
  await proxy?.close();
  site.close();
  await rm(root,{recursive:true,force:true});
  console.log('QA resources released');
}
