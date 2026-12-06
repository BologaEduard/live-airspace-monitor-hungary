// Shareable link: dataset, frame time, selected aircraft and switches in the query string;
// the view stays in the hash. Anything malformed is dropped, never guessed.
import { FEATURES } from './features.js';

/** Parses `?d=&t=&a=&f=`; `datasets` are the ids that exist (plus 'live' when it is offered). */
export function readLink(search, datasets = []) {
  const params = new URLSearchParams(search);
  const link = {};
  const d = params.get('d');
  if (d !== null && datasets.map(String).includes(d)) link.dataset = d;
  const t = params.get('t');
  if (t !== null && /^\d{1,12}$/.test(t)) link.time = Number(t);
  const a = params.get('a');
  if (a !== null && /^[0-9a-f]{6}$/.test(a)) link.aircraft = a;
  const f = params.get('f');
  if (f !== null) {
    const valid = f.split(',').filter((part) => (part.replace(/^-/, '') in FEATURES));
    if (valid.length) link.features = valid.join(',');
  }
  return link;
}

/** Query string for the current state; time is left out in live mode (the link opens live). */
export function writeLink({ dataset, time, aircraft, features, live }) {
  const params = new URLSearchParams();
  if (dataset !== undefined && dataset !== null) params.set('d', String(dataset));
  if (!live && Number.isFinite(time)) params.set('t', String(time));
  if (aircraft) params.set('a', aircraft);
  if (features) params.set('f', features);
  const text = params.toString();
  return text ? `?${text}` : '';
}
