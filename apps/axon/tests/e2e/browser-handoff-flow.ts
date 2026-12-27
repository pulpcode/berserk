// npm run build && node --import tsx tests/e2e/browser-companion.probe.ts --handoff
// A real, headed Chrome side panel has a different sender from a sidepanel.html tab.
import { mkdir } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import puppeteer, { type Frame, type Page } from 'puppeteer-core';
import type { CapturedCall } from '../pi/fake-runtime';
import { mockSite } from './browser-read-flow';

async function visible(host: Frame | Page, selector: string) {
  const element = await host.waitForSelector(selector, { visible: true, timeout: 10000 });
  if (!element) throw Error('Missing ' + selector);
  return element;
}

async function send(host: Frame | Page, message: string) {
  await (await visible(host, 'textarea[aria-label="发送消息"]:enabled')).type(message);
  await (await visible(host, 'button[aria-label="发送消息"]:enabled')).click();
}

export async function checkHandoff({ extension, origin, password, sessionId, workspaceId, calls }: {
  extension: string; origin: string; password: string; sessionId: string; workspaceId: string; calls: CapturedCall[];
}) {
  const browser = await puppeteer.launch({
    executablePath: chromium.executablePath(), headless: false, pipe: true,
    enableExtensions: true, defaultViewport: null, args: ['--window-size=1320,900'],
  });
  const { server, site } = await mockSite();
  try {
    const popups: string[] = [];
    browser.on('targetcreated', t => {
      if (t.type() === 'page' && t.url().includes('/control.html')) popups.push(t.url());
    });
    const id = await browser.installExtension(extension);
    const companion = (await browser.extensions()).get(id);
    if (!companion) throw Error('Extension not loaded');
    const web = await browser.newPage();
    await web.goto(origin);
    await visible(web, '#login-seat:enabled');
    await web.select('#login-seat', 'probe');
    await web.type('#login-password', password);
    await (await visible(web, 'button[type=submit]:enabled')).click();
    await web.waitForSelector('#login-seat', { hidden: true });

    // The workbench cached an empty grant before the side panel was opened.
    await web.goto(origin + '/?session=' + sessionId);
    await visible(web, 'textarea[aria-label="发送消息"]:enabled');
    expect(await web.$('.page-chip')).toBeNull();
    const target = await browser.newPage();
    await target.goto(site);
    const count = () => target.$eval('button::-p-text(保存记录)', el => el.getAttribute('data-count'));
    const receipts = (name: string) => calls.filter(c => {
      const last = c.context.messages.at(-1);
      return last?.role === 'toolResult' && last.toolName === name;
    }).length;
    await companion.triggerAction(target);
    const panel = await (await browser.waitForTarget(t => t.url().includes('/sidepanel.html?tab='))).asPage();
    const chat = await panel.waitForFrame(f => f.url().startsWith(origin + '/browser-companion'));
    await visible(chat, 'select[aria-label="工作空间"]');
    await chat.select('select[aria-label="工作空间"]', workspaceId);
    await chat.waitForSelector('option[value="' + sessionId + '"]');
    await chat.select('select[aria-label="对话"]', sessionId);
    await (await visible(panel, '#enter-chat:enabled')).click();
    await visible(chat, '.companion-source summary');
    await send(chat, '隔离操作验证 侧栏保存');
    const card = await panel.waitForFrame(f => f.url().includes('/control.html#'));
    await (await visible(card, '#allow')).click();
    await (await visible(chat, 'button::-p-text(确认执行)')).click();
    await expect.poll(count).toBe('1');
    await chat.waitForSelector('button[aria-label="停止回复"]', { hidden: true });
    await panel.waitForSelector('#operation', { hidden: true });
    await (await visible(chat, '.expand-workbench:enabled')).click();
    await web.waitForFunction(() => document.hasFocus(), { timeout: 10000 });
    expect(await web.$eval('.page-chip', node => node.textContent)).toContain('南桥水情');
    console.log('PASS: empty draft returned to original tab with the current page grant');

    await send(web, '隔离操作验证 工作台保存');
    const inline = await web.waitForFrame(f => f.url().includes('/control.html#'), {timeout:10000});
    // The business tab is active, so animation-frame polling in Axon is suspended.
    const status = () => inline.evaluate(() => document.querySelector('h1')?.textContent);
    await expect.poll(status).toBe('已连接');
    expect(await inline.$eval('form', node => node.hidden)).toBe(true);
    const approval = await visible(web, 'button::-p-text(确认执行)');
    await expect.poll(status).toBe('等待确认');
    await mkdir('test-results', { recursive: true });
    await web.screenshot({path:'test-results/work-control-review.png'});
    expect(receipts('browser_snapshot')).toBe(2);
    expect(await count()).toBe('1');
    await approval.click();
    await expect.poll(() => receipts('browser_click')).toBe(2);
    expect(await count()).toBe('2');
    await expect.poll(() => web.$('#operation')).toBeNull();
    expect(popups).toEqual([]);
    console.log('PASS: side panel grant reused inline, fresh snapshot and exactly one approved click without a popup');
  } finally {
    server.close();
    await browser.close();
  }
}
