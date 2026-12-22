# Desktop Voice Input (ASR)

## 1. Scope / Trigger

Read before modifying speech recognition settings, audio transcription proxying, microphone visibility, or desktop composer voice capture in `apps/axon`. Voice input is strictly desktop-web dictation into the main chat composer draft; it never mutates Pi session history, message protocols, or `model-settings.json` schema 9.

## 2. Signatures

- `GET /api/info` returns `AppInfo.speech`: `{ enabled: boolean, maxDurationSec: number }` (sanitized; never exposes `baseUrl`, `apiKey`, `model`, `language`, or `prompt`).
- Administrator-only configuration routes (`modelSettingsPath` in `src/server/auth.ts`, guarded by `authorizeModelSettings` / `SystemRoles`):
  - `GET /api/settings/speech` → `SpeechSettingsView`
  - `PUT /api/settings/speech` → accepts `SpeechSettingsUpdate`, returns `SpeechSettingsView`
  - `DELETE /api/settings/speech` → accepts `{ expectedVersion }`, clears file and credentials, returns `SpeechSettingsView`
  - `POST /api/settings/speech/test` → probes saved transcription endpoint with a 500ms in-memory 16kHz mono silent WAV, returns `SpeechConnectionTestResult`
- Authenticated chat-capable transcription route (`personalPath` in `src/server/auth.ts`, guarded by `scope.seat(request)` + `canUseWorkspace`):
  - `POST ${scope.base}/speech/transcribe` (scoped Fastify sub-plugin with `audio/wav` buffer parser and `6 MiB` `bodyLimit`) → returns `SpeechTranscriptionResult` (`{ text, durationMs? }`)

## 3. Contracts

- Persistence lives independently in `<dataDir>/speech-settings.json` (`schemaVersion: 1`, mode `0600`, CAS `version` UUIDv4, serialized via `Mutex` + `atomicWrite` with `beforeRename` disk/auth recheck).
- `protocol` is currently `'openai-audio'` (extensible discriminator for future provider adapters such as Volcengine SAUC v3).
- Outbound ASR calls (`src/server/speech-client.ts`) reuse `createModelFetch` from `src/server/model-network.ts`: same IP/DNS admission, no redirects, TLS verification, HTTP risk confirmation (`httpConfirmed: true`), and `authMode: 'none'` auth-header stripping.
- Changing `protocol`, normalized `baseUrl`, `transcriptionPath`, or `authMode` resets HTTP consent and refuses to carry over a previously saved `apiKey` (`400 SPEECH_API_KEY_REQUIRED`).
- Frontend (`src/web/speech-recorder.ts`) captures 16kHz / 16-bit / mono PCM via `AudioWorklet` (with `ScriptProcessorNode` fallback), prepends a 44-byte RIFF/WAVE header on stop, enforces a 120s auto-stop cap (never auto-sends on cap), and inserts returned text at the active textarea cursor range. The inline recording toolbar aligns the in-place stop button (`■` / `Esc`, inserts into draft without auto-sending) directly over the idle mic slot while keeping the rightmost send button (`↑` / `Enter`) to transcribe and auto-send (or auto-queue while the agent is busy and queueable); short, empty, or failed transcriptions never auto-send.
- Visibility rule: hide microphone button when `!chat.info?.speech?.enabled` or in `companion` mode; when enabled on the server but blocked by browser environment (`!window.isSecureContext`, denied permission, or missing device), keep the button visible and show actionable Chinese guidance on click.
- Zero audio persistence: uploaded WAV buffers stay in request memory only and are never written to `<dataDir>` or workspaces. Client disconnect/abort propagates via `AbortController` to upstream ASR fetch.

## 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| Anonymous request to `/api/settings/speech*` or `/api/speech/transcribe` | `401 AUTH_REQUIRED` |
| Business account (even with legacy `manageModelSettings`) on `/api/settings/speech*` | `403 FORBIDDEN` |
| Non-collaborating seat (`!canUseWorkspace`) on `/api/speech/transcribe` | `403 FORBIDDEN` |
| Missing/invalid CSRF or `x-axon-view` header on mutation | `403 CSRF_REJECTED` / `409 IDENTITY_CHANGED` |
| Unconfirmed `http:` base URL or nonempty `apiKey` with `authMode: 'none'` | `400 INVALID_INPUT` |
| Destination/authMode changed with existing key and no new key | `400 SPEECH_API_KEY_REQUIRED` |
| Stale `expectedVersion` or external disk mutation | `409 SPEECH_SETTINGS_CONFLICT` |
| Corrupt `speech-settings.json` on startup | Degrades cleanly (`available: false`, `view().error` set); admin can overwrite to recover |
| Speech unconfigured or disabled on `/api/speech/transcribe` | `503 SPEECH_NOT_CONFIGURED` (UI notifies and refreshes `/api/info`) |
| Wrong content type / invalid WAV header / > 6 MiB payload | `415 INVALID_CONTENT_TYPE` / `400 INVALID_AUDIO` / `413` |
| Upstream test failure (`3xx`, `401/403`, `404/405`, `402/429`, DNS/TLS/timeout/network) | `200 { ok: false, category, resolvedPath, latencyMs, message }` with sanitized text (never echoes API key) |

## 5. Good / Base / Bad Cases

- Good: Admin saves local oMLX `http://127.0.0.1:8000/v1` (`authMode: 'none'`, `httpConfirmed: true`, `model: 'Qwen3-ASR-1.7B-8bit'`), verifies via silent WAV test, business user records into cursor range without auto-sending, zero `.wav` files exist under `<dataDir>`.
- Base: Fresh or upgraded instance has no `speech-settings.json`; `/api/info` returns `speech: { enabled: false, maxDurationSec: 120 }`, mic button stays hidden, existing LLM settings and Pi sessions are untouched.
- Bad: Putting ASR inside `model-settings.json` LLM platforms, storing user audio on disk, silently hiding the mic when `window.isSecureContext === false`, or mutating global Fastify `bodyLimit` above 128 KiB.

## 6. Tests Required

- `tests/speech-settings.test.ts`: `0600` persistence/reopen, HTTP consent, key retention vs destination-change reset, `none` key clearing, CAS conflicts, clear & corrupt-file recovery.
- `tests/speech-routes.test.ts`: admin vs business vs anonymous auth, `/api/info` redaction, silent WAV probe (`none` vs `Bearer`), JSON & `text/plain` transcription, `language`/`prompt` forwarding, zero disk writes, bad content-type/WAV/CSRF rejection, hot-disable 503, sanitized error categories.
- `tests/speech-recorder.test.ts`: secure-context/device detection, mic error mapping, 48kHz→16kHz downsampling, 44-byte WAV encoding validated by backend `validateWavBuffer`, cursor range insertion.
- `tests/e2e/voice-input.spec.ts`: desktop admin configuration & test, mic hidden→visible→hidden lifecycle, cursor insertion without auto-send, and insecure HTTP guidance notice.

## 7. Wrong vs Correct

- **Wrong**: Use `request.raw.once('close', abort)` on Fastify routes to detect client cancellation (Node emits `request.close` once the request body finishes reading, aborting upstream fetch immediately!).
- **Correct**: Listen to `request.raw.once('aborted', ...)` and `reply.raw.once('close', () => { if (!reply.raw.writableEnded) abort.abort(); })`.
- **Wrong**: Increase global Fastify `bodyLimit` in `src/server/app.ts` to allow 6 MiB WAV uploads.
- **Correct**: Register a scoped Fastify sub-plugin in `src/server/speech-routes.ts` with `addContentTypeParser('audio/wav', { parseAs: 'buffer' }, ...)` and route-scoped `bodyLimit: SPEECH_MAX_AUDIO_BYTES`.
