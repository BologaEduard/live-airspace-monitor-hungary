"""Command-line entry point for bounded OpenSky recording."""

import argparse
import json
import logging
import math
import sqlite3
from pathlib import Path

from airspace_monitor.collector import collect
from airspace_monitor.config import load_credentials
from airspace_monitor.detector import detect_recording
from airspace_monitor.features import WindowConfig, export_features
from airspace_monitor.opensky_client import OpenSkyClient
from airspace_monitor.preprocess import audit_recording
from airspace_monitor.storage import SnapshotStore
from airspace_monitor.trajectories import segment_observations


def positive_float(value: str) -> float:
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise argparse.ArgumentTypeError("Must be a finite positive number.")
    return number


def positive_int(value: str) -> int:
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("Must be a positive integer.")
    return number


def main() -> None:
    parser = argparse.ArgumentParser(description="Live Airspace Monitor for Hungary.")
    commands = parser.add_subparsers(dest="command")
    collector = commands.add_parser("collect", help="Record OpenSky snapshots to SQLite.")
    collector.add_argument("--credentials", type=Path, help="Local OAuth credentials JSON file.")
    collector.add_argument("--db", type=Path, default=Path("data/raw/opensky.sqlite3"))
    collector.add_argument("--interval-seconds", type=positive_float, default=15)
    collector.add_argument("--duration-seconds", type=positive_float, default=3600)
    collector.add_argument("--max-polls", type=positive_int)
    collector.add_argument("--timeout-seconds", type=positive_float, default=15)
    audit = commands.add_parser("audit", help="Audit a read-only prefix of a recording.")
    audit.add_argument("--db", type=Path, required=True)
    audit.add_argument("--output-dir", type=Path, default=Path("data/processed"))
    audit.add_argument("--max-age-seconds", type=positive_float, default=30)
    segment = commands.add_parser("segment", help="Build trajectories from audited observations.")
    segment.add_argument("--observations", type=Path, required=True)
    segment.add_argument("--output-dir", type=Path, default=Path("data/processed"))
    segment.add_argument("--max-gap-seconds", type=positive_float, default=120)
    features = commands.add_parser("features", help="Compute causal sliding-window kinematics.")
    features.add_argument("--observations", type=Path, required=True)
    features.add_argument("--output-dir", type=Path, default=Path("data/processed"))
    features.add_argument("--window-seconds", type=positive_float, default=300)
    features.add_argument("--min-duration-seconds", type=positive_float, default=180)
    features.add_argument("--min-points", type=positive_int, default=8)
    features.add_argument("--max-sample-gap-seconds", type=positive_float, default=45)
    features.add_argument("--max-gap-seconds", type=positive_float, default=120)
    detector = commands.add_parser("detect", help="Run rule-based screening on recorded polls.")
    detector.add_argument("--db", type=Path, required=True)
    detector.add_argument("--output-dir", type=Path, default=Path("data/processed"))
    train = commands.add_parser("train", help="Fit the Isolation Forest on feature windows.")
    train.add_argument("--features", type=Path, required=True)
    train.add_argument("--output-dir", type=Path, default=Path("artifacts/models"))
    train.add_argument("--n-estimators", type=positive_int, default=200)
    train.add_argument("--random-state", type=int, default=0)
    train.add_argument("--validation-quantile", type=positive_float, default=0.99)
    bench = commands.add_parser("benchmark", help="Evaluate rules vs hybrid on injected anomalies.")
    bench.add_argument("--db", type=Path, required=True)
    bench.add_argument("--model-dir", type=Path, default=Path("artifacts/models"))
    bench.add_argument("--output-dir", type=Path, default=Path("artifacts/evaluation"))
    bench.add_argument("--seeds", type=positive_int, default=30)
    demo = commands.add_parser("export-demo", help="Export a replay bundle with hybrid alerts.")
    demo.add_argument("--db", type=Path, required=True)
    demo.add_argument("--model-dir", type=Path, default=Path("artifacts/models"))
    demo.add_argument("--output", type=Path, required=True)
    demo.add_argument("--persistence", type=positive_int, default=8)
    demo.add_argument(
        "--scenario", action="store_true", help="Inject the documented synthetic scenario."
    )
    site = commands.add_parser(
        "build-site", help="Add the replay bundles to a static frontend build."
    )
    site.add_argument("--site-dir", type=Path, default=Path("web/dist"))
    site.add_argument(
        "--demo", type=Path, nargs="*", help="Replay bundles; default: all data/demo/*.json.gz."
    )
    info = commands.add_parser(
        "aircraft-info", help="Write type and registration for the bundled aircraft (offline)."
    )
    info.add_argument("--csv", type=Path, required=True, help="OpenSky aircraft database CSV.")
    info.add_argument(
        "--demo", type=Path, nargs="*", help="Replay bundles; default: all data/demo/*.json.gz."
    )
    info.add_argument("--out", type=Path, default=Path("data/demo/aircraft.json"))
    serve = commands.add_parser(
        "serve", help="Open the web preview (loopback by default; --host for a hosted demo)."
    )
    serve.add_argument(
        "--db", type=Path, help="Recording to read; defaults to the newest local recording."
    )
    serve.add_argument("--port", type=positive_int, default=8000)
    serve.add_argument(
        "--demo", type=Path, nargs="*", help="Replay bundles; default: all data/demo/*.json.gz."
    )
    serve.add_argument(
        "--live", action="store_true", help="Also poll OpenSky live (spends API credits)."
    )
    serve.add_argument("--credentials", type=Path, help="Local OAuth credentials JSON file.")
    serve.add_argument("--live-minutes", type=positive_float, default=120)
    serve.add_argument("--interval-seconds", type=positive_float, default=15)
    serve.add_argument("--model-dir", type=Path, default=Path("artifacts/models"))
    serve.add_argument("--host", default="127.0.0.1", help="Bind address (0.0.0.0 in a container).")
    serve.add_argument(
        "--cors-origin", action="append", default=[], help="Site allowed to read the API."
    )
    serve.add_argument(
        "--idle-minutes", type=positive_float,
        help="Hosted live mode: poll only while a viewer asked within this many minutes.",
    )
    serve.add_argument(
        "--daily-poll-limit", type=positive_int, help="Hosted live mode: polls per UTC day."
    )
    serve.add_argument("--data-dir", type=Path, help="Where live raw recordings are stored.")
    args = parser.parse_args()
    if args.command is None:
        parser.print_help()
        return
    if args.command == "aircraft-info":
        from airspace_monitor.aircraft_info import write_aircraft_file

        demos = args.demo if args.demo is not None else sorted(Path("data/demo").glob("*.json.gz"))
        try:
            document = write_aircraft_file(args.csv, demos, args.out)
        except (OSError, ValueError, KeyError):
            parser.exit(1, "Cannot build aircraft details; check the CSV and the bundles.\n")
        print(f"{len(document['aircraft'])} aircraft written to {args.out}")
        return
    if args.command == "build-site":
        from airspace_monitor.bundles import build_static_site, publish_aircraft

        demos = args.demo if args.demo is not None else sorted(Path("data/demo").glob("*.json.gz"))
        try:
            manifest = build_static_site(demos, args.site_dir)
            aircraft = Path("data/demo/aircraft.json")
            if aircraft.is_file():
                publish_aircraft(aircraft, args.site_dir)
        except (OSError, ValueError) as error:
            parser.exit(1, f"Cannot build the static site: {error}\n")
        print(json.dumps(manifest, indent=2))
        return
    if args.command == "serve":
        if args.port > 65535:
            parser.error("Port must be at most 65535.")
        try:
            import uvicorn

            from airspace_monitor.app import create_app
            from airspace_monitor.preview import latest_recording
        except ImportError:
            parser.exit(1, 'Install the web extra first: python -m pip install -e ".[web]"\n')
        root = Path(__file__).resolve().parents[2]
        web_dir = root / "web" / "dist"
        if not (web_dir / "index.html").is_file():
            parser.exit(1, "Frontend build missing. Run npm.cmd --prefix web run build.\n")
        recording = args.db if args.db is not None else latest_recording(root / "data" / "raw")
        demos = args.demo if args.demo is not None else sorted(
            (root / "data" / "demo").glob("*.json.gz")
        )
        feed = collector = None
        if args.live:
            from airspace_monitor.config import BoundingBox
            from airspace_monitor.live import (
                DemandGate,
                LiveCollector,
                LiveFeed,
                live_engine,
                live_recording_path,
            )

            try:
                credentials = load_credentials(args.credentials)
            except ValueError as error:
                parser.exit(1, f"Cannot start live mode: {error}\n")
            engine, model = live_engine(args.model_dir)
            data_dir = args.data_dir or root / "data" / "raw"
            data_dir.mkdir(parents=True, exist_ok=True)
            database = live_recording_path(data_dir)
            gate = None
            if args.idle_minutes is not None or args.daily_poll_limit is not None:
                gate = DemandGate(
                    (args.idle_minutes or 2) * 60, args.daily_poll_limit or 2000
                )
            bbox = BoundingBox()
            feed = LiveFeed(
                engine,
                bbox=bbox,
                recording_name=database.name,
                model=model,
                interval_seconds=args.interval_seconds,
            )
            collector = LiveCollector(
                OpenSkyClient(credentials, bbox=bbox),
                database,
                feed,
                duration_seconds=args.live_minutes * 60,
                gate=gate,
            )
            print(
                f"Live mode: polling every {args.interval_seconds:g} s for up to "
                f"{args.live_minutes:g} min into {database.name}"
                + ("" if model else " (rules only: no trained model found)")
                + (
                    f"; only while viewed, at most {gate.daily_poll_limit} polls per UTC day"
                    if gate else ""
                )
            )
        try:
            app = create_app(
                recording, web_dir, demos, feed, args.cors_origin,
                aircraft=root / "data" / "demo" / "aircraft.json",
            )
        except (OSError, ValueError):
            parser.exit(1, "Cannot load the replay bundle.\n")
        if collector is not None:
            collector.start()
        try:
            uvicorn.run(app, host=args.host, port=args.port)
        finally:
            if collector is not None:
                collector.stop()
        return
    if args.command == "train":
        try:
            from airspace_monitor.anomaly_detector import ModelConfig, train_model_file
        except ImportError:
            parser.exit(1, 'Install the ML extra first: python -m pip install -e ".[ml]"\n')
        try:
            model_config = ModelConfig(
                n_estimators=args.n_estimators,
                random_state=args.random_state,
                validation_quantile=args.validation_quantile,
            )
        except ValueError as error:
            parser.error(str(error))
        try:
            report = train_model_file(args.features, args.output_dir, model_config)
        except (OSError, ValueError):
            parser.exit(1, "Cannot train model; check the feature file and output directory.\n")
        training = report["training"]
        summary = {
            "threshold": report["threshold"],
            "windows_by_split": training["windows_by_split"],
            "aircraft_by_split": training["aircraft_by_split"],
            "skipped_windows": training["skipped_windows"],
            "validation_flag_rate": training["validation_flag_rate"],
            "outputs": report["outputs"],
        }
        print(json.dumps(summary, indent=2))
        return
    if args.command == "export-demo":
        try:
            from airspace_monitor.demo import export_demo
        except ImportError:
            parser.exit(1, 'Install the ML extra first: python -m pip install -e ".[ml]"\n')
        try:
            summary = export_demo(
                args.db, args.model_dir, args.output, args.persistence, scenario=args.scenario
            )
        except (OSError, sqlite3.Error, ValueError):
            parser.exit(1, "Cannot export the replay bundle.\n")
        print(json.dumps(summary, indent=2))
        return
    if args.command == "benchmark":
        try:
            from airspace_monitor.benchmark import BenchmarkConfig, benchmark_recording
        except ImportError:
            parser.exit(1, 'Install the ML extra first: python -m pip install -e ".[ml]"\n')
        try:
            report = benchmark_recording(
                args.db, args.model_dir, args.output_dir, BenchmarkConfig(seeds=args.seeds)
            )
        except (OSError, sqlite3.Error, ValueError):
            parser.exit(1, "Cannot run benchmark; check the recording and model directory.\n")
        test = report["test"]
        summary = {
            "episodes_by_split_and_label": report["episodes_by_split_and_label"],
            "persistence": report["persistence_selection"]["chosen"],
            "test": {
                name: {key: result[key] for key in ("accuracy", "macro_f1", "cohen_kappa")}
                for name, result in test["results"].items()
            },
            "majority_floor_accuracy": test["results"]["rules"]["majority_floor_accuracy"],
            "mcnemar_p_value": test["mcnemar_rules_vs_hybrid"]["p_value"],
            "outputs": report["outputs"],
        }
        print(json.dumps(summary, indent=2))
        return
    if args.command == "features":
        try:
            feature_config = WindowConfig(
                window_seconds=args.window_seconds,
                min_duration_seconds=args.min_duration_seconds,
                min_points=args.min_points,
                max_sample_gap_seconds=args.max_sample_gap_seconds,
                max_segment_gap_seconds=args.max_gap_seconds,
            )
        except ValueError as error:
            parser.error(str(error))
    if args.command in {"audit", "segment", "features", "detect"}:
        try:
            if args.command == "audit":
                report = audit_recording(
                    args.db,
                    args.output_dir,
                    max_age_seconds=args.max_age_seconds,
                )
            elif args.command == "segment":
                report = segment_observations(
                    args.observations,
                    args.output_dir,
                    max_gap_seconds=args.max_gap_seconds,
                )
            elif args.command == "features":
                report = export_features(args.observations, args.output_dir, config=feature_config)
            else:
                report = detect_recording(args.db, args.output_dir)
        except (OSError, sqlite3.Error, ValueError):
            parser.exit(
                1, "Cannot process recording; check the input schema and output directory.\n"
            )
        summary = {"counts": report["counts"], "report": report["outputs"]["report"]}
        if "polls" in report:
            summary["polls"] = report["polls"]
        if "segment_count" in report:
            summary["segment_count"] = report["segment_count"]
        if "alert_event_counts" in report:
            summary["alert_event_counts"] = report["alert_event_counts"]
            summary["opened_alert_counts_by_type"] = report["opened_alert_counts_by_type"]
            summary["source_reason_counts"] = report["source_reason_counts"]
            summary["active_alert_count"] = report["active_alert_count"]
        print(json.dumps(summary, indent=2))
        return
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        credentials = load_credentials(args.credentials)
    except ValueError as error:
        parser.error(str(error))
    client = OpenSkyClient(credentials, timeout=args.timeout_seconds)
    try:
        with SnapshotStore(args.db) as store:
            summary = collect(
                client,
                store,
                interval_seconds=args.interval_seconds,
                duration_seconds=args.duration_seconds,
                max_polls=args.max_polls,
            )
    except KeyboardInterrupt:
        print("Collection interrupted. Completed polls have been saved.")
        raise SystemExit(130) from None
    except (OSError, sqlite3.Error, ValueError):
        # Avoid printing external exception text which can contain sensitive values.
        parser.exit(1, "Cannot open or write the recording database.\n")
    finally:
        client.close()
    print(
        f"run={summary.run_id} attempts={summary.attempts} successes={summary.successes} "
        f"failures={summary.failures} stop={summary.stop_reason}"
    )
    if summary.successes == 0 or summary.stop_reason in {"non_retryable_error", "failure_limit"}:
        raise SystemExit(1)
