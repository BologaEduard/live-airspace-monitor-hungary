# Demo replay bundles

Deliberately selected, derived data for the offline replay. Raw recordings stay local.

| File | Content |
| --- | --- |
| `hungary-2026-11-26.json.gz` | Recorded replay: 3 h of airborne traffic over the Hungary bounding box, 26 Nov 2026 10:06–13:06 UTC (517 frames, 2 failed polls), with alerts |
| `hungary-2026-11-26-synthetic-scenario.json.gz` | Same recording with three **synthetic** anomalies injected (labelled in the UI, answer key included) |

**Source.** OpenSky Network REST API (`/api/states/all`), recorded with
`airspace-monitor collect` (15 s interval). Data © The OpenSky Network,
<https://opensky-network.org>; use is subject to the OpenSky terms of use.

**Content.** Per frame: airborne state vectors as recorded (missing values stay `null`;
ground vectors only counted). Alert lifecycle events (opened/updated/closed) from the
hybrid engine (rules + Isolation Forest, persistence 8), computed poll by poll, plus
source-health events. No credentials, tokens or request headers.

**Synthetic scenario** (`--scenario`), on held-out test-split aircraft, each at the
eligible point closest to its target time:

- slow holding (1.7 °/s turns, 120 m/s) at ~40 min, below the rule window's turn budget;
- rapid descent (−25 m/s, 1 m/s² ramp, levels 4 km lower) at ~85 min;
- mid-air contact loss at ~130 min.

**Reproduce** (needs the local raw recording and a trained model):

```powershell
.\.venv\Scripts\python.exe -m airspace_monitor export-demo --db data/raw/session-20261126T100641Z.sqlite3 --output data/demo/hungary-2026-11-26.json.gz
.\.venv\Scripts\python.exe -m airspace_monitor export-demo --db data/raw/session-20261126T100641Z.sqlite3 --output data/demo/hungary-2026-11-26-synthetic-scenario.json.gz --scenario
```
