# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary:** GenAI research engineers and strong developers who work with coding agents (Claude Code, Codex) in
  their own repositories. They open the dashboard to see what EvolveKit recorded and learned, and to judge the
  evidence before a learned skill reaches their agents.
- **Also:** people evaluating EvolveKit (portfolio visitors, reviewers, demo audiences). The dashboard is a showcase
  as well as a tool: `npx evolvekit demo` opens it on a ready-made project with a real promoted skill.

## Product Purpose

EvolveKit records what coding agents do, mines their mistakes and the user's corrections into lessons, forges Agent
Skills from them, and installs a skill only after a pre-registered A/B test on real agent runs shows it helps. The
local dashboard (`evolve ui`) makes that loop visible and operable. Success: a visitor understands the loop and the
evidence within a minute; a user can review lessons, skills and test results, and run agent teams, without the CLI.

## Positioning

Learning that is proven before it is trusted. Other agent-memory tools save what an agent learns and use it at once;
EvolveKit treats each learned skill as a hypothesis and shows the statistics (pass rates per arm, effect size, 95%
interval, exact stratified p, guard tasks) that decided its fate.

## Operating Context

- Runs locally on 127.0.0.1, one or more projects, each with its own `.agentlearn/` store. Nothing leaves the
  machine.
- Two workspaces of equal standing:
  - **Learn:** sessions → lessons → skills → tests (evaluations and the gate's decision) → promotion and reuse.
  - **Teams:** governed agent orgs: teams, runs, approvals, traces, budgets, audit log.
- On the Start screen and in navigation, Learn leads and Teams sits second, fully working.
- Used on a laptop beside the terminal and the agent, in light and dark environments.

## Capabilities and Constraints

- Vanilla HTML/CSS/JS, no dependencies and no build step; served by `packages/ui/src/server.ts` (node:http), which
  inlines `assets/ux.css` and `assets/ux.js` into `assets/index.html`. No external requests (fonts, CDNs).
- Light and dark themes, both first-class.
- The Playwright e2e tests (`tests/e2e/*.e2e.ts`) and the HTTP API (`packages/ui/src/*`) are contracts: element ids,
  routes (`#/start`, `#/orgs`, `#/inbox`, `#/traces`, `#/skills`, `#/evaluations`, `#/trajectories`, …) and API
  shapes stay.
- Terminology: lesson, skill, candidate → validated → reviewed → trusted, gate/v3, PROMOTE / HOLD / REJECT, guard
  task, trial, arm, session, team (org), run, approval.

## Brand Commitments

- Name: EvolveKit; CLI `evolve`. Local-only and privacy-first ("secrets redacted") are product facts the UI states.
- The current visual look is not a commitment: the user called it childish and generic and asked for a premium,
  serious tool.

## Evidence on Hand

- Real evaluation B2 (Claude Code, haiku): baseline 0/18 → with skill 17/18, guards 12/12 vs 12/12, Δ 0.944 (95% CI
  0.677 to 0.990), exact stratified p = 8.9·10⁻⁹. Two other real runs held (no effect; harmful skill never promoted).
- Demo data: five recorded sessions replayed by `evolve demo`, plus the recorded B2 trials.
- No customers, testimonials, usage numbers or benchmarks beyond these exist; none may be invented.

## Product Principles

1. Evidence before trust: every status shown is backed by the numbers or events that produced it.
2. Honest by default: null results, holds and limits are shown as plainly as wins.
3. Local and private: the interface never implies data leaves the machine.
4. Operable without the CLI, explainable to a newcomer in one minute.

## Accessibility & Inclusion

Keyboard-operable throughout with visible focus; WCAG AA contrast in both themes; state never carried by colour
alone; respects `prefers-reduced-motion`; works at narrow widths.
