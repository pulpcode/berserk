# Professional map symbols and on-demand plotting

## 1. Scope / Trigger

Read when changing the single-map plotting tools, `web/map-symbols`, annotation rendering or professional symbol forms. The product targets desktop browsers, including narrow split panes. Real GPS/AIS feeds and mobile layouts are outside this feature.

## 2. Signatures

- `contracts/map-symbols.ts`: `MAP_SYMBOLS`, `getMapSymbol(id)`, `MAP_SYMBOL_ICON_SIZE` are the shared controlled catalog.
- `web/map-symbols/index.ts`: `symbolAssetUrl(id)`, `symbolImageId(id)`, `resolveMapSymbol(style)` and `ensureMapSymbols(map): Promise<string[]>` (failed IDs).
- `AnnotationMapEdit.paused` controls interaction suspension without discarding TerraDraw's unfinished geometry. `TerraDraw` must configure `idStrategy` accepting `/^[A-Za-z0-9_.:-]{1,128}$/` (matching backend `id()`) rather than TerraDraw's default UUIDv4 check so Agent-authored or imported short object IDs remain selectable on the canvas. The annotation runtime owns editor interaction; `SituationView` remains the independent source-query owner.
- `annotations/StructuredInputs.tsx`: `PointCoordinateInputs`, `AttributeRowsEditor` and `IsoDateTimeField` provide structured coordinate, typed key-value and timezone-offset ISO inputs synchronized with raw JSON / ISO text fields.
- `annotations/ConfirmDialog.tsx` and `annotations/VersionDiffList.tsx`: non-blocking `<dialog>` confirmation inside `.annotation-workspace` (while synchronous `beforeunload`, `axon:before-route-pop` and external route leave guards retain `window.confirm`) and human-readable localized version comparison diffs.
- `annotations/rotation-handle.ts`: retained local pointer control; `FeatureEditor` exposes a guarded imperative heading setter into its existing form state.
- Backend fields and strict validation are specified in [Map annotations](../backend/map-annotations.md).

## 3. Contracts

There is one retained MapLibre map. `标绘工具` is a local disclosure, initially closed; opening or closing it does not create a session, document, revision, publication or task-current choice. Closing pauses active editing and retains target, form and unfinished draw state; reopening must not automatically capture clicks. A deliberate resume continues the same operation. Hiding the target pauses interaction without discarding vertices. True identity/task/session/document changes retain existing dirty-data and late-response protections.

Entry context distinguishes global read-only situation, task-current read-only plans, and writable conversation drafts. Global entry selects an existing task; task entry returns to its existing task home to select a conversation. These hints/navigation never create a session or draft. Navigation from an in-map entry retains the dirty-input confirmation, including when a refresh failure temporarily removes writable context.

The dock renders as a centered floating 48 px bar (rounded frosted glass surface above the map canvas, leaving bottom-right zoom/compass, basemap switcher and credits unobstructed) offering an inline first-layer form, a drawing-target selector, labeled geometry tools, “标号库” (showing the armed symbol thumbnail/name when armed) and “更多” for coordinate entry. Layer creation uses the same action and receipt reconciliation as the layer tree. Only a confirmed creation selects the new layer. Active drawing hints, resume controls, multi-vertex “完成几何调整” and exit buttons render in a floating `.annotation-draw-hud` pill 8 px above the dock so the dock maintains a constant single 48 px row at ≥ 762 px map width. Controls wrap in narrower desktop panes. For `line` and `polygon` features in `select` mode, vertex/midpoint drags update pending geometry via `change` without auto-exiting on the first `finish` event; explicit “完成几何调整” (or `Enter` outside inputs) commits the geometry back into the active `FeatureEditor` while preserving unsaved form fields.

Opening the professional catalog enables search by name, alias, category and standard number, with category filter chips, session-local recent picks and hover description previews. Selecting a symbol arms repeated placement on the captured target. Other symbols remain selectable before the first map click. Each map click creates a fresh local object and temporarily hides the catalog. Each explicit save uses its own object ID and edit basis. The catalog restores its selection, search and scroll position for the next point. Canceling the new object or choosing “结束放置” returns the map to browsing. An armed symbol with no geometry is clean. Hidden targets, inactive tools, revoked write access and pending receipts suspend map input. A geometry gesture owns its final click even when TerraDraw opens the new form before MapLibre completes hit testing. Property-editor symbol replacement edits the current form.

Object forms prioritize a compact symbol row with an adjacent replacement control, name, information role, applicable heading and an inline “在图上拖动位置 / 在图上调整顶点” trigger that preserves unsaved form edits. Upright symbols omit the heading input. Replacement is a local disclosure that never dirties the form by itself; choosing a symbol updates the same preview, closes the catalog and returns focus to the replacement button. Typing or pressing Enter in catalog search never dirties or submits the object form. One “更多属性” section contains size, applicable styles, label, layer and note; coordinates (paired WGS84 lng/lat inputs + raw JSON, defaulting to the framed viewport center and skipping `MapCanvas`'s synthetic `[0, 0]` initial camera) and business JSON (typed key-value rows defaulting to ASCII `attr_*` keys + raw JSON, retaining draft rows across transiently empty keys) are nested disclosures. Explicit coordinate-add keeps both the extra-properties and coordinate sections open. Only display styles used by the current geometry/symbol; professional symbol color means label color, never glyph recoloring. Hidden legacy style values, notes and business attributes remain intact on save. Scroll the field body independently from save/cancel so narrow desktop docks retain reachable actions and last fields. Existing form previews, validation and dirty guards remain intact.

Existing-object forms compare current inputs with their initial display and the captured layer and geometry. The map preview and form share the resulting dirty state. Invalid coordinate or attribute JSON counts as local input. Restoring the original values clears the marker. Completed new geometry stays dirty until saved or canceled. Existing-object saves apply only changes to the original raw feature. Display defaults must not materialize absent saved fields on rename or unrelated edits. Dynamic business-key reads use own properties; writes retain keys for ordinary service validation rather than treating inherited object methods as data or silently dropping forbidden keys. Clearing heading and deleting an attribute remain different from leaving them untouched.

Unsaved inputs remain local and carry a short Agent-readability notice. Ordinary chat remains available; object/layer/version/source reference actions that can leave the map require saving or canceling local changes first. Saved-version refreshes retain the form, preview, focus and camera. Refresh loading/failure disables saving and merging, not unrelated local typing; readonly changes retain a reachable explicit cancel. Existing unfinished TerraDraw edits remain the same runtime input and become paused while loading or non-writable; removing `annotations.edit` for transient `ready=false` would stop the runtime and discard its vertices. An unknown save freezes the submitted form until the original receipt is resolved.

Opening “版本与发布” temporarily hides the object card and rotation handle, moves keyboard focus into the version panel, and keeps the same form mounted. “返回对象编辑”, Close and Escape restore the edited field and local input. Switching these views is a read-only navigation action.

Object conflict review is an on-demand part of the existing floating card, with original/local/latest values and no default overwrite choice. New revisions reset choices; canceling review keeps the local form. The existing scroll body contains comparisons, while save/cancel remain reachable. While a known CAS conflict has its complete review visible, suppress the duplicate generic recovery banner; unresolved receipts and unavailable review retain their recovery entry. No background merge save, server lock or cross-tab unsaved-input store is added.

Source refresh does not mutate annotation revisions, clear form input or move the camera. Inspecting a source does not change the captured edit destination. Save, publish and adopt remain separate existing service operations; adopted plans do not become observations. New ordinary annotations default to `plan`; legacy missing roles remain unspecified. Copied source geometry is a snapshot, not a tracking binding.

Map display groups visible saved point annotations only when both coordinates match exactly. A group shows one original glyph and a count button. Picking either exposes each original group, layer and object ID. Keyboard selection works across drafts and fixed references. Hidden layers, local previews, failed-save buffers, text anchors, lines, polygons and source data stay outside this count. Recompute on visibility and geometry changes.

A confirmed receipt supplies the status message for saving, importing, publishing, adopting or changing baseline. Draft revision labels come from the receipt. Refresh failure remains a separate alert while the map retains its last readable version. An unconfirmed write retains its local input and original action ID for querying.

Professional point images use MapLibre symbol layers with overlap enabled, with group/layer/object hit identity. HTML labels stay screen-upright and run rAF-throttled greedy priority declutter (`situation/label-declutter.ts`) across both source and annotation labels so overlapping lower-priority labels collapse to compact indicators and expand on hover, keyboard focus, or selection without blocking member selection or drawing clicks. The symbol's intrinsic orientation and explicit true-north `heading` are distinct: omitted heading preserves source orientation; east-facing artwork with heading 0 renders at -90 degrees. Upright signs reject a heading at the service boundary. `iconSize` is 20–64 CSS px, default 32; legacy `size` remains the radius of a generic point. Line arrows are derived display, never extra persisted polygon geometry.

A direction-capable professional point exposes a rotation handle only while its writable property form and target/preview are visible and no geometry edit or save/receipt is pending. The numerical heading field remains the precise keyboard alternative. Both controls update the same local form; pressing without moving must not materialize an omitted heading. Rotation changes neither coordinates nor camera, and persists only through explicit save. Cancel keeps the saved heading.

The handle is owned independently of business-layer redraws and retains its pointer capture across preview updates. Object identity, visibility, permissions and pending state fence callbacks. Pointer release/cancel/lost capture, window blur, hidden editing and runtime destruction release capture and restore only previously enabled map handlers. Hidden tools never begin capturing on reopen.

For the current `icon-rotation-alignment: map` / `icon-pitch-alignment: viewport` renderer, use the projected local east tangent at the symbol anchor as the screen rotation baseline (the installed MapLibre symbol shader uses that tangent). Apply the explicit heading or intrinsic heading to this baseline. Do not derive arbitrary ground bearings from `unproject(pointer)` or use only `screenAngle + mapBearing` on tilted views. Keep existing glyph rendering rules unchanged.

Bundle only controlled SVGs. `provenance.json` distinguishes original vector paths, vector transcriptions of source bitmaps and project extensions. Standard shapes/colors are independent of status. Images are registered once per map at 128 px / pixelRatio 4; basemap ownership excludes these business images. Failure gets a neutral question mark and visible notice. Do not infer a fire engine subtype from a source resource's quantity/name.

Successful saves of new or existing objects preserve center, zoom, bearing and pitch. Initial document framing and deliberate locate actions remain available. Changing panel layout resizes the existing canvas and preserves camera state. The professional catalog opens to the right on wide maps and above the bottom toolbar at narrower desktop widths. While the object form is visible, the retained map fills the complete available width and height and the same editor nodes form a right-top floating card. The card shrinks to its content, expands for disclosures, and caps its height below the map toolbar and above basemap/attribution controls. A regular div around the fieldset owns scrolling at that limit; the fieldset only retains disabled/form semantics, because its anonymous content box is not a reliable flex scroll container. Keep the outer form non-scrollable (`overflow: clip` in this implementation), so focusing low fields cannot move it and displace its footer. The header and save/cancel stay reachable. Card exterior space never intercepts map gestures, including narrow or short desktop panes. Do not remount the map/form, move the camera automatically or persist panel dimensions for this layout. Actual SVG source records and approved sample are the visual authority; historical dual-mode mockups are not.

## 4. Validation & Error Matrix

| Condition | Behavior |
| --- | --- |
| Open/close tools with no writable session | Read-only explanation; no implicit create/write |
| Select catalog symbol / replace property symbol | Arm continuous placement on the target / update the open form |
| Await next point / finish new geometry | Clean selection / dirty local object |
| Read versions during an edit | Operable version panel, retained inputs, focus returns to the field |
| Multiple visible saved points at identical coordinates | One glyph and count, full member identities on click or keyboard selection |
| Rotate direction-capable point | Same local heading; no coordinate/camera/write change until save |
| Pointer cancel/lost capture or edit hidden | Release capture, restore prior gesture state |
| Fixed-upright / ordinary / read-only point | No rotation handle |
| Save new or existing object | Preserve center, zoom, bearing and pitch |
| Narrow desktop property panel | Independently scrollable fields and reachable save/cancel |
| Collapse with unfinished geometry | Pause and retain; explicit resume |
| Source refresh during form/draw | Only source layer/data updates |
| Source/reference selected during editing | Read-only detail; retain captured form/target |
| Asset decode failure | Neutral selectable fallback plus notice |
| Unknown symbol or invalid role/size/heading | Service rejects entire operation; preserve local input |
| Save conflict/uncertain receipt | Existing CAS/receipt handling; no silent retry or discard |
| Hidden draft / pending preview | Independent visibility; no automatic task-current adoption |

## 5. Good / Base / Bad Cases

- Good: place an extended rescue boat as a plan; inspect a source, collapse/resume tools, save, publish, explicitly adopt. Source quantities and geometry are unchanged.
- Base: an old circle/square/triangle without role reads and renders with original size and unspecified information nature.
- Bad: collapsing calls `draw.stop()` and clears unfinished vertices; opening creates a draft; publishing implies vehicle arrival; rendering paints all standard red symbols green based on status.

## 6. Tests Required

- Catalog/provenance/asset completeness; source kind and shape distinction for the three boat types; source-relative direction conversion and legacy fallback.
- Rotation: actual mouse drags, 0/90/359 and wraparound, omitted-heading press without movement, reverse numeric synchronization, saved/canceled headings, stable handle identity, pointer cleanup and gesture restoration, hidden/read-only/fixed-upright guards, projected glyph pixels versus handle on rotated/tilted maps.
- Continuous placement in a desktop split pane: switch before landing, explicitly save two of one symbol and one of another, retain the catalog, verify three distinct IDs and three writes, then cancel or end and click to browse.
- Service/Pi roundtrips and atomic rejection (see backend spec).
- Browser tests: same-map identity/camera, no writes on disclosure, unfinished draw retention/resume, retained form on source inspection/refresh, independent preview visibility, explicit save/publish/adopt, entry navigation without writes, direct symbol placement versus property replacement, camera preservation on new/existing save, content-sized floating editor, complete map dimensions, exterior pointer access, reachable narrow/short desktop form footer, visible pixels and overlap selection.
- Run typecheck, lint, build and affected annotation/situation/basemap tests with local tile fixtures. Do not equate mocked source updates with production GPS integration.

## 7. Wrong vs Correct

Wrong: merge source and annotation objects by display name, recolor standard glyphs to represent status, or rebuild the map when toggling tools.

Correct: keep full source reference identity and annotation group/layer/object identity, render the controlled glyph unchanged, label information nature separately, and resize/suspend the existing runtime.

## Source situation points

`web/situation/source-symbols.ts` maps explicit `resource.vehicle.type` to existing water-tanker, foam, rescue and communications glyphs. A generic ladder declaration does not choose between aerial-ladder and platform subtypes. Generic vehicle/site/hydrant/resource SVGs are application pictograms outside the persisted professional catalog. Names, counts and inferred building roles never choose a professional subtype.

Source and annotation rendering share `registerSymbolImage` (existing rasterization, halo and neutral failure image) and the per-map professional registry. Source glyphs use fixed artwork orientation without inventing a heading; selected/unconfirmed position halos remain separate from the artwork's colors. All original reference identities, geometry, paths and source data remain unchanged.

Coincident source points render one representative glyph. Multiple coincident vehicles default to a generic fleet glyph; selecting a member displays its declared subtype. Existing coincident labels keep every member selectable; low-zoom counts are compact. Do not displace reported coordinates to separate glyphs. Include the source symbol layer in map picking; when saved annotations and visible source features overlap at a click point, surface both in partitioned `OverlapPicker` sections (`地图标注` and `来源态势 · 只读`) rather than hiding co-located source objects. `LayerTreeRow` must remain the direct `.annotation-tree-row` child of `.annotation-layer-group` / `.source-tree` so eye-column alignment and direct-child selectors stay intact; layer rename is inline and isolate mode snapshots prior layer/source visibility for one-click restore. In narrow desktop map panes (`< 860 px`), left (`图层与对象`) and right (`专业标号库` / `对象编辑` / `标注对象操作` / `OverlapPicker`) floating panels are mutually exclusive while retaining unsaved form state. Loading retains the circle fallback; decoded asset failures get a neutral selectable question mark and a short exception notice.
