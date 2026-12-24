import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

// Ensure vendor CSS and worker files for maplibre-gl exist
const vendorDir = path.join(root, 'fixtures', 'vendor');
fs.mkdirSync(vendorDir, { recursive: true });
for (const fname of ['maplibre-gl.css', 'maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs']) {
  fs.copyFileSync(
    path.join(root, 'node_modules', 'maplibre-gl', 'dist', fname),
    path.join(vendorDir, fname),
  );
}

// Build fixture bundle (maplibre-gl + qrcode + app.js)
await build({
  entryPoints: [path.join(root, 'fixtures', 'app.js')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  outfile: path.join(root, 'fixtures', 'dist', 'app.bundle.js'),
  minify: true,
});

// Build client viewer bundle (@novnc/novnc + jsqr + viewer.mjs)
await build({
  entryPoints: [path.join(root, 'client', 'viewer.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  outfile: path.join(root, 'client', 'dist', 'viewer.bundle.js'),
  minify: true,
});

console.log('Built fixture & client bundles successfully.');
