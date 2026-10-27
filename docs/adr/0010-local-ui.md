# ADR-0010: A local-only dashboard that drives the CLI

- Status: accepted (2026-10-27)

## Decision

- `evolve ui` serves one self-contained HTML page and a small JSON API with `node:http` only (no framework, no CDN, no telemetry), bound to `127.0.0.1` with no host override.
- Reads go straight to the store/protocol packages. **Writes never reimplement logic**: each button maps to a fixed `evolve …` argv which the server spawns (`packages/ui/src/actions.ts`), so UI and CLI cannot diverge. Long jobs (reflect, forge, eval) run asynchronously with polling.
- Guard rails: Host allowlist (DNS rebinding), per-process token + local Origin + JSON content-type on every POST, strict CSP, display-layer redaction with the recorder's rules.
- Human decisions: `review`/`trust` are reachable only through a typed-name form with an explicit confirmation; the server rejects machine-like names; the CLI still enforces the ladder. Evaluations require a cost confirmation tied to the server-computed estimate.
- Multi-project: a project is any directory (auto-detected by walking up from the cwd, `--project`, or added in the UI and remembered in `~/.evolvekit/projects.json`). Onboarding (init, attach, detach) is the same reversible CLI.

## Consequences

Anything that can already run the CLI as you gains nothing from the UI, and nothing is exposed to the network. The estimate shown before an evaluation is deliberately rough and labelled so; real spend comes from the CLI output.
