"""Local-only preview API and narrowly scoped static frontend serving."""

import sqlite3
from pathlib import Path

from fastapi import FastAPI, HTTPException, Response
from fastapi.staticfiles import StaticFiles

from airspace_monitor.demo import load_bundle
from airspace_monitor.preview import read_preview


def create_app(
    recording: Path | None, web_dir: Path, demos: list[Path] | None = None
) -> FastAPI:
    app = FastAPI(title="Hungarian Airspace — local preview", docs_url=None, redoc_url=None)
    # Bundles are validated once at startup and served as stored gzip bytes, by index only.
    bundles = [load_bundle(path) for path in demos or []]
    bundles.sort(key=lambda bundle: bundle[0]["kind"] != "recorded_replay")  # real data first

    @app.get("/api/health")
    def health() -> dict:
        return {"status": "ok", "mode": "local-preview"}

    @app.get("/api/preview")
    def preview(response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            return read_preview(recording)
        except (OSError, sqlite3.Error, ValueError):
            raise HTTPException(503, "The local recording cannot be read.") from None

    @app.get("/api/replays")
    def replay_list() -> list[dict]:
        return [{"id": index, **summary} for index, (summary, _) in enumerate(bundles)]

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
