import { test, expect } from '@playwright/test';
import { readLink, frameIndexForTime } from '../src/link.js';
import { createDensityCache } from '../src/density.js';
import { trafficSeries, sampleSeries } from '../src/traffic.js';

// Pure module checks; they run in Node without a browser page.
const frame = (time, n = 1) => ({ time, aircraft: Array.from({ length: n }, (_, i) => ({ icao24: `a0000${i}`, longitude: 19, latitude: 47, baro_altitude: 1000 })) });

test('link: names inherited from Object.prototype are not switches', () => {
  expect(readLink('?f=toString,constructor,density')).toEqual({ features: 'density' });
  expect(readLink('?f=__proto__')).toEqual({});
});

test('link: a time outside the recording opens nothing', () => {
  const frames = [frame(100), frame(115), frame(130)];
  expect(frameIndexForTime(frames, 99)).toBeNull();
  expect(frameIndexForTime(frames, 100)).toBe(0);
  expect(frameIndexForTime(frames, 129)).toBe(1);
  expect(frameIndexForTime(frames, 130)).toBe(2);
  expect(frameIndexForTime(frames, 131)).toBeNull();
  expect(frameIndexForTime([], 100)).toBeNull();
});

test('traffic table samples every 5 minutes of UTC time, whatever the poll interval', () => {
  const series = trafficSeries([0, 60, 120, 180, 240, 300, 360, 600, 650].map((t) => frame(1800000000 + t)), 8);
  expect(sampleSeries(series, 300).map((point) => point.t - 1800000000)).toEqual([0, 300, 600, 650]);
});

test('density cache returns the same collection while nothing visible changes', () => {
  const dataset = { frames: [frame(0), frame(15), frame(30), frame(60), frame(75)] };
  const density = createDensityCache();
  const first = density(dataset, 0);
  expect(density(dataset, 0)).toBe(first);
  expect(density(dataset, 2)).toBe(first); // same minute: no new sample
  const later = density(dataset, 4);
  expect(later.features).toHaveLength(2);
  expect(density(dataset, 1).features).toHaveLength(1); // back in time: nothing later shown
});
