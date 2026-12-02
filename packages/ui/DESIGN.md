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

<!-- impeccable:design-map -->

Name: EvolveKit dashboard
Colors: primary: ink #111111; secondary: ok #17683b; tertiary: info #1d4ed8; neutral: bg #fafafa; primary: ink-dark #ececea; secondary: okbg #edf6f0; secondary: warn #8a4b00; secondary: warnbg #fbf3e4 (+47 more in the sidecar)
Fonts: EvkDisplay (display, display-hero, verdict, numeral, wordmark); -apple-system (title, body, body-lg, body-sm, badge, label); ui-monospace (mono)
Spacing: s1 4px, s2 8px, s3 12px, s4 16px, s5 24px
Radius: r1 2px, r2 3px, r3 4px
North Star: "The Labanotation Score"
Rules:

- The Colour Means Something Rule. Hue appears only where it carries a meaning: green PROMOTE, amber HOLD and red REJECT on the verdict word and verdict badges, a 6px red square for failures, the faint tints of status notes, and the blue focus ring.
- The Word Beside the Fill Rule. No state is carried by colour or pattern alone.
- The Muted Arm Rule. The "without the skill" arm is solid muted ink (arm0).
- The Two Dark Blocks Rule. The dark tokens are declared twice, once for the OS preference and once for the user's choice (`data-theme="dark"`).
- The Four Places Rule. The display face appears in four places only: the h1 (including the Start hero), the wordmark, the verdict word and the tally numerals.
- The 11px Floor Rule. No functional text is set below 11px.
- The Tabular Rule. The body sets `tabular-nums` globally, so every count, fraction and p-value lines up in columns.
- The One Scale Rule. Both arms of every task are drawn on one staff at the same scale (0–100% outward from the axis on each side).
- The Staff First Rule. On a phone, nothing that only explains the staff may push the staff out of the first viewport.
- (+3 more)
  Elevation:
- Lift: 0 1px 2px rgba(0,0,0,.08), 0 12px 32px rgba(0,0,0,.14)
  Don't:
- Don't hatch anything except "validated".
- Don't use hue for decoration, category or emphasis, and don't fill a badge with a status colour.
- Don't set counts as stat tiles (big number, small label, boxed).
- Don't use the display face outside the h1, the wordmark, the verdict word and the tally numerals.
- Don't cast a shadow from anything resting on the page.
- Don't round past 4px or draw pill shapes.
- Don't set monospace on prose.
- Don't put a kicker or eyebrow above a page title.
  Full: .impeccable/design-full.md (read a section when you need its detail)
