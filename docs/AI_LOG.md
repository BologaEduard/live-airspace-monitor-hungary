# AI development & testing log

Short record of how AI assistants were used. Facts only; counts are from the actual runs.

## Tools

| Tool | Used for |
| --- | --- |
| Codex coding assistant | Scaffold, collector, audit, features, rules, preview API, web UI (2026-11-20 to 11-26) |
| Impeccable + Frontend Design skills | Visual direction ("Night atlas"), design review of the web UI |
| Claude Code (Opus) | Repository review, roadmap, Isolation Forest, benchmark and evaluation, web UI redesign, live mode, deployment and licence review (from 2026-12-06) |

## How the work was done

1. The author writes the requirement (SPEC.md) and repository rules (AGENTS.md):
   UTC/SI units, missing data stays missing, causal processing, no test-data tuning.
2. Each unit: the AI proposes a design, writes tests and code, runs the checks, then commits.
3. LLM-generated **adversarial pytest cases** target the edge cases a naive version gets wrong.
4. **Mutation probes**: a deliberately broken copy (in memory) must make the tests fail.

## Key prompts

I did not save my prompts word for word. These are short summaries of the prompts that
shaped the system most, in the order I used them.

1. **Rules before code.** "Turn my assignment notes into a specification (SPEC.md) and a
   short set of repository rules (AGENTS.md): UTC and SI units, missing telemetry stays
   missing, the same causal logic in live and replay, no tuning on test data, no secrets
   in Git." Every later prompt relied on these two files.
2. **Collector first.** "Reuse my working OpenSky access script as a client with OAuth2,
   and write a bounded collector that stores every raw response in SQLite before any
   processing, including failed polls."
3. **Audit, not cleaning.** "Write a telemetry audit that keeps the raw data, records each
   exclusion with its reason, and never turns a missing value into zero."
4. **Adversarial tests.** "For this module, list the edge cases a naive implementation
   gets wrong (heading wrap-around, provider outage vs. one aircraft disappearing, border
   exit, landing) and write pytest cases for them. Then break the code on purpose and
   check that the tests fail."
5. **ML with a fair evaluation.** "Add an Isolation Forest next to the rules. Split by
   aircraft, keep the test aircraft out of training and threshold choice, build a
   synthetic benchmark from held-out flights, and report accuracy against the
   majority-class floor, macro-F1, Cohen's kappa, per-class recall with Wilson intervals
   and a McNemar test against the rules."
6. **Review.** "Review the repository against SPEC.md: what is done, what is missing,
   and what order gets the required parts finished before the deadline."
7. **UI feedback.** "The weather layers are hidden and hard to read, and the Alerts and
   Method views are dull. Make them easier to understand: aviation and radar-style
   visuals, small useful animations, values that respond on hover. Keep it accessible
   and check it in light, dark and mobile layouts."
8. **Live mode.** "Add a live mode to the web interface that uses the same detection code
   as the replay, shows provider outages as source problems, and does not spend API
   credits in tests."
9. **Deployment and licences.** "Help me publish the static demo on my subdomain with
   GitHub Pages, and check the terms of every data source and library we use, so that
   everything is credited and the project stays within the licences."

## Steps

| Date | Step | Verification |
| --- | --- | --- |
| 11-20 | OpenSky OAuth client, bounded collector, SQLite storage | 59 tests; one live poll (70 vectors) |
| 11-26 | 3-hour recording (520 successful polls, 600 aircraft) | collector log, audit report |
| 11-26 | Telemetry audit with exclusion reasons | 96 tests; probe: `None`→0 coercion caught |
| 11-26 | Causal trajectory segments | 109 tests; probe: ignored gaps caught |
| 11-26 | Sliding-window kinematic features | 142 tests; probe: naive heading subtraction caught |
| 11-26 | Deterministic rules, continuity guards, alert lifecycle | 213 tests; probes: outage reset, border exit |
| 11-26 | Read-only preview API + Night atlas web UI | 229 tests, 9 Playwright browser tests |
| 12-06 | Isolation Forest scorer, aircraft-level split | 244 tests; probe: test-split leakage caught |
| 12-06 | Synthetic benchmark + evaluation (rules vs hybrid, McNemar) | 270 tests; probes: test-based tuning, pre-anchor edits, edits to normal episodes |
| 12-06 | Hybrid alert engine, 3 h replay bundles, Top-5 alerts UI | 279 tests, 11 Playwright tests, screenshots checked |
| 12-06 | Static public build (GitHub Pages workflow), bundle validation without ML deps | 281 tests; static Playwright test: raw .gz decompressed, no /api or external requests |
| 12-06 | UI redesign: Day/Night chart themes, 3D altitude columns, playback glide | 12 Playwright tests (1 new); screenshots light/dark/3D/390 px; fixed 320 px header overflow found by test |
| 12-06 | UI rebuild to an operational workspace (Map/Alerts/Method views, control dock), decorative motion removed per anti-slop brief | 12 Playwright tests rewritten for new structure; auto-selection bug found in screenshots and fixed |
| 12-06 | Motion restored on user request (sky theme toggle, view slides, data-driven cues); optional weather layers (Meteosat clouds, Open-Meteo temperature) on the causal 15-min slot | 14 Playwright tests (2 new, mocked weather APIs), 281 tests; live-API screenshots: heat-map grid edge and washed-out dark mode found and fixed |
| 12-06 | Weather UX on user feedback (hidden, hard to read): persistent weather card with explaining legends and point values; banded temperature with isotherms; smoothed clouds | Weather spec extended (scale range, bilinear value below aircraft = 3.6 °C, pointer readout); 14 Playwright + static spec; screenshots desktop light/dark and 390 px |
| 12-06 | Alerts and Method views redesigned (radar scope, causal lane timeline, flight strips with threshold gauges; processing route, rule cards, evaluation charts) | Colour sets checked with a palette validator (light/dark, CVD); 15 Playwright tests (1 new, 1 extended); screenshots light/dark/390 px; tooltip offset bug from view transform found and fixed |
| 12-06 | Public demo live at https://airspace.bologaeduard.app; README final pass with the live URL | DNS/CAA checked; HTTPS certificate issued after re-saving the Pages domain (author); static Playwright test passes against the deployed site |
| 12-06 | Local live mode: `serve --live` polls OpenSky in a background thread, stores raw polls, feeds the same causal engine, `/api/live?after=` for incremental updates; web UI follows live, shows outages and stop reasons | 11 pytest with fake clients (parity with replay bundles, outage, stop, errors, API); 2 Playwright tests with mocked `/api/live`; no live credits spent in tests; CLI import-shadowing bug found by existing tests and fixed |
| 12-06 | Licence and data-terms review (OpenSky, EUMETSAT, Open-Meteo, Natural Earth, packages); MIT licence for code, third-party notices, OpenSky citation; public live mode prepared for a Hugging Face Space but not activated | AI found that OpenSky terms cover non-profit research/education and that a public live service may need written permission, and that HF Docker Spaces need a paid plan; author decided to ask OpenSky first. Demand-gated polling (viewer in last 2 min, 2500 polls/UTC day), CORS allowlist: 3 new pytest, 1 new Playwright test, static build with and without `VITE_LIVE_API` checked |
| 12-06 | OpenSky reply (ticket 838273): public websites may use the API only for feeders, no cloud servers whitelisted; public live mode dropped, local live mode kept | README updated by AI from the author's forwarded reply; code unchanged (hosted mode stays off) |
| 12-06 | Plan for optional map features (author picked 9 of 14 proposed); task 1: feature registry and Layers card | Playwright test written first and seen failing; 19 Playwright tests; mobile screenshot showed a scrambled two-column card, changed to one scrollable row |
| 12-06 | Task 2: flight profile chart in the aircraft card | 3 Playwright tests written first (past-only data, null altitude splits the line, descent threshold, collapse); screenshots: zero-based axes made altitude flat, changed to fitted ranges |
| 12-06 | Task 3: jump to alert with evidence overlay | 2 Playwright tests written first (alert frame, selection, overlay count, label; manual pick clears overlay); a wrong expected time in my own test (10:08:39 vs 10:08:40) corrected from the data |
| 12-06 | Task 4: aircraft type and registration from the OpenSky aircraft database (2025-08 snapshot, 513 of 601 aircraft) | 3 pytest + 2 Playwright tests written first; real CSV header checked before parsing (single-quoted fields, `manufacturerName`); `typeShape` checked through the card |
| 12-06 | Task 5: optional 3D model of the selected aircraft (three.js, lazy-loaded, procedural shapes) | 2 Playwright tests written first (chunk loads only when switched on; failure reported); screenshot showed the 3 km model invisible at regional zoom, so it is now drawn at constant screen size |
| 12-06 | Task 6: chase camera (Follow) and free rotation in 3D view | Playwright test written first (camera within 0.05° after 3 frames; stops with an announcement when the aircraft leaves); my first test version waited for an option missing in the last frame, corrected |
| 12-06 | Task 7: altitude-coloured trails and 3D ribbon | Playwright test written first (bands incl. `unknown` for null altitude, ribbon never at height 0, off restores plain trails); ramp checked with a palette validator (light and dark, ordinal), first choice failed contrast and was re-stepped; screenshots led to thinner lines, shorter legend labels, wider ribbon |
| 12-06 | Task 8: causal traffic density heatmap (replay and live) | 2 Playwright tests written first (count at frame 10 returns after moving to frame 200 and back; live count grows with a mocked poll); my first expected caption time was wrong by a minute, corrected from the data; screenshot showed saturation, intensity now scales with sample count |
| 12-06 | Task 9: traffic statistics in the Alerts view | Playwright test written first (last point is the current frame, future hatched, histogram total equals the map's aircraft count, two tables); screenshots light, dark, 390 px |
| 12-06 | Task 10: shareable links (dataset, frame time, aircraft, switches, view) and Copy link | 2 Playwright tests written first (restore from a link; malformed parts ignored without console errors); my first test moved the timeline from the Alerts view where it is hidden, corrected; static build test re-run |
| 12-06 | Task 11: airspace outlines (openAIP) skipped | Gate failed: openAIP data is CC BY-NC 4.0, but the public export bucket is now requester-pays (needs a billed Google Cloud project) and the web app needs an account; no data was downloaded. The placeholder Airspace switch was removed so the UI shows only working layers (test updated first) |
| 12-06 | Task 12: final pass and docs for the optional map features | pytest 298 passed, ruff clean, server Playwright 35 passed, static build test passed; smoke test against the public site after deploy |
| 12-06 | Final review of the map extensions by a separate AI reviewer | Found: alert evidence drawn before its alert when scrubbing back (causality), live density freezing after 480 polls, unknown aircraft in a link not ignored, missing live tests. Each fixed with a failing test first; suite 39/39 + static |
| 12-06 | Deferred review minors fixed | Link keys checked with `Object.hasOwn`, link time outside the recording ignored, traffic table sampled by UTC time, accurate Follow stop message, chase camera uses the current glide, no empty 3D canvas, density reuses its collection; 4 Node unit tests + 1 Playwright test (each seen failing first), suite 44/44 + static |
| 12-06 | Layers card turned into a closed menu; Alerts view scroll jump fixed | Author reported the card covering the map and the Alerts view jumping to the top while only a few alerts existed. AI traced the jump to two charts measuring their width after emptying themselves (forced layout of a short page clamps the scroll); width is now measured first. 2 new Playwright tests (scroll test seen failing on the old code), suite 46/46 + static, screenshots desktop/mobile/dark |
| 12-06 | Final polish: label collisions, link preview card, compact profile empty state, axe-core WCAG checks, 60-30-10 colour dosage, demo video script, reference screenshots | Author asked for the 60-30-10 rule; AI kept the validated category hues and changed only their dosage (closed alerts neutral, coral Active only above zero, no coloured card bars). Screenshots also revealed the dock overflowing below 1400 px; fixed with a test. Each change test-first (label overlap, dock fit, profile, accent, link preview); axe found no violations; suite 66/66, static 21/21 |
| 12-06 | 3-minute demo video: live and archive tour, opening and closing cards, background music | AI checked the requirement in SPEC.md first (optional, about 3 minutes, live tracking, replay, alerts). Author started live mode with their own credentials (not seen by the AI) and chose the music (Pixabay). AI scripted the tour with a visible cursor, sparse captions and highlight rings, dry-ran the archive part, and fixed two weak shots from frame checks (zoomed-in map before layers, nearly empty alert log). |

## Adversarial edge cases (examples)

- Heading 359° → 2° is a +3° turn, not −357°.
- `None` vertical rate / altitude must never become 0 or "normal".
- Provider outage or mass disappearance ≠ individual signal loss.
- Border exit and landing near LHBP/LHDC/LHSM ≠ mid-air signal loss.
- Normal 3° approach descent must not trigger the descent rule.
- Test-split aircraft must not influence the Isolation Forest or its threshold.
- Benchmark: IF persistence chosen on validation only; rows before the injection point and
  unmodified episodes stay byte-identical; a teleport step must fail the artifact check.
- Metrics checked against scikit-learn (macro-F1, κ) and hand-computed Wilson/McNemar values.

## Manual / review corrections

- MapLibre 6 needed named exports and an explicitly bundled worker (found by browser tests).
- Benchmark artifact check first mixed two things: consistency residuals (a real artifact
  test) and manoeuvre size (the anomaly itself). Split into residuals vs. real data and
  manoeuvres vs. physical limits; holding deceleration lowered to a realistic 0.5 m/s².
- On the full airspace the IF flagged 37 aircraft, mostly terminal-area turns: unusual for
  cruise-heavy training data, not anomalies. The IF now abstains outside the domain the
  benchmark evaluated (≥ 4,000 m, away from airports and the scope edge).
- Review fixes: future API time rejected, regressing clocks detected, descent confirmation
  reset on ground contact, oversized integers guarded.
- No manual code corrections by the author so far; decisions (English UI, Night atlas,
  order of work) were made by the author.
