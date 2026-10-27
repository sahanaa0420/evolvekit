# ADR-0009: Portable bundles are untrusted on import

- Status: accepted (2026-10-27)

## Decision

- `evolve export` writes one JSON bundle (per-file sha256 + digest). `--audience self|team|public` filters by artifact `privacy` (default private, so default exports nothing private to `team|public`). Export **refuses** if any file contains secret-like content.
- `evolve import` verifies path allowlist, size limits, checksums, schema and digest; re-lints each skill locally; forces `candidate` / `untrusted` with `provenance.imported`, dropping evaluation ids and review state; skips same-name/different-content skills and duplicate lessons. An imported skill must be evaluated locally before reuse.
- Demonstrated: a tampered bundle is refused (`Checksum mismatch …`).

## Consequences

Trust never travels with a bundle. Teams share evidence-linked candidates, not authority.
