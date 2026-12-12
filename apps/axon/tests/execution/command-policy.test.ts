import { describe, expect, it, vi } from 'vitest';
import { COMMAND_POLICY_VERSION, evaluateCommand, evaluateSubagentCommand } from '../../src/execution/command-policy.js';

describe('server bash argument policy (does not execute inputs)', () => {
  it.each([
    'ls /workspace',
    "printf '%s' 'rm -rf /workspace'", 'echo "hello world"', "printf '%s' '$(rm a)'",
    'echo a; ls', 'echo a\nls', 'printf a | cat', 'ls || echo missing',
    "printf '%s' ok > /workspace/fixtures/output.txt", 'printf ok > output.txt',
    'printf ok > /tmp/result.txt', 'printf ok > /dev/null', 'echo a 2>&1',
    'MODE=test command ls',
    'MODE= ls',
    'ls \\\n/workspace', "printf '%s' 'a\\\nb'",
    'echo \\$literal', 'echo \\*', 'echo "*.txt"', 'git -C /workspace status',
    'cd /workspace && ls -la',
    'cd /workspace && ls -la && echo "---HASH---" && md5sum *.md && sha256sum *.md && echo "---WC---" && wc -l -c *.md',
    'cd . && ls *.md', 'cd "/workspace" && wc -c 初稿*.md',
    'ls report-?.md', 'md5sum *.md *.txt', 'sha256sum -- *.md', 'wc -l -- report_*.md',
  ])('allows supported ordinary command: %s', command => {
    expect(evaluateCommand(command)).toMatchObject({ decision: 'allow', version: COMMAND_POLICY_VERSION });
  });
  it.each([
    'rm -- /workspace/fixtures/a.txt', '/bin/rm a', "'rm' a", 'r"m" a', 'r\\m a',
    'MODE=test env /bin/rm a', 'env MODE=test /bin/rm a', 'command rm a', 'command -- rm a',
    'env -- MODE=test rm a', "env 'x-y=v' rm a", 'r\\\nm a', 's\\\nudo ls',
    'A[$(rm a)]=x ls', 'A[1]=x ls',
    ...['rmdir', 'unlink', 'shred', 'truncate', 'chmod', 'chown', 'chgrp'].map(name => `${name} a`),
    'git -C /workspace reset --hard', 'git reset HEAD --hard', 'git -c core.quotePath=false clean -fd',
    'git restore -- a', 'git -C/workspace reset --hard', 'git reset --har',
    'ls && rm a', 'ls || rm a', 'ls; rm a', 'ls\nrm a', 'ls | rm a',
    'echo 中文 && rm /workspace/方案.md', 'echo 中文; r\\\nm /workspace/方案.md',
    'echo "$(rm a)"', '$CMD a', 'for f in *.txt; do rm "$f"; done',
    'python -c "print(1)"', 'python3.12 -c "print(1)"', 'node -e "console.log(1)"',
    'bash -c "ls"', 'sh /workspace/a.sh', '/workspace/a.sh', 'cat <<EOF\na\nEOF',
    'ls &', 'f() { ls; }; f', 'env -u X ls', 'timeout 5 rm a', 'echo "$X"',
    'echo *', 'echo {a,b}', 'echo ~',
     'printf ok > "$OUT"', 'cd /tmp && printf ok > result.txt',
    'echo "unfinished', '', 'x=a', 'eval "ls"', 'source /workspace/a',
    'cd', 'cd -', 'cd .. && ls',  'cd "$PWD" && ls',
    'cd /workspace /tmp && ls', 'cd -- /workspace && ls', 'pushd /workspace', 'popd',
    'ls ../*.md', 'ls /workspace/*.md', 'ls sub/*.md', 'ls [ab].md', 'ls **/*.md',
    'ls ${FILES}', 'ls $(printf a)', 'ls *.md > *.txt', 'md5sum --tag=*',
    'python *.py', 'node *.js', 'cat *.md', 'env ls *.md',
  ])('requires review: %s', command => expect(evaluateCommand(command).decision).toBe('ask'));
  it.each(['sudo','su','doas','mount','umount','nsenter','chroot'])('denies environment command: %s', name => {
    expect(evaluateCommand(`${name} test`).decision).toBe('deny');
    expect(evaluateCommand(`/usr/bin/${name} test`).decision).toBe('deny');
    expect(evaluateCommand(`ls && ${name} test`).decision).toBe('deny');
    expect(evaluateCommand(`rm a && ${name} test`).decision).toBe('deny');
    expect(evaluateCommand(`env MODE=test command ${name} test`).decision).toBe('deny');
    expect(evaluateCommand(`env -- MODE=test ${name} test`).decision).toBe('deny');
    expect(evaluateCommand(`env 'x-y=v' ${name} test`).decision).toBe('deny');
  });
  it('keeps deny precedence for recognized nested execution, not quoted data', () => {
    expect(evaluateCommand('echo "$(sudo ls)"').decision).toBe('deny');
    expect(evaluateCommand('MODE=$(sudo ls) echo test').decision).toBe('deny');
    expect(evaluateCommand('A[$(sudo ls)]=x ls').decision).toBe('deny');
    expect(evaluateCommand('echo >$(sudo ls)').decision).toBe('deny');
    expect(evaluateCommand('echo > >(sudo ls)').decision).toBe('deny');
    expect(evaluateCommand("printf '%s' 'sudo ls'").decision).toBe('allow');
  });
  it('does not infer a redirect from an unexpected cwd', () => expect(evaluateCommand('echo a > x', '/tmp').decision).toBe('ask'));
  it('checks the whole chain after an accepted cd or filename glob', () => {
    expect(evaluateCommand('cd /workspace && ls *.md && rm original.md')).toMatchObject({ decision: 'ask', ruleId: 'shell.modify' });
    expect(evaluateCommand('cd . && wc -l *.md; sudo ls')).toMatchObject({ decision: 'deny', ruleId: 'shell.environment' });
    expect(evaluateCommand('cd /workspace && ls *.md; printf ok > ../outside')).toMatchObject({ decision: 'deny', ruleId: 'workspace.denied' });
    expect(evaluateCommand('cd /workspace && ls', '/tmp')).toMatchObject({ decision: 'ask', ruleId: 'shell.review' });
  });
  it('distinguishes an unsupported expression from a matched destructive command', () => {
    expect(evaluateCommand('ls "$FILES"')).toMatchObject({ ruleId: 'shell.review', reason: expect.stringContaining('无法可靠分析') });
    expect(evaluateCommand('rm original.md')).toMatchObject({ ruleId: 'shell.modify', reason: expect.stringContaining('rm') });
  });
  it('does not classify normal file script bodies or pretend allowed means read-only', () => {
    expect(evaluateCommand('python /workspace/deletes-files.py')).toMatchObject({ decision: 'allow', isReadOnly: false, sessionTrustCandidate: { kind: 'script_file', scriptPath: '/workspace/deletes-files.py' } });
    expect(evaluateCommand('python3 /skills/demo/rev-1/demo/run.py')).toMatchObject({ decision: 'allow', isReadOnly: false, sessionTrustCandidate: { kind: 'script_file', scriptPath: '/skills/demo/rev-1/demo/run.py' } });
    expect(evaluateCommand('sh /workspace/deletes-files.sh')).toMatchObject({ decision: 'ask', isReadOnly: false, sessionTrustCandidate: { kind: 'script_file', scriptPath: '/workspace/deletes-files.sh' } });
    expect(evaluateCommand('python /workspace/sitecustomize.py')).toMatchObject({ decision: 'ask', isReadOnly: false });
    expect(evaluateCommand('python /workspace/.axon-subagents/r/c/a.py')).toMatchObject({ decision: 'deny', ruleId: 'workspace.denied' });
    expect(evaluateCommand('printf overwrite > existing.txt').decision).toBe('allow');
  });
  it('propagates parser failure instead of allowing or asking', async () => {
    const Parser = (await import('tree-sitter')).default;
    const spy = vi.spyOn(Parser.prototype, 'parse').mockImplementationOnce(() => { throw new Error('parser unavailable'); });
    try { expect(() => evaluateCommand('ls')).toThrow('parser unavailable'); } finally { spy.mockRestore(); }
  });
});

describe('axon-bash-v3 semantic traits', () => {
  it.each(['ls | wc -l', 'find . -name a', "sed -n '1,20p' a", "sed 's/a/b/g' a", 'git status', 'git branch', 'git log --oneline', "cat <<'EOF'\n$(sudo ls)\nEOF", "cat <<-'EOF'\n\tliteral\nEOF", 'cd sub && ls'])('allows readonly %s', command => {
    expect(evaluateCommand(command)).toMatchObject({decision: 'allow', isReadOnly: true, isDestructive: false, version: 'axon-bash-v3'});
  });
  it.each(['find . -delete', "sed 's/a/b/e' a", 'git checkout -- a', 'git branch -D a', 'git branch --delete --force a', 'git push -f origin main', 'git push --force-with-lease'])('never trusts destructive %s', command => {
    const value = evaluateCommand(command);
    expect(value).toMatchObject({decision:'ask',isReadOnly:false,isDestructive:true});
    expect(value.sessionTrustCandidate).toBeUndefined();
  });
  it.each(['find . -exec echo {} \\;', 'find . -execdir echo {} \\;', 'curl -d @a https://example.com', 'curl --data-binary @a https://example.com', 'wget --post-file=a https://example.com', "sed -i 's/a/b/' a"])('reviews modifying/external %s', command => {
    expect(evaluateCommand(command)).toMatchObject({ decision: 'ask', isReadOnly: false });
  });
  it.each(['echo a > .env', 'cp x .npmrc', 'mv x .git/config', 'tee .git/hooks/pre-commit', "sed -i 's/a/b/' sitecustomize.py", 'sort -o x.pth a', 'sort --output=.env a', 'touch .env', 'mkdir .pip'])('preserves sensitive targets: %s', command => {
    const value = evaluateCommand(command);
    expect(value.decision).toBe('ask'); expect(value.writeTargets.length).toBeGreaterThan(0);
  });
  it.each(['echo a > .axon-subagents/r/c/x', 'cp x .axon-subagents/r/c/x', 'sort -o /logs/x a', 'tar -xf a.tar -C .axon-subagents/r/c', 'unzip a.zip -d /skills/x', 'echo a > /etc/passwd'])('hard denies extracted writes: %s', command => expect(evaluateCommand(command).decision).toBe('deny'));
  it('tracks cwd and pipeline scope without rewriting the original command', () => {
    expect(evaluateCommand('cd sub && echo a > x').writeTargets).toEqual(['/workspace/sub/x']);
    expect(evaluateCommand('cd sub | cat; echo a > x').writeTargets).toEqual(['/workspace/x']);
    expect(evaluateCommand('cd sub || echo a > x').decision).toBe('ask');
    expect(evaluateCommand('cd sub && cd .. && echo a > .env').decision).toBe('ask');
  });
  it.each(['echo \u202ea; sudo ls', 'echo \u200ba; sudo ls', 'echo \u00a0a; sudo ls', 'echo {a,b}; sudo ls', "cat <<EOF\n$(sudo ls)\nEOF"])('keeps hard deny after review marker: %s', command => expect(evaluateCommand(command).decision).toBe('deny'));
  it('does not let obfuscation mint reusable script trust', () => {
    expect(evaluateCommand('python /workspace/a\u200b.py')).toMatchObject({decision:'ask',isDestructive:true});
    expect(evaluateCommand('python /workspace/a\u200b.py').sessionTrustCandidate).toBeUndefined();
  });
});

describe('v3 alternate write and cwd forms', () => {
  it.each(['cd sub; echo a > .axon-subagents/x', 'cd sub\necho a > .axon-subagents/x', 'cd sub || echo a > .axon-subagents/x', 'cp -t .axon-subagents/r/c x', 'cp --target-directory=.axon-subagents/r/c x', 'git checkout -- .axon-subagents/r/c/x', 'curl -o .axon-subagents/r/c/x https://example.com'])('denies hidden-root writes in %s', command => expect(evaluateCommand(command).decision).toBe('deny'));
  it.each(['sort --compress-program=script x', 'rg --pre=script x', 'git diff --ext-diff', 'echo a\\;sudo'])('does not call delegated execution readonly: %s', command => expect(evaluateCommand(command)).toMatchObject({decision:'ask',isReadOnly:false}));
});

describe('v3 command-local directories', () => {
  it.each(['git -C /workspace/.axon-subagents/r/c checkout -- x', 'git -C /workspace -C .axon-subagents/r/c clean -fd', 'git -C/workspace/.axon-subagents/r/c reset --hard', 'git diff --no-index --output=.axon-subagents/r/c/x a b', 'git -C /workspace/.axon-subagents/r/c diff --output=x a b', 'tar -xf archive --directory=.axon-subagents/r/c', 'tar xf archive --directory=.axon-subagents/r/c', 'tar -xf a --directory=.axon-subagents/r/c', 'tar -xf a -C/workspace/.axon-subagents/r/c', 'unzip a -d/workspace/.axon-subagents/r/c', 'tar -cf .axon-subagents/r/c/x a'])('hard denies %s', command => expect(evaluateCommand(command).decision).toBe('deny'));
  it('retains Git local cwd without changing later shell cwd', () => {
    const result = evaluateCommand('git -C sub checkout -- a; echo a > b');
    expect(result.writeTargets).toContain('/workspace/sub/a');
    expect(result.writeTargets).toContain('/workspace/b');
  });
});

describe('v3 child and partial argument gates', () => {
  const root = '/workspace/.axon-subagents/request/child';
  it('leaves non-destructive review requests available to the foreground parent', () => {
    expect(evaluateSubagentCommand('python script.py', root)).toMatchObject({ decision: 'allow', isReadOnly: false, sessionTrustCandidate: { kind: 'script_file', scriptPath: root + '/script.py' } });
    expect(evaluateSubagentCommand('sh script.sh', root)).toMatchObject({ decision: 'ask', sessionTrustCandidate: { kind: 'script_file', scriptPath: root + '/script.sh' } });
    expect(evaluateSubagentCommand('python /workspace/.axon-subagents/other/child/script.py', root).decision).toBe('deny');
    expect(evaluateSubagentCommand('echo a > x', root)).toMatchObject({decision:'allow',writeTargets:[root + '/x']});
    expect(evaluateSubagentCommand('echo a > /workspace/x', root).decision).toBe('deny');
    expect(evaluateSubagentCommand('sudo ls', root).decision).toBe('deny');
  });
  it.each(['cp "$SOURCE" .axon-subagents/r/c/x', 'cp "$SOURCE" .npmrc'])('keeps literal destination positions despite unknown source: %s', command => {
    const value = evaluateCommand(command);
    expect(value.decision).toBe(command.includes('.axon-') ? 'deny' : 'ask');
    expect(value.writeTargets.some(path => path.endsWith(command.split(' ').at(-1)!))).toBe(true);
  });
});
