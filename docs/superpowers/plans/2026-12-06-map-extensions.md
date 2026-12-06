# Map Extensions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add nine optional, switchable extensions to the web UI. The selected aircraft gets a
flight profile chart, type and registration, and a 3D model. The map gets altitude-coloured
trails, a chase camera, traffic density, airspace boundaries, a jump-to-alert evidence view
and shareable links. The Alerts view gets traffic statistics.

**Architecture:** One small feature registry (`web/src/features.js`) holds every on/off
switch, mirrors it into the URL and notifies listeners. Each extension is one focused module
that reads the same causal frame data as `render()` (frames up to `state.index` only) and
draws through a narrow `AirspaceMap` method. Heavy parts (three.js) load lazily only when
switched on. Aircraft metadata and airspace outlines are small static files built offline,
with their licences recorded.

**Tech Stack:** Vite 8 + vanilla JS, MapLibre GL JS 6.19, three.js (new, MIT, lazy-loaded),
Python 3.13 CLI for offline data builds, Playwright (Edge, swiftshader), pytest.

**Spec:** The decisions in this conversation (2026-12-06). The author chose A1–A3, B1–B2,
C1–C2 and D1–D3, all as optional switchable features. The Design decisions section below
records them.

## Design decisions

| Id | Feature | Where | Switch | Default |
|---|---|---|---|---|
| A1 | Flight profile chart: altitude, speed, vertical rate over the trail window, alert marks and the rule threshold | Aircraft card, below the measurements | `profile` | on |
| A2 | 3D model of the selected aircraft: on the map in 3D mode (at altitude ×8, heading = track) and as a rotating preview in the card | Card switch "3D model" | `model3d` | off |
| A3 | Type, model and registration from the OpenSky aircraft database (subset for the bundled aircraft) | Aircraft card rows | none (shown when known) | — |
| B1 | Trails coloured by altitude band; in 3D mode the selected trail becomes a floating ribbon at its altitude | Layers card, "Altitude colours" | `altcolour` | off |
| B2 | Chase camera behind the selected aircraft; right-drag rotate and pitch in 3D mode | Card button "Follow" | `follow` (not in URL) | off |
| C1 | Hungarian airspace outlines (FIR, TMA, CTR) from openAIP, CC BY-NC 4.0 | Layers card, "Airspace" | `airspace` | off |
| C2 | Traffic density heatmap of all positions **up to the current frame** | Layers card, "Traffic density" | `density` | off |
| D1 | "Show on map" for an alert: jump to the frame it opened, select the aircraft, fly there, draw the evidence overlay | Sidebar alert entries and Alerts-view strips | none | — |
| D2 | Shareable link: `?d=<dataset>&t=<epoch>&a=<icao24>&f=<switches>#<view>`; "Copy link" button | Dock | none | — |
| D3 | Traffic statistics: aircraft count over time up to now (future hatched), altitude histogram of the current frame | Alerts view, new "Traffic" section | none | — |

The weather card becomes a **Layers** card with two groups: *Weather* (clouds, temperature,
unchanged) and *Traffic & airspace* (altitude colours, traffic density, airspace).

## Global Constraints

- Causal display: nothing may use a frame later than `state.index`. Heatmap, statistics,
  profile and jump target all stop at the current frame.
- Missing telemetry stays missing: a `null` altitude, speed or vertical rate is a gap in the
  profile and in the ribbon, never 0. Aircraft without altitude get no 3D model height. The
  card says "altitude unavailable".
- SI internally (m, m/s, epoch s, UTC). The display uses the existing units: m, km/h, m/s, deg, UTC.
- No new runtime requests to third parties. three.js, the aircraft subset and the airspace
  file ship in the build. `web/tests/static.spec.js` must still pass, since it blocks every
  other origin.
- Every switch is a real `<input type="checkbox" role="switch">` or `aria-pressed` button
  with a visible label. Under `prefers-reduced-motion` camera moves jump and models do not spin.
- Licences: three.js MIT; openAIP data CC BY-NC 4.0 with "Airspace: openAIP (CC BY-NC 4.0)"
  in the map attribution while on; aircraft metadata derived from the OpenSky aircraft
  database under the OpenSky Terms of Use, credited in the card note. Each is added to
  `THIRD_PARTY_NOTICES.md` in the task that introduces it.
- English UI, sentence case, no new decorative motion beyond what answers a user action.
- Each task updates `README.md` (one or two lines in "Local website preview") and adds one
  row to `docs/AI_LOG.md`, then commits and pushes (the Pages build deploys).

## Review Focus

1. **Aircraft without altitude or with gaps.** The profile shows a break, the ribbon skips
   the segment, and the 3D model sits at ground level with the label "altitude unavailable".
   Tests are in Tasks 2, 5 and 7.
2. **The followed or selected aircraft leaves the frame.** The chase camera stops, the
   button returns to "Follow", and the announcer says why. Tested in Task 6.
3. **Malformed or stale link.** An unknown dataset, a `t` outside the recording, an unknown
   aircraft or an unknown switch name is ignored without an error, and the page loads at its
   default. Tested in Task 10.
4. **WebGL or three.js unavailable.** The 3D model switch shows "3D model unavailable on
   this device" and the map keeps working. Tested in Task 5 with a forced load failure.
5. **Live mode.** Density and statistics grow with new polls, `t` in a link is ignored for
   live, and jump-to-alert works on live alerts. Tested in Tasks 8 and 9 with the
   `live.spec.js` mock.

---

### Task 1: Feature registry and Layers card

**Files:**
- Create: `web/src/features.js`
- Modify: `web/index.html` (weather card → Layers card with a second group), `web/src/main.js` (wire switches), `web/src/styles.css`
- Test: `web/tests/features.spec.js`

**Interfaces:**
- Produces:
  - `FEATURES = { profile: true, model3d: false, altcolour: false, airspace: false, density: false }`
  - `features.get(name: string): boolean`, `features.set(name: string, on: boolean): void`
  - `features.onChange(fn: (name, on) => void): void`
  - `features.serialize(): string` returns the comma list of switches that differ from the default, for example `"model3d,density"` or `"-profile"`.
  - `features.restore(text: string): void` ignores unknown names.
  - DOM switch ids are `layer-altcolour`, `layer-density` and `layer-airspace`. Each has a status `<small id="<id>-status">`.

- [ ] **Step 1: Write the failing test** `layers card lists traffic switches, all off by default`: open `/`, expect the `#layers-card` heading to read "Layers". `#layer-altcolour`, `#layer-density` and `#layer-airspace` exist and are unchecked; the weather switches remain. Toggling `#layer-density` sets `aria-checked`/`checked` and the status reads "On".
- [ ] **Step 2: Run** `PREVIEW_URL=http://127.0.0.1:8010 npx playwright test tests/features.spec.js` → FAIL (no `#layers-card`).
- [ ] **Step 3: Implement** `features.js` (in-memory map plus listeners) and the HTML group *Traffic & airspace* under *Weather* in the renamed card. The switches only call `features.set`; their layers come in later tasks.
- [ ] **Step 4: Run** the test and the whole server suite → PASS (weather.spec still passes after its selectors move with the card).
- [ ] **Step 5: Commit** `feat(web): feature registry and Layers card`.

### Task 2: A1 flight profile chart

**Files:**
- Create: `web/src/profile.js`
- Modify: `web/index.html` (a `<figure id="profile">` in the aircraft card with a `details.table-view`), `web/src/main.js` (`renderAircraft` calls it), `web/src/styles.css`
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Consumes: `features.get('profile')`
- Produces: `profileSeries(frames, index, icao24, windowFrames = 40) → [{ t, alt, speed, vr }]`. It reads only frames `index-windowFrames … index`. Missing values stay `null`.
- Produces: `renderProfile(svg, series, { alerts, thresholds })`. It draws three stacked mini charts sharing one time axis (altitude in m, speed in km/h, vertical rate in m/s with a dashed line at `-threshold_descent_rate_mps` when the aircraft has a descent alert) and alert-open ticks. A hover crosshair shows a tooltip with the values at that time.

- [ ] **Step 1: Write the failing tests.**
  - `profile shows only the past and breaks at missing altitude`: select an aircraft and move the timeline to frame 60. Expect `#profile path.altitude` to exist, and every `data-t` on the points is ≤ the frame time.
  - The same test, with a route that sets one middle frame's altitude to `null`, expects two altitude path segments.
  - `descent alert shows its threshold`: open the recorded bundle, jump to the first `unusual_descent` alert (use the sidebar entry after Task 3; until then set `#timeline` to its frame by index), and expect `#profile .threshold` with the text "−15 m/s threshold".
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `profileSeries` and `renderProfile` in plain SVG, following the Method-view chart conventions: 2 px lines, recessive axes, text in text inks, tooltip appended to `document.body`. The switch `profile` hides the figure.
- [ ] **Step 4: Run** → PASS; screenshot light, dark and 390 px.
- [ ] **Step 5: Commit** `feat(web): flight profile chart for the selected aircraft`.

### Task 3: D1 jump to alert with evidence overlay

**Files:**
- Modify: `web/src/main.js` (`jumpToAlert`), `web/src/map.js` (`showEvidence`, `clearEvidence`), `web/src/ops.js` (strip button "Show on map" calls `onJump`), `web/src/styles.css`
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Produces: `jumpToAlert(alertId: string): void`. It sets `state.index` to the **first frame whose `time >= opened.source_api_time` and `completed_at >= opened.event_time`**, or keeps the index with a notice if there is none. It then pauses, selects the aircraft, calls `map.flyToAircraft(lon, lat)` and `map.showEvidence(overlayFor(alert, frame))`.
- Produces: `overlayFor(event, frame) → GeoJSON FeatureCollection` with these features:
  - `signal_loss`: a point at the last position plus a dashed line to the constant-track projection (`last_velocity_mps × contact_gap_seconds` along `last_track_deg`), with the label "Projection, not observed".
  - `unusual_descent`: the trail segment over `confirmed_duration_seconds` before the alert.
  - `kinematic_outlier`: a ring at the aircraft.
- Produces: `AirspaceMap.showEvidence(fc)`, `AirspaceMap.clearEvidence()` and `AirspaceMap.flyToAircraft(lon, lat)`. The last one uses `jumpTo` under reduced motion.
- Changes `AlertsBoard` options: `onJump(alertId)` is added; `onShowAircraft` is kept.

- [ ] **Step 1: Write the failing test** `show on map jumps to the alert frame and draws evidence`: in the recorded bundle, open the Alerts view, click "Show on map" on the first `signal_loss` strip. Expect the view to be `map`, `#map-time` to equal that alert's open frame time, the selected aircraft to match, and the `evidence-overlay` source to have ≥ 2 features (via `window.__map.getSource`, exposed only when `import.meta.env.DEV` or under `?test`). The label "Projection, not observed" is visible.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** The overlay clears on the next manual selection or after a timeline move of more than 40 frames.
- [ ] **Step 4: Run** the whole suite → PASS.
- [ ] **Step 5: Commit** `feat(web): jump to an alert and draw its evidence`.

### Task 4: A3 aircraft type and registration

**Files:**
- Create: `src/airspace_monitor/aircraft_info.py`, `tests/test_aircraft_info.py`
- Modify: `src/airspace_monitor/cli.py` (`aircraft-info` command), `src/airspace_monitor/bundles.py` (`build_static_site` copies `data/demo/aircraft.json` to `aircraft.json`), `src/airspace_monitor/app.py` (`GET /api/aircraft` serves the same file), `web/src/main.js`, `web/index.html`, `THIRD_PARTY_NOTICES.md`
- Create (data, committed): `data/demo/aircraft.json`

**Interfaces:**
- Produces: `build_aircraft_subset(csv_path: Path, icao24s: set[str]) → dict[str, dict]` with the keys `registration`, `typecode`, `model`, `manufacturer`, `operator` and `category`. Empty strings become `None`; rows not in `icao24s` are dropped.
- Produces: the CLI `aircraft-info --csv <aircraft-database.csv> [--demo ...] --out data/demo/aircraft.json`. It collects the icao24s of all bundles and writes `{"source": "OpenSky aircraft database <snapshot>", "aircraft": {...}}` sorted by key.
- Produces: `typeShape(typecode: string|null) → 'narrowbody'|'widebody'|'regional'|'turboprop'|'business'|'helicopter'|'light'|'generic'` in `web/src/aircraft-types.js`. It is a lookup table of common ICAO type designators with prefix rules (A32x, B73x → narrowbody; A33x/A35x/B77x/B78x → widebody; E1xx/CRJx → regional; AT7x/DH8x → turboprop; C25x/GLF → business; EC/H1xx → helicopter; C1xx/P28 → light).
- Card rows: "Type" (`model` and `typecode`), "Registration", "Operator", each "Unknown" when absent. A note reads "Aircraft details: OpenSky aircraft database".

- [ ] **Step 1: Write the failing pytest** `test_subset_keeps_only_requested_aircraft_and_missing_as_none`: a 4-row synthetic CSV (columns as in the snapshot header: `icao24,registration,manufacturername,model,typecode,operator,...`), request 2 ids, expect exactly those 2 with empty fields as `None`. Add `test_cli_writes_sorted_subset_for_bundle_aircraft` with a tiny synthetic bundle.
- [ ] **Step 2: Run** `pytest tests/test_aircraft_info.py -v` → FAIL.
- [ ] **Step 3: Implement** with a streaming `csv.DictReader` (the file is large; never load it whole). Download the snapshot manually to `data/raw/` (ignored by Git), run the CLI once and commit only `data/demo/aircraft.json`. Record the snapshot name and date in THIRD_PARTY_NOTICES and README.
- [ ] **Step 4: Write the Playwright test** `card shows type and registration when known, Unknown otherwise`: route `/api/aircraft` to a fixture with one known id.
- [ ] **Step 5: Run** pytest and Playwright → PASS. Check that the static build serves `/aircraft.json`.
- [ ] **Step 6: Commit** `feat: aircraft type and registration from the OpenSky aircraft database`.

### Task 5: A2 3D aircraft model

**Files:**
- Create: `web/src/model3d.js` (lazy module), `web/src/aircraft-mesh.js` (procedural low-poly meshes per `typeShape`)
- Modify: `web/package.json` (add `three`, exact version pinned), `web/src/map.js` (`setModel(plane|null)`), `web/src/main.js`, `web/index.html` (card switch `#model3d` and `<canvas id="model-preview">`), `THIRD_PARTY_NOTICES.md`
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Consumes: `typeShape` (Task 4), `features.get('model3d')`, `ALTITUDE_EXAGGERATION` (map.js)
- Produces: `loadModel3d(): Promise<{ createAircraftLayer(map), createPreview(canvas) }>` through `import('./model3d.js')`.
- Produces: `createAircraftLayer(map)`, a MapLibre custom layer `id: 'aircraft-3d'`, with `.show({ lon, lat, altitude, track, shape })` and `.hide()`. Altitude `null` places it at 0 with the card label "altitude unavailable".
- Produces: `createPreview(canvas)` with `.show(shape, track)` and `.dispose()`. It rotates slowly unless reduced motion is set.
- Produces: `buildMesh(shape) → THREE.Group`. The meshes are original code: fuselage cylinder, swept wings, tail; engine count and wing position vary by shape. No downloaded models.

- [ ] **Step 1: Write the failing tests.**
  - `3D model appears for the selected aircraft and loads three.js only on demand`: count requests to `/assets/model3d-*.js`, which must be 0 before switching `#model3d` on and 1 after. Expect `#model-preview` to be visible and the map layer `aircraft-3d` to exist in 3D mode.
  - `model switch reports when 3D cannot load`: route the model chunk to a 500 response, switch on, and expect the text "3D model unavailable on this device", with the map still rendering (`#airspace-map[data-ready=true]`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Pin `three` to the exact current version via `npm install three@<version> --save-exact`. The custom layer uses `maplibregl.MercatorCoordinate.fromLngLat([lon, lat], altitude * ALTITUDE_EXAGGERATION)` and `meterInMercatorCoordinateUnits()` to scale the mesh (a fixed visual size of about 3 km so it reads at zoom 6–9).
- [ ] **Step 4: Run** → PASS; check the bundle: the main chunk is unchanged in size, and three.js sits only in the lazy chunk.
- [ ] **Step 5: Commit** `feat(web): 3D model of the selected aircraft`.

### Task 6: B2 chase camera and free 3D rotation

**Files:**
- Modify: `web/src/map.js` (`follow(plane|null)`, `enableFreeCamera(on)`), `web/src/main.js`, `web/index.html` (card button `#follow-aircraft`)
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Produces: `AirspaceMap.follow(plane)`. It calls `easeTo({ center, bearing: track ?? current, pitch: 60, zoom: 8.5, duration: glide })` per frame and `jumpTo` under reduced motion. `follow(null)` stops. A user drag or zoom stops following and calls `onFollowEnd('user')`.
- Produces: `AirspaceMap.enableFreeCamera(on)`, which enables `dragRotate` and touch pitch while 3D is on.
- `main.js`: following stops with the announcer text "Stopped following: aircraft left the recording" when the aircraft is absent from the current frame.

- [ ] **Step 1: Write the failing test** `follow keeps the camera on the aircraft and stops when it leaves`: select an aircraft, click Follow, play 3 frames, and expect the map centre to be within 0.05° of the aircraft. Then move the timeline to a frame without it and expect the button text "Follow" and the announcer text above.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): chase camera for the selected aircraft`.

### Task 7: B1 altitude-coloured trails and 3D ribbon

**Files:**
- Create: `web/src/bands.js`
- Modify: `web/src/main.js` (trails store `[lon, lat, alt|null]`), `web/src/map.js` (`trailSegments`, ribbon layer), `web/src/styles.css` (legend in the Layers card)
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Produces: `ALTITUDE_BANDS` (the five band names below, in order) and `altitudeBand(alt: number|null) → band` in a new `web/src/bands.js`, shared with Task 9.
- Produces: `trailSegments(trails) → FeatureCollection`, one LineString per consecutive pair with `band`: `'<1000' | '1000-3000' | '3000-6000' | '6000-9000' | '>=9000' | 'unknown'` from the mean of the two altitudes. If either altitude is `null`, the band is `unknown` and the segment is drawn dashed grey.
- Produces: the ribbon layer `selected-ribbon` (`fill-extrusion`) in 3D mode, with thin quads along the selected trail where `base = alt × 8 − 250`, `height = alt × 8`, skipping null-altitude segments.
- Colour: one sequential ramp with 5 steps, validated with the dataviz `validate_palette.js` for light and dark. The legend sits in the Layers card when on.

- [ ] **Step 1: Write the failing test** `altitude colours band the trail and leave unknown altitude dashed`: switch `#layer-altcolour` on and check that the `trail-segments` source has features with ≥ 2 distinct `band` values. With a route that nulls one altitude, expect a `band: 'unknown'` segment. In 3D mode `selected-ribbon` has features and none at height 0.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; screenshots light, dark and 3D.
- [ ] **Step 5: Commit** `feat(web): altitude-coloured trails and 3D ribbon`.

### Task 8: C2 traffic density heatmap

**Files:**
- Modify: `web/src/map.js` (`showDensity(points|null)`), `web/src/main.js` (accumulator)
- Test: `web/tests/extensions.spec.js`, `web/tests/live.spec.js`

**Interfaces:**
- Produces: `densityPoints(frames, index, step = 4) → FeatureCollection<Point>` built from every 4th frame `0…index`, with non-stale positions only. It is cached by `(dataset, index)`, and live mode extends the cache incrementally.
- Produces: `AirspaceMap.showDensity(fc)`, a MapLibre `heatmap` layer under the trails. The caption reads "Traffic density up to HH:MM UTC" in the Layers card.

- [ ] **Step 1: Write the failing tests.**
  - `density uses only frames up to now`: switch on, set the timeline to frame 10, record the feature count N10; at frame 200 the count is greater than N10; back at frame 10 it equals N10 again.
  - In `live.spec.js`: density grows after a mocked new poll.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): causal traffic density layer`.

### Task 9: D3 traffic statistics in the Alerts view

**Files:**
- Create: `web/src/traffic.js`
- Modify: `web/index.html` (section "Traffic" in `.ops`), `web/src/main.js` (`renderAlertLog` also renders traffic), `web/src/styles.css`
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Produces: `trafficSeries(frames, index) → [{ t, airborne, unknownAltitude }]` for frames `0…index`.
- Produces: `altitudeHistogram(frame) → [{ band, count }]` using the Task 7 bands plus `unknown`.
- Produces: `renderTraffic(container, { series, histogram, start, end })`. It shows a count-over-time line with the future region hatched "not yet known" (same pattern as the lane timeline), the histogram bars from 0, hover values and a `details.table-view` with the numbers.

- [ ] **Step 1: Write the failing test** `traffic statistics stop at the current frame`: on the Alerts view at frame 100, the last point `data-t` equals frame 100's time and the hatched region exists. The histogram total equals `#visible-count`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; screenshot light, dark and 390 px.
- [ ] **Step 5: Commit** `feat(web): traffic statistics in the Alerts view`.

### Task 10: D2 shareable link

**Files:**
- Create: `web/src/link.js`
- Modify: `web/src/main.js` (read on load after the datasets load; write on change, throttled to 1 per 500 ms with `history.replaceState`), `web/index.html` (dock button `#copy-link`)
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Consumes: `features.serialize()` and `features.restore()` (Task 1)
- Produces: `readLink(search: string) → { dataset?: string, time?: number, aircraft?: string, features?: string }`. It validates `d` against the loaded ids or `live`, `t` as an integer, `a` with `/^[0-9a-f]{6}$/`, and `f` against the `FEATURES` names. Invalid parts are dropped.
- Produces: `writeLink(state) → string` (search part only; the hash keeps the view).
- The "Copy link" button uses `navigator.clipboard.writeText` and the label changes to "Link copied" for 2 s. If the clipboard is unavailable it selects the URL in a read-only field.

- [ ] **Step 1: Write the failing tests.**
  - `link restores dataset, time, aircraft and switches`: open `/?d=1&t=<frame 50 time>&a=<icao>&f=density#alerts`. Expect the synthetic dataset, `#map-time` equal to the frame 50 time, the aircraft selected, density on and the Alerts view.
  - `bad link parts are ignored`: `/?d=99&t=abc&a=ZZZ&f=nope` loads the default dataset at frame 0 without console errors.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** In live mode `t` is ignored.
- [ ] **Step 4: Run** the whole suite plus the static build test → PASS.
- [ ] **Step 5: Commit** `feat(web): shareable links`.

### Task 11: C1 airspace boundaries (gated)

**Files:**
- Create: `web/public/map/airspace.geojson`, `scripts/README` note inside `web/ASSETS.md`
- Modify: `web/src/map.js` (`showAirspace(on)`), `web/src/main.js`, `THIRD_PARTY_NOTICES.md`, `web/ASSETS.md`
- Test: `web/tests/extensions.spec.js`

**Interfaces:**
- Produces: `AirspaceMap.showAirspace(on)`, which adds the `airspace` source and layers (`airspace-fill` at 0.06 opacity, `airspace-line`, labels with name and vertical limits) under the trails. While it is on, the attribution adds "Airspace: openAIP (CC BY-NC 4.0)". A card note says "For orientation only, not for navigation".

- [ ] **Step 1: Gate.** Read the current licence on openaip.net and the export README. Proceed only if the Hungarian airspace export (`hu_asp`) is downloadable as GeoJSON or AIXM/XML under CC BY-NC 4.0. If not, mark the task skipped in AI_LOG with the reason and stop.
- [ ] **Step 2:** Download the Hungarian export manually. Keep FIR, TMA and CTR features inside the map bounds with `name`, `type`, `icaoClass`, `lowerLimit` and `upperLimit`, and simplify geometry to 0.001°. Record the source URL, date and licence in `web/ASSETS.md`.
- [ ] **Step 3: Write the failing test** `airspace layer shows openAIP outlines with attribution`: switch `#layer-airspace` on and expect the `airspace` source to have > 0 features and the attribution to contain "openAIP".
- [ ] **Step 4: Implement**, run → PASS; screenshot.
- [ ] **Step 5: Commit** `feat(web): airspace outlines from openAIP`.

### Task 12: Final pass

**Files:**
- Modify: `README.md` (short "Optional map features" list under "Local website preview"), `DESIGN.md` (Layers card, card additions, Traffic section), `docs/AI_LOG.md`, local `docs/DEVELOPMENT_LOG.md`

- [ ] **Step 1: Run** `pytest -q`, `ruff check src tests`, the server Playwright suite and the static build test → all PASS.
- [ ] **Step 2:** Run the live smoke test against `https://airspace.bologaeduard.app` after the deploy (`STATIC_SITE=1 PREVIEW_URL=https://airspace.bologaeduard.app npx playwright test tests/static.spec.js`).
- [ ] **Step 3: Commit and push** `docs: optional map features`.
