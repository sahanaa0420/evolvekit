---
version: 1
slug: "assets-index-html"
primary_target: "assets/index.html"
related_targets: ["assets/ux.css","assets/ux.js"]
---

# Surface brief: EvolveKit local dashboard

Mode: operate. Audience: GenAI research engineers and developers using coding agents; also people evaluating
EvolveKit (showcase). Job: review what was recorded and learned (sessions, lessons, skills, tests and the gate's
evidence) and run agent teams. Learn leads; Teams is a second workspace, fully working. Constraints: vanilla
HTML/CSS/JS, no dependencies, no external requests, light and dark, e2e ids/routes and API unchanged.

## Direction contract

THESIS: The dashboard reads like a score. Every comparison sits on one centre staff, the arm without the skill on the left and with it on the right, so a skill's effect is one legible shape. It refuses the category's cards, stat tiles and coloured pills.

OWN-WORLD: Score-paper white and ink #111 (dark: ink ground, paper type); a pale beat band marks the row and nav item in focus. Status is fill, always with its word: dotted candidate, hatched validated, cross-hatched reviewed, solid trusted. Hairline rules, near-square corners, small tracked capital labels, tabular numerals. Colour only where it means something: green promote, amber hold, red reject, as small marks.

STORY: Within a minute a visitor sees what EvolveKit learned and why to believe it: sessions, lessons, skills, tests. A test shows both arms mirrored, the interval against the threshold, the verdict in words, and the human sign-off still to do.

FIRST VIEWPORT: Ink rail left: Learn (Overview, Sessions, Lessons, Skills, Tests), Teams (Teams, Runs, Approvals), Project (Setup, Audit log); its edge a double-hairline staff. Top bar: page, project, local-only status, theme toggle. Test detail: title and verdict line; mirrored per-task rows on the staff at one scale; interval track; lifecycle ladder in fills with the sign-off action.

FORM: user-chosen challenger Labanotation Score (catalog notation-diagram-systems-labanotation), over the assigned direction; seed: 6e2c6a63af239cc8

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
