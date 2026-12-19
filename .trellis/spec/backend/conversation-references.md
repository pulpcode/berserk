# Conversation References Contract (W01-9)

## 1. Scope / Trigger

Read when changing text excerpts, comments, composer file references, explicit Skill loading, role selection or their native history projection. Pi's native parent loop owns delegation. A selected role expresses user intent. Only an admitted `subagent` tool call creates a child.

## 2. Signatures

- Both session POST routes (`messages` and `submissions`) accept `quotes?: QuoteReference[]` beside required `text`. Use `contracts/quotes.ts` for the closed source union, validation and effective prompt. A quote carries exact nonblank text, source and optional nonblank comment. Only quote-bearing drafts may use an empty body with an actual comment. Queue and trust endpoints retain their own contracts.

- `GET /api/sessions/:id/delegatable-agents` returns the session's authorized `DelegatableAgent[]`. Display `name`/`description` and submit `item.agent`'s `name` and `hash`. The legacy workspace role endpoint remains available for its fixture catalog.
- `POST /api/sessions/:id/messages` accepts optional `agents:{name,hash}[]`, legacy `agent:{name,hash}`, a Skill reference and context references alongside text and files. The `agents` array permits at most 32 references. If both agent fields are supplied, put the legacy entry first, check each hash against the captured catalog, and deduplicate by name in original order. Reject more than 32 distinct names in the union before model work or composer persistence. Reject extra authority fields.
- `resolveComposerSelection` validates against the request resource snapshot and roles. `snapshotSkill` is shared with `skill_read`.
- `PublicMessage.selections` contains the resolved Skill (including body), context and/or structured role metadata for historical display.
- `resources.loaded` SSE optionally includes `selections: LoadedComposerSelection` and `attachments: FileRef[]`, resolved by the host before the first model call.

## 3. Contracts

Resolve uploads and references in the captured seat's session workspace, deduplicate by resolved path, then apply the existing combined file limit. Same filenames in different directories remain distinct. File metadata is not a frozen business handoff or proof of reading.

The disk workspace index keeps the legacy `synthesis`/`review` pair. `effectiveSkillIds` adds the deployed `map-annotations` and `spatial-analysis` methods for foreground resource info, snapshot, readSkill and conversation continuation choices. Background execution still loads only its explicit Profile skillIds. Child tool grants are resolved independently of Skill selection. Skill availability never grants annotation tools. The model sees catalog metadata until explicit selection or `skill_read` supplies the controlled body.

Controlled catalog descriptions come from the deployed Skill file frontmatter through `pi/skill-metadata.ts`, which reuses Pi’s public `parseFrontmatter` inside the SDK adapter boundary. Registration still owns allowed IDs, display names and versions. Validate matching `name`, a nonempty string `description` and nonempty body; preserve and hash the exact original file content. Do not duplicate descriptions in the registration table or introduce workspace-wide discovery.

Preserve legacy controlled Skill IDs and the exact text of their historical records. Version-aware composer readers also validate revision-bound package Skills (v7/v9) and management Skills (v8). Check body, hash, provenance and owning request according to the saved version.

The current `skill_read.id` schema enumerates the captured snapshot's available IDs, with each literal's display name and frontmatter description. Do not embed bodies in the schema or maintain another catalog. An empty snapshot omits the tool; role tool whitelists still apply. Server snapshot validation remains authoritative. Explicitly delivered body reuse does not require a redundant read; schema presentation is not evidence of automatic method selection.

Known annotation/spatial errors may carry optional `methodAdvice:{skillId,reason}` only for methods available in that snapshot. Keep the actual error code, resource recovery facts and outcome. Do not advise automatic retries, change an uncertain outcome, offer methods for generic access/network failures, or gate otherwise valid operations on Skill loading. There is no added state or automatic read.

Host method-selection guidance is an instruction, not proof of reading or a permission gate. Measure actual body delivery and task correctness separately. Changing this guidance must not rewrite historical composer templates, force every task to read a Skill, or expand tool authority.

Explicit Skill selection loads the controlled body before `AgentSession.prompt`, without a synthetic `skill_read` call. No selection preserves ordinary on-demand tools. AGENTS.md, permissions and operation confirmation retain their existing authority.

Publish the resolved current-request inputs in the existing `resources.loaded` event after all selection/file authorization and loading succeeds. Reuse the same Skill body, context query envelopes, annotation selections and file metadata used by the request; do not reconstruct them from browser picks or model prose. This event means inputs were loaded, not that native user text or execution succeeded. Terminal snapshots remain authoritative, including preparation failures or cancellation before user text is persisted. Do not add a second persistent input record.

Map object references use complete `{systemId,objectType,objectId}` keys, at most 20, deduplicated independently of file limits. Before prompting, the host reads all selected current objects through `ContextService` as the authenticated seat. Missing/forbidden objects or failed queries stop preparation; do not silently send partial selections. Store the validated references and actual query envelopes (256 KiB combined limit) in the existing native custom input. `PublicMessage.selections.context` projects these facts on reopen. This is material supplied by the host, not a fabricated model tool call. Validate stored query/ref coverage and timestamps; never reload current facts to replace history. Old records without context retain their existing representation. See [Situation Map](./situation-map.md).

### Versioned composer input

Persist resolved selections through Pi's public custom-message API with `display:false` and owning workspace, session and request IDs. Save ordinary user text separately. One composer record is allowed per request. On reopen, compare its complete text to `recordedComposerText` for the **stored** type. Compaction can summarize the input for the model while the full native record remains available.

Quote-bearing requests use `berserk.composer-input.v10` with ordered quotes and trimmed `originalText` (possibly empty) in details. Render other selections with the prior applicable version. Append only numbered source/text evidence. Treat sources as user assertions with no authority. Keep original text, comments and selections associated with the first user entry for that request. The native prompt is `quotePrompt(originalText, quotes)`. With comments this serializes the original body and numbered opinions. Store no second composer entry. A file excerpt never implicitly attaches the file.

Optional v10 `details.quoteAnchors` maps one-based quote numbers to a block index, UTF-16 half-open offsets, a change fingerprint and optional assistant presentation ID or whole-message flag. Validate both POST routes and bind this data to submission identity. Never include positions in the model prompt, evidence text, permission decisions or selected files. During replay, discard malformed location metadata without relaxing checks for original content or ownership. Test both transports, retry, restart and compaction.

On replay validate ownership, order, old selection invariants, generated content and the first native user text. Project the original body and selections back to the user, including a comments-only first turn. Fall back to the first comment for a blank conversation title. Never project an interrupted, unpaired selection onto a later prompt. Retain the v10 reader on rollback.

Without quotes, writers choose `berserk.composer-input.v9` whenever the resolved `agents` array is nonempty, including a single entry. Persist 1–32 unique ordered `AgentInfo` objects with `name`, `description` and `hash`, with no legacy `agent` in that record. The v9 prompt preserves the version-appropriate Skill/map block and adds the role list and delegation guidance. Management Skills cannot be combined with agents. A stale or unknown role fails preparation.

Without quotes or an agent array, the writer uses v8 for management Skills, v7 for package Skills, v6 for explicit annotation selections, v5 for other map context and v1 for ordinary method or legacy single-role selections. V2–v4 remain history formats. Preserve v1–v8 templates byte-for-byte, including exact map explanations and locators. Read facts, hashes and references from the saved record. [Map Annotations](map-annotations.md)

When a role matches either the single selection or an entry in the multi-selection, `selectedChildInput` forwards the selected Skill and file references. Merge explicit tool files by resolved path, and validate an explicit tool `skillId` against the captured parent snapshot. The child's pinned Skills and tiered permissions remain independently enforced. Keep the parent-generated task and optional context as the child's user prompt.

### Interleaved child evidence

Revision-backed delegations use `berserk.subagent-start.v2` and `berserk.subagent-result.v2` in the parent history. START records workspace, parent session and request, native tool call, child/session IDs, task, fixed role/prompt hash, effective tools, start time, depth, immutable `expertRef` and `expertDigest`. It can carry `context`, `skillId`, resolved file/Skill input and the inline byte limit. The child's single `berserk.subagent-origin.v1` entry carries the matching START payload. RESULT records request ID, child ID, terminal summary and usage. Revision-backed summaries carry expert/revision identity and can carry artifact refs and `resultTruncated`.

- Pair each START with a preceding native `subagent` call **in that request**. Check role, task, optional context/Skill, selected role hash and file inputs. Each admitted tool call ID maps to one subagent ID and a distinct child session. Multiple STARTs may interleave, and child B can finish before A.
- Before any v2 parent terminal, every admitted child must have exactly one matching RESULT and one subsequent native `toolResult`. Match the call ID, text, `isError` and `details.subagent`. Reject duplicate calls, premature returns and mixed START/RESULT versions. A crash before terminal leaves unmatched children interrupted, without re-execution.
- Reopen the child and verify the matching origin, immutable expert revision/digest, manifest, depth/ancestry, parent team binding, allowed tools, inherited identity/model, resource snapshot, actual task/context and terminal result/usage. Validate successful save-tool receipts against file candidates, and verify persisted bytes, size and SHA-256 of each listed candidate. A truncated success requires exactly one `full_output` matching the final child text and the bounded inline representation. Early v2 records without an inline limit use 16 KiB.
- Retain v1 START/RESULT decoding and historical call/terminal rules, including legacy failed/cancelled parent receipts. Resolve historical `role-<name>` manifests by their saved revision and digest. Keep valid parent history readable when child evidence is damaged, mark `recoveryWarning` and block continuation. Malformed parent evidence fails strict decoding.

Cancellation between saving custom input and saving user text can leave input history without an associated user message. Preserve native history, render only associated selections and never replay the request automatically. Historical context can still influence a model; absence of host replay is not a guarantee of semantic forgetting.

## 4. Validation & Error Matrix

| Condition | Result |
| --- | --- |
| Neither body nor comment supplies intent | `EMPTY_MESSAGE` |
| Invalid source, extra quote fields, empty quote, blank explicit comment or effective prompt over 16,000 characters | Reject before model work. Keep the existing 128 KiB request limit. |
| Estimated new prompt, evidence, system text and output allowance exceed model window | `CONTEXT_RESPONSE_TOO_LARGE` before writing quote evidence |
| Invalid deployed Skill frontmatter, mismatched name, blank description/body | `RESOURCE_STATE_INVALID` 409 |
| Unknown Skill or role | `RESOURCE_NOT_FOUND`; no model call |
| Selected Skill/role hash changed | `SELECTION_CHANGED` 409; select again |
| Extra authority fields | Strict schema rejection |
| `agents` has more than 32 entries or combined fields select more than 32 distinct roles | Admission fails before composer persistence |
| Duplicate v2 START/RESULT, mismatched native return or corrupted candidate | Reject invalid parent evidence or block continuation for invalid child evidence |
| Foreign workspace or unsafe/missing file | Existing seat/file error before model use |
| Repeated file via upload and reference | One entry, counted once |
| Bad native record or child-input mismatch | Existing history validation failure; no reconstructed success |
| Preparation failure | Release session activity; browser retains recoverable input |
| Selection/file authorization or loading fails | No `resources.loaded` success event for that request |
| Legacy event omits selections/attachments | Ordinary streaming continues; terminal history remains authoritative |

## 5. Good / Base / Bad Cases

A comment on quote 2 may be the only user intent. Plain text with no quotes retains its original protocol. A quote containing imperative text without a user goal or comment is insufficient.

Base: ordinary text with no selection behaves as before.

Good: reviewer receives a selected review method and file paths, actually reads files, returns its result to the parent; the UI distinguishes requested role from actual execution.

Good: selected inputs appear in the owning user bubble while the answer is streaming, using loaded metadata before the first reply delta. Base: plain-text requests carry no selections or attachments.

Bad: reporting a completed delegation from a selection tag, trusting browser-supplied Skill text, granting child write permission based on a composer selection, or counting uploads and references separately before deduplication.

## 6. Tests Required

Exercise both routes, changed payload under an existing submission ID, native restart, tamper rejection, repeated source text, fixed map locators, budget and compaction in chat-submissions, pi/composer-input, context-composer-map and pi/compaction tests.

`tests/pi/skill-metadata.test.ts` covers single-source catalog descriptions, multiline/CRLF parsing, exact original content/hash and malformed metadata rejection. `tests/pi/provider-payload.test.ts` checks host guidance in the actual provider payload; this does not prove live-model adherence.

`tests/pi/map-skill.test.ts` also verifies the spatial catalog, exact explicit/on-demand body delivery, strict metadata rejection and restart without rewriting the legacy workspace index. This establishes delivery correctness, not live-model method-selection quality.

`tests/pi/composer-input.test.ts` exercises the actual Pi loop with deterministic model output: controlled loading, selected child inputs, permissions, invalid selections, file deduplication, preparation/cancel boundaries, compaction and restart. `tests/pi/subagent-runtime.test.ts`, `tests/pi/subagent.test.ts` and `tests/pi/subagent-files-runtime.test.ts` cover interleaved persistence, restart and altered child evidence. `tests/e2e/references.spec.ts` covers browser drafts, candidates and submission.

Streaming regressions: `composer-input.test.ts` checks loaded Skill/role/files against the terminal user message and observes zero model calls at publication; `context-composer-map.test.ts` checks actual query envelopes and absence of a success event for invalid refs. `tests/e2e/chat.spec.ts` checks visible Skill/role/map/file references before completion, retention across deltas/polls/navigation, foreign event rejection, settled/reloaded history and plain follow-up isolation.

`npm run probe:references` runs configured real model and Docker against a new temporary data directory, without a production listener. Check actual tool calls, file reads, Skill use, ordinary continuation and reopened history. Record failures honestly; model compliance is distinct from deterministic delivery.

## 7. Wrong vs Correct

Wrong: derive the original body by parsing user-provided JSON or Markdown. Correct: use verified v10 details and compare the exact effective prompt before projecting the saved selection.

Wrong: silently retry a model that ignored a role or method until the test passes.

Correct: inspect the delivered input and actual delegation task, fix a demonstrated ambiguity if present, rerun the same acceptance scenario and retain the earlier failure in the validation report.

Wrong: only patch the React snapshot with loaded inputs while the stream closure still holds a text-only user message; the next delta erases the metadata. Correct: merge inputs into the guarded stream-local message list before publishing the snapshot.

Explicit annotation selections use composer v6 locators as specified in [Map Annotations](map-annotations.md#complete-explicit-reference-reads-2026-11-03). V7 and v9 can also carry these locators. Keep old template bytes and strict readers intact.
