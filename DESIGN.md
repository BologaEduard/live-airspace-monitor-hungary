---
name: Airspace
description: "Night atlas: cool paper, deep chart surfaces, precise evidence."
colors:
  paper: "#f2f5f6"
  surface: "#fff"
  ink: "#182d40"
  muted: "#526879"
  border: "#dce4e8"
  chart: "#152b3b"
  amber: "#e5b664"
  coral: "#b45e42"
  flight-high: "#dceff6"
  flight-low: "#79b5cb"
  flight-unknown: "#a7b4c2"
  trail: "#82b9cf"
  focus: "#367a99"
typography:
  headline:
    fontFamily: "'Manrope Variable', sans-serif"
    fontSize: "clamp(28px, 2.6vw, 38px)"
    fontWeight: 750
    lineHeight: 1.2
    letterSpacing: "-.035em"
  title:
    fontFamily: "'Manrope Variable', sans-serif"
    fontSize: "27px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-.035em"
  body:
    fontFamily: "'Manrope Variable', sans-serif"
    fontSize: "14px"
    lineHeight: 1.75
  label:
    fontFamily: "'Manrope Variable', sans-serif"
    fontSize: "13px"
    fontWeight: 650
  measurement:
    fontFamily: "'Manrope Variable', sans-serif"
    fontSize: "23px"
    fontWeight: 650
    letterSpacing: "-.025em"
rounded:
  panel: "14px"
  field: "6px"
  control: "8px"
spacing:
  inline: "8px"
  control-gap: "10px"
  compact: "12px"
  group: "16px"
  panel-gap: "22px"
  inset: "24px"
components:
  button-play:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    rounded: "{rounded.control}"
    size: "38px"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "5px"
    padding: "9px 7px"
  input-search:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "4px"
    height: "38px"
  select-aircraft:
    backgroundColor: "#fafcfc"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: "10px 28px 10px 11px"
    width: "100%"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
  tag-local:
    textColor: "{colors.muted}"
    rounded: "{rounded.field}"
    padding: "7px 11px"
  marker-selected:
    textColor: "{colors.amber}"
    backgroundColor: "#e5b66416"
    rounded: "50%"
    size: "32px"
---

# Design System: Airspace

## Overview

**Creative North Star: "Night atlas"**

Night atlas pairs cool paper surfaces with deep chart fields. Manrope provides a single, precise typographic voice; warm selection and restrained evidence color make state changes legible.

The material is flat and lightly bounded. Depth comes primarily from tonal separation, with small shadows reserved for floating controls and disclosures.

**Key Characteristics:**

- Cool paper and deep blue tonal separation.
- Amber selection and ice-blue observations.
- Compact controls with explicit focus and data-quality states.

## Colors

The palette combines cool neutral chrome, a deep chart field, ice-blue observations, and warm state accents. Frontmatter owns the normative color values.

### Primary

- **Chart blue** defines dark geographical and annotation surfaces.
- **Amber** identifies selected aircraft and their observed trails.

### Secondary

- **Flight high / flight low** distinguish the two altitude bands; **trail** carries background observed paths.
- **Coral** marks preliminary evidence candidates.

### Neutral

- **Paper** is the application background; **surface** is the white control and panel plane.
- **Ink**, **muted**, and **border** establish text hierarchy and thin divisions.
- **Flight unknown** supports a dashed ring, rather than assigning an unknown altitude to either altitude band.
- **Focus** is the keyboard focus outline color.

**The State Evidence Rule.** Pair state color with text, shape, or selection semantics; missing altitude retains its dashed ring even under selection.

## Typography

Self-hosted Manrope Variable, with sans-serif fallback, is used throughout. No separate display or monospace family is implemented. The frontmatter roles describe actual desktop rules rather than a proposed complete type scale.

The headline is the page title; the title is selected identity; body describes evidence; labels serve compact controls; measurement emphasizes telemetry. Timestamps and measurements use tabular numerals. Supporting prose ranges from compact labels to readable evidence with generous line spacing. The page title becomes fixed at 28px at the compact layout; measurement sizes change with available space.

## Layout

The current web expression has a maximum shell width of 1860px, with fluid horizontal insets `clamp(20px, 3.2vw, 52px)`. Its desktop workspace uses a flexible primary area, a 318px companion panel, and a 22px gap. At 1600px the companion grows to 355px; at 1100px it narrows to 290px with a 16px gap. At 780px the workspace stacks, and at 500px controls wrap and shell insets narrow to 12px. These are observed web layouts, not requirements for every future surface.

The chart height is `clamp(390px, 51vh, 620px)` on desktop, 450px at the stacked breakpoint, and 300px at the narrow breakpoint. Compact chart annotations use opaque chart-colored bands so paths do not compete with text. Secondary geographic labels are reduced on compact screens.

## Operational workspace (2026-12-06, current)

Three views behind header tabs: **Map** (full-height map + 384 px sidebar with active
alerts and the selected aircraft), **Alerts** (log of alerts opened up to the current
frame, status at that frame; a row selects the aircraft on the map) and **Method** (data,
detection, evaluation tables, limitations). All playback and view controls sit in one
floating dock over the map. Surfaces: paper < surface < raised, hairline dividers, one
elevation shadow for floating layers (readout, dock, map controls). Tabular figures
everywhere. Light and Dark themes switch chrome and cartography (`map.js` palettes).

Motion (revised the same day after user feedback that the rebuild felt static): one
arrival (camera descends from an oblique view, readout/dock/sidebar rise in order); sky
toggle (sun sets, moon rises) with a circular theme reveal from the button; views slide in
from the direction of travel, alert rows stagger once on entry. Data-driven feedback only:
new alert entry slides in, one ping on a marker when its alert opens, Alerts count bumps,
heading swaps on selection, lost-contact ghost breathes, play button ring while playing.
All off under `prefers-reduced-motion`. Still removed: glass blur, glow gradient, pills,
all-caps labels, middle-dot separators.

Alerts view: a radar scope (dark instrument in both themes; Hungary and the observation box
projected around the box centre, rings every 100 km, a sweep whose pass lights up active
blips via Web Animations synced to the sweep) beside a causal lane timeline and flight
strips (type edge, measured value vs threshold gauge, live status dot, expandable evidence).
Method view: a six-stop route with a plane that flies to the selected step, rule cards with
small animated glyphs, and charts (accuracy dot + 95% interval on a zoomed axis with the
always-normal baseline, macro-F1/κ bars from zero, recall dumbbell, McNemar dot count).
Alert-type and detector colours are separate categorical sets checked with the dataviz
palette validator in light and dark; identity is never colour alone (shape, label).
Hover answers: values scale up, rows lift, other chart rows dim with a tooltip.

Weather layers sit under borders, water and labels so the chart stays legible: clouds as
alpha from IR brightness (white on Dark, slate on Light), temperature as a fixed diverging
RdYlBu ramp in 2 °C bands with darker isotherms (0 °C darkest), 0.68/0.55 opacity; clouds
smoothstep alpha plus a 3 px blur against blocky satellite pixels. Controls live in a
persistent weather card (top right): switch rows with status, and per active layer a
legend that explains it (cloud opacity strip; temperature scale with today's range,
pointer marker, value under the pointer and below the selected aircraft). The camera keeps
the observation box clear of the card; on phones the card shrinks to two switches and the
scale. Source credit appears in the card only while a layer is on. Older notes below describe the
original Night atlas build.

## Live mode (2026-12-06)

Live reuses the replay workspace: the source badge reads **Live** with a pulsing green dot,
**Source unavailable** / **Live feed delayed** (amber, notice explains it is a provider
problem) or **Live stopped** (grey, with the reason). The caption shows the last poll time,
the countdown to the next poll and remaining credits. The follow button reads
**Following live** / **Back to live**; new polls glide in only while following.

## Colour dosage (60-30-10, 2026-12-06)

- **60%**: cool neutrals (paper, surfaces, lines). **30%**: the deep blue-green family (ink,
  aircraft, Hungary outline, primary controls). **10%**: saturated colour, spent only on what
  needs attention: active alerts, the selected aircraft and the evidence overlay.
- Category hues stay as validated; their dosage changed: closed alert rows use a neutral edge, a
  muted gauge and a faint severity mark; the Active counter is coral only above zero; Method
  cards lost their coloured top bars (the glyphs carry the category).
- Map labels that collided at the regional view are placed by hand (Vienna and Budapest left
  of their dot, Croatia below Zagreb); the dock goes icon-only below 1400 px and wraps its
  timeline below 1100 px so it never covers the zoom buttons.

## Optional map features (2026-12-06)

- **Layers menu** (top right of the map): closed by default so the map stays clear; the button
  shows how many layers are on and Esc closes it. Inside, *Weather* and *Traffic* switches share
  one row style; a switched-on layer opens its detail (legend, source time, caveat) below.
- **Altitude colours**: one blue ordinal ramp, five bands, validated for both themes (light
  `#6aabf1→#0e3d7e`, dark `#257de0→#eef6ff`); missing altitude is grey and dashed, never a band.
  The selected trail keeps its amber selection colour.
- **Density**: single-hue heatmap from transparent to the column tones; intensity scales with the
  sample count so long recordings do not saturate.
- **Aircraft card**: Follow (text button, pressed state), 3D model switch with a small preview
  canvas and a "generic shape" note, collapsible Recent profile.
- **Alerts view, Traffic**: count line (accent) with dashed "without altitude" line, the future
  hatched like the lane timeline, horizontal histogram bars from 0 in the band colours, table view.

## Elevation & Depth

White surfaces against cool paper and the dark chart provide structural depth. Thin borders separate panels. Shadows are limited to the chart control group (`0 3px 10px #05121c2b`), the data disclosure (`0 8px 32px #122d4121`), and aircraft icon drop shadows (`0 2px 2px #071724a0`).

Arrival uses a 450ms fade with a 4px translation and the shared easing curve. Evidence chevrons rotate over 180ms. Map fitting takes 650ms when animation is permitted. Reduced-motion preference removes arrival and transitions and makes map fitting immediate.

## Shapes

Panels use the panel radius; field controls and tags use the field radius; the play control uses the control radius. Quiet buttons are gently rounded at 5px. Aircraft targets are circular, with selection expressed through color, a translucent fill, and an outline. Borders remain thin. These differentiated radii are intentional; there is no universal pill treatment.

## Components

### Buttons

The dark square play button is the filled action. Quiet buttons stay transparent until hover, when a pale blue-gray background appears. The follow control uses a pale selected background and darker blue text. Disabled controls lower opacity to .45. Global keyboard focus is a 3px outline offset by 4px; selected aircraft use amber focus.

### Inputs / Fields

Search is borderless on a white toolbar, with a slash shortcut hint on wider screens. Select fields use a thin border, pale fill, and inline SVG chevron. Search and selection retain native semantics and visible keyboard focus.

### Navigation

Compact text navigation and inspector tabs use a 3px bottom indicator for the current item, with muted inactive text. The inspector tab bar stays visible while its panel scrolls. Navigation and tabs are separate implemented components, not interchangeable interaction patterns.

### Chips / Tags

The local-preview tag is a small outlined rectangle. The evidence count is a compact, softly rounded neutral badge. Neither is an interactive filter chip.

### Cards / Containers

White panels use thin cool borders and the panel radius. Inner content is grouped using spacing and dividers rather than nested elevated cards. The quality note has a pale blue-gray fill; stale quality uses a warm tinted fill and explicit wording.

### Aircraft and observed trails

Aircraft targets remain 32px; their SVG is 22px on desktop. At 780px and below, unselected SVGs shrink to 14px while selected ones remain 22px. Stale markers use .45 opacity. Unknown altitude has a dashed ring; unknown track uses a nondirectional circular symbol. Background trails use a 1px stroke at .32 opacity, reduced to .1 on compact screens. Selection uses a 2.1px amber trail at .95 opacity. These chart details describe the present signature component, not a generic chart theme.

### Evidence disclosure

Candidate entries use thin separators, a coral warning SVG, a bold compact heading, timestamp metadata, and an expanding evidence body. The disclosure chevron rotates when open. Physical evidence and limitations stay associated within the same disclosure.

## Do's and Don'ts

### Do:

- **Do** keep selection amber and evidence indicators coral.
- **Do** retain tabular numerals for measurements and timestamps.
- **Do** retain visible focus, reduced-motion support, and explicit unavailable states.

### Don't:

- **Don't** represent missing telemetry as zero or a normal status.
- **Don't** remove the dashed missing-altitude ring when an aircraft is selected.
- **Don't** use aircraft rotation to imply a known track when track is unavailable.
