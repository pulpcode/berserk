import { expect, test } from 'vitest';
import { loadServerConfig } from '../../src/server/config.js';
import { RequestError } from '../../src/contracts/errors.js';
import type { SandboxEgressCheckInput } from '../../src/execution/sandbox-network-proxy.js';
import { evaluateHumanTakeoverEgress, humanNetworkSummary } from '../../src/execution/managed-browser-docker.js';
import { navigationFailure } from '../../src/session/managed-browser-adapter.js';

function scope(policy = '', domains = '', targets = '', extra: NodeJS.ProcessEnv = {}) {
  const config = loadServerConfig({
    LAB_AUTH_MODE: 'test',
    LAB_LISTEN_HOST: '127.0.0.1',
    LAB_MANAGED_BROWSER_HUMAN_NETWORK_POLICY: policy,
    LAB_MANAGED_BROWSER_HUMAN_ALLOWED_DOMAINS: domains,
    LAB_MANAGED_BROWSER_HUMAN_ALLOW_PRIVATE_TARGETS: targets,
    ...extra,
  });
  const global = config.sandboxNetwork!;
  const human = config.managedBrowser?.humanNetwork;
  const check = (host: string, input: Partial<SandboxEgressCheckInput> = {}) => evaluateHumanTakeoverEgress({
    exec: { toolCallId: 'call', parameters: {} }, host, protocol: 'https', port: 443, method: 'CONNECT',
    targetKind: 'public', ...input,
  }, global, human);
  return { global, human, check, summary: humanNetworkSummary(global, human) };
}

test('空白部署变量继承原策略，显式人工公网权限不影响共享配置', () => {
  const legacy = scope('  ', ' ', ' ');
  expect(legacy.human).toBeUndefined();
  expect(legacy.check('www.example.com').allowed).toBe(false);
  const open = scope('allow_public');
  expect(open.global).toEqual(legacy.global);
  expect(open.global.policy).toBe('ask_unknown');
  expect(open.check('www.example.com').allowed).toBe(true);
  expect(open.summary).toEqual({ publicAccess: 'allow_public', privateAccess: 'disabled', assistantAccess: 'approval' });
  expect(scope('disabled', '', '', { LAB_SANDBOX_NETWORK_POLICY: 'allow_public' }).check('www.example.com').allowed).toBe(false);
  const off = scope('allow_public', '', '', { LAB_SANDBOX_NETWORK_ENABLED: 'false' });
  expect(off.check('www.example.com').allowed).toBe(false);
  expect(off.summary).toEqual({ publicAccess: 'disabled', privateAccess: 'disabled', assistantAccess: 'disabled' });
});

test.each([
  ['bad', '', '', 'NETWORK_POLICY'],
  ['', 'site.example.com', '', 'NETWORK_POLICY'],
  ['allow_public', 'site.example.com', '', 'ALLOWED_DOMAINS'],
  ['allowlist_only', 'not a site', '', 'ALLOWED_DOMAINS'],
  ['disabled', '', '10.0.0.1', 'ALLOW_PRIVATE_TARGETS'],
  ['allowlist_only', '', 'https://bad/path', 'ALLOW_PRIVATE_TARGETS'],
])('拒绝歧义或无效人工策略 %s %s %s', (mode, domains, targets, key) => {
  expect(() => scope(mode, domains, targets)).toThrow('LAB_MANAGED_BROWSER_HUMAN_' + key);
});

test('人工名单独立匹配，禁止域名、硬拒绝和裸 IP 始终优先', () => {
  const env = { LAB_SANDBOX_NETWORK_POLICY: 'allow_public', LAB_SANDBOX_BLOCKED_DOMAINS: 'blocked.example.com' };
  const { check, summary } = scope('allowlist_only', '*.example.com', '', env);
  expect(check('cdn.example.com').allowed).toBe(true);
  expect(check('example.com').allowed).toBe(false);
  expect(check('blocked.example.com').allowed).toBe(false);
  expect(check('cdn.example.com', { denyRule: { ruleId: 'network.blocked_port', reason: 'blocked' } }).allowed).toBe(false);
  expect(check('other.test', { allowRule: { ruleId: 'network.allowed_domain', reason: 'global' } }).allowed).toBe(false);
  expect(scope('allowlist_only', '', '', env).check('cdn.example.com').allowed).toBe(false);
  expect(scope('allow_public').check('8.8.8.8').allowed).toBe(false);
  expect(scope('allow_public').check('localhost').allowed).toBe(false);
  expect(summary.publicAccess).toBe('allowlist_only');
  expect(JSON.stringify(summary)).not.toContain('example');
});

test('私网须同时符合部署准入和人工清单，逐地址、协议与端口检查', () => {
  const env = { LAB_SANDBOX_PRIVATE_NETWORK_POLICY: 'ask', LAB_SANDBOX_ALLOW_PRIVATE_TARGETS: '10.1.0.0/16' };
  const target = 'https://ops.internal:8443';
  const input = { targetKind: 'private' as const, port: 8443, resolvedAddresses: ['10.1.2.3'] };
  const { check, summary } = scope('allow_public', '', target, env);
  expect(summary.privateAccess).toBe('restricted');
  expect(check('ops.internal', input).allowed).toBe(true);
  expect(check('ops.internal', { ...input, port: 443 }).allowed).toBe(false);
  expect(check('ops.internal', { ...input, protocol: 'http' }).allowed).toBe(false);
  expect(check('ops.internal', { ...input, resolvedAddresses: ['10.1.2.3', '10.2.2.3'] }).allowed).toBe(false);
  expect(scope('allow_public', '', target).check('ops.internal', input).allowed).toBe(false);
  expect(scope('allow_public', '', '', env).check('ops.internal', input).allowed).toBe(false);
  expect(scope('allowlist_only', '', target, { LAB_SANDBOX_PRIVATE_NETWORK_POLICY: 'ask' }).check('ops.internal', input).allowed).toBe(true);
  expect(scope('', '', '', env).check('ops.internal', input).allowed).toBe(true);
});

test('代理失败需要明确证据才能归为策略拒绝，错误不带原始路径', () => {
  const denied = new RequestError('FORBIDDEN', 'blocked', 403);
  expect(navigationFailure('net::ERR_TUNNEL_CONNECTION_FAILED', denied)).toBe(denied);
  expect(navigationFailure('net::ERR_TUNNEL_CONNECTION_FAILED').statusCode).toBe(502);
  expect(navigationFailure('net::ERR_PROXY_CONNECTION_FAILED', denied).code).toBe('BROWSER_PROXY_FAILED');
  expect(navigationFailure('ERR_NAME_NOT_RESOLVED').code).toBe('BROWSER_DNS_FAILED');
  expect(navigationFailure('Navigation timeout of 25000 ms exceeded').statusCode).toBe(504);
  expect(navigationFailure('failed https://example.com/?secret').message).not.toContain('secret');
});
