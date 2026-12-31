---
name: Gitnetix
description: Slate night. A cool monochrome Git client where ink is the selection colour and, in its default Black & White theme, the only control colour.
colors:
  ground: "#0a0d12"
  ground-top: "#0f151d"
  panel: "#0f141b"
  raised: "#151b24"
  selected: "#1b2330"
  hairline: "#1f2732"
  hairline-strong: "#2c3644"
  link-dim: "#344050"
  ink: "#e9eef4"
  muted: "#a3aebb"
  faint: "#808b9a"
  control: "#f2f5f8"
  on-control: "#0a0d12"
  add: "#5fd39a"
  delete: "#ff7b72"
  warn: "#e8b85a"
  light-ground: "#eef1f5"
  light-ground-top: "#e6eaf0"
  light-panel: "#ffffff"
  light-raised: "#f5f7fa"
  light-selected: "#e8ecf2"
  light-hairline: "#dde2e9"
  light-hairline-strong: "#c9d0da"
  light-link-dim: "#b8c1cd"
  light-ink: "#0b0f14"
  light-muted: "#4f5b6a"
  light-faint: "#5f6a79"
  light-control: "#0b0f14"
  light-on-control: "#ffffff"
  light-add: "#127a4b"
  light-delete: "#c0362c"
  light-warn: "#8a5a00"
  working-amber: "#f7c48a"
  working-violet: "#c4a7ff"
  working-cyan: "#5fd0e0"
  working-green: "#62d6ae"
  light-working-amber: "#a85a12"
  light-working-violet: "#6b46c1"
  light-working-cyan: "#0e7490"
  light-working-green: "#17744d"
typography:
  display:
    fontFamily: "Antonio, Inter, sans-serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.01em"
  display-title:
    fontFamily: "Antonio, Inter, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.06em"
  display-numeral:
    fontFamily: "Antonio, Inter, sans-serif"
    fontSize: "44px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0em"
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "18px"
    letterSpacing: "0em"
  body-strong:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "18px"
    letterSpacing: "0em"
  meta:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
    letterSpacing: "0em"
  label:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "13px"
    letterSpacing: "0.14em"
  button:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "13px"
    letterSpacing: "0.12em"
  button-small:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: "18px"
    letterSpacing: "0em"
  page-title:
    fontFamily: "Antonio, Inter, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.05em"
  hero-title:
    fontFamily: "Antonio, Inter, sans-serif"
    fontSize: "32px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0.04em"
  ref:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "18px"
    letterSpacing: "0em"
  count:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: "16px"
    letterSpacing: "0em"
  field:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: "18px"
    letterSpacing: "0em"
  code:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "20px"
    letterSpacing: "0em"
  ticket-title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 600
    lineHeight: "32px"
    letterSpacing: "-0.015em"
  reading:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: "0em"
rounded:
  none: "0px"
  sm: "2px"
  md: "3px"
  circle: "50%"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.control}"
    textColor: "{colors.on-control}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "30px"
  button-primary-disabled:
    backgroundColor: "transparent"
    textColor: "{colors.faint}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "30px"
  button-small:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.button-small}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "28px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "30px"
  tab:
    textColor: "{colors.muted}"
    typography: "{typography.body-strong}"
    padding: "0 12px"
    height: "40px"
  tab-active:
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    padding: "0 12px"
    height: "40px"
  segment:
    textColor: "{colors.muted}"
    typography: "{typography.body-strong}"
    padding: "0 11px"
    height: "28px"
  segment-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    typography: "{typography.body-strong}"
    padding: "0 11px"
    height: "28px"
  status-tag:
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "3px 8px"
  status-tag-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "3px 8px"
  check-toggle:
    textColor: "{colors.muted}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "28px"
  check-toggle-on:
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "28px"
  switch:
    backgroundColor: "transparent"
    textColor: "{colors.faint}"
    rounded: "{rounded.md}"
    width: "28px"
    height: "16px"
  switch-on:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
    rounded: "{rounded.md}"
    width: "28px"
    height: "16px"
  icon-button:
    textColor: "{colors.muted}"
    rounded: "{rounded.md}"
    size: "28px"
  branch-box:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "8px 24px 8px 18px"
    height: "60px"
  branch-box-release:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "8px 24px 8px 18px"
    height: "74px"
  branch-box-info:
    textColor: "{colors.muted}"
    typography: "{typography.meta}"
    height: "18px"
  line-chip:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.muted}"
    typography: "{typography.count}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: "18px"
  line-chip-route:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    typography: "{typography.count}"
    rounded: "{rounded.sm}"
    padding: "0 6px"
    height: "18px"
  kbd:
    textColor: "{colors.faint}"
    typography: "{typography.count}"
    rounded: "{rounded.sm}"
    padding: "0 5px"
  branch-box-add:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.muted}"
    rounded: "{rounded.sm}"
    size: "20px"
  commit-row:
    textColor: "{colors.muted}"
    typography: "{typography.meta}"
    height: "22px"
  trunk-station:
    backgroundColor: "{colors.ground}"
    rounded: "{rounded.circle}"
    size: "11px"
  trunk-station-main:
    backgroundColor: "{colors.control}"
    rounded: "{rounded.circle}"
    size: "17px"
  trunk-station-merged:
    backgroundColor: "{colors.ground}"
    rounded: "{rounded.circle}"
    size: "7px"
  selected-card:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "16px"
    width: "360px"
  settings-cell:
    textColor: "{colors.muted}"
    width: "44px"
    height: "40px"
  map-legend:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.muted}"
    typography: "{typography.meta}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
  kpi:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.display-numeral}"
    rounded: "{rounded.md}"
    padding: "16px"
  rail-section-row:
    textColor: "{colors.faint}"
    typography: "{typography.label}"
    padding: "0 10px 0 16px"
    height: "32px"
  file-row:
    textColor: "{colors.muted}"
    typography: "{typography.field}"
    padding: "0 6px 0 16px"
    height: "30px"
  file-row-selected:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.ink}"
    typography: "{typography.field}"
    padding: "0 6px 0 16px"
    height: "30px"
  input:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    typography: "{typography.field}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "32px"
  input-multiline:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    typography: "{typography.field}"
    rounded: "{rounded.md}"
    padding: "8px 10px"
    height: "64px"
  agent-panel:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.muted}"
    typography: "{typography.body}"
    width: "460px"
  agent-panel-tab:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.muted}"
    typography: "{typography.meta}"
    padding: "0 12px"
    height: "34px"
  agent-panel-tab-active:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.meta}"
    padding: "0 12px"
    height: "34px"
  agent-panel-icon-tab:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.muted}"
    size: "34px"
  agent-input:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "12px"
  agent-input-send:
    backgroundColor: "{colors.control}"
    textColor: "{colors.on-control}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "30px"
  model-picker:
    textColor: "{colors.muted}"
    typography: "{typography.meta}"
    rounded: "{rounded.md}"
    padding: "0 8px"
    height: "28px"
  button-stop:
    backgroundColor: "transparent"
    textColor: "{colors.delete}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "30px"
  map-files:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.muted}"
    typography: "{typography.field}"
    rounded: "{rounded.md}"
    width: "360px"
  pr-row:
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    padding: "8px 12px"
  pr-tab:
    textColor: "{colors.muted}"
    typography: "{typography.body-strong}"
    padding: "0 10px"
    height: "38px"
  pr-tab-active:
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    padding: "0 10px"
    height: "38px"
  tk-row:
    textColor: "{colors.muted}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  tk-row-open:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  tk-row-touch:
    textColor: "{colors.muted}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
    height: "44px"
  tk-ring:
    backgroundColor: "transparent"
    rounded: "{rounded.circle}"
    size: "11px"
  tk-ring-done:
    backgroundColor: "{colors.add}"
    rounded: "{rounded.circle}"
    size: "11px"
  tk-reader:
    textColor: "{colors.ink}"
    typography: "{typography.reading}"
    width: "1180px"
  tk-title:
    textColor: "{colors.ink}"
    typography: "{typography.ticket-title}"
  tk-margin:
    padding: "26px 28px 40px"
    width: "400px"
  tk-stop:
    backgroundColor: "{colors.ground}"
    rounded: "{rounded.circle}"
    size: "11px"
  tk-stop-on:
    backgroundColor: "{colors.control}"
    rounded: "{rounded.circle}"
    size: "11px"
  tk-stop-release:
    backgroundColor: "{colors.ground}"
    rounded: "{rounded.circle}"
    size: "17px"
  tk-release-numeral:
    textColor: "{colors.ink}"
    typography: "{typography.display}"
  tk-kv-row:
    textColor: "{colors.faint}"
    typography: "{typography.meta}"
    height: "40px"
  tk-skel-bar:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.sm}"
    height: "9px"
  avatar:
    backgroundColor: "{colors.hairline-strong}"
    textColor: "{colors.ink}"
    rounded: "{rounded.circle}"
    size: "16px"
  sm-line:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.md}"
    padding: "30px 24px 22px"
  sm-stop:
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    width: "200px"
  sm-glyph:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.circle}"
    size: "14px"
  sm-glyph-head:
    backgroundColor: "{colors.ink}"
    rounded: "{rounded.circle}"
    size: "14px"
  sm-glyph-tip:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.none}"
    size: "11px"
  sm-ring:
    backgroundColor: "transparent"
    rounded: "{rounded.circle}"
    size: "11px"
  sm-ring-ok:
    backgroundColor: "{colors.add}"
    rounded: "{rounded.circle}"
    size: "11px"
  sm-ring-bad:
    backgroundColor: "{colors.delete}"
    rounded: "{rounded.circle}"
    size: "11px"
  sm-note:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    padding: "10px 14px"
  ctx-hint:
    textColor: "{colors.faint}"
    typography: "{typography.meta}"
  modal:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    width: "560px"
  modal-head:
    padding: "16px 14px 14px 20px"
  modal-body:
    padding: "16px 20px 20px"
  modal-foot:
    padding: "12px 16px 12px 20px"
  modal-hint:
    textColor: "{colors.faint}"
    typography: "{typography.meta}"
  route-station:
    backgroundColor: "{colors.ink}"
    rounded: "{rounded.circle}"
    size: "9px"
  route-station-lost:
    backgroundColor: "{colors.delete}"
    rounded: "{rounded.circle}"
    size: "9px"
  route-name:
    textColor: "{colors.ink}"
  modal-row-label:
    textColor: "{colors.muted}"
    typography: "{typography.meta}"
    width: "100px"
  stop:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    height: "32px"
  stop-fixed-mark:
    backgroundColor: "{colors.ink}"
    rounded: "{rounded.none}"
    size: "7px"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.delete}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "30px"
  button-danger-filled:
    backgroundColor: "{colors.delete}"
    textColor: "{colors.panel}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 14px"
    height: "30px"
  settings-box:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.md}"
  settings-row:
    textColor: "{colors.muted}"
    typography: "{typography.body}"
    height: "30px"
  settings-value:
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
---

# Design System: Gitnetix

## Overview

Slate night. The app is one cool monochrome field, slate fading to black, that a developer keeps open beside their editor all day. Nothing on it is decorative: white (ink, in light mode) is the only control colour of its default theme and the selection and focus colour of every theme, hue appears only when it means something, and the headline objects (release versions, ahead/behind counts) speak in a tall condensed display face. Everything else is quiet Inter and JetBrains Mono on hairline-ruled panels with 2 to 3px corners.

It replaces a look built from per-role hues (trunk orange, release violet, props cyan, selection blue), pills and glows. One piece of that look stays by owner decision: the flowing rainbow on anything an agent is working on, the one signal the owner loves and the one place the old hues and glow survive. The views, layout and behaviour of the app do not change; only this visual layer does.

The palette ships as one theme family, **Gitnetix Black & White** (`gitnetix-bw`) and **Gitnetix Black & White Light** (`gitnetix-bw-light`), in `src/lib/themes.ts`: every step is set exactly in the theme's `own` map. It is the default for new users (`DEFAULT_THEME`) and the pair "System" follows (`SYSTEM`). Gitnetix Dark and Gitnetix Light keep their own palettes in `app.css`, and the 34 third-party themes keep theirs through `tokens()`; all of them take this system's shapes, type, hairlines, map structure and neutral roles. The colour tokens below are the Black & White pair.

The approved reference is `.impeccable/mocks/slate-direction.html` (branch map and branch workspace at 1920x1080, each with the agents panel docked right, dark and light). Inside this world the branch map reads as a line diagram: one hairline trunk carries the shipped releases as stations, branches hang off it as small boxes (a header and one info row), ahead/behind rides on the incoming line as a small chip, and their commits float free beneath them.

Key characteristics:
- Cool slate-to-black ground, panels one step up, 1px hairlines.
- Branch map as a station line: hairline trunk, ring stations, two-row boxes, ahead/behind chips on the lines, floating commits.
- Pull requests and tickets read like the same page: rows with a status ring, a reading column, and in the margin a station line, a pull request's way to its base or a ticket's way to a release.
- Submodules read as a pin line: the pinned, checked-out and remote-tip commits as stops on one hairline, each action under the stop it moves the submodule to.
- Dialogs read as a route sheet: the operation drawn as a route under the title, labelled rows in a 100px label column, the steps it runs as stops on a rail, buttons at natural width on the right.
- White controls: solid white primary, 1px outline secondary; a dialog's last footer button fills red when it throws work away.
- Hue only for diff add/delete, warnings and conflicts, plus the flowing rainbow on agent work.
- Tall condensed numerals and versions; tracked small-caps labels.
- Thin 1.25px icon strokes; hard, short motion.

## Colors

Restrained strategy: tinted neutrals plus one control colour that is not a hue.

### Primary
- **Control White** (`#f2f5f8`; light mode **Control Ink** `#0b0f14`): the Black & White theme's `--accent`, so its primary buttons and links; also its `--route`, the checked-out route and the `main` station on the branch map. Text on it is `on-control`. The active segment, active status tags, tab underlines, check fills and focus rings are Ink (`--fg`) in every theme.

### Neutral
- **Ground** (`#0a0d12`, top of canvas `#0f151d`; CSS `--bg` and `--ground`): app background; the branch map canvas runs a vertical fade from ground-top to ground over its first 70%. The agents panel and terminal (`--term`) sit on Ground in both modes (light `#eef1f5`).
- **Panel** (`#0f141b`), **Raised** (`#151b24`), **Selected** (`#1b2330`): cards, raised rows and hover, selected rows.
- **Hairline** (`#1f2732`, `--line`) and **Hairline Strong** (`#2c3644`, `--line2`): every divider and card border. **Link Dim** (`#344050`, `--link`): branch map links that are not on your route, and the hairline a release drops to its merged branches. Themes that do not set these get them mixed from their own ink: `--line2` is 17% ink over panel, `--link` 22% ink over ground, `--ground` 3% ink over ground, `--route` is ink.
- **Ink** (`#e9eef4`), **Muted** (`#a3aebb`), **Faint** (`#808b9a`): text tiers. All pass 4.5:1 on ground and panel. Faint also draws the trunk hairline and the resting station rings.

### Status (meaning only)
- **Add** `#5fd39a`, **Delete** `#ff7b72`, **Warn** `#e8b85a`. Diff backgrounds are the same hue at 10% (light 8 to 9%). Behind counts use Delete (the line chip's ↓, the card's Behind numeral, the code view's "vs" pill, and the "↓N to pull" text on a branch box, the focus head and the card's Origin row). Warn marks a branch that needs you: an agent waiting, an idle branch's alert icon. On Submodules, Add marks Up to date only, Delete a conflicted or missing pointer, and Warn a submodule off its pin, a URL out of sync or uncommitted files inside it.

### Code
The Black & White pair highlights code in its two inks: keywords and types bold Ink, strings, numbers, functions, literals and properties Muted. Other themes keep their syntax hues.

### Agent working (owner exception)
- **Working Amber** (`#f7c48a`), **Working Violet** (`#c4a7ff`), **Working Cyan** (`#5fd0e0`), **Working Green** (`#62d6ae`); light mode `#a85a12`, `#6b46c1`, `#0e7490`, `#17744d`. In code `--g1` to `--g4`. These are the old Gitnetix role hues, kept for one signal only: an agent is working on this. They never mark a role, a type, a button or a selection.

### Named Rules
**The Control Rule.** Ink (`--fg`) means "this is yours": selection, the active tab, segment and tag, check fills and focus, in every theme. `--accent` means "you can press this" and marks controls only: primary buttons, links and a few control states. In Black & White the accent is white (ink in light), so ink is the only control colour; Gitnetix Dark/Light and the third-party themes keep their own accent as their control colour. Never spend an accent on selection, focus, roles or status.

**The Meaning Rule.** Branch type, trunk, release, props and people carry no hue. Type reads as a text label (FEAT, FIX); trunk and release read by position and the display face. Names carry no hue either, like branch types and labels: an avatar without a picture is the same neutral disc for everyone. A hue on screen must answer "added, deleted, warning or conflict", be the red dot of something new (`.update-dot`: a newer release, or a pull request or ticket not opened yet and each tab, filter and menu leading to it), or be the Agent Working rainbow.

**The Agent Working Rule.** Anything an agent is working on flows with the incumbent rainbow, and nothing else may. Text gets weight 600, a 90deg gradient of g1, g2, g3, g4, g1 at 300% size clipped to the text, flowing in 8s `steps(384)`, with no glow (the colour change is enough). Icons cycle their stroke through g1, g2, g3, g4 in 8s `steps(96)` with a `drop-shadow(0 0 5px)` of g2 at 45%; the working dot blinks and cycles the same way, with no glow. It appears on the top bar's Worktrees & agents icon, the project tab's dot while agents run, a branch box's "Claude working" info row, the selected card's Agent value, the focus head's agent pill, the agents panel's session dot and the current commit's station in the AI rebase dialog (an 11px disc cycling g1 to g4 in 8s `steps(96)`, no glow; Delete once the rebase stops). A waiting agent is Warn, never rainbow. Reduced motion stops all three animations and leaves the colours still.

**The Theme Rule.** Black & White is the default and what System follows; every other theme (Gitnetix Dark/Light in `app.css`, the 34 third-party themes through `tokens()` in `src/lib/themes.ts`) keeps its own ground, panel, text and accent, gets the derived steps (`--line2`, `--link`, `--ground`, `--route`, `--g1` to `--g4`) mixed from its colours unless it sets them, and takes the same shapes, type, hairlines and map structure. A third-party theme sets its raised, selected, hairline and status colours from its own palette in the palette's own roles (`own`); a colour under the floors (muted 4.5:1, faint 4:1, status and link text 4.5:1 on light panels and 4:1 on dark ones) only moves lighter or darker. Role hues are neutral in every theme: no component reads `--trunk-fg`, `--release-fg`, `--prop-fg` or `--mod-fg` for a role (`tokens()` still emits them for the marketing website, syntax highlighting and the agent-working rainbow read them).

## Typography

**Display:** Antonio 600 (Google Fonts / Fontsource), tall condensed.
**UI:** Inter 400/500/600.
**Refs and code:** JetBrains Mono 400/500/600 (already in the project).

Character: one loud condensed voice for the few numbers and versions that matter; everything else is small, even and tabular.

### Hierarchy
- **Display** (Antonio 600, 30px, line-height 1): the next release in its box on the branch map (`v0.6.0`) and on a ticket's Release station; uppercase with 0.02em tracking, the current theme's name on the Appearance page.
- **Display Title** (Antonio 600, 18px, line-height 1, 0.06em tracking, uppercase): screen titles at the left of the toolbar (BRANCH MAP).
- **Page Title** (Antonio 600, 24px, line-height 1, 0.05em tracking, uppercase): the title of a full page (Analytics, Tickets, Templates, AI setup). **Hero Title** (Antonio 600, 32px, 0.04em, uppercase): the heading of the welcome screen and of each first-run setup step.
- **Display Numeral** (Antonio 600, 44px, line-height 1): headline counts with a Label caption under them (Ahead / Behind / WIP files on the selected card; KPI values in Analytics, Sprints, Weekly).
- **Body** (Inter 13px/18px, 400; 500 for tabs and segments): all UI text.
- **Meta** (Inter 12px/16px): secondary lines on cards and rows, floating commit subjects, release dates on the trunk, context-menu hints (faint).
- **Label** (Inter 600, 11px, 0.14em tracking, uppercase): column headings (TRUNK, BRANCHES), branch type (FEAT), status tags (CHECKED OUT, MERGED, DEFAULT, NEXT), stat labels, the code view's rail sections (STAGED, UNSTAGED, COMMIT MESSAGE; 0.12em there).
- **Button** (Inter 600, 11px, 0.12em tracking, uppercase): regular buttons.
- **Button Small** (Inter 500, 12px/18px, no tracking, sentence case): small toolbar buttons and toggles (Fit, Show all).
- **Ref** (JetBrains Mono 13px, 500; 600 for the current branch and `main`): branch names, refs, shipped versions on the trunk, file paths. Code view crumbs are Mono 13px. A submodule's path heads its detail in Mono 600 22px/28px at -0.01em, wrapping anywhere.
- **Count** (JetBrains Mono 11px, 500): counts after tab and segment labels, the ahead/behind line chip, the Esc key cap. Commit ages use the same face at 400, faint, beside the author's avatar.
- **Field** (Inter 12.5px/18px): text inputs and the file rows of the code view's rail (file name 500 ink, its folder 11.5px faint).
- **Code** (JetBrains Mono 12px/20px): diffs, logs, terminal.
- **Ticket Title** (Inter 600, 26px/32px, -0.015em, balanced wrap): a ticket's or a pull request's title at the head of its page; 22px/28px when the page is under 520px wide.
- **Reading** (Inter 14px, line-height 1.65): a ticket's or a pull request's description in the reading column.

All numbers use `font-variant-numeric: tabular-nums`. Nothing functional is set below 11px.

### Named Rules
**The One Loud Voice Rule.** Antonio is used only for screen and page titles, the welcome and first-run setup headings, the next release, headline numerals, the current theme's name on the Appearance page, and the project's name pressed into the branch map's field. Shipped versions read in Mono. Never Antonio for body, buttons, labels or branch names.

**The Mono Rule.** Mono is for what a machine hands back: paths, SHAs, refs, URLs and code, plus the Count role's tabular numbers and key caps. Plain words are never Mono: menu hints, captions and sentences are Inter, and a hint or sentence that holds a SHA or path wraps only that string in Mono (the menus' Copy SHA hint, the stale-remote box's submodule names).

## Layout

4px grid. Shell rows: repo tab bar 40px (Settings gear cell and profile button flush at its right end), section tabs 40px (the app's six: Workspace, Pull requests, Tickets, Release notes, Submodules, Analytics; no counts), toolbar 48px. Cards pad 12px 14px (16px on the selected-branch card); rows are 32px (rail sections), 30px (rail files), 22px (floating commits) or 20px (diff lines). Map column headings (TRUNK, RELEASES & STRAIGHT TO MAIN, BRANCHES) sit 20px below the toolbar; floating commits indent 18px from their box's left edge (14px under `main`, whose box pads 14px on the left since its station sits on the trunk); trunk stations keep an even 36px pitch. Map geometry (`BranchMap.tsx`): trunk hairline at x 26, the default branch's column at x 46 and 280px wide, branch columns at 404 + 392 per level and 320px wide; boxes 28px apart within a parent, 40px between parents; floating commits start 6px under their box. On open the map keeps its own top left when the selected box shows whole from there, so the trunk stays in view; otherwise it centres the box, leaving 376px (`CARD_ROOM`) for the selected branch's side column. Gaps: 8px inside groups, 24 to 32px between groups. Density stays where it is today; the redesign changes surfaces, not layout. The agents panel docks on the right below the toolbar in both views at the app's 460px default, so the map loses that width; at 1920x1080 the panel plus the 360px side column still leave the branch column clear. The code view's grid is 320px files rail | code | 460px agents panel. Phone layout (max 480px, or 900px with a coarse pointer) keeps its single pane and bottom tab bar; under 720px the map drops its title, legend and toolbar spacer, and the selected card moves above the map instead of over it.

## Elevation & Depth

Flat. Resting surfaces have no shadow: depth is the step from ground to panel to raised plus a 1px hairline. Menus, popovers and toasts get one shadow (`--shadow`, `0 12px 32px -8px rgba(0,0,0,0.6)`; light mode `rgba(15,20,30,0.18)`). Modals get none: a panel with a 1px hairline (`--line`) border over a scrim (`rgba(5,6,8,0.55)`; light `rgba(30,30,36,0.32)`), because the bundled WebKitGTK 2.50 redraws a blurred shadow on every repaint under it. No glows, no coloured halos, no drop-shadow filters, except the Agent Working Rule's soft g2 drop-shadow on agent-work icons.

Focus: `outline: 1px solid` ink, `outline-offset: 2px`. No blurred focus halo. The selected-branch card floats over the map but stays flat: panel plus hairline-strong border, no shadow.

## Shapes

Corners are 3px on controls, boxes, cards and inputs, 2px on status tags, check boxes, the "+" square, the line chip and the key cap, 0 on shell bars and tabs. Circles only for avatars, status dots, stations (trunk, route, run) and the timeline commit marks, plus radio inputs (round, an ink dot of 3px radius when picked). No pills: anything that was `border-radius: 999px` becomes 3px unless it is a dot. A dashed border or line means falling behind, idle, uncommitted, not there yet or not there at all (falling-behind box, its link and its line chip; the 6px WIP dot; a not-cloned submodule's ring, its Not cloned tag, the pin line's rail toward new remote commits and its rail when there is no remote). A dashed route line in a dialog head means the same: not happening yet. Two square silhouettes join the circles: a submodule's remote tip is an 11px square turned 45deg, so the commit you don't have yet reads apart from the ones you do; a fixed step on a dialog's stop list is a 7px ink square with no radius, apart from the checkbox of an optional one; and a switch's 10px knob is a square with no radius.

## Components

### Buttons
- **Primary:** solid accent (the control colour), on-accent text, Button type, 30px tall, 3px corners. Hover: 8% toward ground. Disabled: the secondary outline (hairline-strong border, transparent) with a faint label, never a washed-out fill.
- **Secondary:** transparent, 1px hairline-strong border, ink text. Hover: raised background. Disabled: 40% opacity. Pressed: 1px down.
- **Small:** 28px, padding 0 10px, Button Small type (sentence case), muted, ink on hover; toolbar actions and toggles.
- **Icon:** a bare 28px square, muted, ink on hover.
- A button's icon never shrinks: in a tight button the label gives way.
- **Destructive:** secondary shape with delete-coloured text, everywhere but one place: the last button of a dialog footer, when the dialog exists to throw work away (Confirm, discard, drop, delete), fills with Delete, Panel text, hover 12% toward ink, disabled as the outline with a faint label (owner decision, 2026-11-22). A red button that is not the footer's last (Abort rebase beside Try again) stays outlined and sits at the far left, apart from the primary.

### Tabs (repo tabs and section tabs)
Muted text; the active one is ink with a 2px ink underline (inset box-shadow). Repo tabs are separated by hairlines and show a 6px ink dot when that repo has activity; while agents run in it the dot follows the Agent Working Rule. The top bar's first cell (52px, hairline on the right) is the "Worktrees & agents" layers icon (18px, muted), not a logo; it flows with the rainbow while an agent runs. At the bar's right end, a 44px Settings gear cell (muted, raised and ink on hover, hairline on its left) sits before the 48px profile button.

### Segmented filters
1px hairline-strong outline, 3px corners, 28px tall, segments split by hairlines. The active segment inverts (ink background, ground text).

### Check toggles
Map filters that switch a set on or off (Merged, Falling behind, Shipped). 28px tall, 1px hairline-strong outline, 3px corners, muted Inter 500 with a Mono 11px faint count. A 12px square box with 2px corners sits before the label: faint outline when off; filled ink with a ground check mark when on, and the label turns ink. A related action joins its toggle as a split (Falling behind | Clean up), sharing one border.

### Switches
An on/off setting in the settings panel (`.switch`, `role="switch"`). A 28x16 track with the 3px corners of the other controls and a 10px square knob 2px from the edge: faint outline and faint knob when off; filled ink with a ground-coloured knob when on. The knob snaps across with no slide. Hovering its row lifts the outline to muted; keyboard focus draws the 1px ink ring. The whole row is its label, so a click anywhere on the row flips it. Map filters stay check toggles.

### Toolbar
The 48px row under the section tabs: the screen title in Display Title, then the Everyone/Mine segment, the check toggles, and, pushed right, a 28px icon button for search, a small outlined stash button (stash icon and "N stashes", sentence case; only when the project has stashes), a fetch icon button, and a zoom group (minus, Mono 12px percentage, plus, Fit) in one outlined 3px box.

### Status tags
Label type in a 1px hairline-strong box with 2px corners. One state per screen inverts (ink fill): CHECKED OUT on the current branch, NEXT on the next release. On merged stations the tag tightens to 2px 6px padding.

### Trunk
The leftmost map column. A vertical 1px hairline in Faint runs the map's whole height. Shipped versions sit on it as 11px ring stations (faint ring, ground fill) at an even 36px pitch, oldest at the top; each carries a Mono 13px version, a faint Inter 12px date and a "N commits" unfold button in Mono 11px faint with a chevron. The latest shipped version's ring and text are ink. `main` is a 17px station at the same pitch: a 1.5px ring in the route colour with a filled core, where the white route starts; its header box sits beside it with no ring of its own. Merged branches hang further down the same line as 7px stations, each with a 12px check, the Mono 12px name and a MERGED tag, followed by an outlined "Clean up merged" button. A release carries its own merged branches the same way, on a Link Dim hairline dropping from its ring.

### Branch boxes
A box holds a header row and one info row, never commits. Panel background, 1px hairline-strong border, 3px corners, padding 8px 24px 8px 18px, column layout with a 4px gap (60px tall; the next release 74px).
- **Header row** (20px; 34px on the release box, carrying its Antonio numeral and the NEXT tag): type label (faint), name (Ref), status tags. Nothing else.
- **Info row** (18px, Inter 12px muted): the branch's non-commit facts, one line. The agent state (blinking dot plus "Claude working"; a waiting agent's dot is Warn: "Codex waiting for you"); the WIP button ("WIP 2 · +48 −12": ink, Inter 500, a 6px dashed ink dot before it, Add/Delete counts in Mono 12px 500, underline on hover, opens the code); "N commits since vX · 1 release open" on the default branch; "release/x · from main · 3h ago" on a release; "↓N to pull" in Delete when origin has N commits the branch lacks; "no commits yet"; "idle 41 days · falling behind main" after a 12px Warn alert icon.
- **Station and "+":** an 11px ring station sits on the left border at the header row's centre (top 18px; 25px on the release box), filled with the route colour on the route. A 20px "+" square (2px corners, panel fill, hairline-strong border, muted icon; ink on hover) straddles the right edge at the header row (top 8px; 15px on the release box): always shown where lines leave and on the checked-out box, shown on hover or focus elsewhere.
- The checked-out box's border is ink; a falling-behind box's border is dashed.
- A box the git host protects (branch protection, a ruleset) is hatched: 1px lines at 135° in Ink at 6%, 8px apart, over its fill, the read-only zone of a technical drawing. Its info row says it in words, after the agent and WIP: a 12px lock, then "Protected · pull requests only". No hue: protection is a fact about the branch, not a status.

### Behind line chip
Behind lives on the line, not in the box: a square chip centred on the midpoint of each incoming line whose branch is behind its parent. Ahead is not shown on the line. 18px tall, padding 0 6px, 1px hairline-strong border, 2px corners, ground fill, Count type (Mono 11px 500) in muted, reading "↓behind" in Delete. On the route its border takes the route colour and its text ink; on a falling-behind line its border is dashed. With a behind count it is a button that rebases onto the parent (ink border and text on hover); while the branch's agent works it is `aria-disabled` with a not-allowed cursor and a title saying why. Otherwise (a remote or non-work branch) it is a plain label.

### Floating commits
Commits float under their box with no container, indented 18px. Rows are 22px: subject in Inter 12px muted (ellipsis), the author's 14px avatar and the age on the right (age in Mono 11px faint); the whole row turns ink on hover. Only commits float: the box's situation, agent and WIP live in its info row. The list ends with "See all N" in tracked caps (Inter 600, 11px, 0.12em, faint). Merged stations and "Clean up merged" follow on the trunk or release line below.

### Branch map route
**The Hairline Rule.** Every map line is a hairline. The route from the trunk to the checked-out branch is 1.5px in the route colour (control white, ink in light mode); every other link is a 1px Link Dim curve; a falling-behind branch's link is dashed 3/4. No thick transit lines, no hue on the route, no pulse travelling along it, no glow. A one-line legend box floats at the canvas's bottom left (8px in, 16px up; 1px hairline-strong border, 3px corners, ground at 85%, padding 6px 12px, Inter 12px muted) with the route, other lines, falling behind and the line chip. Keys that don't fit wrap out of sight, never cut in half, and a "See all" link lists them in a 360px modal. It stops short of the selected branch's side column.

### Selected-branch card
Heads the selected branch's side column, floating top right over the map (16px in, 360px wide; 288px when it stands alone), panel background, 1px hairline-strong border, 3px corners, 16px padding, 14px gaps, no shadow; it fades in and, when the column runs out of height, gives way first and scrolls. Top: type label and the Mono 14px 600 name with a fold chevron; then status tags; then Ahead / Behind / WIP files in Display Numeral (behind in Delete). A full-width outlined "Look at the code" button with its WIP count right-aligned in Mono 11px muted; a muted 12px sentence on the branch's situation; a Parent / Origin / Ticket / Agent list (faint terms, Mono ink values right-aligned; a working Agent value flows with the rainbow). A protected branch's card takes the box's hatching, a PROTECTED status tag with an 11px lock after its other tags, and under the numerals a muted 12px sentence saying the git host protects it and that pushing and merging into it are locked. It ends with the suggested next step as a full-width primary split button (the app's label, such as "Stage & commit all", with a sparkle icon), the overflow part split off by a hairline-strong divider.

### Map files panel
Under the card in the same column, 12px below it, filling the height the card leaves (at least 180px): panel, 1px hairline-strong border, 3px corners. Head (padding 10px 10px 10px 12px, a hairline under it): a WIP / Branch / Project segmented filter filling the row, then, in tree mode, a collapse/expand-all chevron icon button, then the tree/list toggle. Its rows are the files rail's file rows; the Staged and Unstaged section rows stick to the top on panel. A new list starts expanded, Project collapsed. A picked file floats its diff over the rest of the map with the same 16px margins, stopping 16px short of the column: ground fill, 1px hairline-strong border, 3px corners.

### Pull requests and tickets: the shared page
Both screens are the same page: a toolbar, a list in groups, then a page to read with its way down the right margin as a station line. What one of them learns, the other has.
- **Toolbar:** the map's 48px toolbar, in one order: the screen's title in Display Title, where it reads from, whose items, which ones, then a 28px "By …" menu for the grouping; pushed right and never apart, the search (28px tall, up to 280px, its placeholder naming what it looks through), a sync icon button whose tooltip says when it last synced, and the outlined buttons that make something new. When they don't all fit after the filters they take the next row together, which the search fills. Nothing in it is a white primary: the page's next step is. On a phone it stands in three rows, 4px apart: whose items, the other filters, then the search with sync at its end; its controls are 36px tall, making something new is a plus in the page's header, and the detail pane goes without the toolbar.
- **List:** 400px, 280px to 720px when dragged, never more than half the window. Label group heads with a Mono count, and the open row takes an inset 1px ink outline. Under Everyone, a line names who has the rows below it (18px avatar, 12px muted name, Mono count), the avatar over the rows' rings; By person makes those the group heads. A red dot before a title is something new, and opening it clears the dot.
- **Notes over the list:** a 1px hairline-strong box (3px corners, padding 8px 8px 8px 12px, 12.5px muted) says what the list couldn't read, with Retry, or what AI suggests, with its buttons. A failed refresh keeps the rows it already had. While AI or a sync works, the button that started it holds the spinner.
- **Head:** the reading column's first line, 12.5px muted: the Mono 500 ink number or key, who or where, then the actions pushed right as small buttons (Edit, Open on its host or tracker, a copy-link icon). With the line beside it and under 1000px of pane, those turn into icons with tooltips. The title follows in Ticket Title.
- **Writing:** one box everywhere a comment, a reply or a review is written (`WriteBox`): a text that grows with what is typed up to 360px, then a row with its tools, a faint Ctrl or ⌘ ↵, Cancel and the send button. What is typed is kept when the page changes.
- **Narrow panes:** under 760px of pane the page scrolls as one: the head, the description, the line between hairlines, then the comments. Under 520px the title drops to 22px/28px, paddings to 16px, the actions to 34px icons.

**The Next Step Rule.** A page has one white primary, what comes next for that item. When nothing is next, or while the user writes, there is none.

### Pull requests screen
- **Toolbar:** `host · owner/repo` in Mono 12px faint, which gives way first, the repository before the host; a Mine / To review / Everyone segment with faint counts; an Open / Closed segment, not on To review; the grouping (By status, By person), not on Mine; then New pull request with the selected branch in Mono 11.5px at 70% opacity when it has work to open, from a 1440px window.
- **Groups:** Ready to merge, Needs work, Waiting, Draft, then Merged and Closed.
- **List rows:** two lines, padding 8px 12px. An 11px status ring says what it waits for first: an Add ring and dot when ready, Delete when a check fails or it conflicts, Warn when its author has something to answer (changes requested, open conversations), an ink ring half full while checks run and three quarters full while it waits for people, dashed for a draft, an Add disc once merged, a faint core once closed. Beside it the title (Inter 13px 500 ink) and its age in Mono 11px faint; under them `#number` and the head branch in Mono 11.5px faint (→ base only when they don't all go to the same one) and, right, those words in 12px, coloured like the ring for a failure or an answer to give and left out when the group already says them.
- **Head:** after the title, where it stands with its ring, then Review and the next step (Merge into, Ready for review, Resolve conflicts, Reopen), right after the words so that nothing moves from one tab to the other. The primary is Review when the pull request waits for the user's review, else the next step. While checks still run, Merge is a plain button that asks before it merges; only a conflict turns it off.
- **Merge line:** the margin's stations: Ticket when its branch has one, Branch, Checks, Review, Conversations, then the branch it merges into as the 17px station, a 26px branch picker while it can change. What nothing asks for has no station. A station that holds the rest back rings in Delete or Warn, and its host's own reason to wait is said under it in 12px muted. Checks list what fails or runs first, then "Show all N"; each reviewer is a row with an 18px avatar and their vote.
- **View tabs:** a 38px row under the head: Conversation and Files changed, Inter 13px 500 muted with a Mono 11px faint count; hover and the selected tab turn ink, the selected one with a 2px inset ink underline. Files changed takes the whole pane: the files on the left, the code on the right, the margin gone.
- **Conversation:** the description, then the threads as 1px hairline cards: the file and line in Mono on top, the lines it is about, the comments, then a reply row. A resolved one folds to a single line. The new comment box ends the page.
- **New pull request modal:** on a fork, the repository it opens on; From → To branch pickers; then its commits, or why it can't open.

### Tickets screen
A ticket reads like a page, and its way to a release is drawn as a station line beside it, in the branch map's grammar.
- **Toolbar:** a 28px trackers menu (up to 220px: All trackers or one tracker with its count, and Connect another tracker), a Mine / Everyone segment, the "Active sprint" (or cycle) check toggle when Jira or Linear cycles are connected, the grouping (By status, By release, and By person under Everyone); after the search and sync, a small "Triage N unplanned" button with a sparkle when open releases have unplanned tickets on screen, and New ticket.
- **List rows:** one line a ticket, at least 32px, padding 0 12px, 10px gaps, 1px apart. An 11px status ring: to do an empty faint ring; in progress an ink ring half full; in review three quarters full; ready to merge an Add ring with an Add dot; done an Add disc with a ground check. Only ready and done are green. Then the key in Mono 12px faint (one width for the whole list), the title in muted Inter 13px with an ellipsis, the release AI suggested for it (a sparkle and the version, 11px muted) until it is accepted or dismissed, and the priority as three bars 2.5px wide (Delete urgent, high an orange mixed 60/40 from Warn and Delete, medium faint with a 32% hint of Warn, faint otherwise). An agent on the ticket's branch puts the working dot before the title (Agent Working Rule); a waiting agent's dot is Warn. The open row's key and title turn ink. Ticket types and labels show as text, never hue. On a phone each row takes two lines, 44px, padding 8px 12px: the ring and title, then the key, priority and suggestion.
- **Loading:** "Syncing tickets…" with a spinner (12px muted, padding 12px 18px 8px), then seven 33px skeleton rows: a ring drawn in Hairline Strong, a 46px bar and a title bar, 9px tall in Raised with 2px corners.
- **Empty states:** with no tracker connected, the empty state shows the line a ticket travels above its text: Ticket, Branch, Pull request and Release as faint stations down a Hairline Strong line, the release the 17px station, then "Connect a tracker" as the primary. A filtered-out list says why in a 20px 18px padded block and offers Clear search, Show everyone's tickets, Show every sprint or Show all trackers as small buttons.
- **Reader:** the detail pane holds a reading column and a right margin, each scrolling on its own. The column starts at the pane's left and goes up to 1180px wide (padding 24px 32px 64px), so a ticket's head and a pull request's are in the same place. Under the head, the fields 14px lower as a wrapping row of 28px field menus at 12.5px (up to 240px): status with its ring, assignee with the avatar, priority, type (a menu for Jira, plain muted text otherwise) and labels for Linear. The body follows 28px down, 32px between sections: the description in Reading type, then criteria, files and comments under Label section heads with Mono counts. Criteria lie open between hairlines (36px rows), never in panels.
- **Work line:** the margin, 400px with a hairline on its left (padding 26px 28px 40px; 320px under 1000px of detail pane), lists Ticket, Branch, Pull request and Release as stations down a Hairline Strong line, 22px apart. Reached stations fill with the route colour and the line between them is 1.5px route; the next station rings in ink, or in Delete or Warn when it holds the rest back; later stations and their line are dashed. Release is the 17px station (1.5px ring). Each station carries a Label name (ink once reached), a 13px line and a 12px muted meta line, and holds what can be done there: the ticket's status and how long it has been in it, with who opened it and when; the branch in Mono 500 with commits, WIP and parent, its agent state (rainbow while working, Warn while waiting), Start a branch or Go to branch, and the AI's own actions on a quieter row; the pull request's Mono number and what it waits for, with Open or Show pull request; the release as a Display numeral with its tag, itself the menu that changes it, or an AI suggestion with Dismiss and Accept; once out, "Shipped in vX".
- **Planning rows:** under the work line, a hairline above them, what its tracker plans: Fix versions, Sprint, Parent, Project, Estimate, Time left and Labels as 40px rows split by hairlines, the term in a 112px column in 12px faint, the value 12.5px or a full-width 30px menu select.

### Submodules screen
A submodule is three commits on one line, pinned, checked out and remote tip, and every action sits on the stop it moves the submodule to.
- **Toolbar:** the map's 48px toolbar. "SUBMODULES" in Display Title, the project and count, an All / Needs you segment, when remotes were last checked in 12px faint, a check-remotes icon button, Add submodule, and Update all as a primary split. On a phone the detail pane goes without the toolbar and Update all moves under the rows as a full-width 40px split, a hairline above it.
- **List rows:** two lines a submodule under Needs you / Up to date group heads: an 11px status ring, the path in 12.5px 500 ink and the status word at the right in 12px (muted; ink for something new, Warn, Delete or Add with its ring), then the last commit's subject in 12px faint with the commit in Mono 11.5px. While it updates a spinner stands in for the ring and the word reads "Updating". Loading reads ".gitmodules" with a spinner over skeleton rows: a ring drawn in Hairline Strong and 9px Raised bars.
- **Status rings:** 11px, 1.5px stroke. Up to date fills Add; something new to take (new on the remote, a new pin staged) is an ink ring with a 2px ink centre dot; a drift (off its pin, URL out of sync, uncommitted files) is a Warn ring; a conflicted or missing pointer fills Delete; not cloned is a dashed faint ring. Green means Up to date and nothing else.
- **Status tags:** the same tones on the status tag: Add, Warn and Delete text with their hue mixed about half into a Hairline Strong border (Add 45%, the others 50%), an ink border and text for something new, a dashed border for not cloned.
- **Detail:** up to 1180px, 28px gaps. The Mono path title with its status tag and a 12.5px muted sub-line (Mono values 12px), its actions top right; the pin line; notes; then Details (a 120px-term key-value list between hairlines, 13px/20px, muted terms, Mono values 12px, links underlined in Hairline Strong) beside Last commit checked out (a 14px 500 subject over a 12px muted author line), 1.15 to 1 columns 28px apart; then the last command's output in a 280px-tall scrolling pre. Under 760px of detail the two columns stack.
- **Pin line:** a panel (1px hairline, 3px corners, padding 30px 24px 22px) holding the stops on one hairline, centred. Each stop is 200px wide and centred: a 14px glyph, its Label name in ink (Delete when the stop is broken), the commit in Mono 14px 500 (faint "none" or "no pin" when there is none), a 12px/17px muted caption, and its action 8px under it. Glyphs: pinned is an ink ring on panel; checked out a filled ink dot; pinned and checked out together (the stops merge when they are the same commit) a ring with a 2.5px centre dot; the remote tip the turned square in Muted; not cloned or no remote a dashed faint ring; a broken stop rings in Delete. The rail runs from the centre of one stop to the centre of the next, 1px, its count centred above it in Inter 12px 500 muted (plain words, so not Mono; the remote ref inside it in Mono 11.5px): Warn with a tick per commit (up to nine) while the checkout drifts off the pin ("2 ahead of the pin"); dashed Muted with ticks toward new commits on the remote ("3 new on origin/main"); solid Hairline Strong when there is nothing new; dashed Hairline Strong when there is no remote. A checkout only behind its pin comes first on the line.
- **Stop actions:** small buttons under their stops (Back to pin under Pinned, Pin this commit under Checked out, Pull latest under Remote, Clone on a not-cloned pin, Go commit on a staged pin, Remove entry in Delete on a missing pointer). Exactly one is the white primary: the one on the stop that fixes the state.

**The Station Action Rule.** On a station line each action sits under the stop it moves the subject to, and exactly one white primary goes on the stop that fixes the state; every other action there is a small outlined button. A pull request's one primary sits in its head instead, beside where it stands: it stays in reach over its files, where the line is gone.

- **Narrow pin line:** under 620px of detail the line stands up: stops run top to bottom in a 22px glyph column, the label, commit and caption beside it left-aligned, each button at the right of its stop; the rail is vertical at 10.5px, its count left-aligned under the stop, and each stop's segment down to the next rail takes that rail's style.
- **Notes:** under the pin line, a 1px-hairline 3px box of hairline-split rows (padding 10px 14px, 13px at 1.45, 12px gaps): a leading 14px Warn icon, the sentence (Mono 12px for URLs and paths), and an optional small action at the right (Sync URL), white only when the pin line above has no white button of its own. Never a coloured side bar.
- **Stale remotes:** when a remote check can't reach some remotes, the list stays and an error box over it (Delete border and wash, text in ink, 12px gaps, 10px from the pane edges) says "Could not reach N remotes.", names those submodules in Mono 12px and says their new counts are from the check before, with Try again as a small button inside the box on the right. A list that can't be read at all uses the same box with the reason and Try again.
- **Empty and add:** no submodules shows a mini pin line (Pinned, Checked out, Remote in Label type, faint, glyphs drawn in Hairline Strong on a dashed rail) over the usual empty state with Add submodule as the primary. The add modal says where the submodule lands before it clones, in a 1px-hairline box with a 12px pin glyph, Mono 12px ink paths in 12.5px muted text. Its footer follows the dialog footer (see Dialogs).

### Focus head (code view)
A 48px bar above the code view. Left: a "Branch map" back control (check-toggle shape with a back icon) carrying an Esc key cap (Count type, faint, 1px hairline-strong border, 2px corners, padding 0 5px). Then crumbs in Mono 13px muted with faint › separators, the current one ink 500, followed by the CHECKED OUT tag. Pushed right, status pills in Mono 12px muted, 18px apart: "↑4 ↓2 vs v0.6.0" (↓ in Delete), the agent state with its dot (rainbow while working), "↑1 to push".

### Code header
Above a diff: the file or commit title (Inter 13px 600) with what it is in a 12px meta line beside it (the kind in faint first, then muted facts), wrapping under the title when narrow; actions on the right. No kicker or eyebrow above the title.

### Files rail (code view)
The app's left rail in the new style, 320px, hairline on the right.
- **Head:** padding 14px 16px, 12px gap. The branch name (Ref 500) with "from v0.6.0" in 12px faint and a tree/list icon toggle on the right; under it a WIP / Branch / Project segmented filter in three equal columns.
- **Section rows:** 32px. A tracked-caps toggle (Inter 600, 11px, 0.12em, faint, ink on hover) with a 12px chevron and a Mono 500 count ("STAGED 1"); icon actions on the right as 24px buttons with 13px icons (stage all or unstage all, discard all; discard turns Delete on hover).
- **File rows:** 30px, Field type. A Mono 600 status letter (A in Add, M muted), the file name in ink 500 then its folder in 11.5px faint, +/− counts in Mono 12px Add/Delete. Per-row stage and discard icons show on hover, focus or selection. Hover and the selected row sit on the Selected background.
- **Commit box:** at the bottom, a hairline above it, padding 10px 16px 14px, 8px gaps. A "COMMIT MESSAGE" section toggle with a small outlined "Draft" button (24px check-toggle shape, sparkle icon, AI drafts from staged files); a Summary input ("Summary — leave empty for AI"); a Description textarea; and a full-width primary split "Commit 1" with a sparkle, the count at 70% opacity, and an options part.

### Avatars
A person is a small neutral circle, or their picture. `Avatar` (`src/components/Avatar.tsx`, class `.user-avatar`) draws the person's picture when there is one: their Gravatar when it is turned on in the profile, and for your own commits your profile's photo or Gravatar. Otherwise it shows initials on one disc for everyone: Hairline Strong (`--line2`) with the initials in ink, Inter 600 whatever face the row around it uses, slightly tight (-0.02em), the capitals centred; no per-person hue, in any theme (Meaning Rule). From 22px it holds two initials at 42% of its size, never under 11px; under 22px the first initial alone at 11px, or 3px under the dot's size when the dot can't hold 11px (the 12px commit avatar in the focus timeline, 9px). Sizes in use: 12, 14, 16, 18, 20, 24 and 28px. The full name is its tooltip and label; where the name already shows beside it (Analytics, ticket comment authors) it is decorative, hidden from assistive tech and without a tooltip. Not part of this rule: your own profile picture (`ProfileAvatar`), which keeps the colour and emoji you chose for it, and the agent provider's logo mark (`.ag-avatar`).

### Inputs
Ground fill, 1px hairline-strong border, 3px corners, Field type in ink, faint placeholder. A single line is 32px with 0 10px padding; a textarea is 64px with 8px 10px padding. Focus: the border turns ink (no outline).

A large text box, for an explanation, is one field in one border: the text, then a bar under a hairline, 8px of padding around its buttons, with Dictate (mic icon and word, icon only in a row of icon tools) and what else goes with the text (Attach files, Send). The mic is there at all times: when a scroller or a phone's keyboard cuts the box, its bar stays at the bottom of the part in view. While it listens, it is filled and the border is ink: a filled button never comes closer than 8px to the bar's edges. A one-line box (title, name, branch) and the code of a conflict have no mic; the shortcut still dictates into a one-line box.

### Agent activity
A 6px dot that blinks in two steps (1.5s, no smooth pulse) plus the words "Claude working". While the agent works, dot and words follow the Agent Working Rule. A waiting agent's dot is plain Warn with "Codex waiting for you". Under reduced motion nothing blinks or flows.

### Agents panel
The app's right agents/terminal panel, docked below the toolbar in both views, 460px wide, ground fill, 1px hairline on its left.
- **Tab bar:** 34px, panel fill, 1px bottom hairline. Tabs are Inter 12px 500 muted, padding 0 12px, a 1px hairline on their right; hover ink; the active tab is ink with an inset 2px ink bottom rule. Shell carries a 12px chevron. The session tab follows: the working dot, the branch in Mono 12px ink, then "main checkout" in faint that truncates first. After a spacer, the icon cells: 34px wide and the bar's full height, no border or radius but a 1px hairline on the left, 16px icons in Muted that never shrink (close, expand, collapse; the collapse chevron turns -90deg when the panel docks at the side).
- **Log:** padding 16px, 14px gaps, Inter 13px muted for the assistant. The user's message is plain ink text beside their 22px profile avatar (10px gap), with no rule or bubble; one sent while the agent works stays muted until it goes out. A meta line (Inter 11.5px faint) appears under a message on hover, 32px in, past the avatar. Tool rows are Mono 12px faint with a 12px file icon and Add/Delete counts. Code names inline in Mono 12px ink. Thinking is three 6px muted dots that hop 3px in four steps (1.333s, staggered), off under reduced motion.
- **Input box:** 0 16px 16px from the panel edges, 1px hairline-strong border, 3px corners, panel fill, 12px padding and gaps; the border turns ink on focus-within. Text on top: a borderless 13px textarea (faint placeholder), growing to three lines. Under it one row: attach and dictation icon buttons, the compact model picker (28px, 1px hairline-strong outline, 3px corners, Inter 12px), a spacer, then a labelled action button. While the agent works and the box is empty it is Stop: secondary shape, Delete-coloured text. Typing swaps it to the primary Queue (agent working) or Send, each with its icon and word.

### Dialogs
Every dialog goes through `Modal` or `Confirm` (`src/components/ui.tsx`) and reads as a route sheet: what moves where, then the steps it runs, then one confirm. The approved reference is `.impeccable/mocks/modals-a.html`.
- **Box:** 560px wide by default (up to the viewport less 16px each side, at most the viewport height less 32px), panel fill, 1px hairline border, 3px corners, no shadow, over the scrim. It rises 4px and fades in over 160ms with the standard ease.
- **Head:** padding 16px 14px 14px 20px, a hairline under it. The title in Inter 15px 600 (never Antonio), an optional 12px muted sub-line 3px under it, then icon actions and the 28px close button at the right (a minus for a dialog that only tucks its running work into a corner chip). No kicker or eyebrow above the title.
- **Route:** when the dialog moves something, the head's second row draws it: the source name, a 9px ink station, an ink hairline with a small Inter 11px muted label centred on it ("rebase onto", "merges into", "new worktree"), a second station and the target name. Names are Mono 12px 500 ink and give way (ellipsis, 45% each at most) before the line does. The target's station is hollow (a 1px ink ring) while it does not exist yet; the line is dashed (4px on, 4px off) while the move waits on something; when the move throws the target away the line and its station are Delete and its name is Delete, struck through. On phones the line drops its label so the names keep their room.
- **Labelled rows:** a form inside a dialog is rows, not stacked fields. Each row is a two-column grid: a 100px label column (Inter 12px/18px muted, 7px from the top so it sits on the control's text line; a faint 11px second line when the label needs one) and the controls beside it, 16px apart. Rows are split by a hairline with 14px above it. A row's sentence sits on the label's line at 12.5px/18px; what a pick means goes under the control in 12px muted. On phones (480px, or 900px with a coarse pointer) the label goes back above its controls.
- **Stop list:** what an action does, in the order it runs. Rows at least 32px, 12px between marker and label. A fixed step is a 7px ink square; an optional step is the 14px checkbox, and its label turns faint when off; a hairline-strong rail runs from each marker to the next, under them. A note sits at the stop's right in 11px faint; a stop's own options open under it, 26px in, only while it is on.
- **Footer:** padding 12px 16px 12px 20px, a hairline above it. A note at the left in 12px faint: the Ctrl/⌘ ↵ hint with the primary's verb ("Ctrl ↵ create", key caps in the focus head's style), or "This cannot be undone." on a Confirm. The buttons sit together at their natural width on the right, 8px apart: Back, then the one loud control last, the white primary or, when the dialog throws work away, the filled red button. A secondary red button that is not last goes to the far left. Short of room the note takes its own line above the buttons; on phones the buttons share the width equally and the Ctrl ↵ hint is hidden.
- **Keys:** Escape and a press on the scrim dismiss; Ctrl/⌘+Enter presses the footer's enabled primary unless a field inside took the key. A Confirm starts focus on Back, so a stray Enter throws nothing away.
- **Words:** "Back" is the dismiss button in dialog footers. Dialogs say what they do in plain sentences; no git command is shown.
- **Running work:** the AI rebase dialog draws the commits it replays as stations on a hairline-strong line (9px rings): replayed ones fill ink and their line turns ink, the current one is an 11px disc under the Agent Working Rule, red where the rebase stopped. Past 24 commits it falls back to a 6px Raised bar with 3px corners.

**The Route Rule.** A dialog shows the operation before its form: the route of what moves where in its head, the steps it runs as stops, then labelled rows, and exactly one loud control, last in the footer.

### Context menus
A menu item's hint sits at the right end of its row, 12px from the label, in Inter 12px faint (Meta type), clipped with an ellipsis at half the row so the label keeps its room. Plain words stay in Inter; a hint holding a SHA wraps the SHA in Mono (Copy SHA in the commit and stash menus). The Mono Rule.

### Settings panel
The panel's home is a spec sheet: every setting is a short label and its current value, changed in place. Its header is the screen title, SETTINGS in Display Title, with the version beside it in Mono 11px faint. On top, the profile card (64px avatar, name with Edit, Duplicate and Delete at top right, identity, note, other profiles) sits beside the "Gitnetix on your phone" card with its QR code. Below, a box per scope: the open project over two columns, the app and AI & connections stacked in the third, all ending on one line, and a row under them with Remove project and Logs.
- **Box:** panel fill on the ground, 1px hairline-strong border, 3px corners; its head is the scope's name (Inter 14px 600), a faint hint and, for a project, its path in Mono 11px with `~` for the home folder, cut from its start. Its actions (`aside`) sit at the right of the head; when they no longer fit beside the title they wrap to a line of their own.
- **Row:** 30px (40px on phones) on a 1px hairline: the short label in muted Inter 13px, then its value in ink 500. A switch flips in place; a value with a chevron-down opens a context menu under it, right-aligned; a value with a chevron-right opens its page in the panel (lists such as branch types, worktree files, shortcuts, AI setup). Paths, branch-type prefixes and format strings in values are Mono; keys are key caps.
- **Group label:** Label type (wide-tracked caps, faint) over its rows; its sentence shows on hover and keyboard focus.
- **Full sentences:** a short label's full sentence shows on hover and on keyboard focus of its row. A touch screen has no hover, so it prints the sentence under the label in faint 12px, and each group's sentence under the group label, except where the sentence only repeats the label.

### Settings pages
Every page the sheet opens (`SettingsPage` in `Menu.tsx`) is built from the same pieces (`src/components/Sheet.tsx`: SheetBox, SheetLabel, SheetSwitch, SheetChoice, SheetLink, SheetRow) on the home's ground and width (`.menu.menu-home > .menu-sheet`, 1160px max), boxes 16px apart. Two pages lead with a preview instead (owner pick): Appearance and Animations. Page CSS sits at the end of `app.css` under "settings pages", one prefix per page.
- **Header:** the panel header carries the page's name in place of SETTINGS, with Back. A page's own actions (Reset all, Copy all and Clear, the template count) render at the header's right through `PageTools`, never inside the page. A page under a page (an AI provider, a template) opens in place with its own name in the header.
- **Custom rows:** a row whose right side is not a value, switch or arrow (key caps, a status, buttons, a field) is a SheetRow on the same 30px hairline.
- **Appearance (`.thm-*`):** the current theme drawn large (250px, 200px on phones) beside its name in Display and the System / Dark / Light segment; under it every theme as a tile (auto-fill from 176px, 92px drawing) that draws the app in that theme's own ground, panel, text and accent. Hover lifts the drawing's border to muted; the picked or focused tile gets a 1px ink outline 2px out.
- **Animations (`.anim-*`):** a card per animation (auto-fill from 220px, hairline-strong border, 3px corners) with a 92px stage on the ground looping that animation, and a 36px row with its name and switch. An off card stops where it stands and fades its stage to 35%; every stage stops under reduced motion and when the app is idle.
- **Shortcuts (`.kbs-*`):** a box per group, the keys as key caps at the right of each short name. A changed shortcut adds a faint 11px "changed" after its label and a reset icon; recording turns the row to the selection fill with a dashed key field. Locked keys show their caps unfilled in muted.
- **AI setup (`.ais-*`):** the providers box and the default box beside task routing (1 : 1.25). Effort is a row of level bars: 6x10px cells 2px apart with 1px corners, hairline-strong outline, filled ink up to the level. Routing groups tasks under Writing, Thinking and Agents; each reads AI, model and effort as one value of three menus, the arrow on the last. A task on the default AI reads just "Default AI".
- **Templates (`.tpl-*`):** a box per job in two columns, a template per row; its radio picks the job's default, and global skills are switches at the row's end.
- **Worktree paths (`.wtp-*`):** one path per 30px row with a leading faint file, folder or link icon, its remove button shown on hover and keyboard focus, an add field with its button as tall as the field; paths inherited from elsewhere read faint.
- **Branch types (`.bty-*`):** Row 1 and Row 2 in two columns of 32px rows, each type's tag last on its row; its tools show on hover and keyboard focus, always on touch. In a narrow panel the release tag wraps under its name.
- **Logs (`.lgs-*`):** this run and the file on disk side by side, then the entries box filling the rest of the panel height, scrolled inside, with an All / Errors segment and Find in its head; entries are Mono 12px rows of time, level and message.
- **Search fields** on these pages carry `data-no-mic`, so the dictation shortcut leaves a search bar alone.

### First-run setup
Two panes split by a hairline (`.ob` in `app.css`, `Onboarding.tsx`): the step at the left (40%, 440px at least), the map the setup draws at the right. Under 1000px only the step stays, in a 640px column.
- **Step:** the stations of the route on top (a 1px ink line runs to the current one), a Hero Title, one muted sentence of 14px, the choice, then a footer that never moves: Back at the left, the one loud control at the right, focused, so Enter goes on.
- **Its map (`SetupMap.tsx`):** the branch map's own classes, 620 by 280, at 1.2 where there is room. `main`, one branch `feat my-setup`, and a commit per choice, newest first. A 14px muted caption under it says how to read it. The first step shows the website's film in its place.
- **Agent:** while its test runs the branch reads "{agent} working" under the Agent Working Rule: it is an agent at work. Its card reads "Connecting…", and the main button already goes on.
- **Motion:** the mark assembles facet by facet (0.8s), the map draws itself trunk first (0.8s), a theme spreads from the click (0.5s), the branch folds back into `main` (0.3s), and `main` flies to its place on the project's map, whose branches rise after it (0.7s). Each plays once and holds nothing back. "Page fade" and reduced motion turn them all off.
- **Get started (`GetStarted.tsx`):** a 330px hairline panel over the map's legend, four rows of 34px: a 16px ring that takes a green check once done, the label, a chevron. It leaves with the last row or on close, and does not show on phones.

### Deliberate omissions from the mock
Not built, by choice, and not components: counts on the section tabs, "fetched Xm ago" by the fetch control, the 44px icon rail beside the diff, and the agent's duration on map boxes.

## Do's and Don'ts

### Do:
- **Do** use ink for selection and focus in every theme, and `--accent` only for controls (white in Black & White).
- **Do** show a disabled primary as the outline with a faint label.
- **Do** show branch type, trunk and release by label, position and type, not hue.
- **Do** keep colour for add, delete, warn and conflict only.
- **Do** set screen and page titles, the next release and headline numbers in Antonio, everything else (shipped versions included) in Inter and JetBrains Mono.
- **Do** keep every view, control and behaviour exactly where it is today.
- **Do** draw the branch map in hairlines: 1.5px route, 1px other links, dashed 3/4 when falling behind, 1px faint trunk.
- **Do** keep branch boxes to a header row and one info row, and let commits float beneath them with no container.
- **Do** put ahead/behind on the incoming line as a chip, a rebase button when there is a behind count.
- **Do** put shipped releases on the trunk as ring stations at an even 36px pitch, `main` as the large station where the route starts.
- **Do** mark everything an agent is working on with the flowing rainbow (the Agent Working Rule), and stop it under reduced motion.
- **Do** dock the agents panel right at 460px in both views.
- **Do** put each action under the station it moves the subject to, with exactly one white primary on the station that fixes the state.
- **Do** set menu hints, captions and sentences in Inter, and wrap only a SHA, path, ref or URL inside them in Mono.
- **Do** draw a dialog's operation as a route under its title, its steps as stops, and its form as labelled rows with a 100px label column.
- **Do** end a dialog footer with Back then one loud control at natural width: the white primary, or the filled red button when the dialog throws work away.
- **Do** show a setting as a short muted label and its value on a hairline row: a switch for on or off, a value with a chevron for a menu or a page, the full sentence on hover and keyboard focus, printed under the label on a touch screen when it adds words.
- **Do** build every settings page from the sheet's boxes and rows on its ground and width, with the page's own actions in the panel header; only Appearance and Animations lead with a preview.

### Don't:
- **Don't** use gradient text, glows, coloured halos or drop-shadow filters, except the rainbow on agent work under the Agent Working Rule.
- **Don't** use the working hues for anything but an agent working; a waiting agent is Warn.
- **Don't** use pills (999px radius) or radii above 3px on rectangles.
- **Don't** give branch types, roles or sections their own hue.
- **Don't** use spring or bounce easing; motion is short ease-out, under 200ms. Only the first-run setup plays longer, once, up to 0.8s.
- **Don't** put a shadow on a resting surface.
- **Don't** set functional text below 11px.
- **Don't** draw thick transit lines or a coloured route on the branch map; the red route of the trunk reference is not adopted.
- **Don't** put commits inside a branch box or wrap them in a card on the map.
- **Don't** put ahead/behind inside the box, or a separate rebase button under the commits.
- **Don't** put a coloured side bar on a box, note or callout; a note is a hairline row with a leading icon.
- **Don't** stretch dialog footer buttons to equal widths or stack field labels above their controls in a dialog, except on phones.
- **Don't** fill a red button anywhere but the last place in a dialog footer; elsewhere destructive stays the outline with red text.
- **Don't** put a shadow on a modal; it is a hairline panel over the scrim.
