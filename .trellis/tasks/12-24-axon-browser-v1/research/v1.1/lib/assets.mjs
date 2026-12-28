import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const v11Root = path.resolve(__dirname, '..');
export const liveviewRoot = path.resolve(v11Root, '..', 'liveview-lab');
export const repoRoot = path.resolve(v11Root, '..', '..', '..', '..', '..');
export const axonRoot = path.join(repoRoot, 'apps', 'axon');
export const buildRoot = '/tmp/axon-v1.1-assets';

const requireFromLab = createRequire(path.join(liveviewRoot, 'package.json'));
const requireFromAxon = createRequire(path.join(axonRoot, 'package.json'));

export function loadLabPackage(name) {
  return requireFromLab(name);
}

export function loadAxonPackage(name) {
  return requireFromAxon(name);
}

export async function ensureAssetsBuilt(force = false) {
  const fixtureBundle = path.join(buildRoot, 'fixtures', 'dist', 'app.bundle.js');
  const viewerBundle = path.join(buildRoot, 'client', 'dist', 'viewer-v11.bundle.js');
  const vendorCss = path.join(buildRoot, 'fixtures', 'vendor', 'maplibre-gl.css');
  if (!force && fs.existsSync(fixtureBundle) && fs.existsSync(viewerBundle) && fs.existsSync(vendorCss)) {
    return buildRoot;
  }

  const { build } = loadLabPackage('esbuild');
  const vendorDir = path.join(buildRoot, 'fixtures', 'vendor');
  fs.mkdirSync(vendorDir, { recursive: true });
  fs.mkdirSync(path.join(buildRoot, 'fixtures', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(buildRoot, 'client', 'dist'), { recursive: true });

  const maplibreDist = path.join(liveviewRoot, 'node_modules', 'maplibre-gl', 'dist');
  for (const fname of ['maplibre-gl.css', 'maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs']) {
    fs.copyFileSync(path.join(maplibreDist, fname), path.join(vendorDir, fname));
  }

  await build({
    entryPoints: [path.join(liveviewRoot, 'fixtures', 'app.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    outfile: fixtureBundle,
    nodePaths: [path.join(liveviewRoot, 'node_modules')],
    minify: true,
  });

  await build({
    entryPoints: [path.join(v11Root, 'client', 'viewer-v11.mjs')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    outfile: viewerBundle,
    nodePaths: [path.join(liveviewRoot, 'node_modules')],
    minify: true,
  });

  return buildRoot;
}
