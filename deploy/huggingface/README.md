---
title: Hungarian Airspace Live
emoji: ✈️
colorFrom: blue
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
license: mit
short_description: Live airspace monitor for Hungary (OpenSky, non-commercial)
---

Live mode of the [Live Airspace Monitor for Hungary](https://github.com/BologaEduard/live-airspace-monitor-hungary),
a BME MSc "AI in Practice" student project (non-commercial, educational).

- Aircraft data: © The OpenSky Network, <https://opensky-network.org>, used under the
  OpenSky Terms of Use. Schäfer et al., "Bringing up OpenSky: A large-scale ADS-B sensor
  network for research", IPSN 2014.
- The server polls OpenSky only while someone is watching, at most 2500 polls per UTC day.
  Credentials are Space secrets and never reach the browser.
- Alerts are screening candidates with measured evidence, not verified incidents.
  Not for operational use.

Code: MIT licence. Third-party notices: see the GitHub repository.
