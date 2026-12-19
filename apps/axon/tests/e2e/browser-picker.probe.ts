// Standalone T2 probe with synthetic pages. No external sites or personal Chrome profile.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

async function fixture() {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url === '/api/auth/session'
        ? { viewId: 'a'.repeat(48), identity: { seatName: '测试' } }
        : { id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', title: '选页测试' }));
      return;
    }
    const titles: Record<string, string> = { '/': 'Axon', '/private': 'PRIVATE-UNSELECTED', '/water': '南桥水情' };
    const title = titles[req.url!.split('?')[0]] || '新页面';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<title>${title}</title>
      <textarea>保留草稿</textarea><button data-axon-select-page>@网页</button>
      <output></output><script>
        const id = crypto.randomUUID();
        document.querySelector('button').onclick = () => window.postMessage({
          type: 'axon-browser-request', action: 'pick', viewId: 'a'.repeat(48),
          sessionId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', id
        }, location.origin);
        window.addEventListener('message', ({ data }) => {
          if (data.type !== 'axon-browser-response' || data.id !== id) return;
          const {status, title, domain} = data;
          document.querySelector('output').textContent = JSON.stringify({status, title, domain});
        });
      </script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port };
}

const folder = await mkdtemp(join(tmpdir(), 'axon-picker-'));
const { server, origin } = await fixture();
const other = await fixture();
try {
  await cp('extension', folder, { recursive: true });
  const file = join(folder, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.homepage_url = origin + '/';
  await writeFile(file, JSON.stringify(manifest));
  const launch = () => chromium.launchPersistentContext('', { channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + folder, '--load-extension=' + folder] });
  const ungranted = await launch();
  try {
    const page = ungranted.pages()[0];
    await page.goto(origin);
    const next = ungranted.waitForEvent('page', { timeout: 5000 });
    await page.getByText('@网页').click();
    const picker = await next;
    await expect(picker.getByText('允许查看标签页列表')).toBeVisible();
    await expect(picker.locator('#options')).toBeEmpty();
    await picker.getByText('取消').click();
    await expect(page.locator('output')).toHaveText('{"status":"cancelled"}');
  } finally {
    await ungranted.close();
  }
  // Headless test profile grants the optional tabs permission at install time.
  manifest.permissions.push('tabs');
  delete manifest.optional_permissions;
  await writeFile(file, JSON.stringify(manifest));
  const context = await launch();
  try {
    const work = context.pages()[0];
    const target = await context.newPage();
    await target.goto(other.origin + '/water?token=PRIVATE-QUERY');
    const hidden = await context.newPage();
    await hidden.goto(other.origin + '/private');
    const duplicate = await context.newPage();
    await duplicate.goto(other.origin + '/water');
    await work.goto(origin);
    const output = work.locator('output');
    const open = async () => {
      await work.bringToFront();
      const next = context.waitForEvent('page', { timeout: 5000 });
      await work.getByText('@网页').click();
      const popup = await next;
      await expect(popup.getByRole('button', { name: /南桥水情/ })).toHaveCount(2);
      await expect(popup.getByText('PRIVATE-UNSELECTED')).toBeVisible();
      return popup;
    };
    let picker = await open();
    await picker.getByText('取消').click();
    await expect(output).toHaveText('{"status":"cancelled"}');
    picker = await open();
    await picker.getByRole('searchbox').fill('南桥');
    await expect(picker.getByText('PRIVATE-UNSELECTED')).toHaveCount(0);
    await picker.getByRole('button', { name: /南桥水情/ }).first().click();
    await picker.getByText('确认选择').click();
    await expect(output).toHaveText(JSON.stringify({ status: 'ok', title: '南桥水情', domain: new URL(other.origin).host }));
    await expect(work.locator('textarea')).toHaveValue('保留草稿');
    picker = await open();
    await picker.getByRole('button', { name: /南桥水情/ }).first().click();
    await target.goto(other.origin + '/changed');
    await picker.getByText('确认选择').click();
    await expect(picker.getByRole('status')).toContainText('重新选择');
    await picker.close();
    await expect(output).toHaveText('{"status":"cancelled"}');
    await hidden.evaluate(() => { document.title = '报告 https://water.example/?token=PRIVATE'; });
    await work.bringToFront();
    const next = context.waitForEvent('page', { timeout: 5000 });
    await work.getByText('@网页').click();
    const redact = await next;
    await redact.getByRole('button', { name: /报告/ }).click();
    await redact.getByText('确认选择').click();
    await expect(output).toHaveText(JSON.stringify({ status: 'ok', title: '报告 [链接]', domain: new URL(other.origin).host }));
    await work.goto(other.origin);
    await work.bringToFront();
    const unexpected = context.waitForEvent('page', { timeout: 1000 });
    await work.getByText('@网页').click();
    await expect(unexpected).rejects.toThrow(/Timeout/);
    await expect(output).toBeEmpty();
    console.log('PASS: local selection, cancellation, duplicate titles, source isolation and navigation');
  } finally {
    await context.close();
  }
} finally {
  server.close();
  other.server.close();
  await rm(folder, { recursive: true, force: true });
}
