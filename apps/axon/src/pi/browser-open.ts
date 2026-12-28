import { defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { guardedTool, safetyTraits, type GuardedTool } from './guarded-tools.js';

export interface ManagedBrowserOpenContext {
  /** Returns current page origin if a browser instance is already open on a page, or undefined if blank/not started. */
  currentOrigin(): string | undefined;
  /** Checks whether agent control is currently allowed (throws or returns denial reason if human takeover or privacy is active). */
  checkControlAllowed(): string | undefined;
  /** Lazily launches or reuses the session's managed browser and navigates to the validated HTTP(S) URL. */
  open(url: string, signal?: AbortSignal): Promise<{ url: string; title: string; origin: string; reused: boolean }>;
}

export function validateManagedOpenUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('仅支持合法的 HTTP 或 HTTPS 网页地址。');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('托管浏览器仅允许打开不含账号密码的 HTTP 或 HTTPS 地址。');
  }
  return parsed;
}

export const managedBrowserGuidance =
  '当前会话已启用工作台托管浏览器（云端隔离容器，非用户本机 Chrome 扩展）。' +
  '仅在用户任务确实需要访问网页时再调用 browser_open 打开目标 HTTP(S) 页面，普通对话不要启动托管浏览器。' +
  '页面已打开时优先复用当前页面；若需切换不同来源的站点，请停止并提示用户人工接管打开。' +
  '若托管浏览器正处于人工接管或隐私暂停状态，立即停止网页操作并等待用户交还；严禁绕过限制或假设已获权限。';

export function browserOpenTool(
  context: ManagedBrowserOpenContext,
  authorize: () => void,
  invalidate: (pending: boolean) => void,
): GuardedTool {
  const parameters = Type.Object({
    url: Type.String({ minLength: 8, maxLength: 2048, description: '要打开的目标 HTTP 或 HTTPS 网页地址' }),
  }, { additionalProperties: false });

  return guardedTool(defineTool({
    name: 'browser_open',
    label: '打开托管浏览器网页',
    description: '按需启动或复用当前会话的工作台托管浏览器并打开指定 HTTP(S) 网页。打开后需使用 browser_read 或 browser_snapshot 观察页面。',
    parameters,
    executionMode: 'sequential',
    execute: async (_id, { url }, signal) => {
      authorize();
      signal?.throwIfAborted();
      const parsed = validateManagedOpenUrl(url);
      const blocked = context.checkControlAllowed();
      if (blocked) throw new Error(blocked);
      const result = await context.open(parsed.toString(), signal);
      authorize();
      invalidate(false);
      return {
        content: [{
          type: 'text' as const,
          text: `已在工作台托管浏览器中打开 ${result.url}（标题：${result.title || '无标题'}，来源：${result.origin}）。请先调用 browser_read 或 browser_snapshot 读取页面内容，不要假设未读取的页面状态。`,
        }],
        details: { url: result.url, title: result.title, origin: result.origin, reused: result.reused, source: 'managed' },
      };
    },
  }), {
    traits: safetyTraits('R2_SANDBOX_GUARDED'),
    subjectKind: 'browser',
    precheck: ({ args }) => {
      const blocked = context.checkControlAllowed();
      if (blocked) {
        return { kind: 'deny', reason: blocked, policy: { decision: 'deny', ruleId: 'managed_browser.control_locked', reason: blocked, version: '1' } };
      }
      let parsed: URL;
      try {
        parsed = validateManagedOpenUrl(String(args.url ?? ''));
      } catch (error) {
        return { kind: 'recoverable_error', reason: error instanceof Error ? error.message : '网址无效。' };
      }
      const existingOrigin = context.currentOrigin();
      if (existingOrigin && existingOrigin !== parsed.origin) {
        return {
          kind: 'deny',
          reason: `当前托管浏览器已停留在 ${existingOrigin}，跨来源访问 ${parsed.origin} 请由用户人工接管打开，避免跨站越权。`,
          policy: { decision: 'deny', ruleId: 'managed_browser.cross_origin', reason: '跨来源导航需人工接管。', version: '1' },
        };
      }
      return undefined;
    },
    checkPermissions: async ({ args }, ctx) => {
      const blocked = context.checkControlAllowed();
      if (blocked) {
        return { kind: 'deny', reason: blocked, policy: { decision: 'deny', ruleId: 'managed_browser.control_locked', reason: blocked, version: '1' } };
      }
      const parsed = validateManagedOpenUrl(String(args.url ?? ''));
      if (ctx.mode === 'manual') {
        return {
          kind: 'ask',
          policy: { decision: 'ask', ruleId: 'managed_browser.open_manual', reason: '手动模式要求确认启动/打开托管浏览器网页。', version: '1' },
          title: '确认在托管浏览器打开网页',
          description: `将在当前会话的隔离托管浏览器中打开 ${parsed.origin}（${parsed.toString()}），受服务端出口网络策略约束。`,
          payload: { type: 'browser' },
          allowSessionApproval: false,
        };
      }
      return {
        kind: 'allow',
        policy: { decision: 'allow', ruleId: 'managed_browser.open_auto', reason: '按需打开托管浏览器页面，后续网络流量受出口策略约束。', version: '1' },
      };
    },
  });
}
