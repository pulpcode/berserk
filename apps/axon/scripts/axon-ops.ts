import '../src/server/bootstrap-env.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptsDir = fileURLToPath(new URL('./', import.meta.url));
const appRoot = fileURLToPath(new URL('../', import.meta.url));

const MIGRATION_SCRIPTS: Record<string, string> = {
  workspace: 'migrate-workspace.ts',
  seats: 'migrate-seats.ts',
  capabilities: 'migrate-capabilities.ts',
  'capabilities-r2': 'migrate-capabilities-r2.ts',
  administrators: 'migrate-administrators.ts',
  'skills-r3': 'migrate-skills-r3.ts',
  'connectors-r4': 'migrate-connectors-r4.ts',
  'director-sources': 'migrate-director-sources.ts',
};

function printHelp(): void {
  console.info([
    'Axon 容器与实例运维入口（axon-ops）',
    '',
    '用法：',
    '  node --import tsx scripts/axon-ops.ts <子命令> [参数...]',
    '',
    '子命令：',
    '  preflight              检查环境配置、Docker 架构与沙盒/挂载连通性',
    '  init                   非交互幂等初始化数据目录、密钥文件与席位账号',
    '  seats-check            只读对账席位清单（seats.json）与数据库配置',
    '  account                管理管理员/业务席位账号（支持 --password-stdin）',
    '  migrate <目标> [...]   执行离线数据迁移（目标：' + Object.keys(MIGRATION_SCRIPTS).join(' | ') + '）',
  ].join('\n'));
}

function runScript(scriptName: string, scriptArgs: string[]): never {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', `${scriptsDir}${scriptName}`, ...scriptArgs],
    { cwd: appRoot, stdio: 'inherit', env: process.env },
  );
  process.exit(result.status ?? 1);
}

const [subcommand, ...rest] = process.argv.slice(2);

if (!subcommand || subcommand === '--help' || subcommand === '-h' || subcommand === 'help') {
  printHelp();
  process.exit(subcommand ? 0 : 1);
}

switch (subcommand) {
  case 'preflight':
    runScript('deploy-preflight.ts', rest);
    break;
  case 'init':
    runScript('deploy-init.ts', rest);
    break;
  case 'seats-check':
    runScript('check-seat-deployment.ts', rest);
    break;
  case 'account':
    runScript('access-admin.ts', rest);
    break;
  case 'migrate': {
    const [target, ...migrateArgs] = rest;
    const script = target ? MIGRATION_SCRIPTS[target] : undefined;
    if (!script) {
      console.error(`请指定有效的迁移目标：${Object.keys(MIGRATION_SCRIPTS).join(' | ')}`);
      process.exit(1);
    }
    runScript(script, migrateArgs);
    break;
  }
  default:
    console.error(`未知运维子命令：${subcommand}`);
    printHelp();
    process.exit(1);
}
