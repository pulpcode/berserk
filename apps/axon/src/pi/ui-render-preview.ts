import { parseJsonStrict } from '../resources/files.js';

/**
 * Pi's parsed arguments can contain an unfinished value (1 can still become 12).
 * Only try parsing prefixes at actual JSON boundaries. The cursor scans each
 * character once and only complete top-level fields or component objects cause
 * a snapshot, independently of where the provider splits its chunks.
 */
export class UiArgumentStream {
  private raw = '';
  private brackets: string[] = [];
  private quoted = false;
  private escaped = false;
  private topLevelValue = false;
  private bytes = 0;
  private componentsSeen = 0;
  private invalid = false;

  push(delta: string): unknown {
    if (this.invalid || !delta) return;
    this.bytes += Buffer.byteLength(delta);
    if (this.bytes > 1024 * 1024) {
      this.invalid = true;
      this.raw = '';
      return null;
    }
    const start = this.raw.length;
    this.raw += delta;
    let candidate: { end: number; suffix: string } | undefined;
    for (let i = start; i < this.raw.length; i++) {
      const char = this.raw[i];
      if (this.quoted) {
        if (this.escaped) this.escaped = false;
        else if (char === '\\') this.escaped = true;
        else if (char === '"') {
          this.quoted = false;
          if (this.topLevelValue) candidate = { end: i + 1, suffix: '}' };
        }
        continue;
      }
      if (char === '"') {
        this.quoted = true;
        this.topLevelValue = false;
        if (this.brackets.length === 1 && this.brackets[0] === '{') {
          let prev = i - 1;
          while (prev >= 0 && /\s/.test(this.raw[prev])) prev--;
          this.topLevelValue = this.raw[prev] === ':';
        }
        continue;
      }
      if (char === '[' || char === '{') { this.brackets.push(char); continue; }
      if (char !== ']' && char !== '}') continue;
      if (this.brackets.pop() !== (char === ']' ? '[' : '{')) {
        this.invalid = true;
        return null;
      }
      if (char === '}' && this.brackets.length === 2 && this.brackets[0] === '{' && this.brackets[1] === '[') {
        if (++this.componentsSeen > 16) { this.invalid = true; return null; }
        candidate = { end: i + 1, suffix: ']}' };
      } else if (char === ']' && this.brackets.length === 1 && this.brackets[0] === '{') {
        candidate = { end: i + 1, suffix: '}' };
      } else if (char === '}' && !this.brackets.length) {
        candidate = { end: i + 1, suffix: '' };
      }
    }
    if (!candidate) return;
    try { return parseJsonStrict(this.raw.slice(0, candidate.end) + candidate.suffix); }
    catch { return null; }
  }

  complete(): unknown {
    if (this.invalid || this.quoted || this.brackets.length) return;
    try { return parseJsonStrict(this.raw); } catch { return; }
  }
}
