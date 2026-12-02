---
name: EvolveKit dashboard
description: The local EvolveKit dashboard, written as a score. Ink on score paper, one centre staff, and status shown as fill.
colors:
  bg: "#fafafa"
  panel: "#ffffff"
  ink: "#111111"
  mut: "#595959"
  line: "#dcdcdc"
  line2: "#b8b8b8"
  arm0: "#7c7c7c"
  on-sig: "#ffffff"
  band: "#ececec"
  code: "#f0f0f0"
  ok: "#17683b"
  okbg: "#edf6f0"
  warn: "#8a4b00"
  warnbg: "#fbf3e4"
  bad: "#a3271d"
  badbg: "#fbeeec"
  info: "#1d4ed8"
  infobg: "#eef3fb"
  focus: "#2552d0"
  scrim: "rgba(17,17,17,.55)"
  rail: "#111111"
  rail-ink: "#f2f2f2"
  rail-mut: "#a6a6a6"
  rail-band: "#262626"
  rail-line: "#3a3a3a"
  rail-on: "#ffffff"
  rail-on-ink: "#111111"
  live-dot: "#46b675"
  bg-dark: "#0c0c0c"
  panel-dark: "#141414"
  ink-dark: "#ececea"
  mut-dark: "#a1a1a0"
  line-dark: "#2b2b2b"
  line2-dark: "#454545"
  arm0-dark: "#666666"
  on-sig-dark: "#111111"
  band-dark: "#222222"
  code-dark: "#1c1c1c"
  ok-dark: "#6cc48f"
  okbg-dark: "#0f2318"
  warn-dark: "#e2b05a"
  warnbg-dark: "#261d0c"
  bad-dark: "#f08a7e"
  badbg-dark: "#2a1311"
  info-dark: "#8db1f2"
  infobg-dark: "#111d31"
  focus-dark: "#86a8ff"
  scrim-dark: "rgba(0,0,0,.7)"
  rail-dark: "#050505"
  rail-ink-dark: "#ececea"
  rail-mut-dark: "#9a9a9a"
  rail-band-dark: "#1d1d1d"
  rail-line-dark: "#333333"
  rail-on-dark: "#ececea"
  rail-on-ink-dark: "#111111"
typography:
  display:
    fontFamily: "EvkDisplay, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "0.005em"
  display-hero:
    fontFamily: "EvkDisplay, system-ui, sans-serif"
    fontSize: "38px"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "0.005em"
  verdict:
    fontFamily: "EvkDisplay, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    letterSpacing: "0.14em"
  numeral:
    fontFamily: "EvkDisplay, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 600
    lineHeight: 1
    fontFeature: '"tnum"'
  wordmark:
    fontFamily: "EvkDisplay, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    letterSpacing: "0.2em"
  title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, Roboto, sans-serif'
    fontSize: "13.5px"
    fontWeight: 650
    letterSpacing: "-0.005em"
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, Roboto, sans-serif'
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: '"tnum"'
  body-lg:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, Roboto, sans-serif'
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, Roboto, sans-serif'
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.5
  badge:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, Roboto, sans-serif'
    fontSize: "11.5px"
    fontWeight: 600
    letterSpacing: "0.01em"
  label:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, Roboto, sans-serif'
    fontSize: "11px"
    fontWeight: 650
    letterSpacing: "0.12em"
  mono:
    fontFamily: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace'
    fontSize: "12px"
rounded:
  r1: "2px"
  r2: "3px"
  r3: "4px"
spacing:
  s1: "4px"
  s2: "8px"
  s3: "12px"
  s4: "16px"
  s5: "24px"
components:
  button:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.r2}"
    padding: "4px 12px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.band}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.bg}"
    rounded: "{rounded.r2}"
    padding: "4px 12px"
    height: "32px"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.bad}"
    rounded: "{rounded.r2}"
    height: "32px"
  button-danger-hover:
    backgroundColor: "{colors.badbg}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
  button-sm:
    padding: "2px 9px"
    height: "26px"
  button-lg:
    padding: "8px 24px"
    height: "40px"
  input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.r2}"
    padding: "5px 9px"
    height: "32px"
  card:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.r3}"
    padding: "16px 18px"
  badge:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.badge}"
    rounded: "{rounded.r1}"
    padding: "1px 7px"
  badge-lifecycle:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.badge}"
    rounded: "{rounded.r1}"
    padding: "1px 7px"
  badge-verdict-promote:
    textColor: "{colors.ok}"
    typography: "{typography.label}"
    rounded: "{rounded.r1}"
  badge-verdict-hold:
    textColor: "{colors.warn}"
    typography: "{typography.label}"
    rounded: "{rounded.r1}"
  badge-verdict-reject:
    textColor: "{colors.bad}"
    typography: "{typography.label}"
    rounded: "{rounded.r1}"
  rail:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.rail-ink}"
    width: "236px"
  nav-item:
    textColor: "{colors.rail-ink}"
    rounded: "{rounded.r1}"
    padding: "6px 10px"
    height: "32px"
  nav-item-hover:
    backgroundColor: "{colors.rail-band}"
  nav-item-active:
    backgroundColor: "{colors.rail-on}"
    textColor: "{colors.rail-on-ink}"
  top-bar:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    padding: "0 36px"
    height: "52px"
  verdict-line:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.r3}"
    padding: "12px 16px"
  verdict-word-promote:
    textColor: "{colors.ok}"
    typography: "{typography.verdict}"
  verdict-word-hold:
    textColor: "{colors.warn}"
    typography: "{typography.verdict}"
  verdict-word-reject:
    textColor: "{colors.bad}"
    typography: "{typography.verdict}"
  staff-arm-without:
    backgroundColor: "{colors.arm0}"
    height: "14px"
  staff-arm-with:
    backgroundColor: "{colors.ink}"
    height: "14px"
  ladder-step:
    backgroundColor: "{colors.panel}"
    padding: "12px 16px"
  legend-swatch:
    width: "24px"
    height: "14px"
  tally-numeral:
    textColor: "{colors.ink}"
    typography: "{typography.numeral}"
---

# Design System: EvolveKit dashboard

## Overview

**Creative North Star: "The Labanotation Score"**

The dashboard reads like a dance-notation score. Ink sits on score paper, sections are opened by hairline and ink rules, and every comparison is written on one centre staff. The arm without the skill sits on the left, the arm with it on the right, and both are mirrored about a double-hairline axis at one scale, so a skill's effect is one legible shape. Status is not a colour. It is a fill pattern (dotted, hatched, cross-hatched, solid), and the fill always carries its word.

This is an operating tool for research engineers who judge evidence, so it is dense and quiet: 13.5px body text, tabular numerals throughout, small tracked capital labels, near-square corners and no resting shadows. Colour is held back for meaning. Green, amber and red appear only for the gate's verdict and for failures, so that when hue does show up it is read as a finding. Dark mode is the same score inverted (an ink ground with paper type), not a second palette, and it is as finished as light.

The world rejects the category's stat tiles, filled coloured pills and soft-shadowed cards. A panel exists only as a hairline frame around a figure. The previous look was discarded as childish and generic. None of its parts carry forward.

**Key Characteristics:**

- Ink on score paper. In dark mode, paper type on an ink ground. The ink rail with a double-hairline edge holds the navigation.
- One centre staff for every two-arm comparison: muted solid ink on the left, ink on the right, one scale.
- Lifecycle status shown as fill, always paired with its word: dotted candidate, hatched validated, cross-hatched reviewed, solid trusted.
- Colour only for meaning: green PROMOTE, amber HOLD, red REJECT, and a small red square for failures.
- A condensed display face (Antonio) in exactly four places. System sans for body, system mono for ids and code.
- Hairlines, ink rules and near-square corners (2–4px). Flat at rest.

## Colors

The palette is monochrome ink and paper. Hue appears only to carry a verdict, mark a failure, tint a status note or show keyboard focus.

### Primary

- **Score Ink** (ink #111111; dark ink-dark #ececea): all text, ink rules, the "with the skill" arm, the interval bar, the dashed promote threshold, solid "trusted" fills, primary buttons and the selection highlight. Ink is the system's only accent.

### Secondary

- **Promote Green** (ok #17683b; dark ok-dark #6cc48f): the PROMOTE verdict word, its badge and its frame. Also the done state of the Start stepper.
- **Hold Amber** (warn #8a4b00; dark warn-dark #e2b05a): the HOLD verdict word and badge, warning notes and the approval frame.
- **Reject Red** (bad #a3271d; dark bad-dark #f08a7e): the REJECT verdict, the 6px failure square inside a badge, failed timeline events, danger buttons and error boxes.
- **Text on Signal** (on-sig #ffffff; dark on-sig-dark #111111): the numerals on the amber pending count in the rail and the red bell count. It flips with the theme, so both stay above 4.5:1; the contrast test asserts it against warn and bad.
- **Status tints** (okbg, warnbg, badbg, infobg): faint grounds for notes, the error box and the approval wait line. Never a ground for a badge.

### Tertiary

- **Focus Blue** (focus #2552d0; dark focus-dark #86a8ff): the 2px keyboard focus ring and nothing else.
- **Info Blue** (info #1d4ed8; dark info-dark #8db1f2): the border mix and leading block of info notes and info toasts only.

### Neutral

- **Score Paper** (bg #fafafa; dark bg-dark #0c0c0c): page ground.
- **Sheet** (panel #ffffff; dark panel-dark #141414): hairline panels, inputs, buttons and the ladder.
- **Pencil** (mut #595959; dark mut-dark #a1a1a0): secondary text, labels, guard rows and to-do ladder steps.
- **Hairline** (line #dcdcdc; dark line-dark #2b2b2b): row dividers, panel borders and column rules.
- **Stave Line** (line2 #b8b8b8; dark line2-dark #454545): control borders, badge outlines, the interval baseline and ticks, and dashed to-do signatures.
- **Muted Arm** (arm0 #7c7c7c; dark arm0-dark #666666): the "without the skill" arm on the staff and on the mini mark.
- **Beat Band** (band #ececec; dark band-dark #222222): hover on rows, buttons and tally cells, and the selected list item.
- **Code Ground** (code #f0f0f0; dark code-dark #1c1c1c): pre blocks, the switch track and the feed.
- **Ink Rail** (rail #111111, rail-ink, rail-mut, rail-band, rail-line, rail-on, rail-on-ink; dark rail-dark #050505 and its set): the navigation shell. It is ink in both themes, and the active item is inverted to paper.
- **Live Dot** (live-dot #46b675): the 7px "Local only" status dot in the rail footer. It is a literal in the stylesheet, not a custom property.

### Named Rules

**The Colour Means Something Rule.** Hue appears only where it carries a meaning: green PROMOTE, amber HOLD and red REJECT on the verdict word and verdict badges, a 6px red square for failures, the faint tints of status notes, and the blue focus ring. Everything else is ink words on hairlines.

**The Word Beside the Fill Rule.** No state is carried by colour or pattern alone. Every fill sits beside its lifecycle word, and every verdict colour sits on the verdict word itself.

**The Muted Arm Rule.** The "without the skill" arm is solid muted ink (arm0). It must reach at least 3:1 against the panel, and the unit contrast test in `ui-assets.test.ts` asserts this. It is never hatched, because hatching belongs to "validated".

**The Two Dark Blocks Rule.** The dark tokens are declared twice, once for the OS preference and once for the user's choice (`data-theme="dark"`). Both blocks hold identical values. Every text pair is checked for WCAG AA (4.5:1 for text, 3:1 for graphics and focus) in all three token sets.

## Typography

**Display Font:** Antonio, embedded as the family `EvkDisplay` (with system-ui, sans-serif). It is a latin subset under SIL OFL 1.1, stored as base64 woff2 in `ux.css`. The page's CSP allows only `font-src data:`, so the face can never be fetched.
**Body Font:** the system sans (-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, Roboto, sans-serif)
**Label/Mono Font:** the system mono (ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace)

**Character:** A tall, condensed engraved display voice for the few words that are the score's headings and verdicts, over a neutral system sans that keeps the data plain and native. Monospace is reserved for things that are literally identifiers or code.

### Hierarchy

- **Display** (600, 30px, line-height 1.1, 0.005em; 19px on phones ≤480px): the page h1, with balanced wrapping.
- **Display hero** (600, 38px; 22px at ≤900px): the Start screen's hero heading only.
- **Verdict** (700, 20px, 0.14em, uppercase): the gate's verdict word in the verdict line, preceded by its drawn icon.
- **Numeral** (600, 32px, line-height 1, tabular): the four lifecycle counts in the Overview tally.
- **Wordmark** (600, 16px, 0.2em, uppercase): "EVOLVEKIT" in the rail beside the staff logo.
- **Title** (650, 13.5px, −0.005em): h2 section headings, set in the body face.
- **Body** (400, 13.5px, line-height 1.5, tabular numerals globally): running text. Page subtitles are capped at 72ch. Body small (12.5px) sets meta lines, figures, legends and by-lines. Body large (15px) sets hero copy, empty-state titles and large buttons.
- **Label** (650, 11px, 0.12em, uppercase, Pencil): h3 panel titles, table heads, definition terms, nav group labels, staff headers, tally words and verdict badges (700 there).
- **Badge** (600, 11.5px, 0.01em): hairline badges and rail counts.
- **Mono** (12px): session and evaluation ids, task ids, paths, sign-off signatures (`evolve forge`, `gate`, `human:…`), lesson bodies and code.

### Named Rules

**The Four Places Rule.** The display face appears in four places only: the h1 (including the Start hero), the wordmark, the verdict word and the tally numerals. It never sets body, labels, buttons or table data.

**The 11px Floor Rule.** No functional text is set below 11px. Tracked uppercase labels sit exactly at the floor (11px, 0.12em).

**The Tabular Rule.** The body sets `tabular-nums` globally, so every count, fraction and p-value lines up in columns.

## Layout

The shell is a 236px ink rail on the left (sticky, full height) beside a column that holds a sticky top bar (52px minimum, hairline bottom) and the main sheet. The main sheet is capped at 1240px, centred, with padding of 24px top, 36px sides and 96px bottom. Spacing runs on a 4px base (4, 8, 12, 16, 24). Panels sit 16px apart. A ruled section opens with 32px of space, then an ink rule, then 18px before its heading.

The test detail reads top to bottom as a score: back link; title with its lifecycle badge and time; a meta line ending in the mono id; the verdict line; the four-step ladder; the fill legend; the staff and the interval track side by side (1.45fr to 1fr); checks and the gate's reasons; then every trial, collapsed.

Responsive behaviour:

- **≤1180px:** the staff and interval panels stack into one column.
- **≤900px:** the rail becomes an off-canvas drawer, min(300px, 86vw) wide, sliding in over a scrim, and the menu button appears. Gutters drop to 12px. Buttons, selects and inputs grow to 40px. The ladder becomes a 2×2 grid. Tables scroll horizontally. An ink bottom bar holds the four most used places (Overview, Skills, Tests, Approvals with its count) and More, which opens the drawer with everything.
- **≤700px:** each test row in the Tests table stacks into a block (skill and gate, then the mini mark, then when, difference and suite). Lesson rows drop to one column.
- **≤560px:** the tally becomes 2×2, and the staff's count columns narrow from 64px to 34px.
- **≤480px:** the h1 drops to 19px, and the fill legend moves from before the staff to after it, so the whole staff stays in the first viewport.

### Named Rules

**The One Scale Rule.** Both arms of every task are drawn on one staff at the same scale (0–100% outward from the axis on each side). The total row closes the staff under a hairline.

**The Staff First Rule.** On a phone, nothing that only explains the staff may push the staff out of the first viewport. The legend follows it.

## Elevation & Depth

The system is flat. Paper lies flat at rest: depth comes from hairlines, ink rules and the Beat Band on hover, never from shadow (`--shadow: none`). One lift exists, and it belongs only to layers that float over the score: toasts, the notifications popover, modals, the jobs panel and the mobile drawer. The sticky top bar is the one translucent surface (94% page ground with a 6px backdrop blur), and it exists so that scrolled content stays legible beneath it.

### Shadow Vocabulary

- **Lift** (`box-shadow: 0 1px 2px rgba(0,0,0,.08), 0 12px 32px rgba(0,0,0,.14)`; dark `0 1px 2px rgba(0,0,0,.5), 0 14px 36px rgba(0,0,0,.6)`): floating layers only.

### Named Rules

**The Paper Lies Flat Rule.** Nothing that sits on the page casts a shadow. Only what floats above it does.

## Shapes

Corners are near-square: 2px for badges, nav items, the help button and tiny marks; 3px for buttons, inputs, chips and pre blocks; 4px for panels, the ladder, the verdict line, toasts and popovers. Circles are used only for the live status dot and the loading spinner. The interval's point estimate is a 15px square with a 2px ink border, not a dot.

Lines carry the structure. Hairline (1px line) divides rows and frames panels, Stave Line (1px line2) outlines controls and badges, and a 1px ink rule opens a section (table heads, ruled lesson rows, the tally, ruled h2 sections, skills board column heads).

The double hairline is the world's signature mark: two 1px ink lines with a narrow gap between them. It forms the rail's edge (3px wide, in rail-line), the staff's centre axis (a 9px column), the interval track's zero (5px), the mini mark's axis (5px), the session timeline (4px), and the two stems of the logo.

The fills are drawn with CSS patterns in currentColor or ink: **dotted** (0.9px dots on a 3px grid), **hatched** (1px lines at −45° every 3px), **cross-hatched** (both diagonals), and **solid**. A rejected skill's swatch is a single red diagonal strike. A deprecated one is a dashed, muted outline.

### Named Rules

**The Double Hairline Rule.** A centre axis is always two 1px ink lines with a narrow gap, never one thick rule.

**The Fill Ladder Rule.** Dotted, hatched, cross-hatched and solid mean candidate, validated, reviewed and trusted, in that order and nothing else. Hatching means "validated" and appears nowhere else.

## Components

### Buttons

- **Shape:** gently squared (3px), 32px minimum height, 1px Stave Line border, 600 weight, padding 4px 12px.
- **Default:** Sheet ground, ink text. Hover fills with the Beat Band (background transition 0.12s).
- **Primary:** an ink block with paper text. Hover drops opacity to 0.86 rather than changing hue.
- **Danger:** transparent, red text, with a border of red mixed 55% into the hairline. Hover takes the red tint.
- **Ghost:** borderless and transparent, with the Beat Band on hover.
- **Sizes:** small (26px, 2px 9px, 12.5px), large (40px, 8px 24px, 15px). Every control grows to 40px at ≤900px.
- **Disabled / busy:** 0.45 opacity with a not-allowed cursor; busy is 0.7 with a progress cursor.

### Badges (chips)

- **Style:** hairline outline (1px Stave Line), transparent ground, ink text, 2px corners, 11.5px 600. Badges never take a filled status colour.
- **Failure:** the same hairline badge led by a 6×6 Reject Red square ("1 failed", "fail").
- **Lifecycle:** Sheet ground with a 7×11 swatch in the stage's fill, followed by the stage word. Rejected turns red with a diagonal strike. Deprecated turns muted with a dashed swatch.
- **Verdict:** the verdict word at label size (11px, 700, 0.12em, uppercase) in its verdict colour, with a border of that colour mixed 50% into the hairline.
- **Chips (suggested tasks):** 28px tall, 3px corners, Sheet ground and Stave Line border, 12.5px 500.

### Cards / Panels

- **Corner Style:** 4px.
- **Background:** Sheet (panel).
- **Shadow Strategy:** none (see Elevation & Depth).
- **Border:** 1px Hairline.
- **Internal Padding:** 16px 18px. Tables inside a panel run flush (padding 0).
- **Use:** a panel frames one figure or one group of controls. Counts are never boxed as tiles. Selectable tiles (team pickers on Start) take an ink border on hover and an inset 1px ink ring plus the Beat Band when chosen.

### Inputs / Fields

- **Style:** Sheet ground, 1px Stave Line, 3px corners, padding 5px 9px, 32px minimum (40px at ≤900px). Placeholders use Pencil at full opacity.
- **Focus:** a 2px Focus Blue outline at 0 offset (2px offset with 2px corners on every other focusable element).
- **Checks and ranges:** `accent-color` is ink.
- **Switch:** a 40×22 track with 3px corners and a 16px thumb with 2px corners. On, the track fills with ink and the thumb slides 18px (0.18s).

### Navigation

- **Rail:** ink in both themes, 236px, with a double hairline (rail-line) on its right edge. It holds the wordmark and the staff logo, a project select, then the groups LEARN (Overview, Sessions, Lessons, Skills, Tests), TEAMS (Start a run, Teams, Runs, Approvals) and PROJECT (Audit log). Group labels use 11px tracked uppercase in rail-mut.
- **Items:** 32px tall, 2px corners, 500 weight in rail-ink, with counts in rail-mut on the right. Hover takes rail-band. The active item is inverted to a solid paper block (rail-on) with ink text at 650.
- **Footer:** the Live Dot with "Local only · 127.0.0.1 · secrets redacted" in rail-mut. Moving this status into the top bar was considered and not done.
- **Top bar:** sticky, with the page name (650 ink), the project path (mono, Pencil, ellipsised and hidden at ≤900px), the notifications bell and the theme toggle (32px square icon buttons). The toggle cycles auto, light and dark, persists the choice, and a pre-paint script applies it.
- **Mobile:** an ink bottom bar (rail colours, `#tabbar`) with five 52px cells: a drawn icon over an 11px word. The active cell is inverted to paper like the drawer's active item; the Approvals cell carries the amber count. More opens the drawer, which slides in (0.22s, cubic-bezier(.2,.8,.2,1)) over a scrim and the bar, carrying the lift.

### The Staff (signature)

Both arms of a test, mirrored about one centre axis at one scale. It is a six-column grid: task (mono 12px), count without the skill (12.5px 650, right-aligned), arm without, the double-hairline axis (9px), arm with, count with. A header row reads WITHOUT THE SKILL | WITH THE SKILL in label type. Arms are 14px tall and sit 2px clear of the axis: the left arm in Muted Arm grows leftward, the right arm in ink grows rightward. Guard tasks are set in Pencil with a "GUARD" tag. A total row ("All primary tasks") sits under a hairline. On first render each arm draws out once from the axis (scaleX 0→1, 0.7s, cubic-bezier(.2,.7,.2,1)). There is no draw under `prefers-reduced-motion`. The staff carries `role="table"` and a spoken label.

### The Interval Track

The difference in pass rate on a fixed −1…+1 scale, 44px tall. It has a Stave Line baseline, ticks at −1, −0.5, +0.5 and +1 with 11px labels, and the zero as a double ink hairline. The promote threshold is a 1px dashed ink line at +0.15 labelled "promote needs ≥ +0.15" (11px, 600). The 95% interval is a 5px ink bar, and the point estimate is a 15px square (Sheet ground, 2px ink border). Below it, a figures line gives the difference, the interval and both p-values, in ink bold among Pencil words.

### The Lifecycle Ladder

Four equal steps (Candidate, Validated, Reviewed, Trusted) in one hairline frame with hairline dividers. Each step shows its label with a 14×20 fill swatch and a signature line: a 1px ink underline carrying the actor in mono (`evolve forge`, `gate`, `human:name`). Below that is a by-line in 12.5px Pencil. A step still to do turns its label Pencil, dashes its signature in Stave Line, and either says what it waits for or offers the next sign-off action. That action is an outlined ink link with 2px corners and a chevron, which inverts to an ink block on hover. On phones the padding tightens to 8px 12px, the swatch shrinks to 11×16, and the signature lines and the finished steps' by-lines are dropped, so the whole staff still clears the bottom bar in the first viewport.

### Fill Legend and Tally

- **Legend:** a `role="note"` row of 24×14 swatches (1px ink border) with their meanings: "Candidate, untested", "Validated by the gate", "Reviewed by a person", "Trusted by a person". It is set in 12.5px Pencil, with gaps of 8px vertical and 22px horizontal.
- **Tally:** four lifecycle counts across the sheet between an ink rule above and a hairline below, with hairline column dividers. Each cell is a link holding a display numeral and an 11px tracked word led by a 12×16 swatch. Hover takes the Beat Band. Under it, a figure line lists the other counts (sessions, events, lessons, tests) as ink bold numbers among Pencil words.

### Verdict Line

A single framed line: a 4px hairline frame whose border is the verdict colour mixed 45% into the hairline, with padding 12px 16px. It holds the drawn icon (check, pause or stop) and the verdict word in display type and verdict colour, then one sentence of the counts the verdict rests on. It is a `role="status"` region.

### Ruled Rows and the Mini Mark

- **Ruled rows** (Lessons): an ink rule above the list, then rows of 14px vertical padding split into the body (mono 12px, preserving line breaks) and a 230px meta column (12.5px Pencil with ink numerals), each closed by a hairline. Evidence links run underneath in mono. At ≤700px the meta column drops beneath the body.
- **Mini mark** (Tests table): the staff in one line, with columns of 44px count, 70px arm, 5px double-hairline axis, 70px arm and 44px count. Arms are 10px tall and the axis is 16px.

### Run Trace

The run trace (`trace-view.js`, also exported as standalone HTML) follows the same grammar: its figures sit in a ruled row (display numerals over 11px tracked words), step markers are outline notation blocks on a double hairline (solid ink for the task, red for a failure, amber for a blocked action), step kinds are words in hairline badges, and the metering chart is ink (solid cost, dashed muted tokens) with hue only on the ticks for denied or failed (red) and waiting on approval (amber). Replay controls are drawn icons with accessible names. Its colour variables fall back to the score palette when it runs outside the dashboard.

### Session Timeline

A vertical staff: a 4px double ink hairline down the left, with each event as a 6×12 notation block. The block is an outline (Sheet ground, ink border) by default, solid ink for a user prompt, and solid Reject Red for a failure. The matched event is highlighted with the Beat Band. Event times are 11.5px Pencil.

### Toasts, Notes and Help

- **Toasts:** a Sheet ground, 1px Stave Line border, 4px corners and the lift, led by a 6×16 status block (info, ok, warn or bad).
- **Notes:** a faint status tint with a border of the status colour mixed 30% into the hairline, and ink text.
- **Help:** an 18px square "?" with 2px corners and a Stave Line border. Its tip opens on hover, focus or tap as an inverse block (ink ground, paper text, 12.5px).

### Icons

One drawn set, rendered by `ico()`: 16×16 viewBox, 1.5 stroke, round caps and joins, `currentColor`, `aria-hidden`. Empty states use a 28px size. The set is menu, check, pause, stop, search, flask, compass, home, up, folder, lock, shield, gauge, tool, msg, play, users, chevron, plus, close, staff, fills, left, sun, moon and auto; the run trace carries its own six replay icons in the same grammar so its HTML export stands alone. There is never an emoji. The logo is its own 14×22 SVG: two staff stems carrying notation blocks.

## Do's and Don'ts

### Do:

- **Do** put every two-arm comparison on the staff: without the skill on the left in Muted Arm, with it on the right in ink, mirrored about a double-hairline axis at one scale.
- **Do** pair every fill with its word, and set every verdict colour on the verdict word itself.
- **Do** mark a failure with the 6px Reject Red square inside a hairline badge.
- **Do** draw the promote threshold as a 1px dashed ink line at +0.15 on the −1…+1 track, with its label.
- **Do** end the ladder with the next sign-off action as an outlined ink link.
- **Do** keep functional text at 11px or above, and set tracked uppercase labels at 11px with 0.12em tracking.
- **Do** draw icons from the 16px, 1.5-stroke `ico()` set.
- **Do** add every new text colour pair to the contrast test, for light and both dark blocks (4.5:1 for text, 3:1 for graphics and focus).
- **Do** keep the build vanilla, with no dependencies and no external requests. A new face must be embedded as a `data:` URL, because the CSP allows only `font-src data:`.
- **Do** keep the element ids and routes that `tests/e2e/*.e2e.ts` relies on.
- **Do** let the staff's arms draw out once from the axis, and switch that off under `prefers-reduced-motion`.

### Don't:

- **Don't** hatch anything except "validated". The baseline arm is solid muted ink.
- **Don't** use hue for decoration, category or emphasis, and don't fill a badge with a status colour.
- **Don't** set counts as stat tiles (big number, small label, boxed). Counts go in the tally or a figure line.
- **Don't** use the display face outside the h1, the wordmark, the verdict word and the tally numerals.
- **Don't** cast a shadow from anything resting on the page. The lift is for toasts, popovers, modals, the jobs panel and the drawer.
- **Don't** round past 4px or draw pill shapes. The status dot and the spinner are the only circles.
- **Don't** set monospace on prose. It is for ids, paths, signatures and code.
- **Don't** put a kicker or eyebrow above a page title.
