#!/usr/bin/env bash
# Seeds a project with sample trajectories so the UI is non-empty — no agent, no network, no cost.
# Replays the raw Claude Code hook payloads in fixtures/ through `evolve hook claude`, then derives
# lessons and candidate skills with the offline mock provider. These are fixture data, not real sessions.
#
#   scripts/seed-sample.sh /path/to/empty-dir
set -euo pipefail
dir="${1:?usage: scripts/seed-sample.sh <dir>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
evolve() { node "$here/packages/cli/dist/bin.js" "$@"; }
mkdir -p "$dir" && cd "$dir" && dir="$PWD"
evolve init
for f in pnpm-failure user-correction multi-step; do
  sed "s#/repo/demo#$dir#g" "$here/fixtures/$f.jsonl" | while IFS= read -r line; do
    printf '%s' "$line" | evolve hook claude
  done
done
evolve reflect --provider mock
evolve forge
evolve status
