import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent } from 'undici';
import type { ModelPlatform } from '../contracts/index.js';
import { isOrdinaryPrivateAddress, isPublicServiceAddress, normalizedIp } from '../network-address.js';

export class ModelPolicyError extends Error {
  constructor(message = '该目标地址受到模型网络策略限制。') { super(message); }
}

export function isAllowedModelAddress(address: string): boolean {
  let ip = normalizedIp(address);
  // Apply the same IPv4 rules to IPv4-mapped IPv6 literals and DNS responses.
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(ip);
  if (mapped) {
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    ip = [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return isPublicServiceAddress(ip) || isOrdinaryPrivateAddress(ip);
}

type LookupAll = (host: string, options: { all:true; verbatim:true }) => Promise<Array<{address:string; family:number}>>;

/** Supply only the addresses checked for this socket. There is no second DNS lookup. */
export function createModelLookup(resolve: LookupAll = dnsLookup): LookupFunction {
  return (host, options, callback) => {
    void resolve(host, { all: true, verbatim: true }).then(answers => {
      if (answers.some(answer => !isAllowedModelAddress(answer.address))) {
        callback(new ModelPolicyError(), ''); return;
      }
      const selected = answers.find(answer => !options.family || options.family === answer.family);
      if (!selected) callback(Object.assign(new Error('无法解析模型服务地址。'), { code: 'ENOTFOUND' }), '');
      else if (options.all) callback(null, answers);
      else callback(null, selected.address, selected.family);
    }, error => callback(error, ''));
  };
}

// Node 24 fetch supports a per-request Undici dispatcher. Never change the global dispatcher.
const dispatcher = new Agent({ connect: { lookup: createModelLookup(), rejectUnauthorized: true } });

type ModelTarget = Pick<ModelPlatform, 'baseUrl' | 'authMode' | 'httpConfirmed'>;

export function createModelFetch(config: ModelTarget, fetchImpl: typeof fetch = globalThis.fetch): typeof fetch {
  const base = new URL(config.baseUrl);
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const host = normalizedIp(url.hostname);
    if (url.origin !== base.origin || url.username || url.password || base.username || base.password ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && config.httpConfirmed === true)) ||
        (isIP(host) && !isAllowedModelAddress(host))) throw new ModelPolicyError();

    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.delete('host');
    if (config.authMode === 'none') {
      for (const name of ['authorization', 'x-api-key', 'api-key', 'proxy-authorization', 'cookie']) headers.delete(name);
    }
    const options = { ...init, headers, dispatcher, redirect: 'manual' as const };
    const response = await fetchImpl(input, options);
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new ModelPolicyError('模型服务返回了重定向，请直接配置最终地址。');
    }
    return response;
  };
}
