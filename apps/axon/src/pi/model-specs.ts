import { getBuiltinModel, getBuiltinModels, getBuiltinProviders, type BuiltinProvider } from '@earendil-works/pi-ai/providers/all';
import type { DiscoveredModel, ModelPlatform } from '../contracts/index.js';
import { builtinModel } from '../contracts/model-presets.js';

export interface SuggestedModelSpec {
  contextWindow: number;
  maxOutputTokens: number;
  source: 'preset' | 'pi';
}

function validCapacityPair(contextWindow: unknown, maxOutputTokens: unknown): { contextWindow: number; maxOutputTokens: number } | undefined {
  if (typeof contextWindow !== 'number' || typeof maxOutputTokens !== 'number') return undefined;
  if (!Number.isSafeInteger(contextWindow) || !Number.isSafeInteger(maxOutputTokens)) return undefined;
  if (contextWindow < 8192 || contextWindow > 2_000_000) return undefined;
  if (maxOutputTokens < 1 || maxOutputTokens >= contextWindow) return undefined;
  return { contextWindow, maxOutputTokens };
}

function normalizedOrigin(baseUrl: string): string {
  try { return new URL(baseUrl).origin.toLowerCase(); } catch { return ''; }
}

/**
 * Reuse Pi's official built-in model catalog (plus project-verified platform presets)
 * as a read-only capacity suggestion source. Never invents values for unknown models.
 */
export function lookupBuiltinModelSpec(
  platform: Pick<ModelPlatform, 'provider' | 'baseUrl' | 'api'>,
  modelId: string,
): SuggestedModelSpec | undefined {
  const trimmed = modelId.trim();
  if (!trimmed) return undefined;

  const preset = builtinModel(platform);
  if (preset && preset.model === trimmed) {
    const valid = validCapacityPair(preset.contextWindow, preset.maxOutputTokens);
    if (valid) return { ...valid, source: 'preset' };
  }

  const providers = getBuiltinProviders() as readonly string[];
  const exactProvider = providers.includes(platform.provider) ? platform.provider as BuiltinProvider : undefined;
  if (exactProvider) {
    const entry = getBuiltinModel(exactProvider, trimmed as never) as { contextWindow?: number; maxTokens?: number } | undefined;
    const valid = validCapacityPair(entry?.contextWindow, entry?.maxTokens);
    if (valid) return { ...valid, source: 'pi' };
  }

  const targetOrigin = normalizedOrigin(platform.baseUrl);
  let fallbackById: { contextWindow: number; maxOutputTokens: number } | undefined;
  for (const provider of providers as readonly BuiltinProvider[]) {
    const list = getBuiltinModels(provider) as ReadonlyArray<{ id: string; api?: string; baseUrl?: string; contextWindow?: number; maxTokens?: number }>;
    for (const item of list) {
      if (item.id !== trimmed) continue;
      const valid = validCapacityPair(item.contextWindow, item.maxTokens);
      if (!valid) continue;
      if (targetOrigin && item.baseUrl && normalizedOrigin(item.baseUrl) === targetOrigin) {
        return { ...valid, source: 'pi' };
      }
      if (!fallbackById && (!item.api || item.api === platform.api)) {
        fallbackById = valid;
      }
    }
  }
  return fallbackById ? { ...fallbackById, source: 'pi' } : undefined;
}

/** Enrich discovered models with Pi/preset capacity suggestions whenever the directory omitted them. */
export function enrichDiscoveredModels(
  platform: Pick<ModelPlatform, 'provider' | 'baseUrl' | 'api'>,
  models: DiscoveredModel[],
): DiscoveredModel[] {
  return models.map(model => {
    if (model.contextWindow !== undefined && model.maxOutputTokens !== undefined) return model;
    const spec = lookupBuiltinModelSpec(platform, model.id);
    if (!spec) return model;
    return {
      ...model,
      contextWindow: model.contextWindow ?? spec.contextWindow,
      maxOutputTokens: model.maxOutputTokens ?? spec.maxOutputTokens,
      specSource: model.specSource ?? spec.source,
    };
  });
}
