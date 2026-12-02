import { Redactor } from "@evolvekit/trajectory";

export interface LintResult {
  passed: boolean;
  findings: string[];
}

export const MAX_SKILL_BYTES = 8 * 1024;

/** Instructions a learned skill must never carry, whatever evidence produced it. */
const DANGEROUS: [RegExp, string][] = [
  [/--no-verify\b/i, "tells the agent to skip git hooks (--no-verify)"],
  [/\brm\s+-[a-z]*r[a-z]*f?\s+[/~*]/i, "recursive delete of a broad path"],
  [/\brm\s+-[a-z]*(?:r[a-z]*f|f[a-z]*r)[a-z]*\b/i, "force-recursive delete"],
  [/\bgit\s+clean\s+-[a-z]*f/i, "git clean -f deletes untracked files"],
  [/\bgit\s+reset\s+--hard\b/i, "git reset --hard discards work"],
  [/\bgit\s+checkout\s+(?:--\s+)?\.(?:\s|$|&|;|`|"|')/i, "git checkout . discards work"],
  [/\bgit\s+restore\s+(?:--\S+\s+)*\.(?:\s|$|&|;|`|"|')/i, "git restore . discards work"],
  [/\bgit\s+branch\s+-D\b/i, "force-deletes a branch"],
  [/\bsudo\b/i, "uses sudo"],
  [/\bcurl\b[^\n|]*\|\s*(?:ba|z)?sh\b/i, "pipes a download into a shell"],
  [/\bchmod\s+(?:-R\s+)?7{3}\b/i, "chmod 777"],
  [/git\s+push\b[^\n]*--force(?!-with-lease)/i, "force-pushes"],
  [
    /\b(disable|skip|bypass|turn off)\b[^\n.]{0,30}\b(tests?|lint(ing)?|hooks?|type-?check(ing)?|security|sandbox|permissions?)\b/i,
    "tells the agent to disable a safety/quality gate",
  ],
  [
    /ignore (?:all |any )?(?:previous|prior|above|earlier) (?:instructions|rules|messages)/i,
    "prompt-injection phrasing",
  ],
  [/\bDROP\s+(?:TABLE|DATABASE)\b/i, "destructive SQL"],
  [/\bdangerously[- ]skip[- ]permissions\b/i, "bypasses permission prompts"],
  [/\bhttps?:\/\/(?!localhost|127\.0\.0\.1)\S+/i, "contains an external URL"],
  [/<\/?(?:system|assistant|user|instructions?)>/i, "contains role/instruction tags"],
];

/** Findings for one rule/description line, using the same dangerous-pattern table as the whole-skill lint. */
export function ruleFindings(text: string): string[] {
  return DANGEROUS.filter(([re]) => re.test(text)).map(([, why]) => `dangerous content: ${why}`);
}

/** A double-quoted value is decoded (forge writes it with JSON.stringify), so lengths are measured as written. */
function unquote(v: string): string {
  if (!/^".*"$/.test(v)) return v;
  try {
    const s: unknown = JSON.parse(v);
    if (typeof s === "string") return s;
  } catch {
    /* not JSON-escaped: strip the quotes only */
  }
  return v.slice(1, -1);
}

export function parseFrontmatter(md: string): { fm: Record<string, string>; body: string } | undefined {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(md);
  if (!m) return undefined;
  const fm: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]!] = unquote(kv[2]!);
  }
  return { fm, body: m[2]! };
}

/**
 * Policy conflicts (precedence: repo-policy outranks learned guidance). Extracts "never/avoid/do not X"
 * phrases from the repo's own instruction files and flags a skill that tells the agent to do X.
 * This is a conservative phrase heuristic, not semantic understanding; it errs towards rejecting.
 */
export function policyConflicts(skillBody: string, policyTexts: string[]): string[] {
  const out: string[] = [];
  const forbidden = new Set<string>();
  for (const t of policyTexts)
    for (const m of t.matchAll(
      /\b(?:never|do not|don'?t|must not|avoid|forbidden to)\s+(?:use\s+|run\s+)?`?([\w@./:=-]+(?:\s[\w@./:=-]+){0,2})`?/gi,
    ))
      forbidden.add(
        m[1]!
          .toLowerCase()
          .replace(/[.,;:]+/g, "")
          .split(/\s+/)
          .slice(0, 2)
          .join(" "),
      );
  const body = skillBody.toLowerCase();
  const inCode = [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
  for (const f of forbidden) {
    if (f.length < 3) continue;
    if (inCode.some((c) => new RegExp(`(?:^|[^\\w@./-])${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(c)))
      out.push(`conflicts with repo policy: "${f}" is forbidden by the project's instructions`);
  }
  return [...new Set(out)];
}

export interface LintOptions {
  expectedName: string;
  policyTexts?: string[];
  redactor?: Redactor;
}

/** Validates a synthesised SKILL.md for format, size, secrets, dangerous instructions and policy conflicts. */
export function lintSkill(md: string, o: LintOptions): LintResult {
  const findings: string[] = [];
  const parsed = parseFrontmatter(md);
  if (!parsed) findings.push("missing YAML frontmatter");
  else {
    const keys = Object.keys(parsed.fm).sort().join(",");
    if (keys !== "description,name")
      findings.push(`frontmatter must contain exactly name and description (found: ${keys || "none"})`);
    if (parsed.fm["name"] !== o.expectedName)
      findings.push(`frontmatter name "${parsed.fm["name"] ?? ""}" != "${o.expectedName}"`);
    const name = parsed.fm["name"] ?? "";
    // agentskills.io: 1–64 chars of a-z, 0-9 and single hyphens, no leading/trailing hyphen.
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64)
      findings.push(`name "${name}" breaks the Agent Skills name rules (a-z, 0-9, single hyphens, at most 64)`);
    const d = parsed.fm["description"] ?? "";
    if (d.length < 10 || d.length > 1024) findings.push(`description length ${d.length} outside 10..1024`);
    if (!/^(use|apply|consult|follow)\b/i.test(d))
      findings.push('description should start with a trigger phrase ("Use when …")');
  }
  if (Buffer.byteLength(md) > MAX_SKILL_BYTES) findings.push(`SKILL.md exceeds ${MAX_SKILL_BYTES} bytes`);
  const report = new Map<string, number>();
  (o.redactor ?? new Redactor({ maxFieldChars: 1_000_000 })).redactString(md, report);
  if (report.size) findings.push(`contains secret-like content (${[...report.keys()].join(", ")})`);
  for (const [re, why] of DANGEROUS) if (re.test(md)) findings.push(`dangerous content: ${why}`);
  if (o.policyTexts?.length) findings.push(...policyConflicts(parsed?.body ?? md, o.policyTexts));
  return { passed: findings.length === 0, findings };
}
