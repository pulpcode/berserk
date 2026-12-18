# Multi-platform Model Configuration and Thinking

## 1. Scope / Trigger

Read before changing model settings, provider registration, reasoning options, selection, request instructions or auxiliary calls in `apps/axon`. Extend the existing store and Pi 0.85.1 public SDK; Pi owns the agent loop, native history conversion and compaction. Do not introduce a parallel runtime/configuration system.

## 2. Signatures

- `GET /api/settings/models` returns the administrator catalog with global `version`, `defaultModelId`, `platforms` and `models`.
- `PUT /api/settings/default-model` accepts `{ expectedVersion, modelId }` and returns the updated administrator catalog.
- `POST /api/settings/platforms`, `PUT /api/settings/platforms/:id` use `ModelPlatformUpdate`. Optional fields are `authMode?: 'apiKey' | 'none'` and `httpConfirmed?: boolean`. Omission preserves the current mode on edit. Confirmation may carry over only for the same target and mode.
- `DELETE /api/settings/platforms/:id` accepts `{expectedVersion}` and returns the updated administrator catalog.
- `POST /api/settings/platforms/:id/test` performs an explicit, read-only directory probe (zero-token, using `createModelFetch`) and returns `PlatformConnectionTestResult` (`ok`, `latencyMs`, `httpStatus?`, `discoveredCount?`, `resolvedPath?`, `category?`, `message`). When `modelsPath` is unset, it probes at most two deterministic same-origin standard paths (falling back only on HTTP 404/405 and stopping immediately on 401/403/402/429/5xx/network errors); never sends generation requests.
- `GET /api/settings/platforms/:id/models` probes the saved platform directory (using explicit `modelsPath` or bounded same-origin auto-probing), enriches missing capacities with Pi's built-in catalog (`src/pi/model-specs.ts`), and returns `{ version, models, resolvedPath }`. `GET /api/settings/platforms/:id/model-spec?model=...` returns read-only built-in/preset capacity suggestions. `POST` on `/models` accepts `PlatformModelImport` (`expectedVersion`, `modelIds`, plus optional `usageConfirmed`, `enabled`, `contextWindow`, `maxOutputTokens`, `modelSpecs`) to save selected IDs in one versioned commit.
- `POST /api/settings/models`, `PUT /api/settings/models/:id` use `ModelSettingsUpdate`. `DELETE /api/settings/models/:id` accepts `{expectedVersion}`, refuses the current `defaultModelId` (`409 DEFAULT_MODEL_DELETE_FORBIDDEN`), drops the profile runtime synchronously after commit, and returns the updated administrator catalog. The singular GET and PUT address the current system default profile.
- `GET /api/models` returns credential-free `{ defaultModelId, models }`. Session model selection retains its existing profile ID and ownership/busy validation.
- Formal login exposes `GET /api/me/preferences/model` and `PUT /api/me/preferences/model`. GET and successful PUT return `{ revision, choice }`. PUT accepts `{ expectedRevision, choice }`, where `choice` is `{ mode: 'system' }` or `{ mode: 'model', modelId }`.
- `SessionService.updateModelProfile(input,id,create,authorize?)` and `updateModelPlatform(...)` construct affected runtimes before the CAS file commit and publish synchronously afterwards. The authorization callback is rechecked before commit, including `beforeRename`.
- `configuredRuntime(config)`, `modelReasoning(config)` and `nativeThinkingLevel(config)` are shared by all model callers. `isVerifiedDeepSeekModel(config)` defines the exact temporary instruction-reminder exception.

## 3. Contracts

In formal mode, shared model and platform routes require the current independent administrator. The routes pass the administrator route filter and check `accountIdentityOf` and `SystemRoles`. Anonymous requests return 401. Business and director seats return 403 even with a legacy `seats.manage_model` grant. Mutations retain Origin, CSRF and active view checks. Workspace owners can list safe choices and select a model for their own idle conversations.

Platform names allow 100 characters; remote model IDs and model display names allow 200, including the default display name derived from a remote ID. Accepted IDs must survive save/restart. Platforms own `id/name/provider/baseUrl/api/modelsPath/enabled/compat/authMode/httpConfirmed`. The write-only `apiKey` and server-owned `credentialRef` never appear in responses. Models own stable IDs, `platformId/model/displayName/enabled/usageConfirmed`, capacity/compaction parameters, `input`, `thinkingLevels/defaultThinkingLevel/thinkingLevelMap`, model `compat` and optional selected `thinkingMode`. Platform compatibility defaults merge by field beneath model overrides. API is `openai-completions` or `anthropic-messages`; protocol-specific switches are strictly validated.

New writes use `model-settings.json` schema 9 with global CAS version, `defaultModelId`, mode 0600 and a private `credentials` mapping keyed by the stable per-platform `credentialRef`. The pointer is `default` or a profile UUID and must identify an existing model. Read schemas 1–8 without eager rewriting. Schemas before 8 use the original `default` slot and retain locally saved keys and profile IDs. Missing API means OpenAI Completions. Legacy per-model endpoint/key edits fork their platform when needed to preserve other profiles' connections. Rollback to old code requires a paired stopped-data/config backup.

The Web service has no environment-variable model credential fallback. Preserve non-key deployment defaults and authentication settings. Kimi Code starts disabled, uses `https://api.kimi.com/coding/` and Anthropic Messages, and offers `kimi-for-coding` (K2.8 Preview) with `low` effort as the offline candidate. Use Pi's adaptive thinking setting for that candidate to send the effort setting. Account capacity, usage confirmation and a saved key are needed before use.

Changing the pointer shares the existing configuration write reservation and checks target readiness, registered runtime, catalog version and administrator authorization again before rename. Publish the new host default synchronously after persistence and abort auxiliary model predictions/analysis. Foreground session creation records the captured profile ID in its existing creation intent and `berserk.model-selection.v1`. Resolve omitted IDs from the pointer, preserve the original intent's ID on retry, and interpret pre-upgrade session histories with no model selection as the original `default` slot. Background requests, service runs and preprocessing capture the current system default at admission.

Personal preferences use `user_model_preferences(user_id, revision, data)` in the access database. The authenticated account provides the key. A missing row returns revision 0 and system mode. Verify model availability when saving a concrete model and compare expected revision inside the SQLite write transaction. Retain stored choices when administrators remove or disable their models. Frontend creation resolves a usable choice for its next session and passes the resulting profile ID explicitly.

Changing an existing profile's platform or remote model resets usage confirmation unless the administrator explicitly confirms that new identity. A platform can be saved without a key. When a key exists, changing provider, normalized base URL or API requires explicit key entry. An omitted or blank key preserves the saved key for the same destination.

Deleting a platform uses the same model-write guard, current settings version and before-rename authorization check. One file commit removes its credential and all its profiles. The lab drops their runtimes synchronously after commit. A platform holding the system default profile can be deleted after the administrator points the default to another platform. Session selections and history retain their original IDs. An affected session remains readable and requires choosing an available model before sending again.

Authentication defaults to `apiKey` for existing and new platforms. `none` clears credentials on save. Derive readiness with `modelAuthReady`, including availability, admission, imports and trials. Use the Pi runtime placeholder only in memory and strip authentication from the final outbound request. Ordinary model choices omit endpoint, credential and consent details.

HTTP requires administrator confirmation tied to the normalized endpoint, provider, protocol and authentication mode. An explicit HTTP deployment default counts as confirmation for that target and emits a sanitized warning. The legacy per-model editor cannot establish new HTTP consent. Use the model fetch extension for discovery, streaming, compaction and auxiliary calls. Check the configured origin and validated DNS answers at connection time. Allow loopback, LAN, Docker and public destinations. Block metadata, link-local and other special addresses. Keep TLS verification on and reject redirects. MCP target permissions remain separate.

Discovery is a read-only administrator action. An explicit `modelsPath` is probed exclusively on the saved platform's HTTP(S) origin; when unset, discovery and connection tests probe at most two deterministic same-origin standard paths (`{basePath}/models` → `/v1/models`, or `/v1/models` → `/models`), falling back only on HTTP 404/405. Apply the saved authentication mode, size limits and timeouts. Distinguish policy, DNS, connection, TLS and timeout failures. Parse `data[].id` conservatively (plus optional directory-reported capacities when strictly `maxOutputTokens < contextWindow`), enrich missing capacities from Pi's built-in catalog (`src/pi/model-specs.ts`), deduplicate IDs, and report a sanitized failure on unsupported endpoints or formats. Discovery returns no credentials and never activates or persists candidates. Version checks prevent importing a result against changed settings. Batch import skips already registered IDs on the same platform, shares the model-write guard, and supports optional `enabled`, `usageConfirmed`, uniform capacity overrides, and per-model `modelSpecs`. Manual entry remains available.

Missing `thinkingMode` on an update preserves its old value; explicit null clears the selection to provider default. `defaultThinkingLevel` supports the same reset. Always-on models require `thinkingLevelMap.off = null`; omitting call options alone can otherwise cause Pi Anthropic to emit disabled thinking. Unverified effort values remain unspecified. Capability fields must be explicitly cleared when combining model config with host defaults so one profile cannot inherit another profile's thinking/compatibility.

Capture config/runtime/version and resource snapshot at host-request admission. Foreground reply, tool continuation, native compaction and child execution use that snapshot; same-request steer/followUp does not refresh instructions. Independent prompt suggestions/work activity use the same resolution with their original deadlines and output allowances. Preserve Pi native retry and zero transport retries.

Instructions enter native `agentsFilesOverride`/systemPrompt. Connector target-selection guidance is collected before `DefaultResourceLoader.reload()` and appended through the public loader mechanism for every provider. It must survive disabling the duplicate reminder.

All platforms share the unified **D1+** context-assembly contract (Issue #4 convergence, backed by 471 live-model evaluations on `exp/context-assembly-eval`): instructions enter native `agentsFilesOverride`/systemPrompt at every host request; initial and unchanged turns emit zero tail reminders to preserve KV cache; only when workspace/common instructions change or clear relative to the previous request (`berserk.request-resources.v1` hash/content diff) or after a same-turn `instructions_update` tool call (`active.changes.length > 0`) does `openSession` attach a transient protocol-neutral `<system-reminder>` `TextContent` block to the latest native `UserMessage` inside a shallow `Context` copy before Pi protocol encoding (`src/pi/instruction-reminder.ts`). `controlledStream.onPayload` never mutates wire `messages` or inserts mid-stream `role: 'system'`, and `isVerifiedDeepSeekModel` no longer gates instruction reminders. Never persist transient reminders, never mutate stored user text, never attach them to tool results, and never inject them into compaction streams. Legacy `providerPayload` `thinking: { type: 'disabled' }` fallback is restricted to `isVerifiedDeepSeekModel(config)` with `provider === 'deepseek'` and undeclared thinking capabilities so arbitrary gateways named `deepseek` are never mutated.

## 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| Business account, including old manage-model grant | 403 on model/platform administration |
| HTTP without target-specific confirmation or a nonempty key supplied with `none` | 400 INVALID_INPUT before persistence or provider I/O |
| Connection test fails before a directory response | `ok: false` with `policy`, `dns`, `network`, `timeout` or `tls` and sanitized text |
| Missing credential in key mode, incomplete capacity, disabled platform/model or unconfirmed usage | Not selectable; explicit request fails before provider call |
| Existing key in key mode with changed provider, endpoint or API and no explicit key entry | MODEL_API_KEY_REQUIRED |
| Stale global version or unexpected disk changes | MODEL_SETTINGS_CONFLICT; no runtime publication |
| Stale personal preference revision | 409 PREFERENCE_CONFLICT; preserve the current account preference |
| Missing target profile | 404 MODEL_NOT_FOUND |
| Deleting the platform that holds the system default model | DEFAULT_MODEL_PLATFORM; move the default model first |
| Deleting the current system default model | 409 DEFAULT_MODEL_DELETE_FORBIDDEN; switch system default first |
| Testing connection on a platform whose directory endpoints return 404/405 | 200 `{ ok: false, category: 'not_found', httpStatus, resolvedPath }` after at most two same-origin standard probes |
| Active foreground/background request | Settings busy; preserve request snapshot |
| Invalid API/compatibility/capability/null-mapped selected level | INVALID_INPUT |
| Save failure or revoked authorization before commit | No settings/runtime publication; preserve original failure category |

Keep Origin, CSRF, current-account and workspace/session scope guards. Return only safe public configuration; do not expose env values or provider secrets in API errors, fixtures or logs.

## 5. Good / Base / Bad Cases

- Good: two platforms expose the same remote model ID with distinct stable profile IDs and credentials; selecting one resolves only that platform.
- Base: old DeepSeek file loads without rewriting, saves to schema 9 and retains original session selection and missing-mode wire behavior.
- Good: switching the system default to a model on another platform changes preprocessing and future sessions. Historical sessions retain their original profile IDs, including old histories with no explicit selection.
- Bad: an arbitrary provider named deepseek receives legacy `thinking: { type: 'disabled' }` injection, or Kimi receives the default model's explicit thinking selection through object spread.

## 6. Tests Required

`tests/access.test.ts` checks administrator reads and writes, legacy grant denial, revocation and per-session access. `tests/e2e/model-selection.spec.ts` exercises the formal administrator and business interfaces.

Assert schema 7 and 8 lazy reads and schema 9 restart, pointer CAS and busy/availability checks, legacy model-selection history, creation replay across pointer changes, deletion guard and background/foreground separation. Check preference account isolation, revision conflict, restart persistence and Origin/CSRF/view guards.

Use actual Pi SDK serialization with intercepted HTTP for both APIs. Assert endpoint/auth binding, tools/schema/tool-result IDs, thinking defaults and level overrides, platform/model compat precedence, schema round trip/CAS/permissions/secret redaction, cross-profile capability isolation and same-session DeepSeek→Kimi→DeepSeek. Test Kimi rule update/clear/tool continuation fixed snapshot, no duplicate reminder, native compaction isolation and required connector guidance. Test disabled-model history remains readable and can be switched. Keep heartbeat/stall/cancellation/retry coverage.

Assert both protocols in `tests/pi/model-http.test.ts` against real loopback receivers and check every request for absent auth headers in anonymous mode. Cover mixed DNS results, redirects, decoded response limits and transport diagnostics in `tests/model-network.test.ts`. Verify legacy schema 8 and credential removal after restart. When running `connectors.spec.ts` for IP classifier regression, use `--workers=1` because two streaming fixtures bind port 4310.

Run typecheck, lint, relevant/full Vitest, build and desktop admin/selection Playwright checks. Real Kimi streaming, behavioral rule compliance, account entitlement and cross-model quality remain pending until credentials are supplied; never infer them from mocked HTTP.

## 7. Wrong vs Correct

Wrong: treating a blank key as anonymous opt-in or applying MCP approval lists to administrator-configured model directories.

Correct: require explicit `none`, clear old keys, use the model-specific transport through Pi's public fetch option, and verify the final HTTP headers at the receiver.

Wrong: branch on provider alias, rewrite wire `messages` in `controlledStream.onPayload`, or assume omission prevents disabled thinking.

Correct: resolve explicit platform protocol and model capabilities; let Pi encode native context with unified D1+ pre-encoding transient change/same-turn-lock reminders (`src/pi/instruction-reminder.ts`); gate legacy DS thinking fallback by verified tuple (`isVerifiedDeepSeekModel`), and register always-on thinking as off:null.

For model selection, use `settings.defaultModelId()` for new implicit admissions and background execution, and `selectedModelId(entries, workspaceId, sessionId)` for opened foreground sessions.
