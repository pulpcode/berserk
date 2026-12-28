import { existsSync, readFileSync } from 'node:fs';

export const defaultSandboxBindingPath = new URL('../../../../release/sandbox-image.json', import.meta.url);

export type SupportedDockerPlatform = 'linux/amd64' | 'linux/arm64';

export interface BoundImageSpec {
  image: string;
  /** Local image ID (`sha256:...`) recorded by offline packaging when `image` is a tag without `@sha256:`. */
  imageId?: string;
}

export interface PlatformImageBindings {
  runtime: BoundImageSpec;
  scanner?: BoundImageSpec;
  browser?: BoundImageSpec;
}

export interface NormalizedSandboxManifest {
  platforms: Partial<Record<SupportedDockerPlatform, PlatformImageBindings>>;
}

const imageNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/;
const repoDigestPattern = /@sha256:[a-f0-9]{64}$/;
const imageIdPattern = /^sha256:[a-f0-9]{64}$/;

export function normalizeDockerPlatform(raw: string | undefined): SupportedDockerPlatform | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'linux/amd64' || trimmed === 'amd64' || trimmed === 'x86_64' || trimmed === 'x64') return 'linux/amd64';
  if (trimmed === 'linux/arm64' || trimmed === 'arm64' || trimmed === 'aarch64') return 'linux/arm64';
  return undefined;
}

export function isRemoteRegistryImage(image: string): boolean {
  const firstSlash = image.indexOf('/');
  if (firstSlash <= 0) return false;
  const firstSegment = image.slice(0, firstSlash);
  return firstSegment.includes('.') || firstSegment.includes(':') || firstSegment === 'localhost';
}

function parseBoundImageSpec(value: unknown, label: string): BoundImageSpec {
  if (typeof value === 'string') {
    return parseBoundImageSpec({ image: value }, label);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`release/sandbox-image.json 中的 ${label} 绑定格式无效。`);
  }
  const record = value as { image?: unknown; imageId?: unknown };
  if (typeof record.image !== 'string' || !imageNamePattern.test(record.image)) {
    throw new Error(`release/sandbox-image.json 中的 ${label} 镜像名称无效。`);
  }
  if (record.imageId !== undefined && (typeof record.imageId !== 'string' || !imageIdPattern.test(record.imageId))) {
    throw new Error(`release/sandbox-image.json 中的 ${label} imageId 须为 sha256:<64位十六进制>。`);
  }
  if (!repoDigestPattern.test(record.image) && !record.imageId) {
    throw new Error(`release/sandbox-image.json 中的 ${label} 须绑定镜像仓库 @sha256 摘要或离线构建 imageId。`);
  }
  return {
    image: record.image,
    ...(typeof record.imageId === 'string' ? { imageId: record.imageId } : {}),
  };
}

export function loadSandboxReleaseManifest(path: URL = defaultSandboxBindingPath): NormalizedSandboxManifest {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error('缺少 release/sandbox-image.json，请检出包含镜像摘要的正式发布版本或使用离线打包脚本生成。');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('release/sandbox-image.json 不是合法的 JSON 文件。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('release/sandbox-image.json 内容格式无效。');
  }
  const obj = parsed as Record<string, unknown>;

  if (obj.platforms !== undefined) {
    if (!obj.platforms || typeof obj.platforms !== 'object' || Array.isArray(obj.platforms)) {
      throw new Error('release/sandbox-image.json 的 platforms 字段须为平台映射对象。');
    }
    const platforms: Partial<Record<SupportedDockerPlatform, PlatformImageBindings>> = {};
    for (const [rawPlatform, entry] of Object.entries(obj.platforms as Record<string, unknown>)) {
      const normalized = normalizeDockerPlatform(rawPlatform);
      if (!normalized || rawPlatform !== normalized) {
        throw new Error(`release/sandbox-image.json 包含不受支持的平台键 ${rawPlatform}（仅支持 linux/amd64 或 linux/arm64）。`);
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error(`release/sandbox-image.json 中 ${normalized} 的配置格式无效。`);
      }
      const item = entry as { runtime?: unknown; scanner?: unknown; browser?: unknown };
      platforms[normalized] = {
        runtime: parseBoundImageSpec(item.runtime, `${normalized}.runtime`),
        ...(item.scanner !== undefined ? { scanner: parseBoundImageSpec(item.scanner, `${normalized}.scanner`) } : {}),
        ...(item.browser !== undefined ? { browser: parseBoundImageSpec(item.browser, `${normalized}.browser`) } : {}),
      };
    }
    if (!Object.keys(platforms).length) {
      throw new Error('release/sandbox-image.json 至少需要声明一个平台的镜像绑定。');
    }
    return { platforms };
  }

  // Backward compatibility for Schema v1: { image, platform, imageId?, scannerImage?, scannerImageId? }
  const platform = typeof obj.platform === 'string' ? normalizeDockerPlatform(obj.platform) : undefined;
  if (!platform || obj.platform !== platform) {
    throw new Error('release/sandbox-image.json 须声明受支持的平台（linux/amd64 或 linux/arm64）。');
  }
  const runtime = parseBoundImageSpec({ image: obj.image, imageId: obj.imageId }, 'runtime');
  const scanner = obj.scannerImage !== undefined
    ? parseBoundImageSpec({ image: obj.scannerImage, imageId: obj.scannerImageId }, 'scanner')
    : undefined;
  const browser = obj.browserImage !== undefined
    ? parseBoundImageSpec({ image: obj.browserImage, imageId: obj.browserImageId }, 'browser')
    : undefined;
  return { platforms: { [platform]: { runtime, ...(scanner ? { scanner } : {}), ...(browser ? { browser } : {}) } } };
}

export function resolveTargetDockerPlatform(
  env: NodeJS.ProcessEnv = process.env,
  explicitPlatform?: string,
): SupportedDockerPlatform {
  const candidate = explicitPlatform ?? (env.LAB_DOCKER_PLATFORM?.trim() || process.arch);
  const resolved = normalizeDockerPlatform(candidate);
  if (!resolved) {
    throw new Error(`当前运行架构 ${candidate} 不在受支持的容器平台范围内（仅支持 linux/amd64 与 linux/arm64）。`);
  }
  return resolved;
}

export function resolvePlatformImageBindings(
  env: NodeJS.ProcessEnv = process.env,
  path: URL = defaultSandboxBindingPath,
  explicitPlatform?: string,
): { platform: SupportedDockerPlatform; bindings: PlatformImageBindings } {
  const manifest = loadSandboxReleaseManifest(path);
  const platform = resolveTargetDockerPlatform(env, explicitPlatform);
  const bindings = manifest.platforms[platform];
  if (!bindings) {
    throw new Error(`release/sandbox-image.json 未包含平台 ${platform} 的沙盒镜像绑定，请在该架构环境构建离线包或补齐多架构镜像清单。`);
  }
  return { platform, bindings };
}

function immutableImage(spec: BoundImageSpec): string {
  return repoDigestPattern.test(spec.image) ? spec.image : spec.imageId ?? spec.image;
}

export function sandboxReleaseEnv(
  env: NodeJS.ProcessEnv = process.env,
  path: URL = defaultSandboxBindingPath,
  explicitPlatform?: string,
): NodeJS.ProcessEnv {
  if (env.LAB_EXECUTION_ENABLED === 'false' && env.LAB_MANAGED_BROWSER_ENABLED !== 'true') return env;

  const { bindings } = resolvePlatformImageBindings(env, path, explicitPlatform);
  if (env.LAB_EXECUTION_IMAGE !== undefined && env.LAB_EXECUTION_IMAGE !== '' && env.LAB_EXECUTION_IMAGE !== bindings.runtime.image) {
    throw new Error('LAB_EXECUTION_IMAGE 与发行版本的镜像摘要冲突，请移除该覆盖配置。');
  }
  if (bindings.scanner && env.LAB_SKILL_SCANNER_IMAGE !== undefined && env.LAB_SKILL_SCANNER_IMAGE !== '' && env.LAB_SKILL_SCANNER_IMAGE !== bindings.scanner.image) {
    throw new Error('LAB_SKILL_SCANNER_IMAGE 与发行版本的扫描镜像摘要冲突，请移除该覆盖配置。');
  }
  if (bindings.browser && env.LAB_MANAGED_BROWSER_IMAGE !== undefined && env.LAB_MANAGED_BROWSER_IMAGE !== '' && env.LAB_MANAGED_BROWSER_IMAGE !== bindings.browser.image) {
    throw new Error('LAB_MANAGED_BROWSER_IMAGE 与发行版本的托管浏览器镜像摘要冲突，请移除该覆盖配置。');
  }
  return {
    ...env,
    LAB_EXECUTION_IMAGE: immutableImage(bindings.runtime),
    ...(bindings.scanner ? { LAB_SKILL_SCANNER_IMAGE: immutableImage(bindings.scanner) } : {}),
    ...(bindings.browser ? { LAB_MANAGED_BROWSER_IMAGE: immutableImage(bindings.browser) } : {}),
  };
}

export function managedSandboxReleaseEnv(
  env: NodeJS.ProcessEnv = process.env,
  path: URL = defaultSandboxBindingPath,
  explicitPlatform?: string,
): NodeJS.ProcessEnv {
  const marker = new URL('.managed-deployment', path);
  return existsSync(marker) ? sandboxReleaseEnv(env, path, explicitPlatform) : env;
}
