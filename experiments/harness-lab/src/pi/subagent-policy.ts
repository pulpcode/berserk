import { capabilityTools } from '../capabilities/catalog.js';
import { authoringToolNames } from './authoring-tools.js';

function catalogTier(tier: 1 | 2 | 3 | 4): string[] {
  return capabilityTools.filter(tool => tool.subagentTier === tier).map(tool => tool.id);
}

export const SUBAGENT_TIER_1_TOOLS: ReadonlySet<string> = new Set(catalogTier(1));
export const SUBAGENT_TIER_2_TOOLS: ReadonlySet<string> = new Set(catalogTier(2));
export const SUBAGENT_TIER_3_TOOLS: ReadonlySet<string> = new Set(catalogTier(3));
export const ALL_SUBAGENT_DISALLOWED_TOOLS: ReadonlySet<string> = new Set([
  ...catalogTier(4).filter(name => name !== 'subagent'), ...authoringToolNames,
  'confirmation_demo',
]);

export function isSubagentToolAllowed(toolName: string, maxDepth: number, currentDepth: number): boolean {
  if (!Number.isSafeInteger(currentDepth) || !Number.isSafeInteger(maxDepth) || currentDepth < 0 || currentDepth > maxDepth) return false;
  if (toolName === 'subagent') return currentDepth < maxDepth;
  if (ALL_SUBAGENT_DISALLOWED_TOOLS.has(toolName) || toolName.startsWith('capability_authoring_') || toolName.startsWith('mcp_')) return false;
  return SUBAGENT_TIER_1_TOOLS.has(toolName) || SUBAGENT_TIER_2_TOOLS.has(toolName) || SUBAGENT_TIER_3_TOOLS.has(toolName);
}

interface SubagentToolGrants {
  childAllowedTools: readonly string[] | null;
  parentEffectiveTools: Iterable<string>;
  seatAndSpaceGrants: Iterable<string>;
  personalOnly?: boolean;
  maxDepth: number;
  currentDepth: number;
}

const PARENT_SANDBOX_TOOLS: ReadonlySet<string> = new Set([
  'write', 'edit', 'bash', 'subagent_artifact_promote', 'subagent_artifact_save',
]);

/** Null inherits effective reads. Sandbox writes, scripts and further delegation require an explicit child grant. */
export function resolveEffectiveSubagentTools(grants: SubagentToolGrants): string[] {
  const seat = new Set(grants.seatAndSpaceGrants);
  const parent = new Set(grants.parentEffectiveTools);
  const child = new Set(grants.childAllowedTools ?? [...SUBAGENT_TIER_1_TOOLS, ...SUBAGENT_TIER_2_TOOLS]);
  const candidates = [...parent];
  // subagent_artifact_save is registered only on children; allow it when the parent already holds file-sandbox authority.
  if (!parent.has('subagent_artifact_save') && candidates.some(tool => PARENT_SANDBOX_TOOLS.has(tool))) {
    candidates.push('subagent_artifact_save');
  }
  return candidates.filter(tool =>
    child.has(tool) && seat.has(tool) && isSubagentToolAllowed(tool, grants.maxDepth, grants.currentDepth)
    && !(grants.personalOnly && SUBAGENT_TIER_2_TOOLS.has(tool)));
}

/** Some apparent reads reconcile receipts or record evidence in request state. They must run sequentially. */
export const PARALLEL_SAFE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'subagent', 'source_list', 'source_read', 'instructions_read', 'read', 'ls', 'find', 'grep',
  'information_search', 'information_read', 'task_search', 'task_read', 'task_information_list',
  'task_information_read', 'work_item_list', 'work_item_read',
]);

/** The SDK also accepts an omitted mode. Require an explicit classification for each host adapter. */
export function isToolExecutionModeValid(toolName: string, mode: unknown): boolean {
  return mode === 'sequential' || (mode === 'parallel' && PARALLEL_SAFE_TOOL_NAMES.has(toolName));
}
