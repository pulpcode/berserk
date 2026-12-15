import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import type { ConnectorConfigInput } from '../contracts/connectors.js';
import { RequestError } from '../contracts/errors.js';
import { isApprovableMcpAddress, isPublicConnectorAddress, normalizedIp } from './network.js';

type Target = Pick<ConnectorConfigInput, 'endpoint' | 'approvedTargets' | 'auth'>;
type Resolve = (host: string) => Promise<Array<{address:string}>>;

async function addresses(host: string, resolve: Resolve): Promise<string[]> {
  if (isIP(host)) return [host];
  let timer: NodeJS.Timeout | undefined;
  try {
    const answers = await Promise.race([
      resolve(host),
      new Promise<never>((_, reject) => { timer = setTimeout(reject, 5000); }),
    ]);
    if (!answers.length) throw new Error();
    return [...new Set(answers.map(answer => normalizedIp(answer.address)))].sort();
  } catch {
    throw new RequestError('CONNECTOR_DNS_UNAVAILABLE', '无法解析 MCP 服务地址，请检查主机名或稍后重试。', 502);
  } finally {
    clearTimeout(timer);
  }
}

/** Only called for administrator previews and grants. Never sends MCP headers or requests. */
export async function networkPreview(target: Target, resolve: Resolve = host => lookup(host, {all:true, verbatim:true})) {
  const url = new URL(target.endpoint);
  const http = url.protocol === 'http:';
  const answers = await addresses(normalizedIp(url.hostname), resolve);
  const privateAddresses = answers.filter(ip => !isPublicConnectorAddress(ip));
  if (privateAddresses.some(ip => !isApprovableMcpAddress(ip))) {
    throw new RequestError('CONNECTOR_ADDRESS_BLOCKED', '该服务包含受限网络地址，无法批准。', 400);
  }
  const approvedTargets = [...(http ? [url.origin] : []), ...privateAddresses];
  if (approvedTargets.length > 64) throw new RequestError('CONNECTOR_ADDRESS_LIMIT', '该服务的网络地址过多。', 400);
  return {
    approvedTargets, http, privateAddresses,
    loopback: privateAddresses.some(ip => ip === '::1' || ip.startsWith('127.')),
    requiresConfirmation: approvedTargets.some(entry => !target.approvedTargets.includes(entry)),
  };
}

/** Empty and unchanged permissions stay offline. A new grant must match the saved endpoint at confirmation time. */
export async function validateNetworkChange(config: Target, current?: Target, resolve?: Resolve): Promise<void> {
  const grants = config.approvedTargets;
  if (!grants.length) return;
  const mismatch = () => new RequestError('CONNECTOR_NETWORK_CHANGED', '连接目标或网络地址已变化，请重新测试并确认。', 409);
  if (current) {
    if (current.endpoint !== config.endpoint || !isDeepStrictEqual(current.auth, config.auth)) throw mismatch();
    if (isDeepStrictEqual(current.approvedTargets, grants)) return;
  }
  const url = new URL(config.endpoint);
  // Older clients may supply the exact HTTPS origin, which grants no additional access.
  if (url.protocol === 'https:' && grants.length === 1 && grants[0] === url.origin) return;
  // Keep create offline. Directly configured IP literals and the exact HTTP origin
  // can be checked without DNS. DNS-derived IP grants require a saved revision.
  if (!current && !isIP(normalizedIp(url.hostname))) {
    if (grants.length === 1 && grants[0] === url.origin) return;
    throw mismatch();
  }
  const {approvedTargets} = await networkPreview(config, resolve);
  if (grants.length !== approvedTargets.length || !approvedTargets.every(entry => grants.includes(entry))) throw mismatch();
}
