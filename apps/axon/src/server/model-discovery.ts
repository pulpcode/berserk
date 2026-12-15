import { createModelFetch, ModelPolicyError } from './model-network.js';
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

type DirectoryPlatform = Pick<ModelPlatform, 'api' | 'baseUrl' | 'modelsPath' | 'authMode' | 'httpConfirmed'>;

function directoryHeaders(platform: DirectoryPlatform, apiKey: string) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (platform.api === 'anthropic-messages') {
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
  } else if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  return headers;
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
    if (typeof id !== 'string' || !remoteModelIdPattern.test(id) || (apiKey && id.includes(apiKey)) || models.has(id)) continue;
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
      ...(typeof name === 'string' && name.trim() && name.length <= 200 && (!apiKey || !name.includes(apiKey)) ? { name: name.trim() } : {}),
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

const directoryLimit = 512 * 1024;
class DirectoryTooLarge extends Error {}

/** Bound the decoded body even with compression, chunked transfer or misleading Content-Length. */
async function readDirectory(response: Response, key: string) {
  if (!response.body) return null;
  let size = 0;
  const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > directoryLimit) throw new DirectoryTooLarge();
      controller.enqueue(chunk);
    },
  }));
  return parseDiscoveredModels(await new Response(limited).json(), key);
}

type Diagnostic = Required<Pick<PlatformConnectionTestResult, 'category' | 'message'>>;

function statusDiagnostic(status: number): Diagnostic {
  if (status === 401 || status === 403) return { category: 'auth', message: `平台目录返回 HTTP ${status}，请检查认证配置和目录访问权限。` };
  if (status === 402 || status === 429) return { category: 'quota', message: `账户余额不足或触发限流（HTTP ${status}）。` };
  if (status === 404 || status === 405) return { category: 'not_found', message: `服务已响应，未找到可用的模型目录端点（HTTP ${status}）。可调整目录路径或手动添加模型。` };
  return { category: 'upstream', message: `平台目录返回 HTTP ${status}，请检查端点状态。` };
}

const unsupported: Diagnostic = { category: 'upstream', message: '服务已响应，模型目录格式不受支持。可手动添加模型。' };

function failureDiagnostic(error: unknown): Diagnostic {
  // Node fetch wraps socket, DNS and certificate failures in TypeError.cause.
  for (let depth = 0; depth < 5 && error && typeof error === 'object'; depth++) {
    if (error instanceof ModelPolicyError) return { category: 'policy', message: error.message };
    if (error instanceof DirectoryTooLarge) return { category: 'upstream', message: '模型目录超过 512 KiB 上限，可手动添加模型。' };
    if (error instanceof SyntaxError) return unsupported;
    const code = 'code' in error ? String(error.code) : '';
    if (error instanceof Error && error.name === 'TimeoutError' || /TIMEOUT|ETIMEDOUT/.test(code)) {
      return { category: 'timeout', message: '模型目录请求超时，请检查服务地址及网络。' };
    }
    if (/^E(?:NOTFOUND|AI_|NODATA)/.test(code)) return { category: 'dns', message: '无法解析模型服务地址，请检查主机名和 DNS 配置。' };
    if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ISSUER/.test(code)) return { category: 'tls', message: 'HTTPS 连接验证失败，请检查证书和协议。' };
    error = 'cause' in error ? error.cause : undefined;
  }
  return { category: 'network', message: '无法连接到模型服务，请检查地址、端口及网络连通性。' };
}

type DirectoryProbe = { ok: true; result: DiscoveryResult; httpStatus: number } |
  { ok: false; resolvedPath: string; httpStatus?: number } & Diagnostic;

/** Discovery and the zero-token probe share a single authenticated, read-only directory request. */
async function probeDirectory(platform: DirectoryPlatform, apiKey: string, transport: typeof createModelFetch): Promise<DirectoryProbe> {
  const key = platform.authMode === 'none' ? '' : apiKey;
  if (platform.authMode !== 'none' && !key) throw new RequestError('MODEL_NOT_CONFIGURED', '请先在平台配置中保存 API Key。', 503);

  const paths = candidateModelPaths(platform);
  const headers = directoryHeaders(platform, key);
  for (const [index, resolvedPath] of paths.entries()) {
    let httpStatus: number | undefined;
    try {
      const url = new URL(platform.baseUrl).origin + resolvedPath;
      const response = await transport(platform)(url, { headers, signal: AbortSignal.timeout(10_000) });
      httpStatus = response.status;
      if (!response.ok) {
        await response.body?.cancel();
        if ((httpStatus === 404 || httpStatus === 405) && index + 1 < paths.length) continue;
        return { ok: false, resolvedPath, httpStatus, ...statusDiagnostic(httpStatus) };
      }
      const models = await readDirectory(response, key);
      if (!models) return { ok: false, resolvedPath, httpStatus, ...unsupported };
      return { ok: true, result: { models, resolvedPath }, httpStatus };
    } catch (error) {
      return { ok: false, resolvedPath, httpStatus, ...failureDiagnostic(error) };
    }
  }
  throw new RequestError('MODEL_DISCOVERY_FAILED', '未配置模型目录路径。', 502);
}

export async function discoverPlatformModelsWithMeta(
  platform: DirectoryPlatform, apiKey: string, transport = createModelFetch,
): Promise<DiscoveryResult> {
  const probe = await probeDirectory(platform, apiKey, transport);
  if (!probe.ok) throw new RequestError('MODEL_DISCOVERY_FAILED', probe.message, 502);
  return probe.result;
}

export async function discoverPlatformModels(
  platform: DirectoryPlatform, apiKey: string, transport = createModelFetch,
): Promise<DiscoveredModel[]> {
  return (await discoverPlatformModelsWithMeta(platform, apiKey, transport)).models;
}

export async function testPlatformConnection(
  platform: DirectoryPlatform, apiKey: string, transport = createModelFetch,
): Promise<PlatformConnectionTestResult> {
  const startedAt = Date.now();
  const probe = await probeDirectory(platform, apiKey, transport);
  const latencyMs = Math.max(0, Date.now() - startedAt);
  if (!probe.ok) return { ...probe, latencyMs };
  const { models, resolvedPath } = probe.result;
  return {
    ok: true, latencyMs, httpStatus: probe.httpStatus, discoveredCount: models.length, resolvedPath,
    message: `模型目录 ${resolvedPath} 可访问，发现 ${models.length} 个模型。`,
  };
}
