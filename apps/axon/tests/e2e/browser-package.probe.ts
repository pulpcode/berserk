// No test-only extension permissions. Serve both pages in memory and block external resolution.
import { chromium, expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { companionArchive } from '../../scripts/companion-archive';
import { extensionOrigin, version } from '../../src/server/browser-channel';

const origin = 'https://axon.test:8443';
const dir = await mkdtemp(join(tmpdir(), 'axon-offline-'));
try {
  const archive = unzipSync(await companionArchive(origin));
  for (const [name, file] of Object.entries(archive)) {
    expect(name).toMatch(/^[a-z0-9.-]+$/i);
    await writeFile(join(dir, name), file);
  }
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir,
      '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:1'],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker',{timeout:8000});
    expect(worker.url()).toBe(extensionOrigin + '/background.js');
    const page = context.pages()[0];
    await page.route('https://axon.test*/**', route => route.fulfill({contentType:'text/html',body:'<main>Axon</main>'}));
    async function ping(site: string) {
      await page.goto(site);
      return page.evaluate(() => new Promise(resolve => {
        const id = crypto.randomUUID();
        window.addEventListener('message', event => {
          if (event.data?.type === 'axon-browser-response' && event.data.id === id) resolve(event.data);
        });
        window.postMessage({type:'axon-browser-request', action:'ping', id, viewId:'a'.repeat(48),
          sessionId:crypto.randomUUID()},location.origin);
        setTimeout(() => resolve(null),1500);
      }));
    }
    expect(await ping(origin)).toMatchObject({status:'ok',version,capabilities:{connect:true,read:true,act:true}});
    expect(await ping('https://axon.test:8444')).toBeNull();
    console.log('PASS: offline ZIP loaded unchanged, pinned extension ID, version, capabilities and wrong-port denial');
  } finally { await context.close(); }
} finally { await rm(dir,{recursive:true,force:true}); }
