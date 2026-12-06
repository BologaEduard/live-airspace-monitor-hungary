// Optional weather context, matched to the map time. Nothing is requested until a layer is on.
//   Clouds: Meteosat IR 10.8 µm images from the EUMETView WMS (EUMETSAT), every 15 minutes.
//   Temperature: Open-Meteo 2 m temperature on a 1° grid (bilinear), 15-minute values.
// Both use the latest 15-minute slot that was complete at the map time (causal, like alerts).

export const SLOT_SECONDS = 900;
const WMS = 'https://view.eumetsat.int/geoserver/ows';
const CLOUD_LAYER = 'msg_fes:ir108';
// Area covered by the weather images (wider than the observation box, inside the map bounds).
export const EXTENT = { west: 11, east: 28, south: 41.5, north: 53.5 };
// Covers the map's maxBounds so the heat map never shows an edge; 1° keeps it to 192 points.
const GRID = { west: 12, east: 27, south: 42, north: 53, step: 1 };
const CLOUD_WIDTH = 1024;
const CACHE_LIMIT = 24;
// Diverging ramp for °C (ColorBrewer RdYlBu stops), drawn in 2 °C bands so a colour reads as a
// range; values outside are clamped, missing values stay transparent.
export const RAMP = [[-15, [49, 54, 149]], [-8, [69, 117, 180]], [-3, [116, 173, 209]], [0, [224, 243, 248]], [4, [254, 224, 144]], [10, [253, 174, 97]], [17, [244, 109, 67]], [25, [215, 48, 39]]];
export const BAND = 2;

const R = 6378137;
const mercX = (lon) => (lon * Math.PI / 180) * R;
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI / 180) / 2)) * R;
const latFromMercY = (y) => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI;
const iso = (seconds) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
const hhmm = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 16);

/** Satellite: a scan labelled T is complete about 15 min later, so show the slot ending before t. */
export function cloudSlot(t) { return Math.floor((t - SLOT_SECONDS) / SLOT_SECONDS) * SLOT_SECONDS; }
/** Model temperature is valid at its time stamp: show the latest slot not after t. */
export function temperatureSlot(t) { return Math.floor(t / SLOT_SECONDS) * SLOT_SECONDS; }

export function cloudUrl(slot) {
  const [x0, y0, x1, y1] = [mercX(EXTENT.west), mercY(EXTENT.south), mercX(EXTENT.east), mercY(EXTENT.north)];
  const height = Math.round(CLOUD_WIDTH * (y1 - y0) / (x1 - x0));
  const params = new URLSearchParams({
    service: 'WMS', request: 'GetMap', version: '1.3.0', layers: CLOUD_LAYER, styles: '', format: 'image/jpeg',
    crs: 'EPSG:3857', bbox: [x0, y0, x1, y1].map((v) => v.toFixed(0)).join(','), width: String(CLOUD_WIDTH), height: String(height), time: iso(slot),
  });
  return `${WMS}?${params}`;
}

export function gridPoints() {
  const points = [];
  for (let lat = GRID.south; lat <= GRID.north + 1e-9; lat += GRID.step) {
    for (let lon = GRID.west; lon <= GRID.east + 1e-9; lon += GRID.step) points.push([+lat.toFixed(2), +lon.toFixed(2)]);
  }
  return points;
}

export function temperatureUrl(dayStart, now = Date.now() / 1000) {
  const points = gridPoints();
  const day = iso(dayStart).slice(0, 10);
  // Archived model runs for past days; the forecast service for today and yesterday.
  const host = dayStart < now - 2 * 86400 ? 'https://historical-forecast-api.open-meteo.com' : 'https://api.open-meteo.com';
  const params = new URLSearchParams({
    latitude: points.map((p) => p[0]).join(','), longitude: points.map((p) => p[1]).join(','),
    minutely_15: 'temperature_2m', hourly: 'temperature_2m', start_date: day, end_date: day, timezone: 'GMT',
  });
  return `${host}/v1/forecast?${params}`;
}

export function rampColor(value) {
  if (value <= RAMP[0][0]) return RAMP[0][1];
  for (let i = 1; i < RAMP.length; i += 1) {
    const [v1, c1] = RAMP[i];
    if (value <= v1) {
      const [v0, c0] = RAMP[i - 1];
      const k = (value - v0) / (v1 - v0);
      return c0.map((c, j) => Math.round(c + (c1[j] - c) * k));
    }
  }
  return RAMP.at(-1)[1];
}

/** Values per grid point for one slot: 15-minute series, else the hourly value, else null. */
export function slotValues(series, slot, dayStart) {
  const quarter = Math.round((slot - dayStart) / SLOT_SECONDS);
  return series.map((point) => {
    const fine = point.minutely_15?.temperature_2m?.[quarter];
    if (Number.isFinite(fine)) return fine;
    const hourly = point.hourly?.temperature_2m?.[Math.floor(quarter / 4)];
    return Number.isFinite(hourly) ? hourly : null;
  });
}

function bilinear(values, lon, lat) {
  const cols = Math.round((GRID.east - GRID.west) / GRID.step) + 1;
  const rows = Math.round((GRID.north - GRID.south) / GRID.step) + 1;
  const fx = (lon - GRID.west) / GRID.step, fy = (lat - GRID.south) / GRID.step;
  if (fx < 0 || fy < 0 || fx > cols - 1 || fy > rows - 1) return null;
  const x0 = Math.min(cols - 2, Math.floor(fx)), y0 = Math.min(rows - 2, Math.floor(fy));
  const tx = fx - x0, ty = fy - y0;
  const at = (x, y) => values[y * cols + x];
  const corners = [at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)];
  if (corners.some((v) => v === null)) return null; // never invent a value next to a gap
  return corners[0] * (1 - tx) * (1 - ty) + corners[1] * tx * (1 - ty) + corners[2] * (1 - tx) * ty + corners[3] * tx * ty;
}

/** Temperature at a point from the grid values, or null outside the grid or next to a gap. */
export function temperatureAt(values, lon, lat) { return values ? bilinear(values, lon, lat) : null; }

function temperatureCanvas(values) {
  const width = 900, x0 = mercX(GRID.west), x1 = mercX(GRID.east), y0 = mercY(GRID.south), y1 = mercY(GRID.north);
  const height = Math.round(width * (y1 - y0) / (x1 - x0));
  const band = new Float32Array(width * height).fill(NaN);
  for (let row = 0; row < height; row += 1) {
    const lat = latFromMercY(y1 - (row + .5) / height * (y1 - y0)); // rows evenly spaced in Mercator
    for (let col = 0; col < width; col += 1) {
      const value = bilinear(values, GRID.west + (col + .5) / width * (GRID.east - GRID.west), lat);
      if (value !== null) band[row * width + col] = Math.floor(value / BAND);
    }
  }
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  for (let i = 0; i < band.length; i += 1) {
    const b = band[i];
    if (Number.isNaN(b)) continue;
    let [r, g, bl] = rampColor(b * BAND + BAND / 2);
    // Isotherm where the band changes; the 0 °C line is drawn stronger.
    const neighbours = [(i + 1) % width ? band[i + 1] : NaN, i + width < band.length ? band[i + width] : NaN]
      .filter((n) => !Number.isNaN(n) && n !== b);
    if (neighbours.length) {
      const freezing = neighbours.some((n) => Math.min(n, b) === -1 && Math.max(n, b) === 0);
      const k = freezing ? .4 : .7;
      [r, g, bl] = [r * k, g * k, bl * k];
    }
    const index = i * 4;
    image.data[index] = r; image.data[index + 1] = g; image.data[index + 2] = bl; image.data[index + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/** IR brightness to cloud opacity: cold (bright) tops opaque, warm (dark) ground transparent. */
function cloudMask(bitmap) {
  const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const alpha = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let i = 0; i < alpha.length; i += 1) {
    const k = Math.max(0, Math.min(1, (pixels[i * 4] - 120) / 115));
    alpha[i] = k * k * (3 - 2 * k) * 255; // smoothstep: soft edges instead of a hard threshold
  }
  return { width: canvas.width, height: canvas.height, alpha };
}

function tintedClouds(mask, theme) {
  const canvas = document.createElement('canvas'); canvas.width = mask.width; canvas.height = mask.height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(mask.width, mask.height);
  // White clouds on the night chart; slate clouds on the pale day chart, where white would vanish.
  const [r, g, b, gain] = theme === 'dark' ? [255, 255, 255, .46] : [74, 96, 114, .55];
  for (let i = 0; i < mask.alpha.length; i += 1) {
    const index = i * 4;
    image.data[index] = r; image.data[index + 1] = g; image.data[index + 2] = b; image.data[index + 3] = mask.alpha[i] * gain;
  }
  context.putImageData(image, 0, 0);
  // The satellite pixels (~4-5 km here) look blocky when magnified; a light blur keeps the shapes.
  const smooth = document.createElement('canvas'); smooth.width = mask.width; smooth.height = mask.height;
  const soft = smooth.getContext('2d');
  soft.filter = 'blur(3px)';
  soft.drawImage(canvas, 0, 0);
  return smooth;
}

function remember(cache, key, value) {
  cache.set(key, value);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return value;
}

export class WeatherLayers {
  /** @param {{showClouds: Function, showTemperature: Function}} target  @param {Function} onStatus */
  constructor(target, onStatus, theme = 'light', fetcher = (url) => fetch(url)) {
    this.target = target;
    this.onStatus = onStatus;
    this.theme = theme;
    this.fetch = fetcher;
    this.enabled = { clouds: false, temperature: false };
    this.masks = new Map();
    this.days = new Map();
    this.time = null;
    this.shown = { clouds: null, temperature: null };
    this.values = null; // temperature grid currently on the map, for point readouts
    this.range = null;
  }

  /** Model 2 m temperature at a point for the slot on the map, or null. */
  temperatureAt(lon, lat) { return this.enabled.temperature ? temperatureAt(this.values, lon, lat) : null; }

  setEnabled(layer, on) {
    this.enabled[layer] = on;
    this.shown[layer] = null;
    if (!on) {
      (layer === 'clouds' ? this.target.showClouds : this.target.showTemperature)(null);
      if (layer === 'temperature') { this.values = null; this.range = null; }
      this.onStatus(layer, 'off', 'Off');
    } else if (this.time !== null) this.sync(this.time);
  }

  setTheme(theme) {
    this.theme = theme;
    this.shown.clouds = null;
    if (this.time !== null) this.sync(this.time);
  }

  sync(time) {
    this.time = time;
    if (this.enabled.clouds) this.syncClouds(cloudSlot(time));
    if (this.enabled.temperature) this.syncTemperature(temperatureSlot(time));
  }

  /** Warm the cache for the next slot during playback. */
  prefetch(time) {
    if (this.enabled.clouds) this.cloudMaskFor(cloudSlot(time)).catch(() => {});
    if (this.enabled.temperature) this.dayFor(Math.floor(temperatureSlot(time) / 86400) * 86400).catch(() => {});
  }

  cloudMaskFor(slot) {
    if (!this.masks.has(slot)) {
      const task = this.fetch(cloudUrl(slot)).then((response) => {
        if (!response.ok) throw new Error(`Satellite image ${response.status}`);
        return response.blob();
      }).then((blob) => createImageBitmap(blob)).then(cloudMask);
      task.catch(() => this.masks.delete(slot));
      remember(this.masks, slot, task);
    }
    return this.masks.get(slot);
  }

  dayFor(dayStart) {
    if (!this.days.has(dayStart)) {
      const task = this.fetch(temperatureUrl(dayStart)).then((response) => {
        if (!response.ok) throw new Error(`Temperature ${response.status}`);
        return response.json();
      }).then((body) => (Array.isArray(body) ? body : [body]));
      task.catch(() => this.days.delete(dayStart));
      remember(this.days, dayStart, task);
    }
    return this.days.get(dayStart);
  }

  async syncClouds(slot) {
    const key = `${slot}:${this.theme}`;
    if (this.shown.clouds === key) return;
    this.shown.clouds = key;
    this.onStatus('clouds', 'loading', `Loading ${hhmm(slot)} UTC`);
    try {
      const mask = await this.cloudMaskFor(slot);
      if (this.shown.clouds !== key || !this.enabled.clouds) return; // a newer slot took over
      this.target.showClouds(tintedClouds(mask, this.theme), EXTENT);
      this.onStatus('clouds', 'ready', `Meteosat ${hhmm(slot)} UTC`);
    } catch {
      if (this.shown.clouds !== key) return; // keep the key: retry on the next slot or re-toggle, not every frame
      this.target.showClouds(null);
      this.onStatus('clouds', 'error', `Unavailable for ${hhmm(slot)} UTC`);
    }
  }

  async syncTemperature(slot) {
    if (this.shown.temperature === slot) return;
    this.shown.temperature = slot;
    this.onStatus('temperature', 'loading', `Loading ${hhmm(slot)} UTC`);
    const dayStart = Math.floor(slot / 86400) * 86400;
    try {
      const series = await this.dayFor(dayStart);
      if (this.shown.temperature !== slot || !this.enabled.temperature) return;
      const values = slotValues(series, slot, dayStart);
      if (values.every((value) => value === null)) throw new Error('No values for this slot');
      this.target.showTemperature(temperatureCanvas(values), GRID);
      const known = values.filter((value) => value !== null);
      this.values = values; this.range = [Math.min(...known), Math.max(...known)];
      this.onStatus('temperature', 'ready', `Model ${hhmm(slot)} UTC`);
    } catch {
      if (this.shown.temperature !== slot) return;
      this.target.showTemperature(null);
      this.values = null; this.range = null;
      this.onStatus('temperature', 'error', `Unavailable for ${hhmm(slot)} UTC`);
    }
  }
}
