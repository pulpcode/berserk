/**
 * Optional server configuration variables that frequently appear as `KEY=`
 * empty lines in container `.env` templates. Stripping empty values at the
 * server/CLI boundary keeps `.env` templates safe without weakening low-level
 * programmatic `loadConfig()` validation.
 */
export const OPTIONAL_BLANK_SERVER_ENV_KEYS = [
  'AXON_EDITION',
  'PORT',
  'LAB_LISTEN_HOST',
  'LAB_PUBLIC_ORIGIN',
  'LAB_TRUST_PROXY',
  'LAB_AUTH_MODE',
  'LAB_SESSION_HOURS',
  'LAB_SEAT_ID',
  'LAB_TEST_SEATS',
  'LAB_DATA_DIR',
  'LAB_HOST_DATA_DIR',
  'LAB_DOCKER_PLATFORM',
  'LAB_EXECUTION_ENABLED',
  'LAB_EXECUTION_IMAGE',
  'LAB_EXECUTION_CPUS',
  'LAB_EXECUTION_MEMORY_MB',
  'LAB_EXECUTION_TMPFS_MB',
  'LAB_EXECUTION_PIDS',
  'LAB_EXECUTION_UID',
  'LAB_EXECUTION_GID',
  'LAB_SKILL_SCANNER_COMMAND',
  'LAB_SKILL_SCANNER_IMAGE',
  'LAB_SKILL_MAX_ARCHIVE_BYTES',
  'LAB_SKILL_MAX_EXPANDED_BYTES',
  'LAB_SKILL_MAX_FILES',
  'LAB_SKILL_MAX_RESOURCE_BYTES',
  'LAB_SKILL_MAX_METHOD_BYTES',
  'LAB_SKILL_MAX_TEXT_BYTES',
  'LAB_MANAGED_BROWSER_HUMAN_NETWORK_POLICY',
  'LAB_MANAGED_BROWSER_HUMAN_ALLOWED_DOMAINS',
  'LAB_MANAGED_BROWSER_HUMAN_ALLOW_PRIVATE_TARGETS',
  'LAB_SANDBOX_NETWORK_ENABLED',
  'LAB_SANDBOX_NETWORK_POLICY',
  'LAB_SANDBOX_PRIVATE_NETWORK_POLICY',
  'LAB_SANDBOX_ALLOWED_DOMAINS',
  'LAB_SANDBOX_BLOCKED_DOMAINS',
  'LAB_SANDBOX_ALLOW_PRIVATE_TARGETS',
  'LAB_HITL_DEMO_ENABLED',
  'LAB_CHAT_STREAM_RECONNECT',
  'LAB_MAX_FILE_BYTES',
  'LAB_MAX_ATTACHMENTS',
  'LAB_CONTEXT_CONFIG',
  'LAB_BACKGROUND_CONFIG',
  'LAB_CONNECTOR_KEY_FILE',
  'LLM_PROVIDER',
  'LLM_MODEL',
  'LLM_BASE_URL',
  'LLM_API_KEY',
  'LLM_THINKING_MODE',
  'LLM_CONTEXT_WINDOW',
  'LLM_MAX_OUTPUT_TOKENS',
  'LLM_HTTP_IDLE_TIMEOUT_MS',
  'LLM_REQUEST_TIMEOUT_MS',
  'SUBAGENT_MAX_DEPTH',
  'SUBAGENT_MAX_CONCURRENT',
  'SUBAGENT_MAX_PER_REQUEST',
  'SUBAGENT_MAX_TURNS',
  'SUBAGENT_MAX_INLINE_RESULT_BYTES',
  'SUBAGENT_TIMEOUT_MS',
  'AGENT_RUN_TIMEOUT_MS',
] as const;

const BLANK_KEY_SET = new Set<string>(OPTIONAL_BLANK_SERVER_ENV_KEYS);

export function normalizeServerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  for (const [key, value] of Object.entries(next)) {
    if (BLANK_KEY_SET.has(key) && typeof value === 'string' && value.trim() === '') {
      delete next[key];
    }
  }
  return next;
}

export function stripBlankProcessEnv(target: NodeJS.ProcessEnv = process.env): void {
  for (const key of OPTIONAL_BLANK_SERVER_ENV_KEYS) {
    const value = target[key];
    if (typeof value === 'string' && value.trim() === '') {
      delete target[key];
    }
  }
}
