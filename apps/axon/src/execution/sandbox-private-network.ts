import { BlockList, isIP } from 'node:net';
import type { SandboxNetworkConfig } from '../contracts/network.js';
import { isOrdinaryPrivateAddress, isPublicServiceAddress, normalizedIp } from '../network-address.js';

export function sandboxAddressKind(address: string) {
  if (address === '::1' || (isIP(address) === 4 && address.startsWith('127.'))) return 'loopback';
  if (isOrdinaryPrivateAddress(address)) return 'private';
  return isPublicServiceAddress(address) ? 'public' : 'special';
}

function parseTarget(raw: string) {
  const invalid = () => new Error('LAB_SANDBOX_ALLOW_PRIVATE_TARGETS 须填写主机、IP、HTTP(S) 源站或有效 CIDR。');
  if (raw.includes('%')) throw invalid();
  if (raw.includes('/') && !raw.includes('://')) {
    const parts = raw.split('/');
    const [address, prefix] = parts;
    const family = isIP(address);
    if (parts.length !== 2 || !family || !/^(0|[1-9]\d{0,2})$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128)) throw invalid();
    const subnet = new BlockList();
    subnet.addSubnet(address, Number(prefix), family === 4 ? 'ipv4' : 'ipv6');
    return { subnet, family };
  }
  if (isIP(raw)) return { host: normalizedIp(raw) };
  const origin = /^https?:\/\/[^/?#@\\\s]+\/?$/i.test(raw);
  if (!origin && !/^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?|\[[a-f0-9:]+\])$/i.test(raw)) throw invalid();
  let url: URL;
  try { url = new URL(origin ? raw : 'http://' + raw); } catch { throw invalid(); }
  if (url.port === '0' || !url.hostname) throw invalid();
  return {
    host: normalizedIp(url.hostname.replace(/\.$/, '')),
    protocol: origin ? url.protocol.slice(0,-1) : undefined,
    port: origin ? Number(url.port || (url.protocol === 'https:' ? 443 : 80)) : undefined,
  };
}

export function parsePrivateTargets(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const targets = [...new Set(raw.split(',').map(value => value.trim()))];
  for (const target of targets) parseTarget(target);
  return targets;
}

// Compile once per proxy. A match only permits a user prompt, never a connection.
export function privateTargetPolicy(config: SandboxNetworkConfig) {
  const targets = config.allowPrivateTargets.map(parseTarget);
  return (kind: 'private' | 'loopback', host: string, port: number, protocol: string, addresses: string[]) => {
    if (config.privatePolicy === 'deny') return false;
    if (kind === 'loopback' && config.privatePolicy !== undefined) return false;
    if (!targets.length) return config.privatePolicy === 'ask';
    return addresses.every(address => targets.some(target => {
      // Node BlockList otherwise includes IPv4-mapped addresses in broad IPv6 ranges.
      if (target.subnet) return kind === 'private' && target.family === isIP(address)
        && target.subnet.check(address, target.family === 4 ? 'ipv4' : 'ipv6');
      if (target.protocol && (target.protocol !== protocol || target.port !== port || target.host !== host)) return false;
      return target.host === address || (kind === 'private' && target.host === host);
    }));
  };
}

/**
 * Strictly matches ONLY explicitly allowlisted ordinary private targets (RFC1918/ULA).
 * Used by Managed Browser human takeover (PD-1): rejects deny policy, empty allowlists
 * (even when privatePolicy === 'ask'), unmatched private targets, and ALL loopback/special
 * addresses (including legacy configurations).
 */
export function matchesExplicitPrivateTarget(config: SandboxNetworkConfig) {
  const targets = config.allowPrivateTargets.map(parseTarget);
  return (host: string, port: number, protocol: string, addresses: string[]) => {
    if (config.privatePolicy === 'deny' || !targets.length || !addresses.length) return false;
    const normalizedHost = normalizedIp(host.replace(/\.$/, ''));
    return addresses.every(raw => {
      const address = normalizedIp(raw);
      if (sandboxAddressKind(address) !== 'private') return false;
      return targets.some(target => {
        if (target.subnet) return target.family === isIP(address)
          && target.subnet.check(address, target.family === 4 ? 'ipv4' : 'ipv6');
        if (target.protocol && (target.protocol !== protocol || target.port !== port || target.host !== normalizedHost)) return false;
        return target.host === address || target.host === normalizedHost;
      });
    });
  };
}
