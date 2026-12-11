# Harness Lab Backend Contract

## 1. Scope / Trigger

Read before changing `apps/axon` Pi integration, workspace/resource storage, API, configuration, migration or native history. The implementation covers W01-1 conversations, W01-2/S2a workspaces, instructions and Skills, W01-3/S2b native compaction, W01-4/S2c child sessions with parallel delegation, and W01-5 seat-scoped files, uploads and container tools. Physical Docker acceptance remains separately recorded in the task. W01-6 adds request-local Web questions and operation confirmations; see [Web Interaction Contract](hitl.md). W01-8 adds two test seats and concrete business handoffs; see [Task Handoff Contract](task-handoff.md). Formal authentication is specified in [Task and Seat Access](task-access.md), and optional background jobs in [Information Processing and Seat Delivery](background-execution.md). Cross-session retrieval, a complete foreground Run ledger and detached subagents remain outside this contract.

By default the service uses a fixed LAB_SEAT_ID. Optional LAB_TEST_SEATS enables two scoped test identities in the same process; workspace/session/resource/file APIs enforce the captured seat. This is not real login or personnel handover. A workspace is unique by taskSpaceId × seatId, and sessions share its files while retaining independent histories. One service process owns a data directory. Do not run multiple processes against the same `LAB_DATA_DIR`.

## Reconnectable foreground turns

The new submission route records the actor, session, submission ID, canonical payload digest and host-assigned request ID durably before starting work. Resolve duplicates before checking a busy session. A matching receipt identifies one original run across client retries and service restarts. A receipt without a live owner or confirmed terminal evidence projects an interrupted outcome. Only an explicit new user submission may start another run.

Subscribe using the request-specific `events` GET. Register the observer before issuing its ready frame. Pair `state` with the same request, epoch and publication sequence. Active checkpoints cover the already-published public Pi projection, including text blocks and tool state. The turn GET serializes each publication once. Each observer queues up to 4,096 waiting frames and 2 MiB after a blocked write, checks access on drain, skips blocked heartbeats, and drains the settled frame before closing. An unblocked write accepts large individual frames. Disconnecting an observer releases only that subscription. Terminal frames carry a marker and the authoritative state is separately readable. A matching Pi history leaf permits a turn slice without scanning the branch. Full state is the default and is required for ambiguous history, compaction, or external authorization evidence. Closing new admission via `LAB_CHAT_STREAM_RECONNECT=0` keeps existing receipts and read endpoints available.

## 2. Signatures

- `SessionService.create(config, runtime?, execution?)`: construct the concrete Pi integration; optional model and Docker execution services support deterministic integration tests.
- `createSession(workspaceId?)`, `list(workspaceId?)`, `get(sessionId)`: default omitted workspace IDs to the default workspace. A session's workspace cannot change.
- `start(sessionId, text, input?: ComposerSelection & {uploadIds?, fileRefs?}) -> {requestId, run(listener)}`: reserve the session synchronously before asynchronous preparation and resolve attachments within its bound workspace.
- `cancel(sessionId, requestId)`: reject stale IDs and retain the active marker until execution settles.
- `activity() -> ActivityOverview`: global workspace/session navigation metadata without messages or resource bodies.
- `getCompaction(sessionId, compactionId)`: readonly native summary detail scoped to its owning session.
- `getRequestResources(sessionId, requestId)`: return that session's historical resource record or explicit `unavailable`; never substitute current files.
- `ResourceService.snapshot(workspaceId, signal?)`, `readInstruction(workspaceId, fileId)`, `updateInstruction(workspaceId, fileId, content, expectedHash, signal?)`, `readSkill(workspaceId, skillId)`.

| HTTP endpoint | Input / result |
| --- | --- |
| `GET /api/info` | Model/configuration/limits; no global source catalog or secrets |
| `GET /api/workspaces` | `{defaultWorkspaceId, workspaces}` |
| `GET /api/activity` | `WorkspaceList & {sessions: SessionActivity[]}`; metadata across all local workspaces |
| `POST /api/workspaces` | `{name}` → 201 Workspace |
| `GET /api/sessions?workspaceId=…` | Summaries from that workspace; omission uses default |
| `POST /api/sessions` | Optional `{workspaceId}` → SessionSnapshot; omission uses default |
| `GET /api/sessions/:id/compactions/:compactionId` | Readonly summary, native retention boundary and available metadata |
| `GET /api/sessions/:id` | Authoritative messages, workspace, activity and last result |
| `POST /api/sessions/:id/messages` | Text, optional attachments and [composer selections](conversation-references.md), including `agents?: {name,hash}[]` → POST SSE |
| `GET /api/sessions/:id/delegatable-agents` | Current session's seat-authorized delegation catalog, empty without delegation permission |
| `GET /api/sessions/:id/subagents/:subagentId/artifacts/:artifactId` | Authorized candidate bytes, optional `?preview=1` |
| `POST /api/sessions/:id/cancel` | `{requestId}` → snapshot while stopping |
| `GET /api/workspaces/:id/resources` | Current instruction/source/Skill metadata |
| `GET /api/workspaces/:id/instructions/:fileId` | Current `common` or `workspace` text/hash/editability |
| `PUT /api/workspaces/:id/instructions/:fileId` | `{content, expectedHash}`; only `workspace` is writable |
| `GET /api/workspaces/:id/skills/:skillId` | Fixed Skill text/version/hash |
| `GET /api/sessions/:id/requests/:requestId/resources` | Actual loaded instructions and read Skills, or `unavailable` |

Offline migration requires absolute, independent source and backup directories:

```sh
npm run migrate:workspace -- --data-dir /absolute/data --backup-dir /absolute/backup --dry-run
npm run migrate:workspace -- --data-dir /absolute/data --backup-dir /absolute/backup --apply --service-stopped
```

Stop the service before `--apply`. Never use a running service's changing files as a consistent backup.

## 3. Contracts

### Public data and dependency boundary

`src/contracts/index.ts` owns public messages, snapshots, resources, update results and SSE events. Responses are direct JSON; errors are `{error:{code,message}}`. Reject additional body/query authority fields instead of silently stripping them. Clients and models supply IDs or controlled workspace file paths, never host filesystem paths, writable scopes or permissions. File paths are resolved within the server-selected seat and workspace.

`SessionSummary` and `SessionSnapshot` contain `workspaceId`. Each SSE event contains `sessionId` and `requestId`. Terminal events carry the authoritative snapshot. `resources.loaded` exposes metadata; `instructions.updated` exposes actual changes. Full texts are fetched through the request resource endpoint. `PublicMessage.requestId` is optional: native resource entries establish request boundaries; legacy messages do not receive invented IDs.

Pi SDK integration belongs in `src/pi/`; `src/session/session-service.ts` owns Axon session orchestration. Read native sessions through the runtime integration and validate JSONL evidence in the existing Pi helpers. The server uses concrete `SessionService` methods; resource/workspace services do not import Pi; the browser imports contracts. Do not introduce a generic adapter until there is a tested need.

`SessionSnapshot.turns` is an optional readonly presentation projection of validated request resource/result boundaries. It exposes historical terminal status and, only for a succeeded request whose actual last native message is an assistant with `stopReason=stop`, nonempty text, no tool calls and a same-request public message, `finalMessageId`. Empty/tool-only tails must disqualify earlier text; never scan backwards for a substitute final answer. Exclude the active request; valid unfinished requests project interrupted, and unscoped legacy messages get no invented turn. Reading this field must not append history, change runtime success rules, or invoke a model.

`SessionActivity` extends `SessionSummary` with `active`, `lastResult` restricted to `{requestId,status}`, optional `recoveryWarning` and `statusUpdatedAt`. `RequestState` adds optional `phase: preparing | generating | tool | compacting | subagent | waiting_answer | waiting_confirmation` and public `toolName`. Reserve starts preparing; actual model invocation sets generating; tool start/end sets tool/preparing. Stopping takes precedence over phase. Update status time on real transitions, not every token. After restart use persisted results/recovery warnings, never invent a running request. Activity uses a native-leaf-keyed metadata projection cache; repeated polling must not call `get()` and materialize every message. Return fresh DTOs without paths, full messages, tool arguments, instruction changes or resource contents. This is local-user navigation visibility, not cross-workspace model access or a full Run contract.

When an open chat needs live expert availability, `GET /api/activity?selectedSessionId=<uuid>` can include `expertStatus` on that one visible session. Apply the usual seat/workspace visibility filter before resolving the bound expert. Project only its bound and current revision IDs, expert ID and availability. An ordinary overview omits this field. Computing it must not materialize any conversation history.

### Workspace storage and migration

`workspace-index.json` contains `schemaVersion:2`, `defaultWorkspaceId`, workspace entries and `sessionBindings`. Workspace IDs are UUIDs; names are trimmed, nonempty and at most 60 characters. Paths derive from IDs. Every workspace has the two registered source IDs and `synthesis`/`review` Skill IDs. New workspaces receive empty `AGENTS.md`, source fixture copies and a persistent `files/` directory. Each entry includes taskSpaceId (UUID) and seatId (1–64 safe identifier characters); reject duplicate task/seat ownership. Old v1 indexes require the explicit offline migrate:seats command, with a full stopped-data backup; never silently assign ownership or rewrite native histories.

Persist complete indexes through a single-process mutex and same-directory temporary file, fsync and rename. Revalidate the current index before replacing it. Reject duplicate JSON keys, invalid schemas, duplicate workspaces, unknown bindings and unexpected disk changes. `.workspace-initialized` distinguishes initialization from index loss; missing/damaged indexes or markers must not silently recreate ownership.

Create a native empty session file before committing its workspace binding; publish only after both succeed. These are separate file commits. Unbound files remain on disk and are not automatically assigned to the default workspace. Native session files remain the message authority. Persist Pi's native header for empty sessions and reopen through SessionManager; never replay user messages or tool commands to reconstruct history.

Existing native files without an index require explicit migration. Back up the whole stopped directory before changes. `migrations/workspace-v1.json` fixes the original inventory, backup location and default workspace ID. Its `prepared`, `indexed` and `completed` stages support retry with matching inventories/indexes; interrupted migration blocks normal startup. Preserve native IDs, filenames and contents, including unrecognized files. Completed imports are not rescanned into new bindings. Rollback uses a separate restored backup directory; never open the upgraded active directory with the old application.

### Ordinary files and execution

Read [File and Execution Contract](files-execution.md) for uploads, seat directories, container tools, logs and download evidence.

### Request resources and tools

Reserve a request and its bound workspace before any asynchronous work. Snapshot instructions, source bodies and Skill bodies under the workspace resource mutex; preparation and lock waiting count toward an explicitly configured whole-request deadline. Keep that snapshot fixed through every model/tool iteration. `source_read` and `skill_read` consume it; `instructions_read` deliberately reads current disk content for CAS, without changing the loaded system rules.

Create a new AgentSession per request using the existing SessionManager. Disable builtin host tools and external context/Skill/extension/prompt discovery. Public Pi file factories are registered as custom tools with container operations and a virtual /workspace cwd on both the loader and AgentSession. Enable Pi default automatic compaction and native transient retry (at most 3 extra attempts; provider retries 0). Use `agentsFilesOverride` to inject only controlled common/workspace instructions. Common methods precede workspace refinements; file text cannot increase executable permissions. Explicitly advertise the fixed Skill catalog and bridge it through `skill_read`; Pi's builtin Skill discovery remains disabled even when container file tools are enabled.

`openSession` applies the unified multi-platform **D1+** instruction reminder contract (`src/pi/instruction-reminder.ts`, see [Model Thinking](model-thinking.md)): all platforms load common/workspace instructions through `agentsFilesOverride` into native `systemPrompt` and keep protocol-neutral rule freshness and connector-selection guidance through `DefaultResourceLoader`. On initial and unchanged turns, zero tail reminders are added. Only when the current request's instructions differ from the previous `berserk.request-resources.v1` snapshot in the same session (updated or cleared), or on tool continuations after a same-turn `instructions_update` write (`active.changes.length > 0`), `streamFunction` attaches a transient `<system-reminder>` `TextContent` block to the latest native `UserMessage` on a shallow `Context` copy before Pi protocol encoding. Never mutate persisted history or user text, never rewrite wire `messages` in `controlledStream.onPayload`, and never inject reply reminders into compaction. Tool continuations and same-request steer/followUp keep the original snapshot; next host request reloads it. Compaction keeps its own prompt and allowance.

| Logical / wire tool | Parameters | Effect |
| --- | --- | --- |
| `source.list` / `source_list` | `{}` | Current request's source metadata/hash |
| `source.read` / `source_read` | `{id}` | Registered source body/hash from the snapshot |
| `instructions.read` / `instructions_read` | `{fileId}` | Current common/workspace file and hash |
| `instructions.update` / `instructions_update` | `{fileId, content, expectedHash}` | CAS update of this session's workspace file only |
| `skill.read` / `skill_read` | `{id}` | Registered Skill body/version/hash from the snapshot |

Tools use strict schemas, explicit execution modes and cancellation checks. The parent counts attempts for observation. Child admissions and child model turns have separate limits below. Host tool definitions may declare timeoutMs. Wait for cancellation settlement before returning a timeout; unknown file effects stop the request and require inspection. Natural language edit intent is understood by the model. Prompts require explicit user intent, but this is not a programmatic proof of intent or complete prompt-injection protection. Real source-induced write attempts must be tested.

`berserk.request-resources.v1`, `berserk.skill-read.v1`, `berserk.instructions-updated.v1` and `berserk.request-result.v1` are native custom entries, not model messages or a business operation ledger. Decode them in `src/pi/history-evidence.ts`. Validate known fields/versions, request/workspace ownership, text hashes and registered Skill versions; reject tool evidence attached after a request terminal result. Invalid evidence leaves native files untouched and prevents exposing/resuming that session. Legacy requests remain explicitly unavailable. Result entries can exist without resource entries for preparation failures or early cancellation.

### Native compaction and persistence

Subscribe before prompt. A per-request synchronous compaction_start/end marker distinguishes native summary streams from replies, independent of browser visibility. Both use the controlled stream for cancellation, sanitized errors and usage; summary streams keep native prompts and maxTokens and receive no host AGENTS reminder. Reply streams keep the current fixed snapshot. Do not call prompt again for retry/overflow, manually append compaction, or inject a custom summary format.

Pi owns trigger/cut points, recent token retention and one overflow recovery. Its native summary may truncate each tool result to 2,000 characters; disk and public history stay complete. Multiple compactions in one request associate by new entry ID, never summary text. `RequestResult` optionally adds compactionIds/compactions/usageSummary; `SessionSnapshot` adds latestCompaction. Missing usage is unknown, not zero cost. Native estimates and actual provider usage remain distinct.

Default summaries must contain text and no tool calls; empty/truncated/final failed summaries cannot continue model/tool work. Latch admission closed before full `AgentSession.abort()`, not only agent.abort(); never await self-idle inside a callback. Temporary overflow errors are not terminal. Cancelled writes or summaries already committed remain. Guard native append methods: failed persistence poisons the manager and forbids finally from appending more; reload strict disk history before reuse. Validate every JSONL line and compaction retention ancestry before Pi can silently skip bad input. A saved summary does not prove that its request completed; ordinary interrupted requests use the rules below.

`context.compaction_started/completed` are session/request-scoped SSE events. Completed carries the actual saved entry metadata. Error/cancel ends through the normal single terminal result. `getCompaction` rejects foreign IDs and does not invoke the model.

### Foreground message intake

`MessageIntake` is a volatile receipt/presentation projection; native `session.agent.steer` / `followUp` queues alone schedule execution. Foreground pure-text inputs stay within the existing request, model, resource snapshot and sandbox. Do not create another prompt, SSE stream or request result for a follow-up. The original attachment/Skill projection belongs only to the first user message of a host request.

`POST /sessions/:id/inputs` accepts `{submissionId, expectedRequestId, mode, text}`; exact retries query their original result before checking active status. `GET /sessions/:id/inputs/:submissionId` returns an exact receipt or null/unknown, never permission to automatically retry. Actions accept `{actionId, expectedRequestId, pendingRevision, action}` and use existing seat authorization and strict field schemas. Only pure text is supported; preparation, compaction, human interaction waits, stopping and background work are unavailable. `expectedRequestId` identifies the whole foreground execution including native follow-ups, not a Codex turn.

The native core can drain a user message before awaiting preparation. Close mutations at awaited `turn_end` and reopen at assistant `message_start`; clear/requeue is synchronous only within that safe window. Do not use a content match or native text queue as message identity. A later public Agent subscriber associates the exact queued object on `message_end`, after AgentSession persistence; report consumption independently of acceptance. Preserve channel order, putting conversions/undo at that channel's tail.

On error/aborted/length turn end, park pending native messages so AgentSession's post-run `hasQueuedMessages()` fallback cannot start unintended work after permanent failure. Restore only when Pi itself emits the next recovery `agent_start` or a subsequent assistant `message_start` within the same native run (truncated tool output can continue without another `agent_start`); never start host recovery. Stop closes admission and clears queues immediately, but only restore still-pending receipts after full native settlement, because a previously drained message may emit user events during cancellation. Returned-message takeback acknowledgments require the original receipt/request but need not match queue revision, since no native queue is mutated.

`input.queue` / snapshot `inputQueue` expose volatile pending/returned state, and `input.consumed` separates the next user input from prior assistant text. Limit unresolved input to 32 messages / 32,000 characters, receipts to 256 submissions and 1,024 actions per run. Clear prior terminal receipts at a new bind; preserve unreturned text. Service restart does not restore this queue. Validate with real Pi/fake-provider tests for same text, mutation during preparation, cancellation after drain, native retry/compaction, receipt retries and API seat isolation.

### Interrupted sessions (W01-7)

`unfinishedRequests(entries)` derives request IDs, unmatched tool calls and sandbox use from existing resource/result boundaries. Public `lastResult.status='interrupted'` is a read projection, never a persisted result status. Startup and GET leave JSONL unchanged and never replay model/tool work. An explicit new `start()` can use the same valid session/workspace with a new request ID and current instructions. Reuse Pi native context, missing-result pairing and compaction; add no interruption entry, recovery prompt or summary.

`PublicMessage.resultMissing?: true` identifies a UI-only notice for an interrupted request's unmatched tool call. It is neither a failed tool result nor proof of no effect, and must not enter native history or model input. Scope notices and evidence by request ID plus tool-call ID. A new model call can repeat an old operation; this feature does not deduplicate effects.

Keep strict history/ownership validation, poisoned persistence, legacy unscoped unfinished tails, unfinished or inconsistent children, and unavailable sandbox initialization after parent/child sandbox use as blocking warnings. A completed child with an interrupted parent can continue if its evidence validates. Validate result ownership by its own requestId: a new preflight failure may have no resource entry, but a late result cannot close an older request across a newer resource boundary. Expired waits and unknown approvals are handled by [interaction history](hitl.md).

### Parallel delegation and child sessions

Foreground `AgentSession.agent.toolExecution` uses Pi 0.85.1's `parallel` mode. Background sessions use `sequential`. Pi runs the entire assistant tool batch serially when any call uses a sequential tool. `subagent` explicitly declares `executionMode: 'parallel'`. `tests/pi/subagent-policy.test.ts` audits host tool registrations and native factory wrappers for explicit modes. A parallel declaration requires membership in `PARALLEL_SAFE_TOOL_NAMES`. Writes, HITL, MCP, skill reads that append evidence and business tools with state-changing observations use sequential mode.

Each root request owns one `SubagentRuntime`. Each child that starts model work has its own Pi `AgentSession` and `SessionManager`, a pinned resource/instruction snapshot and its parent's model configuration. The child sees its assigned task and inputs. Global model permits cover only active model streams and are available while a parent waits on tools.

| `SubagentLimits` | Environment override | Default and semantics |
| --- | --- | --- |
| `maxDepth` | `SUBAGENT_MAX_DEPTH` | 1 (0–16). Root depth is 0. Omit the tool at the limit and reject an expert already in `ancestorExpertIds` even at another revision. |
| `maxConcurrentSubagents` | `SUBAGENT_MAX_CONCURRENT` | 4 (1–128). Excess children publish `running/queued` while waiting. A nested call can borrow its parent's slot. |
| `maxSubagentsPerRequest` | `SUBAGENT_MAX_PER_REQUEST` | 12 (1–1024). Count admissions across the whole request, including descendants. |
| `maxTurnsPerSubagent` | `SUBAGENT_MAX_TURNS` | 20 (1–50). Count child reply streams. An explicit revision `maxTurns` overrides this default. |
| `maxSubagentTimeoutMs` | `SUBAGENT_TIMEOUT_MS` | Unset, or 1–2147483647 ms. The earliest of the child deadline and remaining parent deadline applies, including queue time. |
| `maxInlineResultBytes` | `SUBAGENT_MAX_INLINE_RESULT_BYTES` | 16384 (1–20971520). On overflow, preserve the original UTF-8 bytes as a `full_output` candidate and return a bounded excerpt with `resultTruncated: true`. |

`subagent({agent, task, context?, files?, skillId?})` resolves a role from the captured delegation catalog. The general assistant gets the seat's eligible delegated experts. An explicit team binds exact revisions, including an empty team. An unbound legacy custom expert with delegation gets the eligible builtin analyst and reviewer. Recheck capability acceptance before child execution. `src/pi/roles.ts` parses controlled fixture frontmatter, requiring a unique safe name, nonempty description and body, and an explicit readonly list. An empty list grants no tools. Reject unsupported fields/tools, symlinks, invalid UTF-8 and files above 64 KiB. These fixture constraints remain relevant to immutable historical `role-<name>` revisions. See [capability management](capabilities-r2.md) and [conversation references](conversation-references.md).

Reject undeclared tool parameters. Bound `context` to 16,000 characters and resolve up to ten explicit file paths in the session workspace. If the child matches a user-selected role, merge attachments by path and forward the selected Skill. An explicit `skillId` must be eligible in the parent snapshot. Load the child's own revision-bound Skills. Concurrent activation of a package in one request shares its in-flight promise.

`resolveEffectiveSubagentTools` intersects the child revision, effective parent tools and seat/space grants. Tier 1 covers resource and file reads. Tier 2 business reads inherit the principal and use child-local annotation state with a readonly parent projection, and are omitted in personal-only space. Tier 3 writes, edits, Bash and `subagent_artifact_save` require explicit child permission and a scoped sandbox. A null tool grant inherits eligible Tier 1/2 reads. The child-only save can use the parent's existing sandbox authority. Tier 4 side effects, human interactions, promotion, authoring and MCP tools are excluded. Further `subagent` registration has its own explicit depth/ancestor and grant checks.

Parent cancellation aborts queued and running children and waits for settlement. Track tool times per call ID and keep parent activity in the subagent phase while a child is busy. A failed admitted child (including timeout, turn exhaustion or empty final text) produces a failed summary and native error tool result. Siblings and the parent can continue. Child usage is aggregated separately in `subagentUsage`. Failed evidence persistence poisons the parent. Missing or inconsistent child evidence blocks continuation with `recoveryWarning`. Preserve the files for inspection and never replay child work on restart.

`SubagentSummary` and `subagent.updated` carry execution IDs, role, task, status/phase, timestamps and terminal output/error. Revision-backed summaries can include `expertId`, `revisionId`, `artifacts` and `resultTruncated`. Private child sessions live under `LAB_DATA_DIR/subagents/<parentSessionId>/<subagentId>/`. See [history invariants](conversation-references.md) and [scope, candidate storage and download authorization](files-execution.md).

`subagent_artifact_promote({artifactId,targetPath?,deliverToUser?})` is a sequential foreground parent tool when authorized and file execution is available. Verify the candidate against the current request, write a new ordinary workspace file, and require file delivery permission when a fixed download is requested. Concurrent branches cannot overwrite the same target.

Exercise native batching, limits and cancellation in `tests/pi/subagent-runtime.test.ts`, `subagent-sdk.test.ts` and `subagent.test.ts`. `tests/pi/subagent-files-runtime.test.ts` checks scoped execution, promotion and terminal evidence. Run the live checks from `apps/axon` with a configured `LLM_API_KEY`.

| Command | Acceptance evidence |
| --- | --- |
| `npm run probe:subagent` | Existing read-only role selection, sequential follow-up, cancellation and replay. |
| `npm run probe:subagent -- --parallel` | Two distinct pinned members in one assistant tool batch, positive overlap between admitted child execution intervals, matching native v2 records, and independent restart with identical summaries. The report includes each interval and its overlap in milliseconds. |
| `npm run probe:subagent -- --artifacts` | Requires the image pinned by `release/sandbox-image.json`. Also checks child write/save, parent promotion, both download bodies against the candidate SHA-256, and scratch cleanup. Parallel mode also checks this path when the image is available. |

The probe prints the temporary evidence path. Record provider-backed measurements only after a live request succeeds. An unavailable credential or an unavailable required image leaves its corresponding check unverified.

### Controlled files and CAS

Check every controlled directory, reject symlinks/nonregular files, open leaves with `O_NOFOLLOW` and verify file identity. Decode valid UTF-8 without stripping BOM or normalizing line endings; SHA-256 is over actual UTF-8 bytes. Limits: common instructions 4 KiB, workspace instructions 16 KiB, each Skill 16 KiB, each source 32 KiB. Missing instruction leaves mean empty content with `hash:null`; unreadable/invalid/oversized files are errors, not empty fallbacks. An existing empty file has the SHA-256 of empty bytes.

In the workspace mutex: check cancellation and writable scope, read current bytes, return `unchanged` if content already matches, otherwise compare `expectedHash`, write/fsync a temporary file, check cancellation again, then rename. Permission checks precede the unchanged shortcut. A stale hash cannot overwrite different content. Return `{fileId:'workspace', status:'updated'|'unchanged', previousHash, hash, effectiveFrom:'next_request'}`.

Rename is the effect boundary. Cancellation observed before rename prevents the write; cancellation afterward does not undo it. Settle writes and inspect actual file state on ambiguous failures; never use a timeout `Promise.race` that leaves a write running. File effects and native evidence are separate commits. `instructionChanges` and `instructionOutcomeUncertain` must report saved effects or the need to read current content, including failed/cancelled requests. Do not automatically retry an uncertain write.

### Configuration and execution limits

The Web service reads model credentials only from the controlled `LAB_DATA_DIR/model-settings.json` through [Model Thinking](model-thinking.md). Non-key defaults may still come from ignored `.env.local`, including provider `deepseek`, model `deepseek-flash`, HTTPS `LLM_BASE_URL`, legacy thinking behavior, `LAB_DATA_DIR=.local`, and `PORT=4310`. Standalone probes can still inject a credential for isolated runtime verification. Reject endpoint credentials, query strings and fragments. Default to `127.0.0.1` and enforce the local Host/Origin allowlist. Explicit HTTP demonstration access uses `LAB_LISTEN_HOST=0.0.0.0` with a validated `LAB_PUBLIC_ORIGIN` and login mode; allow only that exact external Host (including port) and Origin in addition to loopback. Never enable external access in anonymous test mode. Network reachability and deployment policy are checked separately.

`LLM_HTTP_IDLE_TIMEOUT_MS` defaults to 300000 (0 disables); host HTTP response bytes reset this timer through the public fetch option, including SSE heartbeats; fake runtime tests may use synthetic events. High-level text deltas alone are not transport progress. `LLM_REQUEST_TIMEOUT_MS` is optional and maps to provider timeoutMs. `AGENT_RUN_TIMEOUT_MS` defaults to 0 (no total deadline), with a positive value covering every phase from synchronous acceptance. Validate timer values as safe integers ≤2147483647. Old REQUEST_TIMEOUT_MS/MAX_TOOL_CALLS/MAX_OUTPUT_TOKENS only warn by key name and are ignored; do not rewrite environment files. There is no default tool/model count cap. Public limits use null for absent total/request limits, never misleading zero-call labels. Sanitize provider errors before Pi persists them or the browser receives them. Zero placeholder SDK costs are not evidence of free usage.

### Persistent model settings

GET `/api/settings/model` projects identity/configured/version/source, `contextWindow`, `maxOutputTokens`, `compactionReserveTokens`, `compactionKeepRecentTokens`, `contextSource`, `outputSource`, and `contextReady`. Keep credentials and key-derived hashes out of projections. See [Model Thinking](model-thinking.md) for platform writes, legacy compatibility, credential binding and protocol rules. Same-identity omitted capacities remain; identity changes recalculate rather than inherit. Environment C/M can fill schema 1 only for the exact matching identity. Unknown C/M remains null and blocks start before reservation/history writes. Require 8192≤C≤2000000, positive M/R/K, M≤C and R+K<C (not M≤R). Verified deepseek/deepseek-flash at official root or /v1 endpoint receives C=1000000, M=393216; other identities have no assumed preset.

`ModelSettingsStore` reads controlled regular files, rejects symlinks/invalid persisted state, and writes mode-0600 temporary files followed by atomic rename. Persist a random version independent of the key. Preserve environment files. Build the candidate runtime before saving; only publish config/runtime after successful persistence, with no await between commit and publication. Never mutate caller-owned injected configuration.

A synchronous SessionService guard excludes configuration updates while any session is active and excludes request starts/concurrent saves during a settings write. Busy returns `MODEL_SETTINGS_BUSY`; stale versions return `MODEL_SETTINGS_CONFLICT`; absent/new-destination keys return `MODEL_API_KEY_REQUIRED`. Failed saves retain the active configuration. New requests and restarts use saved settings. In-flight requests retain their captured model snapshot. This remains a single-process service using the current compatible protocol. `GET /api/models` exposes the current default ID, provider/model labels and readiness/capacity metadata to authenticated seats. Model managers alone can read configuration details or add/edit profiles with the shared catalog version. The original profile ID is `default`; additional IDs are opaque UUIDs. Each profile has its own Pi ModelRuntime so identical provider/model names with different endpoints or keys can coexist.

`PUT /api/sessions/:id/model {modelId}` validates seat ownership and model readiness, rejects active/queued sessions, and persists only the profile ID in native `berserk.model-selection.v1` custom metadata. This metadata remains outside model context. `POST /api/sessions` validates an explicit initial ID or resolves the current system default, captures it in the creation intent and writes it to native history. Legacy histories without the entry resolve the original `default` slot. Implicit creation with the unconfigured original slot supports empty offline annotation sessions and legacy probes. Sending requires a usable model. Foreground requests, parent and subagent execution, capacity/compaction and provider streaming share the model snapshot captured at admission. Background processing uses the current system default at its own admission. Explicit unavailable models require deliberate recovery and retain their original history.

## 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| Unknown session / workspace / resource | 404 `SESSION_NOT_FOUND` / `WORKSPACE_NOT_FOUND` / `RESOURCE_NOT_FOUND` |
| Concurrent send / stale cancellation | 409 `SESSION_BUSY` / `STALE_REQUEST` |
| Valid interrupted request with resource ownership | Project interrupted; explicit new message allowed, no automatic replay |
| Corrupt/unscoped incomplete history, inconsistent child or required sandbox unavailable | Preserve warning; 409 `RECOVERY_REQUIRED`, no fabricated repair |
| Settings save during active work / request start during save | 409 `MODEL_SETTINGS_BUSY`, no partial runtime change |
| Stale settings version / new destination without new key | 409 `MODEL_SETTINGS_CONFLICT` / 400 `MODEL_API_KEY_REQUIRED` |
| Invalid settings file / persistence failure | 503 `MODEL_SETTINGS_INVALID` / `MODEL_SETTINGS_SAVE_FAILED`; never silently fall back or expose secrets |
| Unknown model capacity/output | 400 `MODEL_CONTEXT_REQUIRED`; no occupied request or persisted input |
| Foreign/missing compaction ID | 404 `COMPACTION_NOT_FOUND`; no model call |
| Missing key | 503 `MODEL_NOT_CONFIGURED`; no occupied request or model call |
| Invalid/extra/oversized request fields | 400/413 `INVALID_INPUT` |
| Untrusted Host/Origin | 403, before model work |
| Stale instruction hash / readonly write | 409 `INSTRUCTION_CONFLICT` / 403 `RESOURCE_READ_ONLY` |
| Invalid index/resource state or unsupported evidence | Reject with `RESOURCE_STATE_INVALID`, or retain unusable native file without loading it |
| Oversized / unreadable resource | 413 `RESOURCE_TOO_LARGE` / 503 `RESOURCE_LOAD_FAILED` |
| Unconfirmed instruction write | `INSTRUCTION_OUTCOME_UNCERTAIN`; read current state, no implicit resend |
| Preflight failure after SSE acceptance | `response.failed`; no model call and no invented persisted user message |
| Explicit timeout / truncated output / final compaction failure | Explicit failed result; release active state only after settlement |
| Client disconnect | Server work continues; GET observes state without replaying commands |
| Global activity after restart | No invented active worker; persisted terminal/recovery state remains visible |

## 5. Good / Base / Bad Cases

Good: edit workspace A's instruction, continue an existing A session with new rules, preserve its original history, and leave another A session's messages and workspace B's resources isolated. Read a Skill/source and verify its actual result reaches the next model call.

Base: ordinary conversation needs no tool. A missing instruction file contributes no workspace rules. A legacy completed conversation can continue after backed-up migration without duplicate messages.

Bad: follow a caller path, discover developer-machine AGENTS/Skills, let an old tool result override current file rules, report cancelled writes as rolled back, invent old loaded text from current files, or rebuild a lost index by assigning every native file to the default workspace.

## 6. Tests Required

For macOS-to-Linux releases, use an archive method that excludes AppleDouble `._*` metadata and verify the archive inventory before upload. Native macOS `tar --exclude` alone can still generate these entries; `fixtures/agents/._*.md` is rejected as an invalid role. Preflight the actual extracted release against a stopped-data copy, including the Agents catalog, before switching the live service. Never weaken role validation to accommodate packaging debris.

Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:e2e` and `npm run build` as applicable. Lint enforces Pi/browser dependency boundaries.

Deterministic tests must use isolated data directories and real Pi sessions with the provider stream or HTTP transport replaced. Assert final provider input, not only loader return values: current rules, fixed intra-request snapshots, tool results, native history exactly once, same/cross-workspace isolation, restart resource/Skill evidence and actual instruction effects. Cover invalid tool parameters, sustained execution beyond old experimental caps, abort races, preflight failures without model calls, malformed evidence and secret sanitization.

`tests/pi/provider-payload.test.ts` exercises the actual provider adapter with fake HTTP SSE. Assert that a tool write leaves both the system rules and transient reminder unchanged for the current request, a later request receives new/empty rules, the reminder occurs exactly once as a system message immediately before the current user, all user payloads remain original, and no reminder or extra user message appears in native history. Testing the loader alone cannot detect provider conversion or accidental persistence bugs.

Resource/migration tests cover BOM/UTF-8 byte hashes, missing vs empty, size limits, leaf/ancestor symlinks, readonly unchanged calls, simultaneous CAS, cancellation before/after rename, disk/readback failure, duplicate index keys, backup failure and interruption at prepared/indexed stages. Preserve old empty/completed/incomplete/corrupt files and reject unbound auto-import.

Model-settings tests assert actual adapter endpoint/model/Authorization before and after a save and restart, native-history continuity without secrets, environment-object immutability, redacted GET/PUT, normalized endpoint key retention, active/save mutual exclusion, strict JSON types (disable AJV coercion), 0600 permissions, file corruption/symlinks, and unchanged runtime after failed persistence.

Activity tests cover multiple workspaces, real model/tool phases, stopping, success/failure/cancellation, restart/recovery, explicit field projection and caching. Assert that repeated unchanged polls do not traverse native histories and that GET does not invoke the provider.

`tests/pi/recovery.test.ts` and related interaction/subagent tests cover consecutive interruptions, later preflight failure, repeated tool IDs, current instructions, unchanged history, missing-result projections and hard guards. `scripts/probe-session-recovery.ts` kills disposable Axon/Pi children with SIGKILL before/after user persistence, tool effects/results, waits and native compaction. `--docker --live` verifies actual isolated file effects, cleanup and fresh interactions using the configured provider; deterministic transport is not real-model evidence.

`probe:subagent`, `probe:compaction`, `probe:live` and `probe:workspace` are explicit real-model validation. Current prompt presence and deterministic green tests do not prove semantic compliance: test rule replacement/deletion, agent editing, malicious source content, Skill use and restarted continuation with the actual configured model. Never mark these passed based on a fake or a tool trace alone.

Native-compaction tests cover trigger locations, retained boundaries, split summaries, complete raw history, current/deleted AGENTS, once-only overflow recovery, retry classification, full abort, poisoned writes and restart. Assert >8 tools, >32 model attempts and >120 seconds can complete by default, progressing versus stalled streams differ, and native summary output >2048 is preserved.

## 7. Wrong vs Correct

Wrong: append a synthetic failed tool result or replay an old approval to make a restored conversation look complete.

Correct: leave native history intact, expose a missing-result notice, expire the old wait and require an explicit new user request.

Wrong: mutate a cached session's rules midway through a request or replay native messages to create a new AgentSession.

Correct: reuse its SessionManager, construct a fresh request-scoped loader/tools/session and dispose after settlement; preserve the captured snapshot across all model calls.

Wrong: append the current-rule reminder through `session.prompt`, change native user messages or accumulate reminders on every model call.

Correct: derive a provider-only wire-message array and insert one request-scoped system reminder immediately before the current user message; leave persisted history intact.

Wrong: GET the latest instruction after a conflict, silently rebase the old draft and automatically retry PUT.

Correct: return the conflict without writing; require the UI's explicit manual merge and the viewed version hash.

Wrong: race a file write against cancellation and report that cancellation means no changes occurred.

Correct: observe cancellation before rename, settle any issued rename, retain actual saved effects and expose uncertainty for readback.

Wrong: keep using an old API key after the browser changes the destination, or switch the runtime before persistence succeeds.

Correct: require a new key for changed provider/endpoint, reserve the update against starts, then atomically publish runtime after the file commit.

Wrong: treat every stream as a normal reply, overwrite summary maxTokens, or inject AGENTS into default summary input.

Correct: distinguish purpose using native compaction lifecycle; preserve default summary prompts/limits and add the fixed reminder only to reply payloads.

## Chat presentation B first-batch contract

### 1. Scope / Trigger

Provider-returned visible thinking, public tool summaries, live bash output, native edit diff and completed request time are read-only projections of Pi evidence. No new execution ledger, provider configuration, prompt or history migration.

### 2. Signatures

`PublicMessage` adds optional `presentationId`, ordered `content: PublicAssistantContent[]`, `toolInput`, `toolDetails` and `toolStatus`. When a single native assistant message contains at least two `subagent` calls, live and historical assistant projections include their ordered IDs in `subagentToolCallIds?: string[]`. Preserve this message even if it has no display text. Group only the listed calls, never all children from a request or their private arguments. SSE adds `assistant.updated {message}` and `tool.updated {toolCallId,toolName,text,toolDetails?}`. With the Web request header `x-axon-chat-stream: block-deltas`, a native ordinary text delta emits one `text.delta {delta,presentationId,blockId}`. Block boundaries and message end still carry public projections. Other clients and in-process listeners retain the legacy event pair; both modes share the 256 KiB HTTP write guard. Existing tool start/completion can carry the optional projections. `ConversationTurn` can carry `startedAt` and `completedAt`.

### 3. Contracts

`content` contains only `{id,type:'text'|'thinking',text}`. `toolInput` allowlists path, read offset/limit, find pattern and bash command by native tool name. `toolDetails` allowlists native edit diff/patch/firstChangedLine, truncation and remapped virtual log paths. Never publish arbitrary args/details. Match session/request/toolCallId ownership, retain existing business result authorization, and derive snapshots and SSE through the same projection. Bash updates are accumulated snapshots; final persisted results supersede transient output. The matching RESOURCE_ENTRY/RESULT_ENTRY timestamps define request duration, including waiting within that interval and excluding queue/preparation before its start.

### 4. Validation & Error Matrix

| Evidence | Projection |
| --- | --- |
| Visible native thinking text | Ordered thinking block |
| Empty/redacted thinking or opaque signature | Omit; no private payload |
| Unsupported tool fields or metadata | Omit; existing result text remains |
| edit failure or missing native diff | No fabricated change view |
| Native temporary bash log path | Exclude unless mapped to an approved virtual /logs path |
| Missing/mismatched request start/end | Omit duration; do not borrow another request's timestamps |
| Failed/revoked structured business result | Preserve existing rejection/authorization behavior |

### 5. Good / Base / Bad Cases

Good: thinking → text → tool, then refreshed native history produces the same ordered public content. Base: old history without new fields keeps its prior readable text. Bad: expose signatures, append accumulated bash snapshots as deltas, or infer historical diff by reading a current file.

### 6. Tests Required

Assert projection field allowlists, redacted/signature exclusion, tool request ownership, streamed-to-saved content identities, cumulative output replacement, native diff and timestamps with missing/reversed evidence. Integration checks must preserve business authorization and existing history validation; frontend checks cover folds and C interactions.

### 7. Wrong vs Correct

Wrong: `{...nativeBlock}` or `{...args}` in a public payload; `output += update.text`. Correct: construct explicit public fields through `pi/chat-projection.ts`; replace the tool output with the new accumulated snapshot. Reading projections must never append a second history or replay execution.
