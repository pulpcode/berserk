import Parser from 'tree-sitter';
import Bash from 'tree-sitter-bash';
import { posix } from 'node:path';

export interface CommandDecision { decision: 'allow' | 'ask' | 'deny'; ruleId: string; reason: string; version: string }
export const COMMAND_POLICY_VERSION = 'axon-bash-v2';
const denied = new Set(['sudo', 'su', 'doas', 'mount', 'umount', 'nsenter', 'chroot']);
const destructive = new Set(['rm', 'rmdir', 'unlink', 'shred', 'truncate', 'chmod', 'chown', 'chgrp']);
const shells = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'fish']);
const delegates = new Set(['eval', 'source', '.', 'exec', 'builtin', 'time', 'timeout', 'xargs', 'nice', 'nohup', 'watch', 'setsid', 'chrt', 'taskset']);
const interpreters = new Set(['perl', 'ruby', 'php', 'awk', 'gawk', 'mawk', 'lua', 'Rscript']);
const filenameGlobCommands = new Set(['ls', 'md5sum', 'sha256sum', 'wc']);
const score = { allow: 0, ask: 1, deny: 2 };
const result = (decision: CommandDecision['decision'], ruleId: string, reason: string): CommandDecision => ({ decision, ruleId, reason, version: COMMAND_POLICY_VERSION });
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

function commandRule(input: string[]): CommandDecision {
  const words = [...input];
  // Handle only literal assignments and the simple forms of these wrappers.
  for (let depth = 0; depth < input.length; depth++) {
    const name = posix.basename(words[0] ?? '');
    if (name === 'env') {
      words.shift();
      if (words[0] === '--') words.shift();
      // env accepts literal names beyond shell assignment identifiers. Its
      // option terminator precedes assignments, rather than following them.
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
  if (!name) return unknown();
  if (denied.has(name)) return result('deny', 'shell.environment', '本期不允许提权或切换执行环境；请在当前沙盒权限内完成任务。');
  if (destructive.has(name)) return result('ask', 'shell.modify', `${name} 可能删除、截断文件或修改文件权限／归属，请确认完整命令。`);
  if (shells.has(name) || /\.(?:sh|bash|zsh|ksh)$/.test(name) || delegates.has(name) || interpreters.has(name)) return unknown();
  if (['cd', 'pushd', 'popd'].includes(name)
    && !(words[0] === 'cd' && args.length === 1 && ['/workspace', '.'].includes(args[0]))) return unknown();
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(name) || ['node', 'nodejs'].includes(name)) {
    // Ordinary file scripts stay usable; their contents are explicitly not audited.
    if (!args.length || args[0].startsWith('-')) return unknown();
  }
  if (name === 'git') {
    let i = 0;
    for (; i < args.length && args[i].startsWith('-'); i++) {
      const arg = args[i];
      if (arg === '-C' || arg === '-c') { if (!args[++i]) return unknown(); }
      else if (/^-[Cc].+/.test(arg)) continue;
      else if (['--no-pager', '--paginate', '--literal-pathspecs', '--no-optional-locks'].includes(arg)) continue;
      else return unknown();
    }
    const subcommand = args[i];
    if (['clean', 'restore'].includes(subcommand) || (subcommand === 'reset' && args.slice(i + 1).some(arg => /^--hard(?:=|$)/.test(arg)))) {
      return result('ask', 'git.overwrite', '该 Git 命令可能清理或覆盖工作区内容，请确认完整命令。');
    }
    if (subcommand === 'reset' && args.slice(i + 1).some(arg => arg.startsWith('-') && !['--soft', '--mixed', '--keep', '--merge', '--', '-q', '--quiet'].includes(arg))) return unknown();
  }
  return result('allow', 'shell.ordinary', '可分析的普通命令，在既有 Docker 沙盒中执行。');
}

/** Policy is an entry check, not a semantic audit of executable/script contents.
 * Infrastructure errors deliberately escape: the host must terminate, not ask/allow. */
export function evaluateCommand(command: string, cwd = '/workspace'): CommandDecision {
  if (typeof command !== 'string' || !command.trim() || command.includes('\0')) return unknown();
  parser ??= new Parser();
  parser.setLanguage(Bash);
  const tree = parser.parse(command);
  if (!tree) throw new Error('命令解析器未返回语法树。');
  let decision = result('allow', 'shell.ordinary', '可分析的普通命令，在既有 Docker 沙盒中执行。');
  const merge = (next: CommandDecision) => { if (score[next.decision] > score[decision.decision]) decision = next; };
  if (tree.rootNode.hasError || cwd !== '/workspace') merge(unknown());
  const visit = (node: Parser.SyntaxNode) => {
    if (node.isMissing || node.type === 'ERROR') merge(unknown());
    switch (node.type) {
      case 'program': case 'list': case 'pipeline':
        if (node.children.some(child => !child.isNamed && ![';', '&&', '||', '|', '|&', '\n'].includes(child.type))) merge(unknown());
        for (const child of node.namedChildren) visit(child);
        return;
      case 'comment': return;
      case 'command': {
        const words: string[] = [];
        const name = node.childForFieldName('name');
        const executable = name && literal(name);
        const allowFilenameGlobs = executable !== null && executable !== undefined && filenameGlobCommands.has(posix.basename(executable));
        // The grammar can split a word around a skipped escaped newline.
        // Such fragments are not separate argv entries in Bash.
        for (let i = 1; i < node.namedChildren.length; i++) {
          const previous = node.namedChildren[i - 1];
          const child = node.namedChildren[i];
          const gap = command.slice(previous.endIndex, child.startIndex);
          if (gap.includes('\\\n') && !gap.replaceAll('\\\n', '')) merge(unknown());
        }
        for (const child of node.namedChildren) {
          if (child.type === 'variable_assignment') {
            const name = child.childForFieldName('name');
            const value = child.childForFieldName('value');
            if (name?.type !== 'variable_name' || (value && literal(value) === undefined)) {
              merge(unknown());
              for (const nested of child.descendantsOfType('command')) visit(nested);
            }
            continue;
          }
          const value = literal(child) ?? (allowFilenameGlobs && child !== name ? simpleFilenameGlob(child) : undefined);
          if (value === undefined) {
            merge(unknown());
            // Known nested invocations still take precedence, e.g. sudo inside $(...).
            for (const nested of child.descendantsOfType('command')) visit(nested);
          } else words.push(value);
        }
        // Do not shift arguments into the executable position when its name was dynamic.
        if (executable !== null && executable !== undefined) merge(commandRule(words));
        else merge(unknown());
        return;
      }
      case 'redirected_statement':
        for (const child of node.namedChildren) visit(child);
        return;
      case 'file_redirect': {
        const target = node.childForFieldName('destination');
        // Redirection operands may themselves invoke commands before the
        // outer command runs; retain deny precedence for those invocations.
        for (const nested of node.descendantsOfType('command')) visit(nested);
        const value = target && literal(target);
        const operator = node.children.find(child => !child.isNamed)?.type;
        if (value !== undefined && value !== null && ['>&', '<&'].includes(operator ?? '') && /^\d+$/.test(value)) return;
        if (!operator || !['>', '>>', '<', '<>', '>|', '&>', '&>>'].includes(operator) || value === undefined || value === null) { merge(unknown()); return; }
        const path = posix.resolve(cwd, value);
        if (!value || value.split('/').includes('..') || !(path === '/workspace' || path.startsWith('/workspace/') || path === '/tmp' || path.startsWith('/tmp/') || path === '/dev/null')) merge(unknown());
        return;
      }
      default:
        merge(unknown());
        for (const child of node.namedChildren) visit(child);
    }
  };
  visit(tree.rootNode);
  return decision;
}

const childCommands = new Set(['cat', 'ls', 'wc', 'head', 'tail', 'cut', 'sort', 'uniq', 'grep', 'rg',
  'md5sum', 'sha256sum', 'pwd', 'echo', 'printf', 'cp', 'mv', 'tee', 'sed', 'touch', 'mkdir', 'python', 'python3', 'node']);
const childRoot = /^\/workspace\/\.axon-subagents\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;
const rejectChild = (reason: string): CommandDecision => result('deny', 'subagent.restricted', reason);

/** The AST gives immediate feedback on explicit destinations. The in-container
 * guard enforces the same boundary on scripts, implicit filenames and syscalls. */
export function evaluateSubagentCommand(command: string, workRoot: string): CommandDecision {
  const parent = evaluateCommand(command);
  if (parent.decision !== 'allow') return { ...parent, decision: 'deny' };
  if (!childRoot.test(workRoot)) return rejectChild('子专家临时目录无效。');
  const tree = parser!.parse(command);
  const writable = (value: string) => {
    const path = posix.resolve(workRoot, value);
    return !!value && !value.split('/').includes('..') && !value.includes('\\') &&
      (path === workRoot || path.startsWith(workRoot + '/') || path === '/tmp' || path.startsWith('/tmp/'));
  };
  const deniedWrite = () => rejectChild('子专家只能修改自己的临时目录或 /tmp 中的文件。');
  for (const redirect of tree.rootNode.descendantsOfType('file_redirect')) {
    const operator = redirect.children.find(child => !child.isNamed)?.type;
    if (operator === '<' || operator === '<&' || operator === '>&') continue;
    const destination = redirect.childForFieldName('destination');
    const target = destination && literal(destination);
    if (target !== '/dev/null' && (!target || !writable(target))) return deniedWrite();
  }
  for (const node of tree.rootNode.descendantsOfType('command')) {
    const nameNode = node.childForFieldName('name');
    const name = nameNode && literal(nameNode);
    if (!name || !childCommands.has(name) || node.namedChildren.some(n => n.type === 'variable_assignment')) {
      return rejectChild('该调用形式不在子专家可分析的命令范围内。');
    }
    const args = node.namedChildren.filter(n => n.id !== nameNode!.id)
      .map(n => literal(n) ?? simpleFilenameGlob(n) ?? '');
    const operands = args.filter(v => !v.startsWith('-') || v === '-');
    let targets: string[] = [];
    if (name === 'mv' || name === 'cp') {
      // Accept ordinary source... destination syntax. Target-directory, backup
      // and link options alter which operands are modified and are not supported.
      if (args.some(v => v.startsWith('-') && v !== '--' && !/^-[frRTvn]+$/.test(v))) return deniedWrite();
      targets = name === 'mv' ? operands : operands.slice(-1);
    } else if (name === 'touch' || name === 'mkdir' || name === 'tee') {
      if (args.some(v => v.startsWith('-') && v !== '--' && !/^-[acpm]+$/.test(v))) return deniedWrite();
      targets = operands;
    } else if (name === 'sed') {
      const expr = operands[0] ?? '';
      // These simple print/substitute forms cannot open implicit r/w/e files.
      if (!/^s\/(?:\\.|[^/\\\n])*\/(?:\\.|[^/\\\n])*\/[gIip0-9]*$/.test(expr) && !/^\d+(?:,\d+)?p$/.test(expr)) return deniedWrite();
      if (args.some(v => v.startsWith('-') && !['-i', '-n', '--'].includes(v))) return deniedWrite();
      if (args.includes('-i')) targets = operands.slice(1);
    } else if (name === 'uniq') {
      if (args.some(v => v.startsWith('-') && v !== '--' && !/^-[cdui]+$/.test(v))) return deniedWrite();
      targets = operands.slice(1);
    } else if (name === 'sort') {
      if (args.some(v => v.startsWith('--output') || /^-[^-]*o/.test(v))) return deniedWrite();
    }
    if (targets.some(v => !writable(v))) return deniedWrite();
  }
  return parent;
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
