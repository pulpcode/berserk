import Parser from 'tree-sitter';
import Bash from 'tree-sitter-bash';
import { posix } from 'node:path';
import { classifyWorkspacePath } from './workspace-paths.js';

export interface CommandDecision { decision: 'allow' | 'ask' | 'deny'; ruleId: string; reason: string; version: string; isReadOnly: boolean; isDestructive: boolean; writeTargets: string[]; sessionTrustCandidate?: { kind: 'exact_command'; command: string } | { kind: 'script_file'; scriptPath: string; interpreter: string } }
export type BashEvaluation = CommandDecision;
export const COMMAND_POLICY_VERSION = 'axon-bash-v3';
const denied = new Set(['sudo', 'su', 'doas', 'mount', 'umount', 'nsenter', 'chroot']);
const destructive = new Set(['rm', 'rmdir', 'unlink', 'shred', 'truncate', 'chmod', 'chown', 'chgrp']);
const shells = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'fish']);
const delegates = new Set(['eval', 'source', '.', 'exec', 'builtin', 'time', 'timeout', 'xargs', 'nice', 'nohup', 'watch', 'setsid', 'chrt', 'taskset']);
const interpreters = new Set(['perl', 'ruby', 'php', 'awk', 'gawk', 'mawk', 'lua', 'Rscript']);
const filenameGlobCommands = new Set(['ls', 'md5sum', 'sha256sum', 'wc']);
const score = { allow: 0, ask: 1, deny: 2 };
const result = (decision: CommandDecision['decision'], ruleId: string, reason: string): CommandDecision => ({ decision, ruleId, reason, version: COMMAND_POLICY_VERSION, isReadOnly: false, isDestructive: false, writeTargets: [] });
const unknown = () => result('ask', 'shell.review', '该命令含未支持或无法可靠分析的语法，需要人工检查。');
let parser: Parser | undefined;

/** Decode literals only. Never expand variables, run a shell, or read/source a file. */
function literal(node: Parser.SyntaxNode): string | undefined {
  if (node.type === 'command_name') return node.namedChildren.length === 1 ? literal(node.namedChildren[0]) : undefined;
  if (node.type === 'raw_string') return node.text.slice(1, -1);
  if (node.type === 'concatenation') {
    const parts = node.namedChildren.map(literal);
    return parts.every((part): part is string => part !== undefined) ? parts.join('') : undefined;
  }
  if (!['word', 'number', 'string'].includes(node.type)) return undefined;
  if (node.type === 'string' && node.namedChildren.some(child => child.type !== 'string_content')) return undefined;
  const quoted = node.type === 'string';
  const text = quoted ? node.text.slice(1, -1) : node.text;
  let value = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\\') {
      const next = text[++i];
      if (next === undefined) return undefined;
      if (next === '\n') continue;
      value += quoted && !['$', '`', '"', '\\'].includes(next) ? `\\${next}` : next;
    } else {
      if (['$', '`'].includes(char) || (!quoted && '*?[]{}~'.includes(char))) return undefined;
      value += char;
    }
  }
  return value;
}

/** Only a basename pattern for ordinary file inspection, not a shell expansion. */
function simpleFilenameGlob(node: Parser.SyntaxNode): string | undefined {
  return node.type === 'word' && !node.text.startsWith('-') && /[*?]/.test(node.text)
    && /^[\p{L}\p{N}._*?-]+$/u.test(node.text) ? node.text : undefined;
}

function commandRule(input: string[], cwd: string, workRoot?: string): CommandDecision {
  const words = [...input];
  for (let depth = 0; depth < input.length; depth++) {
    const name = posix.basename(words[0] ?? '');
    if (name === 'env') {
      words.shift();
      if (words[0] === '--') words.shift();
      if (words[0]?.startsWith('-')) return unknown();
      while (words[0]?.includes('=')) words.shift();
      if (!words.length || words[0].startsWith('-')) return unknown();
    } else if (name === 'command') {
      words.shift();
      if (words[0] === '--') words.shift();
      if (!words.length || words[0].startsWith('-')) return unknown();
    } else break;
  }
  const name = posix.basename(words[0] ?? '');
  const args = words.slice(1);
  const operands = args.filter(arg => !arg.startsWith('-'));
  const ordinary = () => result('allow', 'shell.ordinary', '可分析的普通命令，在既有 Docker 沙盒中执行。');
  const ask = (reason: string, destructive = false) => ({ ...result('ask', 'shell.modify', reason), isDestructive: destructive });
  const write = (targets: string[], review = false): CommandDecision => ({ ...ordinary(), decision: review ? 'ask' : 'allow', isReadOnly: false, writeTargets: targets.map(path => posix.resolve(cwd, path)) });
  if (!name) return unknown();
  if (denied.has(name)) return result('deny', 'shell.environment', '本期不允许提权或切换执行环境；请在当前沙盒权限内完成任务。');
  if (destructive.has(name)) return { ...ask(`${name} 可能删除、截断文件或修改文件权限／归属，请确认完整命令。`, true), writeTargets: operands.map(path => posix.resolve(cwd, path)) };
  if (shells.has(name)) {
    const path = args[0] && !args[0].startsWith('-') ? posix.resolve(cwd, args[0]) : undefined;
    if (path && (path === '/workspace/.axon-subagents' || path.startsWith('/workspace/.axon-subagents/'))
      && (!workRoot || !(path === workRoot || path.startsWith(workRoot + '/')))) {
      return result('deny', 'workspace.denied', '禁止访问其他子专家的隔离工作区。');
    }
    const trustable = path && (path.startsWith('/workspace/') || path.startsWith('/skills/'));
    return { ...unknown(), ...(trustable ? { sessionTrustCandidate: { kind: 'script_file' as const, scriptPath: path, interpreter: words[0] } } : {}) };
  }
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(name) || ['node', 'nodejs'].includes(name)) {
    if (!args.length || args[0].startsWith('-')) return unknown();
    if (/[\0\\]/.test(args[0])) return result('deny', 'workspace.denied', '无效的工作区脚本路径。');
    const path = posix.resolve(cwd, args[0]);
    if ((path === '/workspace/.axon-subagents' || path.startsWith('/workspace/.axon-subagents/'))
      && (!workRoot || !(path === workRoot || path.startsWith(workRoot + '/')))) {
      return result('deny', 'workspace.denied', '禁止访问其他子专家的隔离工作区。');
    }
    if (path.startsWith('/workspace/') || path.startsWith('/skills/')) {
      if (path.startsWith('/workspace/')) {
        const scopedRoot = workRoot && (path === workRoot || path.startsWith(workRoot + '/')) ? workRoot : undefined;
        const classification = classifyWorkspacePath(path, { cwd, workRoot: scopedRoot });
        if (classification.kind === 'deny') return result('deny', 'workspace.denied', classification.reason);
        if (classification.kind === 'ask_immune') return ask(classification.reason);
      }
      return { ...ordinary(), isReadOnly: false, sessionTrustCandidate: { kind: 'script_file' as const, scriptPath: path, interpreter: words[0] } };
    }
    return unknown();
  }
  if (/\.(?:sh|bash|zsh|ksh)$/.test(name) || delegates.has(name) || interpreters.has(name)) return unknown();
  if (name === 'cd') return args.length === 1 && args[0] !== '-' && !args[0].startsWith('-')
    && (posix.resolve(cwd, args[0]) === '/workspace' || posix.resolve(cwd, args[0]).startsWith('/workspace/'))
    ? { ...ordinary(), isReadOnly: true } : unknown();
  if (['pushd', 'popd'].includes(name)) return unknown();
  if (name === 'find') {
    const targets = args.filter(arg => !arg.startsWith('-')).slice(0, 1);
    if (args.includes('-delete')) return { ...ask('find -delete 会删除匹配文件。', true), writeTargets: targets.map(path => posix.resolve(cwd, path)) };
    if (args.some(arg => ['-exec', '-execdir', '-ok', '-okdir'].includes(arg))) return ask('find 会执行额外命令，请确认。');
    if (args.some(arg => ['-fprint', '-fprint0', '-fprintf', '-fls'].includes(arg))) return write(args.filter((_, i) => ['-fprint', '-fprint0', '-fprintf', '-fls'].includes(args[i - 1])), true);
    return { ...ordinary(), isReadOnly: true };
  }
  if (name === 'sed') {
    const expression = args.includes('-e') ? args[args.indexOf('-e') + 1] : operands[0];
    if (args.some(arg => arg === '-f' || arg.startsWith('--file'))) return unknown();
    if (!expression || /(?:^|[;/])\s*e(?:\s|$)|\/[a-zI0-9]*e[a-zI0-9]*$/.test(expression)) return ask('sed 执行标志可能运行外部命令。', true);
    const implicitWrite = expression.match(/(?:^|[;/])\s*w\s+([^;]+)$/);
    if (implicitWrite) return write([implicitWrite[1].trim()], true);
    // Other r/w command forms remain unsupported and never count as readonly.
    if (!/^s\/(?:\\.|[^/\\\n])*\/(?:\\.|[^/\\\n])*\/[gIip0-9]*$/.test(expression) && !/^\d*(?:,\d+)?[pd]$/.test(expression)) return unknown();
    if (args.some(arg => arg === '-i' || arg.startsWith('-i') || arg.startsWith('--in-place'))) return write(operands.filter(arg => arg !== expression), true);
    return { ...ordinary(), isReadOnly: true };
  }
  if (name === 'git') {
    let i = 0;
    let gitCwd = cwd;
    for (; i < args.length && args[i].startsWith('-'); i++) {
      if (args[i] === '-C') { if (!args[++i]) return unknown(); gitCwd = posix.resolve(gitCwd, args[i]); }
      else if (/^-C.+/.test(args[i])) gitCwd = posix.resolve(gitCwd, args[i].slice(2));
      else if (['--no-pager', '--paginate', '--literal-pathspecs', '--no-optional-locks'].includes(args[i])) continue;
      else return unknown();
    }
    const sub = args[i], rest = args.slice(i + 1);
    if (['clean', 'restore', 'checkout'].includes(sub) || (sub === 'reset' && rest.some(arg => arg.startsWith('--hard')))
      || (sub === 'branch' && (rest.includes('-D') || (rest.includes('--delete') && rest.includes('--force'))))
      || (sub === 'push' && rest.some(arg => arg === '-f' || arg.startsWith('--force')))) return { ...ask('该 Git 命令可能清理或覆盖工作区／远程内容，请确认完整命令。', true), ruleId: 'git.overwrite', writeTargets: rest.includes('--') ? rest.slice(rest.indexOf('--') + 1).map(path => posix.resolve(gitCwd, path)) : [gitCwd] };
    const outputs = rest.flatMap((arg, index) => arg === '--output' && rest[index + 1] ? [rest[index + 1]] : arg.startsWith('--output=') ? [arg.slice(9)] : []);
    if (outputs.length) return { ...unknown(), writeTargets: outputs.map(path => posix.resolve(gitCwd, path)) };
    if (rest.some(arg => ['--ext-diff', '--textconv'].includes(arg))) return unknown();
    if (['status', 'log', 'diff', 'show', 'rev-parse'].includes(sub) || (sub === 'branch' && (!rest.length || rest.every(arg => ['-a', '-r', '--list', '-v', '-vv'].includes(arg))))) return { ...ordinary(), isReadOnly: true };
    return { ...unknown(), writeTargets: [gitCwd] };
  }
  if (name === 'curl' || name === 'wget') {
    const targets: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (['-o', '--output', '-O', '--output-document'].includes(args[i]) && (name === 'wget' || args[i] !== '-O')) {
        if (args[i + 1]) targets.push(args[++i]);
      } else if (/^--(?:output|output-document)=/.test(args[i])) targets.push(args[i].slice(args[i].indexOf('=') + 1));
      else if (/^-o./.test(args[i]) || (name === 'wget' && /^-O./.test(args[i]))) targets.push(args[i].slice(2));
    }
    return { ...ask('网络命令可能访问外部系统或传输数据，请确认完整命令。'), writeTargets: targets.map(path => posix.resolve(cwd, path)) };
  }
  if (['scp', 'rsync', 'nc', 'ncat', 'socat', 'ssh', 'telnet'].includes(name)) return ask('命令包含外部数据传输。');
  if (name === 'cp' || name === 'mv') {
    let directory: string | undefined;
    const paths: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '-t' || arg === '--target-directory') { directory = args[++i]; if (!directory) return unknown(); }
      else if (arg.startsWith('--target-directory=')) directory = arg.slice(19);
      else if (/^-t./.test(arg)) directory = arg.slice(2);
      else if (arg.startsWith('-') && arg !== '--' && !/^-[frRTvn]+$/.test(arg)) return unknown();
      else if (arg !== '--' && !arg.startsWith('-')) paths.push(arg);
    }
    const destination = directory ?? paths.pop();
    if (!destination || !paths.length) return unknown();
    // Check both ordinary-file and existing-directory interpretations.
    return write([destination, ...paths.map(path => posix.join(destination, posix.basename(path))), ...(name === 'mv' ? paths : [])]);
  }
  if (['touch', 'mkdir', 'tee'].includes(name)) {
    if (args.some(arg => arg.startsWith('-') && arg !== '--' && !/^-[acpm]+$/.test(arg))) return unknown();
    return write(operands);
  }
  if (name === 'sort') {
    if (args.some(arg => arg === '--compress-program' || arg.startsWith('--compress-program='))) return unknown();
    const targets: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-o' || args[i] === '--output') { if (!args[i + 1]) return unknown(); targets.push(args[++i]); }
      else if (args[i].startsWith('--output=')) targets.push(args[i].slice(9));
      else if (/^-o./.test(args[i])) targets.push(args[i].slice(2));
      else if (/^-[^-]*o/.test(args[i])) return unknown();
    }
    return targets.length ? write(targets) : { ...ordinary(), isReadOnly: true };
  }
  if (name === 'uniq') return operands.length > 1 ? write(operands.slice(1)) : { ...ordinary(), isReadOnly: true };
  if (name === 'tar' || name === 'unzip') {
    let directory = cwd;
    const directories: string[] = [];
    const archives: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (['-C', '--directory', '-d'].includes(arg)) {
        if (!args[i + 1]) return unknown();
        directory = posix.resolve(directory, args[++i]); directories.push(directory);
      } else if (arg.startsWith('--directory=')) {
        directory = posix.resolve(directory, arg.slice(12)); directories.push(directory);
      } else if ((name === 'tar' && /^-C./.test(arg)) || (name === 'unzip' && /^-d./.test(arg))) {
        directory = posix.resolve(directory, arg.slice(2)); directories.push(directory);
      } else if (name === 'tar' && (arg === '--file' || ((arg.startsWith('-') || i === 0) && /^-?[a-zA-Z]*f$/.test(arg)))) {
        if (args[i + 1]) archives.push(posix.resolve(cwd, args[++i]));
      } else if (arg.startsWith('--file=')) archives.push(posix.resolve(cwd, arg.slice(7)));
    }
    const createsArchive = name === 'tar' && args.some((arg, index) => ((arg.startsWith('-') || index === 0) && /^-?[a-zA-Z]*[cruA][a-zA-Z]*$/.test(arg)) || ['--create', '--append', '--update', '--concatenate'].includes(arg));
    // Member paths are unknown until extraction. Keep extraction behind review
    // while still rejecting a known forbidden destination before approval.
    return write(createsArchive ? archives : directories.length ? directories : [cwd], true);
  }
  const reads = new Set(['cat', 'head', 'tail', 'wc', 'ls', 'pwd', 'grep', 'rg', 'cut', 'tr', 'diff', 'stat', 'file', 'du', 'df', 'md5sum', 'sha256sum', 'echo', 'printf', 'true', 'false', 'test', '[']);
  if ((name === 'rg' && args.some(arg => arg === '--pre' || arg.startsWith('--pre='))) || (name === 'printf' && args.includes('-v'))) return unknown();
  return reads.has(name) ? { ...ordinary(), isReadOnly: true } : unknown();
}

/** Policy is an entry check, not a semantic audit of executable/script contents.
 * Infrastructure errors deliberately escape: the host must terminate, not ask/allow. */
export function evaluateCommand(command: string, cwd = '/workspace', workRoot?: string): CommandDecision {
  if (typeof command !== 'string' || !command.trim()) return unknown();
  parser ??= new Parser();
  parser.setLanguage(Bash);
  const tree = parser.parse(command);
  if (!tree) throw new Error('命令解析器未返回语法树。');
  let decision = { ...result('allow', 'shell.ordinary', '可分析的普通命令，在既有 Docker 沙盒中执行。'), isReadOnly: true };
  let virtualCwd = cwd;
  let commandCount = 0;
  let candidate: CommandDecision['sessionTrustCandidate'];
  const targets = new Set<string>();
  const uncertainCwds = new Set<string>();
  const merge = (next: CommandDecision) => {
    const readOnly = decision.isReadOnly && next.isReadOnly;
    const destructive = decision.isDestructive || next.isDestructive;
    if (score[next.decision] > score[decision.decision]) decision = { ...next };
    decision.isReadOnly = readOnly;
    decision.isDestructive = destructive;
    for (const target of next.writeTargets) {
      targets.add(target);
      for (const fallback of uncertainCwds) targets.add(posix.resolve(fallback, posix.relative(virtualCwd, target)));
    }
  };
  const markTarget = (value: string) => {
    targets.add(posix.resolve(virtualCwd, value));
    for (const fallback of uncertainCwds) targets.add(posix.resolve(fallback, value));
  };
  const obfuscated = command.includes('\0') || /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u.test(command);
  if (obfuscated) merge({ ...result('ask', 'shell.obfuscated', '命令包含不可见或非标准空白字符，需要人工检查。'), isDestructive: true });
  if (tree.rootNode.hasError || !(cwd === '/workspace' || cwd.startsWith('/workspace/'))) merge(unknown());
  const visit = (node: Parser.SyntaxNode) => {
    if (node.isMissing || node.type === 'ERROR') merge(unknown());
    switch (node.type) {
      case 'program': case 'list': case 'pipeline': {
        if (node.children.some(child => !child.isNamed && ![';', '&&', '||', '|', '|&', '\n'].includes(child.type))) merge(unknown());
        const originalCwd = virtualCwd;
        if (node.type !== 'pipeline' && (node.children.some(child => [';', '||', '\n'].includes(child.type)) || (node.type === 'program' && node.namedChildren.length > 1))
          && node.descendantsOfType('command').some(child => child.childForFieldName('name')?.text === 'cd')) {
          merge(unknown()); uncertainCwds.add(originalCwd);
        }
        // A pipeline executes its commands in separate environments. A fallback
        // branch may run with either cwd; fail closed instead of guessing.
        if (node.type === 'list' && node.children.some(child => child.type === '||') && node.descendantsOfType('command').some(child => child.childForFieldName('name')?.text === 'cd')) merge(unknown());
        for (const child of node.namedChildren) {
          if (node.type === 'pipeline') virtualCwd = originalCwd;
          visit(child);
        }
        if (node.type === 'pipeline') virtualCwd = originalCwd;
        return;
      }
      case 'comment': return;
      case 'command': {
        commandCount++;
        const words: string[] = [];
        const name = node.childForFieldName('name');
        const executable = name && literal(name);
        const allowFilenameGlobs = executable != null && filenameGlobCommands.has(posix.basename(executable));
        let complete = true;
        for (let i = 1; i < node.namedChildren.length; i++) {
          const previous = node.namedChildren[i - 1];
          const child = node.namedChildren[i];
          const gap = command.slice(previous.endIndex, child.startIndex);
          if (gap.includes('\\\n') && !gap.replaceAll('\\\n', '')) { merge(unknown()); complete = false; }
        }
        for (const child of node.namedChildren) {
          if (child.type === 'variable_assignment') {
            const assignmentName = child.childForFieldName('name');
            const value = child.childForFieldName('value');
            if (assignmentName?.type !== 'variable_name' || (value && literal(value) === undefined)) {
              merge(unknown()); complete = false;
              for (const nested of child.descendantsOfType('command')) visit(nested);
            }
            continue;
          }
          if (child.type === 'word' && /\\[;&|<>]/.test(child.text)) merge(unknown());
          const value = literal(child) ?? (allowFilenameGlobs && child !== name ? simpleFilenameGlob(child) : undefined);
          if (value === undefined) {
            merge(unknown()); complete = false;
            if (child !== name) words.push('__axon_dynamic_operand__');
            for (const nested of child.descendantsOfType('command')) visit(nested);
          } else words.push(value);
        }
        if (executable != null) {
          const policy = commandRule(words, virtualCwd, workRoot);
          merge(policy);
          if (complete) candidate = policy.sessionTrustCandidate;
          if (executable === 'cd' && complete && policy.decision === 'allow') {
            const next = posix.resolve(virtualCwd, words[1]);
            const classification = classifyWorkspacePath(next, { workRoot });
            if (classification.kind === 'deny') merge(result('deny', 'workspace.denied', classification.reason));
            else { if (uncertainCwds.size) uncertainCwds.add(virtualCwd); virtualCwd = next; }
          }
        } else merge(unknown());
        return;
      }
      case 'redirected_statement':
        for (const child of node.namedChildren) visit(child);
        return;
      case 'heredoc_redirect': {
        const delimiter = node.namedChildren.find(child => child.type === 'heredoc_start');
        const literalDelimiter = delimiter && /^'[^']+'$/.test(delimiter.text);
        if (!literalDelimiter || node.descendantsOfType(['expansion', 'command_substitution']).length) {
          merge(unknown());
          for (const nested of node.descendantsOfType('command')) visit(nested);
        }
        return;
      }
      case 'file_redirect': {
        const target = node.childForFieldName('destination');
        for (const nested of node.descendantsOfType('command')) visit(nested);
        const value = target && literal(target);
        const operator = node.children.find(child => !child.isNamed)?.type;
        if (value != null && ['>&', '<&'].includes(operator ?? '') && /^\d+$/.test(value)) return;
        if (!operator || !['>', '>>', '<', '<>', '>|', '&>', '&>>', '>&'].includes(operator) || value == null) { merge(unknown()); return; }
        if (operator !== '<') { decision.isReadOnly = false; markTarget(value); }
        return;
      }
      default: {
        merge(unknown());
        const originalCwd = virtualCwd;
        for (const child of node.namedChildren) visit(child);
        virtualCwd = originalCwd;
      }
    }
  };
  visit(tree.rootNode);
  for (const path of targets) {
    const classification = classifyWorkspacePath(path, { workRoot, allowTemporary: true });
    if (classification.kind === 'deny') merge(result('deny', 'workspace.denied', classification.reason));
    else if (classification.kind === 'ask_immune') merge(result('ask', 'workspace.sensitive', classification.reason));
  }
  decision.writeTargets = [...targets];
  if ((decision.decision === 'ask' || decision.decision === 'allow') && !decision.isDestructive && !obfuscated && commandCount === 1 && !targets.size) {
    // Only script candidates bind executable bytes. Unknown shell syntax never
    // becomes an exact-command grant that could hide a changed script.
    if (candidate) decision.sessionTrustCandidate = candidate;
  } else delete decision.sessionTrustCandidate;
  return decision;
}

/** Child writes are confined to their own tree; ask remains a recoverable gate
 * decision so a foreground parent can obtain approval without stopping siblings. */
export function evaluateSubagentCommand(command: string, workRoot: string): CommandDecision {
  if (!/^\/workspace\/\.axon-subagents\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(workRoot)) return result('deny', 'subagent.restricted', '子专家临时目录无效。');
  return evaluateCommand(command, workRoot, workRoot);
}

interface InspectionCommand { name: string; flags: string[]; literals: string[]; files: string[] }
interface InspectionPipeline { commands: InspectionCommand[]; input?: string; output?: string; append?: boolean }

/** Portable, structured subset for locked images running under CPU emulation.
 * Utilities only get fixed flags, literal data, and already-opened file descriptors.
 * Never pass a user-supplied shell string to this runner. */
export function inspectionPipeline(command: string): InspectionPipeline | undefined {
  const children = parser?.parse(command).rootNode.namedChildren;
  if (children?.length !== 1) return;
  let body = children[0];
  const plan: InspectionPipeline = { commands: [] };
  if (body.type === 'redirected_statement') {
    for (const redirect of body.namedChildren.filter(n => n.type === 'file_redirect')) {
      const dest = redirect.childForFieldName('destination');
      const path = dest && literal(dest);
      const operator = redirect.children.find(n => !n.isNamed)?.type;
      if (!path || redirect.namedChildren.length !== 1) return;
      if (operator === '<' && !plan.input) plan.input = path;
      else if (['>', '>>'].includes(operator ?? '') && !plan.output) {
        plan.output = path; plan.append = operator === '>>';
      } else return;
    }
    body = body.childForFieldName('body')!;
  }
  if (body.type === 'pipeline' && body.children.some(n => !n.isNamed && n.type !== '|')) return;
  const commands = body.type === 'pipeline' ? body.namedChildren : [body];
  const allowedFlags: Record<string, RegExp | null> = {
    cat: /^-[bEnsT]+$/, wc: /^-[cwlLm]+$/, sort: /^-[bdfhnruV]+$/,
    uniq: /^-[cdui]+$/, head: /^-(?:[0-9]+|[nc][+-]?[0-9]+)$/, tail: /^-(?:[0-9]+|[nc][+-]?[0-9]+)$/,
    ls: /^-[la1]+$/, mkdir: /^-p$/, tee: /^-a$/, sed: /^-n$/,
    pwd: null, cp: null, mv: null, touch: null,
    grep: /^-[FEivncwx]+$/, md5sum: /^-[bt]+$/, sha256sum: /^-[bt]+$/,
  };
  for (const node of commands) {
    if (node.type !== 'command') return;
    const words = node.namedChildren.map(literal);
    if (!words.every((word): word is string => word !== undefined)) return;
    const [name, ...args] = words;
    const part: InspectionCommand = { name, flags: [], literals: [], files: [] };
    if (name === 'echo' || name === 'printf') part.literals = args;
    else if (Object.hasOwn(allowedFlags, name)) {
      while (args[0]?.startsWith('-') && args[0] !== '--') {
        if ((name === 'head' || name === 'tail') && (args[0] === '-n' || args[0] === '-c')) {
          const flag = args.shift()!;
          const count = args.shift();
          if (!count || !/^[+-]?[0-9]+$/.test(count)) return;
          part.flags.push(flag, count);
          continue;
        }
        if (!allowedFlags[name]?.test(args[0])) return;
        part.flags.push(args.shift()!);
      }
      if (args[0] === '--') args.shift();
      if (name === 'grep' || name === 'sed') {
        if (args.length === 0) return;
        part.literals.push(args.shift()!);
      }
      if (['cp', 'mv'].includes(name) && args.length !== 2) return;
      if (name === 'pwd' && args.length) return;
      if (name === 'ls' && args.length > 1) return;
      if (name === 'uniq' && args.length > 1) return;
      if (['cp', 'mv', 'touch', 'mkdir'].includes(name) && commands.length !== 1) return;
      part.files = args;
    } else return;
    plan.commands.push(part);
  }
  return plan;
}
