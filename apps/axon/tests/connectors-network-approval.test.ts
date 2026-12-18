import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { CapabilityService } from '../src/capabilities/service.js';
import { initializeR2Schema } from '../src/capabilities/management.js';
import { initializeSkillSchema } from '../src/skills/service.js';
import { createPinnedMcpFetch, createPinnedLookup } from '../src/connectors/network.js';
import { networkPreview, validateNetworkChange } from '../src/connectors/network-approval.js';
import { ConnectorService } from '../src/connectors/service.js';
import { RequestError } from '../src/contracts/errors.js';
import { connectorRoutes } from '../src/server/connector-routes.js';
import { startControlledMcp } from '../scripts/mcp-controlled-fixture.js';

const config = (endpoint: string, approvedTargets: string[] = []) => ({
  endpoint, approvedTargets, auth: { mode: 'none', credentialSource: 'organization' } as const,
});
const answers = (...addresses: string[]) => async () => addresses.map(address => ({address}));

describe('admin MCP network preview', () => {
  it('derives normalized origin and exact private IPs for the saved service only', async () => {
    const service = config('http://Container:80/mcp');
    const resolve = answers('10.0.0.1', '10.0.0.1', 'fd12::1', '1.1.1.1');
    const preview = await networkPreview(service, resolve);
    expect(preview).toEqual({
      approvedTargets: ['http://container', '10.0.0.1', 'fd12::1'], requiresConfirmation: true,
      privateAddresses: ['10.0.0.1', 'fd12::1'], http: true, loopback: false,
    });
    const confirmed = {...service, approvedTargets: preview.approvedTargets};
    await validateNetworkChange(confirmed, service, resolve);
    expect((await networkPreview(confirmed, resolve)).requiresConfirmation).toBe(false);
    const changed = answers('10.0.0.2');
    await expect(validateNetworkChange(confirmed, service, changed)).rejects.toThrow();
    expect((await networkPreview(confirmed, changed)).requiresConfirmation).toBe(true);
    await expect(validateNetworkChange({...confirmed, endpoint:'http://container/other'}, confirmed, resolve)).rejects.toThrow();
    await expect(validateNetworkChange(config(service.endpoint, ['http://container','192.168.1.2']), service, resolve)).rejects.toThrow();
    await expect(validateNetworkChange(config(service.endpoint, ['http://other','10.0.0.1','fd12::1']), service, resolve)).rejects.toThrow();
  });
  it('requires no approval for public HTTPS and keeps normal saves offline', async () => {
    const service = config('https://public.example/mcp');
    const resolve = vi.fn(answers('1.1.1.1'));
    await validateNetworkChange(service, undefined, resolve);
    await validateNetworkChange(service, service, resolve);
    await expect(validateNetworkChange(config(service.endpoint, ['10.0.0.1']), undefined, resolve)).rejects.toThrow();
    expect(resolve).not.toHaveBeenCalled();
    expect(await networkPreview(service, resolve)).toMatchObject({approvedTargets:[], requiresConfirmation:false});
    expect(await networkPreview(config('http://public.example/mcp'), resolve)).toMatchObject({approvedTargets:['http://public.example'],requiresConfirmation:true});
    expect(await networkPreview(config('https://[::1]/mcp'))).toMatchObject({approvedTargets:['::1'],requiresConfirmation:true,loopback:true});
    await expect(networkPreview(service, answers())).rejects.toThrow();
    await expect(networkPreview(service, async () => {throw new Error('internal details');})).rejects.toThrow(/解析/);
  });
  it.each(['169.254.169.254', '0.0.0.0', '224.1.1.1', '100.100.100.200', '168.63.129.16', '::', 'fe80::1', 'fd00:ec2::254', '::ffff:7f00:1'])('never extends approvals to restricted target %s, even on old approvals', async address => {
    const host = address.includes(':') ? '[' + address + ']' : address;
    const endpoint = 'https://' + host + '/mcp';
    await expect(networkPreview(config(endpoint))).rejects.toThrow();
    await expect(networkPreview(config('https://container/mcp'), answers('10.0.0.1', address))).rejects.toThrow();
    expect(() => createPinnedMcpFetch({url:endpoint, networkPolicy:{approvedTargets:[address]}})).toThrow('网络地址');
    const lookup = createPinnedLookup([address], async () => [{address,family:address.includes(':')?6:4}]);
    await expect(new Promise((resolve, reject) => lookup('container', {}, (error, ip) => error ? reject(error) : resolve(ip)))).rejects.toThrow('网络地址');
  });
  it('binds admin confirmation to current revision with no MCP request before discovery', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'axon-network-preview-'));
    const dataDir = join(parent, 'data');
    const cap = await CapabilityService.open(dataDir);
    initializeR2Schema(cap.db); initializeSkillSchema(cap.db); cap.close();
    const service = await ConnectorService.open(dataDir, {createdNew:true});
    const app = Fastify({logger:false});
    const endpoint = await startControlledMcp();
    app.setErrorHandler((err,_request,reply) => reply.code(err instanceof RequestError ? err.statusCode : 400).send({}));
    const principal = () => ({userId:'admin', assertActive() {}});
    connectorRoutes(app, service, {principal, actor: request => ({...principal(), assertAdministrator() {
      if (!request.headers.admin) throw new RequestError('FORBIDDEN', 'admin only', 403);
    }})});
    try {
      const headers = {admin:'1'};
      const body = {...config(endpoint.url), name:'network test', description:'', exposedTools:[], policy:{mode:'none',seatIds:[],personal:false}};
      const create = await app.inject({method:'POST',url:'/api/admin/connections',headers,payload:{...body,clientActionId:randomUUID()}});
      expect(create.statusCode).toBe(200);
      const {connectorId, revisionId} = create.json().revision;
      const url = '/api/admin/connections/' + connectorId;
      const preview = {method:'POST',url:url+'/network-preview',payload:{expectedRevisionId:revisionId}} as const;
      expect((await app.inject(preview)).statusCode).toBe(403);
      const preflight = await app.inject({...preview,headers});
      expect(preflight.json()).toMatchObject({approvedTargets:endpoint.networkPolicy.approvedTargets,loopback:true,requiresConfirmation:true,http:true});
      const update = (approvedTargets:string[]) => app.inject({method:'PUT',url,headers,payload:{...body,clientActionId:randomUUID(),expectedRevisionId:revisionId,approvedTargets}});
      expect((await update([...endpoint.networkPolicy.approvedTargets, '10.0.0.1'])).statusCode).toBeGreaterThanOrEqual(400);
      const saved = await update(preflight.json().approvedTargets);
      expect(saved.statusCode).toBe(200);
      expect((await app.inject({...preview,headers})).statusCode).toBe(409);
      expect(endpoint.httpRecords).toHaveLength(0);
      const discover = await app.inject({method:'POST',url:url+'/discover',headers,payload:{expectedRevisionId:saved.json().revision.revisionId,clientActionId:randomUUID()}});
      expect(discover.statusCode).toBe(200);
      expect(endpoint.httpRecords.length).toBeGreaterThan(0);
    } finally {
      await endpoint.close(); await app.close(); service.close(); await rm(parent,{recursive:true,force:true});
    }
  });
});
