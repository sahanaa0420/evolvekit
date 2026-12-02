# Contributing

Thanks for helping. EvolveKit is a TypeScript pnpm monorepo; Node ≥ 20.10.

## Setup

```bash
git clone https://github.com/sahanaa0420/humus-gent && cd humus-gent
pnpm install
pnpm build && pnpm lint && pnpm typecheck && pnpm test   # all must pass before a PR
pnpm test:e2e     # optional: needs `npx playwright install chromium`
```

`node packages/cli/dist/bin.js` is the CLI (`pnpm evolve …`). `pnpm link --global` inside `packages/cli` puts `evolve` on your PATH.

## How the code is laid out

Each stage of the loop is its own package under `packages/` (see the layout table in the [README](README.md) and [docs/architecture.md](docs/architecture.md)). A change usually touches one package and its tests next to it (`*.test.ts`). Cross-package tests live in `tests/`.

Adding a package: copy the `package.json` and `tsconfig.json` of an existing one, then add its alias to `tsconfig.build.json`, `tsconfig.test.json` and `vitest.config.ts`. `tests/deps.test.ts` fails if a package imports something it does not declare.

## House rules

- **Tests with every change.** A bug fix starts with a test that fails without it.
- **No model calls in tests.** Use the `mock` provider or the stand-in agents in `tests/` and `packages/org/src/*.test.ts`. A test that needs a real model is skipped by default.
- **Report results honestly.** Anything that claims an improvement states n, cost, model, and what did _not_ work. See [`docs/evidence/`](docs/evidence/) for the standard.
- **Security-relevant changes** (policy, guard, sandbox, redaction) need a test that tries the bypass. Report vulnerabilities privately: [SECURITY.md](SECURITY.md).
- **Paths:** compare with `realpathSync` when one side comes from git, `process.cwd()` or a symlink (macOS `/var` → `/private/var`).
- Formatting is Prettier; `pnpm format` fixes it.

Design decisions are recorded as ADRs in [`docs/adr/`](docs/adr/). A change that alters a decision adds a new ADR.
