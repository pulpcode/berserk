import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicMessage } from '../../src/contracts/index';
import { assistantReplyMarkdown } from '../../src/web/ChatMessage';
import { copyTextToClipboard } from '../../src/web/clipboard';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('assistantReplyMarkdown', () => {
  it('returns raw Markdown when content blocks are absent', () => {
    const markdown = '已提交并推送至 `main`。\n\n| 项目 | 结果 |\n| --- | --- |\n| Commit | `35507033` |';
    const message: PublicMessage = { id: 'a1', role: 'assistant', text: markdown };
    expect(assistantReplyMarkdown(message)).toBe(markdown);
  });

  it('joins visible text blocks and excludes thinking and blank blocks', () => {
    const message: PublicMessage = {
      id: 'a2',
      role: 'assistant',
      text: 'stale text',
      content: [
        { id: 'c1', type: 'text', text: '## 第一部分\n- 项目一' },
        { id: 'c2', type: 'thinking', text: '内部思考过程' },
        { id: 'c3', type: 'text', text: '   \n  ' },
        { id: 'c4', type: 'text', text: '结论：**已完成**。' },
      ],
    };
    expect(assistantReplyMarkdown(message)).toBe('## 第一部分\n- 项目一\n结论：**已完成**。');
  });

  it('falls back to the provided text when content has no visible text blocks', () => {
    const message: PublicMessage = {
      id: 'a3',
      role: 'assistant',
      text: '默认内容',
      content: [{ id: 'c1', type: 'thinking', text: '仅思考' }],
    };
    expect(assistantReplyMarkdown(message, '回退内容')).toBe('回退内容');
  });
});

describe('copyTextToClipboard', () => {
  it('uses navigator.clipboard.writeText when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    await expect(copyTextToClipboard('**hello**')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('**hello**');
  });

  it('falls back to document.execCommand when Clipboard API is unavailable and restores focus', async () => {
    const focus = vi.fn();
    const activeButton = {
      isConnected: true,
      focus,
      closest: () => null,
    };
    const appended: unknown[] = [];
    const removed = vi.fn();
    const select = vi.fn();
    const setSelectionRange = vi.fn();
    const textareaFocus = vi.fn();
    const textarea = {
      value: '',
      readOnly: false,
      tabIndex: 0,
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus: textareaFocus,
      select,
      setSelectionRange,
      remove: removed,
    };
    const execCommand = vi.fn().mockReturnValue(true);

    vi.stubGlobal('HTMLElement', class MockHTMLElement {});
    Object.setPrototypeOf(activeButton, HTMLElement.prototype);
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('window', { getSelection: () => null });
    vi.stubGlobal('document', {
      activeElement: activeButton,
      body: { appendChild: (node: unknown) => appended.push(node) },
      createElement: () => textarea,
      execCommand,
    });

    await expect(copyTextToClipboard('line 1\nline 2')).resolves.toBe(true);
    expect(textarea.value).toBe('line 1\nline 2');
    expect(appended).toEqual([textarea]);
    expect(textareaFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(select).toHaveBeenCalled();
    expect(setSelectionRange).toHaveBeenCalledWith(0, 13);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(removed).toHaveBeenCalled();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('falls back to execCommand when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    const execCommand = vi.fn().mockReturnValue(true);
    const textarea = {
      value: '',
      readOnly: false,
      tabIndex: 0,
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: vi.fn(),
    };

    vi.stubGlobal('HTMLElement', class MockHTMLElement {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('window', { getSelection: () => null });
    vi.stubGlobal('document', {
      activeElement: null,
      body: { appendChild: vi.fn() },
      createElement: () => textarea,
      execCommand,
    });

    await expect(copyTextToClipboard('fallback text')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('fallback text');
    expect(execCommand).toHaveBeenCalledWith('copy');
  });

  it('returns false when both Clipboard API and execCommand fail', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    const execCommand = vi.fn().mockReturnValue(false);
    const textarea = {
      value: '',
      readOnly: false,
      tabIndex: 0,
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: vi.fn(),
    };

    vi.stubGlobal('HTMLElement', class MockHTMLElement {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('window', { getSelection: () => null });
    vi.stubGlobal('document', {
      activeElement: null,
      body: { appendChild: vi.fn() },
      createElement: () => textarea,
      execCommand,
    });

    await expect(copyTextToClipboard('cannot copy')).resolves.toBe(false);
  });
});
