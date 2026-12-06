# Third-party data, services and software

The project code is MIT licensed ([LICENSE](LICENSE)). The items below keep their own
terms. Checked on 2026-12-06; the linked terms are authoritative.

## Data and services

| Source | Used for | Terms | Credit shown |
|---|---|---|---|
| [The OpenSky Network](https://opensky-network.org) REST API | Aircraft state vectors (local collection, replay bundles in `data/demo/`, live mode) | [Terms of Use](https://opensky-network.org/about/terms-of-use): limited, non-transferable licence for non-profit research and education; other uses need written permission | "Data © The OpenSky Network" in the web UI, README and Space card |
| OpenSky aircraft database (monthly snapshot `aircraft-database-complete-2025-08.csv`, [data-samples/metadata](https://s3.opensky-network.org/data-samples/metadata/README.TXT)) | Type, registration and operator of the 513 bundled aircraft found in it (`data/demo/aircraft.json`) | Crowdsourced, provided as is; OpenSky Terms of Use (no separate licence stated) | "Aircraft details: OpenSky aircraft database" under the aircraft card |
| [EUMETSAT](https://www.eumetsat.int) EUMETView WMS (`msg_fes:ir108`) | Optional Meteosat infrared cloud layer, loaded in the browser only while on | [EUMETSAT Data Policy](https://www-cdn.eumetsat.int/files/2026-01/45173%20-%20Data_Policy.pdf); not Creative Commons | "Meteosat © EUMETSAT" |
| [Open-Meteo](https://open-meteo.com) | Optional 2 m temperature layer, loaded in the browser only while on | [Terms](https://open-meteo.com/en/terms): free API for non-commercial use (under 10,000 calls a day); data [CC BY 4.0](https://open-meteo.com/en/licence) | "Weather: Open-Meteo (CC BY 4.0)" |
| [Natural Earth](https://www.naturalearthdata.com) | Simplified country, lake, river and city outlines in `web/public/map/` | [Public domain](https://www.naturalearthdata.com/about/terms-of-use/) | "Natural Earth / public domain" |

When you publish results based on OpenSky data, cite:

> Matthias Schäfer, Martin Strohmeier, Vincent Lenders, Ivan Martinovic and Matthias
> Wilhelm. "Bringing Up OpenSky: A Large-scale ADS-B Sensor Network for Research."
> In *Proceedings of the 13th IEEE/ACM International Symposium on Information Processing
> in Sensor Networks (IPSN)*, pp. 83–94, 2014. doi:10.1109/IPSN.2014.6846743

## Software

| Package | Version | Licence |
|---|---|---|
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) | 6.19.0 | BSD-3-Clause |
| [three.js](https://github.com/mrdoob/three.js) | 0.187.0 | MIT |
| [Manrope](https://github.com/sharanda/manrope) via `@fontsource-variable/manrope` | 5.3.0 | SIL Open Font License 1.1 |
| [Vite](https://vite.dev) (build only) | 8.4.0 | MIT |
| [Playwright](https://playwright.dev) (tests only) | 1.65.1 | Apache-2.0 |
| [axe-core / @axe-core/playwright](https://github.com/dequelabs/axe-core-npm) (tests only, not shipped) | 4.14.1 | MPL-2.0 |
| [requests](https://requests.readthedocs.io) | 2.x | Apache-2.0 |
| [FastAPI](https://fastapi.tiangolo.com) / [Starlette](https://www.starlette.io) | 0.x / 1.x | MIT / BSD-3-Clause |
| [Uvicorn](https://www.uvicorn.org) | 0.x | BSD-3-Clause |
| [scikit-learn](https://scikit-learn.org), NumPy, SciPy, joblib | 1.x, 2.x, 1.x, 1.x | BSD-3-Clause (NumPy includes compatible permissive parts) |
| [pytest](https://pytest.org), [Ruff](https://docs.astral.sh/ruff/) (development only) | | MIT |

Package licences ship with each installed package. Interface icons, the aircraft
silhouette, the brand mark and the favicon are original SVG code of this project.
