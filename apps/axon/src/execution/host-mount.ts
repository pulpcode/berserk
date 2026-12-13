import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, posix, resolve } from 'node:path';

export interface HostMountMapping {
  /** Container-side primary data root (corresponds to main LAB_DATA_DIR). */
  containerRoot: string;
  /** Host-side directory bind-mounted at containerRoot (LAB_HOST_DATA_DIR). */
  hostRoot: string;
}

// Preserve the trial directory suffix even when the parent and trial share a mount.
export function sandboxInstanceId(dataDir: string, mapping?: HostMountMapping): string {
  const root = mapping ? resolveHostMountSource(realpathSync(dataDir), mapping) : dataDir;
  return createHash('sha256').update(root).digest('hex').slice(0, 24);
}

export function normalizeHostMountRoot(rawPath: string, variableName = 'LAB_HOST_DATA_DIR'): string {
  if (!rawPath || !isAbsolute(rawPath) || rawPath.includes(',') || /[\r\n\0]/.test(rawPath)) {
    throw new Error(`${variableName} 必须是不含逗号或控制字符的规范绝对路径。`);
  }
  const normalized = posix.normalize(rawPath).replace(/\/+$/, '') || '/';
  if (normalized === '/') {
    throw new Error(`${variableName} 不能为系统根目录 /。`);
  }
  return normalized;
}

/**
 * Translates a container-side real path inside `containerRoot` into the matching
 * host path for Docker-out-of-Docker (`--mount type=bind,src=...`).
 *
 * Fails closed if `mapping` is active and `localRealPath` is outside `containerRoot`,
 * preventing the host Docker daemon from silently creating empty root-owned directories.
 */
export function resolveHostMountSource(localRealPath: string, mapping?: HostMountMapping): string {
  if (!isAbsolute(localRealPath) || localRealPath.includes(',') || /[\r\n\0]/.test(localRealPath)) {
    throw new Error('执行挂载目录路径无效。');
  }
  if (!mapping) return localRealPath;

  const hostRoot = normalizeHostMountRoot(mapping.hostRoot);
  let containerRootReal: string;
  try {
    containerRootReal = realpathSync(resolve(mapping.containerRoot));
  } catch {
    containerRootReal = resolve(mapping.containerRoot);
  }
  const prefix = containerRootReal.replace(/\/+$/, '');
  if (localRealPath === prefix) return hostRoot;
  if (localRealPath.startsWith(`${prefix}/`)) {
    const suffix = localRealPath.slice(prefix.length);
    return `${hostRoot}${suffix}`;
  }
  throw new Error(`容器挂载路径 ${localRealPath} 不在受控数据目录 ${prefix} 下，无法映射至宿主机路径。`);
}
