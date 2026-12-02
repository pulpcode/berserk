import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { authoringToolNames } from '../../src/pi/authoring-tools.js';
import { readonlyToolNames } from '../../src/pi/roles.js';
import {
  ALL_SUBAGENT_DISALLOWED_TOOLS, SUBAGENT_TIER_1_TOOLS, SUBAGENT_TIER_2_TOOLS, SUBAGENT_TIER_3_TOOLS,
  isSubagentToolAllowed, isToolExecutionModeValid, resolveEffectiveSubagentTools,
} from '../../src/pi/subagent-policy.js';
import { continuousFileTools } from '../../src/pi/continuous-files.js';
import { syntheticTrialToolNames, syntheticTrialTools } from '../../src/pi/trial-tools.js';
import { contextTools } from '../../src/pi/context-tools.js';

describe('delegated tool permissions', () => {
  it('classifies every reviewed tool and denies unreviewed names, including dynamic tools', () => {
    expect(SUBAGENT_TIER_1_TOOLS).toEqual(new Set(readonlyToolNames));
    expect(SUBAGENT_TIER_2_TOOLS).toEqual(new Set(['information_search', 'information_read', 'situation_query',
      'task_search', 'task_read', 'task_information_list', 'task_information_read', 'work_item_list', 'work_item_read',
      'simulation_command_read', 'annotation_list', 'annotation_read', 'task_resource_query', 'spatial_analyze']));
    expect(SUBAGENT_TIER_3_TOOLS).toEqual(new Set(['write', 'edit', 'bash', 'subagent_artifact_save']));
    for (const name of [...SUBAGENT_TIER_1_TOOLS, ...SUBAGENT_TIER_2_TOOLS, ...SUBAGENT_TIER_3_TOOLS]) {
      expect(isSubagentToolAllowed(name, 1, 1), name).toBe(true);
    }
    for (const name of ['ask_user', 'confirmation_demo', 'instructions_update', 'file_output', 'work_item_action',
      'handoff_import_file', 'simulation_command_send', 'annotation_from_source', 'annotation_action', 'annotation_from_analysis',
      'subagent_artifact_promote', ...authoringToolNames]) {
      expect(ALL_SUBAGENT_DISALLOWED_TOOLS.has(name), name).toBe(true);
    }
    for (const name of [...ALL_SUBAGENT_DISALLOWED_TOOLS, 'capability_authoring_future', 'mcp_server_read', 'unknown']) {
      expect(isSubagentToolAllowed(name, 10, 1), name).toBe(false);
    }
  });

  it('permits nested delegation only below a valid depth limit', () => {
    expect(isSubagentToolAllowed('subagent', 1, 0)).toBe(true);
    expect(isSubagentToolAllowed('subagent', 2, 1)).toBe(true);
    for (const [max, depth] of [[1, 1], [1, 2], [2, -1], [NaN, 0], [2, 0.5], [Infinity, 1]]) {
      expect(isSubagentToolAllowed('subagent', max, depth)).toBe(false);
    }
  });

  it('intersects all three grants, strips restricted tools, and requires explicit Tier 3 privileges', () => {
    const grants = {childAllowedTools: ['read', 'task_read', 'bash', 'subagent', 'ask_user', 'unknown'],
      parentEffectiveTools: ['read', 'task_read', 'bash', 'subagent', 'ask_user', 'unknown', 'read'],
      seatAndSpaceGrants: ['read', 'task_read', 'bash', 'subagent', 'ask_user', 'unknown'], currentDepth: 1, maxDepth: 1};
    expect(resolveEffectiveSubagentTools(grants)).toEqual(['read', 'task_read', 'bash']);
    for (const grant of ['childAllowedTools', 'parentEffectiveTools', 'seatAndSpaceGrants'] as const) {
      expect(resolveEffectiveSubagentTools({...grants, [grant]: ['read', 'subagent']})).toEqual(['read']);
      expect(resolveEffectiveSubagentTools({...grants, [grant]: []})).toEqual([]);
    }
    expect(resolveEffectiveSubagentTools({...grants, maxDepth: 2})).toEqual(['read', 'task_read', 'bash', 'subagent']);
    expect(resolveEffectiveSubagentTools({...grants, personalOnly: true})).toEqual(['read', 'bash']);
    expect(resolveEffectiveSubagentTools({...grants, childAllowedTools: null, maxDepth: 2})).toEqual(['read', 'task_read']);
    const artifactGrants = {
      childAllowedTools: ['read', 'write', 'subagent_artifact_save'],
      parentEffectiveTools: ['read', 'write', 'subagent', 'subagent_artifact_promote'],
      seatAndSpaceGrants: ['read', 'write', 'subagent', 'subagent_artifact_promote', 'subagent_artifact_save'],
      currentDepth: 1, maxDepth: 1,
    };
    expect(resolveEffectiveSubagentTools(artifactGrants)).toEqual(['read', 'write', 'subagent_artifact_save']);
    expect(resolveEffectiveSubagentTools({...artifactGrants, parentEffectiveTools: ['read', 'subagent']})).toEqual(['read']);
    expect(resolveEffectiveSubagentTools({...artifactGrants, seatAndSpaceGrants: ['read', 'write']})).toEqual(['read', 'write']);
    expect(resolveEffectiveSubagentTools({...artifactGrants, childAllowedTools: null})).toEqual(['read']);
  });
});

// Inspect the inputs to every actual SDK registration, including shared object literals,
// native factories, conditional tool families, background tools and dynamic MCP tools.
function registrationModes(source: ts.SourceFile) {
  const bindings = new Map<string, ts.Expression>();
  const registrations: ts.Expression[] = [];
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) bindings.set(node.name.text, node.initializer);
    if (ts.isCallExpression(node) && /(?:^|\.)(defineTool|registerTool)$/.test(node.expression.getText(source))) {
      registrations.push(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  function literals(value: ts.Expression): string[] {
    if (ts.isAsExpression(value)) return literals(value.expression);
    if (ts.isConditionalExpression(value)) return [...literals(value.whenTrue), ...literals(value.whenFalse)];
    return [ts.isStringLiteral(value) ? value.text : ''];
  }
  function values(node: ts.Expression, key: 'name' | 'executionMode'): string[] {
    if (ts.isIdentifier(node) && bindings.has(node.text)) return values(bindings.get(node.text)!, key);
    if (ts.isCallExpression(node) && key === 'name') {
      const match = /^create(Read|Ls|Find|Edit|Write|Bash)ToolDefinition$/.exec(node.expression.getText(source));
      if (match) return [match[1].toLowerCase()];
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const prop of [...node.properties].reverse()) {
        if (ts.isPropertyAssignment(prop) && prop.name.getText(source) === key) return literals(prop.initializer);
        if (ts.isSpreadAssignment(prop)) {
          const inherited = values(prop.expression, key);
          if (inherited.length) return inherited;
        }
      }
    }
    return [];
  }
  return registrations.map(node => ({
    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    name: values(node, 'name')[0] ?? '<dynamic>', modes: values(node, 'executionMode'),
  }));
}

describe('explicit Pi tool execution modes', () => {
  it('rejects missing modes and parallel execution on side effects at every SDK registration', () => {
    const names = new Set<string>();
    for (const path of globSync('src/pi/**/*.ts')) {
      const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      for (const {line, name, modes} of registrationModes(source)) {
        const location = `${path}:${line} (${name})`;
        names.add(name);
        expect(modes.length, location).toBeGreaterThan(0);
        for (const mode of modes) expect(isToolExecutionModeValid(name, mode), location).toBe(true);
        if (name === 'subagent') expect(modes).toEqual(['sequential']);
      }
    }
    expect(names).toContain('subagent');
    expect(names).toContain('ask_user');
    for (const name of ['bash', 'skill_read', 'situation_query', 'annotation_read', 'annotation_list', 'simulation_command_read',
      'spatial_analyze', 'task_resource_query', 'subagent_artifact_save', 'subagent_artifact_promote', 'mcp_tool', 'future_adapter']) {
      expect(isToolExecutionModeValid(name, 'parallel'), name).toBe(false);
      expect(isToolExecutionModeValid(name, undefined), name).toBe(false);
    }
  });

  it('retains explicit modes in the SDK definitions and serializes task observation', () => {
    expect(continuousFileTools('', [], () => {}).map(tool => [tool.name, tool.executionMode]))
      .toEqual([['read', 'parallel'], ['ls', 'parallel'], ['find', 'parallel']]);
    for (const tool of syntheticTrialTools(syntheticTrialToolNames)) expect(tool.executionMode, tool.name).toBe('sequential');
    const context = {config: {systems: []}, catalog: () => ({systems: []})} as unknown as Parameters<typeof contextTools>[0];
    const taskService = {} as Parameters<typeof contextTools>[1];
    const principal = {kind: 'seat', seatId: 'alpha'} as const;
    for (const observe of [undefined, () => {}]) {
      const definitions = contextTools(context, taskService, principal, new AbortController(), () => {}, observe);
      const modes = Object.fromEntries(definitions.map(tool => [tool.name, tool.executionMode]));
      expect(modes).toEqual({information_search: 'parallel', information_read: 'parallel', situation_query: 'sequential',
        task_search: observe ? 'sequential' : 'parallel', task_read: observe ? 'sequential' : 'parallel'});
    }
  });
});
