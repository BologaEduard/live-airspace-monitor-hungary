"""Preview API (local, or hosted for public live mode) and narrowly scoped static serving."""

import sqlite3
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

from airspace_monitor.bundles import ordered_bundles
from airspace_monitor.live import LiveFeed
from airspace_monitor.preview import read_preview


def create_app(
    recording: Path | None,
    web_dir: Path,
    demos: list[Path] | None = None,
    live: LiveFeed | None = None,
    cors_origins: list[str] | None = None,
    aircraft: Path | None = None,
) -> FastAPI:
    app = FastAPI(title="Hungarian Airspace — local preview", docs_url=None, redoc_url=None)
    app.add_middleware(GZipMiddleware, minimum_size=2048)
    if cors_origins:
        # Only the named site may read the API from a browser; reads only, no cookies.
        app.add_middleware(
            CORSMiddleware, allow_origins=cors_origins, allow_methods=["GET"],
            allow_credentials=False,
        )
    # Bundles are validated once at startup and served as stored gzip bytes, by index only.
    bundles = [(summary, data) for _, summary, data in ordered_bundles(demos or [])]

    @app.get("/api/health")
    def health() -> dict:
        return {"status": "ok", "mode": "local-preview", "live": live is not None}

    aircraft_info = None
    if aircraft is not None and aircraft.is_file():
        aircraft_info = aircraft.read_text(encoding="utf-8")

    @app.get("/api/aircraft")
    def aircraft_details() -> Response:
        # Type and registration for the bundled aircraft (OpenSky aircraft database subset).
        body = aircraft_info or '{"source": null, "aircraft": {}}'
        return Response(body, media_type="application/json", headers={"Cache-Control": "no-cache"})

    @app.get("/api/live")
    def live_feed(response: Response, after: int = Query(0, ge=0)) -> dict:
        # Frames and alert events newer than `after`; credentials never leave the server.
        if live is None:
            raise HTTPException(404, "Live mode is off. Start the server with --live.")
        response.headers["Cache-Control"] = "no-store"
        live.touch()
        return live.snapshot(after)

    @app.get("/api/preview")
    def preview(response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            return read_preview(recording)
        except (OSError, sqlite3.Error, ValueError):
            raise HTTPException(503, "The local recording cannot be read.") from None

    @app.get("/api/replays")
    def replay_list() -> list[dict]:
        return [
            {"id": index, **summary, "url": f"/api/replay/{index}"}
            for index, (summary, _) in enumerate(bundles)
        ]

    @app.get("/api/replay/{index}")
    def replay_bundle(index: int) -> Response:
        if not 0 <= index < len(bundles):
            raise HTTPException(404, "No such replay bundle.")
        return Response(
            bundles[index][1],
            media_type="application/json",
            headers={"Content-Encoding": "gzip", "Cache-Control": "no-cache"},
        )

    # Only built public assets are exposed; the repository and recordings are never mounted.
    app.mount("/", StaticFiles(directory=web_dir, html=True, follow_symlink=False), name="web")
    return app
