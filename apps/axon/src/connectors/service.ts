import { allowsConnectorTool, type ConnectorTrustNotice, type ConnectorSelection } from '../contracts/connectors.js';
import { validateNetworkChange } from './network-approval.js';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConnectorActor, ConnectorAdmission, ConnectorCallIntent, ConnectorCallSummary, ConnectorCredentialInput, ConnectorCredentialStatus, ConnectorDetail, ConnectorDiscovery, ConnectorLifecycleInput, ConnectorPrincipal, ConnectorRevision, ConnectorSummary, CreateConnectorInput, RevokeConnectorCredentialInput, UpdateConnectorInput } from '../contracts/connectors.js';
import { RequestError } from '../contracts/errors.js';
import { canonicalJson, capabilityDigest } from '../capabilities/service.js';
import { checkDirectory, Mutex, readControlled } from '../resources/files.js';
import { ConnectorSecrets, type EncryptedSecret } from './secrets.js';
import { connectorStateError, connectorTransaction, initializeConnectorSchema, insertConnectorRevision, writeConnectorAsset, type ConnectorAsset, type ConnectorBinding } from './store.js';
import { actionId, connectorConflict, connectorInvalid, connectorMissing, validateConnectorConfig, validateConnectorPolicy } from './validation.js';
import { applyLegacyConnectorPlan, planLegacyConnectors, legacyProjection, resolveLegacyConnection, type LegacyResolutionInput } from './legacy-config.js';
import type { ContextConfig } from '../context/config.js';
import type { BackgroundConfig } from '../background/config.js';
import type { BackgroundControl } from '../contracts/background.js';

interface Credential { version: number; secret?: EncryptedSecret; envRef?: string; revoked: boolean }
export interface ConnectorRemoteSession { discover(): Promise<ConnectorDiscovery>; close(): Promise<void> | void }
export interface ConnectorServiceOptions {
  createdNew?: boolean; allowMigration?: boolean; env?: NodeJS.ProcessEnv; ingressEnv?:NodeJS.ProcessEnv; keyFile?: string;
  authorizeUse?: (principal: ConnectorPrincipal) => void;
  onPolicyChange?: (change: {connectorId: string; userId?: string}) => void;
  remoteFactory?: (admission: ConnectorAdmission, signal?: AbortSignal) => ConnectorRemoteSession;
}
const decode = <T>(row: Record<string, unknown> | undefined): T | undefined => row ? JSON.parse(String(row.data)) as T : undefined;
const now = () => new Date().toISOString();
const organization = 'organization';
export class ConnectorService {
  private readonly lock = new Mutex(); private closed = false;
  private inboundControl?: {read(sourceId:string):BackgroundControl;write(actor:ConnectorActor,sourceId:string,enabled:boolean,revision:number):BackgroundControl};
  /** Host binds the existing background control store; no second receiving state is persisted. */
  bindInboundControl(control:NonNullable<ConnectorService['inboundControl']>):void { this.inboundControl=control; }
  private constructor(readonly dataDir: string, readonly db: DatabaseSync, private readonly secrets: ConnectorSecrets, private readonly options: ConnectorServiceOptions) {}
  static async open(dataDir: string, options: ConnectorServiceOptions = {}): Promise<ConnectorService> {
    const cap = join(dataDir, 'capabilities'); await checkDirectory(cap);
    const directorMarker = await readControlled(join(cap, 'director-migration.json'),32*1024*1024,true);
    if(directorMarker && JSON.parse(directorMarker).stage!=='completed' && !options.allowMigration) throw new RequestError('CONNECTOR_MIGRATION_INCOMPLETE','导演来源迁移未完成，请停服核对。',409);
    const marker = await readControlled(join(cap, 'r4-migration.json'), 32 * 1024 * 1024, true);
    if (marker && JSON.parse(marker).stage !== 'completed' && !options.allowMigration) throw new RequestError('CONNECTOR_MIGRATION_INCOMPLETE', 'R4连接迁移未完成，请停服核对。', 409);
    const path = join(cap, 'capabilities.sqlite'), stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw connectorStateError();
    const secrets = await ConnectorSecrets.open(dataDir, options.keyFile ?? (options.env??process.env).LAB_CONNECTOR_KEY_FILE ?? process.env.LAB_CONNECTOR_KEY_FILE);
    const db = new DatabaseSync(path);
    try {
      db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='r4_connector_meta'").get()) {
        if (!options.createdNew && !options.allowMigration) throw new RequestError('CONNECTOR_MIGRATION_REQUIRED', '请停服并完整备份后执行R4连接迁移。', 409);
        initializeConnectorSchema(db);
      }
      if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' || db.prepare('SELECT version FROM r4_connector_meta WHERE id=1').get()?.version !== 1 || db.prepare('PRAGMA foreign_key_check').all().length) throw connectorStateError();
      // Additive for existing R4 roots. Trust is account-scoped and never stores endpoints or secrets.
      db.exec(`CREATE TABLE IF NOT EXISTS r4_http_trust(
        connection_id TEXT NOT NULL REFERENCES r4_connections(id), principal TEXT NOT NULL,
        PRIMARY KEY(connection_id,principal))`);
      const service = new ConnectorService(dataDir, db, secrets, options);
      for (const row of db.prepare('SELECT id FROM r4_connections').all()) service.revision(String(row.id));
      for (const row of db.prepare('SELECT data FROM r4_connection_credentials').all()) { const c = JSON.parse(String(row.data)) as Credential; service.validateCredential(c); if (c.secret) secrets.assertKey(c.secret.keyId); }
      for (const row of db.prepare('SELECT data FROM r4_connection_bindings').all()) { const binding = JSON.parse(String(row.data)) as ConnectorBinding; const revision = service.revision(binding.connectorId); if (revision.kind !== 'legacy' || revision.businessSlot !== binding.slot) throw connectorStateError(); }
      // Sent work is never replayed; a restart cannot establish that an external effect failed.
      for (const row of db.prepare('SELECT id,data FROM r4_connection_intents').all()) { const intent = JSON.parse(String(row.data)) as ConnectorCallIntent; if (intent.state === 'sent' || intent.state === 'prepared') { intent.state = intent.state === 'sent' ? 'unknown' : 'cancelled'; intent.completedAt = now(); db.prepare('UPDATE r4_connection_intents SET data=? WHERE id=?').run(JSON.stringify(intent), row.id); } }
      return service;
    } catch (error) { db.close(); throw error; }
  }
  close(): void { if (!this.closed) { this.closed = true; this.db.close(); } }
  private auth(principal: ConnectorPrincipal): void { if (this.closed) throw connectorStateError(); principal.assertActive(); this.options.authorizeUse?.(principal); }
  private admin(actor: ConnectorActor): void { this.auth(actor); actor.assertAdministrator(); }
  private asset(id: string): ConnectorAsset { const row=this.db.prepare('SELECT * FROM r4_connections WHERE id=?').get(id),value = decode<ConnectorAsset>(row); if (!value) throw connectorMissing(); if (value.connectorId !== id || row?.current_revision_id!==value.currentRevisionId || !['enabled','disabled'].includes(value.state) || !Number.isSafeInteger(value.stateRevision) || value.stateRevision < 0 || typeof value.currentRevisionId !== 'string') throw connectorStateError(); return value; }
  revision(id: string, revisionId?: string): ConnectorRevision {
    const asset = this.asset(id), row = this.db.prepare('SELECT * FROM r4_connection_revisions WHERE id=? AND connection_id=?').get(revisionId ?? asset.currentRevisionId, id), value = decode<ConnectorRevision>(row);
    if (!value || value.connectorId !== id || value.revisionId !== row?.id || value.revision !== row.revision || capabilityDigest(value) !== row.digest || !['mcp','legacy'].includes(value.kind)) throw connectorStateError();
    try { const config = validateConnectorConfig(Object.fromEntries(['name','description','endpoint','auth','approvedTargets','policy','exposedTools','toolPolicy','disabledToolNames'].map(key => [key, value[key as keyof ConnectorRevision]]))); if (capabilityDigest(config) !== capabilityDigest(Object.fromEntries(Object.keys(config).map(key => [key,value[key as keyof ConnectorRevision]])))) throw connectorStateError(); } catch { throw connectorStateError(); }
    if (value.kind === 'mcp' && value.businessSlot !== undefined || value.kind === 'legacy' && !['information','situation','simulation-control','ingress'].includes(value.businessSlot ?? '')) throw connectorStateError();
    return structuredClone(value);
  }
  private allowed(id: string, principal: ConnectorPrincipal, accepted = false): ConnectorRevision {
    this.auth(principal); const asset = this.asset(id), revision = this.revision(id), policy = validateConnectorPolicy(revision.policy);
    if (!accepted && asset.state !== 'enabled') throw connectorMissing();
    if (revision.kind !== 'mcp') throw connectorMissing();
    if (principal.workspaceKind === 'personal') { if (!policy.personal) throw connectorMissing(); }
    else if (principal.workspaceKind === 'task') { if (!principal.seatId || principal.seatId.startsWith('account-') || policy.mode === 'none' || policy.mode === 'seats' && !policy.seatIds.includes(principal.seatId)) throw connectorMissing(); }
    else if (!policy.personal && (!principal.seatId || principal.seatId.startsWith('account-') || policy.mode === 'none' || policy.mode === 'seats' && !policy.seatIds.includes(principal.seatId))) throw connectorMissing();
    return revision;
  }
  private credentialSubject(revision: ConnectorRevision, principal: ConnectorPrincipal): string { return revision.auth.credentialSource === 'personal' ? `user:${principal.userId}` : organization; }
  private validateCredential(value: Credential): void { if (!Number.isSafeInteger(value.version) || value.version < 1 || typeof value.revoked !== 'boolean' || value.secret && value.envRef || !value.revoked && !value.secret && !value.envRef || value.envRef && !/^[A-Z][A-Z0-9_]{0,99}$/.test(value.envRef)) throw connectorStateError(); }
  private credential(id: string, subject: string): Credential | undefined { const row=this.db.prepare('SELECT * FROM r4_connection_credentials WHERE connection_id=? AND subject_id=?').get(id,subject),value=decode<Credential>(row);if(value){this.validateCredential(value);if(row?.version!==value.version)throw connectorStateError();}return value; }
  credentialStatus(id: string, principal: ConnectorPrincipal, management = false, sourceId?: string): ConnectorCredentialStatus {
    const revision = management ? (this.admin(principal as ConnectorActor), this.revision(id)) : this.allowed(id,principal);
    if (!management && revision.auth.credentialSource !== 'personal') throw connectorMissing();
    const subject = sourceId ? this.ingressSubject(id,sourceId) : this.credentialSubject(revision,principal), value = this.credential(id,subject);
    return {configured: revision.auth.mode === 'none' || !!value && !value.revoked, version:value?.version ?? 0, source:revision.auth.mode==='none'?'none':value?.envRef?'environment':revision.auth.credentialSource};
  }
  private ingressSubject(id: string, sourceId: string): string { const binding = decode<ConnectorBinding>(this.db.prepare("SELECT data FROM r4_connection_bindings WHERE slot='ingress' AND connection_id=?").get(id)); if (!binding?.sourceIds.includes(sourceId)) throw connectorMissing(); return `organization:${sourceId}`; }
  private summary(id: string, principal: ConnectorPrincipal, management = false): ConnectorSummary {
    const revision = this.revision(id), asset = this.asset(id), subject = this.credentialSubject(revision,principal), c = this.credential(id,subject), discovery = this.readDiscovery(id,revision.revisionId,subject,c?.version ?? 0);
    const {connectorId, revisionId, kind, businessSlot, name, description, auth} = revision;
    return {
      ...(revision.toolPolicy ? {toolPolicy:revision.toolPolicy} : {}),
      ...(management && revision.disabledToolNames ? {disabledToolNames:revision.disabledToolNames} : {}),
      connectorId,revisionId,revision:revision.revision,kind,...(businessSlot?{businessSlot}:{}),name,description,state:asset.state,stateRevision:asset.stateRevision,auth,credential:{configured:auth.mode === 'none' || !!c && !c.revoked,version:c?.version ?? 0,source:auth.mode==='none'?'none':c?.envRef?'environment':auth.credentialSource},tools:(discovery?.tools ?? []).filter(tool => management || (tool.available && allowsConnectorTool(revision,tool)))};
  }
  catalog(principal: ConnectorPrincipal): ConnectorSummary[] { this.auth(principal); return this.db.prepare('SELECT id FROM r4_connections ORDER BY id').all().flatMap(row => { const id = String(row.id); try { this.allowed(id,principal); return [this.summary(id,principal)]; } catch (error) { if (error instanceof RequestError && error.code === 'CONNECTOR_NOT_FOUND') return []; throw error; } }); }
  list(actor: ConnectorActor): ConnectorSummary[] { this.admin(actor); return this.db.prepare('SELECT id FROM r4_connections ORDER BY id').all().map(row => this.summary(String(row.id),actor,true)).filter(item=>item.businessSlot!=='ingress'||this.hasUnassignedIngress()); }
  private hasUnassignedIngress(): boolean {
    const binding=decode<ConnectorBinding>(this.db.prepare("SELECT data FROM r4_connection_bindings WHERE slot='ingress'").get());
    const assigned=this.db.prepare("SELECT connection_id FROM r4_connection_bindings WHERE slot IN ('information','situation')").all().flatMap(row=>this.businessInbound(String(row.connection_id)).map(source=>source.sourceId));
    return Boolean(binding?.sourceIds.some(id=>!assigned.includes(id)));
  }
  private businessScope(id:string): NonNullable<ConnectorDetail['businessScope']> {
    const binding=decode<ConnectorBinding>(this.db.prepare("SELECT data FROM r4_connection_bindings WHERE connection_id=? AND slot IN ('information','situation')").get(id));
    const original=decode<{context?:ContextConfig}>(this.db.prepare('SELECT data FROM r4_connection_legacy WHERE id=1').get());
    return binding ? (original?.context?.scopes??[]).filter(scope=>scope.systemIds.some(system=>binding.systemIds.includes(system))).map(scope=>({scopeId:scope.id,name:scope.name,seatIds:scope.seatIds})) : [];
  }
  private businessInbound(id:string): NonNullable<ConnectorDetail['inbound']> {
    const binding = decode<ConnectorBinding>(this.db.prepare("SELECT data FROM r4_connection_bindings WHERE connection_id=? AND slot IN ('information','situation')").get(id));
    const ingress = decode<ConnectorBinding>(this.db.prepare("SELECT data FROM r4_connection_bindings WHERE slot='ingress'").get());
    const original = decode<{background?:BackgroundConfig}>(this.db.prepare('SELECT data FROM r4_connection_legacy WHERE id=1').get());
    if(!binding || !ingress) return [];
    return (original?.background?.sources ?? []).filter(source=>!source.retired && binding.systemIds.includes(source.systemId ?? '') && ingress.sourceIds.includes(source.sourceId)).map(source=>({connectorId:ingress.connectorId,sourceId:source.sourceId,name:source.name,accepting:this.inboundControl?.read(source.sourceId).enabled??false,revision:this.inboundControl?.read(source.sourceId).revision??0,policyScopes:source.operationPolicies?[{mode:'shared' as const,sourceId:source.sourceId,profileIds:source.allowedProfileIds,recipientSeatIds:source.allowedRecipientSeatIds}]:[]}));
  }
  async inboundState(actor:ConnectorActor,id:string,sourceId:string,input:{enabled:boolean;expectedRevision:number;clientActionId:string}):Promise<ConnectorDetail> {
    return this.lock.run(async()=>{this.admin(actor);const key={kind:'inbound-state',id,sourceId,...input},old=this.receipt<ConnectorDetail>(actor,input.clientActionId,key);if(old)return old;
      const inbound=this.businessInbound(id).find(source=>source.sourceId===sourceId);if(!inbound)throw connectorMissing();if(inbound.revision!==input.expectedRevision)throw connectorConflict();
      if(!this.inboundControl)throw new RequestError('CONNECTOR_LEGACY_UNAVAILABLE','通知服务未就绪。',409);this.inboundControl.write(actor,sourceId,input.enabled,input.expectedRevision);this.audit(actor,id,input.enabled?'inbound_enabled':'inbound_disabled',{sourceId});const result=this.detail(actor,id);this.saveReceipt(actor,input.clientActionId,key,result);return result;});
  }
  detail(actor: ConnectorActor,id: string): ConnectorDetail { this.admin(actor); const revision = this.revision(id), c = this.credential(id,this.credentialSubject(revision,actor)), discovery = this.readDiscovery(id,revision.revisionId,this.credentialSubject(revision,actor),c?.version ?? 0); const ingress=decode<ConnectorBinding>(this.db.prepare("SELECT data FROM r4_connection_bindings WHERE slot='ingress' AND connection_id=?").get(id));return {connection:this.summary(id,actor,true),revision,...(this.businessScope(id).length ? {businessScope:this.businessScope(id)} : {}),...(this.businessInbound(id).length ? {inbound:this.businessInbound(id)} : {}),...(ingress?{sourceIds:ingress.sourceIds}:{}),revisions:this.db.prepare('SELECT data FROM r4_connection_revisions WHERE connection_id=? ORDER BY revision DESC').all(id).map(row => this.revision(id,(JSON.parse(String(row.data)) as ConnectorRevision).revisionId)),audit:this.db.prepare('SELECT data FROM r4_connection_audit WHERE connection_id=? ORDER BY rowid DESC LIMIT 100').all(id).map(row => JSON.parse(String(row.data)) as ConnectorDetail['audit'][number]),...(discovery?{discovery}:{})}; }
  private audit(actor: ConnectorPrincipal,id: string,action: string,detail: Record<string,unknown> = {}): void { const auditId=randomUUID();this.db.prepare('INSERT INTO r4_connection_audit VALUES(?,?,?)').run(auditId,id,JSON.stringify({id:auditId,connectorId:id,userId:actor.userId,action,createdAt:now(),detail})); }
  private receipt<T>(principal: ConnectorPrincipal,id: string,input: unknown,secret = false): T | undefined { actionId(id); const row = this.db.prepare('SELECT input_digest,data FROM r4_connection_actions WHERE principal=? AND id=?').get(principal.userId,id); if (!row) return; const old = String(row.input_digest), digest = secret ? this.secrets.receiptDigest(canonicalJson(input),old.split(':')[1]) : capabilityDigest(input); if (old !== digest) throw connectorConflict(); return JSON.parse(String(row.data)) as T; }
  private saveReceipt(principal: ConnectorPrincipal,id: string,input: unknown,result: unknown,secret = false): void { this.db.prepare('INSERT INTO r4_connection_actions VALUES(?,?,?,?)').run(principal.userId,id,secret?this.secrets.receiptDigest(canonicalJson(input)):capabilityDigest(input),JSON.stringify(result)); }
  async create(actor: ConnectorActor, input: CreateConnectorInput): Promise<ConnectorDetail> {
    const captured = structuredClone(input);
    return this.lock.run(async () => {
      this.admin(actor);
      const key = {kind:'create', ...captured};
      const old = this.receipt<ConnectorDetail>(actor, captured.clientActionId, key);
      if (old) return old;
      const {clientActionId, ...raw} = captured;
      const config = validateConnectorConfig(raw);
      if (config.exposedTools.length || config.policy.mode !== 'none' || config.policy.personal) throw connectorInvalid();
      await validateNetworkChange(config);
      const id = randomUUID();
      const revision: ConnectorRevision = {...config, connectorId:id, revisionId:randomUUID(), revision:1, kind:'mcp', createdAt:now()};
      return connectorTransaction(this.db, () => {
        this.admin(actor);
        insertConnectorRevision(this.db, revision);
        writeConnectorAsset(this.db, {connectorId:id, currentRevisionId:revision.revisionId, state:'disabled', stateRevision:0});
        this.audit(actor,id,'created');
        const result = this.detail(actor,id);
        this.saveReceipt(actor,clientActionId,key,result);
        return result;
      });
    });
  }

  async update(actor: ConnectorActor, id: string, input: UpdateConnectorInput): Promise<ConnectorDetail> {
    const captured = structuredClone(input);
    return this.lock.run(async () => {
      this.admin(actor);
      const key = {kind:'update', id, ...captured};
      const old = this.receipt<ConnectorDetail>(actor, captured.clientActionId, key);
      if (old) return old;
      const {clientActionId, expectedRevisionId, ...raw} = captured;
      const current = this.revision(id);
      if (current.revisionId !== expectedRevisionId) throw connectorConflict();
      const config = validateConnectorConfig(raw);
      const authChanged = capabilityDigest(config.auth) !== capabilityDigest(current.auth);
      const transportChanged = config.endpoint !== current.endpoint || authChanged;
      if (current.kind === 'mcp') {
        if (current.toolPolicy && !config.toolPolicy) throw connectorConflict();
        await validateNetworkChange(config,current);
      } else if (config.toolPolicy || config.disabledToolNames || authChanged || config.exposedTools.length ||
        capabilityDigest(config.policy) !== capabilityDigest(current.policy) ||
        current.businessSlot === 'ingress' && config.endpoint !== current.endpoint) {
        throw connectorInvalid();
      }
      if (transportChanged && config.exposedTools.length) {
        throw new RequestError('CONNECTOR_DISCOVERY_REQUIRED','地址或认证变化后请重新发现并开放工具。',409);
      }
      if (config.exposedTools.length && capabilityDigest(config.exposedTools) !== capabilityDigest(current.exposedTools)) {
        const subject = this.credentialSubject(current,actor);
        const discovery = this.readDiscovery(id,current.revisionId,subject,this.credential(id,subject)?.version ?? 0);
        if (!discovery || config.exposedTools.some(exposed => !discovery.tools.some(tool =>
          tool.available && tool.name === exposed.name && tool.contractDigest === exposed.contractDigest))) {
          throw new RequestError('CONNECTOR_DISCOVERY_REQUIRED','请先发现当前身份的真实工具目录，再选择开放工具。',409);
        }
      }
      const revision: ConnectorRevision = {...current,...config,revisionId:randomUUID(),revision:current.revision+1,createdAt:now()};
      if (config.toolPolicy === 'selected') delete revision.disabledToolNames;
      const result = connectorTransaction(this.db, () => {
        this.admin(actor);
        if (this.asset(id).currentRevisionId !== current.revisionId) throw connectorConflict();
        insertConnectorRevision(this.db,revision);
        writeConnectorAsset(this.db,{...this.asset(id),currentRevisionId:revision.revisionId});
        if (transportChanged && current.kind === 'mcp') {
          // Invalidate even if a later revision switches back to the same address.
          this.db.prepare('DELETE FROM r4_http_trust WHERE connection_id=?').run(id);
          this.db.prepare(`UPDATE r4_connection_credentials SET version=version+1,
            data=json_object('version',version+1,'revoked',json('true')) WHERE connection_id=?`).run(id);
        } else if (!transportChanged) {
          this.db.prepare(`INSERT INTO r4_connection_catalogs
            SELECT connection_id,?,subject_id,credential_version,data FROM r4_connection_catalogs
            WHERE connection_id=? AND revision_id=?`).run(revision.revisionId,id,current.revisionId);
        }
        this.audit(actor,id,'updated',{revisionId:revision.revisionId});
        const value = this.detail(actor,id);
        this.saveReceipt(actor,clientActionId,key,value);
        return value;
      });
      this.options.onPolicyChange?.({connectorId:id});
      return result;
    });
  }
  async lifecycle(actor: ConnectorActor,id: string,input: ConnectorLifecycleInput): Promise<ConnectorDetail> { return this.lock.run(async () => { this.admin(actor); const key={kind:'lifecycle',id,...input}, old=this.receipt<ConnectorDetail>(actor,input.clientActionId,key); if(old)return old; const asset=this.asset(id); if(asset.stateRevision!==input.expectedStateRevision || !['disable','restore'].includes(input.action))throw connectorConflict(); return connectorTransaction(this.db,()=>{this.admin(actor);if(this.asset(id).stateRevision!==input.expectedStateRevision)throw connectorConflict();writeConnectorAsset(this.db,{...this.asset(id),state:input.action==='disable'?'disabled':'enabled',stateRevision:asset.stateRevision+1});this.audit(actor,id,input.action);const result=this.detail(actor,id);this.saveReceipt(actor,input.clientActionId,key,result);return result;}); }); }
  async setCredential(principal: ConnectorPrincipal,id: string,input: ConnectorCredentialInput,management=false,sourceId?: string): Promise<ConnectorCredentialStatus> { return this.changeCredential(principal,id,input,management,sourceId); }
  async revokeCredential(principal: ConnectorPrincipal,id: string,input: RevokeConnectorCredentialInput,management=false,sourceId?: string): Promise<ConnectorCredentialStatus> { return this.changeCredential(principal,id,input,management,sourceId); }
  private async changeCredential(principal: ConnectorPrincipal,id: string,input: ConnectorCredentialInput | RevokeConnectorCredentialInput,management: boolean,sourceId?: string): Promise<ConnectorCredentialStatus> {
    const captured=structuredClone(input);return this.lock.run(async()=>{const revision=management?(this.admin(principal as ConnectorActor),this.revision(id)):this.allowed(id,principal);if(revision.auth.mode==='none'||!management&&revision.auth.credentialSource!=='personal')throw connectorMissing();if(revision.businessSlot==='ingress'&&!sourceId)throw connectorInvalid();if(sourceId&&!management)throw connectorInvalid();const subject=sourceId?this.ingressSubject(id,sourceId):this.credentialSubject(revision,principal),hasValue='value'in captured,key={kind:'credential',id,subject,...captured},old=this.receipt<ConnectorCredentialStatus>(principal,captured.clientActionId,key,hasValue);if(old)return old;const previous=this.credential(id,subject);if(!Number.isSafeInteger(captured.expectedVersion)||captured.expectedVersion!==(previous?.version??0))throw connectorConflict();if(hasValue&&(typeof captured.value!=='string'||!captured.value.trim()||captured.value.length>16384||captured.value.includes(String.fromCharCode(0))||/[\r\n]/.test(captured.value)||revision.businessSlot==='ingress'&&captured.value.length<24))throw connectorInvalid();const version=(previous?.version??0)+1,secret=hasValue?this.secrets.encrypt(captured.value,`${id}:${subject}:${version}`):undefined,credential:Credential={version,revoked:!hasValue,...(secret?{secret}:{})};const result:ConnectorCredentialStatus={configured:hasValue,version,source:revision.auth.credentialSource};connectorTransaction(this.db,()=>{if(management)this.admin(principal as ConnectorActor);else this.allowed(id,principal);if(this.revision(id).revisionId!==revision.revisionId||(this.credential(id,subject)?.version??0)!==captured.expectedVersion)throw connectorConflict();this.db.prepare('INSERT INTO r4_connection_credentials VALUES(?,?,?,?) ON CONFLICT(connection_id,subject_id) DO UPDATE SET version=excluded.version,data=excluded.data').run(id,subject,version,JSON.stringify(credential));this.audit(principal,id,hasValue?'credential_set':'credential_revoked',{subjectId:subject,version});this.saveReceipt(principal,captured.clientActionId,key,result,hasValue);});this.options.onPolicyChange?.({connectorId:id,...(subject.startsWith('user:')?{userId:principal.userId}:{})});return result;});
  }
  private token(id: string,subject: string): {value: string;version: number} { const c=this.credential(id,subject);if(!c||c.revoked)throw new RequestError('CONNECTOR_CREDENTIAL_REQUIRED','请先配置当前身份的连接凭证。',409);const value=c.secret?this.secrets.decrypt(c.secret,`${id}:${subject}:${c.version}`):(subject.startsWith('organization:')?this.options.ingressEnv??this.options.env??process.env:this.options.env??process.env)[c.envRef!]??'';if(!value||value.includes(String.fromCharCode(0))||/[\r\n]/.test(value))throw new RequestError('CONNECTOR_CREDENTIAL_REQUIRED','连接凭证不可用。',409);return{value,version:c.version}; }
  trustRequired(ids: readonly string[], principal: ConnectorPrincipal): ConnectorTrustNotice[] {
    return ids.flatMap(id => {
      const {endpoint, auth, revisionId, name} = this.allowed(id,principal);
      if (!endpoint.startsWith('http:') || this.db.prepare(
        'SELECT 1 FROM r4_http_trust WHERE connection_id=? AND principal=?'
      ).get(id,principal.userId)) return [];
      return [{connectorId:id,revisionId,name,credentialSource:auth.mode==='none'?'none' as const:auth.credentialSource}];
    });
  }

  assertTrusted(ids: readonly string[], principal: ConnectorPrincipal): void {
    if (this.trustRequired(ids,principal).length) throw new RequestError(
      'CONNECTOR_HTTP_TRUST_REQUIRED','请先确认未加密的 HTTP 连接。',409);
  }

  trustHttp(principal: ConnectorPrincipal, connections: readonly ConnectorSelection[]): void {
    connectorTransaction(this.db,()=>{
      for (const {connectorId,revisionId} of connections) {
        const current=this.allowed(connectorId,principal);
        if (current.revisionId!==revisionId || !current.endpoint.startsWith('http:')) throw connectorConflict();
        const result=this.db.prepare('INSERT OR IGNORE INTO r4_http_trust(connection_id,principal) VALUES(?,?)')
          .run(connectorId,principal.userId);
        if (result.changes) this.audit(principal,connectorId,'http_trusted',{revisionId});
      }
    });
  }

  admit(id: string,principal: ConnectorPrincipal): ConnectorAdmission { this.assertTrusted([id],principal);const revision=this.allowed(id,principal),subject=this.credentialSubject(revision,principal),credential=revision.auth.mode==='none'?{value:'',version:0}:this.token(id,subject),headers:Record<string,string>={};if(revision.auth.mode==='bearer')headers.Authorization=`Bearer ${credential.value}`;else if(revision.auth.mode==='api-key')headers[revision.auth.headerName!]=credential.value;return{revision,subjectId:revision.auth.mode==='none'?'anonymous':subject,credentialVersion:credential.version,headers,admittedAt:now()}; }
  assertAdmission(admission: ConnectorAdmission,principal: ConnectorPrincipal): void { const current=this.allowed(admission.revision.connectorId,principal,true);if(current.revisionId!==admission.revision.revisionId)throw connectorConflict();const subject=current.auth.mode==='none'?'anonymous':this.credentialSubject(current,principal);if(subject!==admission.subjectId)throw connectorMissing();if(current.auth.mode!=='none'&&this.token(current.connectorId,subject).version!==admission.credentialVersion)throw connectorConflict(); }
  private readDiscovery(id: string,revisionId: string,subject: string,version: number): ConnectorDiscovery | undefined { return decode<ConnectorDiscovery>(this.db.prepare('SELECT data FROM r4_connection_catalogs WHERE connection_id=? AND revision_id=? AND subject_id=? AND credential_version=?').get(id,revisionId,subject==='anonymous'?organization:subject,version)); }
  discovery(admission: ConnectorAdmission,principal: ConnectorPrincipal): ConnectorDiscovery | undefined { this.assertAdmission(admission,principal);return this.readDiscovery(admission.revision.connectorId,admission.revision.revisionId,admission.subjectId,admission.credentialVersion); }
  private async remoteDiscover(admission: ConnectorAdmission,signal?: AbortSignal): Promise<ConnectorDiscovery> { const session=this.options.remoteFactory?this.options.remoteFactory(admission,signal):new (await import('./remote.js')).RemoteMcpSession({url:admission.revision.endpoint,headers:admission.headers,networkPolicy:{approvedTargets:admission.revision.approvedTargets},signal});try{return await session.discover();}finally{await session.close();} }
  async discoverForUse(id: string,principal: ConnectorPrincipal,signal?: AbortSignal): Promise<ConnectorDiscovery> { const admission=this.admit(id,principal),cached=this.discovery(admission,principal);if(cached && admission.revision.toolPolicy!=='auto')return cached;const result=await this.remoteDiscover(admission,signal);signal?.throwIfAborted();this.assertAdmission(admission,principal);this.storeDiscovery(admission,result);return result; }
  private storeDiscovery(admission: ConnectorAdmission,result: ConnectorDiscovery): void { if(!Array.isArray(result.tools)||result.tools.length>256||result.tools.some(tool=>typeof tool.name!=='string'||typeof tool.available!=='boolean'||!/^[a-f0-9]{64}$/.test(tool.contractDigest)))throw connectorStateError();this.db.prepare('INSERT INTO r4_connection_catalogs VALUES(?,?,?,?,?) ON CONFLICT(connection_id,revision_id,subject_id,credential_version) DO UPDATE SET data=excluded.data').run(admission.revision.connectorId,admission.revision.revisionId,admission.subjectId==='anonymous'?organization:admission.subjectId,admission.credentialVersion,JSON.stringify({...result,discoveredAt:now()})); }
  async discover(actor: ConnectorActor,id: string,input: {expectedRevisionId:string;clientActionId:string},signal?: AbortSignal): Promise<ConnectorDiscovery> { return this.lock.run(async()=>{this.admin(actor);const key={kind:'discover',id,...input},old=this.receipt<ConnectorDiscovery>(actor,input.clientActionId,key);if(old)return old;const revision=this.revision(id);if(revision.kind!=='mcp'||revision.revisionId!==input.expectedRevisionId)throw connectorConflict();const subject=this.credentialSubject(revision,actor),c=revision.auth.mode==='none'?{value:'',version:0}:this.token(id,subject),headers:Record<string,string>={};if(revision.auth.mode==='bearer')headers.Authorization=`Bearer ${c.value}`;else if(revision.auth.mode==='api-key')headers[revision.auth.headerName!]=c.value;const admission:ConnectorAdmission={revision,subjectId:revision.auth.mode==='none'?'anonymous':subject,credentialVersion:c.version,headers,admittedAt:now()},result=await this.remoteDiscover(admission,signal);this.admin(actor);signal?.throwIfAborted();if(this.revision(id).revisionId!==revision.revisionId||(revision.auth.mode!=='none'&&this.token(id,subject).version!==c.version))throw connectorConflict();connectorTransaction(this.db,()=>{this.storeDiscovery(admission,result);this.audit(actor,id,'discovered',{catalogDigest:result.digest,subjectId:subject});this.saveReceipt(actor,input.clientActionId,key,result);});return result;}); }
  exposedTools(admission: ConnectorAdmission,principal: ConnectorPrincipal): ConnectorDiscovery['tools'] { this.assertAdmission(admission,principal);return(this.discovery(admission,principal)?.tools??[]).filter(tool=>tool.available&&allowsConnectorTool(admission.revision,tool)); }
  prepareIntent(principal: ConnectorPrincipal,admission: ConnectorAdmission,input: {intentId:string;requestId:string;action:string;contractDigest:string;argumentsDigest:string}): {intent: ConnectorCallIntent; newlyCreated: boolean} {
    this.assertAdmission(admission,principal);actionId(input.intentId);if(!/^[a-f0-9]{64}$/.test(input.argumentsDigest)||!this.exposedTools(admission,principal).some(tool=>tool.name===input.action&&tool.contractDigest===input.contractDigest))throw connectorMissing();const summary:ConnectorCallSummary={schemaVersion:1,connectorId:admission.revision.connectorId,revisionId:admission.revision.revisionId,connectorName:admission.revision.name,action:input.action,contractDigest:input.contractDigest,subjectId:admission.subjectId,credentialVersion:admission.credentialVersion,argumentsDigest:input.argumentsDigest},key={...summary,requestId:input.requestId},existing=this.db.prepare('SELECT * FROM r4_connection_intents WHERE id=?').get(input.intentId);if(existing){if(existing.principal!==principal.userId||existing.input_digest!==capabilityDigest(key))throw connectorConflict();return {intent:JSON.parse(String(existing.data)) as ConnectorCallIntent,newlyCreated:false};}const intent:ConnectorCallIntent={...summary,intentId:input.intentId,requestId:input.requestId,userId:principal.userId,state:'prepared',createdAt:now()};connectorTransaction(this.db,()=>{this.assertAdmission(admission,principal);this.db.prepare('INSERT INTO r4_connection_intents VALUES(?,?,?,?)').run(input.intentId,principal.userId,capabilityDigest(key),JSON.stringify(intent));});return {intent,newlyCreated:true};
  }
  intent(principal: ConnectorPrincipal,id: string): ConnectorCallIntent { this.auth(principal);const value=decode<ConnectorCallIntent>(this.db.prepare('SELECT data FROM r4_connection_intents WHERE id=? AND principal=?').get(id,principal.userId));if(!value)throw connectorMissing();return value; }
  markSent(principal: ConnectorPrincipal,id: string,admission: ConnectorAdmission): ConnectorCallIntent { this.assertAdmission(admission,principal);return connectorTransaction(this.db,()=>{const row=this.db.prepare('SELECT * FROM r4_connection_intents WHERE id=? AND principal=?').get(id,principal.userId),intent=decode<ConnectorCallIntent>(row);if(!intent||intent.state!=='prepared'||intent.connectorId!==admission.revision.connectorId||intent.revisionId!==admission.revision.revisionId||intent.subjectId!==admission.subjectId||intent.credentialVersion!==admission.credentialVersion)throw connectorConflict();
    if (!this.exposedTools(admission,principal).some(tool=>tool.name===intent.action&&tool.contractDigest===intent.contractDigest)) throw connectorConflict();
    intent.state='sent';this.db.prepare('UPDATE r4_connection_intents SET data=? WHERE id=?').run(JSON.stringify(intent),id);return intent;}); }
  recordDiscovery(admission: ConnectorAdmission,principal: ConnectorPrincipal,result: ConnectorDiscovery): void { this.assertAdmission(admission,principal);this.storeDiscovery(admission,result); }
  completeIntent(principal: Pick<ConnectorPrincipal,'userId'>,id: string,state: 'completed'|'unknown'|'cancelled'): ConnectorCallIntent { return connectorTransaction(this.db,()=>{const value=decode<ConnectorCallIntent>(this.db.prepare('SELECT data FROM r4_connection_intents WHERE id=? AND principal=?').get(id,principal.userId));if(!value)throw connectorMissing();if(value.state==='completed'||value.state==='unknown'||value.state==='cancelled')return value;if(state==='cancelled'&&value.state==='sent')state='unknown';value.state=state;value.completedAt=now();this.db.prepare('UPDATE r4_connection_intents SET data=? WHERE id=?').run(JSON.stringify(value),id);return value;}); }
  initializeLegacy(context?: ContextConfig,background?: BackgroundConfig): void { if(!this.options.createdNew)throw new RequestError('CONNECTOR_MIGRATION_REQUIRED','既有数据请先停服备份并迁移。',409);if(this.db.prepare('SELECT 1 FROM r4_connection_legacy WHERE id=1').get())return;const plan=planLegacyConnectors(context,background);if(plan.conflicts.length)throw new RequestError('CONNECTOR_LEGACY_CONFLICT',plan.conflicts.join('；'),409);applyLegacyConnectorPlan(this.db,plan); }
  /** Legacy domain services retain their original permission and receipt checks. */
  legacyProjection() { return legacyProjection(this.db,(id,subject)=>this.token(id,subject),id=>this.revision(id),id=>this.asset(id).state); }
  resolveLegacy(input: LegacyResolutionInput) { return resolveLegacyConnection(this.db,input,(id,subject)=>this.token(id,subject),id=>this.revision(id),id=>this.asset(id).state); }
}
