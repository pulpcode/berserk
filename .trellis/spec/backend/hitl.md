# Web Interaction Contract

## 1. Scope / Trigger

Read when changing W01-6 question tools, operation gates, command policy, interaction history, response routes or their Web consumers. These are request-local interactions, not business approvals or persistent Runs. W01-7 allows new requests after interruption but does not reconstruct old waits. Reuse Pi 0.85.1 public extension/tool APIs and the existing Docker execution service. Root commit messages remain primarily Chinese.

## 2. Signatures

- `SessionService.selectApprovalMode(sessionId, mode, seatId?): SessionSnapshot` persists session-scoped `SessionApprovalMode` (`'plan' | 'auto' | 'manual'`, default `'auto'`) under workspace write-admission, active-request, reservation and recovery-lock guards (`POST /api/sessions/:id/approval-mode`). Background jobs and background subagents always run under `'non_interactive'`.
- `SessionService.respondInteraction(sessionId, interactionId, input: unknown): Interaction` resolves or acknowledges the exact interaction (including foreground subagent confirmations bubbled through the parent session/request identity).
- `POST /api/sessions/:id/interactions/:interactionId/response` returns the authoritative `Interaction`; it does not await subsequent model/tool work.
- `GET /api/sessions/:id` includes `approvalMode` and `interactions`; POST message SSE and `LiveTurn` emit `interaction.updated {interaction}` with root session/request IDs.
- `evaluateCommand(command, cwd='/workspace'): CommandDecision` returns `{decision, ruleId, reason, version: 'axon-bash-v3', isReadOnly, isDestructive, writeTargets, sessionTrustCandidate?}`; parser/engine faults throw, never return allow.
- `interactionHistory(entries, workspaceId, sessionId, activeRequestId?, seatId?, verifiedChildOrigin?)` owns strict replay and restart projections. Consumers must not independently cast native entries.

## 3. Contracts

Shared DTOs live in `src/contracts/interactions.ts`. Question responses are `{requestId,kind:'question',action:'answer',answers}` or `action:'skip'`; confirmation responses are `{requestId,kind:'confirmation',decision:'approve'|'approve_session'}` or `{requestId,kind:'confirmation',decision:'reject',feedback?}`. `ConfirmationPayload` is a discriminated union (`bash | file | network | handoff | command | authoring | mcp | demo`). `approve_session` is accepted only when `item.allowSessionApproval === true` (non-destructive `bash` script bindings verified by live container SHA-256 and runtime `network` grants scoped to scheme, host, port and address class with a sorted unique IP set for private and legacy loopback targets; `R3` business commits, destructive commands and sensitive-path writes never allow session-wide trust). Rejection `feedback` returns in-turn as a recoverable tool block reason so the model can adjust within the same turn. Question answers use exactly one of `{questionId,optionIds}`, `{questionId,text}` and `{questionId,skipped:true}`. Per-question skip is explicit, occupies that question in the complete batch, survives replay and reaches Pi through the original tool result; empty answers remain invalid. An answer never authorizes an operation. Additional authority/answer fields are rejected.

Fixed `extensionFactories` register `ask_user` while `noExtensions=true` prevents automatic discovery. Explicit main-agent tools must include it; readonly children have no interactive tools. SDK extensions are trusted host code, never uploaded file scripts. Optional `LAB_HITL_DEMO_ENABLED=true` registers the local confirmation probe; default false. No new default deadline or tool-count limit.

Compose existing `beforeToolCall`; evaluate the final validated arguments, save policy/interaction before waiting, and recheck abort/parameter identity before executing. Pi `tool_execution_start` is not evidence that execution began. A hook exception can become an ordinary tool error; infrastructure faults must also trigger the host terminal path so the model cannot continue. Preserve the supported original `afterToolCall` hook; do not mutate event objects to inject results.

If the original result hook fails after a policy-controlled tool executed, stop the request while preserving its actual result and execution metadata. Pi otherwise replaces that evidence with an unmarked hook error; do not project it as an operation that never started. Replay must reject execution evidence attached to a rejected or cancelled confirmation.

Only one interaction waits per request. Append and claim the first valid response synchronously, then resolve its Promise; duplicate same responses acknowledge, changed responses conflict. Stop invalidates pending waits and cleans listeners. Do not await `session.abort()` inside its own event pipeline. Browser disconnect does not cancel. Waiting keeps the existing AgentSession/container; configured whole-request deadlines include waiting.

Native JSONL entries `axon.approval-mode.v1`, `axon.interaction.requested.v1`, `axon.interaction.resolved.v1` and `axon.policy.v1` retain mode switches, questions/decisions and fixed seat/request/tool ownership. Domain tools declare `GuardedTool` traits (`R0_READ | R1_WORKSPACE_WRITE | R2_SANDBOX_GUARDED | R3_BUSINESS_COMMIT`, `isReadOnly`, `isConcurrencySafe`, `isDestructive`) and own module-private single-use tokens through `ApprovalEngine`'s five-layer funnel (`Hard Deny` -> `ApprovalMode` short-circuit -> `SessionApprovalStore` -> `checkPermissions / prepare` + `non_interactive` soft-reject -> `InteractionMutexQueue` serialized human review + re-verification). `plan` mode short-circuits any non-readonly tool before `prepare` side effects and injects a transient system reminder. Foreground subagents share the root request's `ApprovalEngine` and FIFO `InteractionMutexQueue` so child `confirmation` requests bubble safely with `origin.kind === 'subagent'` (locking parent `steer` input and projecting `waiting_confirmation` phase on the root session while still forbidding `ask_user` and `R3` business tools on children). One `bash` `toolCallId` may record at most one pre-execution `bash` confirmation plus zero or more runtime `network` policies/confirmations before its `toolResult`, never after.

Handoff records accept current `work_item_action` with strict `{action}` and legacy `work_item_commit` with `{operationId}`. Preserve each branch's actual argument, fixed handoff and policy matching; host-injected task/workspace IDs never replace the recorded model arguments. Handoff preparation runs before the card in the same tool call. Known business validation errors block that call without setting the host terminal flag; infrastructure failures still stop. See [task handoff](task-handoff.md) for the action/receipt boundary.

Restart projects unresolved pending entries as expired and does not rebuild waiting tasks. Approval without execution evidence is unknown. Evidence that a tool was blocked before execution is distinct from actual tool failure. Preserve recovery warnings and old histories; never delete entries to make an old parser accept them.

Pending uniqueness is request-scoped: an old interrupted request's pending entry cannot block a new request's interaction. Match terminal evidence by its requestId, including a later preflight failure without a resource entry. Submitting any response to an old interrupted request returns 409, even if the same response was saved before interruption. Normal completed-response idempotence remains. A later successful request never turns an old unknown execution into success.

The Bash policy uses locked tree-sitter/grammar versions and a bounded literal subset. Rules inspect command chains before any part executes; deny beats ask, which beats allow. Unsupported syntax asks; parser or policy infrastructure failures terminate. Decoding strings must not execute expansions. Environment wrappers/assignments, nested substitutions and tree-sitter's backslash-newline fragments need regression coverage. Retain the original command for execution and display. Ordinary Python/Node file bodies and arbitrary executable internals are not audited; allow is not a read-only guarantee. Approval never changes Docker mounts, networking, user or capabilities.

Policy v3 (`axon-bash-v3`) adds non-short-circuiting Unicode bidi/zero-width/whitespace obfuscation detection, sequential virtual `cwd` tracking across `/workspace` subdirectories, single-quoted literal Here-Docs without expansion, destructive/exec classification for `find`, `sed`, `git`, `curl` and `wget`, and extracted write-target classification through `classifyWorkspacePath` (`.axon-subagents/**` and out-of-workspace targets hard `deny`; `.git/hooks/**`, `.git/config`, `sitecustomize.py`, `usercustomize.py`, `*.pth`, shell/package rc files and `.env*` `ask_immune`). Ordinary workspace/skill Python and Node file scripts remain `allow` (`isReadOnly: false`, `R1_WORKSPACE_WRITE`) while inline flags (`python -c`, `node -e`) and shell scripts (`bash`, `sh`) require `ask`.

`interactionEvidence` owns the same strict native replay as `interactionHistory` and projects optional `SessionSnapshot.commandPolicies` from existing records/results. Match request and tool-call IDs, retain policy version/reason/command, and derive execution evidence separately from approval. Do not create a second log or parse native records in Web components. Background ask returns an error without a confirmation; ordinary foreground confirmation remains unchanged.

Managed Browser (R3) keeps Live View subscription (`viewState`) orthogonal to control ownership (`controlOwner: 'agent' | 'human'`) and privacy lock (`privacyPaused`) with a monotonic `controlEpoch`. Collapsing the panel, switching tabs, popout/dock, or WebSocket disconnect only stops or moves the video stream and never implicitly hands control back to the agent; only explicit `handback` returns control. Entering takeover or privacy pauses/cancels pending browser approvals, bumps `controlEpoch`, rejects in-flight/late agent tool results and snapshots/screenshots, and keeps `managedBrowserApprovalStore` isolated from Bash sandbox trust and human browsing.

## 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| Unknown interaction/session | 404; no effect |
| Wrong kind, malformed/extra fields, unknown question/option, incomplete answers | 400; keep valid wait |
| Stale request, conflicting answer/decision, cancelled/expired interaction | 409; no continuation |
| Identical accepted response outside an interrupted request | Return existing record; no replay |
| Response to an old interrupted request, including saved approval | 409; new work needs a fresh interaction |
| Persistence, extension loading or policy infrastructure failure | Fail request; do not fabricate answers or allow execution |
| Unsupported Bash syntax | ask with explicit review reason; no partial chain execution |
| Recognized prohibited environment command | deny; no approval button |

## 5. Good / Base / Bad Cases

- Good: AskUser selects a format, then the same Pi request writes the requested file; later an independent command approval is required.
- Base: refresh while waiting, query the same interaction, explicitly answer once; other sessions continue.
- Bad: infer authorization from AGENTS.md, an AskUser option labelled "approve", a previous approval, or a submitted replacement command.

## 6. Tests Required

`tests/execution/command-policy.test.ts` covers parsing and precedence without running dangerous inputs. Pi integration covers extension activation, wait/stop ordering, duplicate/cross-kind responses, persistence failures, native result linkage and restart without replay. Browser tests cover draft retention, navigation/attention, explicit submit, GET-before-retry and narrow layouts. `probe:hitl` verifies real Pi/provider/Docker question-to-file and approve/reject/stop effects in an independent data directory. Run full typecheck, lint, unit tests, browser regression and build before reporting completion.

## 7. Wrong vs Correct

Wrong: treat a thrown hook exception as guaranteed request termination, or mutate a progress event to fabricate persisted result metadata. Correct: use the existing host stop path and public native custom entries for decision evidence; use supported result hooks only where they run.

Wrong: allow `env -- MODE=test sudo ls` because the first token is env, or mark an approved-but-blocked call as an executed failure. Correct: parse supported wrappers and exact arguments, take the strongest decision, and derive execution status from actual native evidence.
