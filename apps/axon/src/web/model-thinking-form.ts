import type { ModelApi, ModelThinkingMode } from '../contracts/index';

export type ThinkingCapabilityMode = 'default' | 'toggle' | 'always';
export type ThinkingStrengthLevel = Exclude<ModelThinkingMode, 'off'>;

export const thinkingStrengthLevels: readonly ThinkingStrengthLevel[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const openAiThinkingFormatOptions: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '自动（平台 / SDK 默认）' },
  { value: 'openai', label: 'OpenAI（reasoning_effort）' },
  { value: 'deepseek', label: 'DeepSeek（thinking.type）' },
  { value: 'qwen', label: '通义千问（enable_thinking）' },
  { value: 'openrouter', label: 'OpenRouter（reasoning）' },
  { value: 'zai', label: '智谱 Z.ai（thinking）' },
  { value: 'chat-template', label: '开源推理引擎（chat_template_kwargs）' },
];

export interface ThinkingFormSlice {
  thinkingLevels: ModelThinkingMode[];
  defaultThinkingLevel: 'legacy' | ModelThinkingMode;
  thinkingLevelMap: string;
  thinkingMode: 'legacy' | ModelThinkingMode;
}

function parseObjectJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) };
    }
  } catch { /* Preserve user's invalid JSON until explicit edit or save validation. */ }
  return {};
}

function stringifyObjectJson(obj: Record<string, unknown>): string {
  return JSON.stringify(obj, null, 2);
}

export function deriveThinkingCapability(
  thinkingLevels: readonly ModelThinkingMode[],
  thinkingLevelMapRaw: string,
  defaultThinkingLevel: 'legacy' | ModelThinkingMode,
): ThinkingCapabilityMode {
  const map = parseObjectJson(thinkingLevelMapRaw);
  if (map.off === null || (thinkingLevels.length > 0 && !thinkingLevels.includes('off'))) {
    return 'always';
  }
  if (thinkingLevels.length > 0 || defaultThinkingLevel !== 'legacy') {
    return 'toggle';
  }
  return 'default';
}

export function normalizeThinkingLevels(
  mode: ThinkingCapabilityMode,
  strengths: readonly ThinkingStrengthLevel[],
): ModelThinkingMode[] {
  if (mode === 'default') return [];
  const selected = new Set(strengths);
  const ordered = thinkingStrengthLevels.filter(level => selected.has(level));
  return mode === 'toggle' ? ['off', ...ordered] : ordered;
}

export function applyThinkingCapabilityMode(
  slice: ThinkingFormSlice,
  nextMode: ThinkingCapabilityMode,
): ThinkingFormSlice {
  const map = parseObjectJson(slice.thinkingLevelMap);
  const existingStrengths = slice.thinkingLevels.filter(
    (level): level is ThinkingStrengthLevel => level !== 'off',
  );

  if (nextMode === 'default') {
    if (map.off === null) delete map.off;
    return {
      thinkingLevels: [],
      defaultThinkingLevel: 'legacy',
      thinkingLevelMap: stringifyObjectJson(map),
      thinkingMode: 'legacy',
    };
  }

  const nextStrengths: ThinkingStrengthLevel[] = existingStrengths.length ? existingStrengths : ['high'];
  const nextLevels = normalizeThinkingLevels(nextMode, nextStrengths);

  if (nextMode === 'always') {
    map.off = null;
  } else if (map.off === null) {
    delete map.off;
  }

  // Ensure no enabled level stays mapped to null in custom JSON.
  for (const level of nextLevels) {
    if (map[level] === null) delete map[level];
  }

  const nextDefault = slice.defaultThinkingLevel !== 'legacy' && nextLevels.includes(slice.defaultThinkingLevel)
    ? slice.defaultThinkingLevel
    : 'legacy';
  const nextThinkingMode = slice.thinkingMode !== 'legacy' && nextLevels.includes(slice.thinkingMode)
    ? slice.thinkingMode
    : 'legacy';

  return {
    thinkingLevels: nextLevels,
    defaultThinkingLevel: nextDefault,
    thinkingLevelMap: stringifyObjectJson(map),
    thinkingMode: nextThinkingMode,
  };
}

export function toggleThinkingStrength(
  slice: ThinkingFormSlice,
  mode: Exclude<ThinkingCapabilityMode, 'default'>,
  level: ThinkingStrengthLevel,
  checked: boolean,
): ThinkingFormSlice {
  const currentStrengths = slice.thinkingLevels.filter(
    (item): item is ThinkingStrengthLevel => item !== 'off',
  );
  const nextStrengths = checked
    ? [...currentStrengths, level]
    : currentStrengths.filter(item => item !== level);
  const nextLevels = normalizeThinkingLevels(mode, nextStrengths);
  const map = parseObjectJson(slice.thinkingLevelMap);
  if (checked && map[level] === null) delete map[level];

  const nextDefault = slice.defaultThinkingLevel !== 'legacy' && nextLevels.includes(slice.defaultThinkingLevel)
    ? slice.defaultThinkingLevel
    : 'legacy';
  const nextThinkingMode = slice.thinkingMode !== 'legacy' && nextLevels.includes(slice.thinkingMode)
    ? slice.thinkingMode
    : 'legacy';

  return {
    thinkingLevels: nextLevels,
    defaultThinkingLevel: nextDefault,
    thinkingLevelMap: stringifyObjectJson(map),
    thinkingMode: nextThinkingMode,
  };
}

export function readThinkingFormat(compatRaw: string): string {
  const compat = parseObjectJson(compatRaw);
  return typeof compat.thinkingFormat === 'string' ? compat.thinkingFormat : '';
}

export function writeThinkingFormat(compatRaw: string, format: string): string {
  const compat = parseObjectJson(compatRaw);
  if (format) {
    compat.thinkingFormat = format;
  } else {
    delete compat.thinkingFormat;
  }
  return stringifyObjectJson(compat);
}

export function sanitizeCompatForApi(compatRaw: string, api: ModelApi): { compat: string; changed: boolean } {
  if (api !== 'anthropic-messages') return { compat: compatRaw, changed: false };
  const compat = parseObjectJson(compatRaw);
  let changed = false;
  for (const openAiOnly of ['thinkingFormat', 'maxTokensField', 'supportsStore', 'supportsDeveloperRole', 'supportsReasoningEffort', 'supportsUsageInStreaming', 'supportsStrictMode', 'requiresToolResultName', 'requiresAssistantAfterToolResult', 'requiresThinkingAsText', 'requiresMistralToolIds']) {
    if (openAiOnly in compat) {
      delete compat[openAiOnly];
      changed = true;
    }
  }
  return changed ? { compat: stringifyObjectJson(compat), changed: true } : { compat: compatRaw, changed: false };
}
