import type { ModelPlatform, ModelSettingsUpdate } from './index.js';

export const modelPlatformPresets = [
  { name: 'DeepSeek 官方', description: 'OpenAI 兼容接口，支持官方模型目录拉取', provider: 'deepseek', baseUrl: 'https://api.deepseek.com', api: 'openai-completions', modelsPath: '/models', model: 'deepseek-flash', displayName: 'DeepSeek Flash', contextWindow: 1_000_000, maxOutputTokens: 393_216 },
  { name: 'Kimi Code', description: 'Anthropic Messages 协议，支持自适应思考档位', provider: 'kimi-coding', baseUrl: 'https://api.kimi.com/coding', api: 'anthropic-messages', model: 'kimi-for-coding', displayName: 'Kimi K2.8 Preview', contextWindow: 262_144, maxOutputTokens: 32_768,
    thinkingLevels: ['off', 'low', 'high', 'max'], defaultThinkingLevel: 'low', compat: { forceAdaptiveThinking: true, allowEmptySignature: true } },
  { name: '火山引擎方舟', description: 'OpenAI 兼容接口，适配 Coding Plan 端点', provider: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', api: 'openai-completions', model: 'deepseek-v4.1-flash', displayName: 'DeepSeek V4.1 Flash', contextWindow: 131_072, maxOutputTokens: 16_384 },
] as const;

export function modelPlatformPreset(platform: Pick<ModelPlatform, 'provider' | 'baseUrl' | 'api'>) {
  return modelPlatformPresets.find(item => item.provider === platform.provider && item.api === platform.api
    && (item.baseUrl === platform.baseUrl || item.provider === 'deepseek' && `${item.baseUrl}/v1` === platform.baseUrl));
}

export function builtinModel(platform: Pick<ModelPlatform, 'provider' | 'baseUrl' | 'api'>): Pick<ModelSettingsUpdate, 'model' | 'displayName' | 'contextWindow' | 'maxOutputTokens' | 'thinkingLevels' | 'defaultThinkingLevel' | 'compat'> | undefined {
  const preset = modelPlatformPreset(platform);
  return preset && {
    model: preset.model,
    displayName: preset.displayName,
    contextWindow: preset.contextWindow,
    maxOutputTokens: preset.maxOutputTokens,
    ...('thinkingLevels' in preset
      ? { thinkingLevels: [...preset.thinkingLevels], defaultThinkingLevel: preset.defaultThinkingLevel, compat: preset.compat }
      : {}),
  };
}
