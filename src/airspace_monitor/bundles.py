"""Validate replay bundles and publish them as a static site (standard library only).

The public demo is a static build: the frontend plus the committed, documented bundles.
No server, recording, model or credential is part of it.
"""

import gzip
import json
import shutil
from pathlib import Path

MAX_BUNDLE_BYTES = 50_000_000
BUNDLE_KINDS = ("recorded_replay", "synthetic_scenario")
STATIC_REPLAY_DIR = "replays"


def load_bundle(path: Path) -> tuple[dict, bytes]:
    """Summary plus validated gzip bytes, served as-is with Content-Encoding: gzip."""
    data = path.read_bytes()
    if len(data) > MAX_BUNDLE_BYTES:
        raise ValueError("Replay bundle is too large.")
    bundle = json.loads(gzip.decompress(data))
    if bundle.get("schema_version") != 1 or bundle.get("kind") not in BUNDLE_KINDS:
        raise ValueError("Unsupported replay bundle.")
    summary = {
        "kind": bundle["kind"],
        "first_api_time": bundle["source"]["first_api_time"],
        "last_api_time": bundle["source"]["last_api_time"],
    }
    return summary, data


def ordered_bundles(paths: list[Path]) -> list[tuple[Path, dict, bytes]]:
    """Validated bundles, the recorded replay before synthetic scenarios."""
    loaded = [(path, *load_bundle(path)) for path in paths]
    loaded.sort(key=lambda item: item[1]["kind"] != "recorded_replay")
    return loaded


def publish_aircraft(aircraft: Path, site_dir: Path) -> None:
    """Copy the aircraft details file (validated JSON object) next to the frontend."""
    document = json.loads(aircraft.read_text(encoding="utf-8"))
    if not isinstance(document, dict) or not isinstance(document.get("aircraft"), dict):
        raise ValueError("Aircraft details file must hold an 'aircraft' object.")
    (site_dir / "aircraft.json").write_text(json.dumps(document), encoding="utf-8")


def build_static_site(demos: list[Path], site_dir: Path) -> list[dict]:
    """Copy validated bundles into a built frontend and write the replay manifest."""
    if not (site_dir / "index.html").is_file():
        raise FileNotFoundError("Build the frontend first: npm --prefix web run build:static")
    bundles = ordered_bundles(demos)
    if not bundles:
        raise ValueError("No replay bundles to publish.")
    target = site_dir / STATIC_REPLAY_DIR
    if target.exists():
        shutil.rmtree(target)
    target.mkdir()
    manifest = []
    for index, (path, summary, data) in enumerate(bundles):
        (target / path.name).write_bytes(data)
        url = f"/{STATIC_REPLAY_DIR}/{path.name}"
        manifest.append({"id": index, **summary, "url": url})
    (target / "index.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest
