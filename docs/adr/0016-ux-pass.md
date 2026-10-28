# ADR-0016: A first-run-first dashboard (UX pass)

Status: accepted, 2026-10-29

## Context

`docs/ux-review.md` walked the dashboard as a brand-new user and found 14 frictions: an empty first screen, a typed absolute path, no obvious "do something" path, jargon ("org", "trace", "plateau"), approvals buried in one team's page with no notification, a "target reached" label next to an older proposal, high default budgets, leftover branches, mouse-only rows, no skip link, a sidebar that fills a phone screen.

## Decision

1. **Start here is the front door.** project (folder picker, one-click set up, or create a new git folder) → one of four starter teams built only from existing role templates (`STARTER_TEAMS`) → a task → a live run panel with the plain status, the spending bar, what the agent is doing, and approvals inline. It needs an explicit "I approve spending up to $X" box and passes `confirmCost` + `confirmedCapUsd` like every other start; nothing is run without it.
2. **A small design system in one stylesheet** (`ux.css`): light, dark and auto tokens, a type/spacing scale, a visible focus ring, AA text contrast (tested), one set of components for empty/loading/error states, toasts, tooltips and a real switch. No framework, no CDN, no build step: the assets are inlined into the page like before.
3. **Notifications and an approvals inbox** (`GET /api/inbox`, polled every 4 s): bell, sidebar count, page-title count, toast with a link. A card shows the waiting agent, its task, what it wants to run, why that class needs a human, and how long it has been held. Approve/Reject posts to the **same action endpoints as before**, still requiring a typed human name (the server's `assertHumanName` is unchanged and still refuses machine names), the "I decide this myself" confirmation, and a recorded `resolvedBy`.
4. **One switch for Verify · Curate · Evolve** per team (`vce-preview`, `vce-switch`): turning on shows the worst-case and typical extra cost first; turning off needs no confirmation. The three per-layer settings remain below, unchanged. Each layer is explained in plain words with the numbers from that team's own runs. A proposal records the score it was made at, and the UI says when it is outdated; the plateau text says "Goal reached / Getting better / Not enough data / Stuck" instead of "target reached" next to an older proposal.
5. **Lower defaults:** $1 per team, $0.25 per agent, 15 turns (was $5 / $1). The first-run page offers $0.05 / $0.10 / $0.25 limits.
6. **Clean-up of leftover branches** (`listOrgBranches`/`cleanOrgBranches`, `evolve org clean --branches`): merged branches by default, unmerged ones only with `--include-unmerged` and, in the UI, a confirmation; a checked-out or running agent's branch is never deleted.
7. **Errors say what to do:** `friendly()` maps the known failure shapes (git/Claude CLI missing, session expired, budget used up, confirmation needed, no sandbox available…) to a title, a sentence and next steps; the raw message stays visible.
8. **Responsive and keyboard-first:** off-canvas drawer below 900 px, scrolling tables, 40 px touch targets, skip link, a labelled live region, dialog semantics, focus trap and restore, keyboard-operable rows.

## Security and approvals are unchanged

The UI still binds 127.0.0.1 with a per-process token (the new `/api/fs/list` needs it too and lists folder **names** only; `/api/fs/new-project` creates a folder under a parent you picked and runs `git init` with one commit). No action became easier to trigger: starts still need the typed cost confirmation; approvals still need a human name and the checkbox; "Emergency stop" still needs its typed confirmation; deleting unmerged work needs `confirm`. The e2e suite asserts a machine name (`ui`) is refused and that `resolvedBy` carries the typed name.

## Consequences

- The first screen now tells a new user what to do; the product's old pages (Overview, Skills, Tests…) are unchanged apart from copy and chrome.
- The whole UI is one large HTML file plus two inlined assets; there is no component tests layer, so the behaviour is covered by e2e (Playwright) and by unit tests of the pure parts (`ux.js` functions evaluated in isolation, the CSS contrast, the served page).
- Known gaps are listed in `docs/ux-review.md` (Runs duplicates, timer re-render, wizard wording, no screen-reader pass).
