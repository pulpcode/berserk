import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export async function bundleDriver(output: string) {
  await build({
    entryPoints: [fileURLToPath(new URL('./companion-driver.js', import.meta.url))],
    outfile: join(output, 'driver.js'), target: 'chrome116', platform: 'browser',
    bundle: true, format: 'esm', minify: true, legalComments: 'inline',
    plugins: [{
      name: 'no-node-runtime',
      setup(ctx) {
        ctx.onResolve({filter: /^(node:path|@puppeteer\/browsers)$/}, ({path}) => ({ path, namespace: 'unsupported' }));
        ctx.onLoad({filter: /.*/, namespace: 'unsupported'}, () => ({
          contents: 'module.exports = new Proxy({}, { get() { throw Error("Node-only operation"); } });',
          loader: 'js',
        }));
      },
    }],
  });
}

export async function companionArchive(origin: string) {
  const { buildCompanion } = await import('./build-companion.js');
  const root = await mkdtemp(join(tmpdir(), 'axon-package-'));
  try {
    const dir = join(root, 'chrome');
    await buildCompanion(origin, dir);
    const files: Record<string, Uint8Array> = {};
    for (const name of await readdir(dir)) files[name] = await readFile(join(dir, name));
    return Buffer.from(zipSync(files));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
