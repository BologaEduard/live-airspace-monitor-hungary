// Optional map features: one place for every on/off switch, its default and its listeners.
export const FEATURES = { profile: true, model3d: false, altcolour: false, density: false };

const values = { ...FEATURES };
const listeners = [];

export const features = {
  get(name) { return Boolean(values[name]); },
  set(name, on) {
    if (!Object.hasOwn(FEATURES, name) || values[name] === Boolean(on)) return;
    values[name] = Boolean(on);
    listeners.forEach((fn) => fn(name, values[name]));
  },
  onChange(fn) { listeners.push(fn); },
  /** Switches that differ from their default, e.g. "model3d,density" or "-profile". */
  serialize() {
    return Object.keys(FEATURES).filter((name) => values[name] !== FEATURES[name])
      .map((name) => (values[name] ? name : `-${name}`)).join(',');
  },
  /** Applies a serialized list; unknown names are ignored. */
  restore(text) {
    for (const part of String(text ?? '').split(',')) {
      const off = part.startsWith('-');
      const name = off ? part.slice(1) : part;
      if (Object.hasOwn(FEATURES, name)) this.set(name, !off);
    }
  },
};
