import { AGENT_ORG_ROLES } from "./role-sources.generated.js";
import { Policy, type OrgType, type Role } from "./schema.js";

export type Archetype =
  | "analyst"
  | "coordinator"
  | "reviewer"
  | "implementer"
  | "infra"
  | "tester"
  | "docs"
  | "release"
  | "researcher"
  | "marketer"
  | "publisher";

export interface RoleTemplate {
  id: string;
  title: string;
  description: string;
  archetype: Archetype;
  /** `agent-org` for the 25 imported roles, `evolvekit` for the additions (marketing). */
  origin: "agent-org" | "evolvekit";
  /** The tools the source role declared (informational). */
  sourceTools: string[];
  boundaries: string;
  types: OrgType[];
}

const READ_TOOLS = ["Read", "Grep", "Glob", "Skill", "TodoWrite"];
const EDIT_TOOLS = [...READ_TOOLS, "Edit", "MultiEdit", "Write"];
const CODE_INTERPRETERS_INLINE = [
  "node -e*",
  "node --eval*",
  "node -p*",
  "node --print*",
  "node --input-type*",
  "python -c*",
  "python3 -c*",
  "python* -c*",
  "perl -e*",
  "perl -E*",
  "ruby -e*",
  "php -r*",
  "deno eval*",
  "bun -e*",
  "bun --eval*",
  "lua -e*",
  "npm exec*",
  "npx *",
];
const READ_ONLY_SHELL = [
  "pwd",
  "ls*",
  "cat *",
  "head *",
  "tail *",
  "wc *",
  "grep *",
  "rg *",
  "find *",
  "tree*",
  "diff *",
  "sort *",
  "uniq *",
  "cut *",
  "file *",
  "stat *",
  "du *",
  "echo *",
  "true",
  "false",
  "test *",
  "[ *",
  "jq *",
  "basename *",
  "dirname *",
  "realpath *",
  "git status*",
  "git diff*",
  "git log*",
  "git show*",
  "git blame*",
  "git branch",
  "git branch --list*",
  "git remote",
  "git remote -v",
  "git remote get-url *",
  "git ls-files*",
  "git rev-parse*",
  "git grep*",
];
const TEST_SHELL = [
  "npm test*",
  "npm run *",
  "pnpm test*",
  "pnpm run *",
  "pnpm -s *",
  "pnpm exec *",
  "yarn test*",
  "yarn run *",
  "node --test*",
  "node *.mjs",
  "node *.js",
  "node *.cjs",
  "vitest*",
  "jest*",
  "pytest*",
  "python -m pytest*",
  "python3 -m pytest*",
  "go test*",
  "cargo test*",
  "cargo check*",
  "cargo build*",
  "make test*",
  "make check*",
  "make build*",
  "tsc*",
  "eslint*",
  "prettier --check*",
  "ruff*",
  "mypy*",
  "gitleaks*",
];
const WRITE_SHELL = [
  "mkdir *",
  "touch *",
  "cp *",
  "mv *",
  "git add*",
  "git commit*",
  "git restore*",
  "git stash list*",
  "git stash show*",
  "git checkout -b *",
  "git switch -c *",
];
const APPROVAL = ["push", "deploy", "send", "delete", "publish", "install"] as const;

const TEST_PATHS = [
  "test/**",
  "tests/**",
  "__tests__/**",
  "e2e/**",
  "spec/**",
  "**/*.test.*",
  "**/*.spec.*",
  "**/__snapshots__/**",
  "**/conftest.py",
  "**/test_*.py",
  "**/*_test.go",
];
const DOC_PATHS = ["docs/**", "**/*.md", "**/*.mdx", "**/*.rst", "README*", "CHANGELOG*", "LICENSE*"];
const INFRA_PATHS = [
  "infra/**",
  "deploy/**",
  "terraform/**",
  "k8s/**",
  "helm/**",
  "Dockerfile*",
  "docker-compose*",
  "Makefile",
  ".github/**",
  ".gitlab-ci.yml",
  "scripts/**",
  "ci/**",
];
const CONTENT_PATHS = ["drafts/**", "content/**", "marketing/**", "campaigns/**", "copy/**", "reports/**"];
const PROTECTED_FOR_CODE = [
  "**/.env*",
  "**/*.pem",
  "**/*.key",
  ".github/**",
  "infra/**",
  "deploy/**",
  "terraform/**",
  "Dockerfile*",
];

const policy = (p: {
  tools: string[];
  read?: string[];
  readDeny?: string[];
  write?: string[];
  writeDeny?: string[];
  shell?: string[];
  shellDeny?: string[];
  network?: string[];
  toolsDeny?: string[];
}): Policy =>
  Policy.parse({
    tools: { allow: p.tools, deny: p.toolsDeny ?? [] },
    files: {
      read: { allow: p.read ?? ["**"], deny: p.readDeny ?? [] },
      write: { allow: p.write ?? [], deny: p.writeDeny ?? [] },
    },
    shell: { allow: p.shell ?? [], deny: p.shellDeny ?? [] },
    secrets: { allow: [], deny: ["*"] },
    network: { allow: p.network ?? [], deny: [] },
    approval: [...APPROVAL],
  });

/** The policy a template archetype grants. Least privilege: nothing beyond what the role's job needs. */
export function archetypePolicy(a: Archetype): Policy {
  switch (a) {
    case "analyst":
      return policy({ tools: READ_TOOLS });
    case "coordinator":
      return policy({ tools: [...READ_TOOLS, "Bash"], shell: ["git status*", "git log*", "git diff*", "ls*", "pwd"] });
    case "reviewer":
      return policy({
        tools: [...READ_TOOLS, "Bash"],
        shell: [...READ_ONLY_SHELL, ...TEST_SHELL],
        shellDeny: CODE_INTERPRETERS_INLINE,
      });
    case "implementer":
      return policy({
        tools: [...EDIT_TOOLS, "Bash"],
        write: ["**"],
        writeDeny: PROTECTED_FOR_CODE,
        shell: [...READ_ONLY_SHELL, ...TEST_SHELL, ...WRITE_SHELL],
        shellDeny: CODE_INTERPRETERS_INLINE,
      });
    case "infra":
      return policy({
        tools: [...EDIT_TOOLS, "Bash"],
        write: [...INFRA_PATHS, "package.json"],
        writeDeny: ["**/.env*", "**/*.pem", "**/*.key"],
        shell: [...READ_ONLY_SHELL, ...TEST_SHELL, ...WRITE_SHELL],
        shellDeny: CODE_INTERPRETERS_INLINE,
      });
    case "tester":
      return policy({
        tools: [...EDIT_TOOLS, "Bash"],
        write: TEST_PATHS,
        shell: [...READ_ONLY_SHELL, ...TEST_SHELL, "git add*", "git commit*", "mkdir *", "touch *"],
        shellDeny: CODE_INTERPRETERS_INLINE,
      });
    case "docs":
      return policy({ tools: EDIT_TOOLS, write: DOC_PATHS });
    case "release":
      return policy({
        tools: [...READ_TOOLS, "Bash"],
        shell: [
          ...READ_ONLY_SHELL,
          "git tag",
          "git tag --list*",
          "git describe*",
          "git push*",
          "npm publish*",
          "pnpm publish*",
          "gh *",
        ],
        shellDeny: CODE_INTERPRETERS_INLINE,
      });
    case "researcher":
      return policy({ tools: [...READ_TOOLS, "WebSearch", "WebFetch"], network: ["*"] });
    case "marketer":
      return policy({
        tools: [...READ_TOOLS, "Edit", "Write", "WebSearch", "WebFetch", "mcp__*"],
        read: ["**"],
        write: CONTENT_PATHS,
        network: ["*"],
        toolsDeny: ["Bash", "BashOutput", "KillShell"],
      });
    case "publisher":
      return policy({
        tools: [...READ_TOOLS, "Write", "mcp__*"],
        write: ["drafts/**", "reports/**"],
        toolsDeny: ["Bash", "BashOutput", "KillShell", "WebFetch"],
      });
  }
}

const EXTRA: Omit<RoleTemplate, "origin" | "sourceTools">[] = [
  {
    id: "marketer",
    title: "Marketing Strategist",
    description:
      "Plans campaigns, researches audiences and competitors, drafts positioning and copy. No shell; connectors only for anything external.",
    archetype: "marketer",
    boundaries: "Draft only in drafts/ or content/. Never publish or send; hand over to the publisher.",
    types: ["marketing", "custom"],
  },
  {
    id: "copywriter",
    title: "Copywriter",
    description: "Writes and edits marketing copy, landing pages, emails and posts as drafts.",
    archetype: "docs",
    boundaries: "Edit only copy and documentation files. No shell.",
    types: ["marketing", "custom"],
  },
  {
    id: "social-publisher",
    title: "Social and Outreach Publisher",
    description: "Posts and sends through connectors. Every send or post goes through human approval.",
    archetype: "publisher",
    boundaries: "Only connector tools. Sending, posting, replying and deleting need approval.",
    types: ["marketing", "custom"],
  },
  {
    id: "seo-analyst",
    title: "SEO and Market Analyst",
    description: "Researches keywords, competitors and sources on the allowed hosts and writes reports.",
    archetype: "researcher",
    boundaries: "Read-only apart from a reports/ folder; network limited to the org allowlist.",
    types: ["marketing", "custom"],
  },
];

const typesFor = (a: Archetype): OrgType[] =>
  a === "tester"
    ? ["engineering", "testing", "custom"]
    : a === "docs" || a === "researcher" || a === "analyst"
      ? ["engineering", "testing", "marketing", "custom"]
      : ["engineering", "testing", "custom"];

export const ROLE_TEMPLATES: RoleTemplate[] = [
  ...AGENT_ORG_ROLES.map((r): RoleTemplate => ({
    id: r.id,
    title: r.title,
    description: r.description,
    archetype: r.archetype as Archetype,
    origin: "agent-org",
    sourceTools: r.sourceTools,
    boundaries: r.boundaries,
    types: typesFor(r.archetype as Archetype),
  })),
  ...EXTRA.map((e): RoleTemplate => ({ ...e, origin: "evolvekit", sourceTools: [] })),
];

export const getTemplate = (id: string): RoleTemplate | undefined => ROLE_TEMPLATES.find((t) => t.id === id);

/** Instantiates a role (with a fresh copy of the template policy) that the user may then edit. */
export function roleFromTemplate(templateId: string, id = templateId): Role {
  const t = getTemplate(templateId);
  if (!t) throw new Error(`unknown role template "${templateId}"`);
  return {
    id,
    title: t.title,
    description: t.description.slice(0, 600),
    template: t.id,
    policy: archetypePolicy(t.archetype),
  };
}

export interface PolicyWarning {
  role: string;
  message: string;
}

/** Non-fatal advice shown by `evolve org validate` and in the permissions editor. */
export function lintPolicy(roleId: string, p: Policy, type: OrgType): PolicyWarning[] {
  const w = (message: string) => ({ role: roleId, message });
  const out: PolicyWarning[] = [];
  if (p.shell.allow.some((x) => x === "*" || x === "* *")) out.push(w("shell.allow contains a catch-all pattern"));
  if (
    p.shell.allow.some((x) => /^(node|python3?|perl|ruby|bash|sh)\b/.test(x) && x.includes("*")) &&
    !p.shell.deny.some((x) => /-e|-c/.test(x))
  )
    out.push(w("an interpreter is allowed without denying inline code (-e/-c): it can run arbitrary code"));
  if (p.files.write.allow.includes("**") && !p.files.write.deny.length)
    out.push(w("writes are allowed everywhere with no deny list"));
  if (p.network.allow.includes("*")) out.push(w("network.allow is *: restrict hosts in the org scope"));
  if (p.tools.allow.includes("*")) out.push(w("tools.allow is *"));
  if (p.secrets.allow.length) out.push(w("secrets.allow grants access to credential files or environment values"));
  const missing = (["push", "deploy", "send", "delete", "publish", "install"] as const).filter(
    (c) => !p.approval.includes(c),
  );
  if (missing.length) out.push(w(`no human approval required for: ${missing.join(", ")}`));
  if (type === "marketing" && p.tools.allow.some((t) => t === "Bash" || t === "*"))
    out.push(w("marketing orgs never get a shell: Bash is blocked regardless"));
  return out;
}
