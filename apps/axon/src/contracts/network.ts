export type SandboxNetworkPolicyMode = 'ask_unknown' | 'allow_public';

export interface HumanBrowserNetworkConfig {
  policy: 'allow_public' | 'allowlist_only' | 'disabled';
  allowedDomains: string[];
  allowPrivateTargets: string[];
}

export interface SandboxNetworkConfig {
  enabled: boolean;
  policy: SandboxNetworkPolicyMode;
  allowedDomains: string[];
  blockedDomains: string[];
  privatePolicy?: 'deny' | 'ask';
  allowPrivateTargets: string[];
}

const DOMAIN_PATTERN = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const RESERVED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

export function normalizeDomainHost(raw: string): string {
  return raw.trim().replace(/\.$/, '').toLowerCase();
}

export function isValidDomainPattern(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 253 || trimmed !== trimmed.replace(/\.$/, '')) return false;
  const normalized = trimmed.toLowerCase();
  if (!DOMAIN_PATTERN.test(normalized)) return false;
  if (/^\d+(?:\.\d+){3}$/.test(normalized)) return false;
  const base = normalized.startsWith('*.') ? normalized.slice(2) : normalized;
  if (base === 'localhost' || RESERVED_SUFFIXES.some(suffix => base === suffix.slice(1) || base.endsWith(suffix))) {
    return false;
  }
  const labels = base.split('.');
  return labels.length >= 2 && labels.every(label => label.length >= 1 && label.length <= 63);
}

export function parseDomainPatternList(raw: string | undefined, envName: string): string[] {
  if (raw === undefined || !raw.trim()) return [];
  const entries = raw.split(',').map(item => item.trim()).filter(Boolean);
  const normalized: string[] = [];
  for (const entry of entries) {
    if (!isValidDomainPattern(entry)) {
      throw new Error(`${envName} 包含无效域名模式：${entry}（须为合法公网域名或 *.example.com 通配模式）。`);
    }
    const lower = entry.toLowerCase();
    if (!normalized.includes(lower)) normalized.push(lower);
  }
  return normalized;
}

export function matchesDomainPattern(host: string, pattern: string): boolean {
  const normalizedHost = normalizeDomainHost(host);
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedHost || !normalizedPattern) return false;
  if (normalizedPattern.startsWith('*.')) {
    const suffix = normalizedPattern.slice(1); // '.example.com'
    return normalizedHost.length > suffix.length && normalizedHost.endsWith(suffix);
  }
  return normalizedHost === normalizedPattern;
}

export function matchesAnyDomainPattern(host: string, patterns: readonly string[]): boolean {
  return patterns.some(pattern => matchesDomainPattern(host, pattern));
}
