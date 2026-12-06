"""Aircraft type and registration for the bundled aircraft, from the OpenSky aircraft database.

The monthly "aircraft-database-complete" snapshot is large; it is streamed row by row and only
the aircraft that appear in the replay bundles are kept. Empty fields stay missing (None).
The data is crowdsourced, provided as is, and used under the OpenSky Terms of Use.
"""

import csv
import gzip
import json
from pathlib import Path

FIELDS = {
    "registration": "registration",
    "manufacturer": "manufacturerName",
    "model": "model",
    "typecode": "typecode",
    "operator": "operator",
    "category": "categoryDescription",
    "aircraft_class": "icaoAircraftClass",
}


def _clean(value: str | None) -> str | None:
    text = (value or "").strip()
    return text or None


def build_aircraft_subset(csv_path: Path, icao24s: set[str]) -> dict[str, dict]:
    wanted = {code.lower() for code in icao24s}
    subset: dict[str, dict] = {}
    with csv_path.open(encoding="utf-8", errors="replace", newline="") as handle:
        for row in csv.DictReader(handle, quotechar="'"):
            code = (row.get("icao24") or "").strip().lower()
            if code in wanted:
                subset[code] = {key: _clean(row.get(column)) for key, column in FIELDS.items()}
    return subset


def bundle_aircraft(paths: list[Path]) -> set[str]:
    codes: set[str] = set()
    for path in paths:
        bundle = json.loads(gzip.decompress(path.read_bytes()))
        index = bundle["columns"].index("icao24")
        for frame in bundle["frames"]:
            codes.update(values[index] for values in frame["aircraft"])
    return codes


def write_aircraft_file(csv_path: Path, demos: list[Path], out: Path) -> dict:
    subset = build_aircraft_subset(csv_path, bundle_aircraft(demos))
    document = {
        "source": f"OpenSky aircraft database ({csv_path.name})",
        "aircraft": {code: subset[code] for code in sorted(subset)},
    }
    out.write_text(json.dumps(document, indent=1, ensure_ascii=False), encoding="utf-8")
    return document
