import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { icon, planeIcon, unknownTrackIcon } from './icons.js';
import { ALTITUDE_BANDS, BAND_COLOURS, UNKNOWN_COLOUR, altitudeBand } from './bands.js';

maplibregl.setWorkerUrl(workerUrl);

const empty = () => ({ type: 'FeatureCollection', features: [] });
const line = (coordinates, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } });
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const DEFAULT_BBOX = { lomin: 16.1, lamin: 45.7, lomax: 22.9, lamax: 48.6 };
// Hand placement for labels that would collide at the regional view: Vienna and Budapest sit
// left of their dot (Bratislava and LHBP are to the east), Croatia moves below Zagreb.
const CITY_LABEL_LEFT = new Set(['Vienna', 'Budapest']);
const COUNTRY_LABEL_OFFSET = { HRV: [0, 26] };
// Columns in the 3D view: height is barometric altitude, exaggerated so 10 km reads at country scale.
export const ALTITUDE_EXAGGERATION = 8;
const COLUMN_HALF = [0.009, 0.006]; // degrees lon/lat, about 1.4 km across
const RIBBON_HALF_DEG = 0.004; // half width of the 3D trail ribbon, about 450 m
const RIBBON_DEPTH_M = 250;

/** Trails ([lon, lat, alt|null] points) as one segment per consecutive pair, banded by mean altitude. */
export function trailSegments(trails) {
  const features = [];
  for (const [id, points] of trails) {
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1], b = points[i];
      const known = Number.isFinite(a[2]) && Number.isFinite(b[2]);
      features.push(line([a.slice(0, 2), b.slice(0, 2)], { icao24: id, band: known ? altitudeBand((a[2] + b[2]) / 2) : 'unknown' }));
    }
  }
  return { type: 'FeatureCollection', features };
}

/** Thin raised quads along one trail at its exaggerated altitude; null-altitude segments are left out. */
function ribbon(points, exaggeration) {
  const features = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1], b = points[i];
    if (!Number.isFinite(a[2]) || !Number.isFinite(b[2])) continue;
    const scale = Math.cos(a[1] * Math.PI / 180);
    const dx = (b[0] - a[0]) * scale, dy = b[1] - a[1], length = Math.hypot(dx, dy);
    if (!length) continue;
    const nx = (-dy / length) * RIBBON_HALF_DEG / scale, ny = (dx / length) * RIBBON_HALF_DEG;
    const height = ((a[2] + b[2]) / 2) * exaggeration;
    features.push({ type: 'Feature', properties: { height, base: Math.max(0, height - RIBBON_DEPTH_M) }, geometry: { type: 'Polygon', coordinates: [[
      [a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny], [a[0] + nx, a[1] + ny],
    ]] } });
  }
  return features;
}
const GLIDE_MAX_JUMP_DEG = 0.5;

// Day chart and Night chart: the cartography follows the interface theme.
const PALETTES = {
  light: {
    background: '#d7e4ea', land: '#eef2ef', hungary: '#fbfcfa', graticule: '#9fb3bf', graticuleOpacity: .35,
    outline: '#a9b8c0', hungaryOutline: '#23637f', lake: '#9ac6da', lakeOpacity: 1, river: '#7fb3cb',
    edge: '#4f7f95', trail: '#3c7d98', trailOpacity: .38, selected: '#b97910',
    columnHigh: '#173f56', columnLow: '#3b87a5', alert: '#b4513a',
  },
  dark: {
    background: '#132a3a', land: '#1c3445', hungary: '#244658', graticule: '#3a5365', graticuleOpacity: .3,
    outline: '#526f80', hungaryOutline: '#8bb5c6', lake: '#507689', lakeOpacity: .6, river: '#587f91',
    edge: '#7ba6b7', trail: '#82b9cf', trailOpacity: .32, selected: '#e9bb68',
    columnHigh: '#dceff6', columnLow: '#7fbcd2', alert: '#e98266',
  },
};

function shortestTurn(from, to) { return ((to - from + 540) % 360) - 180; }

export class AirspaceMap {
  constructor(onSelect, theme = 'light') {
    this.onSelect = onSelect;
    this.markers = new Map();
    this.ghosts = new Map();
    this.loaded = false;
    this.scene = null;
    this.theme = PALETTES[theme] ? theme : 'light';
    this.is3d = false;
    this.glideMs = 0;
    this.glides = new Map();
    this.frameRequest = null;
    try {
      this.map = new maplibregl.Map({
        container: 'airspace-map', center: [19.3, 47.1], zoom: 6.1,
        minZoom: 5, maxZoom: 11, maxBounds: [[12, 42], [27, 53]], maxPitch: 60,
        renderWorldCopies: false, pitchWithRotate: false, dragRotate: false,
        style: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': PALETTES[this.theme].background } }] },
        attributionControl: false,
      });
      this.map.addControl(new maplibregl.AttributionControl({ compact: false, customAttribution: 'Natural Earth / public domain' }), 'bottom-right');
      this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
      // Pointer position for the weather readout (null when the pointer leaves the map).
      this.onPointer = null;
      this.map.on('mousemove', (event) => this.onPointer?.(event.lngLat));
      this.map.on('mouseout', () => this.onPointer?.(null));
      this.map.on('load', () => this.loadGeography());
      // Chase camera: a drag, zoom or rotation by the person ends following.
      this.following = false;
      this.onFollowEnd = null;
      for (const type of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart']) {
        this.map.on(type, (event) => { if (event.originalEvent && this.following) { this.following = false; this.onFollowEnd?.('user'); } });
      }
      const mark = () => { const c = this.map.getCenter(); document.getElementById('airspace-map').dataset.center = `${c.lng.toFixed(4)},${c.lat.toFixed(4)}`; };
      this.map.on('moveend', mark); mark();
      new ResizeObserver(() => this.map.resize()).observe(document.getElementById('map-viewport'));
    } catch {
      this.showError();
    }
  }

  showError() { document.getElementById('map-error').hidden = false; }

  async loadGeography() {
    try {
      const files = ['countries', 'lakes', 'rivers', 'cities'];
      const data = await Promise.all(files.map(async (name) => {
        const response = await fetch(`/map/${name}.geojson`);
        if (!response.ok) throw new Error('Map geography unavailable');
        return response.json();
      }));
      files.slice(0, 3).forEach((name, index) => this.map.addSource(name, { type: 'geojson', data: data[index] }));
      const graticule = [];
      for (let lon = 12; lon <= 27; lon += 1) graticule.push(line([[lon, 42], [lon, 53]]));
      for (let lat = 42; lat <= 53; lat += 1) graticule.push(line([[12, lat], [27, lat]]));
      this.map.addSource('graticule', { type: 'geojson', data: { type: 'FeatureCollection', features: graticule } });
      this.map.addLayer({ id: 'countries-fill', type: 'fill', source: 'countries' });
      this.map.addLayer({ id: 'graticule-lines', type: 'line', source: 'graticule', paint: { 'line-width': .65 } });
      this.map.addLayer({ id: 'countries-outline', type: 'line', source: 'countries', paint: { 'line-width': .8, 'line-opacity': .7 } });
      this.map.addLayer({ id: 'hungary-outline', type: 'line', source: 'countries', filter: ['==', ['get', 'code'], 'HUN'], paint: { 'line-width': 1.4 } });
      this.map.addLayer({ id: 'lake-water', type: 'fill', source: 'lakes' });
      this.map.addLayer({ id: 'river-water', type: 'line', source: 'rivers', paint: { 'line-width': 1.2, 'line-opacity': .75 } });
      this.map.addSource('observation-bounds', { type: 'geojson', data: empty() });
      this.map.addLayer({ id: 'observation-edge', type: 'line', source: 'observation-bounds', paint: { 'line-opacity': .5, 'line-width': .9, 'line-dasharray': [4, 5] } });
      this.map.addSource('traffic-density', { type: 'geojson', data: empty() });
      this.map.addLayer({ id: 'traffic-density', type: 'heatmap', source: 'traffic-density', layout: { visibility: 'none' }, paint: {
        'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 5, 6, 9, 18], 'heatmap-opacity': .7,
      } });
      this.map.addSource('flight-trails', { type: 'geojson', data: empty() });
      this.map.addLayer({ id: 'trails', type: 'line', source: 'flight-trails', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': 1 } });
      this.map.addSource('trail-segments', { type: 'geojson', data: empty() });
      this.map.addLayer({ id: 'trail-bands', type: 'line', source: 'trail-segments', filter: ['!=', ['get', 'band'], 'unknown'], layout: { 'line-cap': 'round', visibility: 'none' }, paint: { 'line-width': 1.3, 'line-opacity': .6 } });
      this.map.addLayer({ id: 'trail-unknown', type: 'line', source: 'trail-segments', filter: ['==', ['get', 'band'], 'unknown'], layout: { visibility: 'none' }, paint: { 'line-width': 1.2, 'line-opacity': .7, 'line-dasharray': [2, 2] } });
      this.map.addSource('selected-trail', { type: 'geojson', data: empty() });
      this.map.addLayer({ id: 'selected-trail-line', type: 'line', source: 'selected-trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': 2.4, 'line-opacity': .95 } });
      this.map.addSource('altitude-columns', { type: 'geojson', data: empty() });
      this.map.addLayer({
        id: 'altitude-columns', type: 'fill-extrusion', source: 'altitude-columns', layout: { visibility: 'none' },
        paint: { 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': .82 },
      });
      this.map.addSource('selected-ribbon', { type: 'geojson', data: empty() });
      this.map.addLayer({ id: 'selected-ribbon', type: 'fill-extrusion', source: 'selected-ribbon', paint: { 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-opacity': .85 } });
      this.map.addSource('evidence-overlay', { type: 'geojson', data: empty() });
      this.map.addLayer({ id: 'evidence-line', type: 'line', source: 'evidence-overlay', filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#e76624', 'line-width': ['match', ['get', 'kind'], 'segment', 4, 2.2], 'line-dasharray': ['match', ['get', 'kind'], 'projection', ['literal', [2, 2]], ['literal', [1, 0]]] } });
      this.map.addLayer({ id: 'evidence-points', type: 'circle', source: 'evidence-overlay', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': ['match', ['get', 'kind'], 'focus', 16, 6], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#e76624', 'circle-stroke-width': 2.2 } });
      const labelCodes = new Set(['HUN', 'AUT', 'SVK', 'ROU', 'SRB', 'HRV', 'SVN', 'UKR']);
      for (const feature of data[0].features) {
        const p = feature.properties;
        if (!labelCodes.has(p.code) || !Number.isFinite(p.label_lon) || !Number.isFinite(p.label_lat)) continue;
        const element = document.createElement('span');
        element.className = `country-label${p.code === 'HUN' ? ' is-hungary' : ''}`;
        element.textContent = p.name;
        new maplibregl.Marker({ element, offset: COUNTRY_LABEL_OFFSET[p.code] ?? [0, 0] }).setLngLat([p.label_lon, p.label_lat]).addTo(this.map);
      }
      for (const feature of data[3].features) {
        const element = document.createElement('span');
        element.className = 'city-label';
        element.textContent = feature.properties.name;
        const left = CITY_LABEL_LEFT.has(feature.properties.name);
        if (left) element.classList.add('is-left');
        new maplibregl.Marker({ element, anchor: left ? 'right' : 'left', offset: [left ? -5 : 5, 0] }).setLngLat(feature.geometry.coordinates).addTo(this.map);
      }
      this.addWeatherLayers();
      if (this.modelHandle && !this.map.getLayer('aircraft-3d')) this.map.addLayer(this.modelHandle.layer);
      this.applyPalette();
      this.loaded = true;
      this.arrive();
      if (this.scene) this.update(...this.scene);
    } catch {
      this.showError();
    }
  }

  applyPalette() {
    const c = PALETTES[this.theme];
    const set = (layer, property, value) => { if (this.map.getLayer(layer)) this.map.setPaintProperty(layer, property, value); };
    set('background', 'background-color', c.background);
    set('countries-fill', 'fill-color', ['case', ['==', ['get', 'code'], 'HUN'], c.hungary, c.land]);
    set('graticule-lines', 'line-color', c.graticule);
    set('graticule-lines', 'line-opacity', c.graticuleOpacity);
    set('countries-outline', 'line-color', c.outline);
    set('hungary-outline', 'line-color', c.hungaryOutline);
    set('lake-water', 'fill-color', c.lake);
    set('lake-water', 'fill-opacity', c.lakeOpacity);
    set('river-water', 'line-color', c.river);
    set('observation-edge', 'line-color', c.edge);
    set('trails', 'line-color', c.trail);
    set('selected-trail-line', 'line-color', c.selected);
    const ramp = BAND_COLOURS[this.theme];
    set('trail-bands', 'line-color', ['match', ['get', 'band'], ...ALTITUDE_BANDS.flatMap((band, i) => [band, ramp[i]]), ramp[0]]);
    set('trail-unknown', 'line-color', UNKNOWN_COLOUR[this.theme]);
    // Density: one hue from transparent to the theme's strongest column tone.
    set('traffic-density', 'heatmap-color', ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0,0,0,0)', .25, c.columnLow + '55', .6, c.columnLow, 1, c.columnHigh]);
    set('selected-ribbon', 'fill-extrusion-color', c.selected);
    set('altitude-columns', 'fill-extrusion-color', ['match', ['get', 'band'], 'selected', c.selected, 'alert', c.alert, 'high', c.columnHigh, c.columnLow]);
    this.setTrailOpacity();
  }

  setTrailOpacity() {
    if (!this.map.getLayer('trails')) return;
    const compact = window.matchMedia('(max-width: 780px)').matches;
    this.map.setPaintProperty('trails', 'line-opacity', compact ? .12 : PALETTES[this.theme].trailOpacity);
  }

  /** Switch cartography; resolves once the new palette has been drawn (or soon after). */
  setTheme(theme) {
    this.theme = PALETTES[theme] ? theme : 'light';
    if (!this.map) return Promise.resolve();
    this.applyPalette();
    if (this.loaded && this.map.getPaintProperty('weather-temperature', 'raster-opacity') > 0) this.map.setPaintProperty('weather-temperature', 'raster-opacity', this.theme === 'dark' ? .55 : .68);
    return new Promise((resolve) => { this.map.once('render', resolve); window.setTimeout(resolve, 160); });
  }

  camera() {
    const bbox = this.scene?.[3] ?? DEFAULT_BBOX;
    // Keep the observation box clear of the weather card on wider screens.
    const card = document.getElementById('weather-card');
    const right = card && window.innerWidth > 560 ? Math.min(card.offsetWidth + 24, this.map.getContainer().clientWidth * .4) : 30;
    return this.map.cameraForBounds([[bbox.lomin - .35, bbox.lamin - .25], [bbox.lomax + .35, bbox.lamax + .25]], { padding: { top: 110, bottom: 110, left: 30, right } });
  }

  // The one arrival: the camera settles from an oblique approach onto the chart.
  arrive() {
    const target = this.camera();
    if (!target) return;
    if (reducedMotion) { this.map.jumpTo({ ...target, pitch: 0, bearing: 0 }); return; }
    this.map.jumpTo({ ...target, zoom: target.zoom - .7, pitch: 48, bearing: -18 });
    this.map.easeTo({ ...target, pitch: 0, bearing: 0, duration: 2200, easing: (t) => 1 - Math.pow(1 - t, 4) });
  }

  // ---- weather: image layers under trails and aircraft -------------------------------
  addWeatherLayers() {
    const blank = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const corners = [[11, 53.5], [28, 53.5], [28, 41.5], [11, 41.5]];
    const fade = { duration: reducedMotion ? 0 : 450, delay: 0 };
    for (const id of ['weather-temperature', 'weather-clouds-a', 'weather-clouds-b']) {
      this.map.addSource(id, { type: 'image', url: blank, coordinates: corners });
      this.map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': 0, 'raster-opacity-transition': fade, 'raster-fade-duration': 0 } }, 'graticule-lines'); // under borders, water, labels
    }
    this.cloudFront = 'weather-clouds-a';
  }

  async weatherImage(id, canvas, box) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const url = URL.createObjectURL(blob);
    const image = new Image(); image.src = url;
    try { await image.decode(); } catch { /* the map loads it anyway */ }
    this.map.getSource(id).updateImage({ url, coordinates: [[box.west, box.north], [box.east, box.north], [box.east, box.south], [box.west, box.south]] });
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /** Show a cloud canvas (null hides); consecutive images crossfade. */
  async showClouds(canvas, box) {
    if (!this.loaded) return;
    if (!canvas) { ['weather-clouds-a', 'weather-clouds-b'].forEach((id) => this.map.setPaintProperty(id, 'raster-opacity', 0)); return; }
    const back = this.cloudFront === 'weather-clouds-a' ? 'weather-clouds-b' : 'weather-clouds-a';
    await this.weatherImage(back, canvas, box);
    this.map.setPaintProperty(back, 'raster-opacity', 1);
    this.map.setPaintProperty(this.cloudFront, 'raster-opacity', 0);
    this.cloudFront = back;
  }

  async showTemperature(canvas, box) {
    if (!this.loaded) return;
    if (!canvas) { this.map.setPaintProperty('weather-temperature', 'raster-opacity', 0); return; }
    await this.weatherImage('weather-temperature', canvas, box);
    this.map.setPaintProperty('weather-temperature', 'raster-opacity', this.theme === 'dark' ? .55 : .68);
  }

  resize() { if (this.map) window.requestAnimationFrame(() => this.map.resize()); }

  fitRegion(animate = true) {
    if (!this.map) return;
    const target = this.camera();
    if (!target) return;
    const view = this.is3d ? { pitch: 52, bearing: -14 } : { pitch: 0, bearing: 0 };
    this.map.easeTo({ ...target, ...view, duration: animate && !reducedMotion ? 500 : 0 });
  }

  set3D(on) {
    this.is3d = on;
    document.getElementById('map-viewport').classList.toggle('is-3d', on);
    if (!this.map) return;
    this.enableFreeCamera(on);
    if (this.map.getLayer('altitude-columns')) this.map.setLayoutProperty('altitude-columns', 'visibility', on ? 'visible' : 'none');
    if (this.scene) this.update(...this.scene);
    this.syncModel();
    this.map.easeTo({ pitch: on ? 52 : 0, bearing: on ? -14 : 0, duration: reducedMotion ? 0 : 600 });
  }

  /** Causal traffic density heatmap under the trails; null hides it. */
  showDensity(collection) {
    const element = document.getElementById('airspace-map');
    element.dataset.density = String(collection?.features.length ?? 0);
    if (!this.loaded || (collection && collection === this.densityShown)) return;
    this.densityShown = collection;
    this.map.getSource('traffic-density').setData(collection ?? empty());
    // Scale intensity with the sample count so a long recording does not saturate the map.
    const k = Math.min(1, 10 / Math.sqrt(Math.max(1, collection?.features.length ?? 1)));
    this.map.setPaintProperty('traffic-density', 'heatmap-intensity', ['interpolate', ['linear'], ['zoom'], 5, k * .6, 9, k * 2]);
    this.map.setLayoutProperty('traffic-density', 'visibility', collection ? 'visible' : 'none');
  }

  /** Altitude-coloured trails (and the selected ribbon in 3D view) instead of plain trails. */
  setAltitudeColours(on) {
    this.altColours = on;
    if (this.scene) this.update(...this.scene);
  }

  /** Free rotation and pitch with mouse and touch while the tilted view is on. */
  enableFreeCamera(on) {
    if (on) { this.map.dragRotate.enable(); this.map.touchPitch.enable(); this.map.touchZoomRotate.enableRotation(); }
    else { this.map.dragRotate.disable(); this.map.touchPitch.disable(); this.map.touchZoomRotate.disableRotation(); }
  }

  /**
   * Chase camera: centre on the aircraft each frame (heading-up and pitched in 3D view).
   * follow(null) stops without calling onFollowEnd.
   */
  follow(plane) {
    if (!this.map) return;
    if (!plane) { this.following = false; return; }
    this.following = true;
    const target = { center: [plane.longitude, plane.latitude], zoom: 8.5 };
    if (this.is3d) Object.assign(target, { pitch: 60, bearing: Number.isFinite(plane.true_track) ? plane.true_track : this.map.getBearing() });
    const duration = reducedMotion ? 0 : Math.max(400, this.glideMs || 0);
    document.getElementById('airspace-map').dataset.followDuration = String(duration);
    if (reducedMotion) this.map.jumpTo(target);
    else this.map.easeTo({ ...target, duration, easing: (t) => t });
  }

  /** The lazily loaded 3D aircraft layer (model3d.js); shown only in 3D mode. */
  setModelLayer(handle) {
    this.modelHandle = handle;
    if (this.loaded && !this.map.getLayer('aircraft-3d')) this.map.addLayer(handle.layer);
    this.syncModel();
  }

  setModel(pose) { this.modelPose = pose; this.syncModel(); }

  syncModel() {
    const element = document.getElementById('airspace-map');
    const visible = Boolean(this.modelHandle && this.is3d && this.modelPose);
    if (this.modelHandle) { if (visible) this.modelHandle.show(this.modelPose); else this.modelHandle.hide(); }
    element.dataset.model3d = visible ? 'shown' : 'hidden';
  }

  /** Draws an alert's evidence (points, projection, descent segment) over the map. */
  showEvidence(collection) {
    this.clearEvidence();
    if (!this.loaded) return;
    this.map.getSource('evidence-overlay').setData(collection);
    document.getElementById('airspace-map').dataset.evidence = String(collection.features.length);
    const labelled = collection.features.find((feature) => feature.properties.label);
    if (labelled) {
      const element = document.createElement('span');
      element.className = 'evidence-label';
      element.textContent = labelled.properties.label;
      this.evidenceLabel = new maplibregl.Marker({ element, anchor: 'left', offset: [10, 0] }).setLngLat(labelled.geometry.coordinates).addTo(this.map);
    }
  }

  clearEvidence() {
    this.evidenceLabel?.remove(); this.evidenceLabel = null;
    if (this.loaded) this.map.getSource('evidence-overlay').setData(empty());
    document.getElementById('airspace-map').dataset.evidence = '0';
  }

  flyToAircraft(lon, lat) {
    if (!this.map) return;
    const target = { center: [lon, lat], zoom: Math.max(this.map.getZoom(), 7.6) };
    if (reducedMotion) this.map.jumpTo(target); else this.map.easeTo({ ...target, duration: 900 });
  }

  /** Ask the next update to glide aircraft to their new positions over `ms`. */
  glideNext(ms) { this.glideMs = reducedMotion ? 0 : ms; }

  runGlides() {
    if (this.frameRequest) return;
    const step = (now) => {
      for (const [id, glide] of this.glides) {
        const marker = this.markers.get(id);
        if (!marker) { this.glides.delete(id); continue; }
        const t = Math.min(1, (now - glide.start) / glide.duration);
        const k = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        marker.setLngLat([glide.from[0] + (glide.to[0] - glide.from[0]) * k, glide.from[1] + (glide.to[1] - glide.from[1]) * k]);
        marker.setRotation(glide.fromRotation + glide.turn * k);
        if (t >= 1) this.glides.delete(id);
      }
      this.frameRequest = this.glides.size ? window.requestAnimationFrame(step) : null;
    };
    this.frameRequest = window.requestAnimationFrame(step);
  }

  columns(aircraft, selectedId, flagged) {
    const features = [];
    for (const plane of aircraft) {
      // Missing altitude gets no column: an absent value is never drawn as zero height.
      if (!Number.isFinite(plane.baro_altitude) || plane.baro_altitude <= 0) continue;
      const [dx, dy] = COLUMN_HALF;
      const { longitude: x, latitude: y } = plane;
      const band = plane.icao24 === selectedId ? 'selected' : flagged.has(plane.icao24) ? 'alert' : plane.baro_altitude >= 9000 ? 'high' : 'low';
      features.push({
        type: 'Feature', properties: { band, height: plane.baro_altitude * ALTITUDE_EXAGGERATION },
        geometry: { type: 'Polygon', coordinates: [[[x - dx, y - dy], [x + dx, y - dy], [x + dx, y + dy], [x - dx, y + dy], [x - dx, y - dy]]] },
      });
    }
    return { type: 'FeatureCollection', features };
  }

  update(aircraft, trails, selectedId, bbox, airports = [], flagged = new Map(), ghosts = []) {
    this.scene = [aircraft, trails, selectedId, bbox, airports, flagged, ghosts];
    if (!this.loaded) return;
    const glideMs = this.glideMs;
    this.glideMs = 0;
    const now = performance.now();
    const visible = new Set(aircraft.map((plane) => plane.icao24));
    for (const [id, marker] of this.markers) {
      if (!visible.has(id)) { marker.remove(); this.markers.delete(id); this.glides.delete(id); }
    }
    for (const plane of aircraft) {
      let marker = this.markers.get(plane.icao24);
      const rotation = plane.true_track === null ? 0 : plane.true_track;
      if (!marker) {
        const element = document.createElement('button');
        element.type = 'button';
        element.addEventListener('click', (event) => { event.stopPropagation(); this.onSelect(plane.icao24); });
        marker = new maplibregl.Marker({ element, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([plane.longitude, plane.latitude]).setRotation(rotation).addTo(this.map);
        this.markers.set(plane.icao24, marker);
      }
      const element = marker.getElement();
      element.className = `maplibregl-marker aircraft-marker${plane.baro_altitude === null ? ' altitude-unknown' : plane.baro_altitude < 9000 ? ' low' : ''}${plane.position_stale ? ' stale' : ''}${plane.icao24 === selectedId ? ' is-selected' : ''}${flagged.has(plane.icao24) ? ` has-alert alert-${flagged.get(plane.icao24)}` : ''}`;
      const symbol = plane.true_track === null ? unknownTrackIcon : planeIcon;
      if (element.dataset.symbol !== symbol) { element.innerHTML = symbol; element.dataset.symbol = symbol; }
      element.setAttribute('aria-label', `Select ${plane.callsign || plane.icao24}`);
      element.setAttribute('aria-pressed', String(plane.icao24 === selectedId));
      element.title = `${plane.callsign || plane.icao24}${plane.baro_altitude === null ? ' — altitude unavailable' : ''}${plane.position_stale ? ' — stale position' : ''}${flagged.has(plane.icao24) ? ' — active alert' : ''}`;
      const from = marker.getLngLat();
      const to = [plane.longitude, plane.latitude];
      const jump = Math.hypot(to[0] - from.lng, to[1] - from.lat);
      if (glideMs > 0 && jump > 0 && jump < GLIDE_MAX_JUMP_DEG) {
        // Motion between recorded frames is display interpolation only; values shown stay recorded.
        const fromRotation = marker.getRotation();
        this.glides.set(plane.icao24, { from: [from.lng, from.lat], to, fromRotation, turn: shortestTurn(fromRotation, rotation), start: now, duration: glideMs });
      } else {
        this.glides.delete(plane.icao24);
        marker.setLngLat(to);
        marker.setRotation(rotation);
      }
    }
    if (this.glides.size) this.runGlides();
    const ghostIds = new Set(ghosts.map((ghost) => ghost.icao24));
    for (const [id, marker] of this.ghosts) {
      if (!ghostIds.has(id)) { marker.remove(); this.ghosts.delete(id); }
    }
    for (const ghost of ghosts) {
      let marker = this.ghosts.get(ghost.icao24);
      if (!marker) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'maplibregl-marker signal-ghost';
        element.setAttribute('aria-label', `Last known position of ${ghost.icao24}, contact lost`);
        element.title = `${ghost.icao24} — last known position, no fresh contact`;
        element.addEventListener('click', (event) => { event.stopPropagation(); this.onSelect(ghost.icao24); });
        marker = new maplibregl.Marker({ element }).setLngLat([ghost.longitude, ghost.latitude]).addTo(this.map);
        this.ghosts.set(ghost.icao24, marker);
      }
      marker.setLngLat([ghost.longitude, ghost.latitude]);
    }
    const allTrails = [], selected = [];
    for (const [id, coordinates] of trails) {
      if (coordinates.length < 2 || !visible.has(id)) continue;
      const feature = line(coordinates, { icao24: id });
      (id === selectedId ? selected : allTrails).push(feature);
    }
    this.setTrailOpacity();
    const element = document.getElementById('airspace-map');
    const visibleTrails = new Map([...trails].filter(([id]) => visible.has(id)));
    const segments = this.altColours ? trailSegments(visibleTrails) : empty();
    const ribbonParts = this.altColours && this.is3d && trails.has(selectedId) ? ribbon(trails.get(selectedId), ALTITUDE_EXAGGERATION) : [];
    for (const id of ['trail-bands', 'trail-unknown']) this.map.setLayoutProperty(id, 'visibility', this.altColours ? 'visible' : 'none');
    this.map.setLayoutProperty('trails', 'visibility', this.altColours ? 'none' : 'visible');
    this.map.getSource('trail-segments').setData(segments);
    this.map.getSource('selected-ribbon').setData({ type: 'FeatureCollection', features: ribbonParts });
    element.dataset.trailBands = [...new Set(segments.features.map((feature) => feature.properties.band))].sort().join(',');
    element.dataset.ribbon = ribbonParts.length ? `${ribbonParts.length}:${Math.min(...ribbonParts.map((part) => part.properties.height))}` : '0';
    this.map.getSource('flight-trails').setData({ type: 'FeatureCollection', features: allTrails });
    this.map.getSource('selected-trail').setData({ type: 'FeatureCollection', features: selected });
    this.map.getSource('altitude-columns').setData(this.is3d ? this.columns(aircraft, selectedId, flagged) : empty());
    this.map.getSource('observation-bounds').setData({ type: 'FeatureCollection', features: [line([[bbox.lomin, bbox.lamin], [bbox.lomax, bbox.lamin], [bbox.lomax, bbox.lamax], [bbox.lomin, bbox.lamax], [bbox.lomin, bbox.lamin]])] });
    if (!this.airportsAdded) {
      airports.forEach((airport) => {
        const element = document.createElement('span');
        element.className = 'airport-label';
        element.innerHTML = icon('airport');
        element.append(document.createTextNode(airport.icao));
        new maplibregl.Marker({ element, anchor: 'left', offset: [5, 0] }).setLngLat([airport.longitude, airport.latitude]).addTo(this.map);
      });
      this.airportsAdded = true;
    }
    document.getElementById('airspace-map').dataset.ready = 'true';
  }
}
