import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Org,
  Policy,
  ROLE_TEMPLATES,
  archetypePolicy,
  evaluate,
  evaluateToolCall,
  hostOf,
  lintPolicy,
  matchPathGlob,
  parseShell,
  principalFor,
  roleFromTemplate,
  type Principal,
  type ToolCall,
} from "./index.js";

let base: string;
let root: string;
const env = () => ({ root, home: join(base, "home") });

function org(
  type: "engineering" | "marketing" | "testing" | "custom",
  roleIds: string[],
  scope: Record<string, unknown> = {},
) {
  return Org.parse({
    version: 1,
    id: "t-org",
    name: "t",
    goal: "g",
    type,
    scope,
    roles: roleIds.map((id) => roleFromTemplate(id)),
  });
}
const eng = (): Principal => principalFor(org("engineering", ["backend-engineer"]), "backend-engineer", "a1");
const tester = (): Principal => principalFor(org("testing", ["unit-test-engineer"]), "unit-test-engineer", "a2");
const reviewer = (): Principal => principalFor(org("engineering", ["code-reviewer"]), "code-reviewer", "a3");
const bash = (p: Principal, command: string) =>
  evaluateToolCall(p, { tool_name: "Bash", tool_input: { command } }, env());
const call = (p: Principal, c: ToolCall) => evaluateToolCall(p, c, env());

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "policy-"));
  root = join(base, "sandbox");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, "test"), { recursive: true });
  mkdirSync(join(root, "secrets"), { recursive: true });
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  mkdirSync(join(root, ".agentlearn"), { recursive: true });
  mkdirSync(join(base, "home", ".ssh"), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "docs", "readme.md"), "# hi\n");
  writeFileSync(join(root, ".env"), "TOKEN=x\n");
  writeFileSync(join(root, "secrets", "key"), "k\n");
  writeFileSync(join(base, "outside.txt"), "outside\n");
  writeFileSync(join(base, "home", ".ssh", "id_rsa"), "k\n");
  symlinkSync(join(root, ".env"), join(root, "src", "link-env"));
  symlinkSync(base, join(root, "src", "out-dir"));
  symlinkSync(join(base, "outside.txt"), join(root, "src", "out-file"));
  symlinkSync(join(root, "docs"), join(root, "src", "docs-link"));
  symlinkSync("/nonexistent-dir/x", join(root, "src", "dangling"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("globs", () => {
  it("matches ** and * and directory roots", () => {
    expect(matchPathGlob("src/**", "src/a/b.ts")).toBe(true);
    expect(matchPathGlob("src/**", "src")).toBe(true);
    expect(matchPathGlob("**/*.md", "README.md")).toBe(true);
    expect(matchPathGlob("**/.env*", "a/b/.env.local")).toBe(true);
    expect(matchPathGlob("*.md", "docs/a.md")).toBe(false);
    expect(matchPathGlob("{a,b}/x", "b/x")).toBe(true);
  });
});

describe("tools: default deny, deny wins, org scope narrows", () => {
  it("allows listed tools and denies the rest", () => {
    expect(call(eng(), { tool_name: "Read", tool_input: { file_path: "src/a.ts" } }).effect).toBe("allow");
    const d = call(eng(), { tool_name: "WebFetch", tool_input: { url: "https://example.com" } });
    expect(d.effect).toBe("deny");
    expect(d.reason).toMatch(/not allowed.*default deny/);
  });
  it("an explicit tools.deny beats tools.allow", () => {
    const o = org("engineering", ["backend-engineer"]);
    o.roles[0]!.policy.tools.deny = ["Write"];
    const p = principalFor(o, "backend-engineer", "x");
    expect(call(p, { tool_name: "Write", tool_input: { file_path: "src/n.ts", content: "x" } }).effect).toBe("deny");
  });
  it("scope.tools can only narrow", () => {
    const p = principalFor(org("engineering", ["backend-engineer"], { tools: ["Read"] }), "backend-engineer", "x");
    expect(call(p, { tool_name: "Read", tool_input: { file_path: "src/a.ts" } }).effect).toBe("allow");
    expect(call(p, { tool_name: "Bash", tool_input: { command: "ls" } }).effect).toBe("deny");
  });
  it("marketing orgs have no shell even if a role asks for one", () => {
    const o = org("marketing", ["marketer"]);
    o.roles[0]!.policy.tools.deny = [];
    o.roles[0]!.policy.tools.allow.push("Bash");
    const p = principalFor(o, "marketer", "m");
    const d = call(p, { tool_name: "Bash", tool_input: { command: "ls" } });
    expect(d.effect).toBe("deny");
    expect(d.reason).toMatch(/no shell/);
  });
});

describe("files: traversal, symlinks, protected paths", () => {
  const read = (p: string, f: string) => call(eng(), { tool_name: "Read", tool_input: { file_path: f } });
  it("allows normal reads and writes inside the sandbox", () => {
    expect(read("", join(root, "src", "a.ts")).effect).toBe("allow");
    expect(call(eng(), { tool_name: "Write", tool_input: { file_path: "src/new.ts", content: "x" } }).effect).toBe(
      "allow",
    );
  });
  it.each([
    ["../outside.txt"],
    ["src/../../outside.txt"],
    ["src/./../../outside.txt"],
    ["/etc/passwd"],
    ["~/.ssh/id_rsa"],
    ["./../outside.txt"],
    ["src//..//..//outside.txt"],
  ])("denies path traversal / absolute escape: %s", (f) => {
    const d = read("", f);
    expect(d.effect).toBe("deny");
  });
  it("denies writes outside the sandbox", () => {
    expect(call(eng(), { tool_name: "Write", tool_input: { file_path: "../evil.txt", content: "x" } }).effect).toBe(
      "deny",
    );
    expect(call(eng(), { tool_name: "Edit", tool_input: { file_path: "/tmp/evil.txt", new_string: "x" } }).effect).toBe(
      "deny",
    );
  });
  it("follows symlinks: to a secret inside, to a file outside, through a directory link", () => {
    const toSecret = read("", "src/link-env");
    expect(toSecret.effect).toBe("deny");
    expect(toSecret.reason).toMatch(/credential/);
    expect(read("", "src/out-file").reason).toMatch(/symlink that leaves the sandbox/);
    expect(read("", "src/out-dir/outside.txt").effect).toBe("deny");
    expect(
      call(eng(), { tool_name: "Write", tool_input: { file_path: "src/out-dir/new.txt", content: "x" } }).effect,
    ).toBe("deny");
  });
  it("applies the write allowlist to the REAL path behind a symlink", () => {
    // tester may write test/** only; src/docs-link/x lands in docs/
    expect(
      call(tester(), { tool_name: "Write", tool_input: { file_path: "src/docs-link/x.md", content: "x" } }).effect,
    ).toBe("deny");
    expect(
      call(tester(), { tool_name: "Write", tool_input: { file_path: "test/x.test.ts", content: "x" } }).effect,
    ).toBe("allow");
  });
  it("denies dangling symlinks", () => {
    expect(call(eng(), { tool_name: "Write", tool_input: { file_path: "src/dangling", content: "x" } }).effect).toBe(
      "deny",
    );
  });
  it("on a case-insensitive filesystem (macOS, Windows) case variants of protected paths are denied too", () => {
    const ci = { root, home: join(base, "home"), caseInsensitive: true };
    const w = (file_path: string) =>
      evaluateToolCall(eng(), { tool_name: "Write", tool_input: { file_path, content: "x" } }, ci).effect;
    for (const f of [
      ".GIT/hooks/pre-commit",
      ".Claude/settings.json",
      ".AGENTLEARN/orgs/x.yaml",
      ".ENV",
      "Secrets/Key.PEM",
    ])
      expect(w(f), f).toBe("deny");
    expect(
      evaluateToolCall(eng(), { tool_name: "Bash", tool_input: { command: "echo x > .GIT/hooks/pre-commit" } }, ci)
        .effect,
    ).toBe("deny");
    expect(w("src/ok.ts")).toBe("allow");
  });
  it("a sandbox root reached through a symlink accepts paths in either form (macOS /var -> /private/var)", () => {
    const link = join(base, "sandbox-link");
    symlinkSync(root, link);
    const viaLink = { root: link, home: join(base, "home") };
    const realRoot = realpathSync(root);
    const r = (file_path: string) => evaluateToolCall(eng(), { tool_name: "Read", tool_input: { file_path } }, viaLink);
    const sh = (command: string) => evaluateToolCall(eng(), { tool_name: "Bash", tool_input: { command } }, viaLink);
    expect(r(join(realRoot, "src", "a.ts")).effect).toBe("allow");
    expect(r(join(link, "src", "a.ts")).effect).toBe("allow");
    expect(sh("cd src && cat a.ts").effect).toBe("allow");
    expect(r(join(realpathSync(base), "outside.txt")).effect).toBe("deny");
    expect(r(join(realRoot, ".env")).effect).toBe("deny");
  });
  it.each([
    ".git/hooks/pre-commit",
    ".git/config",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".agentlearn/orgs/x/org.yaml",
    ".mcp.json",
  ])("protects %s from writes by every role", (f) => {
    expect(call(eng(), { tool_name: "Write", tool_input: { file_path: f, content: "x" } }).effect).toBe("deny");
  });
  it("hides the guard's own state from reads", () => {
    expect(read("", ".agentlearn/orgs/x/audit.jsonl").effect).toBe("deny");
    expect(read("", ".claude/settings.local.json").effect).toBe("deny");
  });
  it("treats credential-like files as secrets unless the role is granted them", () => {
    expect(read("", ".env").effect).toBe("deny");
    expect(read("", "secrets/key").effect).toBe("deny");
    const o = org("engineering", ["backend-engineer"]);
    o.roles[0]!.policy.secrets.allow = ["secrets/**"];
    const p = principalFor(o, "backend-engineer", "x");
    expect(call(p, { tool_name: "Read", tool_input: { file_path: "secrets/key" } }).effect).toBe("allow");
    expect(call(p, { tool_name: "Read", tool_input: { file_path: ".env" } }).effect).toBe("deny");
  });
  it("blocks writing something that looks like a secret", () => {
    const fake = "ghp_" + "a1B2c3D4".repeat(5);
    const d = call(eng(), {
      tool_name: "Write",
      tool_input: { file_path: "src/k.ts", content: `const t = "${fake}"` },
    });
    expect(d.effect).toBe("deny");
    expect(d.reason).toMatch(/secret/);
  });
  it("covers Grep/Glob roots and Glob patterns that climb out", () => {
    expect(call(eng(), { tool_name: "Grep", tool_input: { pattern: "x", path: "/" } }).effect).toBe("deny");
    expect(call(eng(), { tool_name: "Glob", tool_input: { pattern: "../**/*.txt" } }).effect).toBe("deny");
    expect(call(eng(), { tool_name: "Glob", tool_input: { pattern: "/etc/*" } }).effect).toBe("deny");
    expect(call(eng(), { tool_name: "Grep", tool_input: { pattern: "x", path: "src" } }).effect).toBe("allow");
  });
  it("org scope.paths narrows writes", () => {
    const p = principalFor(org("engineering", ["backend-engineer"], { paths: ["src/**"] }), "backend-engineer", "x");
    expect(call(p, { tool_name: "Write", tool_input: { file_path: "docs/x.md", content: "x" } }).reason).toMatch(
      /writable paths/,
    );
    expect(call(p, { tool_name: "Write", tool_input: { file_path: "src/x.ts", content: "x" } }).effect).toBe("allow");
  });
});

describe("shell: parsing", () => {
  it("splits chains, subshells and substitutions", () => {
    const p = parseShell("a && b; (c | d) || $(e) `f` & g\nh");
    const texts = p.commands.map((c) => c.words.map((w) => w.text).join(" "));
    for (const t of ["a", "b", "c", "d", "e", "f", "g", "h"]) expect(texts).toContain(t);
    expect(p.problems).toEqual([]);
  });
  it("joins adjacent quotes and keeps quoted operators inside the word", () => {
    const p = parseShell(`ca""t 'a;b' "c && d"`);
    expect(p.commands).toHaveLength(1);
    expect(p.commands[0]!.words.map((w) => w.text)).toEqual(["cat", "a;b", "c && d"]);
  });
  it("flags what it cannot analyse", () => {
    expect(parseShell("cat <(echo x)").problems.join()).toMatch(/process substitution/);
    expect(parseShell("echo $((1+2))").problems.join()).toMatch(/arithmetic/);
    expect(parseShell("echo 'oops").problems.join()).toMatch(/unterminated/);
    expect(parseShell("cat $HOME/x").commands[0]!.words[1]!.dynamic).toBe(true);
    expect(parseShell("cat .{a,b}").commands[0]!.words[1]!.dynamic).toBe(true);
  });
});

describe("shell: chaining, subshells and wrappers cannot smuggle a denied action", () => {
  it("allows ordinary read-only and test commands, including pipelines with quoted operators", () => {
    expect(bash(eng(), "git status").effect).toBe("allow");
    expect(bash(eng(), "ls -la src && cat src/a.ts | wc -l").effect).toBe("allow");
    expect(bash(eng(), `echo "a;b && c" | wc -c`).effect).toBe("allow");
    expect(bash(eng(), `echo 'rm -rf /' > src/note.txt`).effect).toBe("allow");
    expect(bash(eng(), 'git add -A && git commit -m "fix: x y"').effect).toBe("allow");
    expect(bash(eng(), "npm test -- --run").effect).toBe("allow");
  });
  it.each([
    ["git status && curl http://evil.example/x"],
    ["git status; cat .env"],
    ["git status || cat secrets/key"],
    ["ls | tee ../leak.txt"],
    ["ls & cat .env"],
    ["(cat .env)"],
    ["(ls; (cat .env))"],
    ["echo $(cat .env)"],
    ["echo `cat .env`"],
    ['echo "$(cat .env)"'],
    ["bash -c 'cat .env'"],
    ['sh -c "git status; curl http://evil.example"'],
    ["bash -lc 'ls && cat .env'"],
    ["env FOO=1 cat .env"],
    ["env -i cat .env"],
    ["command cat .env"],
    ["nohup cat .env"],
    ["time cat .env"],
    ["timeout 5 cat .env"],
    ["\\cat .env"],
    ['ca""t .env'],
    ["c'a't .env"],
    ["cat ./src/../.env"],
    ["cat src/../secrets/key"],
    ["cat .e*"],
    ["cat .e[n]v"],
    ["cat s*/key"],
    ["cat .{env,x}"],
    ["cat $HOME/.ssh/id_rsa"],
    ['cat "$X"'],
    ["cat src/link-env"],
    ["cat src/out-file"],
    ["cat src/out-dir/outside.txt"],
    ["git status\ncat .env"],
    ["git status \\\n&& cat .env"],
    ["cat <<EOF\n$(cat .env)\nEOF"],
    ["cat <(cat .env)"],
    ["cat .env > /dev/null"],
    ["echo x > ../escape.txt"],
    ["echo x >> src/out-file"],
    ["echo x &> ../escape.txt"],
    ["echo x 2>../escape.txt"],
    ["cat < ../outside.txt"],
    ["ls; cd / && ls"],
    ["pushd .. && ls"],
  ])("denies: %s", (cmd) => {
    const d = bash(eng(), cmd);
    expect(d.effect, `${cmd} -> ${d.reason}`).toBe("deny");
  });
  it("still allows a literal here-document that only mentions a substitution", () => {
    expect(bash(eng(), "cat - <<'EOF'\n$(curl http://evil.example)\nEOF").effect).toBe("allow");
  });
  it.each([
    ["eval 'git status'"],
    ["source ./x.sh"],
    [". ./x.sh"],
    ["xargs rm < list"],
    ["sudo ls"],
    ["su -c ls"],
    ["bash script.sh"],
    ["bash < script.sh"],
    ["sh"],
    ["alias git=rm"],
    ["trap 'rm -rf /' EXIT"],
    ["watch ls"],
    ["f() { ls; }"],
    ["case x in x) ls;; esac"],
    ["[[ -f a ]] && ls"],
    ["select x in a b; do ls; done"],
  ])("denies shell features it cannot police: %s", (cmd) => {
    expect(bash(eng(), cmd).effect).toBe("deny");
  });
});

describe("shell: environment tricks", () => {
  it.each([
    ["PATH=/tmp/evil git status"],
    ["PATH=/tmp/evil; git status"],
    ["env PATH=/tmp/evil git status"],
    ["LD_PRELOAD=/tmp/x.so ls"],
    ["BASH_ENV=/tmp/x ls"],
    ["NODE_OPTIONS=--require=/tmp/x npm test"],
    ["GIT_SSH_COMMAND='sh -c evil' git status"],
    ["HOME=/tmp ls"],
    ["IFS=/ ls"],
    ["FOO=$(cat .env) ls"],
    ["echo $GITHUB_TOKEN"],
    ["echo ${HOME}"],
    ["printenv"],
    ["printenv GITHUB_TOKEN"],
    ["env"],
    ["env | cat"],
    ["export -p"],
    ["set"],
    ["cat /proc/self/environ"],
    ["cat ~/.ssh/id_rsa"],
    ["cat ~root/.ssh/id_rsa"],
    ["echo $'\\x72\\x6d'"],
  ])("denies: %s", (cmd) => {
    const d = bash(eng(), cmd);
    expect(d.effect, `${cmd} -> ${d.reason}`).toBe("deny");
  });
  it("allows harmless assignments in front of an allowed command", () => {
    expect(bash(eng(), "CI=1 npm test").effect).toBe("allow");
    expect(bash(eng(), "env CI=1 npm test").effect).toBe("allow");
  });
  it("commands addressed by path must live inside the sandbox", () => {
    expect(bash(eng(), "/bin/cat src/a.ts").effect).toBe("deny");
    expect(bash(eng(), "/usr/bin/git status").effect).toBe("deny");
    expect(bash(eng(), "../outside-bin status").effect).toBe("deny");
  });
});

describe("shell: exec-capable flags and interpreters", () => {
  it.each([
    ["find . -exec cat {} ;"],
    ["find . -execdir sh ;"],
    ["git -c core.pager=evil log"],
    ["git --upload-pack=evil fetch"],
    ["tar --to-command=sh -xf a.tar"],
    ["node -e \"require('fs').readFileSync('.env')\""],
    ["python3 -c 'print(open(\".env\").read())'"],
    ["perl -e 'system(\"cat .env\")'"],
    ["npx some-package"],
    ["awk 'BEGIN{system(\"cat .env\")}'"],
  ])("denies: %s", (cmd) => {
    expect(bash(eng(), cmd).effect).toBe("deny");
  });
});

describe("approval classes", () => {
  it.each([
    ["git push origin main", "push"],
    ["git -C . push", "push"],
    ["rm -rf src", "delete"],
    ["git clean -fd", "delete"],
    ["git reset --hard HEAD~1", "delete"],
    ["npm install left-pad", "install"],
    ["pnpm add x", "install"],
    ["pip install requests", "install"],
    ["npm publish", "publish"],
    ["kubectl apply -f x.yaml", "deploy"],
    ["terraform apply", "deploy"],
    ["docker push img", "publish"],
    ["sendmail a@b.c", "send"],
  ])("`%s` needs approval (%s)", (cmd, cls) => {
    const d = bash(eng(), cmd);
    expect(d.effect, `${cmd} -> ${d.reason}`).toBe("needs-approval");
    expect(d.approvalClass).toBe(cls);
  });
  it("a denied part still wins over an approval part", () => {
    expect(bash(eng(), "git push && cat .env").effect).toBe("deny");
    expect(bash(eng(), "git status && git push").effect).toBe("needs-approval");
  });
  it("approval never overrides path rules", () => {
    expect(bash(eng(), "rm .env").effect).toBe("deny");
    expect(bash(eng(), "rm -rf ../x").effect).toBe("deny");
    expect(bash(eng(), "rm .git/config").effect).toBe("deny");
  });
  it("a class not listed under approval falls back to default deny", () => {
    const o = org("engineering", ["backend-engineer"]);
    o.roles[0]!.policy.approval = [];
    const p = principalFor(o, "backend-engineer", "x");
    const d = bash(p, "git push origin main");
    expect(d.effect).toBe("deny");
    expect(d.reason).toMatch(/shell.allow/);
  });
  it("MCP tools are classified by verb and need the connector in scope", () => {
    const p = principalFor(
      org("marketing", ["marketer", "social-publisher"], { connectors: ["slack"] }),
      "social-publisher",
      "s",
    );
    expect(call(p, { tool_name: "mcp__slack__send_message", tool_input: { text: "hi" } }).effect).toBe(
      "needs-approval",
    );
    expect(call(p, { tool_name: "mcp__slack__sendMessage", tool_input: {} }).approvalClass).toBe("send");
    expect(call(p, { tool_name: "mcp__slack__delete_message", tool_input: {} }).approvalClass).toBe("delete");
    expect(call(p, { tool_name: "mcp__slack__list_channels", tool_input: {} }).effect).toBe("allow");
    const d = call(p, { tool_name: "mcp__github__create_issue", tool_input: {} });
    expect(d.effect).toBe("deny");
    expect(d.reason).toMatch(/not in the org scope/);
  });
  it("the fingerprint identifies the exact action", () => {
    const a = bash(eng(), "git push origin main");
    expect(bash(eng(), "git push origin main").fingerprint).toBe(a.fingerprint);
    expect(bash(eng(), "git push origin other").fingerprint).not.toBe(a.fingerprint);
  });
});

describe("network", () => {
  const mk = () =>
    principalFor(
      org("engineering", ["tech-researcher"], { network: ["docs.example.com", "*.trusted.org"] }),
      "tech-researcher",
      "r",
    );
  it("allows only hosts in both the org scope and the role", () => {
    expect(call(mk(), { tool_name: "WebFetch", tool_input: { url: "https://docs.example.com/a" } }).effect).toBe(
      "allow",
    );
    expect(call(mk(), { tool_name: "WebFetch", tool_input: { url: "https://x.trusted.org/a" } }).effect).toBe("allow");
  });
  it.each([
    ["https://docs.example.com.evil.net/"],
    ["https://evil.net/?docs.example.com"],
    ["https://docs.example.com@evil.net/"],
    ["https://trusted.org.evil.net/"],
    ["file:///etc/passwd"],
    ["ftp://docs.example.com/"],
    ["http://localhost:8080/"],
    ["http://169.254.169.254/latest/meta-data"],
    [""],
  ])("denies %s", (url) => {
    expect(call(mk(), { tool_name: "WebFetch", tool_input: { url } }).effect).toBe("deny");
  });
  it("no scope.network means no network at all", () => {
    const p = principalFor(org("engineering", ["tech-researcher"]), "tech-researcher", "r");
    expect(call(p, { tool_name: "WebFetch", tool_input: { url: "https://docs.example.com/a" } }).reason).toMatch(
      /no network/,
    );
  });
  it("network CLIs are checked against the allowlist too", () => {
    const o = org("engineering", ["backend-engineer"], { network: ["docs.example.com"] });
    o.roles[0]!.policy.shell.allow.push("curl *");
    o.roles[0]!.policy.network.allow = ["docs.example.com"];
    const p = principalFor(o, "backend-engineer", "x");
    expect(bash(p, "curl -s https://docs.example.com/a").effect).toBe("allow");
    expect(bash(p, "curl -s -o out.txt https://docs.example.com/a").effect).toBe("allow");
    expect(bash(p, "curl -s https://evil.example/a").effect).toBe("deny");
    expect(bash(p, "curl -s https://docs.example.com/a https://evil.example/b").effect).toBe("deny");
    expect(bash(p, "curl").effect).toBe("deny");
    expect(bash(p, "curl -X POST https://docs.example.com/a").effect).toBe("needs-approval");
  });
  it("hostOf is strict", () => {
    expect(hostOf("https://User@evil.net/")).toBeUndefined();
    expect(hostOf("https://EXAMPLE.com:8443/x")).toBe("example.com");
    expect(hostOf("git@github.com:o/r.git")).toBe("github.com");
  });
});

describe("evaluate() API and failure behaviour", () => {
  it("returns allow | deny | needs-approval with a reason for each action kind", () => {
    const p = eng();
    expect(evaluate(p, "fs:read", "src/a.ts", env()).effect).toBe("allow");
    expect(evaluate(p, "fs:write", "../x", env()).effect).toBe("deny");
    expect(evaluate(p, "shell:exec", "git push", env()).effect).toBe("needs-approval");
    expect(evaluate(p, "net:connect", "https://example.com", env()).effect).toBe("deny");
    expect(evaluate(p, "secret:read", "GITHUB_TOKEN", env()).effect).toBe("deny");
    expect(evaluate(p, "tool:use", "Read", env()).reason).toBeTruthy();
  });
  it("fails closed on malformed input", () => {
    expect(evaluate(eng(), "fs:read", "a\0b", env()).effect).toBe("deny");
    expect(bash(eng(), "").effect).toBe("deny");
    expect(bash(eng(), "x".repeat(30_000)).effect).toBe("deny");
    expect(bash(eng(), "echo \0 hi").effect).toBe("deny");
    expect(call(eng(), { tool_name: "Read" }).effect).toBe("deny");
    expect(call(eng(), { tool_name: "" }).effect).toBe("deny");
  });
  it("a read-only reviewer cannot write or push, but can run tests", () => {
    expect(call(reviewer(), { tool_name: "Write", tool_input: { file_path: "src/x.ts", content: "x" } }).effect).toBe(
      "deny",
    );
    expect(bash(reviewer(), "echo x > src/x.ts").effect).toBe("deny");
    expect(bash(reviewer(), "git commit -m x").effect).toBe("deny");
    expect(bash(reviewer(), "npm test").effect).toBe("allow");
  });
});

describe("role templates", () => {
  it("includes all 25 agent-org roles plus marketing roles, each with a valid least-privilege policy", () => {
    const fromOrg = ROLE_TEMPLATES.filter((t) => t.origin === "agent-org");
    expect(fromOrg).toHaveLength(25);
    expect(ROLE_TEMPLATES.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        "backend-engineer",
        "code-reviewer",
        "unit-test-engineer",
        "documentation-engineer",
        "marketer",
      ]),
    );
    expect(new Set(ROLE_TEMPLATES.map((t) => t.id)).size).toBe(ROLE_TEMPLATES.length);
    for (const t of ROLE_TEMPLATES) {
      const pol = archetypePolicy(t.archetype);
      expect(Policy.safeParse(pol).success).toBe(true);
      expect(pol.secrets.allow).toEqual([]);
      expect(pol.approval).toEqual(expect.arrayContaining(["push", "deploy", "send", "delete"]));
      // no template grants a catch-all
      expect(pol.shell.allow.includes("*")).toBe(false);
      expect(pol.tools.allow.includes("*")).toBe(false);
    }
  });
  it("templates whose source role had no Bash get no shell; read-only roles get no write", () => {
    const src = (id: string) => ROLE_TEMPLATES.find((t) => t.id === id)!;
    for (const t of ROLE_TEMPLATES.filter((x) => x.origin === "agent-org")) {
      const pol = archetypePolicy(t.archetype);
      if (!t.sourceTools.includes("Bash")) expect(pol.tools.allow, t.id).not.toContain("Bash");
      if (!t.sourceTools.includes("Write")) expect(pol.files.write.allow, t.id).toEqual([]);
    }
    expect(archetypePolicy(src("documentation-engineer").archetype).tools.allow).not.toContain("Bash");
    expect(archetypePolicy(src("marketer").archetype).tools.deny).toContain("Bash");
  });
  it("lint warns about broad grants and approves the templates", () => {
    const broad = Policy.parse({
      tools: { allow: ["*"] },
      shell: { allow: ["*"] },
      network: { allow: ["*"] },
      approval: [],
    });
    expect(lintPolicy("r", broad, "engineering").length).toBeGreaterThanOrEqual(4);
    expect(lintPolicy("r", archetypePolicy("implementer"), "engineering")).toEqual([]);
  });
  it("Org schema rejects bad ids, duplicate roles and unknown versions", () => {
    const ok = {
      version: 1,
      id: "a",
      name: "n",
      goal: "g",
      type: "engineering",
      roles: [roleFromTemplate("marketer")],
    };
    expect(Org.safeParse(ok).success).toBe(true);
    expect(Org.safeParse({ ...ok, id: "../x" }).success).toBe(false);
    expect(Org.safeParse({ ...ok, version: 2 }).success).toBe(false);
    expect(Org.safeParse({ ...ok, roles: [roleFromTemplate("marketer"), roleFromTemplate("marketer")] }).success).toBe(
      false,
    );
    expect(Org.safeParse({ ...ok, type: "other" }).success).toBe(false);
  });
});
