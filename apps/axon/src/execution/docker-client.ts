/** Only the host-side CLI receives these settings. The scanner has its own HOME. */
export function dockerClientEnv(home = process.env.HOME): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'DOCKER_CONFIG', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_API_VERSION']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (home !== undefined) env.HOME = home;
  return env;
}

type Stage = 'info' | 'list' | 'cleanup' | 'image' | 'mount' | 'run' | 'bridge' | 'scanner';
export type DockerFailureReason = 'failed' | 'spawn' | 'timeout' | 'output-limit' | 'invalid-report' | 'version-mismatch' | 'rules-mismatch';

// stderr may contain paths, credentials or package content. Emit only fixed categories.
export function logDockerFailure(stage: Stage, code: number | null = null, stderr = '', fallback: DockerFailureReason = 'failed') {
  let reason: string = fallback;
  if (/client (?:version |API version )?[\d.]*\s*is too (?:old|new)|maximum supported API version|minimum supported API version/i.test(stderr)) reason = 'api-version';
  else if (/invalid mount|bind source path|mounts denied|error while creating mount source/i.test(stderr)) reason = 'mount';
  else if (/permission denied|operation not permitted/i.test(stderr)) reason = 'permission';
  else if (/no such image|unable to find image/i.test(stderr)) reason = 'image-missing';
  else if (/cannot connect to the docker daemon/i.test(stderr)) reason = 'daemon-unreachable';
  console.warn('[docker]', { stage, reason, code });
}
