import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveHostMountSource } from '../src/execution/host-mount.js';
import { loadServerConfig } from '../src/server/config.js';
import { normalizeServerEnv } from '../src/server/env-bootstrap.js';
import {
  isRemoteRegistryImage,
  loadSandboxReleaseManifest,
  normalizeDockerPlatform,
  resolvePlatformImageBindings,
  sandboxReleaseEnv,
  type BoundImageSpec,
  type SupportedDockerPlatform,
} from '../src/server/sandbox-release.js';

function detectDockerDaemonPlatform(env: NodeJS.ProcessEnv): SupportedDockerPlatform {
  let output: string;
  try {
    output = execFileSync('docker', ['version', '--format', '{{.Server.Version}}|{{.Server.Os}}|{{.Server.Arch}}'], {
      encoding: 'utf8',
    }).trim();
  } catch {
    throw new Error('沙盒已启用，请启动 Docker 并确认当前运行账号可访问宿主机 Docker 服务。');
  }
  if (!output || output.startsWith('<no value>')) {
    throw new Error('沙盒已启用，请启动 Docker 并确认当前运行账号可访问宿主机 Docker 服务。');
  }
  if (output.includes('|')) {
    const [serverVersion, serverOs, serverArch] = output.split('|');
    if (!serverVersion || serverVersion === '<no value>') {
      throw new Error('沙盒已启用，请启动 Docker 并确认当前运行账号可访问宿主机 Docker 服务。');
    }
    if (serverOs && serverOs !== '<no value>' && serverOs.trim() !== 'linux') {
      throw new Error(`执行沙盒需要 Linux Docker 守护进程（当前为 ${serverOs}）。`);
    }
    const detected = normalizeDockerPlatform(serverArch);
    if (detected) return detected;
  }
  const fallback = normalizeDockerPlatform(env.LAB_DOCKER_PLATFORM || process.arch);
  if (!fallback) {
    throw new Error('无法识别受支持的容器架构（仅支持 linux/amd64 与 linux/arm64）。');
  }
  return fallback;
}

function ensureImageReady(
  spec: BoundImageSpec,
  platform: SupportedDockerPlatform,
  docker: (...args: string[]) => void,
): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/.test(spec.image)) {
    throw new Error(`执行镜像名称无效：${spec.image}`);
  }
  let inspectOutput: string | undefined;
  try {
    inspectOutput = execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}|{{json .RepoDigests}}', spec.image], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    inspectOutput = undefined;
  }

  if (inspectOutput !== undefined) {
    if (inspectOutput.includes('|')) {
      const [actualId, digestsJson] = inspectOutput.split('|');
      if (spec.imageId && actualId && actualId !== '<no value>' && actualId !== spec.imageId) {
        throw new Error(`本地镜像 ${spec.image} 的 ID（${actualId}）与发布清单锁定的 ${spec.imageId} 不一致，请重新导入对应版本的离线镜像包。`);
      }
      const digestMatch = spec.image.match(/@sha256:[a-f0-9]{64}$/);
      if (digestMatch && digestsJson && digestsJson !== 'null') {
        try {
          const digests = JSON.parse(digestsJson) as unknown;
          if (Array.isArray(digests) && digests.length > 0 && !digests.some(item => typeof item === 'string' && item.endsWith(digestMatch[0]))) {
            throw new Error(`本地镜像摘要与发布清单 ${spec.image} 不一致。`);
          }
        } catch (error) {
          if (error instanceof Error && error.message.includes('不一致')) throw error;
        }
      }
    }
    return;
  }

  if (!isRemoteRegistryImage(spec.image)) {
    throw new Error(`本地未找到离线镜像 ${spec.image}，请先导入交付包中的离线镜像（docker load）。`);
  }
  try {
    docker('pull', `--platform=${platform}`, spec.image);
  } catch {
    throw new Error(`无法拉取镜像 ${spec.image}，请检查网络连接或先导入离线镜像包。`);
  }
}

export function deployPreflight(
  rawEnv: NodeJS.ProcessEnv = process.env,
  bindingPath?: URL,
  options: { allowAuthEnvInInput?: boolean } = {},
) {
  const env = normalizeServerEnv(rawEnv);
  if (!options.allowAuthEnvInInput && ['LAB_AUTH_MODE', 'LAB_SESSION_SECRET', 'LAB_DATA_DIR'].some(key => env[key] !== undefined)) {
    throw new Error('instance.env 中的认证与数据目录由 auth.env 管理。');
  }
  if (env.LAB_EXECUTION_ENABLED === 'false' && env.LAB_MANAGED_BROWSER_ENABLED !== 'true') {
    const { port } = loadServerConfig({ ...env, LAB_SESSION_SECRET: env.LAB_SESSION_SECRET || 'preflight-only-configuration-value' });
    return port;
  }

  const manifest = loadSandboxReleaseManifest(bindingPath);
  const allEntries = Object.values(manifest.platforms).filter((item): item is NonNullable<typeof item> => Boolean(item));
  if (env.LAB_EXECUTION_IMAGE !== undefined && !allEntries.some(item => item.runtime.image === env.LAB_EXECUTION_IMAGE)) {
    throw new Error('LAB_EXECUTION_IMAGE 与发行版本的镜像摘要冲突，请移除该覆盖配置。');
  }
  if (env.LAB_SKILL_SCANNER_IMAGE !== undefined && allEntries.some(item => item.scanner) && !allEntries.some(item => item.scanner?.image === env.LAB_SKILL_SCANNER_IMAGE)) {
    throw new Error('LAB_SKILL_SCANNER_IMAGE 与发行版本的扫描镜像摘要冲突，请移除该覆盖配置。');
  }
  if (env.LAB_MANAGED_BROWSER_IMAGE !== undefined && allEntries.some(item => item.browser) && !allEntries.some(item => item.browser?.image === env.LAB_MANAGED_BROWSER_IMAGE)) {
    throw new Error('LAB_MANAGED_BROWSER_IMAGE 与发行版本的托管浏览器镜像摘要冲突，请移除该覆盖配置。');
  }

  const docker = (...args: string[]) => execFileSync('docker', args, { stdio: ['ignore', 2, 2] });
  const daemonPlatform = detectDockerDaemonPlatform(env);
  const { bindings } = resolvePlatformImageBindings(env, bindingPath, daemonPlatform);
  const effectiveEnv = sandboxReleaseEnv(env, bindingPath, daemonPlatform);
  const { dataDir, execution, managedBrowser, port } = loadServerConfig({
    ...effectiveEnv,
    LAB_SESSION_SECRET: effectiveEnv.LAB_SESSION_SECRET || 'preflight-only-configuration-value',
  });

  if (execution?.enabled) {
    ensureImageReady(bindings.runtime, daemonPlatform, docker);
    docker(
      'run', '--rm', '--pull=never', `--platform=${daemonPlatform}`, '--network=none', '--read-only',
      '--user', `${execution.uid}:${execution.gid}`,
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--entrypoint', '/bin/sh',
      execution.image, '-c', 'test "$(id -u)" -ne 0',
    );

    if (bindings.scanner) {
      ensureImageReady(bindings.scanner, daemonPlatform, docker);
      docker(
        'run', '--rm', '--pull=never', `--platform=${daemonPlatform}`, '--network=none', '--read-only',
        '--user', `${execution.uid}:${execution.gid}`,
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--entrypoint', '/bin/sh',
        effectiveEnv.LAB_SKILL_SCANNER_IMAGE!, '-c', 'test "$(id -u)" -ne 0 && command -v semgrep >/dev/null',
      );
    }

    if (execution.hostMountMapping) {
      const tmpBase = join(dataDir, 'tmp');
      mkdirSync(tmpBase, { recursive: true, mode: 0o700 });
      const probeDir = join(tmpBase, `preflight-mount-${randomUUID()}`);
      const token = randomUUID();
      mkdirSync(probeDir, { mode: 0o755 });
      try {
        writeFileSync(join(probeDir, '.probe'), token, { mode: 0o644 });
        const hostProbeDir = resolveHostMountSource(realpathSync(probeDir), execution.hostMountMapping);
        try {
          docker(
            'run', '--rm', '--pull=never', `--platform=${daemonPlatform}`, '--network=none', '--read-only',
            '--user', `${execution.uid}:${execution.gid}`,
            '--cap-drop=ALL', '--security-opt=no-new-privileges',
            '--mount', `type=bind,src=${hostProbeDir},dst=/workspace,readonly`,
            '--entrypoint', '/bin/sh', execution.image,
            '-c', `test "$(cat /workspace/.probe 2>/dev/null)" = "${token}"`,
          );
        } catch {
          throw new Error('宿主机挂载目录校验失败：请确认 LAB_HOST_DATA_DIR 与宿主机挂载到容器数据目录的真实绝对路径一致，且目录权限允许非 root 容器读取。');
        }
      } finally {
        rmSync(probeDir, { recursive: true, force: true });
      }
    }
  }

  if (managedBrowser?.enabled) {
    if (!bindings.browser) {
      throw new Error('已启用托管浏览器（LAB_MANAGED_BROWSER_ENABLED=true），但 release/sandbox-image.json 未绑定托管浏览器镜像。');
    }
    ensureImageReady(bindings.browser, daemonPlatform, docker);
    docker(
      'run', '--rm', '--pull=never', `--platform=${daemonPlatform}`, '--network=none', '--read-only',
      '--user', `${managedBrowser.uid}:${managedBrowser.gid}`,
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--entrypoint', '/bin/sh',
      managedBrowser.image, '-c', 'test "$(id -u)" -ne 0 && command -v chrome-headless-shell >/dev/null && test -r /opt/axon-browser/browser-container-bridge.py',
    );
  }
  return port;
}

if (import.meta.main) {
  console.log(deployPreflight(process.env, undefined, { allowAuthEnvInInput: process.argv.includes('--allow-auth-env') }));
}
