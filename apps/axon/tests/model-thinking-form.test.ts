import { describe, expect, it } from 'vitest';
import {
  applyThinkingCapabilityMode,
  deriveThinkingCapability,
  readThinkingFormat,
  sanitizeCompatForApi,
  toggleThinkingStrength,
  writeThinkingFormat,
} from '../src/web/model-thinking-form.js';

describe('model thinking structured form helpers', () => {
  it('derives default, toggle, and always capability modes accurately', () => {
    expect(deriveThinkingCapability([], '{}', 'legacy')).toBe('default');
    expect(deriveThinkingCapability(['off', 'low', 'high'], '{}', 'low')).toBe('toggle');
    expect(deriveThinkingCapability(['high'], '{"off":null}', 'high')).toBe('always');
    expect(deriveThinkingCapability(['low', 'high'], '{}', 'low')).toBe('always');
    expect(deriveThinkingCapability([], '{"off":null}', 'legacy')).toBe('always');
  });

  it('transitions between default, toggle, and always without manual JSON editing', () => {
    const initial = {
      thinkingLevels: [] as const,
      defaultThinkingLevel: 'legacy' as const,
      thinkingLevelMap: '{}',
      thinkingMode: 'legacy' as const,
    };

    const toggled = applyThinkingCapabilityMode({ ...initial, thinkingLevels: [] }, 'toggle');
    expect(toggled.thinkingLevels).toEqual(['off', 'high']);
    expect(JSON.parse(toggled.thinkingLevelMap)).toEqual({});

    // Adding strengths keeps canonical ordering.
    const withLow = toggleThinkingStrength(toggled, 'toggle', 'low', true);
    expect(withLow.thinkingLevels).toEqual(['off', 'low', 'high']);

    // Switching to always removes 'off', writes "off": null, and clears invalid off selections.
    const always = applyThinkingCapabilityMode(
      { ...withLow, defaultThinkingLevel: 'off', thinkingMode: 'off', thinkingLevelMap: JSON.stringify({ max: 'high' }) },
      'always',
    );
    expect(always.thinkingLevels).toEqual(['low', 'high']);
    expect(JSON.parse(always.thinkingLevelMap)).toEqual({ max: 'high', off: null });
    expect(always.defaultThinkingLevel).toBe('legacy');
    expect(always.thinkingMode).toBe('legacy');

    // Switching back to default clears levels and removes "off": null while preserving custom map entries.
    const backDefault = applyThinkingCapabilityMode(always, 'default');
    expect(backDefault.thinkingLevels).toEqual([]);
    expect(JSON.parse(backDefault.thinkingLevelMap)).toEqual({ max: 'high' });
    expect(backDefault.defaultThinkingLevel).toBe('legacy');
    expect(backDefault.thinkingMode).toBe('legacy');
  });

  it('reads/writes OpenAI thinkingFormat and strips OpenAI-only compat fields when switching to Anthropic', () => {
    const base = JSON.stringify({ supportsStore: false });
    expect(readThinkingFormat(base)).toBe('');

    const withDeepSeek = writeThinkingFormat(base, 'deepseek');
    expect(readThinkingFormat(withDeepSeek)).toBe('deepseek');
    expect(JSON.parse(withDeepSeek)).toEqual({ supportsStore: false, thinkingFormat: 'deepseek' });

    const cleared = writeThinkingFormat(withDeepSeek, '');
    expect(readThinkingFormat(cleared)).toBe('');
    expect(JSON.parse(cleared)).toEqual({ supportsStore: false });

    const sanitized = sanitizeCompatForApi(
      JSON.stringify({ thinkingFormat: 'deepseek', supportsStore: false, supportsLongCacheRetention: true }),
      'anthropic-messages',
    );
    expect(sanitized.changed).toBe(true);
    expect(JSON.parse(sanitized.compat)).toEqual({ supportsLongCacheRetention: true });

    expect(sanitizeCompatForApi(withDeepSeek, 'openai-completions')).toEqual({ compat: withDeepSeek, changed: false });
  });
});
