import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { AccessStore } from '../src/access/store.js';
import { loadBackgroundConfig } from '../src/background/config.js';
import { loadContextConfig } from '../src/context/config.js';
import { SessionService } from '../src/session/session-service.js';
import { sandboxReleaseEnv } from '../src/server/sandbox-release.js';
import { createApp } from '../src/server/app.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';

const app = fileURLToPath(new URL('../', import.meta.url));

test('scenario bootstrap enables exactly the preset, preserves existing sessions, and reports conflicts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-preset-'));
  const data = join(root, 'data');
  const config = join(root, 'config');
  await mkdir(config);
  const env = {
    ...process.env,
    LAB_CONTEXT_CONFIG: join(app, 'fixtures/scenario-demo/context.example.json'),
    LAB_BACKGROUND_CONFIG: join(app, 'fixtures/scenario-demo/background.example.json'),
    MOCK_CONTEXT_API_TOKEN: 'test-only-context-query-token',
    MOCK_CONTEXT_CONTROL_TOKEN: 'test-only-context-control-token',
    MOCK_INTEL_SOURCE_TOKEN: 'test-only-intelligence-source-token',
    MOCK_SITUATION_SOURCE_TOKEN: 'test-only-situation-source-token',
  };
  const run = (overrides: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [
    '--import', 'tsx', 'scripts/deploy-init.ts', '--preset', 'scenario', '--data-dir', data,
    '--config-dir', config, '--service-stopped',
  ], { cwd: app, env: { ...env, ...overrides }, encoding: 'utf8' });

  try {
    expect(run({ MOCK_CONTEXT_API_TOKEN: '' }).status).toBe(1);
    await expect(stat(data)).rejects.toMatchObject({ code: 'ENOENT' });

    const first = run();
    expect(first.status, first.stderr).toBe(0);
    const credentialsPath = join(config, 'initial-credentials.json');
    const authPath = join(config, 'auth.env');
    const credentials = await readFile(credentialsPath, 'utf8');
    const auth = await readFile(authPath, 'utf8');
    for (const path of [credentialsPath, authPath]) expect((await stat(path)).mode & 0o777).toBe(0o600);
    for (const password of Object.values(JSON.parse(credentials))) expect(first.stdout).not.toContain(password);

    const db = new DatabaseSync(join(data, 'collaboration', 'collaboration.sqlite'));
    try {
      const access = new AccessStore(db);
      expect(access.seats().map(seat => seat.id).sort()).toEqual([
        'seat-control', 'seat-director', 'seat-intelligence', 'seat-overall', 'seat-planning', 'seat-situation',
      ]);
      expect(access.loginUsers()).toMatchObject([{ name: '管理员席' }]);
      expect(access.identityForSeat('seat-director')).toMatchObject({ controlScenarios: true, canCollaborate: false });
      expect(access.identityForSeat('seat-overall')).toMatchObject({ viewWorkOverview: true, createPublicTask: true });
      const snapshot = () => db.prepare('SELECT username, seat_id, salt, password_hash FROM accounts ORDER BY username').all();
      const accounts = snapshot();
      db.prepare('INSERT INTO auth_sessions(id,user_id,expires,data) VALUES(?,?,?,?)')
        .run('retained-session', access.loginUsers()[0].id, Date.now() + 60_000, '{}');
      db.prepare("UPDATE seats SET responsibility='' WHERE id='seat-planning'").run();

      const retry = run();
      expect(retry.status, retry.stderr).toBe(0);
      expect(snapshot()).toEqual(accounts);
      expect(db.prepare('SELECT id FROM auth_sessions').all()).toEqual([{ id: 'retained-session' }]);
      expect(access.seats().find(seat => seat.id === 'seat-planning')?.responsibility).toBeTruthy();
      expect(await readFile(authPath, 'utf8')).toBe(auth);
      expect(await readFile(credentialsPath, 'utf8')).toBe(credentials);

      const context = (await loadContextConfig(env))!;
      const background = (await loadBackgroundConfig(env))!;
      const serverConfig = testConfig(data, { auth: { secret: 'test-only-signing-key-at-least-32-characters', sessionMs: 28_800_000 } });
      const { runtime } = await fakeRuntime(serverConfig, () => ({ text: '不应调用模型' }));
      const lab = await SessionService.create(serverConfig, runtime);
      vi.stubGlobal('fetch', async (input: URL) => {
        expect(input.pathname).toBe('/control/instances');
        return Response.json({ items: [], activeInstanceId: null, activeRevision: 0, hasMore: false, nextCursor: null });
      });
      const server = await createApp(lab, false, { config: background, env }, { config: context, env });
      try {
        expect((await server.inject('/api/health')).json()).toEqual({ ok: true });
        const bootstrap = await server.inject('/api/auth/session');
        const login = bootstrap.json();
        expect(login.loginSeats).toHaveLength(6);
        expect(login.loginUsers).toEqual(access.loginUsers());
        expect(lab.access!.identityForSeat('seat-control')).toMatchObject({ canIssueCommands: true });
        const result = await server.inject({ url: '/api/auth/login', method: 'POST',
          headers: { cookie: bootstrap.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; '),
            origin: 'http://localhost:4310', 'x-csrf-token': login.csrf },
          payload: { username: 'system-admin', password: JSON.parse(credentials)['system-admin'] },
        });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json().identity.role).toBe('administrator');
      } finally { vi.unstubAllGlobals(); await server.close(); }

      db.prepare("UPDATE seats SET name='手工改名' WHERE id='seat-planning'").run();
      const conflict = run();
      expect(conflict.status).toBe(1);
      expect(conflict.stderr).toContain('席位 seat-planning 与 scenario 预设冲突');
      expect(access.seatName('seat-planning')).toBe('手工改名');
      expect(snapshot()).toEqual(accounts);
    } finally { db.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('deployment pulls the release digest and reuses an exact cached image', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-docker-preflight-'));
  const log = join(root, 'docker.log');
  const binding = join(root, 'sandbox-image.json');
  const image = `ghcr.io/pulpcode/berserk-file-runtime@sha256:${'a'.repeat(64)}`;
  await writeFile(binding, JSON.stringify({ image, platform: 'linux/amd64' }));
  await writeFile(join(root, 'docker'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$DOCKER_TEST_LOG"',
    'case "$1" in',
    '  version) printf "26.1\\n"; exit "$DOCKER_TEST_STATUS";;',
    '  image) exit "$DOCKER_TEST_CACHE";;',
    '  pull) exit "$DOCKER_TEST_PULL";;',
    'esac',
  ].join('\n'), { mode: 0o700 });
  const run = (overrides: NodeJS.ProcessEnv = {}, path = binding) => spawnSync(process.execPath, [
    '--import', 'tsx', '--input-type=module', '--eval',
    `import { pathToFileURL } from 'node:url';
     import { deployPreflight } from './scripts/deploy-preflight.ts';
     Object.defineProperties(process, { platform: { value: 'linux' }, arch: { value: 'x64' } });
     const binding = pathToFileURL(process.argv[1]);
     const { managedSandboxReleaseEnv } = await import('./src/server/sandbox-release.ts');
     const startup = managedSandboxReleaseEnv(process.env, binding);
     const port = deployPreflight(process.env, binding);
     if (process.env.EXPECT_MANAGED_IMAGE && startup.LAB_EXECUTION_IMAGE !== process.env.EXPECT_MANAGED_IMAGE)
       throw new Error('服务启动未绑定已验证摘要');
     console.log(port);`, path,
  ], { cwd: app, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, PORT: '4316',
    DOCKER_TEST_LOG: log, DOCKER_TEST_STATUS: '0', DOCKER_TEST_CACHE: '1', DOCKER_TEST_PULL: '0', ...overrides } });
  try {
    const missing = join(root, 'missing.json');
    expect(run({}, missing).stderr).toContain('缺少 release/sandbox-image.json');
    const disabled = run({ LAB_EXECUTION_ENABLED: 'false' }, missing);
    expect(disabled.status, disabled.stderr).toBe(0);
    expect(run({ LAB_EXECUTION_IMAGE: 'berserk-file-runtime:w01-5' }).stderr).toContain('镜像摘要冲突');
    await expect(stat(log)).rejects.toMatchObject({ code: 'ENOENT' });

    const unavailable = run({ DOCKER_TEST_STATUS: '1' });
    expect(unavailable.status).toBe(1);
    expect(unavailable.stderr).toContain('沙盒已启用');

    await writeFile(log, '');
    const available = run();
    expect(available.status, available.stderr).toBe(0);
    expect(available.stdout.trim()).toBe('4316');
    expect(await readFile(log, 'utf8')).toContain(`pull --platform=linux/amd64 ${image}\n`);
    expect(await readFile(log, 'utf8')).toContain('run --rm --pull=never');

    await writeFile(log, '');
    await writeFile(join(root, '.managed-deployment'), '');
    const cached = run({ DOCKER_TEST_CACHE: '0', EXPECT_MANAGED_IMAGE: image });
    expect(cached.status, cached.stderr).toBe(0);
    expect(await readFile(log, 'utf8')).not.toMatch(/^pull /m);

    await writeFile(log, '');
    const failed = run({ DOCKER_TEST_PULL: '1' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain(`无法拉取镜像 ${image}`);
    expect(await readFile(log, 'utf8')).not.toMatch(/^run /m);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);

test('general manifest init, non-interactive password-stdin, arm64/offline binding and DooD mount probe work end-to-end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-dood-init-'));
  const data = join(root, 'data');
  const config = join(root, 'config');
  await mkdir(config, { mode: 0o700 });
  const initGeneral = () => spawnSync(process.execPath, [
    '--import', 'tsx', 'scripts/deploy-init.ts',
    '--manifest', join(app, 'fixtures/seat-deployment.example.json'),
    '--data-dir', data, '--config-dir', config, '--service-stopped',
  ], { cwd: app, encoding: 'utf8' });

  try {
    const first = initGeneral();
    expect(first.status, first.stderr).toBe(0);
    for (const file of ['auth.env', 'connector-keys.json', 'initial-credentials.json']) {
      expect((await stat(join(config, file))).mode & 0o777).toBe(0o600);
    }
    const rerun = initGeneral();
    expect(rerun.status, rerun.stderr).toBe(0);

    // Non-interactive --password-stdin account provisioning
    const newPass = 'NonInteractivePass#2026';
    const addAcct = spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/access-admin.ts', 'account',
      '--data-dir', data, '--auth-env', join(config, 'auth.env'),
      '--username', 'seat-b', '--name', '席位二', '--seat', 'seat-b', '--seat-name', '席位二',
      '--password-stdin', '--service-stopped',
    ], { cwd: app, input: `${newPass}\n`, encoding: 'utf8' });
    expect(addAcct.status, addAcct.stderr).toBe(0);
    expect(addAcct.stdout).not.toContain(newPass);

    // Schema v2 arm64 + offline imageId + LAB_HOST_DATA_DIR round-trip mount probe
    const binding = join(root, 'sandbox-v2.json');
    const runtimeId = `sha256:${'b'.repeat(64)}`;
    const scannerId = `sha256:${'c'.repeat(64)}`;
    await writeFile(binding, JSON.stringify({
      schemaVersion: 2,
      platforms: {
        'linux/arm64': {
          runtime: { image: 'axon-file-runtime:0.2.0', imageId: runtimeId },
          scanner: { image: 'axon-skill-scanner:0.2.0', imageId: scannerId },
        },
      },
    }));
    await writeFile(join(root, 'docker'), [
      '#!/bin/sh',
      'case "$1" in',
      '  version) printf "27.1.0|linux|aarch64\\n"; exit 0;;',
      '  image)',
      '    case "$5" in',
      `      axon-file-runtime:0.2.0) printf "${runtimeId}|[]\\n"; exit 0;;`,
      `      axon-skill-scanner:0.2.0) printf "${scannerId}|[]\\n"; exit 0;;`,
      '      *) exit 1;;',
      '    esac;;',
      '  run)',
      '    for arg in "$@"; do',
      '      case "$arg" in',
      '        type=bind,src=*,dst=/workspace,readonly)',
      '          src="${arg#type=bind,src=}"; src="${src%,dst=/workspace,readonly}"',
      '          [ -f "$src/.probe" ] || exit 1;;',
      '      esac',
      '    done',
      '    exit 0;;',
      'esac',
    ].join('\n'), { mode: 0o700 });

    expect(sandboxReleaseEnv({}, pathToFileURL(binding), 'arm64')).toMatchObject({
      LAB_EXECUTION_IMAGE: runtimeId, LAB_SKILL_SCANNER_IMAGE: scannerId,
    });
    const preflight = (hostDataDir: string) => spawnSync(process.execPath, [
      '--import', 'tsx', '--input-type=module', '--eval',
      `import { pathToFileURL } from 'node:url';
       import { deployPreflight } from './scripts/deploy-preflight.ts';
       console.log(deployPreflight(process.env, pathToFileURL(process.argv[1]), { allowAuthEnvInInput: true }));`,
      binding,
    ], {
      cwd: app,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, LAB_DATA_DIR: data, LAB_HOST_DATA_DIR: hostDataDir, PORT: '4316' },
    });

    // Matching host mount directory passes round-trip check
    const ok = preflight(data);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout.trim()).toBe('4316');

    // Mismatched LAB_HOST_DATA_DIR fails closed during preflight
    const bad = preflight(join(root, 'wrong-host-dir'));
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('LAB_HOST_DATA_DIR');

    // Host deploy.sh backup & restore preserve 0600 permissions on SQLite and secrets
    const instanceDir = join(root, 'instance');
    const instData = join(instanceDir, 'data');
    await mkdir(join(instData, 'collaboration'), { recursive: true, mode: 0o700 });
    await writeFile(join(instanceDir, '.env'), 'PORT=4316\nLAB_PUBLIC_ORIGIN=http://127.0.0.1:4316\n', { mode: 0o600 });
    await mkdir(join(instanceDir, 'config'), { mode: 0o700 });
    await writeFile(join(instanceDir, 'config', 'seats.json'), await readFile(join(app, 'fixtures/seat-deployment.example.json'), 'utf8'));
    for (const key of ['auth.env', 'connector-keys.json']) {
      await writeFile(join(instanceDir, 'config', key), 'original', { mode: 0o600 });
    }
    await writeFile(join(instData, 'model-settings.json'), '{"secret":"keep-0600"}\n', { mode: 0o600 });
    await writeFile(join(instData, 'collaboration', 'collaboration.sqlite'), 'sqlite-bytes', { mode: 0o600 });

    const repoDeploy = fileURLToPath(new URL('../../../deploy.sh', import.meta.url));
    await writeFile(join(instanceDir, 'deploy.sh'), await readFile(repoDeploy, 'utf8'), { mode: 0o755 });
    await writeFile(join(root, 'docker'), [
      '#!/bin/sh',
      'case "$1" in',
      '  compose) exit 0;;',
      '  version) printf "1.45\\n"; exit 0;;',
      'esac',
      'exit 0',
    ].join('\n'), { mode: 0o700 });

    const backupRes = spawnSync('bash', [join(instanceDir, 'deploy.sh'), 'backup'], {
      cwd: instanceDir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, DOCKER_SOCK_PATH: join(instanceDir, '.env') },
    });
    expect(backupRes.status, backupRes.stderr).toBe(0);
    const archiveMatch = backupRes.stdout.match(/备份至：(.+\.tar\.gz)/);
    expect(archiveMatch).toBeTruthy();
    const archivePath = archiveMatch![1].trim();
    expect((await stat(archivePath)).mode & 0o777).toBe(0o600);

    await writeFile(join(instData, 'model-settings.json'), '{"secret":"tampered"}\n', { mode: 0o644 });
    const restoreRes = spawnSync('bash', [join(instanceDir, 'deploy.sh'), 'restore', archivePath], {
      cwd: instanceDir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, DOCKER_SOCK_PATH: join(instanceDir, '.env') },
    });
    expect(restoreRes.status, restoreRes.stderr).toBe(0);
    expect(await readFile(join(instData, 'model-settings.json'), 'utf8')).toBe('{"secret":"keep-0600"}\n');
    expect((await stat(join(instData, 'model-settings.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(instData, 'collaboration', 'collaboration.sqlite'))).mode & 0o777).toBe(0o600);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 45_000);

test('host lifecycle keeps managed accounts and fails closed on stop or key loss', async () => {
  const root = await mkdtemp('/tmp/axon-lifecycle-');
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) => spawnSync('bash', ['deploy.sh', ...args], {
    cwd: root, encoding: 'utf8', input: 'Temp-test-password-123\n',
    env: { ...process.env, PATH: `${root}:${process.env.PATH}`, APP_ROOT: app, ...extra },
  });
  const ok = (...args: string[]) => {
    const result = run(args);
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  try {
    await mkdir(join(root, 'config'));
    await writeFile(join(root, '.env'), 'LAB_PUBLIC_ORIGIN=\nPORT=14316\n');
    await writeFile(join(root, 'config/seats.json'), await readFile(join(app, 'fixtures/seat-deployment.example.json')));
    await writeFile(join(root, 'deploy.sh'), await readFile(join(app, '../../deploy.sh')));
    await writeFile(join(root, 'curl'), '#!/bin/sh\nif [ ! -f ready ]; then touch ready; exit 56; fi\n', { mode: 0o755 });
    // Emulate Compose lifecycle only. Run the real CLI against a temporary SQLite database.
    await writeFile(join(root, 'docker'), `#!/bin/bash
set -eu
case "$1" in
  version) echo 1.45;;
  inspect) cat running;;
  compose)
    shift
    case "$1" in
      version) exit 0;;
      ps) if [ -f running ]; then echo container; fi;;
      stop) [ -z "\${FAIL_STOP:-}" ] || exit 1; echo false >running;;
      rm) rm -f running;;
      up) test "$LAB_PUBLIC_ORIGIN" = http://127.0.0.1:14316; echo true >running;;
      run)
        while [ "$1" != scripts/axon-ops.ts ]; do shift; done
        shift
        if [ "$1" = preflight ]; then exit 0; fi
        args=()
        for arg in "$@"; do
          case "$arg" in /data|/config*) arg="$PWD$arg";; esac
          args+=("$arg")
        done
        cd "$APP_ROOT"
        exec node --import tsx scripts/axon-ops.ts "\${args[@]}";;
      *) exit 2;;
    esac;;
  *) exit 2;;
esac
`, { mode: 0o755 });
    ok('up');
    const pending = join(root, 'data/.deployment-in-progress');
    ok('stop');
    await writeFile(pending, 'initializing\n');
    ok('up');
    await expect(stat(pending)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(run(['account', 'disable', '--username', 'seat-overall']).status).toBe(1);
    expect((await readFile(join(root, 'running'), 'utf8')).trim()).toBe('true');
    ok('stop');
    ok('account', 'account', '--username', 'operator-a', '--seat', 'seat-a', '--password-stdin');
    ok('account', 'disable', '--username', 'operator-a');
    ok('up');
    const archive = ok('upgrade').match(/备份至：(.+\.tar\.gz)/)![1];
    for (const args of [['backup'], ['restore', archive]]) {
      expect(run(args, { FAIL_STOP: 'yes' }).stderr).toContain('停服失败');
    }
    const key = join(root, 'config/connector-keys.json');
    const original = await readFile(key, 'utf8');
    await rm(key);
    expect(run(['upgrade']).stderr).toContain('恢复原密钥');
    await expect(stat(key)).rejects.toMatchObject({ code: 'ENOENT' });
    ok('restore', archive);
    expect(await readFile(key, 'utf8')).toBe(original);
    await expect(stat(join(root, 'running'))).rejects.toMatchObject({ code: 'ENOENT' });
    ok('start');
    const db = new DatabaseSync(join(root, 'data/collaboration/collaboration.sqlite'), { readOnly: true });
    try {
      expect(db.prepare("SELECT enabled FROM accounts WHERE username='operator-a'").get()?.enabled).toBe(0);
    } finally { db.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 45_000);
