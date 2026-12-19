# State Management

> How state is managed in this project.

---

## Overview

<!--
Document your project's state management conventions here.

Questions to answer:
- What state management solution do you use?
- How is local vs global state decided?
- How do you handle server state?
- What are the patterns for derived state?
-->

(To be filled by the team)

---

## State Categories

<!-- Local state, global state, server state, URL state -->

(To be filled by the team)

---

## When to Use Global State

<!-- Criteria for promoting state to global -->

(To be filled by the team)

---

## Server State

<!-- How server data is cached and synchronized -->

(To be filled by the team)

---

## Common Mistakes

<!-- State management mistakes your team has made -->

(To be filled by the team)

## Conversation references

- Scope. For chat or file preview selections read [Conversation References](../backend/conversation-references.md). The current draft owns quotes, attachments and map picks. Keep their existing storage and authorization boundaries.
- API. Use `quoteSource` only on visible business text within the active `data-quote-scope`. `setQuotes(owner, quotes, quoteAnchors)` updates ordered snapshots and positions together. Renumber on deletion. Resolve only in the active scope, verifying the rendered block and exact text. A live assistant presentation ID can survive the change to a persisted entry ID. Never search the conversation for a matching string when a position is missing. Reload authorized file previews before jumping and ignore stale responses. Keep history read-only and restore scroll on return. `hasIntent` includes nonblank comments. `hasSelections` also covers plain references so they cannot enter the text queue.
- State. Group presentation only, preserving original order for model numbering. Count one commented excerpt as one reference. Share the plain-item limit with files and map selections. Keep non-ready uploads actionable in one attachment list. Restore the exact submitted selection on rejection only when doing so will not overwrite newer input.
- Validation. Ignore selections crossing sources or containing controls. Preserve code whitespace. Cancel and Escape must not commit a provisional edit. A modal preview must host its own menu. When a narrow file drawer overlays chat, return access to the composer after quoting.
- Cases. Two excerpts with identical text may have independent comments. Plain unselected drafts still send normally. Never quote thinking, hidden metadata or historical attachments as part of a whole reply.
- Tests. In quote-references.spec.ts check mixed folding, full message and native mouse selection, zoom, switching, rejected submission, comment-only reload and narrow desktop hit testing. Retain the existing file and chat first-send navigation cases.
- Pitfall. Comparing the visible workspace after asynchronous creation can suppress a captured first send. Check the immutable selection for its captured owner and retain the new draft separately.
