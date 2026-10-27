import yaml from "js-yaml";
import { Org, ORG_SCHEMA_VERSION } from "@evolvekit/policy";
import { OrgError } from "./layout.js";

const HEADER = `# EvolveKit org definition (version ${ORG_SCHEMA_VERSION}).
# Roles are default-deny policies: anything not allowed is denied, an explicit deny always wins.
# Edit with \`evolve org\` or in \`evolve ui\`; \`evolve org validate\` checks it.
`;

/** Parses with the JSON-compatible YAML schema (no tags, no custom types) and validates with zod. */
export function parseOrgYaml(text: string): Org {
  let raw: unknown;
  try {
    raw = yaml.load(text, { schema: yaml.JSON_SCHEMA });
  } catch (e) {
    throw new OrgError(`org.yaml is not valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = Org.safeParse(raw);
  if (!r.success)
    throw new OrgError(
      "org.yaml is invalid:\n" +
        r.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n"),
    );
  return r.data;
}

export function stringifyOrg(org: Org): string {
  const checked = Org.parse(org);
  return HEADER + yaml.dump(checked, { lineWidth: 110, noRefs: true });
}
