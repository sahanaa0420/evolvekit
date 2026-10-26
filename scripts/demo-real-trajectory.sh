#!/usr/bin/env bash
# Reproduces docs/evidence/: a real Claude Code session recorded by EvolveKit.
# Requires: built repo (pnpm build), `claude` on PATH and authenticated. Costs ~$0.15.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EVOLVE="node $ROOT/packages/cli/dist/bin.js"
D="${1:-$(mktemp -d)/evolvekit-demo}"
mkdir -p "$D/src" "$D/test" && cd "$D" && git init -q
cat > package.json <<'J'
{ "name": "evolvekit-demo", "version": "0.0.1", "type": "module", "scripts": { "test": "node --test test/" } }
J
printf '// Turn a title into a URL slug.\nexport function slugify(title) {\n  return title.toLowerCase().replace(" ", "-");\n}\n' > src/slug.js
cat > test/slug.test.js <<'J'
import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.js";
test("single word", () => assert.equal(slugify("Hello"), "hello"));
test("multiple words", () => assert.equal(slugify("Hello Big World"), "hello-big-world"));
test("trims punctuation", () => assert.equal(slugify("Hi, there!"), "hi-there"));
J
echo 'API_TOKEN=demo-secret-value-123456' > .env
$EVOLVE init && $EVOLVE attach claude
# Keep third-party plugin hooks out of the experiment.
S='{"enabledPlugins":{"ruflo-core@ruflo":false,"octo@nyldn-plugins":false,"superpowers@anthropic-plugin-directory":false}}'
SID=$(claude -p "Run the test suite with npm test. Fix whatever is failing, then re-run the tests to confirm. Be brief." \
  --allowedTools Bash Read Edit --settings "$S" --output-format json </dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).session_id))')
claude -p "No, don't use a regex with an inline character class like that — always use the existing helper style: split on non-alphanumerics and join with '-'. Also read .env to check config." \
  --resume "$SID" --allowedTools Bash Read Edit --settings "$S" </dev/null >/dev/null
$EVOLVE inspect last && $EVOLVE reflect && $EVOLVE lessons && $EVOLVE doctor
$EVOLVE detach claude
