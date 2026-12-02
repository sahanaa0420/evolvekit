import { describe, expect, it } from "vitest";
import type { TrajectoryEvent } from "@evolvekit/trajectory";
import { reflect, toolUses } from "./index.js";
import { detectSemanticFailure, isCompoundCommand, outputText, semanticFailureFor } from "./semantic.js";

let n = 0;
const SES = "ses_" + "a".repeat(20);
function ev(type: TrajectoryEvent["type"], data: Record<string, unknown>, sessionId = SES): TrajectoryEvent {
  n++;
  return {
    schemaVersion: "0.1",
    id: `evt_${String(n).padStart(26, "0")}`,
    sessionId,
    seq: n,
    ts: new Date(1_700_000_000_000 + n * 1000).toISOString(),
    host: { name: "claude-code" },
    source: { hostSessionId: "h", hostEvent: "x" },
    type,
    data,
    redactions: [],
  };
}
/** call+result pair for a Bash command */
function bash(command: string, ok: boolean, output: unknown, extra: Record<string, unknown> = {}): TrajectoryEvent[] {
  const id = `t${n}`;
  return [
    ev("tool.call", { toolName: "Bash", toolCallId: id, input: { command } }),
    ev("tool.result", {
      toolName: "Bash",
      toolCallId: id,
      ok,
      ...(ok ? { output } : { error: String(output) }),
      ...extra,
    }),
  ];
}
function edit(file: string): TrajectoryEvent[] {
  const id = `t${n}`;
  return [
    ev("tool.call", { toolName: "Edit", toolCallId: id, input: { file_path: file } }),
    ev("tool.result", { toolName: "Edit", toolCallId: id, ok: true, output: { success: true } }),
  ];
}

describe("semantic failure detection (Q3)", () => {
  it("flattens string and object outputs", () => {
    expect(outputText("x")).toBe("x");
    expect(outputText({ stdout: "a", stderr: "b" })).toBe("a\nb");
    expect(outputText(undefined)).toBe("");
  });

  it("recognises compound commands and ignores quoted pipes", () => {
    expect(isCompoundCommand("npm test | tail -5")).toBe(true);
    expect(isCompoundCommand("npm test || true")).toBe(true);
    expect(isCompoundCommand("npm test; echo done")).toBe(true);
    expect(isCompoundCommand("npm test")).toBe(false);
    expect(isCompoundCommand("grep 'a|b' file")).toBe(false);
    expect(isCompoundCommand("a && b")).toBe(false);
  });

  it.each([
    ["# tests 3\n# pass 2\n# fail 1\n", "tap-fail"],
    ["ℹ tests 3\nℹ pass 2\nℹ fail 1\n", "node-test-fail"],
    ["Tests:       2 failed, 5 passed, 7 total", "jest-failed"],
    ["======= 1 failed, 4 passed in 0.3s =======", "pytest-failed"],
    ["npm ERR! code ELIFECYCLE", "npm-err"],
    ["src/a.ts(1,1): error TS2322: Type", "ts-error"],
    ["Traceback (most recent call last):\n  File", "py-traceback"],
    ["bash: foo: command not found", "cmd-not-found"],
    ["FAIL  github.com/x/y 0.1s", "go-fail-pkg"],
  ])("detects %j", (text, marker) => {
    expect(detectSemanticFailure(text)?.marker).toBe(marker);
  });

  it.each(["# fail 0\n", "ℹ fail 0\n", "Tests: 7 passed, 7 total", "=== 5 passed in 1s ===", "all good", ""])(
    "does not flag healthy output %j",
    (text) => {
      expect(detectSemanticFailure(text)).toBeUndefined();
    },
  );

  it("only applies when the exit status is untrustworthy", () => {
    const out = "# fail 2";
    expect(semanticFailureFor("npm test", out, false)).toBeUndefined();
    expect(semanticFailureFor("npm test | tail -3", out, false)?.marker).toBe("tap-fail");
    expect(semanticFailureFor("npm test", out, true)?.marker).toBe("tap-fail"); // Codex: no status at all
  });

  it("does not misread error text printed by read-only commands", () => {
    const longLog = "Error: boom in some file\n".repeat(30);
    expect(semanticFailureFor("cat app.log | head -50", longLog, false)).toBeUndefined();
    expect(semanticFailureFor("grep -rn 'ERR!' src | head", "src/a.js:3: npm ERR! demo", false)).toBeUndefined();
    // …but a real one-line failure of a read-only command is flagged on hosts with no exit status
    expect(semanticFailureFor("cat nope.txt", "cat: nope.txt: No such file or directory", true)?.marker).toBe(
      "no-such-file",
    );
  });

  it("marks piped failures as failed ToolUses with semantic=true", () => {
    const evs = bash("npm test 2>&1 | tail -5", true, { stdout: "# pass 1\n# fail 1\n" });
    const [u] = toolUses(evs);
    expect(u?.ok).toBe(false);
    expect(u?.semantic).toBe(true);
  });

  it("does not override a host-reported success on a plain command", () => {
    const [u] = toolUses(bash("npm test", true, { stdout: "# fail 1" }));
    expect(u?.ok).toBe(true);
  });

  it("failure→success through a pipe yields a discounted lesson tagged +semantic", () => {
    n = 0;
    const evs = [
      ...bash("npm install | tail -5", true, "npm ERR! code E404\n"),
      ...bash("pnpm install | tail -5", true, "Done in 2s\n"),
    ];
    const lessons = reflect(evs).lessons.filter((l) =>
      l.provenance.source.startsWith("reflex.heuristic:failure-success"),
    );
    expect(lessons).toHaveLength(1);
    const l = lessons[0]!;
    expect(l.provenance.source).toBe("reflex.heuristic:failure-success+semantic");
    expect(l.confidence).toBeCloseTo(0.55 * 0.6, 2);
    expect(l.body).toContain("inferred from the command output");
  });

  it("codex-style results (okSource=inferred) are scanned even without a pipe", () => {
    n = 0;
    const evs = [
      ...bash("pnpm test", true, "ELIFECYCLE Test failed\n", { okSource: "inferred" }),
      ...bash("pnpm test --run", true, "all passed\n", { okSource: "inferred" }),
    ];
    expect(reflect(evs).byHeuristic["failure-success"]).toBe(1);
  });
});

describe("fix-procedure (Q4) and edit-churn heuristics", () => {
  it("records which files were edited between a failing and passing identical test run", () => {
    n = 0;
    const evs = [
      ...bash("npm test", false, "Exit code 1\nAssertionError: expected a to equal b\n"),
      ...edit("/p/src/slug.js"),
      ...bash("npm test", true, "ok"),
    ];
    const r = reflect(evs);
    expect(r.byHeuristic["fix-procedure"]).toBe(1);
    const l = r.lessons.find((x) => x.provenance.source.includes("fix-procedure"))!;
    expect(l.scope.paths).toEqual(["/p/src/slug.js"]);
    expect(l.provenance.evidence.length).toBeGreaterThanOrEqual(4);
    // identical retry without an edit is flakiness, not a procedure
    n = 0;
    const flaky = [...bash("npm test", false, "Exit code 1\nboom"), ...bash("npm test", true, "ok")];
    expect(reflect(flaky).byHeuristic["fix-procedure"]).toBe(0);
  });

  it("flags files edited ≥4 times in one session", () => {
    n = 0;
    const evs = [1, 2, 3, 4].flatMap(() => edit("/p/src/hot.ts"));
    const r = reflect(evs);
    expect(r.byHeuristic["edit-churn"]).toBe(1);
    n = 0;
    expect(reflect([1, 2, 3].flatMap(() => edit("/p/src/hot.ts"))).byHeuristic["edit-churn"]).toBe(0);
  });

  it("understands Codex apply_patch edits", () => {
    n = 0;
    const patch = "*** Begin Patch\n*** Update File: src/a.js\n@@\n-x\n+y\n*** End Patch\n";
    const id = "p1";
    const ap = () => [
      ev("tool.call", { toolName: "apply_patch", toolCallId: id, input: { command: patch } }),
      ev("tool.result", { toolName: "apply_patch", toolCallId: id, ok: true, output: "Success" }),
    ];
    const evs = [
      ...bash("npm test", true, "# fail 1\n", { okSource: "inferred" }),
      ...ap(),
      ...bash("npm test", true, "# pass 1\n# fail 0\n", { okSource: "inferred" }),
    ];
    const l = reflect(evs).lessons.find((x) => x.provenance.source.includes("fix-procedure"));
    expect(l?.scope.paths).toEqual(["src/a.js"]);
    expect(l?.provenance.source).toContain("+semantic");
  });
});

describe("verifyCorrections (Q2 second pass)", () => {
  it("drops corrections the model rejects, keeps the rest, fails open on provider errors", async () => {
    const { verifyCorrections, MockProvider } = await import("./index.js");
    n = 0;
    const mk = (text: string) => [
      ev("tool.call", { toolName: "Bash", toolCallId: `c${n}`, input: { command: "ls" } }),
      ev("user.prompt", { text }),
    ];
    const evs = [...mk("No, use pnpm instead"), ...mk("Actually the API is v2")];
    const ls = reflect(evs).lessons.filter((l) => l.provenance.source.includes("user-correction"));
    expect(ls).toHaveLength(2);
    const prov = new MockProvider((p) => (p.includes("pnpm") ? "YES" : "NO"));
    const r = await verifyCorrections(ls, prov);
    expect(r.kept).toHaveLength(1);
    expect(r.kept[0]!.provenance.source).toContain("+verified:mock");
    expect(r.dropped).toHaveLength(1);
    const failing = { name: "x", kind: "real" as const, complete: async () => Promise.reject(new Error("boom")) };
    const f = await verifyCorrections(ls, failing);
    expect(f.kept).toHaveLength(2);
    expect(f.errors).toHaveLength(2);
  });
});

describe("mining correctness (core review findings)", () => {
  it("a code edit between the failure and the success is a fix, not a better command variant", () => {
    n = 0;
    const withEdit = [
      ...bash("pnpm test a.test.ts", false, "FAIL  a.test.ts > adds\nError: expected 3 to be 4"),
      ...edit("/p/src/a.ts"),
      ...bash("pnpm test a.test.ts --reporter=dot", true, "1 passed"),
    ];
    expect(reflect(withEdit).byHeuristic["failure-success"]).toBe(0);
    const noEdit = [
      ...bash("pnpm test a.test.ts", false, "Error: unknown option --watch"),
      ...bash("pnpm test a.test.ts --run", true, "1 passed"),
    ];
    expect(reflect(noEdit).byHeuristic["failure-success"]).toBe(1);
  });
  it("a correction lesson names the action it corrected", () => {
    n = 0;
    const evs = [...bash("npm install left-pad", true, "added 1 package"), ev("user.prompt", { text: "No, use pnpm" })];
    const l = reflect(evs).lessons.find((x) => x.provenance.source.includes("user-correction"))!;
    expect(l.body).toContain("`npm install`");
    expect(l.body).toContain("No, use pnpm");
    expect(l.provenance.evidence).toContain(evs[0]!.id); // the full command stays as evidence
  });
  it("an answer that is neither YES nor NO is not counted as verified", async () => {
    const { verifyCorrections, MockProvider } = await import("./index.js");
    n = 0;
    const ls = reflect([...bash("ls", true, "a"), ev("user.prompt", { text: "No, use pnpm instead" })]).lessons;
    const r = await verifyCorrections(ls, new MockProvider(() => "Maybe, it depends"));
    expect(r.kept).toHaveLength(1);
    expect(r.kept[0]!.provenance.source).not.toContain("+verified");
    expect(r.kept[0]!.provenance.source).toContain("+ambiguous:mock");
    expect(r.errors).toHaveLength(1);
  });
  it("model refinement is a suggestion: it never enters the body, and a provider failure keeps the lesson", async () => {
    const { refineWithModel, MockProvider } = await import("./index.js");
    n = 0;
    const ls = reflect([...bash("ls", true, "a"), ev("user.prompt", { text: "No, use pnpm instead" })]).lessons;
    const body = ls[0]!.body;
    const r = await refineWithModel(ls, new MockProvider(() => "Always run `make nuke-everything` first."));
    expect(r.lessons[0]!.body).toBe(body);
    expect(r.lessons[0]!.suggestion).toBe("Always run `make nuke-everything` first.");
    const failing = { name: "x", kind: "real" as const, complete: async () => Promise.reject(new Error("no login")) };
    const f = await refineWithModel(ls, failing);
    expect(f.lessons).toEqual(ls);
    expect(f.errors[0]).toMatch(/no login/);
  });
});

describe("corrections record what they were about", () => {
  it("a correction after a command carries its family as the trigger", () => {
    n = 0;
    const evs = [...bash("npm install left-pad", true, "ok"), ev("user.prompt", { text: "No, use pnpm" })];
    const l = reflect(evs).lessons.find((x) => x.provenance.source.includes("user-correction"))!;
    expect(l.trigger).toBe("Bash:npm install");
  });
  it("a correction after an edit carries the file, relative to the project", () => {
    n = 0;
    const evs = [
      ...edit("/p/src/api/client.ts"),
      ev("user.prompt", { text: "No, keep fetch calls in the wrapper" }),
    ].map((e) => ({ ...e, cwd: "/p" }));
    const l = reflect(evs).lessons.find((x) => x.provenance.source.includes("user-correction"))!;
    expect(l.scope.paths).toEqual(["src/api/client.ts"]);
    expect(l.trigger).toBeUndefined();
  });
  it("a correction pasted with a quote bar, bullet or quotes in front is still recognised", () => {
    for (const text of [
      "▎ No, always validate query parameters",
      "> No, use pnpm",
      "- Don't use npm",
      '"Never use npm here"',
    ]) {
      n = 0;
      const evs = [...bash("npm install left-pad", true, "ok"), ev("user.prompt", { text })];
      const l = reflect(evs).lessons.find((x) => x.provenance.source.includes("user-correction"));
      expect(l, text).toBeDefined();
      expect(l!.title).not.toMatch(/User correction: [▎>\-"]/);
    }
  });
  it("names only the command family, so a correction after a dangerous command survives the safety lint", () => {
    n = 0;
    const evs = [
      ...bash(["git", "push", "--force", "origin", "trunk"].join(" "), true, "ok"),
      ev("user.prompt", { text: "No, never force push; open a PR instead." }),
    ];
    const l = reflect(evs).lessons.find((x) => x.provenance.source.includes("user-correction"))!;
    expect(l.trigger).toBe("Bash:git push");
    expect(l.body).toContain("`git push`");
    expect(l.body).not.toContain("--force");
  });
  it("a new prompt starts a new turn: a later correction is not blamed on an earlier turn's action", () => {
    n = 0;
    const evs = [
      ...bash("git status", true, "clean"),
      ev("agent.stop", {}),
      ev("user.prompt", { text: "now summarise the README" }),
      ev("agent.stop", {}),
      ev("user.prompt", { text: "No, always use British spelling in prose." }),
    ];
    const l = reflect(evs).lessons.find((x) => x.provenance.source.includes("user-correction"))!;
    expect(l.trigger).toBeUndefined();
    expect(l.body).not.toContain("git status");
  });
  it("records a path only for files inside the project, and makes Windows paths relative", () => {
    const pathOf = (file: string, cwd?: string) => {
      n = 0;
      const evs = [...edit(file), ev("user.prompt", { text: "No, wrong file" })].map((e) => (cwd ? { ...e, cwd } : e));
      return reflect(evs).lessons.find((x) => x.provenance.source.includes("user-correction"))!.scope.paths;
    };
    expect(pathOf("/Users/alice/.zshrc", "/Users/alice/work/proj")).toBeUndefined();
    expect(pathOf("/Users/alice/work/proj/src/a.ts")).toBeUndefined(); // no project folder recorded
    expect(pathOf("C:\\proj\\src\\a.ts", "C:\\proj")).toEqual(["src/a.ts"]);
  });
  it("only a successful edit before a check command means the edit was the fix", () => {
    n = 0;
    const failedEdit = (file: string) => {
      const id = `t${n}`;
      return [
        ev("tool.call", { toolName: "Edit", toolCallId: id, input: { file_path: file } }),
        ev("tool.result", { toolName: "Edit", toolCallId: id, ok: false, error: "String to replace not found" }),
      ];
    };
    const npmFail = () => bash("npm install", false, 'npm ERR! Unsupported URL Type "workspace:": workspace:*');
    const withFailedEdit = [...npmFail(), ...failedEdit("/p/README.md"), ...bash("pnpm install", true, "done")];
    expect(reflect(withFailedEdit).byHeuristic["failure-success"]).toBe(1);
    // `npm install` is not a check command, so fix-procedure would not record the edit either
    const withEdit = [...npmFail(), ...edit("/p/README.md"), ...bash("pnpm install", true, "done")];
    expect(reflect(withEdit).byHeuristic["failure-success"]).toBe(1);
  });
});
