import { inputDriver } from './companion-input.js';
import { observationDriver } from './companion-observe.js';
/* global chrome */
import { connect, ExtensionTransport } from 'puppeteer-core/internal/puppeteer-core-browser.js';

export const supported = Boolean(chrome.debugger);
export async function attach(tabId, signal) {
  signal.throwIfAborted();
  const transport = await ExtensionTransport.connectTab(tabId);
  // ExtensionTransport closes asynchronously. Never detach a second time after a late connect.
  const close = transport.close.bind(transport);
  let closed = false;
  transport.close = () => {
    if (closed) return;
    closed = true;
    close();
  };
  const release = () => transport.close();
  signal.addEventListener('abort', release, { once: true });
  try {
    signal.throwIfAborted();
    const browser = await connect({ transport, protocol: 'cdp', defaultViewport: null, protocolTimeout: 5000 });
    signal.throwIfAborted();
    const pages = await browser.pages();
    if (pages.length !== 1) throw Error('无法确认唯一目标');
    signal.throwIfAborted();
    const releaseDriver = async () => {
      signal.removeEventListener('abort', release);
      try { await browser.disconnect(); } finally { release(); }
    };
    return { ...inputDriver(pages[0],signal), ...observationDriver(pages[0], signal), release: releaseDriver };
  } catch (error) {
    signal.removeEventListener('abort', release);
    release();
    throw error;
  }
}
