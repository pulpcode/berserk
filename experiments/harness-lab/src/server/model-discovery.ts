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

function platformDirectoryRequest(platform: Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath'>, apiKey: string) {
  const url = `${new URL(platform.baseUrl).origin}${platform.modelsPath}`;
  const headers: Record<string, string> = platform.api === 'anthropic-messages'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${apiKey}` };
  return { url, headers };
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
    models.set(id, { id, ...(typeof name === 'string' && name.trim() && name.length <= 200 && !name.includes(apiKey) ? { name: name.trim() } : {}) });
  }
  return [...models.values()];
}

/** The API Key is sent only to the saved platform origin, through the existing pinned HTTPS transport. */
export async function discoverPlatformModels(
  platform: Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath'>, apiKey: string, transport = createPinnedMcpFetch,
): Promise<DiscoveredModel[]> {
  if (!platform.modelsPath) throw new RequestError('MODEL_DISCOVERY_UNSUPPORTED', '该平台没有配置模型目录，可以手动填写模型 ID。');
  if (!apiKey) throw new RequestError('MODEL_NOT_CONFIGURED', '请先在平台配置中保存 API Key。');
  const { url, headers } = platformDirectoryRequest(platform, apiKey);
  let body: unknown;
  try {
    const fetch = transport({ url, headers, networkPolicy: { timeoutMs: 10_000, maxResponseBytes: 512 * 1024 } });
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new RequestError('MODEL_DISCOVERY_FAILED', `平台目录返回 HTTP ${response.status}，请检查目录地址和 API Key，或手动填写模型 ID。`, 502);
    }
    body = await response.json();
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError('MODEL_DISCOVERY_FAILED', '无法读取平台目录，请检查目录地址或手动填写模型 ID。', 502);
  }
  const models = parseDiscoveredModels(body, apiKey);
  if (!models) throw new RequestError('MODEL_DISCOVERY_FAILED', '平台目录格式不受支持，请手动填写模型 ID。', 502);
  return models;
}

/** Read-only connectivity probe against the saved platform directory endpoint (zero token usage). */
export async function testPlatformConnection(
  platform: Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath'>, apiKey: string, transport = createPinnedMcpFetch,
): Promise<PlatformConnectionTestResult> {
  if (!apiKey) throw new RequestError('MODEL_NOT_CONFIGURED', '请先在平台配置中保存 API Key。', 503);
  if (!platform.modelsPath) {
    return {
      ok: false, latencyMs: 0, category: 'unsupported',
      message: '该平台未配置模型目录路径，请先在高级设置中补充路径后再测试，或在对话中验证。',
    };
  }
  const { url, headers } = platformDirectoryRequest(platform, apiKey);
  const startedAt = Date.now();
  try {
    const fetch = transport({ url, headers, networkPolicy: { timeoutMs: 10_000, maxResponseBytes: 512 * 1024 } });
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        return { ok: false, latencyMs, httpStatus: response.status, category: 'auth', message: `API Key 无效或没有访问权限（HTTP ${response.status}）。` };
      }
      if (response.status === 402 || response.status === 429) {
        return { ok: false, latencyMs, httpStatus: response.status, category: 'quota', message: `账户余额不足或触发限流（HTTP ${response.status}）。` };
      }
      if (response.status === 404) {
        return { ok: false, latencyMs, httpStatus: response.status, category: 'not_found', message: '模型目录路径不存在（HTTP 404），请检查 API 地址与目录路径。' };
      }
      return { ok: false, latencyMs, httpStatus: response.status, category: 'upstream', message: `平台返回 HTTP ${response.status}，请检查端点状态和 API Key。` };
    }
    const body: unknown = await response.json();
    const models = parseDiscoveredModels(body, apiKey);
    if (!models) {
      return { ok: false, latencyMs, httpStatus: response.status, category: 'upstream', message: '已连通端点，但模型目录返回格式不受支持。' };
    }
    return { ok: true, latencyMs, httpStatus: response.status, discoveredCount: models.length, message: `连接正常，发现 ${models.length} 个模型。` };
  } catch {
    return { ok: false, latencyMs: Math.max(0, Date.now() - startedAt), category: 'network', message: '无法连接到平台端点或请求超时，请检查地址与网络连通性。' };
  }
}
