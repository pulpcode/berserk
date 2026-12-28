import { spawn, spawnSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { loadSandboxReleaseManifest, sandboxReleaseEnv } from '../../src/server/sandbox-release.js';

const appRoot = fileURLToPath(new URL('../../', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const bridgeScript = fileURLToPath(new URL('../../browser-image/browser-container-bridge.py', import.meta.url));
const dockerfilePath = fileURLToPath(new URL('../../browser-image/Dockerfile', import.meta.url));
const entrypointPath = fileURLToPath(new URL('../../browser-image/entrypoint.sh', import.meta.url));
const packDeliveryScript = join(repoRoot, 'scripts', 'release', 'pack-delivery.sh');

test('sandbox-release supports optional browser image binding and detects conflicts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-browser-manifest-'));
  const manifestPath = join(root, 'sandbox-image.json');
  const runtimeId = `sha256:${'1'.repeat(64)}`;
  const browserId = `sha256:${'2'.repeat(64)}`;
  const browserDigest = `ghcr.io/example/axon-browser-runtime@sha256:${'3'.repeat(64)}`;
  try {
    await writeFile(manifestPath, JSON.stringify({
      schemaVersion: 2,
      platforms: {
        'linux/amd64': {
          runtime: { image: 'axon-file-runtime:1.0.0', imageId: runtimeId },
          browser: { image: 'axon-browser-runtime:1.0.0', imageId: browserId },
        },
        'linux/arm64': {
          runtime: { image: 'axon-file-runtime:1.0.0', imageId: runtimeId },
          browser: { image: browserDigest },
        },
      },
    }));

    const parsed = loadSandboxReleaseManifest(pathToFileURL(manifestPath));
    expect(parsed.platforms['linux/amd64']?.browser).toEqual({
      image: 'axon-browser-runtime:1.0.0',
      imageId: browserId,
    });
    expect(parsed.platforms['linux/arm64']?.browser).toEqual({ image: browserDigest });

    expect(sandboxReleaseEnv({}, pathToFileURL(manifestPath), 'amd64')).toMatchObject({
      LAB_EXECUTION_IMAGE: runtimeId,
      LAB_MANAGED_BROWSER_IMAGE: browserId,
    });
    expect(sandboxReleaseEnv({}, pathToFileURL(manifestPath), 'arm64')).toMatchObject({
      LAB_MANAGED_BROWSER_IMAGE: browserDigest,
    });
    expect(() => sandboxReleaseEnv({ LAB_MANAGED_BROWSER_IMAGE: 'axon-browser-runtime:other' }, pathToFileURL(manifestPath), 'amd64'))
      .toThrow('LAB_MANAGED_BROWSER_IMAGE 与发行版本的托管浏览器镜像摘要冲突');

    // Backward-compatible manifest without browser field still succeeds
    await writeFile(manifestPath, JSON.stringify({
      schemaVersion: 2,
      platforms: {
        'linux/amd64': {
          runtime: { image: 'axon-file-runtime:1.0.0', imageId: runtimeId },
        },
      },
    }));
    const withoutBrowser = sandboxReleaseEnv({}, pathToFileURL(manifestPath), 'amd64');
    expect(withoutBrowser.LAB_EXECUTION_IMAGE).toBe(runtimeId);
    expect(withoutBrowser.LAB_MANAGED_BROWSER_IMAGE).toBeUndefined();

    // Malformed browser imageId fails closed
    await writeFile(manifestPath, JSON.stringify({
      schemaVersion: 2,
      platforms: {
        'linux/amd64': {
          runtime: { image: 'axon-file-runtime:1.0.0', imageId: runtimeId },
          browser: { image: 'axon-browser-runtime:1.0.0', imageId: 'sha256:bad' },
        },
      },
    }));
    expect(() => loadSandboxReleaseManifest(pathToFileURL(manifestPath))).toThrow('imageId');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('deploy-preflight validates browser image only when enabled and rejects mismatched imageId', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-browser-preflight-'));
  const binding = join(root, 'sandbox-image.json');
  const log = join(root, 'docker.log');
  const runtimeId = `sha256:${'a'.repeat(64)}`;
  const browserId = `sha256:${'b'.repeat(64)}`;
  try {
    await writeFile(binding, JSON.stringify({
      schemaVersion: 2,
      platforms: {
        'linux/amd64': {
          runtime: { image: 'axon-file-runtime:1.0.0', imageId: runtimeId },
          browser: { image: 'axon-browser-runtime:1.0.0', imageId: browserId },
        },
      },
    }));
    await writeFile(join(root, 'docker'), [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$DOCKER_LOG"',
      'case "$1" in',
      '  version) printf "27.0.0|linux|x86_64\\n"; exit 0;;',
      '  image)',
      '    case "$5" in',
      `      axon-file-runtime:1.0.0) printf "${runtimeId}|[]\\n"; exit 0;;`,
      `      axon-browser-runtime:1.0.0) printf "\${BROWSER_ACTUAL_ID:-${browserId}}|[]\\n"; exit 0;;`,
      '      *) exit 1;;',
      '    esac;;',
      '  run) exit 0;;',
      'esac',
    ].join('\n'), { mode: 0o700 });

    const run = (extra: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [
      '--import', 'tsx', '--input-type=module', '--eval',
      `import { pathToFileURL } from 'node:url';
       import { deployPreflight } from './scripts/deploy-preflight.ts';
       console.log(deployPreflight(process.env, pathToFileURL(process.argv[1]), { allowAuthEnvInInput: true }));`,
      binding,
    ], {
      cwd: appRoot,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, DOCKER_LOG: log, PORT: '4316', ...extra },
    });

    const ok = run({ LAB_MANAGED_BROWSER_ENABLED: 'true' });
    expect(ok.status, ok.stderr).toBe(0);
    expect(await (await import('node:fs/promises')).readFile(log, 'utf8')).toContain('chrome-headless-shell');

    // Bug #5 regression: LAB_EXECUTION_ENABLED=false + LAB_MANAGED_BROWSER_ENABLED=true still runs browser probe
    await writeFile(log, '');
    const browserOnly = run({ LAB_EXECUTION_ENABLED: 'false', LAB_MANAGED_BROWSER_ENABLED: 'true' });
    expect(browserOnly.status, browserOnly.stderr).toBe(0);
    expect(await (await import('node:fs/promises')).readFile(log, 'utf8')).toContain('chrome-headless-shell');

    const mismatch = run({ LAB_MANAGED_BROWSER_ENABLED: 'true', BROWSER_ACTUAL_ID: `sha256:${'f'.repeat(64)}` });
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain('不一致');

    // Missing browser binding when LAB_MANAGED_BROWSER_ENABLED=true fails closed
    const noBrowserBinding = join(root, 'sandbox-image-no-browser.json');
    await writeFile(noBrowserBinding, JSON.stringify({
      schemaVersion: 2,
      platforms: { 'linux/amd64': { runtime: { image: 'axon-file-runtime:1.0.0', imageId: runtimeId } } },
    }));
    const missing = spawnSync(process.execPath, [
      '--import', 'tsx', '--input-type=module', '--eval',
      `import { pathToFileURL } from 'node:url';
       import { deployPreflight } from './scripts/deploy-preflight.ts';
       console.log(deployPreflight(process.env, pathToFileURL(process.argv[1]), { allowAuthEnvInInput: true }));`,
      noBrowserBinding,
    ], {
      cwd: appRoot,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, DOCKER_LOG: log, PORT: '4316', LAB_EXECUTION_ENABLED: 'false', LAB_MANAGED_BROWSER_ENABLED: 'true' },
    });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('未绑定托管浏览器镜像');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('browser-container-bridge.py safely reads/unlinks downloads and multiplexes CDP/proxy frames', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-browser-bridge-'));
  const dlDir = join(root, 'downloads');
  const outsideFile = join(root, 'secret.txt');
  try {
    await (await import('node:fs/promises')).mkdir(dlDir);
    await writeFile(join(dlDir, 'report.pdf'), '%PDF-1.4\nhello\n%%EOF');
    await writeFile(outsideFile, 'top-secret');
    await symlink(outsideFile, join(dlDir, 'link.pdf'));

    const py = (args: string[]) => spawnSync('python3', [bridgeScript, ...args], {
      env: { ...process.env, AXON_BROWSER_DOWNLOAD_DIR: dlDir },
    });

    const readOk = py(['--mode', 'read-download', 'report.pdf', '1024']);
    expect(readOk.status, readOk.stderr.toString()).toBe(0);
    expect(readOk.stdout.toString()).toBe('%PDF-1.4\nhello\n%%EOF');

    // Enforces max_bytes, rejects traversal, rejects symlink
    expect(py(['--mode', 'read-download', 'report.pdf', '4']).status).toBe(1);
    expect(py(['--mode', 'read-download', '../secret.txt', '1024']).status).toBe(1);
    expect(py(['--mode', 'read-download', 'link.pdf', '1024']).status).toBe(1);

    // Unlink removes regular download without touching outside file
    expect(py(['--mode', 'unlink-download', 'report.pdf']).status).toBe(0);
    await expect(stat(join(dlDir, 'report.pdf'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await stat(outsideFile)).isFile()).toBe(true);

    // Real stdio CDP bridge multiplex to a local TCP echo server
    const echoServer = createServer(socket => { socket.pipe(socket); });
    await new Promise<void>(resolve => echoServer.listen(0, '127.0.0.1', resolve));
    const echoPort = (echoServer.address() as { port: number }).port;
    const cdpChild = spawn('python3', [bridgeScript, '--mode', 'cdp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AXON_BROWSER_CDP_PORT: String(echoPort) },
    });
    const packFrame = (kind: number, connId: number, payload = Buffer.alloc(0)) => {
      const h = Buffer.alloc(9);
      h.writeUInt8(kind, 0);
      h.writeUInt32BE(connId, 1);
      h.writeUInt32BE(payload.length, 5);
      return Buffer.concat([h, payload]);
    };
    try {
      const received = await new Promise<string>((resolve, reject) => {
        let buf = Buffer.alloc(0);
        let opened = false;
        const timer = setTimeout(() => reject(new Error('cdp bridge timeout')), 5000);
        cdpChild.stdout.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          while (buf.length >= 9) {
            const kind = buf.readUInt8(0);
            const connId = buf.readUInt32BE(1);
            const len = buf.readUInt32BE(5);
            if (buf.length < 9 + len) break;
            const payload = buf.subarray(9, 9 + len);
            buf = buf.subarray(9 + len);
            if (kind === 0 && !opened) {
              opened = true;
              cdpChild.stdin.write(packFrame(1, 7));
              cdpChild.stdin.write(packFrame(2, 7, Buffer.from('ping-cdp')));
            } else if (kind === 2 && connId === 7) {
              clearTimeout(timer);
              resolve(payload.toString('utf8'));
              return;
            }
          }
        });
      });
      expect(received).toBe('ping-cdp');
    } finally {
      cdpChild.kill('SIGKILL');
      await new Promise<void>(resolve => echoServer.close(() => resolve()));
    }

    // Real stdio proxy bridge multiplex from a local TCP client
    const proxyPort = await new Promise<number>(resolve => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const port = (probe.address() as { port: number }).port;
        probe.close(() => resolve(port));
      });
    });
    const proxyChild = spawn('python3', [bridgeScript, '--mode', 'proxy'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AXON_BROWSER_PROXY_PORT: String(proxyPort) },
    });
    try {
      const clientReply = await new Promise<string>((resolve, reject) => {
        let buf = Buffer.alloc(0);
        let clientStarted = false;
        const timer = setTimeout(() => reject(new Error('proxy bridge timeout')), 5000);
        proxyChild.stdout.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          while (buf.length >= 9) {
            const kind = buf.readUInt8(0);
            const connId = buf.readUInt32BE(1);
            const len = buf.readUInt32BE(5);
            if (buf.length < 9 + len) break;
            const payload = buf.subarray(9, 9 + len);
            buf = buf.subarray(9 + len);
            if (kind === 0 && !clientStarted) {
              clientStarted = true;
              const sock = connect(proxyPort, '127.0.0.1', () => {
                sock.write('CONNECT example.com:443 HTTP/1.1\r\n\r\n');
              });
              const chunks: Buffer[] = [];
              sock.on('data', d => chunks.push(d));
              sock.on('end', () => {
                clearTimeout(timer);
                resolve(Buffer.concat(chunks).toString('utf8'));
              });
            } else if (kind === 2 && payload.toString('utf8').startsWith('CONNECT ')) {
              proxyChild.stdin.write(packFrame(2, connId, Buffer.from('HTTP/1.1 403 Denied\r\n\r\n')));
              proxyChild.stdin.write(packFrame(3, connId));
            }
          }
        });
      });
      expect(clientReply).toContain('403 Denied');
    } finally {
      proxyChild.kill('SIGKILL');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);

test('browser-image Dockerfile aligns with playwright-core browsers.json and coreBundle.js CfT URLs for Debian 12 amd64/arm64', async () => {
  const [browsersRaw, coreBundle, dockerfile, entrypoint] = await Promise.all([
    readFile(join(appRoot, 'node_modules/playwright-core/browsers.json'), 'utf8'),
    readFile(join(appRoot, 'node_modules/playwright-core/lib/coreBundle.js'), 'utf8'),
    readFile(dockerfilePath, 'utf8'),
    readFile(entrypointPath, 'utf8'),
  ]);

  const browsers = JSON.parse(browsersRaw) as { browsers: Array<{ name: string; revision: string; browserVersion?: string }> };
  const chs = browsers.browsers.find(b => b.name === 'chromium-headless-shell');
  expect(chs).toBeDefined();
  expect(chs!.revision).toBe('1243');
  expect(chs!.browserVersion).toBe('153.0.8010.12');

  // Verify Dockerfile ARG pins match playwright-core browsers.json exactly
  const revMatch = /^ARG HEADLESS_SHELL_REVISION=(\S+)$/m.exec(dockerfile);
  const verMatch = /^ARG HEADLESS_SHELL_VERSION=(\S+)$/m.exec(dockerfile);
  const cdnMatch = /^ARG PLAYWRIGHT_CDN=(\S+)$/m.exec(dockerfile);
  expect(revMatch?.[1]).toBe(chs!.revision);
  expect(verMatch?.[1]).toBe(chs!.browserVersion);
  expect(cdnMatch?.[1]).toBe('https://cdn.playwright.dev');

  // Verify Playwright coreBundle.js cftUrl layout & Debian 12 paths for both x64 and arm64
  expect(coreBundle).toContain('path: `builds/cft/${browserVersion}/${suffix}`');
  const chsSectionStart = coreBundle.indexOf('"chromium-headless-shell": {\n        "<unknown>"', coreBundle.indexOf('DOWNLOAD_PATHS ='));
  expect(chsSectionStart).toBeGreaterThan(0);
  const chsSection = coreBundle.slice(chsSectionStart, chsSectionStart + 1800);
  const d12X64 = /"debian12-x64":\s*cftUrl\("([^"]+)"\)/.exec(chsSection)?.[1];
  const d12Arm64 = /"debian12-arm64":\s*cftUrl\("([^"]+)"\)/.exec(chsSection)?.[1];
  expect(d12X64).toBe('linux64/chrome-headless-shell-linux64.zip');
  expect(d12Arm64).toBe('linux-arm64/chrome-headless-shell-linux-arm64.zip');
  expect(dockerfile).toContain(d12X64!);
  expect(dockerfile).toContain(d12Arm64!);

  // Execute the Dockerfile URL & binary resolution logic directly under /bin/sh for amd64, arm64, mirror overrides & invalid arch
  const resolveSnippetMatch = /case "\$\{arch\}"[\s\S]*?url="\$\{HEADLESS_SHELL_URL:-[^"]+\}";/.exec(dockerfile);
  expect(resolveSnippetMatch).toBeTruthy();
  const resolveSnippet = resolveSnippetMatch![0].replace(/\\\n/g, '\n');
  const runResolve = (env: Record<string, string>) => spawnSync('sh', ['-eu', '-c', `
    arch="\${TARGETARCH}"
    HEADLESS_SHELL_VERSION="\${HEADLESS_SHELL_VERSION:-${verMatch![1]}}"
    PLAYWRIGHT_CDN="\${PLAYWRIGHT_CDN:-${cdnMatch![1]}}"
    HEADLESS_SHELL_URL="\${HEADLESS_SHELL_URL:-}"
    ${resolveSnippet}
    printf '%s|%s\n' "\${url}" "\${bin_rel}"
  `], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env } });

  const amd64 = runResolve({ TARGETARCH: 'amd64' });
  expect(amd64.status, amd64.stderr).toBe(0);
  expect(amd64.stdout.trim()).toBe(
    `https://cdn.playwright.dev/builds/cft/${chs!.browserVersion}/${d12X64}|chrome-headless-shell-linux64/chrome-headless-shell`,
  );

  const arm64 = runResolve({ TARGETARCH: 'arm64' });
  expect(arm64.status, arm64.stderr).toBe(0);
  expect(arm64.stdout.trim()).toBe(
    `https://cdn.playwright.dev/builds/cft/${chs!.browserVersion}/${d12Arm64}|chrome-headless-shell-linux-arm64/chrome-headless-shell`,
  );

  // Mirror base override trims trailing slash cleanly
  const mirror = runResolve({ TARGETARCH: 'amd64', PLAYWRIGHT_CDN: 'https://mirror.intranet.local/pw/' });
  expect(mirror.status, mirror.stderr).toBe(0);
  expect(mirror.stdout.trim()).toBe(
    `https://mirror.intranet.local/pw/builds/cft/${chs!.browserVersion}/${d12X64}|chrome-headless-shell-linux64/chrome-headless-shell`,
  );

  // Direct archive URL override takes precedence
  const direct = runResolve({ TARGETARCH: 'arm64', HEADLESS_SHELL_URL: 'https://mirror.intranet.local/files/chs-arm64.zip' });
  expect(direct.status, direct.stderr).toBe(0);
  expect(direct.stdout.trim()).toBe('https://mirror.intranet.local/files/chs-arm64.zip|chrome-headless-shell-linux-arm64/chrome-headless-shell');

  // Unsupported architecture fails closed
  expect(runResolve({ TARGETARCH: 's390x' }).status).not.toBe(0);

  // Verify entrypoint.sh syntax and hardened loopback proxy bypass guard
  expect(spawnSync('sh', ['-n', entrypointPath], { encoding: 'utf8' }).status).toBe(0);
  expect(entrypoint).toContain('--remote-debugging-port=9222');
  expect(entrypoint).toContain('--remote-debugging-address=127.0.0.1');
  expect(entrypoint).toContain('--proxy-server=http://127.0.0.1:18080');
  expect(entrypoint).toContain('--proxy-bypass-list="<-loopback>"');
});

test('pack-delivery.sh --with-browser validates syntax, forwards browser mirror args, binds 4th image, and renders release notes', async () => {
  expect(spawnSync('bash', ['-n', packDeliveryScript], { encoding: 'utf8' }).status).toBe(0);
  const help = spawnSync('bash', [packDeliveryScript, '--help'], { encoding: 'utf8' });
  expect(help.status).toBe(0);
  expect(help.stdout).toContain('--with-browser');
  expect(help.stdout).toContain('--playwright-cdn');
  expect(help.stdout).toContain('--headless-shell-url');

  const root = await mkdtemp(join(tmpdir(), 'axon-pack-browser-'));
  const binDir = join(root, 'bin');
  const outDir = join(root, 'out');
  const dockerLog = join(root, 'docker.log');
  await mkdir(binDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  const appId = `sha256:${'1'.repeat(64)}`;
  const runtimeId = `sha256:${'2'.repeat(64)}`;
  const scannerId = `sha256:${'3'.repeat(64)}`;
  const browserId = `sha256:${'4'.repeat(64)}`;
  const fakeDocker = [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$FAKE_DOCKER_LOG"',
    'case "$1" in',
    '  info) exit 0;;',
    '  version) printf "amd64\\n"; exit 0;;',
    '  build) exit 0;;',
    '  image)',
    '    target="$5"',
    '    case "$target" in',
    `      axon-file-runtime:*) printf "${runtimeId}\\n"; exit 0;;`,
    `      axon-skill-scanner:*) printf "${scannerId}\\n"; exit 0;;`,
    `      axon-browser-runtime:*) printf "${browserId}\\n"; exit 0;;`,
    `      axon:*) printf "${appId}\\n"; exit 0;;`,
    '      *) exit 1;;',
    '    esac;;',
    '  save) printf "fake-tar-bytes"; exit 0;;',
    '  *) exit 0;;',
    'esac',
  ].join('\n');

  try {
    await writeFile(join(binDir, 'docker'), fakeDocker, { mode: 0o755 });
    const res = spawnSync('bash', [
      packDeliveryScript,
      '--arch', 'amd64',
      '--version', '9.9.9-test',
      '--output', outDir,
      '--with-browser',
      '--skip-probes',
      '--no-archive',
      '--playwright-cdn', 'https://mirror.intranet.local/pw',
      '--headless-shell-url', 'https://mirror.intranet.local/chs.zip',
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, FAKE_DOCKER_LOG: dockerLog },
    });
    expect(res.status, res.stderr || res.stdout).toBe(0);

    const logText = await readFile(dockerLog, 'utf8');
    expect(logText).toContain('--build-arg PLAYWRIGHT_CDN=https://mirror.intranet.local/pw');
    expect(logText).toContain('--build-arg HEADLESS_SHELL_URL=https://mirror.intranet.local/chs.zip');
    expect(logText).toContain('save axon:9.9.9-test axon-file-runtime:9.9.9-test axon-skill-scanner:9.9.9-test axon-browser-runtime:9.9.9-test');

    const bundleDir = join(outDir, 'axon-9.9.9-test-amd64');
    const manifest = JSON.parse(await readFile(join(bundleDir, 'release-manifest.json'), 'utf8')) as {
      images: Record<string, { image: string; imageId: string }>;
    };
    expect(manifest.images.browser).toEqual({
      image: 'axon-browser-runtime:9.9.9-test',
      imageId: browserId,
    });

    const releaseNotes = await readFile(join(bundleDir, '版本说明.md'), 'utf8');
    expect(releaseNotes).toContain('托管浏览器');
    expect(releaseNotes).toContain('axon-browser-runtime:9.9.9-test');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
