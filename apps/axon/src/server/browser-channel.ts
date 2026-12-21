import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// The unpacked build pins its public manifest key so a different unpack directory
// does not change the browser-supplied Origin. This isn't a login credential.
const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
export const version = manifest.version as string;
export const archivePath = '/api/extensions/chrome/axon-' + version + '.zip';
const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
  .slice(0, 32).replace(/./g, d => String.fromCharCode(97 + parseInt(d, 16)));
export const extensionOrigin = 'chrome-extension://' + id;
export const controlPath = '/api/sessions/:id/browser-control';
