# Live Airspace Monitor for Hungary

BME MSc – AI in Practice (2026) Homework Assignment #1.

**Live demo: <https://airspace.bologaeduard.app>** – replays a recorded 3-hour window over
Hungary (26 Nov 2026, 10:06–13:06 UTC) and a labelled synthetic scenario with the hybrid
alerts, weather layers and evaluation. It is a static site: no OpenSky calls, no credentials.

**Demo video (3:00):** live tracking, archive replay and the alerts, submitted with the
homework on Moodle. It is recorded from scripts in this repository (see
[Local website preview](#local-website-preview)).

## Deliverables

| Requirement ([SPEC.md](SPEC.md)) | Where |
| --- | --- |
| Public repository, no credentials in Git | this repository; `credentials.json` and `.env` are ignored |
| Deployed application | <https://airspace.bologaeduard.app> (GitHub Pages, replay) and [local live mode](#live-mode-local) |
| Setup and usage | [Local setup](#local-setup-powershell), [Local website preview](#local-website-preview), [Live mode](#live-mode-local) |
| Pipeline and preprocessing audit | [Collect](#collect-airspace-data), [Audit](#audit-recordings-offline), [Segments](#build-trajectory-segments-offline), [Features](#compute-kinematic-features-offline) |
| Hybrid anomaly detector | [Rules](#screen-recorded-airspace-with-deterministic-rules), [Isolation Forest](#train-the-isolation-forest-offline), [Hybrid alerts](#hybrid-alerts-and-replay-bundles-offline) |
| Evaluation results (oral defense) | [Synthetic benchmark and evaluation](#synthetic-benchmark-and-evaluation-offline) |
| Experiences, AI tools, prompts, manual fixes | [AI development and testing log](#ai-development-and-testing-log), [Lessons learned](#lessons-learned) |
| Demo video (optional) | 3:00 video on Moodle |

Not built: the optional LLM briefing helper (SPEC 5.4) and airspace outlines (openAIP).
Public live mode is prepared but switched off ([why](#public-live-mode-prepared-not-active)).

Data access checkpoint (2026-11-20): `check_opensky.py` (OAuth2 client credentials, Hungary
bounding box) and its output `sample_hungary_states.json`.

## Folder structure

```text
src/airspace_monitor/   Python application package and CLI
tests/                 Automated tests and small synthetic fixtures
web/                   Web interface (map, replay, live, alerts, method views) and browser tests
data/raw/              Local original recordings (ignored by Git)
data/processed/        Local cleaned trajectories and features (ignored by Git)
data/demo/             Deliberately selected replay bundles (see data/demo/README.md)
artifacts/models/      Generated models and metadata (ignored by Git)
artifacts/evaluation/  Generated metrics and reports (ignored by Git)
docs/                  AI development log and plans
check_opensky.py       Existing standalone live access check
sample_hungary_states.json  Existing single-snapshot sample, not a replay dataset
```

The Python package currently contains `config`, `opensky_client`, `collector`,
`storage`, `recordings`, `exports`, `preprocess`, `trajectories`, `geo`, `features`,
`airspace`, `rules`, `alerts`, `continuity`, `detector`, `anomaly_detector`, `benchmark`,
`evaluate`, `preview`, `app`, and `cli`.

## Local setup (PowerShell)

Requires Python 3.11 or newer. From the repository root:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
.\.venv\Scripts\python.exe -m airspace_monitor --help
.\.venv\Scripts\python.exe -m airspace_monitor
```

With no subcommand, the entry point displays help and makes no network requests.
An installed console entry point, `airspace-monitor`, is also available inside the environment.

## Local website preview

The English interface replays the bundled 3-hour recording (and the
labelled synthetic scenario) from `data/demo/`, or, without bundles, the newest local
SQLite recording. It includes an offline regional map, aircraft search and selection,
telemetry, playback at 1×/5×/20×/60×, a **Top active alerts** panel (max. five, one per
aircraft, severity-ranked) with evidence, coral rings on alerted aircraft and a dashed
marker at the last known position of a lost contact. Without `--live` it makes no
OpenSky requests (see [Live mode](#live-mode-local)).
Three views: **Map** (map, one control dock, sidebar with active alerts and the selected
aircraft), **Alerts** (radar scope of the current frame with alerted aircraft over all
traffic, a timeline in which later times are hatched as not yet known, filters, and
flight-strip alerts showing the measured value against its threshold) and **Method**
(interactive processing route, rule cards, evaluation charts with a table view, limitations). Light and Dark themes restyle the map too.
**3D** tilts the map and draws barometric altitude as columns (×8); aircraft without
altitude get no column. During playback aircraft glide between recorded frames (display only).

### Optional map features

Each is off by default (except the profile) and can be switched on and off:

- **Recent profile** (aircraft card, collapsible): altitude, ground speed and vertical rate up to
  the current frame; missing values are gaps; alert marks, descent threshold, table view.
- **Aircraft details**: type, registration and operator from a subset of the OpenSky aircraft
  database (`data/demo/aircraft.json`, 513 of 601 aircraft; built offline with
  `python -m airspace_monitor aircraft-info --csv <snapshot.csv>`); missing entries show *Unknown*.
- **Show on map** (sidebar alert or Alerts strip): jumps to the frame where the alert opened and
  draws its evidence (contact gap: last position and a dashed constant-track projection labelled
  "Projection, not observed"; descent: the confirming segment; others: a ring).
- **3D model** (aircraft card): loads three.js on demand; a generic procedural airframe for the
  type class, not the exact aircraft, in the card and (3D view) at its altitude ×8 and track.
- **Follow**: the camera stays on the selected aircraft (heading-up and tilted in 3D view, where
  the map rotates freely); stops when you move the map or the aircraft leaves.
- **Altitude colours** (Layers menu): trail segments banded by mean barometric altitude on one
  blue ramp, missing altitude dashed grey; in 3D view the selected trail is raised as a ribbon.
- **Traffic density** (Layers menu): heatmap of positions from one poll per minute between the
  start and the current frame, never later; grows with each live poll.
- **Traffic** (Alerts view): aircraft count over time up to the current frame (later times
  hatched), aircraft without altitude dashed, altitude bands of the current frame, table view.
- **Shareable link**: the address follows the view
  (`?d=<dataset>&t=<frame time>&a=<icao24>&f=<switches>#view`); **Copy link** in the dock copies
  it; malformed parts are ignored, `t` is ignored in live mode.
- Not built: airspace outlines (openAIP); its export now needs an account or a billed cloud project.

**Weather** (in the Layers menu, off by default): Meteosat infrared clouds (EUMETView WMS,
© EUMETSAT) and Open-Meteo 2 m temperature (1° grid, interpolated, CC BY 4.0), both keyless.
Each layer shows the latest 15-minute slot complete at the map time (clouds: slot ending
before it; model temperature: slot not after it), so replay and real time use the same
rule. Temperature is drawn in 2 °C bands with isotherms (0 °C strongest); the card shows
the scale with the current range, the value under the pointer and the ground value below
the selected aircraft. Requests leave the browser only while a layer is on; a failed source shows
"Unavailable" and the map keeps working. Theme switch: sky toggle with a circular reveal;
views slide in from the direction of travel; all motion is off under reduced motion.

Requires Node.js 22.12+ (or a compatible Vite-supported version) and Python 3.11+.
Run from the repository root:

```powershell
.\.venv\Scripts\python.exe -m pip install -e ".[dev,web]"
npm.cmd --prefix web ci
npm.cmd --prefix web run build
.\.venv\Scripts\python.exe -m airspace_monitor serve
```

Open **http://127.0.0.1:8000/**. The server binds only to loopback. `--port 8001`
selects another local port. Ctrl+C stops the server; it does not stop collection.
Without `--db`, the newest `data/raw/*.sqlite3` file is chosen at startup. To pin it:

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor serve --db data/raw/my-recording.sqlite3
```

No recording produces an explicit empty state. The initial API returns at most
48 recent successful polls from the newest successful run, about 12 minutes at
15-second intervals. Scrubbing freezes this window; **Latest frame** resumes
15-second refreshes. Trails and candidate visibility never use frames later than
the selected recording time. With bundles, `/api/replays` lists them (real recording
first) and `/api/replay/<n>` serves one; a selector switches between them.
`serve --demo <file> ...` pins bundles. For live data see [Live mode](#live-mode-local).

The API keeps UTC timestamps and SI telemetry; the browser displays ground speed
in km/h. Missing telemetry is **Unavailable**, stale positions are flagged, and source
interruption is separate from an individual contact gap. A recent recording can keep
updating, but the UI never claims that saved observations are verified live traffic.

Without bundles, alerts for a raw recording are loaded from matching
`data/processed/<stem>.detection.json` and `<stem>.alerts.jsonl` exports (run `detect`
first); these are rule-only. Bundles carry the hybrid (rules + Isolation Forest) alerts.
All alerts are screening candidates, not verified incidents.

Only `web/dist/` is served publicly to the local browser. Credentials, raw databases,
and the repository root are not static mounts. Fonts and selected Natural Earth
geography are bundled locally; see [asset provenance](web/ASSETS.md).
Design context is in [PRODUCT.md](PRODUCT.md),
[DESIGN.md](DESIGN.md), and [.impeccable/surfaces/web.md](.impeccable/surfaces/web.md).

For frontend development, leave the Python server running and use
`npm.cmd --prefix web run dev`; Vite proxies `/api` to port 8000.
After a build, run `npm.cmd --prefix web run test:ui` against the running local server
for synthetic, offline browser checks. Microsoft Edge is the default test browser;
set `PLAYWRIGHT_CHANNEL=chrome` for an installed Chrome, or configure your Playwright
browser. These tests mock telemetry and do not spend API credits. They include automated
WCAG 2.1 AA checks (axe-core) of every view in both themes, label and layout checks, and
reference screenshots (`tests/visual.spec.js`, local baselines; refresh deliberately with
`--update-snapshots`).

Demo video (3:00, output in `demo-video/`, ignored by Git): with `serve --live ... --port 8030`
running, `node web/scripts/demo-video.mjs` records the scripted tour (live part, then the
archive replay) and `node web/scripts/demo-cut.mjs <music file>` adds the 3 s opening and
closing cards and background music. `DEMO_SKIP_LIVE=1` dry-runs the archive part without live.

## Collect airspace data

Commands below contact OpenSky and consume API credits. Run from the repository root;
relative credentials and database paths are resolved against the current directory.

First, record a single poll using the existing local credential file:

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor collect --credentials credentials.json --max-polls 1
```

Record three hours at 15-second intervals (approximately 720 successful state requests,
excluding retries; actual duration and count depend on request latency and errors):

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor collect --credentials credentials.json --interval-seconds 15 --duration-seconds 10800
```

Defaults are 15-second polling, a one-hour collection window, a 15-second HTTP timeout,
and `data/raw/opensky.sqlite3`. Use `--db data/raw/evening.sqlite3` for another file.
The configured Hungary bounding box is `45.7, 16.1, 48.6, 22.9` (south, west, north, east).
Keep one collector running per account; multiple processes do not coordinate API credits.

Alternatively, set **both** `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET` in the
process environment. They take precedence over `--credentials`. A partial or empty
environment pair is an error, even when a valid file is supplied. No `.env` file is
loaded automatically. Credential files accept `clientId`/`clientSecret` or
`client_id`/`client_secret`. The collector never prints either value.

### Scheduling and failures

- Tokens are cached and refreshed shortly before expiry. A states `401` is recorded;
  the next scheduled poll obtains a new token.
- Network errors, malformed responses, `408`, `429`, and server errors are recorded
  and retried with exponential backoff. A server's `Retry-After` or
  `X-Rate-Limit-Retry-After-Seconds` is respected even above the local 300-second cap.
- Other HTTP errors stop collection. Eight consecutive retryable failures also stop it.
- A reported zero-credit balance stops collection after saving the current result.
- `--max-polls` counts collection attempts, including failures, not individual HTTP calls.
  A poll can include an OAuth request followed by a states request.
- No new poll starts outside the collection window. A pending request can finish after
  the deadline (up to one timeout per HTTP operation); this is not a hard cancellation.
  If the next permitted poll would fall outside the window, collection returns early
  with `next_poll_after_deadline` rather than waiting unnecessarily.
- Ctrl+C closes resources; already committed results remain available. Interrupting an
  in-flight poll may leave that last unfinished poll unrecorded.
- Exit codes: `0` for a bounded run with at least one successful snapshot, `1` for a
  fatal error/failure limit or no successful snapshots, `2` for invalid arguments or
  credentials configuration, and `130` for interruption.

### Recording format

`collection_attempts` has one append-only row per completed poll, with:

| Field | Meaning |
| --- | --- |
| `run_id`, `bbox_json` | Collection session and geographic scope |
| `requested_at`, `completed_at` | UTC poll timestamps; poll start includes authentication |
| `phase`, `outcome`, `http_status` | Authentication/states failure or successful states response |
| `raw_body` | Original decoded states-response text, including invalid/error responses |
| `api_time`, `vector_count` | Valid response-envelope timestamp and row count |
| `remaining_credits`, `retry_after_seconds` | Valid quota and waiting information, when provided |

OAuth response bodies, request headers, tokens, and credentials are **never stored**.
A successful OAuth exchange is not a separate recording row; an unsuccessful exchange
produces an authentication-failure row without a states request. Raw telemetry nulls,
duplicate API timestamps, and empty snapshots are preserved. A failed request has no
successful snapshot metadata; it must not be interpreted as empty airspace. This layer
validates only the response envelope; the separate audit command checks telemetry.

Each row is committed immediately. Reusing the database appends another run without
overwriting earlier recordings. The SQLite database uses schema version 1.

API behavior reference: [OpenSky REST API documentation](https://openskynetwork.github.io/opensky-api/rest.html).

The existing live access check is a separate, optional operation. It requires a local,
Git-ignored `credentials.json` containing `clientId` and `clientSecret`, consumes API
credits, and overwrites `sample_hungary_states.json`:

```powershell
.\.venv\Scripts\python.exe check_opensky.py
```

Never put credentials in source code, browser assets, screenshots, or logs.

## Audit recordings (offline)

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor audit --db data/raw/opensky.sqlite3
```

Use the actual recording filename for a separately named session. The command needs
no credentials and makes no network requests. Defaults: `--max-age-seconds 30` and
`--output-dir data/processed`. It creates:

- `<recording>.audit.json`: poll outcomes, disjoint tracking dispositions, missing-field
  counts, raw numeric min/max ranges, analysis eligibility, and source provenance.
- `<recording>.observations.jsonl`: fresh, unique, airborne position observations with
  named fields in recording order. Null telemetry stays null; no values are imputed.
- `<recording>.exclusions.jsonl`: reasons and source attempt/vector indices for rejected
  observations, incomplete analysis inputs, and unsuccessful/invalid source polls.

The audit rejects malformed vectors (fewer than 17 fields), invalid IDs/types/ranges,
missing positions/contact times, nonfinite telemetry, future or inconsistent timestamps,
and positions older than the age limit. Ground records are counted separately. A duplicate
position timestamp is not a new movement measurement, even if contact time changed;
older positions arriving later are excluded rather than reordered. Deduplication state
is independent for each `(run_id, icao24)` pair.

Fresh positions with missing barometric altitude, speed, track, or vertical rate are
retained for tracking and counted as `analysis_quarantined`; records complete in those
four fields count as `analysis_eligible`. Eligibility here means basic data availability,
not that a trajectory window is long enough or physically verified. Missing optional
squawk/geometric altitude does not by itself quarantine the analysis input.

Counts reconcile as follows:

```text
raw_vectors = accepted_airborne + all excluded_* counts
accepted_airborne = analysis_eligible + analysis_quarantined
```

Missing-field and reason counts can overlap; numeric ranges describe finite values in
all structurally complete raw vectors, including ground and subsequently excluded rows.
There is no interpolation or aircraft-disappearance inference. Later continuity detection
must use raw poll/contact information as well: absence from cleaned positions can be an
audit exclusion, not signal loss.

The database opens read-only. Its maximum attempt ID is captured at start, so collection
can continue while the audit processes a bounded prefix in short read batches. The report
records that ID. Run the audit again after collection ends for the complete session.
Derived exports are replaced atomically per file on success; this is not a transaction
across all export files. Use a different directory from the raw database.

## Build trajectory segments (offline)

After auditing the chosen recording:

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor segment --observations data/processed/opensky.observations.jsonl
```

Defaults: `--max-gap-seconds 120` and `--output-dir data/processed`. The command creates:

- `<recording>.trajectories.jsonl`: one tagged observation per line, with a deterministic
  segment ID, segment number, start reason, zero-based point index, and analysis eligibility.
- `<recording>.segments.json`: point/exclusion counts and each segment's start/end
  position timestamps, point count, and analysis-eligible point count.

`TrajectoryBuilder.add()` maintains independent state per `(run_id, icao24)`. The first
point starts a segment; a position-time gap **greater than** 120 seconds starts another.
A gap of exactly 120 seconds stays in the same segment. Duplicate and older points are
counted and skipped without moving state backwards. Separate collection runs never join.

Processing is incremental and follows arrival/recording order; it does not sort the entire
flight using future observations. This same builder can therefore be used in live mode
and replay. Prefixes produce identical point assignments. No interpolation, flight-phase
inference, feature engineering, or anomaly detection happens in this step. A segment may contain
only one point and is not necessarily an entire flight. Missing telemetry remains null,
and an analysis-eligible point does not imply a complete analysis window.

Malformed observation JSONL stops the export with a nonzero exit; existing complete
trajectory files remain unchanged. Source observations are never overwritten. After a
long recording finishes, rerun **audit then segment** to include all completed polls.

## Compute kinematic features (offline)

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor features --observations data/processed/opensky.observations.jsonl
```

The command consumes audited observations directly, reusing `TrajectoryBuilder` internally
to obtain the same segment IDs; a separate trajectory export is not required. Outputs:

- `<recording>.features.jsonl`: one causal feature record per accepted observation,
  including source provenance, window duration, point count, metrics, and quality flags.
- `<recording>.features.json`: configuration, fixed ML feature order, readiness/quality
  counts, and the API-time range and maximum attempt ID represented by source observations.

Each aircraft/run has a trailing, position-time window. Defaults are 300 seconds,
minimum 180 seconds of actual coverage, minimum 8 points, and no adjacent sample interval
over 45 seconds. CLI options are `--window-seconds`, `--min-duration-seconds`, `--min-points`,
`--max-sample-gap-seconds`, and `--max-gap-seconds` (segment reset; default 120).
The left window boundary is inclusive. A new segment clears its history.

| Metric | Definition / units |
| --- | --- |
| `velocity_mps`, `vertical_rate_mps`, `baro_altitude_m` | Latest observed values, including nulls |
| `path_length_m` | Sum of successive spherical ground distances |
| `net_displacement_m` | Ground distance between first and last window positions |
| `tortuosity` | Path length / net displacement; null below 1 m net displacement |
| `straightness` | Net displacement / path length; null for zero path length |
| `bounding_radius_m` | Maximum distance to the spherical mean of the window positions |
| `unwrapped_turn_deg` | Sum of shortest signed track changes; clockwise positive |
| `cumulative_abs_turn_deg` | Sum of absolute track changes; distinct from net turn |
| `abs_turn_rate_deg_s`, `net_turn_rate_deg_s` | Corresponding total angle / actual window duration |
| `last_turn_rate_deg_s` | Last adjacent pair's signed change / elapsed time |
| `descent_gradient_deg` | `atan2(vertical_rate, horizontal_speed)` in degrees; negative for descent |
| `vertical_acceleration_mps2` | Last adjacent pair's vertical-speed difference / elapsed time |
| `altitude_change_m`, `altitude_change_rate_mps` | Endpoint barometric-altitude difference and average rate |
| `last_contact_gap_s`, `position_age_s` | Age relative to the latest source API time, not current wall time |

Distances use a sphere of radius 6,371,008.8 m and ignore altitude; they approximate
ellipsoidal ground distance. See the [haversine definition](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.pairwise.haversine_distances.html)
and [mean-radius convention](https://geopy.readthedocs.io/en/stable/#calculating-distance).
The gradient is a ground-relative path estimate, not aircraft pitch or proof of ILS
alignment. Derivatives use position-time intervals as sample-time estimates; individual
telemetry fields have no independent timestamps in these recordings.

North-crossing track changes are unwrapped (`359 -> 2` is `+3` degrees). Shortest-turn
unwrapping assumes sampling resolves the turn; an exact 180-degree pair is ambiguous
and gets a flag instead of an arbitrary direction. Missing track anywhere in the window
makes whole-window turn totals unavailable; it is never bridged by skipping that point.
Single-point windows have null turn/acceleration metrics. Zero horizontal speed makes
the path gradient unavailable. Near-closed loops retain turn and straightness evidence
while tortuosity remains null; no denominator clamp or artificial infinity is substituted.

`window_ready` means coverage, point count, and sample spacing meet the configured
requirements. `ml_eligible` additionally requires complete telemetry throughout the window
and a finite, defined five-feature vector in this fixed order:

```text
velocity_mps, vertical_rate_mps, abs_turn_rate_deg_s, tortuosity, baro_altitude_m
```

`ml_vector` is null when ineligible. Individual metrics and quality flags are still
exported during warmup or partial data. This is an input-availability check, not an
anomaly score, a physical plausibility guarantee, or a trained model. Airport context
and distance to the scope edge are applied by the detection rules below. Source poll/contact information is still needed to evaluate disappearance; feature
records alone must not be interpreted as a live connection heartbeat.

The same `FeatureExtractor.add()` handles incremental live observations and replay
prefixes without future data. Exports are repeatable and protect existing complete files
on malformed input. After collection ends, rerun **audit then features** for all available
points; run `segment` as well if a separate trajectory export is needed.

## Screen recorded airspace with deterministic rules

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor detect --db data/raw/opensky.sqlite3
```

This offline command reads raw polls directly. It needs no credentials, makes no network
requests, and reuses the telemetry audit and feature extractor internally. Raw poll
presence/contact and provider failures are essential for continuity; a cleaned-position
or feature file alone is insufficient. The same engine runs in [live mode](#live-mode-local).

Outputs under `data/processed` (or `--output-dir`):

- `<recording>.alerts.jsonl`: opened/updated/closed events with stable alert IDs,
  severity, ICAO24, source attempt/API time, numeric evidence, readable physical evidence,
  and explicit limitations. Event/first-seen/last-seen times are Unix UTC seconds based
  on collection completion. An unknown event time remains null.
- `<recording>.source-events.jsonl`: provider, timing, scope, and source-health uncertainty
  with source attempt, HTTP status, and outcome. Cached nonadvancing snapshots are
  diagnostic events, not new measurements or automatically provider failures.
- `<recording>.detection.json`: complete rule/window configuration, audit diagnostics,
  source-prefix ID, source-health and lifecycle counts, opened counts by type, continuity
  abstention reasons, total active count, and up to five severity-ranked active alerts.

### Initial screening thresholds

`RuleConfig` records all thresholds in the report. They are engineering heuristics, fixed
before the benchmark (not tuned on test data). A threshold crossing is not a verified
abnormal flight, emergency, or calibrated probability; planned fast descents can exceed the
rate threshold. Measured recall and false alarms are in the [benchmark](#synthetic-benchmark-and-evaluation-offline).

| Alert type | Required evidence |
| --- | --- |
| `holding_pattern` (info) | Ready window; absolute **signed net turn** at least 360 deg; signed/absolute turn coherence at least 0.8; sample-centred radius and net progress each at most 10 km; straightness at most 0.35; latest speed at least 50 m/s |
| `unusual_descent` (warning) | Rate at most -15 m/s **or** ground-path angle at most -6 deg with rate at most -8 m/s and speed at least 50 m/s; qualifying samples span at least 15 s with no adjacent confirmation gap over 30 s |
| `unusual_descent` (immediate) | Rate at most -30 m/s (critical), or estimated vertical acceleration at most -1.5 m/s² with current rate at most -12 m/s and no sparse-window flag (warning) |
| `emergency_squawk` (critical) | Fresh airborne contact reporting exactly `7500`, `7600`, or `7700`; this is a separate code observation, not evidence of descent |
| `signal_loss` (warning) | Contact gap at least 60 s, known airborne position no older than 180 s, last barometric altitude above 1500 m, known speed/track, source witnesses, and passing boundary/airport guards |

Holding-like motion can be an ordinary ATC procedure. The tested normal 75 m/s,
three-degree approach-like descent stays below these screening thresholds; airport
proximity does not blanket-suppress extreme descent. Airport locations are reference
points from the [OurAirports primary dataset](https://github.com/davidmegginson/ourairports-data),
checked on 2026-11-26: LHBP `(47.43018, 19.262393)`, LHDC `(47.489469, 21.616278)`,
and LHSM `(46.686391, 17.159084)`. No runway alignment or ILS procedure is inferred.
Emergency-code descriptions follow [EASA SERA documentation](https://www.easa.europa.eu/en/document-library/easy-access-rules/online-publications/easy-access-rules-standardised-european?erules-id=ERULES-1963177438-9921).
An observed code is not independent confirmation of the corresponding emergency.

### Continuity and source-health guards

- The source must have fresh airborne contacts. Ground-only, empty, all-stale, failed,
  or malformed responses cannot justify individual disappearance alerts.
- API time must not be ahead of collection completion or more than 30 s behind it.
  Repeated API time does not advance inference; regressed API/capture time is uncertainty.
- A source-poll interval over 45 s, or disappearance of at least half the previous fresh
  airborne population when that population had at least five members, clears old loss
  baselines. Recovery rearms only aircraft actually observed after that uncertainty.
- Runs have independent contact baselines. A changed geographic scope inside the same
  run is rejected as uncertainty; start a new collection run for a new scope.
- Contact updates still count when position is duplicate, stale, or missing. Explicit
  ground observations remove airborne loss eligibility and reset descent confirmation.
- Last and constant-track projected positions must both remain at least 10 km inside
  the **observation bounding box**. This is not Hungary's national border or a verified
  coverage polygon. Implausibly long projections also abstain as possible exits.
- At barometric altitude up to 3000 m, a last/projected position within 15 km of one of
  the configured airports suppresses loss screening as a possible arrival. Higher
  overflights are not automatically treated as landings.
- Old position context expires after 180 s. A resulting `context_uncertain` close means
  insufficient evidence to keep the alert active, not proven recovery.

Fresh traffic elsewhere does not establish local receiver coverage, and constant-track
projection assumes the last known motion continues. Accordingly, `signal_loss` means a
possible observation/contact gap, not proven transponder failure. No alerts during source
uncertainty must not be interpreted as confirmed normal airspace.

### Lifecycle and reproducibility

Persistent candidates update one alert ID rather than opening a new alert every poll.
Closed events distinguish reacquired contact, unavailable observations, source uncertainty,
and a condition no longer observed. The source-end summary retains whatever was active
at the last poll; end-of-file does not fabricate future signal-loss observations.
Duplicate fresh positions may retain already established motion evidence until the audit's
age limit, with original measurement provenance; emergency code changes can be observed
even without a new position. Top-five presentation does not discard other alert history.

`RuleEngine.process_poll()` is incremental, deterministic, and uses no future records.
The offline exporter processes a read-only bounded prefix while collection can continue;
rerun it at the end for the complete recording. A negative/empty alert result is a
screening output with data-quality context, not an ML evaluation or ground-truth label.

## Train the Isolation Forest (offline)

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor train --features data/processed/<recording>.features.jsonl
```

Input: the five-feature `ml_vector` of `ml_eligible` windows (see above). Output:
`artifacts/models/isolation_forest.joblib` and `.json` (threshold, split counts, config,
training percentiles, library versions). Requires the `ml` extra (included in `dev`).

- **Split by aircraft.** A SHA-256 hash of the ICAO24 assigns every aircraft to
  train (60%), validation (20%) or test (20%). Overlapping windows of one aircraft never
  cross splits. Test windows are only counted; they are reserved for the benchmark.
- **Fit / threshold.** The model (200 trees, 256 samples per tree, seed 0) is fitted on
  train windows. The alert threshold is the 0.99 quantile of validation scores, i.e.
  about 1% of ordinary validation windows are flagged by design.
- **Score.** `IsolationForestScorer.score()` returns a score in (0, 1] (higher = easier to
  isolate), the threshold, and each input's percentile in the training data as evidence.
  Incomplete windows get no score; nothing is imputed.

First run on the 2026-11-26 recording: 22,435 train / 7,266 validation / 7,296 test
windows from 284 / 93 / 96 aircraft; threshold 0.695; validation flag rate 1.0%.
An outlier score means "unusual for recorded traffic", not a verified anomaly; training
data are unlabelled. The synthetic benchmark below evaluates it quantitatively.

## Synthetic benchmark and evaluation (offline)

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor benchmark --db data/raw/<recording>.sqlite3
```

Needs a trained model (`train`). Outputs in `artifacts/evaluation/`: `benchmark.json`
(full report), `benchmark.md` (tables), `benchmark-episodes.jsonl` (one row per episode).

**Episodes.** Reference points on validation/test aircraft only, mid-air (≥ 4,000 m),
≥ 30 km inside the scope, ≥ 25 km from LHBP/LHDC/LHSM, with 5 min of history and
8 min (the decision horizon) of future track. Each of 30 seeded replays picks one point per
eligible segment and injects anomalies into 5% of segments per type; the rest stay
unmodified (`normal`). The real recording is replayed poll by poll through the unchanged
causal `RuleEngine` and the Isolation Forest.

| Injected type | How (parameters sampled before evaluation) |
| --- | --- |
| `holding_pattern` | Racetrack from the real position: 180° turns at 1.5–3 °/s, 1–1.5 min legs, slowing to 105–135 m/s at ≤ 0.5 m/s², levelling off |
| `unusual_descent` | Real horizontal track; vertical rate ramps (0.5–2 m/s²) to −12…−35 m/s, then levels 2.5–6 km lower |
| `signal_loss` | All state vectors of the aircraft removed from the reference point to its segment end |

Values are quantized like OpenSky data (25 ft altitude, 64 ft/min vertical rate).

**Decisions.** First alert opened within 8 min after the reference point:
*rules* = alert type; *Isolation Forest* = first run of *k* consecutive outlier windows,
typed by its most extreme input (turn rate/tortuosity → holding, low vertical rate →
descent, otherwise `other`); *hybrid* = rules, else the IF decision. *k* is chosen on
validation episodes (max macro-F1, ties → larger *k*); test episodes are reported once.

**Results (test split, 2026-11-26 recording, 30 seeds, k = 8):**

| Detector | Accuracy (95% CI) | Macro-F1 | Cohen's κ |
| --- | --- | --- | --- |
| Majority class ("all normal") | 0.866 | — | 0 |
| Rules | 0.957 (0.947–0.965) | 0.886 | 0.828 |
| Isolation Forest alone | 0.910 (0.897–0.922) | 0.488 | 0.477 |
| **Hybrid (rules + IF)** | **0.967 (0.958–0.974)** | **0.918** | **0.872** |

| Recall (95% Wilson CI) | Rules | IF alone | Hybrid |
| --- | --- | --- | --- |
| normal (n = 1,740) | 0.970 (0.96–0.98) | 1.000 (1.00–1.00) | 0.970 (0.96–0.98) |
| holding_pattern (n = 90) | 0.778 (0.68–0.85) | 1.000 (0.96–1.00) | 1.000 (0.96–1.00) |
| unusual_descent (n = 90) | 0.867 (0.78–0.92) | 0.000 (0.00–0.04) | 0.867 (0.78–0.92) |
| signal_loss (n = 90) | 0.967 (0.91–0.99) | 0.000 (0.00–0.04) | 0.967 (0.91–0.99) |

McNemar exact test, rules vs hybrid (same 2,010 episodes): 20 episodes correct only with
the hybrid, 0 only with rules, p = 1.9 × 10⁻⁶. Validation: macro-F1 0.936 → 0.974.

**Interpretation.**
- The IF adds the holdings the rules miss: all misses turn slower than ~1.9 °/s, so one
  orbit does not fit the 5-minute rule window. It raised no false alarm at k = 8.
- The IF alone cannot see signal loss (no data) and does not isolate descents whose only
  unusual input is the vertical rate; there the rules carry the hybrid.
- The rules' 52 false alarms on normal episodes are real descents from only 4 source
  segments, repeated across seeds.

**Artifact check.** Injected tracks must not contain steps a model could exploit:
position-vs-speed and altitude-vs-vertical-rate residuals stay within real tracks'
99.9th percentile; turn rate ≤ 3 °/s, speed change ≤ 1 m/s², vertical acceleration
≤ 2 m/s² beyond one reporting step. All checks pass (`benchmark.md`).

**Limitations.** Synthetic anomalies follow a chosen distribution; unmodified episodes are
unlabelled real traffic assumed normal; seeds reuse 67 test segments, so episodes are not
independent and CIs/p-values are optimistic; prevalence (13%) is fixed by design.

## Hybrid alerts and replay bundles (offline)

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor export-demo --db data/raw/<recording>.sqlite3 --output data/demo/<name>.json.gz
```

`HybridEngine` extends the causal `RuleEngine`: each poll's feature windows are scored by
the Isolation Forest; *k* = 8 consecutive outlier windows (chosen on validation) open a
`kinematic_outlier` alert (severity `info`) with score, threshold and input percentiles.
An incomplete window or one outside the evaluated domain (below 4,000 m, within 25 km of
LHBP/LHDC/LHSM or 30 km of the scope edge) is an abstention and breaks the run. Rule and
IF candidates share one alert lifecycle; source outages close them and reset the runs.

On the 2026-11-26 recording the engine opens 24 alerts (17 descent, 7 contact gap) and no
IF alert inside the domain. Outside it, the IF mostly flagged terminal-area turns and
climbs (unusual for cruise-dominated training data, not anomalies), which is why it
abstains there. `--scenario` injects a documented slow holding, rapid descent and contact
loss into test aircraft: the IF alone catches the holding (after 207 s), rules catch the
descent (34 s) and the loss (77 s). See [data/demo/README.md](data/demo/README.md).

## Development checks

```powershell
.\.venv\Scripts\python.exe -m ruff check .
.\.venv\Scripts\python.exe -m pytest
```

Tests use synthetic responses and temporary SQLite databases. An automatic fixture blocks
Requests network access, so missed mocks fail instead of spending live OpenSky credits.
The suite covers credentials precedence, token reuse/refresh, rate limits, malformed
responses, backoff, quota exhaustion, interruption, append-only persistence, audit
exclusions, age boundaries, trajectory gaps, run isolation, causal replay prefixes,
heading wraparound, signed versus absolute turns, closed loops, missing telemetry,
window readiness, surface geometry, numerical overflow, evidence-backed rules, alert
lifecycle, source outages/recovery, cached/stale clocks, mass disappearances, border exits,
airport context, and recorded-poll replay causality.
See [AGENTS.md](AGENTS.md) for development conventions.

## AI development and testing log

Full log with every step and its checks: [docs/AI_LOG.md](docs/AI_LOG.md).

- **Tools.** Codex coding assistant (scaffold to web UI, 2026-11-20 to 11-26); Claude Code
  (Opus) for review, Isolation Forest, benchmark, UI redesign, live mode, deployment, licence
  check and demo video (from 12-06); Impeccable and Frontend Design skills for the visual design.
- **Method.** I wrote the specification ([SPEC.md](SPEC.md)) and repository rules
  ([AGENTS.md](AGENTS.md)) first. For each unit the assistant proposed a design, wrote the
  tests before the code, ran the checks and committed. Key prompts are summarised in the log.
- **Adversarial pytest suites.** For each module the LLM listed the cases a naive version
  gets wrong (heading 359° → 2°, `None` vertical rate becoming 0, provider outage vs. one
  aircraft disappearing, border exit and landing vs. mid-air loss, a normal 3° approach,
  test-split leakage) and wrote tests for them. A deliberately broken copy of the code
  (mutation probe) had to make those tests fail before the fix was accepted.
- **What had to be fixed.** The artifact check first mixed residuals with manoeuvre size and
  was split; the Isolation Forest flagged terminal-area turns as outliers, so it now
  abstains outside the benchmarked domain; MapLibre 6 needed an explicitly bundled worker;
  review found clock and integer edge cases. Browser tests and screenshots caught UI bugs
  (header overflow, scroll jump, dock overlap); each fix is covered by a test.
- **Checks today.** 298 pytest tests and 66 browser tests (Playwright, with axe-core WCAG
  2.1 AA checks), all offline with synthetic data; no test spends API credits.

### Lessons learned

- **Rules first, then agents.** A written specification and repository rules (units, missing
  data stays missing, causal processing, no test-data tuning) kept two different assistants
  consistent across many sessions; later prompts could stay short.
- **A test only counts if it failed first.** Mutation probes caught real mistakes that
  passing tests would have hidden: `None` coerced to 0, naive heading subtraction, test
  aircraft leaking into the Isolation Forest threshold.
- **Evaluate before trusting the model.** Alone, the Isolation Forest scored macro-F1 0.49
  and flagged ordinary terminal-area turns; the benchmark showed where it helps (slow
  holdings the rules miss) and led to the hybrid with domain abstention.
- **Look at the output.** Screenshots and browser tests found layout and interaction bugs
  that unit tests could not (overlapping controls, scroll jumps, hidden labels).
- **Check data terms early.** OpenSky allows public websites only for data feeders, so the
  public site is replay only and live mode stays local.
- **What still needed a person.** Requirements, design decisions, the evaluation protocol and
  every live or credential operation stayed with me; the assistants proposed, I decided.

## Live mode (local)

`serve --live` polls OpenSky in the background and the page opens on **Live, OpenSky**
(the bundles stay in the dataset picker). It spends API credits (about 1 per poll for the
Hungary box), so the session is bounded:

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor serve --live --credentials credentials.json --live-minutes 60
```

Options: `--interval-seconds` (15), `--live-minutes` (120), `--model-dir`
(`artifacts/models`). Without a trained model the hybrid engine falls back to rules only,
and the server says so. Behaviour:

- Each poll is stored raw first in `data/raw/live-YYYYMMDDTHHMMSSZ.sqlite3` (same format as
  `collect`), then passed to the same causal engine and frame builder as the replay bundles.
  A test checks that live and bundle frames, alerts and source events are identical.
- The page asks `GET /api/live?after=<seq>` every 5 s and receives only newer frames and
  alerts (the server keeps the last 480 frames, about 2 h). It follows the newest frame;
  scrubbing back pauses following, **Back to live** returns.
- Failed polls are shown as a source problem (badge, HTTP status, "contact-loss alerts are
  paused"), never as aircraft disappearing; a delayed feed is marked stale after three
  missed intervals. When the session ends the page says why (time limit, credits, errors).
- Credentials stay in the server process; the browser never sees them.

## Public static demo

The public demo is a **static build**: the frontend plus the committed replay bundles in
[data/demo/](data/demo/). It has no server, recording, model or credential; the browser
decompresses the bundles itself. [Live mode](#live-mode-local) runs locally; a public live
view is [prepared but not active](#public-live-mode-prepared-not-active).

```powershell
npm.cmd --prefix web run build:static
.\.venv\Scripts\python.exe -m airspace_monitor build-site --site-dir web/dist
```

`build-site` validates each bundle and writes `replays/index.json` next to the copies.
[.github/workflows/pages.yml](.github/workflows/pages.yml) runs both steps on every push to
`main` and deploys to GitHub Pages, live at <https://airspace.bologaeduard.app>
(CNAME at Name.com → `bologaeduard.github.io`, certificate issued by GitHub Pages).

Test a static build served as plain files (as on Pages):

```powershell
.\.venv\Scripts\python.exe -m http.server 8020 --bind 127.0.0.1 --directory web/dist
$env:STATIC_SITE = "1"; $env:PREVIEW_URL = "http://127.0.0.1:8020"; npm.cmd --prefix web run test:ui
```

The same test runs against the deployed site (it allows only the site's own origin):
`$env:PREVIEW_URL = "https://airspace.bologaeduard.app"`.

## Public live mode (prepared, not active)

The code for a public live view exists but stays switched off. The OpenSky Network
answered a permission request (ticket 838273, 2026-12-06) that public-facing websites may
use the API only if the operator feeds ADS-B data to OpenSky, and that cloud servers are
not whitelisted. This project has no receiver and would run on a cloud host, so the public
site stays replay only and live mode is used locally (personal, non-commercial, within
the credit limit). A Hugging Face Docker Space would also need a paid plan.

Design: a Hugging Face Docker Space runs `serve --live` with the same causal engine. The
static site on GitHub Pages reads its `/api/live` from the browser.

- [deploy/huggingface/](deploy/huggingface/): `Dockerfile` (clones this repository, builds
  the frontend, runs on port 7860 as a non-root user) and the Space card `README.md`.
- Credentials: Space secrets `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET`, read from the
  environment by the server only.
- Credits: the server polls only while a viewer asked in the last 2 minutes
  (`--idle-minutes 2`) and at most 2500 times per UTC day (`--daily-poll-limit 2500`; the
  account has 4000 credits a day). The page then shows *Starting live feed* or *Live paused*
  with the reason. A pause is a source interval over 45 s for the engine, so it clears loss
  baselines instead of raising contact-loss alerts.
- Browser access: CORS allows `GET` from `https://airspace.bologaeduard.app` only, no cookies.
- Hosted mode runs rules only (no trained model in the image) and keeps raw polls on the
  container's temporary disk; they are lost on restart.

Activation, only if those conditions change (feeder status and a permitted host): create the Space (Docker, CPU basic) with the two files, set
the two secrets, then set the repository variable `LIVE_API_URL` to the Space origin
(`https://<user>-<space>.hf.space`). The Pages workflow passes it to the build as
`VITE_LIVE_API`; empty means replay only.

## Licence, data terms and citation

Code: [MIT](LICENSE). Data and third-party software keep their own terms, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md):

- Aircraft data © [The OpenSky Network](https://opensky-network.org), used under its
  [Terms of Use](https://opensky-network.org/about/terms-of-use) for non-profit education.
  The replay bundles in `data/demo/` are derived from it and are not MIT licensed.
- Weather: Meteosat © EUMETSAT ([Data Policy](https://www-cdn.eumetsat.int/files/2026-01/45173%20-%20Data_Policy.pdf));
  [Open-Meteo](https://open-meteo.com/en/terms) (free non-commercial API, data CC BY 4.0).
- Map outlines: [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/), public domain.

OpenSky data citation: M. Schäfer, M. Strohmeier, V. Lenders, I. Martinovic, M. Wilhelm,
"Bringing Up OpenSky: A Large-scale ADS-B Sensor Network for Research", IPSN 2014,
pp. 83–94, doi:10.1109/IPSN.2014.6846743.

This is a student project. Alerts are screening candidates, not verified incidents, and
the system is not for operational or safety-related use.

