import { describe, expect, it } from 'vitest';
import { classifyWorkspacePath } from '../../src/execution/workspace-paths.js';

describe('workspace write paths', () => {
  it.each(['.axon-subagents', '.axon-subagents/r/a/x', '/logs/a', '/skills/a', '/opt/axon/a', '/opt/berserk/a', '../outside'])('hard denies %s', path => {
    expect(classifyWorkspacePath(path).kind).toBe('deny');
  });
  it.each(['.git/config', '.git/hooks/pre-commit', 'a/sitecustomize.py', 'usercustomize.py', 'x.pth', '.bashrc', '.bash_profile', '.profile', '.zshrc', '.npmrc', '.yarnrc.yml', 'pip.conf', '.pip/pip.conf', '.pypirc', '.netrc', '.env', '.env.local', '.envrc'])('requires immune approval for %s', path => {
    expect(classifyWorkspacePath(path).kind).toBe('ask_immune');
  });
  it('normalizes cwd and traversal before classifying', () => {
    expect(classifyWorkspacePath('../.env', { cwd: '/workspace/sub' })).toMatchObject({ kind: 'ask_immune', path: '/workspace/.env' });
    expect(classifyWorkspacePath('./report.txt').kind).toBe('normal');
    expect(classifyWorkspacePath('/tmp/x').kind).toBe('deny');
    expect(classifyWorkspacePath('/tmp/x', { allowTemporary: true }).kind).toBe('normal');
  });
  it('grants only the exact child tree and explicit temporary outputs', () => {
    const workRoot = '/workspace/.axon-subagents/request/child';
    expect(classifyWorkspacePath('x', { cwd: workRoot, workRoot }).kind).toBe('normal');
    expect(classifyWorkspacePath('../sibling/x', { cwd: workRoot, workRoot }).kind).toBe('deny');
    expect(classifyWorkspacePath('/workspace/x', { workRoot }).kind).toBe('deny');
    expect(classifyWorkspacePath('/workspace/.axon-subagents/request/childish/x', { workRoot }).kind).toBe('deny');
  });
});
