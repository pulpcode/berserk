# Frontend Development Guidelines

> Best practices for frontend development in this project.

---

## Overview

This directory contains guidelines for frontend development. Fill in each file with your project's specific conventions.

---

## Target Platform

This product targets desktop browsers only (user decision, 2026-10-13). Do not add mobile-specific design, code, refactors or acceptance work unless explicitly requested. Desktop window resizing, split panes and narrow map panels remain in scope. This decision supersedes earlier phone-specific requirements in specs and generic UI skills; do not opportunistically remove existing compatibility code.

## Pre-Development and Quality Check

Read [Chat Result UI](./chat-result-ui.md) for streamed presentation blocks, authorized tool results, chart inputs, and history rendering.

Read [R4 Connectors and Remote MCP](../backend/connectors-r4.md) for fixed legacy business mappings, personal credentials, remote protocol/network admission, original confirmation/history and desktop connection selection.
Read [Conversation Work Activity](../backend/work-activity.md) for the collapsible work panel, verified business facts, semantic interpretations, navigation authorization and memory-only analysis.

Read [Next Input Suggestions](../backend/prompt-suggestions.md) for independent prediction, native placeholder display, input hiding/empty restoration, keyboard ownership and login-scoped preferences.

Read [R3A Conversational Authoring](../backend/authoring-r3a.md) for request-scoped administrator methods, original chat confirmation, atomic draft receipts and manual-entry compatibility.

Read [R3 Skill Packages](../backend/capabilities-r3.md) for full package identity, import, independent Skill publication, scanner reports, scoped runtime loading and compatibility.

Read [R2 Expert Management](../backend/capabilities-r2.md) for drafts, isolated trials, publication, ordinary lifecycle and scoped defaults; R1 immutable history remains valid.

Read [R1 Expert Capabilities](../backend/capabilities.md) for immutable expert bindings, professional catalogs, persistent session creation intents, current-state guards and explicit legacy migration.

Read [Simulation Command Integration](../backend/commands.md) for control-seat grants, document soft workflow, native confirmation, external reception and command history.

Read [Scenario Director and Business Clock](../backend/scenario-director.md) for the independent director page, authenticated entry, forbidden business seats and explicit scene/real-time labels.

Read [Continuous Background Analysis](../backend/continuous-analysis.md) for task current/history views, fixed-version private discussions, recipient-only records and epoch configuration controls.

Read [Task Resource Experience](../backend/task-resource-experience.md) for explicit reference chips, declaration editing, controlled imports and authorized result cards. Read [Model Thinking](../backend/model-thinking.md) for settings compatibility and effective runtime modes.

Read [Professional Map Symbols](./map-symbols.md) for controlled fire/rescue glyphs, single-map on-demand tools, retained draw buffers and source refresh isolation.

Read [Foreground Spatial Analysis](../backend/spatial-analysis.md) for bounded calculations, native result evidence, exact-result saves and independent analysis map layers.

Read [Conversation Map Annotations](../backend/map-annotations.md) for annotation layer groups, independent editing, fixed version references and save-conflict behavior.

Read [Situation Map and Mock Controls](../backend/situation-map.md) for shared map entries, evidence links, object drafts, tile failures and simulation permissions.

Read [Unified Workbench and Work Overview](../backend/workbench.md) for explicit inbox handling, cross-seat summary authorization, migrations and navigation.

Read [Seat Responsibilities and Supplementary Delivery](../backend/seat-delivery.md) for integrated schema v7/v8, central duties, fixed delivery, overall-seat review and supplementary receipts.

Read [Information-to-Task Contract](../backend/task-information.md) for task information views, retained conflict drafts, human source creation with optional model suggestions, creation receipts and fixed task/event/job continuation.

Read [Multi-source Context Queries](../backend/context-analysis.md) for the implemented capability-validation contracts, task context, query evidence and fixed scope checks.

Read [Information Processing and Seat Delivery](../backend/background-execution.md) for source authentication, durable queue, per-source grants, inbox and information center boundaries.

Read [Task and Seat Access](../backend/task-access.md) for formal login, task scope, authentication-aware clients and provisioning.

Read [Harness Lab Contract](./harness-lab.md) for W01-1 / W01-2 / W01-3 implementation. Run the checks listed there. Existing placeholder documents below are not established conventions.

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Harness Lab Contract](./harness-lab.md) | Implemented conversation/workspace API, state, persistence and verification contracts | Implemented scope |
| [Directory Structure](./directory-structure.md) | Module organization and file layout | To fill |
| [Component Guidelines](./component-guidelines.md) | Component patterns, props, composition | To fill |
| [Hook Guidelines](./hook-guidelines.md) | Custom hooks, data fetching patterns | To fill |
| [State Management](./state-management.md) | Local state, global state, server state | To fill |
| [Quality Guidelines](./quality-guidelines.md) | Code standards, forbidden patterns | To fill |
| [Type Safety](./type-safety.md) | Type patterns, validation | To fill |

---

## How to Fill These Guidelines

For each guideline file:

1. Document your project's **actual conventions** (not ideals)
2. Include **code examples** from your codebase
3. List **forbidden patterns** and why
4. Add **common mistakes** your team has made

The goal is to help AI assistants and new team members understand how YOUR project works.

---

**Language**: All documentation should be written in **English**.

Read [Director Unification](../backend/director-unification.md) for the sole `/director` page, mutually exclusive free-debug runs, source consolidation and historical policy permissions.

Read [Desktop Voice Input (ASR)](../backend/voice-input.md) for tiered microphone visibility, secure-context notices, 16kHz mono WAV capture, cursor insertion without auto-send and administrator ASR settings inside Model Management.

Managed Browser (R3, desktop only): `SituationWorkspace` shares the right split pane between Situation Map and `ManagedBrowserPanel` via a tab switcher, and supports single-stream independent popout (`/managed-browser-popout`, `ManagedBrowserPopoutHost`) with popup-blocked fallback and dock-back. Switching tabs, collapsing, popping out, docking, or disconnecting never alters `controlOwner` or `privacyPaused`. Input during human takeover routes pointer/wheel/key events over the single active WebSocket (`useManagedBrowser`) with a hidden `imeProxy` for Chinese IME/paste, and surfaces `<iframe src="*.pdf">` blank-view notices and explicit PD-3 download quarantine actions (hiding workspace save during privacy lock).

- Show the right-pane tab bar only while both the map and the browser are open inline. Collapsing or detaching either pane reveals the remaining one. Restore its active toolbar state and subscribe only when the inline browser is visible.
- Both browser windows show the server's read-only `status.network` summary under 更多操作 → 网络访问. Keep policy lists server-side. Allow editing and retrying failed addresses. Coalesce network notices and clear them on `network_reset` without dropping unrelated download or privacy notices.
- Keep the address bar above the viewport and ownership controls below it. Staged downloads belong in the downloads popover so the remote viewport doesn't resize on each file. Confirm session destruction separately from collapsing the view.
- Enter on the canvas routes keyboard input to the remote page. Shift+Escape returns focus to the address bar. Preserve remote Tab and Escape. Cancel the canvas mousedown default so focus stays on the IME proxy.
- Navigation advances `controlEpoch`. For the same browser instance, a delayed HTTP navigation response must not overwrite an equal or newer WebSocket snapshot. An embedded PDF can finish staging before the response arrives. Cover this order in `apps/axon/tests/e2e/managed-browser.spec.ts`.
