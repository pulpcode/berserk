import { isIP } from 'node:net';

export function normalizedIp(address: string): string {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase();
  return isIP(ip) === 6 && !ip.includes('%') ? new URL(`http://[${ip}]`).hostname.slice(1, -1) : ip;
}

/** Private network approvals never override metadata, link-local or special-use blocks. */
export function isOrdinaryPrivateAddress(address: string): boolean {
  const ip = normalizedIp(address);
  if (isIP(ip) === 4) {
    const [a,b] = ip.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return ip === '::1' || (isIP(ip) === 6 && !ip.includes('%') && /^f[cd]/.test(ip) && ip !== 'fd00:ec2::254');
}

// Azure's platform endpoint is a public-looking literal. Keep the sandbox's shared classifier independent.
export function isPublicServiceAddress(address: string): boolean {
  return address !== '168.63.129.16' && isPublicAddress(address);
}

/** Fail closed for special-use IPv4 and IPv6; IPv4-mapped IPv6 cannot bypass the IPv4 rules. */
export function isPublicAddress(address: string): boolean {
  address = normalizedIp(address);
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  if (isIP(address) !== 6 || address.includes('%')) return false;
  // Only global-unicast 2000::/3. Exclude documentation, transition and protocol-assignment ranges.
  const [firstText, secondText] = address.split(':');
  const first = Number.parseInt(firstText, 16);
  const second = Number.parseInt(secondText || '0', 16);
  return first >= 0x2000 && first <= 0x3fff &&
    !(first === 0x2001 && (second <= 0x1ff || second === 0xdb8)) && first !== 0x2002 && first !== 0x3fff;
}
