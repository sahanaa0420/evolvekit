# ADR-0006: No LangChain (or agent-framework) dependency

- Status: accepted (2026-10-27)

## Decision

- The core depends only on: zod, ignore (and js-yaml for org files). SQLite is Node's built-in `node:sqlite` (ADR-0018).
- Model access goes through a 1-method `ModelProvider` interface.
- The CLI uses `node:util.parseArgs`.

## Rationale

- EvolveKit must outlive frameworks and models, and must be auditable for a privacy-sensitive tool.
- Framework abstractions (chains, memory) would leak into the protocol.
- Small dependency trees also keep hook cold-start cheap.

## Consequences

We write a small amount of glue ourselves, such as provider adapters later.
