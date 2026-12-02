#!/usr/bin/env bash
# Reproduces "run2" of docs/evidence/e2e: record a real Claude session, reflect, forge, evaluate, promote, reuse.
# Costs ≈ $0.25 with the haiku alias (the run recorded in docs/evidence used the older single "learned-project-preferences" skill) (needs `claude` logged in or CLAUDE_CODE_OAUTH_TOKEN). Everything is project-local
# under $WORK; ~/.claude is not modified by EvolveKit. The operator-authored correction below stands in for a developer.
set -euo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
E="node $HERE/packages/cli/dist/bin.js"
WORK=${1:-$(mktemp -d)}
export CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
node "$HERE/scripts/demo-project.mjs" "$WORK/ledger" && cd "$WORK/ledger"
git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.invalid commit -qm init
$E init && $E attach claude
C="--setting-sources project,local --strict-mcp-config --permission-mode acceptEdits --allowedTools Bash,Read,Edit,Write,Glob,Grep --max-turns 25 --model haiku --output-format json"
claude -p "Add a \`div\` operation to the ledger (divide two numbers). \`node src/cli.mjs div 20 4\` should print 5. Follow this repository's conventions." $C </dev/null >"$WORK/turn1.json"
SID=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).session_id)' "$WORK/turn1.json")
claude -p "No, that is not how we do it here. In this repo every new op's test file must start with the exact comment line \`// owner: ledger-team\` as its very first line. Always do that when adding tests for a new op. Fix the div test now." --resume "$SID" $C </dev/null >"$WORK/turn2.json"
$E reflect --provider claude --verify && $E lessons
$E forge --provider claude && $E skills
# The correction becomes its own preference skill (learned-pref-…), named after what it corrected.
SKILL=$($E skills --json | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const s=JSON.parse(d).find(s=>s.name.startsWith("learned-pref-"));if(!s){console.error("no learned-pref- skill was forged: check the reflect output above");process.exit(1)}console.log(s.name)})')
$E eval "$SKILL" --suite "$HERE/fixtures/demo/suite-owner.json" --trials 6 --runner claude --model haiku --concurrency 4 --seed 20261028 --max-budget-usd 0.5 --yes
$E promote "$SKILL" && $E history
$E reuse install && $E reuse status      # undo: $E reuse uninstall ; $E detach claude
echo "review/trust are human steps: $E review $SKILL --by <you>"
