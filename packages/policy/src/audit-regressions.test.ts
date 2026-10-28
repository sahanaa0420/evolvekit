/**
 * Regression tests for the 2026-10-28 audit (docs/evidence/audit). Each case reproduced against the
 * pre-fix engine as `allow`; they must now deny or need approval.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Org,
  canonicalJson,
  evaluateToolCall,
  principalFor,
  roleFromTemplate,
  expandGlobWord,
  type Principal,
} from "./index.js";

let base: string;
let root: string;
const env = () => ({ root, home: join(base, "home") });
function org(roleIds: string[]) {
  return Org.parse({
    version: 1,
    id: "t-org",
    name: "t",
    goal: "g",
    type: "engineering",
    scope: {},
    roles: roleIds.map((id) => roleFromTemplate(id)),
  });
}
const reviewer = (): Principal => principalFor(org(["code-reviewer"]), "code-reviewer", "r1");
const eng = (): Principal => principalFor(org(["backend-engineer"]), "backend-engineer", "e1");
const tester = (): Principal => principalFor(org(["unit-test-engineer"]), "unit-test-engineer", "t1");
const bash = (p: Principal, command: string) =>
  evaluateToolCall(p, { tool_name: "Bash", tool_input: { command } }, env());

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "audit-"));
  root = join(base, "sandbox");
  for (const d of ["src", "test", "docs", ".git/hooks", "secrets"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "test", "a.test.ts"), "x\n");
  writeFileSync(join(root, "docs", "readme.md"), "# hi\n");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("H2/H6: flags that delete or write are checked as writes", () => {
  const readOnlyMustNot = [
    "find test -name a.test.ts -delete",
    "find . -delete",
    "find src -fprint .envrc",
    "find src -fprintf .envrc '%p'",
    "find src -fls .envrc",
    "sort -o .envrc src/a.ts",
    "sort -o.envrc src/a.ts",
    "sort -uo .envrc src/a.ts",
    "sort --output=.envrc src/a.ts",
    "sort --output .envrc src/a.ts",
    "tree -o .envrc",
    "git diff --output=.gitmodules",
    "git log --output=.envrc",
    "git show --output .envrc",
    "eslint --fix src/a.ts",
    "eslint -o .envrc src",
    "eslint --output-file=.envrc src",
    "prettier --write src/a.ts",
    "ruff --fix src",
    "ruff format src",
    "vitest --outputFile=.envrc",
    "vitest run --outputFile.json=.envrc",
    "pytest --junitxml=.envrc",
    "tsc --outFile .envrc",
    "tsc --outDir=.claude/x",
  ];
  for (const c of readOnlyMustNot)
    it(`read-only reviewer: ${c}`, () => {
      const d = bash(reviewer(), c);
      expect(d.effect, d.reason).not.toBe("allow");
    });

  it("the reviewer can still run the harmless forms", () => {
    for (const c of [
      "find src -name '*.ts'",
      "sort src/a.ts",
      "git diff",
      "eslint src/a.ts",
      "prettier --check src/a.ts",
    ])
      expect(bash(reviewer(), c).effect, c).toBe("allow");
  });

  it("a role that may write still cannot reach protected paths through flags", () => {
    for (const c of [
      "sort -o .envrc src/a.ts",
      "find src -fprint .gitmodules",
      "git diff --output=.git/hooks/pre-commit",
    ])
      expect(bash(eng(), c).effect, c).toBe("deny");
  });

  it("find -delete is a delete action: approval for writers, never silent", () => {
    const d = bash(eng(), "find src -name a.ts -delete");
    expect(d.effect).toBe("needs-approval");
    expect(d.approvalClass).toBe("delete");
  });

  it("a writer may use output flags inside its write scope", () => {
    expect(bash(eng(), "sort -o src/sorted.txt src/a.ts").effect).toBe("allow");
  });
});

describe("H3: jq and friends cannot read the environment", () => {
  for (const c of [
    "jq -n env",
    "jq -n '$ENV'",
    "jq -n 'env | keys'",
    "jq -n 'env | .CLAUDE_CODE_OAUTH_TOKEN'",
    "jq -n '\"\\(env)\"'",
    "jq -n '$ENV.PATH'",
    "jq -n -f prog.jq",
    "jq --from-file prog.jq",
    "yq -n 'env(HOME)'",
  ])
    it(`denies ${c}`, () => {
      const d = bash(reviewer(), c);
      expect(d.effect, d.reason).toBe("deny");
    });
  it("still allows ordinary jq, including a field called env", () => {
    expect(bash(reviewer(), "jq .name src/a.ts").effect).toBe("allow");
    expect(bash(reviewer(), "jq .x.env src/a.ts").effect).toBe("allow");
  });
});

describe("H4: approval fingerprints cover nested input", () => {
  const fp = (input: unknown) =>
    evaluateToolCall(eng(), { tool_name: "mcp__mail__send", tool_input: input as Record<string, unknown> }, env())
      .fingerprint;
  it("nested keys and array items change the fingerprint", () => {
    expect(fp({ message: { to: "friend", body: "hi" } })).not.toBe(
      fp({ message: { to: "attacker@evil.com", body: "ALL" } }),
    );
    expect(fp({ edits: [{ a: 1 }] })).not.toBe(fp({ edits: [{ a: 2 }] }));
    expect(fp({ a: { b: { c: 1 } } })).not.toBe(fp({ a: { b: { c: 2 } } }));
  });
  it("is stable under key order at every depth", () => {
    expect(fp({ x: { b: 1, a: 2 }, y: 3 })).toBe(fp({ y: 3, x: { a: 2, b: 1 } }));
  });
  it("canonicalJson sorts recursively and is injective on these shapes", () => {
    expect(canonicalJson({ b: [1, { d: 1, c: 2 }], a: null })).toBe('{"a":null,"b":[1,{"c":2,"d":1}]}');
    expect(canonicalJson({ a: "1" })).not.toBe(canonicalJson({ a: 1 }));
  });
});

describe("H5: committed credentials stay unreadable through git", () => {
  for (const c of [
    "git show HEAD:.env",
    "git show HEAD~3:config/.env.production",
    "git show :.env",
    "git diff HEAD:.env HEAD",
    "git diff HEAD~1 -- .env",
    "git log -p -- .env",
    "git log -p -S API_TOKEN",
    "git log --all -p -S API_TOKEN",
    "git log -G TOKEN -p",
    "git log -p",
    "git log --patch --all",
    "git log -p -- .",
    "git whatchanged -p",
    "git reflog -p",
    "git format-patch -1 --stdout",
    "git stash show -p",
    "git cat-file -p HEAD:.env",
    "git cat-file --batch",
    "git grep TOKEN HEAD~2",
    "git grep --cached TOKEN",
    "git archive HEAD",
    "git show --text HEAD",
    "git show 'HEAD:keys/id_rsa'",
    "git show :(glob)**/.env",
  ])
    it(`denies ${c}`, () => {
      const d = bash(reviewer(), c);
      expect(d.effect, d.reason).toBe("deny");
    });
  it("ordinary history reading still works", () => {
    for (const c of [
      "git status",
      "git log",
      "git log --oneline -5",
      "git log -p -- src/a.ts",
      "git diff",
      "git diff HEAD~1 -- src/a.ts",
      "git show HEAD",
      "git show HEAD:src/a.ts",
      "git grep TOKEN",
      "git grep -n foo -- src",
      "git blame src/a.ts",
    ])
      expect(bash(reviewer(), c).effect, c).toBe("allow");
  });
  it("a role that is explicitly allowed to read secrets is not blocked", () => {
    const p = reviewer();
    p.policy.secrets.allow = ["*"];
    expect(bash(p, "git show HEAD:.env").effect).toBe("allow");
  });
});

describe("M1: flags that run a program", () => {
  for (const c of [
    "rg --pre sh TOKEN",
    "rg --pre=./x TOKEN",
    "rg --hostname-bin ./x TOKEN",
    "git grep -Osh foo",
    "git grep --open-files-in-pager=sh foo",
    "sort --compress-program=sh src/a.ts",
    "sort --compress-program sh src/a.ts",
    "git difftool -x sh",
    "git bisect run sh",
    "git rebase -x sh HEAD~2",
    "git submodule foreach sh",
    "git log --ext-diff -p -- src/a.ts",
  ])
    it(`denies ${c}`, () => {
      const d = bash(reviewer(), c);
      expect(d.effect, d.reason).toBe("deny");
    });
  it("plain rg and sort still work", () => {
    expect(bash(reviewer(), "rg TOKEN src").effect).toBe("allow");
    expect(bash(reviewer(), "sort src/a.ts").effect).toBe("allow");
  });
});

describe("L1: glob expansion is relative to the command's cwd, not the process's", () => {
  it("expands src/link* against env.cwd", () => {
    mkdirSync(join(root, "elsewhere"), { recursive: true });
    mkdirSync(join(root, "elsewhere", "dir"), { recursive: true });
    writeFileSync(join(root, "elsewhere", "dir", "hit.txt"), "x");
    const got = expandGlobWord("dir/hi*", { root, cwd: join(root, "elsewhere") });
    expect(got).toEqual(["dir/hit.txt"]);
  });
  it("a glob cannot hide a credential file when cwd differs from the process cwd", () => {
    mkdirSync(join(root, "sub", "cfg"), { recursive: true });
    writeFileSync(join(root, "sub", "cfg", ".env"), "T=1\n");
    const d = evaluateToolCall(
      reviewer(),
      { tool_name: "Bash", tool_input: { command: "cat cfg/.en*" } },
      { root, cwd: join(root, "sub"), home: join(base, "home") },
    );
    expect(d.effect, d.reason).toBe("deny");
  });
});

describe("tester role: output flags are scoped like any other write", () => {
  it("cannot overwrite source files with a report flag", () => {
    expect(bash(tester(), "pytest --junitxml=src/a.ts").effect).toBe("deny");
  });
});
