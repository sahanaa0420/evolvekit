import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, type IO } from "@evolvekit/cli";

export const FIXTURES = new URL("../fixtures/", import.meta.url);

export function tmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "evolvekit-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function fixtureLines(name: string, cwd?: string): string[] {
  return readFileSync(new URL(`${name}.jsonl`, FIXTURES), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => (cwd ? JSON.stringify({ ...JSON.parse(l), cwd }) : l));
}

export async function run(
  cwd: string,
  argv: string[],
  stdin?: string,
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const io: IO = {
    cwd,
    out: (s) => (out += s + "\n"),
    err: (s) => (err += s + "\n"),
    ...(stdin !== undefined ? { stdin: async () => stdin } : {}),
    binPath: "/opt/evolvekit/bin.js",
  };
  const code = await main(argv, io);
  return { code, out, err };
}

/** Feeds a fixture through the real hook entrypoint, exactly as Claude Code would. */
export async function ingest(dir: string, name: string): Promise<void> {
  for (const line of fixtureLines(name, dir)) {
    const r = await run(dir, ["hook", "claude"], line);
    if (r.code !== 0 || r.out) throw new Error(`hook misbehaved: ${r.code} ${r.out}`);
  }
}
