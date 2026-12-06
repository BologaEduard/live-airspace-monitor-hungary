# Hugging Face Docker Space for the public live demo. The Space repository holds only this
# file and README.md; the code is cloned from the public GitHub repository at build time.
# Credentials come from the Space secrets OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET.
ARG REPO=https://github.com/BologaEduard/live-airspace-monitor-hungary.git
ARG REF=main

FROM alpine/git:latest AS source
ARG REPO
ARG REF
RUN git clone --depth 1 --branch "$REF" "$REPO" /src

FROM node:22-slim AS web
COPY --from=source /src/web /web
WORKDIR /web
RUN npm ci && npm run build

FROM python:3.13-slim
RUN useradd -m -u 1000 user
WORKDIR /app
COPY --from=source --chown=user /src/pyproject.toml /src/README.md ./
COPY --from=source --chown=user /src/src ./src
COPY --from=source --chown=user /src/data/demo ./data/demo
COPY --from=web --chown=user /web/dist ./web/dist
RUN pip install --no-cache-dir -e ".[web]"
USER user
ENV PYTHONUNBUFFERED=1
EXPOSE 7860
# Polls only while someone watched in the last 2 minutes, at most 2500 polls per UTC day
# (OpenSky gives 4000 credits a day; about 1 credit per poll for this box). Raw polls go to
# the container's temporary disk and are lost on restart.
CMD ["python", "-m", "airspace_monitor", "serve", "--host", "0.0.0.0", "--port", "7860", \
     "--live", "--live-minutes", "5256000", "--interval-seconds", "15", \
     "--idle-minutes", "2", "--daily-poll-limit", "2500", "--data-dir", "/tmp/raw", \
     "--cors-origin", "https://airspace.bologaeduard.app"]
