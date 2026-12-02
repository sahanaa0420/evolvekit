import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const p = (s: string) => fileURLToPath(new URL(s, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@evolvekit/protocol": p("./packages/protocol/src/index.ts"),
      "@evolvekit/trajectory": p("./packages/trajectory/src/index.ts"),
      "@evolvekit/store": p("./packages/store/src/index.ts"),
      "@evolvekit/observer": p("./packages/observer/src/index.ts"),
      "@evolvekit/adapter-claude": p("./packages/adapters/claude/src/index.ts"),
      "@evolvekit/reflex": p("./packages/reflex/src/index.ts"),
      "@evolvekit/providers": p("./packages/providers/src/index.ts"),
      "@evolvekit/skillforge": p("./packages/skillforge/src/index.ts"),
      "@evolvekit/adapter-codex": p("./packages/adapters/codex/src/index.ts"),
      "@evolvekit/evaluate": p("./packages/evaluate/src/index.ts"),
      "@evolvekit/promote": p("./packages/promote/src/index.ts"),
      "@evolvekit/reuse": p("./packages/reuse/src/index.ts"),
      "@evolvekit/portability": p("./packages/portability/src/index.ts"),
      "@evolvekit/ui": p("./packages/ui/src/index.ts"),
      "@evolvekit/policy": p("./packages/policy/src/index.ts"),
      "@evolvekit/org": p("./packages/org/src/index.ts"),
      "@evolvekit/cli": p("./packages/cli/src/index.ts"),
    },
  },
  test: {
    include: ["packages/**/*.test.ts", "tests/**/*.test.ts"],
    pool: "forks",
    // Above the product's own probe bounds (bwrap: 4 s + 8 s on Linux) so a slow CI runner cannot fail a test that
    // only waited for a probe the code itself allows to take that long.
    testTimeout: 20_000,
    // Tests must never reach a real (paid) agent: anything that would spawn `claude` without an explicit
    // stand-in gets this path, which does not exist. Tests that need an agent pass their own fake.
    env: { EVOLVEKIT_CLAUDE: "/nonexistent/evolvekit-tests-never-run-real-claude" },
  },
});
