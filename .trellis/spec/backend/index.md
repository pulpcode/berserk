# Backend Development Guidelines

> Best practices for backend development in this project.

---

## Overview

This directory contains guidelines for backend development. Fill in each file with your project's specific conventions.

---

## Pre-Development and Quality Check

Read the [Axon Deployment Standard](../../../docs/deployment/standard.md) before deploying, rolling back, or cleaning up server releases.

Read [R4 Connectors and Remote MCP](../backend/connectors-r4.md) for fixed legacy business mappings, personal credentials, remote protocol/network admission, original confirmation/history and desktop connection selection.
Read [Conversation Work Activity](./work-activity.md) for the read-only work panel, independent semantic analysis, original receipt evidence and per-identity conversation caches.

Read [Next Input Suggestions](./prompt-suggestions.md) for the scoped prediction endpoint, captured model completion, source freshness, cancellation and unchanged native history.

Read [R3A Conversational Authoring](../backend/authoring-r3a.md) for request-scoped administrator methods, original chat confirmation, atomic draft receipts and manual-entry compatibility.

Read [R3 Skill Packages](../backend/capabilities-r3.md) for full package identity, import, independent Skill publication, scanner reports, scoped runtime loading and compatibility.

Read [R2 Expert Management](../backend/capabilities-r2.md) for drafts, isolated trials, publication, ordinary lifecycle and scoped defaults; R1 immutable history remains valid.

Read [R1 Expert Capabilities](./capabilities.md) for immutable expert bindings, professional catalogs, persistent session creation intents, current-state guards and explicit legacy migration.

Read [Simulation Command Integration](./commands.md) for control-seat grants, document soft workflow, native confirmation, external reception and command history.

Read [Scenario Run Isolation](./scenario-run-isolation.md) for trusted source lineage, ending gates, continuous partitions and the deferred unsourced task-creation boundary.

Read [Scenario Director and Business Clock](./scenario-director.md) for dedicated director authorization, scene instances, manual time, resource v4 and replay recovery.

Read [Continuous Background Analysis](./continuous-analysis.md) for stream epochs, native continuation, task revision inputs, composite authorization, exact published evidence and recovery.

Read [Task Resource Semantics](./task-resources.md) for optional resource declarations, controlled entity association, source compatibility and publication privacy. Read [Task Resource Queries](./task-resource-query.md) for batch 2 read-only discovery, independent task relationships, native results and spatial/statistical use. Read [Task Resource Experience](./task-resource-experience.md) for explicit references, resource editing, result cards and batch 3 Skills; [Model Thinking](./model-thinking.md) covers platform/model administration, schema compatibility, shared Pi protocol/reasoning resolution and request instruction boundaries. Live-model evaluations remain separate.

Read [Professional Symbol Contract](./map-symbols.md) for annotation symbol/role fields, shared geometry validation and compatibility.

Read [Foreground Spatial Analysis](./spatial-analysis.md) for bounded calculations, native result evidence, exact-result saves and independent analysis map layers.

Read [Agent Scenario Validation](./agent-scenario-validation.md) for isolated live end-to-end probes, exact synthetic confirmations, evidence retention and semantic review boundaries.

Read [Conversation Map Annotations](./map-annotations.md) for session-owned drafts, fixed references, publications, task-current selection and minimal model context.

Read [Situation Map and Mock Controls](./situation-map.md) for spatial queries, object references, online tiles and isolated simulation controls.

Read [Unified Workbench and Work Overview](./workbench.md) for explicit inbox handling, cross-seat summary authorization, migrations and navigation.

Read [Seat Responsibilities and Supplementary Delivery](../backend/seat-delivery.md) for integrated schema v7/v8, central duties, fixed delivery, overall-seat review and supplementary receipts.

Read [Information-to-Task Contract](./task-information.md) for schema v4, task judgments, human task creation, permission-filtered associations and task-based continuation.

Read [Multi-source Context Queries](../backend/context-analysis.md) for the implemented capability-validation contracts, task context, query evidence and fixed scope checks.

Read [Information Processing and Seat Delivery](../backend/background-execution.md) for source authentication, durable queue, per-source grants, inbox and information center boundaries.

Read [Task and Seat Access](../backend/task-access.md) for formal login, task scope, authentication-aware clients and provisioning.

Read [Harness Lab Contract](./harness-lab.md) for conversation, workspace, compaction and subagent implementation. Also read [File and Execution Contract](./files-execution.md) for W01-5 files, upload and sandbox work. Read [Web Interaction Contract](./hitl.md) for W01-6 AskUser, operation confirmation and Bash rules. Read [Task Handoff Contract](./task-handoff.md) for W01-8 test seats, SQLite state and fixed-file handoff. Run the checks listed there. Existing placeholder documents below are not established conventions.

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Harness Lab Contract](./harness-lab.md) | Implemented conversation/workspace API, state, persistence and verification contracts | Implemented scope |
| [File and Execution Contract](./files-execution.md) | Seat files, upload/download, public Pi tools and request container boundaries | Implemented; physical acceptance tracked per task |
| [Web Interaction Contract](./hitl.md) | AskUser, operation gates, native history and Bash policy | Implemented scope |
| [Task Handoff Contract](./task-handoff.md) | Two scoped test seats, business transitions, exact confirmation and fixed files | Implemented scope |
| [Conversation References Contract](./conversation-references.md) | Explicit Skill inputs, selected child roles, file deduplication and native history | Implemented scope |
| [Directory Structure](./directory-structure.md) | Module organization and file layout | To fill |
| [Database Guidelines](./database-guidelines.md) | ORM patterns, queries, migrations | To fill |
| [Error Handling](./error-handling.md) | Error types, handling strategies | To fill |
| [Quality Guidelines](./quality-guidelines.md) | Code standards, forbidden patterns | To fill |
| [Logging Guidelines](./logging-guidelines.md) | Structured logging, log levels | To fill |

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

Read [Director Unification](./director-unification.md) for the sole `/director` page, mutually exclusive free-debug runs, source consolidation and historical policy permissions.

Read [Desktop Voice Input (ASR)](./voice-input.md) for independent `speech-settings.json` administration, scoped `audio/wav` transcription proxying, silent-WAV probes, zero-disk-write audio handling and browser secure-context visibility rules.
