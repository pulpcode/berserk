# Chat result UI

## Scope and entry points

Foreground interactive experts have the native Pi tool `ui_render`, including experts without Bash or a resource query. Delegated agents, preprocessing, background jobs, authoring and isolated trials do not receive it. The existing startup warning for a residual `LAB_RESULT_UI_ENABLED` still applies. Ordinary conversation, plain-text resource requests and regular command output use their respective existing paths.

- `src/presentation/ui-catalog.ts` declares the model-visible schema, generates the tool description from component signatures and validates the card.
- `src/pi/ui-render-preview.ts` and `src/pi/ui-render-tool.ts` handle argument fragments, authorization and native receipts. `src/session/session-service.ts` connects them to Pi, the existing SSE stream and session snapshots.
- `src/web/useChat.ts`, `processGroups.ts` and `result-ui/UiRenderCard.tsx` position cards in the conversation and render the existing React/ECharts components. Markdown code fences, including historical `berserk-ui-v1`, render as ordinary code.

## Signatures and contracts

`ui_render({title?, root, components: [{id, type, props?, children?}]})` accepts a single leaf as root or a tree of up to 16 nodes. A `Stack` orders its children. Each node has one location in the tree. Resource leaves are `ResourceMetrics`, `ResourceBar` and `ResourceResultView` (one per card, with `section` set to `sources` or `details`). Dataset leaves are `ResultTable` and `ChartView`. Supported charts are bar, pie, line, radar and scatter.

| Source | What the model supplies | What the UI reads |
| --- | --- | --- |
| Task resource result | Resource leaf with an authorized `resultRef` | Fixed original resource result from an earlier successful call in the same session. Authorization is checked again on history reads and on opening or paging details. |
| Bash calculation | Dataset leaf with a `resultRef`, plus chart column IDs when needed | Previously validated Bash receipt in the same session and request. The card stores the reference and display options. An edit to the source file cannot change the saved result. |
| User values, demonstration, estimate or context summary | Inline values and `provenance: {sourceKind, source, scope?, method?}` | Normalized dataset and source label. Allowed kinds are `user_provided`, `demo`, `estimate` and `context_summary`. Numeric unknowns remain null. |

For inline observations, a source naming a selected attachment by filename or workspace path requires the Bash receipt. The same check runs for previews and final execution. A user can still visualize numbers supplied directly in chat or explicitly labeled demos and estimates.

The Bash receipt represents one complete UTF-8 JSON object with `format: "result-dataset.v1"`. The shared contract allows up to 48 KiB, 32 columns and 1,000 rows. Column IDs remain bounded identifiers. Row IDs are unique, nonblank short strings, including Chinese. Inline tables accept up to 200 rows and 16 columns. Inline radar charts without supplied axis limits disclose the per-axis scale derived from the plotted values. Receipt-backed radar charts require the original axis metadata.

## Event order, persistence and recovery

1. Pi emits native `toolcall_delta` updates. If a provider initially supplies only the content index, the host keeps the bounded prefix private until Pi supplies the tool name and call ID. A component can enter a preview when its JSON object has closed, its position is reachable from the known root, its props are valid and its source is authorized. A split number or escaped string cannot enter a card mid-value.
2. When the model selects the foreground display tool, one transient `assistant.updated.preparingResultUi` hint lets the browser download the lazy chart modules while arguments are still arriving. It contains no data and creates no visible node. The existing SSE connection delivers `ui.preview {sessionId, requestId, toolCallId, uiRender}` on changes. The artifact contains the currently valid leaves in reading order. A null artifact withdraws the preview. The browser associates it with the matching call and displays a generating state.
3. Pi executes the tool against the complete input. Successful native details contain `{uiRender, uiRenderDigest}`. The artifact has `schemaVersion: 1`, `root`, optional `title` and display-ordered `components`. The digest binds the original arguments, normalized result, recorded receipt text, session, request and tool call. Replays verify the text saved at execution so later wording changes preserve history. Successful `tool.completed.uiRender` finalizes the card in the same place. Snapshots project `PublicMessage.uiRender` from the paired native call and successful receipt.
4. A failed tool call remains in the process log with actionable field errors. The model can issue a corrected call in the same turn. An interrupted request subscription takes a versioned checkpoint. A running preview can survive recovery when present in that checkpoint. Failure, cancellation, provider retry or a checkpoint without that preview withdraws it. A legacy POST stream recovers from the session snapshot and withdraws uncommitted previews. A model that sends its arguments in one chunk may first display the whole card. Timing depends on the provider.

## Validation and error matrix

| Condition | Expected behavior |
| --- | --- |
| Closed chart, incomplete sibling table | Publish the chart after validation. Wait for the complete table. |
| Partial number, unknown root or unavailable reference | Withhold the affected leaf. |
| Invalid lengths or chart mapping, mixed inline and reference props, missing nodes, cycles or repeated IDs | Reject the final call with field paths. The model can correct the input. |
| An optional envelope field has an invalid value such as `title: null` | The native `prepareArguments` hook reports the field before Pi normalizes or coerces it. Single-shot and streamed calls use the same original arguments to verify a successful receipt. |
| Bash output is valid JSON declaring a dataset but contains an invalid field | Return dataset field errors and retain the execution log. |
| Bash output is ordinary text, contaminated, truncated, oversized or unparsable | Preserve ordinary command output. No dataset receipt is issued. |
| Missing, mismatched or altered successful native receipt | Omit the card from the snapshot. |
| A historical reference has lost access | Withhold protected rows and show the unavailable state. |
| SSE ends without a terminal frame | Reattach the admitted request and reconcile its versioned state. Legacy POST streams recover from the session snapshot. Both paths keep the original user submission. |

## Examples

A user supplies 12 and 8 and asks for a chart. A valid inline leaf is

```json
{"root":"orders","components":[{"id":"orders","type":"ChartView","props":{"kind":"bar","labels":["甲班","乙班"],"series":[{"name":"工单","unit":"件","values":[12,8]}],"provenance":{"sourceKind":"user_provided","source":"用户本轮消息"}}}]}
```

For an uploaded CSV the Bash receipt supplies the values. Copying those rows into inline chart props discards the fixed source. Pass the receipt's `resultRef`, `kind`, `x` and `y` to the chart instead. For a text-only resource list the assistant gives the names, quantities, status and limits in its ordinary answer. After visualizing a resource result, the prose supplies independent conclusions and scope. Preserve the distinction between related and assigned resources and between unknown and zero.

## Tests and observations

- `tests/pi/result-dataset.test.ts` exercises both Pi adapters on the wire. The resource, annotation and spatial schemas expose top-level properties and discriminators and resolve local references. Each execution still validates its strict operation variant. `tests/pi/provider-payload.test.ts` checks the published model guidance.
- `tests/pi/ui-render-preview.test.ts`, `tests/ui-render-catalog.test.ts` and `tests/pi/ui-render.test.ts` cover fragmentation, sources, graph and chart validation, same-turn correction, integrity and restart. `tests/pi/result-dataset.test.ts` covers the native Bash receipt, corrections and foreground eligibility.
- `tests/e2e/result-ui.spec.ts` holds one call open inside `12` and again after the chart. Check the bar values, subsequent table, same DOM card on completion, cancellation, reconnect, retry and restart. `tests/e2e/result-dataset.spec.ts` checks the five charts and source edits. `tests/e2e/resource-result-details.spec.ts` checks source authorization, keyboard paging and narrow desktop layout.
- For real providers record each use case's first-call validity, recovery attempts, committed components and relative order of preview, tool completion and terminal event. Keep these measurements separate from a deterministic provider or a Docker test double.

## Architecture boundary and evolution triggers

`ui_render` covers general presentation independently of Docker. File calculations continue to use the foreground Bash stdout receipt and Pi's native tool result. Use an existing authorized business result for authoritative data and inline values for explicitly sourced user or illustrative data. Reassess a dedicated dataset submission channel if repeated real-provider runs lose required data through stdout contamination, truncation or serialization failures, or if an authoritative source needs to publish fixed datasets without Bash. Record the observed failures separately from corrected component-argument errors.
