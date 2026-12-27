// No test-only extension permissions. Serve both pages in memory and block external resolution.
import { chromium, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { companionArchive } from '../../scripts/companion-archive';
import { extensionOrigin, version } from '../../src/server/browser-channel';

for (const protocol of ['http:', 'https:']) await checkPackage(protocol);

async function checkPackage(protocol: string) {
  const origin = protocol + '//axon.test:8443';
  const dir = await mkdtemp(join(tmpdir(), 'axon-offline-'));
  try {
    const archive = unzipSync(await companionArchive(origin));
    const manifest = JSON.parse(new TextDecoder().decode(archive['manifest.json']));
    expect(manifest.homepage_url).toBe(origin + '/');
    expect(manifest.host_permissions).toEqual([protocol + '//axon.test/*']);
    for (const script of manifest.content_scripts) expect(script.matches).toEqual(manifest.host_permissions);
    expect(manifest.web_accessible_resources).toEqual([{resources:['control.html'], matches:manifest.host_permissions}]);
    expect(manifest.content_security_policy.extension_pages).toContain('frame-src ' + origin);
    expect(manifest.content_security_policy.extension_pages).toContain("frame-ancestors 'self' " + origin);
    expect(new TextDecoder().decode(archive['sidepanel.html'])).toContain('src="' + origin + '/browser-companion"');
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
      await page.route(/^https?:\/\/axon\.test:/, route => route.fulfill({contentType:'text/html',body:'<main>Axon</main>'}));
      async function ping(site: string) {
        await page.goto(site);
        return page.evaluate(({id, sessionId}) => new Promise(resolve => {
          window.addEventListener('message', event => {
            if (event.data?.type === 'axon-browser-response' && event.data.id === id) resolve(event.data);
          });
          window.postMessage({type:'axon-browser-request', action:'ping', id, viewId:'a'.repeat(48),
            sessionId},location.origin);
          setTimeout(() => resolve(null),1500);
        }), {id:randomUUID(), sessionId:randomUUID()});
      }
      expect(await ping(origin)).toMatchObject({status:'ok',version,capabilities:{connect:true,read:true,act:true}});
      expect(await ping(protocol + '//axon.test:8444')).toBeNull();
      expect(await ping((protocol === 'https:' ? 'http:' : 'https:') + '//axon.test:8443')).toBeNull();
      console.log(protocol, 'PASS: offline ZIP loaded unchanged, pinned extension ID, version, capabilities and wrong-port and wrong-protocol denial');

      // Close the panel before the new workbench can acknowledge the handoff.
      const panel = await context.newPage();
      const sessionId = randomUUID();
      const destination = origin + '/?session=' + sessionId;
      await context.route(origin + '/browser-companion', route => route.fulfill({
        contentType: 'text/html', body: `<button onclick="parent.postMessage({type:'axon-expand',id:'test',
          sessionId:'${sessionId}',workspaceId:'demo',viewId:'view',draft:'handoff'},'${extensionOrigin}')">Expand</button>`,
      }));
      await panel.goto(extensionOrigin + '/sidepanel.html');
      const opened = context.waitForEvent('page', {timeout:10000});
      await panel.frameLocator('iframe').first().getByText('Expand').click({timeout:5000});
      const workbench = await opened;
      await panel.close();
      // Chrome can start the tabs.create navigation before Playwright attaches.
      // Serve the same URL in memory on the next navigation.
      await workbench.route(url => url.href === destination, async route => {
        await route.fulfill({contentType:'text/html',body:`<main></main><script>
          addEventListener('message', ({data}) => {
            if (data.type !== 'axon-handoff') return;
            document.querySelector('main').textContent = data.draft || '';
            window.postMessage({type:'axon-handoff-result',id:data.id,status:'ready'},location.origin);
          });
        </script>`});
      });
      await workbench.goto(destination);
      await expect(workbench.locator('main')).toHaveText('handoff', {timeout:10000});
      await expect.poll(() => workbench.evaluate(() => document.visibilityState)).toBe('visible');
      console.log(protocol, 'PASS: draft delivered after panel closed');
    } finally { await context.close(); }
  } finally { await rm(dir,{recursive:true,force:true}); }
}
