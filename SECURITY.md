# Security policy

EvolveKit runs coding agents under policies, sandboxes and approvals, so security reports matter to us.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead: the repository's **Security** tab → **Report a vulnerability**. Include what you ran, what you expected the policy or sandbox to stop, and what got through. A minimal `org.yaml` and the command that escaped are ideal.

You will get an acknowledgement within a few days. Fixes ship with a regression test, and the reporter is credited unless they ask otherwise.

## Scope

In scope: the policy engine (`packages/policy`), the guard hook and approvals (`packages/org`), sandbox and isolation backends (bubblewrap, macOS Seatbelt), secret redaction in trajectories and traces, the local dashboard (`packages/ui`), and import of `.agentlearn` bundles.

## Known limits (not vulnerabilities)

These are documented design limits, listed in [`docs/orgs.md`](docs/orgs.md) and [`PROJECT_STATE.md`](PROJECT_STATE.md):

- Isolation is process-level (bubblewrap namespaces or Seatbelt), not a VM. `isolation: none` is visibly unsandboxed.
- The "human" approval check is a typed name, not authentication.
- Redaction is pattern-based.
- Branches collected from agents are untrusted code; review before merging.

A bypass of any of these beyond what the docs describe _is_ in scope.
