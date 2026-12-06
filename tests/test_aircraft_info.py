import gzip
import json
import sys

import pytest

from airspace_monitor.aircraft_info import build_aircraft_subset

HEADER = (
    "'icao24','timestamp','registration','manufacturerName','model','typecode','operator',"
    "'categoryDescription','icaoAircraftClass'"
)


def write_csv(path, rows):
    # Like the OpenSky snapshot: single-quoted fields, some values unquoted.
    def line(row):
        return ",".join([f"'{row[0]}'", "'2024-01-01 00:00:00'", *(f"'{v}'" for v in row[1:])])

    lines = [HEADER] + [line(row) for row in rows]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def test_subset_keeps_only_requested_aircraft_and_missing_as_none(tmp_path):
    csv_path = tmp_path / "db.csv"
    write_csv(csv_path, [
        ("4ca912", "EI-ABC", "Boeing", "737-8AS", "B738", "Ryanair", "Large", "L2J"),
        ("471f6d", "HA-LYG", "", "", "", "", "", ""),
        ("aaaaaa", "D-XXXX", "Airbus", "A320", "A320", "Other", "", "L2J"),
        ("bbbbbb", "N1", "Cessna", "172", "C172", "", "", "L1P"),
    ])
    subset = build_aircraft_subset(csv_path, {"4ca912", "471f6d", "ffffff"})
    assert set(subset) == {"4ca912", "471f6d"}
    assert subset["4ca912"] == {
        "registration": "EI-ABC", "manufacturer": "Boeing", "model": "737-8AS",
        "typecode": "B738", "operator": "Ryanair", "category": "Large", "aircraft_class": "L2J",
    }
    assert subset["471f6d"]["registration"] == "HA-LYG"
    assert subset["471f6d"]["typecode"] is None and subset["471f6d"]["operator"] is None


def test_cli_writes_sorted_subset_for_bundle_aircraft(tmp_path, monkeypatch):
    from airspace_monitor.cli import main

    csv_path = tmp_path / "db.csv"
    write_csv(csv_path, [
        ("bbbbbb", "N1", "Cessna", "172", "C172", "", "", "L1P"),
        ("aaaaaa", "D-XXXX", "Airbus", "A320", "A320", "Other", "", "L2J"),
        ("cccccc", "G-NOPE", "", "", "", "", "", ""),
    ])
    bundle = {"columns": ["icao24", "callsign"],
              "frames": [{"aircraft": [["bbbbbb", "X"], ["aaaaaa", "Y"]]}]}
    demo = tmp_path / "demo.json.gz"
    demo.write_bytes(gzip.compress(json.dumps(bundle).encode()))
    out = tmp_path / "aircraft.json"
    argv = ["airspace-monitor", "aircraft-info", "--csv", str(csv_path), "--demo", str(demo),
            "--out", str(out)]
    monkeypatch.setattr(sys, "argv", argv)
    main()
    written = json.loads(out.read_text(encoding="utf-8"))
    assert list(written["aircraft"]) == ["aaaaaa", "bbbbbb"]
    assert written["source"] == "OpenSky aircraft database (db.csv)"


def test_static_site_and_api_publish_the_aircraft_file(tmp_path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from airspace_monitor.app import create_app
    from airspace_monitor.bundles import publish_aircraft

    info = tmp_path / "aircraft.json"
    info.write_text(json.dumps({"source": "x", "aircraft": {"aaaaaa": {"typecode": "A320"}}}))
    site = tmp_path / "site"
    site.mkdir()
    publish_aircraft(info, site)
    published = json.loads((site / "aircraft.json").read_text())
    assert published["aircraft"]["aaaaaa"]["typecode"] == "A320"
    public = tmp_path / "public"
    public.mkdir()
    (public / "index.html").write_text("<html></html>")
    with TestClient(create_app(None, public, [], aircraft=info)) as client:
        assert client.get("/api/aircraft").json()["aircraft"]["aaaaaa"]["typecode"] == "A320"
    with TestClient(create_app(None, public, [])) as client:
        assert client.get("/api/aircraft").json() == {"source": None, "aircraft": {}}
