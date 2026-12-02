# `.agentlearn/` protocol, schemaVersion 0.1

Status: **draft**. Normative schemas live in `packages/protocol/src/index.ts` (artifacts) and `packages/trajectory/src/events.ts` (events); this document explains them. Where they disagree, the code wins and this doc has a bug.

## Directory layout

```
.agentlearn/
  manifest.json            # required; identifies the dir and its schemaVersion
  .gitignore               # written by `evolve init`: raw data stays local
  trajectories/<ses>.jsonl # append-only events, one JSON object per line   (private)
  index.sqlite             # derived index; deletable; rebuilt from JSONL    (private)
  lessons/<les_id>.json    # one lesson per file                             (shareable)
  skills/                  # reserved for promoted skills (SKILL.md dirs)    (shareable)
  logs/  backups/          # operational                                     (private)
  attach-claude.json       # adapter state for reversible detach
.agentlearnignore          # project root; gitignore syntax; paths whose contents are never recorded
```

## Versioning

`schemaVersion` is `"MAJOR.MINOR"`. Readers accept the same major and a minor ≤ their own (`isCompatibleSchemaVersion`). Minor versions are additive only: new optional fields or new enum members that old readers may treat as unknown. Anything else bumps the major. Every event and artifact carries its own `schemaVersion`.

## Trajectory event (envelope)

| field         | type                                | notes                                          |
| ------------- | ----------------------------------- | ---------------------------------------------- |
| schemaVersion | "0.1"                               |                                                |
| id            | `evt_` + 26 base32                  | time-sortable (ULID-like)                      |
| sessionId     | `ses_` + 20 hex                     | `sha256(host ∖0 hostSessionId)`, deterministic |
| seq           | int ≥ 0                             | contiguous per session, assigned by store      |
| ts            | ISO-8601 UTC                        |                                                |
| host          | {name, version?}                    | e.g. `claude-code`                             |
| source        | {hostSessionId, hostEvent, turnId?} | raw host identifiers for audit                 |
| cwd           | string?                             |                                                |
| type          | enum                                | see below                                      |
| data          | object                              | validated per type                             |
| redactions    | [{rule, count}]                     | what was removed; never the removed value      |

Types and their `data`:

- `session.start` {reason?, model?}
- `session.end` {reason?}
- `user.prompt` {text}
- `tool.call` {toolName, toolCallId?, input}
- `tool.result` {toolName, toolCallId?, ok, output?, error?, exitCode?, durationMs?}
- `agent.stop` / `subagent.stop` {lastMessage?}
- `context.compact` {message?}
- `host.notice` {message?, raw?}

**Externally visible only:** what the user typed, what tools received and returned, and what the agent said. There is intentionally no field for reasoning/thinking, and unknown fields are stripped.

## Lesson

| field                      | meaning                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| id `les_<fp>`, fingerprint | the fingerprint is a hash of (heuristic, semantic key); same fingerprint = same lesson → **reinforce, don't duplicate**                   |
| title, body, trigger?      | human/agent-readable guidance; `trigger` = when it applies (e.g. `Bash:pm install`)                                                       |
| tier                       | precedence tier; learned lessons are always `learned`                                                                                     |
| scope                      | `{level: session\|project\|user\|global, paths?, tools?, hosts?}`; v0.1 heuristics emit `project`                                         |
| provenance                 | `{source, generator, host?, sessionIds, evidence[≥1], createdAt}`; `source` like `reflex.heuristic:failure-success` or `…+model:mock`     |
| confidence                 | 0..1 at creation; +0.1 per reinforcement with _new_ evidence, capped at 0.95                                                              |
| trust                      | `untrusted` (default) → `reviewed` (a human looked) → `trusted` (policy allows auto-use)                                                  |
| privacy                    | `private` (default) / `team` / `public`: who may receive it when shared                                                                   |
| validation                 | `{status: candidate\|validated\|rejected\|deprecated, evaluatedAt?, notes?}`; only the Evaluate stage (roadmap) moves it past `candidate` |
| decay                      | `{halfLifeDays (30), lastReinforcedAt, reinforcements}`; effective weight = confidence × 0.5^(age/halfLife)                               |

## Precedence

When guidance conflicts, the higher tier wins, and a lower tier may never override a higher one:

**human** (explicit instruction now) > **repo-policy** (CLAUDE.md/AGENTS.md, CI, lint) > **validated-skill** > **learned** (lessons, by effective confidence) > **general** (model priors).

Corollaries:

- A user correction _creates_ a `learned` lesson. It does not become `human` tier, because it was inferred from text.
- A lesson contradicting repo policy must be rejected at evaluation, not applied.

## Privacy & safety

- **Redaction runs before anything touches disk.** It covers:
  - value patterns: private keys; Anthropic, OpenAI, GitHub, AWS, Slack, Google, Stripe, npm, GitLab and Hugging Face tokens; JWTs; Bearer and Basic auth; URL credentials;
  - `NAME=value` and JSON `"name": "value"` assignments for secret-like names;
  - any object key named password/secret/api_key/token…;
  - plus a per-field cap (`manifest.privacy.maxFieldBytes`, default 8000).
- **Reasoning-like keys** (`thinking`, `reasoning`, `chain_of_thought`, `redacted_thinking`, …) are dropped wherever they appear in a payload.
- **Sensitive paths:**
  - `.agentlearnignore` plus built-ins: `.env*`, keys/certs, `id_*` SSH keys, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `.aws/`, `.ssh/`, `.gnupg/`, docker/kube configs, `.agentlearn/`.
  - If a tool's file path _or a shell command_ references such a path, input/output/error are replaced with an omission marker.
  - For results, the adapter passes the call input as a non-persisted `filterContext`.
  - Built-ins also apply outside the project root.
- Files are created owner-only (`0700` dirs, `0600` JSONL).
- Redaction is best-effort pattern matching. Treat trajectories as sensitive regardless (hence private by default).

## Amendments (still schema 0.1 draft; all additive)

- **Skill** (`.agentlearn/skills/<name>/{SKILL.md, skill.agentlearn.json}`): `SKILL.md` has exactly `name` and `description` in its frontmatter (portable to Claude and Codex). The sidecar holds `id` (`skl_…`), `contentHash`, derived-from `lessons[]`, `provenance`, `trust` (default `untrusted`), `privacy` (default `private`), `validation` and `evaluationIds[]`. A changed `contentHash` re-enters as `candidate`.
- **Evaluation** (`.agentlearn/evaluations/evl_….json`): subject skill + hash, harness (runner kind/name/model, seed), suite, safety lint result, per-arm stats (trials, passes, mean turns/cost/duration, `skillInvoked`, `skillTool`), guard stats, tests (Fisher, reverse Fisher, permutation; since gate/v3 also `method`, `deltaMH`, `deltaCI`, `stratifiedP`, `reverseStratifiedP`, `guardDelta`, `guardReverseP`, and per-arm guard trial counts), `spentUsd` over every attempt, `harness.runner.resolvedModel`, every trial (tool _names_ only, verifier output, host-reported `model`), and the `decision` with the full rule text (`gate/v1`, `gate/v2`, `gate/v3`). All gate/v3 additions are optional fields, so older records still parse.
- **Lesson.suggestion** (optional, since 0.2.0): a model's rephrasing from `reflect --provider`, kept apart from `body` (the evidence that skill synthesis grounds against).
- **Promotion record** (`.agentlearn/promotions.jsonl`): append-only audit of every state change `{field, from, to, actor, evaluationId?, reasons}`. Holds change nothing and are not logged.
- **Bundle** (`*.agentlearn.json`): `{audience, source, files[{path, sha256, content}], digest}`. Import treats everything as untrusted (ADR-0009).
- **Reuse manifest** (`.agentlearn/reuse-claude.json`) and **injection state** (`.agentlearn/inject-claude.json`): see ADR-0008.
- **Trust ladder:** `untrusted → reviewed → trusted` is human-only and requires a named reviewer; the evaluation gate only moves `validation` (`candidate → validated`).
- **Org tag** (optional `org: {id, role}` on a Lesson and on a Skill sidecar; `.agentlearn/orgs/<id>/…` for org state, see ADR-0011). Tagged artifacts are invisible to project-level reflect/forge/reuse/inject and are exported only with `evolve export --org <id>`; import strips the tag. Readers that do not know the field ignore it.
