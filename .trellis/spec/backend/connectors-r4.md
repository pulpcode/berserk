# R4 Connector and Remote MCP Contract

## 1. Scope / Trigger

Read before editing `apps/axon/src/connectors`, original business connection consumers, foreground Pi MCP assembly, connector authoring references or the connector UI. R4 normalizes existing information/situation/control/ingress without adding business instances and adds named remote MCP connections. R5 background MCP, OAuth, stdio, Apps, sampling/roots/elicitation continuation, subscriptions and new task/default routing are outside this contract. User acceptance is tracked separately in the active task.

## 2. Signatures

- `ConnectorService.open(dataDir,{createdNew?,env?,ingressEnv?,keyFile?,onPolicyChange?})` uses the original capabilities SQLite database. Existing roots need explicit stopped migration. `initializeLegacy(context?,background?)` is only for a new root; subsequent boots read the persisted projection, ignoring legacy file overrides.
- `legacyProjection()` returns frozen original config metadata plus current connection endpoints/environment references; `resolveLegacy({systemId}|{sourceId}|{control:true})` captures a current endpoint/token/revision together. Context, Command prepare/send/readback, Scenario, director/control routes and source authentication use this seam. Keep original scope, source IDs, paging, clocks, task links, queue/dedup/Profile and receipts. Sending a prepared command retains strict revision/credential matching. Readback of an old received/unknown command may use current organization credentials only at the same stable connector and normalized endpoint from its immutable original revision; metadata rename/rotation cannot permanently break readback, and endpoint changes never retarget it.
- `admit(connectorId,principal)` captures immutable revision/subject/credential version; `assertAdmission` rechecks current account, workspace policy, revision and credentials. Lifecycle and credential mutations recheck CAS inside BEGIN IMMEDIATE, after waiting for their service lock. Ordinary disable blocks new admission while accepted work drains. Rotation/revocation/policy change cancels only affected active requests.
- `GET /api/admin/connections`, `POST /api/admin/connections`, `GET|PUT /:connectorId`, `POST /:connectorId/{discover,lifecycle}` are admin-only. Config save is offline and disabled initially. Discovery, exposed actions/use scope and explicit restore are separate operations.
- `GET /api/capabilities/connectors?workspaceId=...` returns only safe authorized metadata. `GET|PUT|DELETE /api/connectors/:connectorId/credential` operates only on the current user. Management credential routes are `/api/admin/connections/:connectorId/credential`; ingress uses an exact `sourceId`. No API returns secret values.
- Message input accepts `connectorIds?: string[]` (unique, maximum 8) for this request. The first persisted user message may project `connectorRefs?: Array<{connectorId, revisionId, name}>` from its validated explicit admission. Account, seat and task defaults do not derive from message history.
- `prepareIntent(principal,admission,{intentId,requestId,action,contractDigest,argumentsDigest})` returns `{intent,newlyCreated}`. Existing intent never authorizes a resend. `markSent` precedes actual tools/call dispatch; `completeIntent` records known completion/cancel/unknown. Prepared work becomes cancelled and sent work becomes unknown on restart; never replay.

The module tables are `r4_connections`, revisions, bindings, credentials, catalogs, actions, audit, intents, legacy and `r4_connector_meta` version1. The capabilities database user_version remains2. Fixed bindings have durable unique slots `information`, `situation`, `simulation-control`, `ingress`; disable/rename cannot release or reclassify a slot. Generic inbound channels with omitted optional systemId retain their exact sourceId without inventing a business mapping.

### MCP 策略与首次信任接口

- 管理员调用 `POST /api/admin/connections/:connectorId/network-preview`，请求体含 expectedRevisionId。返回 approvedTargets、requiresConfirmation、http、loopback、privateAddresses。仅解析目标。需要新增许可时，管理员确认后按当前修订 PUT，服务端重验地址后才允许发现。
- `POST /api/sessions/:id/mcp-trust` 接受可选 connectorIds。仅返回待确认项的 connectorId、revisionId、name、credentialSource。确认调用 `POST /api/connectors/trust-http`，提交 workspaceId 及 connections 数组，每项只有 connectorId、revisionId。主体从登录态取得。全组事务校验，任何过期修订都回滚。
- 在 R4 库追加 `r4_http_trust(connection_id,principal)`，联合主键，不保存密钥或端点。修改 MCP 地址、认证模式、凭证来源或请求头名时，同一事务删除该连接的信任并撤销旧凭证。修改名称、切换工具策略、单纯轮换凭证不重置 HTTP 信任。存量连接首次使用 HTTP 也需要确认。

## 3. Contracts

### 工具授权

- 新建界面显式提交 `toolPolicy: auto` 和可选 disabledToolNames，exposedTools 为空。每次实际使用都以当前凭证发现可用工具，按原名排除禁用项。同名新契约在新一轮自动生效，改名视为新增。专家只跟随声明过的名称。管理端引用必须来自当前身份的真实可用目录。运行时不得改写组织策略。
- `toolPolicy: selected` 或缺字段的旧修订继续按 exposedTools 的名称和摘要过滤。空名单保持为空。不可用项始终排除。策略互斥，变更时写新修订。审批只绑定本次实际契约，已检测到变化时不能用旧批准发送。
- 主机在提交回执占用前及远程发现前检查当前账号信任。网页预检之前不得清空草稿。多个隐式候选包含自动模式时，通用助手引导从输入区选择，不广播发现。管理技能未明确选连接时跳过隐式发现。HTTP 信任、目标选择和逐次执行确认相互独立。
- 固定目标保留拨号校验。私网例外仅限已核对的 RFC1918、回环及允许的 IPv6 ULA。元数据、链路本地及不可批准的保留地址即使有旧许可也不能放行。DNS 新增未批准私网 IP 需重新测试。


### Identity, credentials and network

A principal has current `userId`, original `seatId`, explicit `workspaceKind:'personal'|'task'` at runtime and a reauthorization callback. Personal credentials can be used in the owner's personal space and public tasks that their original account/seat may access. They never become seat/shared/background credentials. Old results retain the original task×seat history visibility; revoking a token does not erase historical content. Administrator use remains personal-only with no business-task access.

`LAB_CONNECTOR_KEY_FILE` names an absolute external owner-only regular file outside dataDir: `{activeKeyId,keys:{keyId:base64_32_bytes}}`. New secrets use AES-256-GCM with AAD binding connection/subject/version and keyed action-receipt digests. Keep old usable key versions for decryption/paired rollback. Missing key rejects secret operations with no plaintext fallback; existing env references stay references. Legacy ingress credential updates and paired environment files retain the original minimum24-character inbound token requirement. No secret belongs in DTOs, URLs, model tools/args, native history, logs, browser storage or sandbox. Ordinary user token forms remain memory-only; never pass their body through the existing JSON-derived sessionAction storage key.

Pin official `@modelcontextprotocol/client`/core2.4.0 and retain Pi0.85.1. Import Client and StreamableHTTPClientTransport from the client root. Supported revisions are2026-07-28 and2025-11-25; auto negotiation is bounded, `inputRequired.autoFulfill=false`, transport/probe/reconnect/step-up retries are disabled. No OAuth provider, separate SSE fallback or shared SDK response cache. Modern JSON/SSE and legacy JSON/SSE are handled by the SDK.

The fixed-target fetch pins validated DNS addresses at the actual Node socket lookup. Reject redirects, URL credentials/query/fragments, metadata/private addresses and unexpected method/target. Explicit operator-approved exact HTTP origin and IP exceptions apply only to that fixed connection. Bound request/response/stream events, idle and whole-operation deadlines. Schema admission rejects external refs and unsupported/oversized constructs; do not replace unsupported contracts with `{}`. Remote content stays inert data, with no linked downloads or HTML execution. Preserve a verified result across late cancellation or display truncation.

### Foreground Pi, selection and history

Use native sequential custom tools, original ask_user/operation confirmation/cancel and SessionManager history. Register no live MCP in child, trial or background sessions. Management methods require explicit MCP selection. General allowedTools:null retains original native meaning; separate current MCP admission is mandatory. Professional expert connector requirements intersect current exposed action contracts and use policy; old experts gain none automatically.

An explicit message reference fixes permitted targets for the submitted request. An unselected message resolves its own candidates from current authority. A unique authorized candidate may resolve for that request. Multiple implicit selected-policy candidates with current usable subject catalogs require the exact host-owned target question through the original ask_user. If a subject catalog is missing or the expert excludes ask_user, preparation instead requires explicit selection through the existing composer, with zero network/model calls. Count all authorized configured candidates, including uncached personal ones, so cached A never becomes a false unique target while uncached B exists. Check expert requirement membership and exposed action contracts before any authenticated discovery. Only a same-request actual answer to that question fixes a target. An unanswered/skipped/forged choice permits no HTTP tool dispatch. Explicit multi-selection supports intentional cross-source work; per-call confirmation still fixes each target and no failure fallback/broadcast is allowed.

Before every external call, show connection/account/tool and final validated/hook-transformed parameters in the original confirmation. The one-use approval binds request/tool call/source/config/catalog/credential subject/version and final argument digest. Recheck immediately before dispatch. Target answer is never operation approval.

Retain `berserk.mcp-admission.v1` for implicit and legacy admissions. Explicit admissions write `berserk.mcp-admission.v2` with `schemaVersion: 2` and ordered `explicitConnectorIds`, exactly matching the distinct admitted tool sources. v2 has no target question. The execution manifest lists actual registered tools and is crosschecked against both versions. Project names and revisions from the same admission for the first persisted user message. Admission is native session metadata outside model-visible messages. `berserk.mcp-policy.v1` and interaction requested/resolved v2 preserve their existing history contracts. MCP policy binds raw native-call argument digest and approved final parameters. Results carry strictly validated nonsecret source and actual sent/status/protocol evidence in the existing tool detail view. Sent/lost reply remains unknown even on cancellation; history reads perform no network. A release that can write v2 requires a rollback target that can read both versions.

New expert revisions use schemaVersion2 only when explicit connectorRequirements exist; schema1 bytes/digests remain untouched. Draft/reference shape is `{connectorId,actions:[{name,contractDigest}]}` with real catalog validation before proposal/save/publish and at runtime. R3A new expert proposals use schemaVersion2 and original confirmation interaction v3; old authoring interaction v1 is not broadened. Read/propose/save may preserve references, never gain connection/credential administration or live remote calls. Isolated trial remains optional and honestly marks connector integration unverified.

### Desktop UI

Reuse capability-center search/cards/Panel and normal composer/reference controls. Distinguish fixed business connections from named MCP; show explicit discovery, unavailable contracts, exposed actions, use scope and enabled state. User directory offers only approved targets and own credentials. Persist unsent `connectorRefs` with the identity-scoped draft and ignore legacy cached session-level `connectorIds`. Consume the sent references, leaving a newer draft intact. Connector references are rich input and require a separate foreground request. After a send failure or lost response, reconcile with the server before recovering an uncertain submission. The recovery action restores confirmed unsaved input, and the persisted message supplies the references when already saved. Plain-text queue entries do not carry references. Render confirmation arguments as escaped inert text and show actual source/status in existing tool processes. Target desktop1060/1440 only.

## 4. Validation & Error Matrix

| Condition | Required result |
| --- | --- |
| Existing root lacks R4 module, prepared migration or mismatched pairing | Explicit migration error; no empty initialization |
| First initialization has invalid legacy configuration or ambiguous duplicate business source | Stop/report conflict before freezing authority; never persist a fabricated empty projection |
| Missing legacy query env credential | Original query-unavailable response; unrelated valid inbound processing remains usable |
| Missing external encryption key | CONNECTOR_KEY_UNAVAILABLE, never plaintext fallback |
| Wrong account/seat/workspace, disabled new admission | Auth/current-scope rejection or CONNECTOR_NOT_FOUND |
| Stale revision/state/credential/action input | CONNECTOR_CONFLICT, original input preserved |
| HTTP 首次未确认 / 许可目标变化 / 特殊地址 | CONNECTOR_HTTP_TRUST_REQUIRED / CONNECTOR_NETWORK_CHANGED / CONNECTOR_ADDRESS_BLOCKED |
| Changed selected-mode schema or missing approved exposure | CONNECTOR_CATALOG_CHANGED, no business args sent |
| Ambiguous/skipped target or missing operation approval | No dispatch; AskUser cannot substitute for approval |
| Legacy session-level selection cached in browser | Discard its Connector IDs and preserve other draft fields |
| Explicit input persisted before response was lost | Restore the historical reference and keep the next draft empty of submitted references |
| Sent request without verified response | unknown; no automatic retry/replay |
| Unsupported protocol/schema/continuation | Explicit unavailable/unsupported outcome, no fallback or resubmission |
| Corrupt/cross-user/history source or parameter evidence | Strict state error, no fabricated successful projection |

## 5. Good / Base / Bad Cases

- Good: an admin saves a disabled named connection, explicitly discovers, selects exact action digests/use scope, then enables. A user selects that service, reviews final args and gets a result labeled with its source.
- Base: ordinary chat with no usable MCP continues with the original tool set. Original business reads use fixed source mappings without an extra chooser. No encryption key is needed for auth-none MCP or untouched env references.
- Bad: selecting A fails and the host retries B or another user's credential; treating readOnlyHint, a Skill declaration, a target answer or an old approval as permission; reopening old config files to overwrite migrated authority.

## 6. Tests Required

Run full package typecheck/lint/boundaries/unit/build plus desktop connector and original capability/reference/authoring regressions. Assertions include fixed-slot SQL uniqueness, transaction CAS/action replay, real wire protocol eras, per-subject catalogs/cache/credentials, actual DNS dial restrictions, bounded schemas/SSE, same-family endpoints/same URL distinct credentials, target question versus operation approval, final args/strict native restart history, unknown/no replay/cancel isolation and old-expert/R3A compatibility.

Cover v1 and v2 reopen, duplicate or mismatched v2 source rejection, draft reload, submission consumption, explicit references without actual calls, next-turn implicit use, and lost response or failed send recovery. A user message with an explicit reference and no call still shows the reference. A call through an implicit candidate appears in the tool history only.

Use stopped full-root and external-config/key/credential backup inventories for dry-run/apply/crash re-entry/pairing tamper/rollback tests. Completed reapply also validates pairing and every backup component; do not require the active R4 root to remain identical to the initial migration snapshot. Real Ark model, controlled HTTP fixtures, real public third-party MCP and user acceptance are separate evidence. The user explicitly excluded Microsoft Learn from R4. Its earlier2025-06-18 counteroffer remains historical failed evidence, not a pending request to extend protocol support. Do not add Microsoft Learn registration or probes. Cloudflare's public documentation MCP is a verified modern target; temporary local proxy exceptions used in probes never become product defaults. Record directory/context bytes, cold/warm assembly, first-call/cancel samples without latency promises.

覆盖 connectors-network-approval、connectors-store、connectors-experts、pi/mcp-runtime 及桌面 connectors.spec。验证未信任时零请求、账号隔离、重启和换址、热缓存后新契约、禁用优先、拒绝未知专家动作、取消保留草稿。

## 7. Wrong vs Correct

禁止用管理页目录代表所有用户，或在 tools/call 才首次询问信任。先按本轮全体目标核对确认，再按实际身份发现、过滤及逐次批准。

Wrong: `if (expert.allowedTools===null) registerEveryMcp(); fetch(modelUrl,{Authorization:otherSeatToken});` or silently resend after a lost reply.

Correct: derive current principal and existing workspace access, resolve an explicit/unique/answered target, intersect frozen expert/action contracts, validate final args, obtain original one-use confirmation, persist intent, dispatch once with pinned request-owned transport and preserve actual source/outcome.

## Existing multi-source ingress compatibility
A single ingress slot may retain multiple distinct sourceIds for the same systemId. Preserve the complete original background configuration, per-source organization credential references, profiles, recipients, rules and histories. Deduplicate only binding systemIds. Each simulation mapping must match its exact sourceId and systemId when background config exists; missing or cross-system source mappings still conflict. Information and situation query slots remain separate and reject duplicate systems. Regression fixtures tests/fixtures/r4-online preserve the 4316 source topology with normalized endpoints and no credential values.

## Director source consolidation (2026-11-17)

The four-source compatibility above remains the input baseline. Explicit offline migration under [Director unification](director-unification.md) retires two write sources and binds original mode-specific policies to the two canonical sources. It never rewrites historical records or unions permissions. Business cards combine query and inbound configuration; reception state reuses the original background control, distinct from query lifecycle. Ordinary startup does not silently perform this migration.
