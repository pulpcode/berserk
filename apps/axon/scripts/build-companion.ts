import { bundleDriver } from './companion-archive.js';
import { mkdir, readFile, readdir, copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = fileURLToPath(new URL('../extension/', import.meta.url));

export function deploymentOrigin(raw: string) {
  const url = new URL(raw);
  // Only an exact origin can be used for both the embed and the extension's sender check.
  if (!['http:', 'https:'].includes(url.protocol) || url.hostname === '0.0.0.0' || raw !== url.origin || !/^[a-z0-9.-]+$/.test(url.hostname)) {
    throw new Error('需要完整的 HTTP/HTTPS 源站地址，不含路径、凭据、查询参数、通配符或末尾斜杠。');
  }
  return url;
}

export async function buildCompanion(raw: string, output: string) {
  const url = deploymentOrigin(raw);
  const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
  const html = await readFile(join(source, 'sidepanel.html'), 'utf8');
  const local = 'http://127.0.0.1:4310/browser-companion';
  if (!html.includes(local)) throw new Error('请检查侧栏模板中的嵌入地址。');
  // Match patterns omit ports. The worker must still check the full origin.
  const match = url.protocol + '//' + url.hostname + '/*';
  manifest.permissions.push('debugger');
  manifest.homepage_url = url.origin + '/';
  manifest.host_permissions = [match];
  for (const entry of manifest.content_scripts ?? []) entry.matches = [match];
  manifest.web_accessible_resources = [{ resources: ['control.html'], matches: [match] }];
  manifest.content_security_policy = {
    extension_pages: "script-src 'self'; object-src 'none'; frame-src " + url.origin + " 'self'; frame-ancestors 'self' " + url.origin,
  };

  const files = (await readdir(source, { withFileTypes: true })).filter(entry =>
    entry.isFile() && /\.(html|js|css|png)$/.test(entry.name) && entry.name !== 'sidepanel.html');
  await mkdir(output);
  for (const file of files) await copyFile(join(source, file.name), join(output, file.name));
  await bundleDriver(output);
  await writeFile(join(output, 'sidepanel.html'), html.replace(local, url.origin + '/browser-companion'));
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , origin, output] = process.argv;
  if (!origin || !output) throw new Error('用法：npx tsx scripts/build-companion.ts https://axon.example.com 新目录');
  await buildCompanion(origin, output);
}
