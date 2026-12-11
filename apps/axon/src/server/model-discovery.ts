import { createPinnedMcpFetch } from '../connectors/network.js';
import { RequestError } from '../contracts/errors.js';
import type { DiscoveredModel, ModelPlatform, PlatformConnectionTestResult } from '../contracts/index.js';

export const remoteModelIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/;

export function validateModelsPath(path: unknown): string | undefined {
  if (path === undefined || path === '') return undefined;
  if (typeof path !== 'string' || !/^\/[a-zA-Z0-9_~.-][a-zA-Z0-9_~./-]{0,299}$/.test(path)
      || path.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new RequestError('INVALID_INPUT', '模型目录请填写同一站点的路径，例如 /v1/models。');
  }
  return path;
}

/**
 * Derive at most two deterministic, same-origin standard candidate paths when modelsPath is unset.
 * An explicit modelsPath always takes sole precedence with zero fallback probing.
 */
export function candidateModelPaths(platform: Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath'>): string[] {
  if (platform.modelsPath) return [platform.modelsPath];
  const basePath = new URL(platform.baseUrl).pathname.replace(/\/+$/, '');
  const candidates: string[] = [];
  if (basePath && basePath !== '/') {
    candidates.push(`${basePath}/models`);
    if (platform.api === 'anthropic-messages' && !basePath.endsWith('/v1')) {
      candidates.push(`${basePath}/v1/models`);
    } else {
      candidates.push('/v1/models');
    }
  } else {
    candidates.push('/v1/models', '/models');
  }
  return [...new Set(candidates)];
}

function platformDirectoryRequest(platform: Pick<ModelPlatform, 'api' | 'baseUrl'>, path: string, apiKey: string) {
  const url = `${new URL(platform.baseUrl).origin}${path}`;
  const headers: Record<string, string> = platform.api === 'anthropic-messages'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${apiKey}` };
  return { url, headers };
}

function parsePositiveInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return undefined;
  return value;
}

function parseDiscoveredModels(body: unknown, apiKey: string): DiscoveredModel[] | null {
  const listing = body as { data?: unknown } | null;
  if (!Array.isArray(listing?.data)) return null;
  const models = new Map<string, DiscoveredModel>();
  for (const entry of listing.data as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const { id } = row;
    const name = row.display_name ?? row.name;
    if (typeof id !== 'string' || !remoteModelIdPattern.test(id) || id.includes(apiKey) || models.has(id)) continue;
    const contextWindow = parsePositiveInt(
      row.context_length ?? row.context_window ?? row.contextWindow ?? row.max_context_length,
      8192,
      2_000_000,
    );
    const rawOutput = parsePositiveInt(
      row.max_output_tokens ?? row.max_completion_tokens ?? row.max_tokens ?? row.maxOutputTokens,
      1,
      2_000_000,
    );
    const maxOutputTokens = rawOutput !== undefined && (contextWindow === undefined || rawOutput < contextWindow)
      ? rawOutput
      : undefined;
    models.set(id, {
      id,
      ...(typeof name === 'string' && name.trim() && name.length <= 200 && !name.includes(apiKey) ? { name: name.trim() } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(contextWindow !== undefined && maxOutputTokens !== undefined ? { specSource: 'directory' as const } : {}),
    });
  }
  return [...models.values()];
}

export interface DiscoveryResult {
  models: DiscoveredModel[];
  resolvedPath: string;
}

/**
 * The API Key is sent only to the saved platform origin, through the existing pinned HTTPS transport.
 * When modelsPath is unset, probes at most two same-origin standard paths and stops on any non-404/405 response.
 */
export async function discoverPlatformModelsWithMeta(
  platform: Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath'>, apiKey: string, transport = createPinnedMcpFetch,
): Promise<DiscoveryResult> {
  if (!apiKey) throw new RequestError('MODEL_NOT_CONFIGURED', '请先在平台配置中保存 API Key。');
  const paths = candidateModelPaths(platform);
  let lastNotFoundStatus: number | undefined;

  for (let index = 0; index < paths.length; index++) {
    const path = paths[index]!;
    const hasNext = index < paths.length - 1;
    const { url, headers } = platformDirectoryRequest(platform, path, apiKey);
    let body: unknown;
    try {
      const fetch = transport({ url, headers, networkPolicy: { timeoutMs: 10_000, maxResponseBytes: 512 * 1024 } });
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) {
        await response.body?.cancel();
        if ((response.status === 404 || response.status === 405) && hasNext) {
          lastNotFoundStatus = response.status;
          continue;
        }
        if ((response.status === 404 || response.status === 405) && !platform.modelsPath) {
          throw new RequestError('MODEL_DISCOVERY_FAILED', `未找到可用的模型目录端点（HTTP ${response.status}），可在高级设置中自定义目录路径，或手动填写模型 ID。`, 502);
        }
        throw new RequestError('MODEL_DISCOVERY_FAILED', `平台目录返回 HTTP ${response.status}，请检查目录地址和 API Key，或手动填写模型 ID。`, 502);
      }
      body = await response.json();
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError('MODEL_DISCOVERY_FAILED', '无法读取平台目录，请检查目录地址或手动填写模型 ID。', 502);
    }
    const models = parseDiscoveredModels(body, apiKey);
    if (!models) throw new RequestError('MODEL_DISCOVERY_FAILED', '平台目录格式不受支持，请手动填写模型 ID。', 502);
    return { models, resolvedPath: path };
  }

  throw new RequestError('MODEL_DISCOVERY_FAILED', `未找到可用的模型目录端点（HTTP ${lastNotFoundStatus ?? 404}），可在高级设置中自定义目录路径，或手动填写模型 ID。`, 502);
}

export async function discoverPlatformModels(
  platform: Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath'>, apiKey: string, transport = createPinnedMcpFetch,
): Promise<DiscoveredModel[]> {
  return (await discoverPlatformModelsWithMeta(platform, apiKey, transport)).models;
}

/** Read-only connectivity probe against the saved platform directory endpoint (zero token usage). */
export async function testPlatformConnection(
  platform: Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath'>, apiKey: string, transport = createPinnedMcpFetch,
): Promise<PlatformConnectionTestResult> {
  if (!apiKey) throw new RequestError('MODEL_NOT_CONFIGURED', '请先在平台配置中保存 API Key。', 503);
  const paths = candidateModelPaths(platform);
  const startedAt = Date.now();
  let lastStatus = 404;

  for (let index = 0; index < paths.length; index++) {
    const path = paths[index]!;
    const hasNext = index < paths.length - 1;
    const { url, headers } = platformDirectoryRequest(platform, path, apiKey);
    try {
      const fetch = transport({ url, headers, networkPolicy: { timeoutMs: 10_000, maxResponseBytes: 512 * 1024 } });
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      const latencyMs = Math.max(0, Date.now() - startedAt);
      if (!response.ok) {
        await response.body?.cancel();
        if ((response.status === 404 || response.status === 405) && hasNext) {
          lastStatus = response.status;
          continue;
        }
        if (response.status === 401 || response.status === 403) {
          return { ok: false, latencyMs, httpStatus: response.status, resolvedPath: path, category: 'auth', message: `API Key 无效或没有访问权限（HTTP ${response.status}）。` };
        }
        if (response.status === 402 || response.status === 429) {
          return { ok: false, latencyMs, httpStatus: response.status, resolvedPath: path, category: 'quota', message: `账户余额不足或触发限流（HTTP ${response.status}）。` };
        }
        if (response.status === 404 || response.status === 405) {
          return {
            ok: false, latencyMs, httpStatus: response.status, resolvedPath: path, category: 'not_found',
            message: platform.modelsPath
              ? `模型目录路径不存在（HTTP ${response.status}），请检查 API 地址与目录路径。`
              : `未找到可用的模型目录端点（HTTP ${response.status}），可在高级设置中自定义目录路径，或直接手动添加模型。`,
          };
        }
        return { ok: false, latencyMs, httpStatus: response.status, resolvedPath: path, category: 'upstream', message: `平台返回 HTTP ${response.status}，请检查端点状态和 API Key。` };
      }
      const body: unknown = await response.json();
      const models = parseDiscoveredModels(body, apiKey);
      if (!models) {
        return { ok: false, latencyMs, httpStatus: response.status, resolvedPath: path, category: 'upstream', message: '已连通端点，但模型目录返回格式不受支持。' };
      }
      return {
        ok: true, latencyMs, httpStatus: response.status, discoveredCount: models.length, resolvedPath: path,
        message: `通过 ${path} 连接正常，发现 ${models.length} 个模型。`,
      };
    } catch {
      return { ok: false, latencyMs: Math.max(0, Date.now() - startedAt), resolvedPath: path, category: 'network', message: '无法连接到平台端点或请求超时，请检查地址与网络连通性。' };
    }
  }

  return {
    ok: false, latencyMs: Math.max(0, Date.now() - startedAt), httpStatus: lastStatus, category: 'not_found',
    message: `未找到可用的模型目录端点（HTTP ${lastStatus}），可在高级设置中自定义目录路径，或直接手动添加模型。`,
  };
}
