#!/usr/bin/env python3
"""Deployment-owned Semgrep launcher. No package code is executed on the host."""
import os
import pathlib
import subprocess
import sys
import uuid


def resolve_host_mount(local_path: pathlib.Path) -> str:
    resolved = str(local_path.resolve())
    container_root = os.environ.get('LAB_SCANNER_CONTAINER_ROOT') or os.environ.get('LAB_HOST_DATA_DIR_CONTAINER')
    host_root = os.environ.get('LAB_SCANNER_HOST_ROOT') or os.environ.get('LAB_HOST_DATA_DIR')
    if not host_root:
        return resolved
    base_raw = container_root or os.environ.get('LAB_DATA_DIR')
    if not base_raw:
        raise ValueError('Missing container data root for host mount translation')
    base = str(pathlib.Path(base_raw).resolve()).rstrip('/')
    host = os.path.normpath(host_root).rstrip('/')
    if not host.startswith('/') or host == '':
        raise ValueError('Invalid host mount root')
    if resolved == base:
        return host
    if resolved.startswith(base + '/'):
        return host + resolved[len(base):]
    raise ValueError('Scanner snapshot path is outside mapped data root')


def main():
    args = sys.argv[1:]
    expected = pathlib.Path(__file__).resolve().parents[2] / 'fixtures/skill-scanning/rules.yaml'
    if not args or args[0] != 'scan' or args.count('--config') != 1:
        raise ValueError('Unsupported scanner invocation')
    config_index = args.index('--config') + 1
    if config_index >= len(args) or pathlib.Path(args[config_index]).resolve() != expected:
        raise ValueError('Scanner configuration must be deployment-owned')
    root = pathlib.Path.cwd().resolve()
    host_input = resolve_host_mount(root)
    using_host_mapping = bool(os.environ.get('LAB_SCANNER_HOST_ROOT') or os.environ.get('LAB_HOST_DATA_DIR'))
    if any(c in str(p) for p in (host_input, expected.parent) for c in ',\r\n\0'):
        raise ValueError('Scanner mount path is unsupported')
    if using_host_mapping:
        args[config_index] = '/opt/axon-scanner/rules.yaml'
        mounts = ['--mount', f'type=bind,src={host_input},dst=/input,readonly']
    else:
        args[config_index] = '/rules/rules.yaml'
        mounts = [
            '--mount', f'type=bind,src={host_input},dst=/input,readonly',
            '--mount', f'type=bind,src={expected.parent},dst=/rules,readonly',
        ]
    uid = int(os.environ.get('LAB_EXECUTION_UID') or os.getuid() or 1000)
    gid = int(os.environ.get('LAB_EXECUTION_GID') or os.getgid() or 1000)
    image = os.environ.get('LAB_SKILL_SCANNER_IMAGE') or 'axon-skill-scanner:semgrep-1.182.0'
    name = 'axon-skill-scan-' + uuid.uuid4().hex
    # The in-container deadline also bounds a scan if its host caller is killed.
    command = ['docker', 'run', '--rm', '--init', '--pull=never', '--name', name,
               '--label', 'io.axon.sandbox.scanner=r3', '--network=none', '--read-only',
               '--user', f'{uid}:{gid}',
               '--cap-drop=ALL', '--security-opt=no-new-privileges',
               '--cpus=1', '--memory=768m', '--memory-swap=768m', '--pids-limit=96',
               '--tmpfs', '/tmp:rw,nosuid,nodev,size=134217728,mode=1777',
               *mounts,
               '--workdir', '/input', '--env', 'HOME=/tmp', '--env', 'LANG=C.UTF-8',
               '--env', 'SEMGREP_SEND_METRICS=off', '--env', 'SEMGREP_ENABLE_VERSION_CHECK=0',
               image,
               'timeout', '--kill-after=1', '25', 'semgrep', *args]
    env = {key: value for key, value in os.environ.items()
           if key in ('PATH', 'HOME', 'DOCKER_CONFIG', 'DOCKER_HOST', 'DOCKER_CONTEXT',
                      'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_API_VERSION')}
    try:
        return subprocess.call(command, env=env)
    finally:
        subprocess.run(['docker', 'rm', '--force', name], env=env,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.SubprocessError):
        print('Isolated scanner could not start or finish.', file=sys.stderr)
        sys.exit(2)
