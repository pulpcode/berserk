# Harness Lab File and Execution Contract

Read when changing src/files, src/execution, file APIs, Pi file tools or native file evidence. Existing conversation/resource rules remain in [Harness Lab Contract](harness-lab.md).

### Ordinary files and execution (W01-5)

FileService owns the persistent workspaces/<workspaceId>/files root and private file-storage/<workspaceId> upload records, staging, fixed downloads and execution logs. The fixed host safe-fs.py helper uses dir_fd and O_NOFOLLOW for untrusted path components and bounded regular-file reads; it has no user-code execution verb. Host Python 3 is required. Only explicitly scoped file mounts enter the container. The storage root, drafts and session/model credentials stay outside. Do not replace anchored operations with a realpath/check-then-open race.

Streaming upload routes accept only application/octet-stream; JSON remains limited to 128 KiB. Measure actual bytes, preserve empty files, use atomic no-overwrite installation with a suffix for duplicate names, and bind upload records to workspace/task/seat. Cancellation checks scoped ownership before signalling a transfer. Default uploads publish ordinary project files on completion. Uploads with `purpose: "chat"` belong to the uploading identity and stay in private `drafts/<uploadId>` outside the mounts. They expire 24 hours after completion. Removing a draft cancels it and releases its bytes. Unlinking a reference must preserve the source. Check uncertain completion by upload ID.

`FileService.prepareInputs(workspaceId, input, {sessionId, requestId, seatId, actorUserId, isolated})` resolves the entire ordered selection and reserves unpublished bytes. Only the matching hidden file evidence and persisted native user message commit a batch. HTTP 202, session creation and Pi's pre-append event are insufficient. Await `settleInputs(workspaceId, sessionId, requestId, committed, seatId)` before file tools run. Release a failed preparation, retain a committed attachment if generation stops, and reconcile uncertain reservations from validated native history at startup. Verify request, mode and reserved IDs against the persisted inputs before promotion. Keep unpaired custom messages out of the model context after an interrupted prompt. Never expire a reserved draft or replay a model turn to repair storage.

New ordinary sessions record `isolatedFiles: true` on the expert binding. `executionDirectories(workspaceId, sessionId, seatId, isolated)` maps only that session’s work and logs to /workspace and readonly /logs, its fixed originals to readonly /inputs, and project files to readonly /project. Browser transfers, output publication and subagent promotion use the same scoped service. A missing mount must fail closed. Existing sessions without this flag retain their shared workspace and can use private /inputs for new attachments. Hand-offs, background sessions, trials and preprocessing keep their existing execution scope. In a new isolated chat an explicit hand-off must use a /project/ path. Do not coerce /workspace or /inputs paths into project paths by basename.

Upload names reserve room for collision suffixes and are limited to 240 UTF-8 bytes. Do not apply that upload-only limit to existing script-generated filenames during publication or download. Validate a download record's name against the basename of its controlled path.

Pi read/write/edit/bash/ls/find reuse public 0.85.1 factories and container operations, keeping noTools=builtin. No second tool loop and no host fallback. DockerExecutionService owns request-scoped containers with scoped persistent mounts. Preserve parallel sessions. Register file tools only when the runtime is available. Children share the request container. Their effective tool grant and child scope control file access and execution. file_output copies an actual safe file into a private fixed download; parent-only, idempotent by workspace/session/request/toolCallId. Source files can change concurrently; published bytes remain fixed. No business artifact status or general conflict transaction.

Only the application model transport holds credentials. Container execution keeps `--network=none`, a nonroot UID/GID, readonly root, tmpfs, dropped capabilities, no-new-privileges and CPU/memory/pid limits. When controlled sandbox networking is enabled (`LAB_SANDBOX_NETWORK_ENABLED=true` by default, policy `LAB_SANDBOX_NETWORK_POLICY=ask_unknown` by default), an in-container loopback proxy forwarder bridges per-call `HTTP_PROXY`/`HTTPS_PROXY` over stdio to a host `0600` Unix Domain Socket (`SandboxEgressProxy`). `SandboxEgressProxy` checks and pins all DNS answers before authorization. Reject mixed address classes, special addresses and metadata. `LAB_SANDBOX_PRIVATE_NETWORK_POLICY=deny` blocks private traffic even with a target list. With `ask`, an empty list covers ordinary RFC1918/ULA, otherwise every address must match a host, origin, IP or CIDR in `LAB_SANDBOX_ALLOW_PRIVATE_TARGETS`. Only legacy deployments without the policy can request a listed loopback IP. Unset policy with no list denies private traffic. Global, activated Skill and allow_public rules apply only to public domain names. Public IP literals and eligible private targets require approval. Plan and background modes deny private access. Client disconnect cancels pending prompts. Container execution never mounts the Docker socket or data root. Every command is supervised and cleans descendants. Per-request stop awaits its exact container, never removes other requests. Cleanup uncertainty must fail visibly, mark recoveryWarning and block continuation; it cannot claim stopped. Startup removes this instance's orphan containers without replay. Real verification of isolation and descendant cleanup requires Docker, not mocks.

Session-scoped `ReadFileState` tracks `{mtimeMs, size, sha256, partial}` for complete `read` calls. `write` and `edit` require a complete prior read with matching current SHA-256 before modifying any existing workspace file (pre-checked before manual/sensitive confirmation prompts and rechecked before byte commit), refreshing the stamp after successful writes; `classifyWorkspacePath` enforces `.axon-subagents/**` hard `deny` and sensitive configuration/credential paths (`ask_immune`) across `write`, `edit` and `axon-bash-v3`.

W01-7 reuses startup cleanup before allowing new messages in interrupted sessions. If an unfinished parent request or its completed child used sandbox tools and execution initialization is unavailable, retain a blocking recovery warning. This includes readonly child commands using the parent's container. Do not attach to an old process or fall back to host execution.

File references enter Pi as a hidden native custom message berserk.files-input.v1 (display=false) with validated metadata and deterministic context text; original user text remains unchanged. The body is read only on tool demand. Parent output evidence berserk.files-output.v1 requires a preceding same-request native delivery call (`file_output` or `subagent_artifact_promote` with `deliverToUser`), matching path and native result; reject duplicate or foreign ownership. Published downloads are independent of later source edits/deletion. Historical project refs use an on-demand files/status read to show current/changed/missing; do not hash all files during activity polling.

Bash output is archived under the scoped logs root (sessions/<sessionId>/logs for isolated sessions, executions for shared workspaces) by requestId and mapped to /logs before callbacks, results, errors or native persistence expose it. Success, nonzero exit, cancellation and timeout must never expose Pi's host temporary output path. Log reads are readonly and survive container deletion. Text-only models cannot receive raw image bodies. Binary office/PDF formats are parsed by container scripts. Preview serves only inert UTF-8 text or bounded PNG/JPEG bytes, with nosniff/CSP; HTML/SVG stay text, other formats download as attachments.

Eligible foreground Bash results can carry a versioned chart dataset using the existing native tool receipt and its authorized live and history projections. See [Chat Result UI](../frontend/chat-result-ui.md#r12-calculation-datasets) for the output limits and display contract.

### Child execution and per-call cancellation

A root `RequestSandbox` owns container lifetime. `call-supervisor.py` is the subreaper for each Bash or file-helper invocation. It starts a process group, monitors the stdin control channel, terminates and reaps descendants and emits a per-call completion marker. The host consumes this marker. An acknowledged command cancellation, timeout or nonzero exit leaves siblings' executions available. A broken Docker transport or missing supervision acknowledgement requires stopping the shared sandbox. Parent cancellation and normal request teardown still own whole-container cleanup.

`SharedRequestSandboxScope` implements `SubagentSandboxScope` for one child. The scope lazily creates its own directory at `/workspace/.axon-subagents/<requestId>/<subagentId>`. Ordinary workspace paths and listings reserve the hidden root. A child reads ordinary workspace inputs, authorized mounted originals and project files, and its own work. Scoped file tools restrict workspace writes and candidate extraction to its own tree. Child commands run with the child work directory as cwd. General commands also have shared transient `/tmp` space. Store child-specific material and candidate sources in the work directory. On success, failure or cancellation, scope disposal aborts in-flight operations, waits for settlement, then attempts anchored host-side removal of the owned tree and empty ancestors. Scratch removal is best-effort if host filesystem cleanup fails.

Foreground child Bash routes `ask` decisions from `evaluateSubagentCommand` through the root request's `ApprovalEngine` and FIFO `InteractionMutexQueue` while hard `deny` and background `non_interactive` `ask` return tool errors without stopping sibling subagents. When controlled sandbox networking is enabled, `subagent-command.py` grants Landlock read/execute only to explicitly activated `/skills/<skillId>/<revisionId>/<name>` directories and adds client-only stream socket syscalls (`socket`, `socketpair`, `connect`, `sendto`, `recvfrom`, `sendmsg`, `recvmsg`, `setsockopt`, `getsockopt`, `getsockname`, `getpeername`, `shutdown`) to seccomp while keeping `bind`, `listen`, `accept` and `accept4` forbidden. Two portable helpers cover common reads across native and emulated hosts. `src/execution/subagent-inspect.py` executes recognized text inspection pipelines against checked file descriptors. `src/pi/subagent-discovery.py` implements constrained discovery for the Pi file tools, including stat, list, find and grep, excluding foreign scratch directories and unsafe links.

General scripts use `src/execution/subagent-command.py`. On supported native architectures it combines Landlock's per-process access rules with a seccomp syscall allowlist. Missing or unusable enforcement rejects these scripts. The portable helpers remain available. Select the rule layout using the **reported ABI**. [Sandbox isolation design and recorded host checks](../../../docs/architecture/subagent-sandbox.md)

| Landlock ABI | Enforcement |
| --- | --- |
| 1–2 | Protect ordinary inputs with read-only Landlock grants and confine workspace writes to the child tree. Seccomp denies path-based truncation and read-only truncating opens. A legitimate write-open and truncation of a writable owned descriptor work. ABI 2 adds cross-directory refer support. |
| 3 | Landlock natively mediates truncation. |
| 4 | Use the expanded ruleset structure, with no Landlock network rights requested. Container network isolation remains in force. |
| 5 | Handle device-ioctl rights without granting them to the work tree. |
| 6 and later | Also apply signal and abstract UNIX socket scopes. Signal syscalls governed by that scope stay restricted on earlier ABIs. |

### Candidate storage, download and promotion

`subagent_artifact_save({path,name?,description?})` copies a bounded regular file from the child's own tree. A long successful final response can instead produce a `full_output` candidate. The host serializes quota checks per child (10 entries including full output, 20 MiB per entry). The private directory `file-storage/<workspaceId>/subagent-artifacts/<requestId>/<subagentId>/` holds bytes and an owner-bound index. Public `SubagentArtifactRef` carries the UUID, basename, virtual path, size, SHA-256, kind and optional MIME type/description. Candidate bytes survive scope disposal.

`GET /api/sessions/:sessionId/subagents/:subagentId/artifacts/:artifactId` downloads bytes, and `?preview=1` uses the normal safe preview handler. Resolve the seat and session first, derive the request from its child, then match the candidate. A terminal v2 child must list the ID in its persisted summary. Interrupted children cannot serve candidates. A v1 or live child without an artifact list may resolve the ID in its private owner-bound index. An explicitly present list always controls membership. Verify the expected metadata where available, safe regular file, size and SHA-256. Recheck current authorization after the asynchronous read and before returning bytes.

The parent can promote a known candidate of its current request, rechecking permission and bytes against the recorded ref. Atomically install at a validated workspace path without overwriting. Optional fixed delivery uses the expected hash. If delivery fails after installation, the ordinary file remains and the tool reports that delivery is unconfirmed.

`tests/execution/subagent-scope.test.ts`, `tests/pi/subagent-artifacts.test.ts`, `tests/pi/subagent-files-runtime.test.ts` and `tests/subagent-artifact-api.test.ts` cover filesystem boundaries, per-child cleanup, owner/evidence checks and delivery. Physical scoped execution requires the locked image from `release/sandbox-image.json`.

## Signatures and contracts

- `POST /api/workspaces/:id/uploads {name,size,purpose?}` registers an upload. PUT raw bytes to `/uploads/:uploadId/content`. GET that path for a private draft, GET its parent for status and DELETE the parent to cancel an uncommitted draft or a pending transfer.
- `GET /api/workspaces/:id/files` accepts path/search/offset/limit. `/files/status?path&hash` returns current/changed/missing. Read project files at `/files/content?path`, fixed deliveries at `/downloads/:downloadId` and sent originals at `/api/sessions/:id/inputs/:inputId/content`. Use `preview=1` for bounded inert content.
- Both `POST /api/sessions/:id/messages` and `/submissions` accept ordered `attachments`. Each item is exactly one of `{uploadId}`, `{inputId}`, `{downloadId}` or `{path,hash?}`. Never combine this array with legacy project-only `uploadIds` or `fileRefs`. Retain legacy evidence text verbatim. A fixed delivery must belong to that session and its native output history.
- `POST /api/sessions/:id/save-to-project` accepts one inputId or downloadId and optional asCopy. Bind the copy to its source identity and version, check write permission, preserve the original and never overwrite an existing name. Revalidate changed copies before explicit re-save.
- Cover these boundaries in `tests/chat-attachments.test.ts`, `tests/files/chat-files.test.ts`, `tests/file-api.test.ts` and the opt-in locked Docker `tests/execution/session-mounts.test.ts`.
- `LAB_SEAT_ID=test-seat`, `LAB_MAX_FILE_BYTES=104857600`, `LAB_MAX_ATTACHMENTS=20`; `LAB_EXECUTION_ENABLED=true`, `LAB_EXECUTION_IMAGE=axon-file-runtime:java17-1` (`LAB_SKILL_SCANNER_IMAGE=axon-skill-scanner:semgrep-1.182.0`), CPU/memory/PID defaults `2/1024/128`, `LAB_EXECUTION_TMPFS_MB=512`. UID/GID must be nonroot and have access to the mounted directory. In Docker-out-of-Docker (DooD) container deployments, `LAB_HOST_DATA_DIR` maps container paths under `LAB_DATA_DIR` (including workspaces, logs, activated request skills, capability trial data roots, and `<LAB_DATA_DIR>/tmp/axon-skill-scan-*`) to the host bind-mount source (`src/execution/host-mount.ts`), failing closed on any path outside `LAB_DATA_DIR`. Container runtime helpers live under `/opt/axon/` (with `/opt/berserk` retained as a read-only symlink in new runtime images) and containers carry `io.axon.sandbox.*` labels.
- SSH-forwarded browser and server use the same configured port so the existing Origin check remains valid. Do not loosen Origin validation to accommodate a forwarding mismatch.

Director isolation uses the existing workspace write-admission path: `WorkspaceStore.acquireWrite` delegates to `AccessStore.acquire`, which checks current business eligibility. Director-owned historical files/native records remain retained and authorized reads remain separate, but upload/content commit, resource instruction edits, new workspace/session bindings and business execution cannot use an old owner binding to bypass the director policy. `HandoffFiles.import` accepts an optional authorization callback checked after asynchronous verification and before the anchored copy; background conversation preparation uses the same boundary. Native metadata task initialization/archival does not use workspace-write admission.

## Validation and errors

| Condition | Result |
| --- | --- |
| Absolute/traversal/invalid path | INVALID_INPUT; no file operation |
| Director attempts workspace/business material write | FORBIDDEN before side effects; preserve task preparation and authorized readonly verification |
| Reserved draft, expired draft or draft quota exceeded | ATTACHMENT_RESERVED 409, DRAFT_EXPIRED 410 or DRAFT_LIMIT 413 |
| Stale project version or foreign session attachment | FILE_HASH_MISMATCH 409 or FILE_NOT_FOUND 404 |
| Missing/foreign scoped upload | UPLOAD_NOT_FOUND or scope rejection before abort signalling |
| Declared or measured file size too large | FILE_TOO_LARGE / HTTP 413 |
| Incomplete transfer | UPLOAD_INCOMPLETE; no visible published file |
| Reusing a nonpending upload | UPLOAD_NOT_PENDING / HTTP 409; query status before retry |
| Missing published copy | DOWNLOAD_NOT_FOUND / HTTP 404; never substitute a current source file |
| Missing host Python or unsafe filesystem operation | FILE_OPERATION_FAILED / HTTP 503; no unsafe fallback |
| Execution unavailable | Do not register file execution tools; chat and file management remain usable |

## Good, base and bad cases

- Good: upload a CSV, run a Python script, publish a report, update the ordinary file, and still download the first report's original bytes.
- Base: cancel one request, await its container cleanup, then read files saved before cancellation from a new request.
- Bad: use another seat's upload ID, follow a symlink outside the workspace, silently run on the host, or describe uncertain cleanup as successful cancellation.

## Verification

Run typecheck, lint and npm test -- --maxWorkers=2. File routes are covered by tests/file-api.test.ts, safe storage and migration by tests/files, runtime lifecycle by tests/execution, and actual Pi factory wrappers by tests/pi/file-tools.test.ts. Use probe:execution for Linux isolation and process cleanup, probe:files for real provider/file processing, probe:files-continuation for native compaction and cancellation, and browser acceptance separately. Docker unavailable is unverified, never a skipped passing acceptance. Do not use user files as destructive test data.

## Wrong vs correct

Wrong: validate an existing generated download filename with the upload-only 240-byte naming rule, causing successful publication followed by download failure. Correct: validate the controlled relative path and require the stored name to equal its basename; cover a 250-byte ordinary filename in publication/download tests.

### W01-6 command entry policy

Bash calls pass the [Web Interaction Contract](hitl.md) before reaching existing container operations. `command-policy.ts` uses tree-sitter 0.25.1 and tree-sitter-bash 0.25.1, returning allow/ask/deny; unsupported syntax asks, infrastructure failures stop. This does not audit arbitrary script contents or replace filesystem/process isolation. Keep ordinary Python/Node file execution and all existing container restrictions. Policy tests never execute their dangerous sample strings.

### Container deployment isolation

Derive sandbox ownership from the mapped host path of the specific data directory, preserving trial subdirectories. Two deployments on one daemon must never clean up each other's sandboxes. Verify local tags against the release manifest at preflight and pass immutable image IDs to the runtime and scanner. Preserve registry digest references.
