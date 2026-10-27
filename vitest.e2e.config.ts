import base from "./vitest.config.js";

export default {
  ...base,
  test: { ...base.test, include: ["tests/e2e/**/*.e2e.ts"], testTimeout: 60_000, fileParallelism: false },
};
