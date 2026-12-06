// Method view: an interactive processing route and evaluation charts drawn from the benchmark
// report (artifacts/evaluation/benchmark.md). Numbers here are fixed results, not live data.

const SVG = 'http://www.w3.org/2000/svg';
const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const STOPS = [
  { title: 'Poll the source', text: 'The collector asks the OpenSky Network for state vectors inside 45.7–48.6° N, 16.1–22.9° E every 15 seconds and keeps each raw response as it arrived, with request and arrival times in UTC.', facts: ['15 s interval', 'Raw responses kept', 'UTC, SI units'] },
  { title: 'Audit, never fill in', text: 'Each poll is checked before use. Stale positions, duplicates, ground contacts and source failures are recorded with the reason they were excluded. Missing altitude or speed stays missing.', facts: ['Exclusions with reasons', 'Missing stays missing', 'Outages kept apart from disappearances'] },
  { title: 'Build tracks', text: 'Polls are joined into trajectory segments per aircraft (ICAO 24-bit address). A long gap starts a new segment instead of being bridged with invented positions.', facts: ['Per ICAO24 address', 'Gaps split segments'] },
  { title: 'Describe motion', text: 'Each 5-minute window of a segment is summarised by five kinematic features. These feed the Isolation Forest; the rules read the samples directly.', facts: ['Speed', 'Vertical rate', 'Turn rate', 'Tortuosity', 'Altitude'] },
  { title: 'Detect', text: 'Deterministic rules flag descent profiles, contact gaps, holding-like turns and emergency codes, each with the measured values that crossed a threshold. The Isolation Forest adds an informational alert after 8 consecutive outlier windows.', facts: ['4 rule families', 'Isolation Forest, 8-window persistence', 'Evidence on every alert'] },
  { title: 'Replay causally', text: 'An alert appears only from the frame at which its evidence existed. Live polling and recorded replays run the same logic, so a decision never uses a later observation.', facts: ['Same code live and replay', 'No look-ahead'] },
];

const DETECTORS = [
  { key: 'rules', name: 'Rules', acc: .957, lo: .947, hi: .965, f1: .886, kappa: .828 },
  { key: 'forest', name: 'Isolation Forest', acc: .910, lo: .897, hi: .922, f1: .488, kappa: .477 },
  { key: 'hybrid', name: 'Hybrid (deployed)', acc: .967, lo: .958, hi: .974, f1: .918, kappa: .872 },
];
const RECALL = [
  { name: 'Holding', n: 90, rules: .778, hybrid: 1 },
  { name: 'Rapid descent', n: 90, rules: .867, hybrid: .867 },
  { name: 'Contact loss', n: 90, rules: .967, hybrid: .967 },
  { name: 'Normal', n: 1740, rules: .970, hybrid: .970 },
];
const MCNEMAR = { hybridOnly: 20, rulesOnly: 0 };

function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}
const f3 = (value) => value.toFixed(3);

export class MethodView {
  constructor() {
    this.stop = 0;
    this.tip = document.getElementById('chart-tip');
    document.body.append(this.tip); // fixed position must not follow the view's entry transform
    this.stops = [...document.querySelectorAll('.stop')];
    this.stops.forEach((button, index) => {
      button.addEventListener('click', () => this.select(index));
      button.addEventListener('pointerenter', () => this.preview(index));
      button.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (step === undefined && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? STOPS.length - 1 : (index + step + STOPS.length) % STOPS.length;
        this.select(next); this.stops[next].focus();
      });
    });
    document.getElementById('route').addEventListener('pointerleave', () => this.preview(this.stop));
    this.select(0, false);
    this.charts = [
      ['chart-accuracy', (box, width) => this.accuracy(box, width)],
      ['chart-agreement', (box, width) => this.agreement(box, width)],
      ['chart-recall', (box, width) => this.recall(box, width)],
      ['chart-mcnemar', (box, width) => this.mcnemar(box, width)],
    ].map(([id, draw]) => ({ box: document.getElementById(id), draw, width: 0 }));
    const resize = new ResizeObserver(() => this.drawCharts());
    this.charts.forEach((chart) => resize.observe(chart.box));
    // Charts draw themselves in when they scroll into view.
    this.seen = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (entry.isIntersecting) { entry.target.classList.add('is-drawn'); this.seen.unobserve(entry.target); }
    }), { threshold: .35 });
    document.querySelectorAll('.chart-card, .rule-card').forEach((node) => this.seen.observe(node));
  }

  enter(changed) {
    if (!changed) return;
    this.drawCharts();
    if (reduce()) return;
    // The plane flies in from the start of the route to the current stop.
    const plane = document.getElementById('route-plane');
    plane.classList.remove('is-flying'); void plane.offsetWidth; plane.classList.add('is-flying');
  }

  position(index) { return `${((index + .5) / STOPS.length) * 100}%`; }

  preview(index) {
    document.getElementById('route-plane').style.left = this.position(index);
    document.getElementById('route-flown').style.width = `${(index / (STOPS.length - 1)) * 100}%`;
    this.stops.forEach((button, i) => button.classList.toggle('is-passed', i < index));
  }

  select(index, announce = true) {
    this.stop = index;
    this.stops.forEach((button, i) => { button.setAttribute('aria-selected', String(i === index)); button.tabIndex = i === index ? 0 : -1; });
    this.preview(index);
    const stop = STOPS[index], panel = document.getElementById('stop-panel');
    panel.setAttribute('aria-labelledby', this.stops[index].id);
    panel.replaceChildren();
    const title = document.createElement('h4'); title.textContent = stop.title;
    const text = document.createElement('p'); text.textContent = stop.text;
    const facts = document.createElement('ul'); facts.className = 'stop-facts';
    stop.facts.forEach((fact, i) => { const li = document.createElement('li'); li.textContent = fact; li.style.setProperty('--i', i); facts.append(li); });
    panel.append(title, text, facts);
    if (announce && !reduce()) { panel.classList.remove('is-swapped'); void panel.offsetWidth; panel.classList.add('is-swapped'); }
  }

  drawCharts() {
    for (const chart of this.charts) {
      const width = Math.round(chart.box.clientWidth);
      if (!width || width === chart.width) continue;
      chart.width = width;
      chart.box.replaceChildren();
      chart.draw(chart.box, width);
    }
  }

  hover(node, text) {
    node.addEventListener('pointerenter', () => { this.tip.textContent = text; this.tip.hidden = false; node.closest('svg')?.classList.add('has-hover'); node.classList.add('is-hover'); });
    node.addEventListener('pointermove', (event) => {
      const width = this.tip.offsetWidth;
      this.tip.style.left = `${Math.min(window.innerWidth - width - 12, event.clientX + 14)}px`;
      this.tip.style.top = `${event.clientY + 16}px`;
    });
    node.addEventListener('pointerleave', () => { this.tip.hidden = true; node.closest('svg')?.classList.remove('has-hover'); node.classList.remove('is-hover'); });
  }

  /** Dot and 95% interval per detector on a zoomed accuracy axis, with the always-normal baseline. */
  accuracy(box, width) {
    const left = width < 460 ? 108 : 140, right = 56, top = 28, row = 40;
    const height = top + DETECTORS.length * row + 26;
    const lo = .85, hi = 1, x = (v) => left + ((v - lo) / (hi - lo)) * (width - left - right);
    const root = svg('svg', { width, height, role: 'img', 'aria-label': 'Accuracy: rules 0.957, Isolation Forest 0.910, hybrid 0.967; always normal 0.866.' });
    for (const tick of [.85, .9, .95, 1]) {
      root.append(svg('line', { x1: x(tick), x2: x(tick), y1: top - 6, y2: height - 22, class: 'grid-line' }));
      root.append(svg('text', { x: x(tick), y: height - 6, class: 'axis-text', 'text-anchor': 'middle' }, tick.toFixed(2)));
    }
    root.append(svg('line', { x1: x(.866), x2: x(.866), y1: top - 14, y2: height - 22, class: 'baseline' }));
    root.append(svg('text', { x: x(.866) + 6, y: top - 14, class: 'baseline-text' }, 'Always “normal” 0.866'));
    DETECTORS.forEach((d, i) => {
      const y = top + i * row + row / 2;
      const g = svg('g', { class: `chart-row det-${d.key}`, style: `--i:${i}` });
      g.append(svg('rect', { x: 0, y: y - row / 2, width, height: row, class: 'hit' }));
      g.append(svg('text', { x: left - 12, y: y + 4, class: 'row-label', 'text-anchor': 'end' }, d.name));
      g.append(svg('line', { x1: x(d.lo), x2: x(d.hi), y1: y, y2: y, class: 'whisker' }));
      g.append(svg('line', { x1: x(d.lo), x2: x(d.lo), y1: y - 6, y2: y + 6, class: 'whisker' }));
      g.append(svg('line', { x1: x(d.hi), x2: x(d.hi), y1: y - 6, y2: y + 6, class: 'whisker' }));
      g.append(svg('circle', { cx: x(d.acc), cy: y, r: 6, class: 'dot' }));
      g.append(svg('text', { x: x(d.hi) + 10, y: y + 4, class: 'value-text' }, f3(d.acc)));
      this.hover(g, `${d.name}: accuracy ${f3(d.acc)}, 95% interval ${f3(d.lo)} to ${f3(d.hi)}`);
      root.append(g);
    });
    box.append(root);
  }

  /** Small multiples: macro-F1 and κ, bars from zero. */
  agreement(box, width) {
    const panels = [['Macro-F1', 'f1'], ['Cohen’s κ', 'kappa']];
    const wrap = document.createElement('div'); wrap.className = 'multiples';
    for (const [title, key] of panels) {
      const panelWidth = width < 420 ? width : Math.floor((width - 20) / 2);
      const left = 4, right = 44, top = 24, row = 30;
      const height = top + DETECTORS.length * row + 4;
      const x = (v) => left + v * (panelWidth - left - right);
      const root = svg('svg', { width: panelWidth, height, role: 'img', 'aria-label': `${title}: ${DETECTORS.map((d) => `${d.name} ${f3(d[key])}`).join(', ')}` });
      root.append(svg('text', { x: left, y: 12, class: 'panel-title' }, title));
      DETECTORS.forEach((d, i) => {
        const y = top + i * row;
        const g = svg('g', { class: `chart-row det-${d.key}`, style: `--i:${i}` });
        g.append(svg('rect', { x: 0, y, width: panelWidth, height: row, class: 'hit' }));
        g.append(svg('rect', { x: left, y: y + 4, width: x(1) - left, height: 14, rx: 4, class: 'track' }));
        g.append(svg('rect', { x: left, y: y + 4, width: Math.max(4, x(d[key]) - left), height: 14, rx: 4, class: 'bar' }));
        g.append(svg('text', { x: x(d[key]) + 6, y: y + 15, class: 'value-text' }, d[key].toFixed(2)));
        this.hover(g, `${d.name}: ${title} ${f3(d[key])}`);
        root.append(g);
      });
      wrap.append(root);
    }
    const legend = document.createElement('p'); legend.className = 'chart-legend';
    legend.innerHTML = DETECTORS.map((d) => `<span class="det-${d.key}"><i></i>${d.name}</span>`).join('');
    box.append(legend, wrap);
  }

  /** Dumbbell: recall per class from rules to hybrid. */
  recall(box, width) {
    const left = 104, right = 48, top = 10, row = 34;
    const height = top + RECALL.length * row + 24;
    const lo = .7, hi = 1, x = (v) => left + ((v - lo) / (hi - lo)) * (width - left - right);
    const root = svg('svg', { width, height, role: 'img', 'aria-label': RECALL.map((r) => `${r.name}: rules ${f3(r.rules)}, hybrid ${f3(r.hybrid)}`).join('; ') });
    for (const tick of [.7, .8, .9, 1]) {
      root.append(svg('line', { x1: x(tick), x2: x(tick), y1: top, y2: height - 22, class: 'grid-line' }));
      root.append(svg('text', { x: x(tick), y: height - 6, class: 'axis-text', 'text-anchor': 'middle' }, tick.toFixed(1)));
    }
    RECALL.forEach((r, i) => {
      const y = top + i * row + row / 2;
      const same = r.rules === r.hybrid;
      const g = svg('g', { class: `chart-row${same ? ' is-same' : ' is-gain'}`, style: `--i:${i}` });
      g.append(svg('rect', { x: 0, y: y - row / 2, width, height: row, class: 'hit' }));
      g.append(svg('text', { x: left - 12, y: y + 4, class: 'row-label', 'text-anchor': 'end' }, r.name));
      if (!same) g.append(svg('line', { x1: x(r.rules), x2: x(r.hybrid), y1: y, y2: y, class: 'dumbbell', style: `--length:${x(r.hybrid) - x(r.rules)}` }));
      g.append(svg('circle', { cx: x(r.rules), cy: y, r: 6, class: 'dot det-rules' }));
      g.append(svg('circle', { cx: x(r.hybrid), cy: y, r: same ? 6 : 6, class: `dot det-hybrid${same ? ' is-overlap' : ''}` }));
      g.append(svg('text', { x: x(Math.max(r.rules, r.hybrid)) + 11, y: y + 4, class: 'value-text' }, same ? f3(r.hybrid) : `+${(r.hybrid - r.rules).toFixed(3)}`));
      this.hover(g, `${r.name} (n = ${r.n.toLocaleString('en-GB')}): rules ${f3(r.rules)}, hybrid ${f3(r.hybrid)}${same ? ', unchanged' : ''}`);
      root.append(g);
    });
    const legend = document.createElement('p'); legend.className = 'chart-legend';
    legend.innerHTML = '<span class="det-rules"><i></i>Rules</span><span class="det-hybrid"><i></i>Hybrid</span>';
    box.append(legend, root);
  }

  /** Discordant episodes as dots: each dot is one episode only one detector got right. */
  mcnemar(box) {
    const wrap = document.createElement('div'); wrap.className = 'discord';
    const group = (count, label, key) => {
      const block = document.createElement('div'); block.className = `discord-group det-${key}`;
      const number = document.createElement('strong'); number.className = 'discord-count'; number.textContent = String(count);
      const caption = document.createElement('span'); caption.textContent = label;
      const dots = document.createElement('div'); dots.className = 'discord-dots';
      if (!count) { const none = document.createElement('em'); none.textContent = 'None'; dots.append(none); }
      for (let i = 0; i < count; i += 1) { const dot = document.createElement('i'); dot.style.setProperty('--i', i); dots.append(dot); }
      block.append(number, caption, dots);
      this.hover(block, `${count} episode${count === 1 ? '' : 's'}: ${label.toLowerCase()}`);
      return block;
    };
    wrap.append(group(MCNEMAR.hybridOnly, 'Hybrid right, rules wrong', 'hybrid'), group(MCNEMAR.rulesOnly, 'Rules right, hybrid wrong', 'rules'));
    box.append(wrap);
  }
}
