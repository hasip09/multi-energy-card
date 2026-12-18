/*
 * energy-hub-card
 * Hub-and-spoke energy flow card. The house sits in the middle of a ring of
 * loads (with a second, outer ring when there are too many for one). Pulses
 * travel along each wire at a speed that scales with the power flowing.
 *
 *   Left column:  grid-fed loads such as the EV charger (top) - Grid (middle) -
 *                 House battery (below). Battery and those loads are fed by the grid.
 *   The grid is drawn as a pylon and the battery as a tall battery graphic: the fill height and colour follow the
 *   state of charge (green -> yellow -> amber -> orange -> red), the outline glows green -> red as the battery
 *   discharges towards its maximum output, and a charging animation plays while it charges.
 *   Names sit inside the circles; only grid-fed loads such as the car charger show an icon.
 *   House hub:    fed by the grid and/or the battery.
 *   Ring:         every other load, fed from the house hub.
 *
 * Install: copy to /config/www/energy-hub-card.js
 * Settings > Dashboards > Resources > /local/energy-hub-card.js (JavaScript module)
 */

const EHC_COLORS = { grid: '#4e8cff', battery: '#2ecc9a', charge: '#ff6b81', charge_shimmer: '#b44cff', solar: '#ffd23a' };
// pylon colour by incoming current as a fraction of the main fuse rating (`fuse_rating`): blue normally, then the
// colour of the highest band passed. With the default 100 A fuse these are 30 / 60 / 75 / 85 A.
const EHC_GRID_BANDS = [
  [0.85, '#b45fe0'], // purple
  [0.75, '#ff2a2a'], // red
  [0.6, '#ffaa00'], // amber
  [0.3, '#ffdd00'], // yellow
];

// battery fill colour by state of charge: blended smoothly between these points (100 % at the top, red at 10 % and below)
const EHC_FILL_STOPS = [
  [100, '#00bb44'], // rich green
  [75, '#aaee00'], // yellow-green
  [55, '#ffdd00'], // yellow
  [40, '#ffaa00'], // amber
  [25, '#ff6600'], // orange
  [10, '#ff0000'], // pure red (10 % down to 0 %)
];
const EHC_PALETTE = ['#e86bbd', '#c9d046', '#b45fe0', '#35c0b3', '#ff8a65', '#7fb4ff', '#a5d6a7', '#ffd54f', '#e57373', '#4fc3f7', '#aed581', '#ba68c8'];
const SVGNS = 'http://www.w3.org/2000/svg';

const ehcWatts = (hass, id) => {
  const s = id && hass.states[id];
  if (!s) return null;
  const v = parseFloat(s.state);
  if (isNaN(v)) return null;
  const u = (s.attributes.unit_of_measurement || '').toLowerCase();
  if (u === 'kw') return v * 1000;
  if (u === 'mw') return v * 1e6;
  return v;
};

// "Fridge Power" -> "Fridge" (only applied to names taken from the entity, never to a `name:` you set)
const ehcCleanName = (n) => {
  if (!n) return n;
  const t = n.replace(/[\s_:-]*\bpower\b\s*$/i, '').trim();
  return t || n;
};

// names of two or more words go over two lines, split as evenly as possible ("Garage booster" -> "Garage / booster").
// With maxLines 3, a long 3+ word name may use a third line rather than shrink to unreadable text.
const ehcSplitLabel = (n, maxLines = 2) => {
  const w = String(n).trim().split(/\s+/);
  if (w.length < 2) return w.join(' ');
  const best = (k) => {
    let bestMax = Infinity;
    let bestLines = null;
    const rec = (start, left, acc) => {
      if (left === 1) {
        const lines = [...acc, w.slice(start).join(' ')];
        const m = Math.max(...lines.map((l) => l.length));
        if (m < bestMax) { bestMax = m; bestLines = lines; }
        return;
      }
      for (let i = start + 1; i <= w.length - left + 1; i++) rec(i, left - 1, [...acc, w.slice(start, i).join(' ')]);
    };
    rec(0, k, []);
    return { lines: bestLines, max: bestMax };
  };
  let r = best(2);
  if (maxLines > 2 && w.length >= 3 && r.max > 11) r = best(Math.min(maxLines, w.length));
  return r.lines.join('\n');
};

const ehcFmt = (w) => (Math.abs(w) >= 1000 ? (Math.abs(w) / 1000).toFixed(1) + ' kW' : Math.round(Math.abs(w)) + ' W');

const ehcBatteryIcon = (soc, charging) => {
  if (isNaN(soc)) return charging ? 'mdi:battery-charging' : 'mdi:battery';
  const n = Math.round(soc / 10) * 10;
  if (n <= 0) return charging ? 'mdi:battery-charging-outline' : 'mdi:battery-outline';
  if (n >= 100) return charging ? 'mdi:battery-charging-100' : 'mdi:battery';
  return `mdi:battery${charging ? '-charging' : ''}-${n}`;
};

const ehcRgba = (hex, a) => 'rgba(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',') + ',' + a + ')';
const ehcTint = (hex, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) + (255 - parseInt(hex.slice(i, i + 2), 16)) * t).toString(16).padStart(2, '0')).join('');
const ehcHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const ehcFillColor = (soc) => {
  const st = EHC_FILL_STOPS;
  if (isNaN(soc)) return st[0][1];
  if (soc >= st[0][0]) return st[0][1];
  const last = st[st.length - 1];
  if (soc <= last[0]) return last[1];
  for (let i = 0; i < st.length - 1; i++) {
    const [hiP, hiC] = st[i];
    const [loP, loC] = st[i + 1];
    if (soc <= hiP && soc >= loP) {
      const t = (soc - loP) / (hiP - loP);
      const a = ehcHex(loC);
      const b = ehcHex(hiC);
      return 'rgb(' + a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(',') + ')';
    }
  }
  return last[1];
};

const ehcColorAt = (mix, f) => {
  let acc = 0;
  for (const [frac, color] of mix) {
    acc += frac;
    if (f <= acc) return color;
  }
  return mix[mix.length - 1][1];
};

// solar panel, 80 x 64 viewBox, drawn like the pylon. `f` (0..1) is the share of the array's maximum output:
// the sun grows, its rays lengthen and brighten, light beams appear and the cells fill with colour from the sun's corner
const ehcMixHex = (c1, c2, t) => {
  const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const a = p(c1);
  const b = p(c2);
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('');
};
const ehcSolarSvg = (f, uid, sun) => {
  const lerp = (a, b, t) => a + (b - a) * t;
  const on = f > 0.005;
  const col = on ? ehcMixHex(ehcMixHex(sun, '#000000', 0.2), sun, Math.min(1, f * 1.4)) : '#5f6b7a';
  const BL = [8, 52], BR = [60, 52], TR = [74, 26], TL = [22, 26];
  const pt = (u, v) => {
    const bx = lerp(BL[0], BR[0], u), by = lerp(BL[1], BR[1], u);
    const tx = lerp(TL[0], TR[0], u), ty = lerp(TL[1], TR[1], u);
    return [lerp(bx, tx, v), lerp(by, ty, v)].map((n) => +n.toFixed(2));
  };
  let cells = '';
  let grid = '';
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      const q = [pt(c / 4, r / 3), pt((c + 1) / 4, r / 3), pt((c + 1) / 4, (r + 1) / 3), pt(c / 4, (r + 1) / 3)];
      const order = ((2 - r) * 0.5 + (3 - c) * 0.5) / 2.5; // 0 next to the sun .. 1 furthest away
      const lv = Math.max(0, Math.min(1, f * 1.6 - order * 0.6));
      if (lv > 0.01) cells += `<polygon points="${q.map((x) => x.join(',')).join(' ')}" fill="${sun}" fill-opacity="${(lv * 0.85).toFixed(2)}" stroke="none"/>`;
    }
  }
  for (let i = 0; i <= 4; i++) grid += `M${pt(i / 4, 0)} L${pt(i / 4, 1)} `;
  for (let j = 0; j <= 3; j++) grid += `M${pt(0, j / 3)} L${pt(1, j / 3)} `;
  const sx = 14, sy = 12, rad = 5 + 3 * f;
  let rays = '';
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4, r1 = rad + 3, r2 = rad + 3 + 1 + 9 * f;
    rays += `M${(sx + Math.cos(a) * r1).toFixed(1)} ${(sy + Math.sin(a) * r1).toFixed(1)} L${(sx + Math.cos(a) * r2).toFixed(1)} ${(sy + Math.sin(a) * r2).toFixed(1)} `;
  }
  const beams = `M${sx + rad + 2} ${sy + rad + 2} L${pt(0.12, 0.92)} M${sx + rad + 6} ${sy + rad} L${pt(0.4, 0.98)} M${sx + rad + 1} ${sy + rad + 6} L${pt(0.02, 0.72)}`;
  const sc = on ? sun : col;
  return (
    `<svg viewBox="0 0 80 64" width="100%" height="100%" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"` +
    (on ? ` style="filter:drop-shadow(0 0 ${(3 + 9 * f).toFixed(1)}px ${col})"` : '') +
    `><defs><radialGradient id="ehcsg${uid}"><stop offset="0" stop-color="${sun}" stop-opacity=".9"/><stop offset="1" stop-color="${sun}" stop-opacity="0"/></radialGradient></defs>` +
    (on ? `<circle cx="${sx}" cy="${sy}" r="${(rad + 9 + 8 * f).toFixed(1)}" fill="url(#ehcsg${uid})" stroke="none" opacity="${(0.25 + 0.6 * f).toFixed(2)}"/>` : '') +
    `<circle cx="${sx}" cy="${sy}" r="${rad.toFixed(1)}" fill="${on ? sun : 'none'}" fill-opacity="${(0.3 + 0.7 * f).toFixed(2)}" stroke="${sc}"/>` +
    `<path d="${rays}" stroke="${sc}" stroke-opacity="${on ? (0.35 + 0.65 * f).toFixed(2) : 0.35}" stroke-width="1.6"/>` +
    (on ? `<path d="${beams}" stroke="${sun}" stroke-width="1" stroke-dasharray="2 3" stroke-opacity="${(f * 0.9).toFixed(2)}"/>` : '') +
    cells +
    `<polygon points="${[BL, BR, TR, TL].map((x) => x.join(',')).join(' ')}"/>` +
    `<path d="${grid}" stroke-width="1"/><path d="M34 52 V61 M22 62 H46"/></svg>`
  );
};

// transmission pylon, 80 x 64 viewBox; the wide lower cross-arm sits at y=32 where the grid wire leaves
const ehcPylonSvg = () => {
  const Lx = (y) => 38 - 0.25 * (y - 6);
  const Rx = (y) => 80 - Lx(y);
  const ys = [6, 18, 32, 46, 62];
  let d = `M${Lx(6)} 6 L${Lx(62)} 62 M${Rx(6)} 6 L${Rx(62)} 62 M40 1 V6`;
  ys.slice(1).forEach((y) => (d += ` M${Lx(y)} ${y} H${Rx(y)}`));
  for (let i = 0; i < ys.length - 1; i++) {
    d += ` M${Lx(ys[i])} ${ys[i]} L${Rx(ys[i + 1])} ${ys[i + 1]} M${Rx(ys[i])} ${ys[i]} L${Lx(ys[i + 1])} ${ys[i + 1]}`;
  }
  d += ' M24 14 H56 M4 32 H76'; // cross-arms
  d += ` M24 14 L${Lx(20)} 20 M56 14 L${Rx(20)} 20 M4 32 L${Lx(23)} 23 M76 32 L${Rx(23)} 23`; // arm braces
  d += ' M24 14 V20 M56 14 V20 M4 32 V39 M76 32 V39'; // insulators
  return `<svg viewBox="0 0 80 64" xmlns="${SVGNS}"><path d="${d}"/>
    <g class="ins"><circle cx="24" cy="21" r="1.6"/><circle cx="56" cy="21" r="1.6"/><circle cx="4" cy="40" r="1.6"/><circle cx="76" cy="40" r="1.6"/></g></svg>`;
};

const c0 = (c) => [c.battery_scale, !!c.solar, !!c.solar_battery].join(','); // config that changes the geometry
// Built-in label translations, picked from the Home Assistant language (machine-written: override any of them with `labels:`)
const EHC_I18N = {
  en: { house: 'House', grid: 'Grid', battery: 'Battery', solar: 'Solar', to_house: 'to house', to_battery: 'to battery' },
  fr: { house: 'Maison', grid: 'Réseau', battery: 'Batterie', solar: 'Solaire', to_house: 'vers maison', to_battery: 'vers batterie' },
  de: { house: 'Haus', grid: 'Netz', battery: 'Batterie', solar: 'Solar', to_house: 'zum Haus', to_battery: 'zur Batterie' },
  es: { house: 'Casa', grid: 'Red', battery: 'Batería', solar: 'Solar', to_house: 'a la casa', to_battery: 'a la batería' },
  nl: { house: 'Huis', grid: 'Net', battery: 'Batterij', solar: 'Zon', to_house: 'naar huis', to_battery: 'naar batterij' },
  it: { house: 'Casa', grid: 'Rete', battery: 'Batteria', solar: 'Solare', to_house: 'alla casa', to_battery: 'alla batteria' },
  pt: { house: 'Casa', grid: 'Rede', battery: 'Bateria', solar: 'Solar', to_house: 'para a casa', to_battery: 'para a bateria' },
};
const EHC_RING_MAX = 19; // 7 inner + 12 outer positions
const EHC_BATTERY_SIZES = { small: [76, 125], medium: [94, 154], large: [112, 184] }; // px at full scale

class EnergyHubCard extends HTMLElement {
  constructor() {
    super();
    this._sticky = new Map();
    this._colIdx = new Map();
    this._slots = [];
    this._avg = new Map();
    this._wires = new Map();
    this._nodes = new Map();
    this._tickBound = this._tick.bind(this);
    this._key = '';
    // shadow DOM keeps the card's CSS isolated from theme / other-card styles (e.g. a global `.val` rule)
    this._root = this.attachShadow({ mode: 'open' });
  }

  setConfig(config) {
    if (!config.grid) throw new Error('`grid` entity is required');
    if (config.battery_max_power != null && config.inverter_limit == null) config = { ...config, inverter_limit: config.battery_max_power }; // old name
    this._c = {
      title: '',
      hide_below: 5, // W: loads in the ring below this count as idle (hidden after `auto_hold`, wire stops)
      flow_min: 5, // W: the grid, battery and solar wires and readouts count as idle below this
      grid_invert: false, // true if your grid sensor is + for export
      battery_invert: false, // only used with the single signed `battery` fallback sensor
      devices: [],
      auto_discover: false,
      auto_hold: 120, // seconds a ring device stays visible after it stops drawing
      exclude: [],
      max_auto: 6,
      speed: 1, // pulse speed multiplier
      pulse_spacing: 26, // px between pulses
      inverter_limit: 11000, // W: maximum inverter / battery output; the battery outline is fully red at this discharge
      phases: 1, // 1 or 3: without grid_current, amps = grid W / (grid_voltage x phases)
      battery_scale: 'large', // small | medium | large
      slot_hold_minutes: 30, // minutes a ring device keeps its position after it goes idle
      fuse_rating: 100, // A: incoming main fuse; the pylon changes colour at 30 / 60 / 75 / 85 % of this
      device_glow_max: 2000, // W at which a ring device's glow is at its strongest
      solar_max_power: 6000, // W: total array capacity; the solar icon is fully lit when solar + solar_battery reach this
      grid_voltage: 230, // V (a number, or a voltage sensor): amps are worked out from the grid power unless `grid_current` is set
      ...config,
      colors: { ...EHC_COLORS, ...(config.colors || {}) },
    };
    this._key = '';
    this._slots = [];
    if (this._stage) {
      const t = this._root.querySelector('.title');
      t.textContent = this._c.title || '';
      t.style.display = this._c.title ? '' : 'none';
      if (this._battEl) {
        this._battEl.remove();
        this._battEl = null;
      }
      this._update();
    }
  }

  getCardSize() {
    return 9;
  }

  // sections view: take the full width by default
  getGridOptions() {
    return { columns: 'full', rows: 'auto', min_columns: 6 };
  }

  _t(key) {
    const h = this._hass || {};
    const lang = String((h.locale && h.locale.language) || h.language || 'en').toLowerCase();
    const tr = EHC_I18N[lang] || EHC_I18N[lang.split('-')[0]] || EHC_I18N.en;
    const o = this._c && this._c.labels;
    return (o && o[key]) || tr[key] || EHC_I18N.en[key];
  }

  static getConfigElement() {
    return document.createElement('energy-hub-card-editor');
  }

  static getStubConfig() {
    return {
      grid: 'sensor.grid_power',
      battery_charge: 'sensor.battery_charge_power',
      battery_discharge: 'sensor.battery_discharge_power',
      battery_soc: 'sensor.battery_soc',
      devices: [{ entity: 'sensor.ev_charger_power', name: 'Car Charger', source: 'grid' }],
    };
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._stage) this._init();
    this._update();
  }

  connectedCallback() {
    if (this._stage) {
      this._ro.observe(this._stage);
      this._start();
    }
  }

  disconnectedCallback() {
    if (this._ro) this._ro.disconnect();
    cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._last = 0;
  }

  // ---------------------------------------------------------------- DOM
  _init() {
    this._root.innerHTML = `
      <ha-card>
        <style>
          :host{display:block}
          .wrap{padding:8px 10px 10px}
          .title{font-size:1.1em;font-weight:500;padding:6px 6px 0}
          .stage{position:relative;width:100%}
          .stage > svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
          .node{position:absolute;box-sizing:border-box;border-radius:50%;border:3px solid var(--c);
                display:flex;flex-direction:column;align-items:center;justify-content:center;
                background:var(--ha-card-background,var(--card-background-color,#1c1c1c));
                cursor:pointer;text-align:center;line-height:1.15;
                transition:border-color .5s,box-shadow .5s,opacity .5s}
          .node.home{border-width:4px;border-color:transparent;cursor:default}
          .node.home .src{position:absolute;left:-4px;top:-4px;overflow:visible;pointer-events:none}
          .node.home .src circle{fill:none;stroke-width:4;transition:stroke-dasharray .8s,stroke-dashoffset .8s}
          .node.idle{opacity:.5}
          .node.on{box-shadow:0 0 var(--ng,14px) var(--ngs,-2px) var(--c)}
          .node ha-icon{--mdc-icon-size:var(--isz,22px);display:flex;color:var(--primary-text-color)}
          .node .val,.node .val2{font-size:var(--fsz,12.5px);font-weight:600;color:var(--primary-text-color);white-space:nowrap}
          .node .sub,.node .top{font-size:calc(var(--fsz,12.5px) - 2px);color:var(--secondary-text-color);white-space:nowrap}
          .node .nm{color:var(--secondary-text-color);font-size:var(--nsz,10px);line-height:1.1;text-align:center;
                    white-space:pre-line;overflow-wrap:anywhere;display:-webkit-box;
                    -webkit-box-orient:vertical;-webkit-line-clamp:var(--nl,2);overflow:hidden}
          .node .nm:empty{display:none}
          .node.pylon{border:none;background:transparent;border-radius:0;justify-content:flex-start;cursor:pointer}
          .node.pylon.on{box-shadow:none}
          .node.pylon svg{display:block;overflow:visible;fill:none;stroke:var(--c);stroke-width:2;stroke-linecap:round;
                          stroke-linejoin:round;transition:filter .5s,stroke .6s}
          .node.pylon svg .ins{fill:var(--c);stroke:none;transition:fill .6s}
          .node.pylon.on svg{filter:drop-shadow(0 0 5px var(--c))}
          .node.pylon .val{margin-top:3px}
          .node.solar{border:none;background:transparent;border-radius:0;justify-content:flex-start;cursor:pointer}
          .node.solar.on{box-shadow:none}
          .node.rd{border:none;background:transparent;border-radius:0;box-shadow:none;align-items:flex-start;justify-content:center;padding:0;text-align:left;cursor:pointer}
          .node.rd.ctr{align-items:center;text-align:center}
          .node.rd.idle{opacity:.85}
          .node.rd .val{font-size:calc(var(--fsz,12.5px)*1.25);white-space:nowrap}
          .node.rd .sub{white-space:normal;line-height:1.1;margin-top:1px}
          .node.solar.idle{opacity:.85}
          .node.solar svg{display:block;overflow:visible}
          .node.solar .val{margin-top:3px;font-size:calc(var(--fsz,12.5px)*1.3)}
          .batt{position:absolute;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;cursor:pointer;
                --bc:#3ddc3a;--gl:6px;--cd:2.4s}
          .batt .nub{box-sizing:border-box;flex:none;width:36%;height:var(--nh,10px);border:3px solid var(--bc);border-bottom:0;
                     border-radius:5px 5px 0 0;margin-bottom:-3px;position:relative;z-index:1;
                     background:var(--ha-card-background,var(--card-background-color,#1c1c1c));
                     box-shadow:0 0 var(--gl) var(--bc);transition:border-color .6s,box-shadow .6s}
          .batt .body{box-sizing:border-box;position:relative;flex:1;width:100%;border:3px solid var(--bc);border-radius:12px;
                      background:var(--ha-card-background,var(--card-background-color,#1c1c1c));
                      box-shadow:0 0 var(--gl) var(--bc),inset 0 0 calc(var(--gl) * .5) -2px var(--bc);
                      transition:border-color .6s,box-shadow .6s}
          .batt .fillwrap{position:absolute;inset:4px;border-radius:7px;overflow:hidden}
          .batt .fill{position:absolute;left:0;right:0;bottom:0;height:0;background:var(--fc,#00bb44);transition:height 1s,background-color .8s;overflow:hidden}
          .batt .sheen{position:absolute;left:0;right:0;bottom:0;height:100%;opacity:0;transform:translateY(100%);
                       background:linear-gradient(to top,var(--sh0,rgba(180,76,255,0)),var(--shc,rgba(180,76,255,.8)) 50%,var(--sh0,rgba(180,76,255,0)))}
          .batt .sheen.b{background:linear-gradient(to top,var(--sh0,rgba(230,190,255,0)) 22%,var(--shc2,rgba(230,190,255,.55)) 40%,var(--sh0,rgba(230,190,255,0)) 58%)}
          .batt.charging .sheen{opacity:1;animation:ehc-rise var(--cd) linear infinite}
          .batt.charging .sheen.b{animation-duration:calc(var(--cd) * 1.6);animation-delay:calc(var(--cd) * -.7)}
          .batt .bolt{position:absolute;left:50%;top:13%;width:calc(var(--fsz,12.5px) * 2.3 * var(--bsc,1));height:auto;fill:#fff;
                      opacity:0;transform:translateX(-50%);filter:drop-shadow(0 0 3px rgba(0,0,0,.55))}
          .batt.charging .bolt{opacity:1;animation:ehc-pulse 1.1s ease-in-out infinite}
          .batt .txt{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
                     gap:2px;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.7),0 0 2px rgba(0,0,0,.45);pointer-events:none;padding-top:6%}
          .batt .pct{font-size:calc(var(--fsz,12.5px) * 2.7 * var(--bsc,1));font-weight:700;line-height:1;white-space:nowrap}
          .batt .kw{font-size:calc(var(--fsz,12.5px) * 1.45 * var(--bsc,1));font-weight:700;line-height:1.1;white-space:nowrap}
          .stage.nofx .node,.stage.nofx .node *,.stage.nofx .batt,.stage.nofx .batt *{transition:none!important}
          @keyframes ehc-rise{from{transform:translateY(100%)}to{transform:translateY(-100%)}}
          @keyframes ehc-pulse{0%,100%{opacity:.5;transform:translateX(-50%) scale(.92)}50%{opacity:1;transform:translateX(-50%) scale(1.05)}}
          @media (prefers-reduced-motion:reduce){.batt.charging .sheen,.batt.charging .bolt{animation:none}}
          .w{transition:stroke .5s,opacity .5s}
        </style>
        <div class="wrap">
          <div class="title"></div>
          <div class="stage"><svg xmlns="${SVGNS}"><g class="gw"></g><g class="gd"></g></svg></div>
        </div>
      </ha-card>`;
    this._stage = this._root.querySelector('.stage');
    this._svg = this._root.querySelector('svg');
    this._gw = this._root.querySelector('.gw');
    this._gd = this._root.querySelector('.gd');
    const t = this._root.querySelector('.title');
    t.textContent = this._c.title || '';
    t.style.display = this._c.title ? '' : 'none';
    this._ro = new ResizeObserver(() => {
      if (this._roRaf) return;
      this._roRaf = requestAnimationFrame(() => {
        this._roRaf = 0;
        this._update();
      });
    });
    this._ro.observe(this._stage);
    this._start();
  }

  _start() {
    if (!this._raf) {
      this._last = 0;
      this._raf = requestAnimationFrame(this._tickBound);
    }
  }

  // ------------------------------------------------------------ devices
  _hasBattery() {
    const c = this._c;
    return !!(c.battery_charge || c.battery_discharge || c.battery);
  }

  _collectDevices(h) {
    const c = this._c;
    const thr = c.hide_below;
    const list = [];
    const known = new Set([c.grid, c.solar, c.solar_battery, c.battery, c.battery_charge, c.battery_discharge, c.battery_soc].filter(Boolean));
    const now = Date.now();
    // a ring device stays visible while it is drawing power, and for `auto_hold` seconds afterwards
    const recent = (id) => {
      const w = ehcWatts(h, id);
      if (w !== null && w >= thr) this._sticky.set(id, now);
      const seen = this._sticky.get(id);
      return !!seen && now - seen < c.auto_hold * 1000;
    };
    (c.devices || []).forEach((d) => {
      d = typeof d === 'string' ? { entity: d } : d;
      known.add(d.entity);
      // grid-fed loads (the car) and `always_show` devices never hide; everything else auto-hides when idle
      if (d.source === 'grid' || d.always_show || recent(d.entity)) list.push({ ...d });
    });
    if (c.auto_discover) {
      const ex = (c.exclude || []).map((s) => s.toLowerCase());
      const found = [];
      for (const [id, st] of Object.entries(h.states)) {
        if (!id.startsWith('sensor.') || known.has(id)) continue;
        if (st.attributes.device_class !== 'power') continue;
        const fn = (st.attributes.friendly_name || '').toLowerCase();
        if (ex.some((x) => id.toLowerCase().includes(x) || fn.includes(x))) continue;
        if (recent(id)) found.push(id);
      }
      found.sort((a, b) => (ehcWatts(h, b) || 0) - (ehcWatts(h, a) || 0) || (a < b ? -1 : 1)); // largest first
      found.slice(0, c.max_auto).forEach((id) => list.push({ entity: id }));
    }
    // each entity keeps its colour for the life of the card: configured devices take their position in the config,
    // discovered ones the next free slot the first time they appear, so others appearing/hiding never recolours them
    if (!this._colIdx) this._colIdx = new Map();
    (c.devices || []).forEach((d, i) => {
      const id = typeof d === 'string' ? d : d.entity;
      if (!this._colIdx.has(id)) this._colIdx.set(id, i);
    });
    let nxt = Math.max(-1, ...this._colIdx.values()) + 1;
    list.forEach((d) => {
      if (!this._colIdx.has(d.entity)) this._colIdx.set(d.entity, nxt++);
    });
    return list.map((d) => {
      const st = h.states[d.entity];
      return {
        entity: d.entity,
        name: d.name || ehcCleanName(st?.attributes.friendly_name) || d.entity,
        icon: d.icon || st?.attributes.icon || 'mdi:flash',
        color: d.color || EHC_PALETTE[this._colIdx.get(d.entity) % EHC_PALETTE.length],
        pin: d.source === 'grid',
      };
    });
  }

  // ------------------------------------------------------------- update
  _update() {
    const h = this._hass;
    if (!h || !this._stage || !this._c) return;
    const vis = this._collectDevices(h);
    const slots = this._assignSlots(h, vis.filter((d) => !d.pin)); // ring positions; null = held but idle
    const devs = vis.filter((d) => d.pin).concat(slots.filter(Boolean));
    const W = Math.max(240, this._stage.clientWidth || 360);
    const key = [
      Math.round(W / 8), this._hasBattery(), c0(this._c),
      devs.filter((d) => d.pin).map((d) => d.entity + '*').join(','),
      slots.map((d) => (d ? d.entity : '_')).join(','),
    ].join('|');
    if (key !== this._key) {
      this._key = key;
      this._build(W, devs, slots);
    }
    this._apply(h, devs);
  }

  // Ring positions are remembered: a load keeps its spot while idle for `slot_hold_minutes`, then the spot is released
  // and the remaining loads close up (same order, same colours). When there are more loads than spots the biggest win.
  _assignSlots(h, ring) {
    const c = this._c;
    const now = Date.now();
    const hold = (c.slot_hold_minutes >= 0 ? c.slot_hold_minutes : 30) * 60000;
    const slots = this._slots;
    const byId = new Map(ring.map((d) => [d.entity, d]));
    // recent average power (about 5 minutes), used to rank loads when there is not room for all of them
    const dt = Math.min(60, (now - (this._avgT || now)) / 1000);
    this._avgT = now;
    const k = 1 - Math.exp(-dt / 300);
    const ids = new Set([...byId.keys(), ...slots.filter(Boolean).map((s) => s.id)]);
    ids.forEach((id) => {
      const w = ehcWatts(h, id) || 0;
      const prev = this._avg.has(id) ? this._avg.get(id) : w;
      this._avg.set(id, prev + (w - prev) * k);
    });
    const avg = (id) => this._avg.get(id) || 0;
    const always = new Set((c.devices || []).filter((d) => d && d.always_show).map((d) => d.entity));
    slots.forEach((s) => {
      if (s && byId.has(s.id)) s.seen = now;
    });
    let released = false;
    slots.forEach((s, i) => {
      if (s && !byId.has(s.id) && now - s.seen > hold) {
        slots[i] = null;
        released = true;
      }
    });
    const held = new Set(slots.filter(Boolean).map((s) => s.id));
    const fresh = ring.filter((d) => !held.has(d.entity)).sort((a, b) => avg(b.entity) - avg(a.entity)); // biggest first, so they land nearest the hub
    for (const d of fresh) {
      let i = slots.indexOf(null);
      if (i < 0 && slots.length < EHC_RING_MAX) i = slots.length;
      if (i < 0) {
        // full: take the spot of an idle load with the lowest average, else of a clearly smaller active one
        let best = Infinity;
        slots.forEach((s, j) => {
          if (s && !byId.has(s.id) && avg(s.id) < best) {
            best = avg(s.id);
            i = j;
          }
        });
        if (i < 0) {
          slots.forEach((s, j) => {
            if (s && !always.has(s.id) && avg(s.id) < best) {
              best = avg(s.id);
              i = j;
            }
          });
          if (i >= 0 && !(avg(d.entity) > best * 1.3 + 10)) i = -1;
        }
        if (i < 0) continue; // no room for it
      }
      slots[i] = { id: d.entity, seen: now };
    }
    if (released) this._slots = slots.filter(Boolean); // close the gaps left by released spots
    const out = this._slots;
    while (out.length && !out[out.length - 1]) out.pop();
    return out.map((s) => (s && byId.has(s.id) ? byId.get(s.id) : null));
  }

  // ------------------------------------------------------------- layout
  // Pure geometry, hub at (0,0). Everything scales linearly with `u`.
  _layout(u, ring, pinned, hasBat, hasSolar, hasSB) {
    const D = 76 * u; // ring device diameter
    const r = D / 2;
    const hr = 46 * u; // house hub radius
    const rg = 42 * u; // grid and grid-fed loads (car charger)
    const pw = 80 * u; // pylon width
    const pTop = -32 * u; // pylon box top and bottom, relative to the grid wire row (the hub's y)
    const pBot = 64 * u;
    const bsz = EHC_BATTERY_SIZES[this._c && this._c.battery_scale] || EHC_BATTERY_SIZES.large;
    const bw = bsz[0] * u; // battery width
    const bh = bsz[1] * u; // battery height (large = twice the old 92 px circle)
    const gapV = 34 * u;
    const pad = 10 * u;
    const EX = 45; // half-angle (deg) of the empty wedge on the left, kept clear for the grid/battery wires
    const span = 360 - 2 * EX;
    const R1 = 1.85 * D;
    const R2 = R1 + D + 40 * u;
    const sigMin = (2 * Math.asin(Math.min(1, (D + 10 * u) / (2 * R1))) * 180) / Math.PI;
    const cap = Math.max(1, Math.floor(span / sigMin));
    const nIn = Math.min(ring.length, cap);
    const nOut = Math.min(ring.length - nIn, 2 * Math.max(0, nIn - 1)); // up to two outer nodes per gap
    const sig = nIn ? span / nIn : span;
    const rad = (d) => (d * Math.PI) / 180;

    const items = [];
    const mk = (dev, theta, R) => {
      if (!dev) return; // an idle load's held position: leave the space empty
      const t = rad(theta);
      items.push({ dev, R, ux: Math.cos(t), uy: Math.sin(t), x: R * Math.cos(t), y: R * Math.sin(t) });
    };
    for (let i = 0; i < nIn; i++) mk(ring[i], 180 + EX + (i + 0.5) * sig, R1);
    // outer ring: one connector per gap between inner nodes. With few outer nodes each gap
    // carries one straight spoke; beyond that, spokes switch to a trunk that forks into two curves.
    const G = Math.max(0, nIn - 1);
    const trunks = [];
    if (nOut > 0 && G > 0) {
      const counts = new Array(G).fill(nOut > G ? 1 : 0);
      const extra = nOut > G ? nOut - G : nOut;
      for (let j = 0; j < extra; j++) counts[Math.floor(((j + 0.5) * G) / extra)] += 1;
      const Rs = R1 + r + 8 * u; // split radius, just clear of the inner ring
      const dl = sig / 4;
      let k = nIn;
      for (let g = 0; g < G; g++) {
        const a = 180 + EX + (g + 1) * sig;
        if (counts[g] === 1) {
          mk(ring[k++], a, R2);
        } else if (counts[g] === 2) {
          const t = rad(a);
          const tr = { key: 'tr:' + g, ux: Math.cos(t), uy: Math.sin(t), Rs, entities: [] };
          for (const sgn of [-1, 1]) {
            const dv = ring[k++];
            if (!dv) continue;
            mk(dv, a + sgn * dl, R2);
            items[items.length - 1].fork = tr;
            tr.entities.push(dv.entity);
          }
          if (tr.entities.length) trunks.push(tr);
        }
      }
    }

    // Left column. Normally: solar, grid-fed loads (car charger), pylon (on the hub's row), battery.
    // When solar also feeds the battery directly it flips to: solar, battery, pylon, grid-fed loads, so the cable can reach.
    const flip = !!(hasBat && hasSB);
    let by0, by1; // battery top and bottom, relative to the grid wire row
    if (flip) {
      by1 = pTop - gapV;
      by0 = by1 - bh;
    } else {
      by0 = hasBat ? pBot + gapV : 0;
      by1 = by0 + bh;
    }
    const minLeft = items.length ? Math.min(...items.map((it) => it.x - r)) : -(hr + 10 * u);
    const xcBat = !hasBat ? 0 : flip ? -((14 * u - by1) / Math.tan((30 * Math.PI) / 180) + bw / 2) : -((by0 + 14 * u) / Math.tan((38 * Math.PI) / 180) + bw / 2); // keeps the battery wire shallow
    const xc = Math.min(minLeft - 34 * u - (hasBat ? bw / 2 : pw / 2), -(hr + pw / 2 + 40 * u), xcBat); // left column centre x
    const pins = pinned.map((dev, k) => ({ dev, k, x: xc, y: flip ? pBot + gapV + rg + k * (2 * rg + gapV) : pTop - gapV - rg - k * (2 * rg + gapV) }));

    // solar sits at the top of the column; when it also feeds the battery directly there is room for that cable
    const sw = 80 * u;
    const sh = 64 * u;
    let sol = null;
    if (hasSolar) {
      const topY = flip ? by0 : pins.length ? pTop - pins.length * (2 * rg + gapV) : pTop;
      sol = { w: sw, h: sh, t: topY - (flip ? 76 : 46) * u - sh };
    }

    const boxes = [];
    const addR = (x1, y1, x2, y2) => boxes.push([x1, y1, x2, y2]);
    const add = (x, y, rr) => addR(x - rr, y - rr, x + rr, y + rr);
    add(0, 0, hr);
    addR(xc - pw / 2, pTop, xc + pw / 2, pBot);
    if (hasBat) addR(xc - bw / 2, by0, xc + bw / 2, by1);
    pins.forEach((p) => add(p.x, p.y, rg));
    if (sol) addR(xc - sw / 2 - 8 * u, sol.t - 10 * u, xc + sw / 2 + 84 * u, sol.t + sh);
    items.forEach((it) => add(it.x, it.y, r));
    const minX = Math.min(...boxes.map((b) => b[0]));
    const maxX = Math.max(...boxes.map((b) => b[2]));
    const minY = Math.min(...boxes.map((b) => b[1]));
    const maxY = Math.max(...boxes.map((b) => b[3]));
    return {
      u, D, r, hr, rg, pw, pTop, pBot, bw, bh, by0, by1, flip, xc, sol, items, pins, trunks, R1, R2, dropped: ring.length - nIn - nOut,
      needW: maxX - minX + 2 * pad, H: maxY - minY + 2 * pad,
      ox: pad - minX, oy: pad - minY,
    };
  }

  _build(W, devs, slots) {
    const c = this._c;
    const hasBat = this._hasBattery();
    const ring = slots || devs.filter((d) => !d.pin);
    const pinned = devs.filter((d) => d.pin).slice(0, 4);

    const hasSolar = !!(c.solar || c.solar_battery);
    const hasSB = !!(c.solar_battery && hasBat);
    let L = this._layout(1, ring, pinned, hasBat, hasSolar, hasSB);
    const u = Math.max(0.55, Math.min(1, W / L.needW));
    if (u !== 1) L = this._layout(u, ring, pinned, hasBat, hasSolar, hasSB);
    const { D, r, hr, rg, pw, pTop, pBot, bw, bh, by0, by1, xc } = L;
    const sx = L.ox + Math.max(0, (W - L.needW) / 2); // hub x
    const sy = L.oy; // hub y
    const gx = sx + xc;

    this._gw.textContent = '';
    this._gd.textContent = '';
    this._stage.querySelectorAll('.node').forEach((n) => n.remove());
    // the battery element is kept across rebuilds (it is only repositioned), so its fill never resets or flashes
    if (!hasBat && this._battEl) {
      this._battEl.remove();
      this._battEl = null;
    }
    this._wires.clear();
    this._nodes.clear();
    this._layoutInfo = L;

    this._stage.style.height = Math.ceil(L.H) + 'px';
    this._svg.setAttribute('viewBox', `0 0 ${W} ${Math.ceil(L.H)}`);
    this._svg.setAttribute('preserveAspectRatio', 'none');
    this._stage.style.setProperty('--fsz', Math.max(8.5, 12.5 * u).toFixed(1) + 'px');
    this._stage.style.setProperty('--isz', Math.max(14, 22 * u).toFixed(1) + 'px');

    const col = c.colors;

    // ---- wires (path is drawn source -> sink; the sign of the flow picks the direction)
    this._addWire('grid', `M${gx + pw / 2} ${sy} L${sx - hr} ${sy}`);
    let batAng = 0;
    if (hasBat) {
      const bx = gx + bw / 2; // battery right edge: the wire to the house leaves from here, angled towards the hub
      const dx = sx - bx;
      const ay = L.flip
        ? Math.max(by0 + 14 * u, Math.min(by1 - 14 * u, -dx * Math.tan((34 * Math.PI) / 180)))
        : Math.min(by1 - 14 * u, Math.max(by0 + 14 * u, dx * Math.tan((34 * Math.PI) / 180)));
      const dist = Math.hypot(dx, ay);
      batAng = (Math.atan2(Math.abs(ay), dx) * 180) / Math.PI;
      this._addWire('bat', `M${bx} ${sy + ay} L${sx - (dx / dist) * hr} ${sy + (ay / dist) * hr}`); // battery -> house
      this._addWire('gb', L.flip ? `M${gx} ${sy + pTop} L${gx} ${sy + by1}` : `M${gx} ${sy + pBot} L${gx} ${sy + by0}`); // grid -> battery
      if (hasSB) this._addWire('sb', `M${gx} ${sy + L.sol.t + 62 * u} L${gx} ${sy + by0}`); // solar -> battery
    }
    L.pins.forEach((p) => {
      const y = sy + p.y;
      const key = 'd:' + p.dev.entity;
      const dir = L.flip ? 1 : -1; // pins sit below the pylon when flipped, above it otherwise
      const edge = L.flip ? sy + pBot : sy + pTop;
      if (p.k === 0) {
        this._addWire(key, `M${gx} ${edge} L${gx} ${y - dir * rg}`);
      } else {
        const tx = gx + rg + 12 * u; // shared trunk running along the right of the column
        const y1 = edge + dir * 12 * u;
        this._addWire(key, `M${gx} ${edge} L${gx} ${y1} L${tx} ${y1} L${tx} ${y} L${gx + rg} ${y}`);
      }
    });
    if (L.sol && c.solar) {
      // solar -> house. Straight when that clears the ring; otherwise out to the right of the column, down, and in
      // through the empty wedge on the left of the ring.
      const px = gx + L.sol.w / 2;
      const py = sy + L.sol.t + 40 * u;
      const dx = sx - px, dy = sy - py, dl = Math.hypot(dx, dy);
      const qx = sx - (dx / dl) * hr, qy = sy - (dy / dl) * hr;
      const seg2 = (qx - px) ** 2 + (qy - py) ** 2;
      const clear = L.items.every((it) => {
        const cx = sx + it.x, cy = sy + it.y;
        const t = Math.max(0, Math.min(1, ((cx - px) * (qx - px) + (cy - py) * (qy - py)) / seg2));
        return Math.hypot(px + (qx - px) * t - cx, py + (qy - py) * t - cy) > r + 12 * u;
      });
      if (clear) {
        this._addWire('sol', `M${px} ${py} L${qx} ${qy}`);
      } else {
        // out to the right of the column (clear of the car charger and its trunk), down, then a shallow run into the house
        const xb = gx + Math.max(rg, pw / 2, L.flip ? bw / 2 : 0) + (!L.flip && L.pins.length > 1 ? 34 : 18) * u; // clear of the loads' trunk
        const run = (deg) => {
          const yt = sy - Math.abs(sx - xb) * Math.tan((deg * Math.PI) / 180); // where the shallow run starts
          const d = Math.hypot(sx - xb, sy - yt);
          const H = [sx - ((sx - xb) / d) * hr, sy - ((sy - yt) / d) * hr];
          return { yt, H };
        };
        const free = (yt, H) => {
          const seg2 = (H[0] - xb) ** 2 + (H[1] - yt) ** 2;
          return L.items.every((it) => {
            const cx = sx + it.x, cy = sy + it.y;
            const t = Math.max(0, Math.min(1, ((cx - xb) * (H[0] - xb) + (cy - yt) * (H[1] - yt)) / seg2));
            return Math.hypot(xb + (H[0] - xb) * t - cx, yt + (H[1] - yt) * t - cy) > r + 12 * u;
          });
        };
        // the run into the house must stay steeper than the battery wire so the two never cross
        const minDeg = L.flip ? batAng + 8 : 14;
        let pick = run(Math.max(minDeg, 40));
        for (let deg = 42; deg >= minDeg; deg -= 2) {
          pick = run(deg);
          if (free(pick.yt, pick.H)) break;
        }
        const pts = [[px, py], [xb, py], [xb, pick.yt], pick.H];
        const rr = 18 * u;
        let d = `M${pts[0][0]} ${pts[0][1]}`;
        for (let i = 1; i < pts.length - 1; i++) {
          const [p0, p1, p2] = [pts[i - 1], pts[i], pts[i + 1]];
          const l1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          const k1 = Math.min(rr, l1 / 2), k2 = Math.min(rr, l2 / 2);
          d += ` L${p1[0] + ((p0[0] - p1[0]) / l1) * k1} ${p1[1] + ((p0[1] - p1[1]) / l1) * k1}`;
          d += ` Q${p1[0]} ${p1[1]} ${p1[0] + ((p2[0] - p1[0]) / l2) * k2} ${p1[1] + ((p2[1] - p1[1]) / l2) * k2}`;
        }
        d += ` L${pts[pts.length - 1][0]} ${pts[pts.length - 1][1]}`;
        this._addWire('sol', d);
      }
    }
    L.trunks.forEach((t) => {
      this._addWire(t.key, `M${sx + t.ux * hr} ${sy + t.uy * hr} L${sx + t.ux * t.Rs} ${sy + t.uy * t.Rs}`);
    });
    L.items.forEach((it) => {
      if (it.fork) {
        // curved branch from the trunk's split point out to the node
        const S = [sx + it.fork.ux * it.fork.Rs, sy + it.fork.uy * it.fork.Rs];
        const C = [sx + it.x, sy + it.y];
        const dv = Math.hypot(S[0] - C[0], S[1] - C[1]);
        const v = [(S[0] - C[0]) / dv, (S[1] - C[1]) / dv];
        const E = [C[0] + v[0] * r, C[1] + v[1] * r];
        const k = 0.5 * Math.hypot(E[0] - S[0], E[1] - S[1]);
        const c1 = [S[0] + it.fork.ux * k, S[1] + it.fork.uy * k];
        const c2 = [E[0] + v[0] * k, E[1] + v[1] * k];
        this._addWire('d:' + it.dev.entity, `M${S[0]} ${S[1]} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${E[0]} ${E[1]}`);
      } else {
        this._addWire(
          'd:' + it.dev.entity,
          `M${sx + it.ux * hr} ${sy + it.uy * hr} L${sx + it.x - it.ux * r} ${sy + it.y - it.uy * r}`
        );
      }
    });

    // ---- nodes
    this._addNode('home', sx, sy, hr * 2, { icon: 'mdi:home', color: col.grid, home: true, colors: col });
    this._addNode('grid', gx, sy, pw, {
      pylon: true, box: { l: gx - pw / 2, t: sy + pTop, w: pw, h: pBot - pTop }, color: col.grid, entity: c.grid,
    });
    if (hasBat) {
      this._addBattery(gx - bw / 2, sy + by0, bw, bh, { entity: c.battery_soc || c.battery_discharge || c.battery });
    }
    if (L.sol) {
      this._addNode('sol', gx, sy + L.sol.t + L.sol.h / 2, L.sol.w, {
        solar: true, box: { l: gx - L.sol.w / 2, t: sy + L.sol.t, w: L.sol.w, h: L.sol.h }, color: col.solar, entity: c.solar || c.solar_battery,
      });
      // one reading above each cable: the house cable leaves the right of the panel, the battery cable runs down to the battery
      if (c.solar) {
        // flipped layout: above the house cable, right of the panel; normal layout: centred under the panel
        const box = L.flip
          ? { l: gx + L.sol.w / 2 + 6 * u, t: sy + L.sol.t + 2 * u, w: 78 * u, h: 34 * u }
          : { l: gx - L.sol.w / 2, t: sy + L.sol.t + L.sol.h + 4 * u, w: L.sol.w, h: 34 * u };
        this._addNode('solh', 0, 0, 0, { rd: true, ctr: !L.flip, box, color: col.solar, entity: c.solar });
      }
      if (hasSB) {
        const midY = (sy + L.sol.t + 62 * u + sy + by0) / 2;
        this._addNode('solb', 0, 0, 0, {
          rd: true, box: { l: gx + 8 * u, t: midY - 17 * u, w: 62 * u, h: 34 * u }, color: col.solar, entity: c.solar_battery,
        });
      }
    }
    L.pins.forEach((p) => {
      this._addNode('d:' + p.dev.entity, gx, sy + p.y, rg * 2, {
        icon: p.dev.icon, color: col.grid, entity: p.dev.entity, label: p.dev.name, dropIconWhenSmall: true,
      });
    });
    L.items.forEach((it) => {
      this._addNode('d:' + it.dev.entity, sx + it.x, sy + it.y, D, {
        noIcon: true, color: it.dev.color, entity: it.dev.entity, label: it.dev.name,
      });
    });

    // freshly built nodes take their first values without fading in
    this._stage.classList.add('nofx');
    cancelAnimationFrame(this._nofx);
    this._nofx = requestAnimationFrame(() => (this._nofx = requestAnimationFrame(() => this._stage.classList.remove('nofx'))));
  }

  _addWire(key, d) {
    const path = document.createElementNS(SVGNS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'w');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('stroke', 'var(--divider-color,#555)');
    path.setAttribute('opacity', '0.6');
    this._gw.appendChild(path);
    const len = Math.max(1, path.getTotalLength());
    const n = Math.max(1, Math.round(len / this._c.pulse_spacing));
    const g = document.createElementNS(SVGNS, 'g');
    g.style.display = 'none';
    const dots = [];
    for (let i = 0; i < n; i++) {
      const dot = document.createElementNS(SVGNS, 'circle');
      dot.setAttribute('r', '3');
      dot.setAttribute('stroke-opacity', '0.3');
      dot.setAttribute('stroke-width', '5');
      g.appendChild(dot);
      dots.push(dot);
    }
    this._gd.appendChild(g);
    this._wires.set(key, {
      path, g, dots, len, n, spacing: len / n, phase: Math.random() * len,
      speed: 0, dir: 1, active: false, mixKey: '',
    });
  }

  _addNode(key, x, y, size, o) {
    const box = o.box || { l: x - size / 2, t: y - size / 2, w: size, h: size };
    const el = document.createElement('div');
    el.className = 'node idle' + (o.home ? ' home' : '') + (o.pylon ? ' pylon' : '') + (o.solar ? ' solar' : '') + (o.rd ? ' rd' : '') + (o.ctr ? ' ctr' : '');
    el.style.cssText = `left:${box.l}px;top:${box.t}px;width:${box.w}px;height:${box.h}px;--c:${o.color}`;
    el.innerHTML =
      '<div class="top"></div><ha-icon></ha-icon><div class="val"></div><div class="val2"></div><div class="sub"></div><div class="nm"></div>';
    let icon = el.querySelector('ha-icon');
    if (o.solar) {
      const box = document.createElement('div');
      box.style.cssText = `width:100%;height:${64 * this._layoutInfo.u}px;flex:none`;
      icon.replaceWith(box);
      icon = box;
    } else if (o.pylon) {
      const holder = document.createElement('div');
      holder.innerHTML = ehcPylonSvg();
      const svg = holder.firstElementChild;
      svg.style.width = '100%';
      svg.style.height = 64 * this._layoutInfo.u + 'px';
      icon.replaceWith(svg);
      icon = svg;
    } else {
      // on very narrow screens the car charger drops its icon so the text still fits the circle
      if (o.icon) icon.setAttribute('icon', o.icon);
      if (!o.icon || o.noIcon || (o.dropIconWhenSmall && this._layoutInfo.u < 0.75)) icon.style.display = 'none';
    }
    let segs = null;
    if (o.home) {
      // ring round the house showing where its power comes from: one arc per source, length = share
      const sz = size;
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('class', 'src');
      svg.setAttribute('width', sz);
      svg.setAttribute('height', sz);
      svg.setAttribute('viewBox', `0 0 ${sz} ${sz}`);
      segs = [o.colors.grid, o.colors.battery, o.colors.solar].map((colr) => {
        const ci = document.createElementNS(ns, 'circle');
        ci.setAttribute('cx', sz / 2);
        ci.setAttribute('cy', sz / 2);
        ci.setAttribute('r', sz / 2 - 2);
        ci.setAttribute('pathLength', '100');
        ci.setAttribute('stroke', colr);
        ci.setAttribute('transform', `rotate(-90 ${sz / 2} ${sz / 2})`);
        ci.setAttribute('stroke-dasharray', '0 100');
        svg.appendChild(ci);
        return ci;
      });
      el.appendChild(svg);
    }
    if (o.label) {
      const text = ehcSplitLabel(o.label, o.noIcon ? 3 : 2);
      const longest = Math.max(...text.split('\n').map((l) => l.length));
      const base = longest <= 7 ? 10.5 : longest <= 9 ? 9.5 : longest <= 11 ? 8.5 : 7.5;
      const nm = el.querySelector('.nm');
      nm.textContent = text;
      nm.style.setProperty('--nsz', (base * Math.max(0.75, this._layoutInfo.u)).toFixed(1) + 'px');
      nm.style.setProperty('--nl', Math.max(2, text.split('\n').length));
      nm.style.maxWidth = Math.round(size * 0.8) + 'px';
      el.title = o.label;
    }
    if (o.entity) {
      el.addEventListener('click', () =>
        this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: o.entity } }))
      );
    }
    this._stage.appendChild(el);
    this._nodes.set(key, {
      el, icon, val: el.querySelector('.val'), val2: el.querySelector('.val2'),
      top: el.querySelector('.top'), sub: el.querySelector('.sub'), segs,
    });
  }

  _addBattery(l, t, w, h, o) {
    const u = this._layoutInfo.u;
    let el = this._battEl;
    if (!el || !el.isConnected) {
      el = document.createElement('div');
      el.className = 'batt';
      el.innerHTML =
        '<div class="nub"></div><div class="body">' +
        '<div class="fillwrap"><div class="fill"><div class="sheen"></div><div class="sheen b"></div></div></div>' +
        '<svg class="bolt" viewBox="0 0 24 24"><path d="M7 2v11h3v9l7-12h-4l4-8z"/></svg>' +
        '<div class="txt"><div class="pct"></div><div class="kw"></div></div></div>';
      if (o.entity) {
        el.addEventListener('click', () =>
          this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: o.entity } }))
        );
      }
      this._stage.appendChild(el);
      this._battEl = el;
    }
    // geometry only: never touch the colour / fill custom properties so the element keeps its state
    el.style.left = l + 'px';
    el.style.top = t + 'px';
    el.style.width = w + 'px';
    el.style.height = h + 'px';
    el.style.setProperty('--nh', (10 * u).toFixed(1) + 'px');
    el.style.setProperty('--bsc', Math.min(1, w / (112 * u)).toFixed(3)); // text shrinks with a smaller battery
    el.title = this._t('battery');
    // while charging the whole fill is `charge_shimmer` (purple); the shimmer bands sweeping through it are a lighter tint of it
    const hi = ehcTint(this._c.colors.charge_shimmer, 0.6);
    el.style.setProperty('--sh0', ehcRgba(hi, 0));
    el.style.setProperty('--shc', ehcRgba(hi, 0.75));
    el.style.setProperty('--shc2', ehcRgba(hi, 0.55));
    this._nodes.set('battery', {
      el, fill: el.querySelector('.fill'), pct: el.querySelector('.pct'), kw: el.querySelector('.kw'),
    });
  }

  // -------------------------------------------------------------- state
  _apply(h, devs) {
    const c = this._c;
    const thr = c.flow_min; // grid / battery / solar wires and readouts
    const dthr = c.hide_below; // ring loads only
    const col = c.colors;
    const hasBat = this._hasBattery();

    let G = ehcWatts(h, c.grid) || 0;
    if (c.grid_invert) G = -G;

    // battery: separate "into battery" and "out to house" sensors (or a single signed one as a fallback)
    let chg = 0;
    let dis = 0;
    if (c.battery_charge || c.battery_discharge) {
      chg = Math.max(0, ehcWatts(h, c.battery_charge) || 0);
      dis = Math.max(0, ehcWatts(h, c.battery_discharge) || 0);
    } else if (c.battery) {
      let B = ehcWatts(h, c.battery) || 0;
      if (c.battery_invert) B = -B;
      dis = Math.max(0, B);
      chg = Math.max(0, -B);
    }
    const soc = c.battery_soc ? parseFloat(h.states[c.battery_soc]?.state) : NaN;

    const S = c.solar ? Math.max(0, ehcWatts(h, c.solar) || 0) : 0; // solar -> house
    const SB = c.solar_battery && hasBat ? Math.max(0, ehcWatts(h, c.solar_battery) || 0) : 0; // solar -> battery, direct
    const ws = devs.map((d) => Math.max(0, ehcWatts(h, d.entity) || 0));
    const pinned = devs.reduce((a, d, i) => a + (d.pin ? ws[i] : 0), 0);

    // grid power is split: pinned loads and battery charging come straight off the grid;
    // whatever is left feeds the house hub (negative = exporting through the hub)
    const gridToBat = Math.max(0, chg - SB); // the rest of the charging comes off the grid
    const toHub = G - pinned - gridToBat;
    const hubLoad = Math.max(0, toHub + S + dis); // solar feeds the house directly


    // the wires to the loads keep their original grid / battery colour mix; only the solar wire is yellow
    const sup = [
      [Math.max(0, toHub), col.grid],
      [dis, col.battery],
    ].filter((s) => s[0] > 0);
    const supTot = sup.reduce((a, s) => a + s[0], 0);
    const mix = supTot > 0 ? sup.map((s) => [s[0] / supTot, s[1]]) : [[1, col.grid]];
    const hubColor = [[Math.max(0, toHub), col.grid], [dis, col.battery], [S, col.solar]].reduce((a, b) => (b[0] > a[0] ? b : a))[1];

    // ---- wires
    this._flow('grid', toHub, toHub >= 0 ? [[1, col.grid]] : [[1, col.battery]]);
    if (c.solar) this._flow('sol', S, [[1, col.solar]]);
    this._flow('bat', dis, [[1, col.battery]]);
    this._flow('gb', gridToBat, [[1, col.grid]]);
    if (SB > 0 || c.solar_battery) this._flow('sb', SB, [[1, col.solar]]);
    devs.forEach((d, i) => this._flow('d:' + d.entity, ws[i], d.pin ? [[1, col.grid]] : mix, dthr));
    ((this._layoutInfo && this._layoutInfo.trunks) || []).forEach((t) => {
      const tot = t.entities.reduce((a, e) => a + Math.max(0, ws[devs.findIndex((d) => d.entity === e)] || 0), 0);
      this._flow(t.key, tot, mix, dthr);
    });

    // ---- pylon colour from the incoming current (import only; exporting stays blue)
    let gridColor = col.grid;
    if (G >= thr) {
      let amps = null;
      if (c.grid_current) {
        // one sensor, or a list of per-phase sensors: the busiest phase counts
        const ids = Array.isArray(c.grid_current) ? c.grid_current : [c.grid_current];
        const vals = ids.map((id) => parseFloat(h.states[id]?.state)).filter((v) => !isNaN(v)).map(Math.abs);
        if (vals.length) amps = Math.max(...vals);
      }
      if (amps === null) {
        // no current sensor: assume the load is shared evenly across `phases`
        const vs = typeof c.grid_voltage === 'string' ? parseFloat(h.states[c.grid_voltage]?.state) : c.grid_voltage;
        const ph = [1, 2, 3].includes(Number(c.phases)) ? Number(c.phases) : 1;
        amps = G / ((vs > 0 ? vs : 230) * ph);
      }
      // `grid_bands` (explicit amps) overrides the default fuse-relative bands
      const bands = (c.grid_bands || EHC_GRID_BANDS.map(([f, col2]) => [f * (c.fuse_rating > 0 ? c.fuse_rating : 100), col2])).slice().sort((a, b) => b[0] - a[0]);
      const hit = bands.find((b) => amps > b[0]);
      if (hit) gridColor = hit[1];
    }

    // ---- nodes
    const sn = this._nodes.get('sol');
    if (sn) {
      // the icon shows the whole array's output against its total capacity
      const tot = S + SB;
      const smax = c.solar_max_power > 0 ? c.solar_max_power : 6000;
      const q = tot >= thr ? Math.max(1, Math.round(Math.min(1, tot / smax) * 50)) : 0; // redraw only on visible change
      if (sn.q !== q) {
        sn.q = q;
        this._uid = this._uid || Math.random().toString(36).slice(2, 7);
        sn.icon.innerHTML = ehcSolarSvg(q / 50, this._uid, col.solar);
      }
      sn.el.classList.toggle('on', tot >= thr);
      sn.el.classList.toggle('idle', tot < thr);
      this._node('solh', { val: ehcFmt(S), valColor: S >= thr ? col.solar : '', sub: c.solar_battery ? this._t('to_house') : this._t('solar'), active: S >= thr });
      this._node('solb', { val: ehcFmt(SB), valColor: SB >= thr ? col.solar : '', sub: this._t('to_battery'), active: SB >= thr });
    }
    const hn = this._nodes.get('home');
    if (hn && hn.segs) {
      const parts = [Math.max(0, toHub), dis, S];
      const tot = parts.reduce((a, b) => a + b, 0);
      let at = 0;
      hn.segs.forEach((ci, i) => {
        const len = tot > 0 ? (parts[i] / tot) * 100 : i === 0 ? 100 : 0; // nothing supplying: ring stays grid colour
        ci.setAttribute('stroke-dasharray', `${len.toFixed(2)} ${(100 - len).toFixed(2)}`);
        ci.setAttribute('stroke-dashoffset', (-at).toFixed(2));
        at += len;
      });
    }
    this._node('home', { val: ehcFmt(hubLoad), sub: this._t('house'), active: true, color: hubColor });
    this._node('grid', {
      val: (G >= thr ? '→ ' : G <= -thr ? '← ' : '') + ehcFmt(G),
      sub: this._t('grid'),
      color: gridColor,
      active: Math.abs(G) >= thr,
    });
    if (hasBat) {
      // outline: green unless discharging; it then runs towards red as the discharge approaches `inverter_limit`.
      // The fill colour follows the state of charge. The reading is whichever of charge / discharge is flowing.
      const f = Math.min(1, dis / (c.inverter_limit > 0 ? c.inverter_limit : 11000));
      const charging = chg >= thr;
      this._battery({
        soc,
        fill: charging ? c.colors.charge_shimmer : c.colors.battery_fill || ehcFillColor(soc), // purple while charging, else by state of charge (colors.battery_fill forces one fixed colour)
        color: `hsl(${Math.round(120 * (1 - f))} 90% 50%)`,
        glow: 6 + 16 * f,
        charging,
        kw: charging ? '↓ ' + ehcFmt(chg) : dis >= thr ? '↑ ' + ehcFmt(dis) : '0 W',
        cd: 2.4 - 1.6 * f, // charging sweep gets faster with the charge rate
      });
    }
    devs.forEach((d, i) => {
      // background glow grows with power up to `device_glow_max`
      const f = Math.min(1, ws[i] / (c.device_glow_max > 0 ? c.device_glow_max : 2000));
      this._node('d:' + d.entity, { val: ehcFmt(ws[i]), active: ws[i] >= dthr, glow: d.pin ? null : { blur: 4 + 30 * f, spread: -2 + 6 * f } });
    });
  }

  _battery(o) {
    const n = this._nodes.get('battery');
    if (!n) return;
    n.el.style.setProperty('--bc', o.color);
    n.el.style.setProperty('--fc', o.fill);
    n.el.style.setProperty('--gl', o.glow.toFixed(1) + 'px');
    n.el.style.setProperty('--cd', o.cd.toFixed(2) + 's');
    n.fill.style.height = (isNaN(o.soc) ? 0 : Math.max(0, Math.min(100, o.soc))) + '%';
    n.pct.textContent = isNaN(o.soc) ? '–' : Math.round(o.soc) + '%';
    n.kw.textContent = o.kw;
    n.el.classList.toggle('charging', !!o.charging);
  }

  _node(key, o) {
    const n = this._nodes.get(key);
    if (!n) return;
    n.val.textContent = o.val;
    n.val.style.color = o.valColor || '';
    n.val2.textContent = o.val2 || '';
    n.val2.style.display = o.val2 ? '' : 'none';
    n.val2.style.color = o.val2Color || '';
    n.sub.textContent = o.sub || '';
    n.sub.style.display = o.sub ? '' : 'none';
    n.top.textContent = o.top || '';
    n.top.style.display = o.top ? '' : 'none';
    if (o.icon && n.icon.getAttribute('icon') !== o.icon) n.icon.setAttribute('icon', o.icon);
    if (o.color) n.el.style.setProperty('--c', o.color);
    if (o.glow) {
      n.el.style.setProperty('--ng', o.glow.blur.toFixed(1) + 'px');
      n.el.style.setProperty('--ngs', o.glow.spread.toFixed(1) + 'px');
    }
    n.el.classList.toggle('idle', !o.active);
    n.el.classList.toggle('on', !!o.active);
  }

  _flow(key, flow, mix, min) {
    const w = this._wires.get(key);
    if (!w) return;
    const c = this._c;
    const a = Math.abs(flow);
    const active = a >= (min !== undefined ? min : c.flow_min);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    w.active = active;
    w.dir = flow >= 0 ? 1 : -1;
    // pulse speed grows with power: ~29 px/s at 100 W, ~65 at 1 kW, ~160 at 8 kW
    w.speed = active && !reduce ? c.speed * (12 + 52.5 * Math.sqrt(a / 1000)) : 0;
    w.g.style.display = active ? '' : 'none';
    const r = 2.5 + Math.min(1.8, a / 6000);
    const mixKey = mix.map((m) => m[1] + m[0].toFixed(2)).join(',') + '|' + r.toFixed(1);
    if (mixKey !== w.mixKey) {
      w.mixKey = mixKey;
      w.dots.forEach((dot, i) => {
        const colr = ehcColorAt(mix, (i + 0.5) / w.n);
        dot.setAttribute('fill', colr);
        dot.setAttribute('stroke', colr);
        dot.setAttribute('r', r.toFixed(1));
      });
    }
    w.path.setAttribute('stroke', active ? mix.reduce((x, y) => (y[0] > x[0] ? y : x))[1] : 'var(--divider-color,#555)');
    w.path.setAttribute('opacity', active ? '0.45' : '0.6');
    if (active) this._place(w);
  }

  // ---------------------------------------------------------- animation
  _place(w) {
    for (let i = 0; i < w.n; i++) {
      let d = (w.phase + i * w.spacing) % w.len;
      if (w.dir < 0) d = w.len - d;
      const p = w.path.getPointAtLength(d);
      const dot = w.dots[i];
      dot.setAttribute('cx', p.x.toFixed(1));
      dot.setAttribute('cy', p.y.toFixed(1));
      dot.setAttribute('opacity', Math.min(1, d / 10, (w.len - d) / 10).toFixed(2));
    }
  }

  _tick(t) {
    this._raf = requestAnimationFrame(this._tickBound);
    const dt = this._last ? Math.min(0.1, (t - this._last) / 1000) : 0;
    this._last = t;
    if (!dt) return;
    for (const w of this._wires.values()) {
      if (!w.active || !w.speed) continue;
      w.phase = (w.phase + w.speed * dt) % w.len;
      this._place(w);
    }
  }
}

// ------------------------------------------------------------------ visual editor
const EHC_ENT = { entity: { domain: 'sensor' } };
const EHC_NUM = (min, max, unit, step) => ({ number: { min, max, step: step || 1, mode: 'box', ...(unit ? { unit_of_measurement: unit } : {}) } });
const EHC_EDITOR_SCHEMA = [
  { name: 'title', selector: { text: {} } },
  {
    type: 'expandable', name: '', title: 'Grid', expanded: true,
    schema: [
      { name: 'grid', required: true, selector: EHC_ENT },
      { name: 'grid_invert', selector: { boolean: {} } },
      { name: 'fuse_rating', selector: EHC_NUM(10, 300, 'A') },
      { name: 'grid_current', selector: { entity: { domain: 'sensor', multiple: true } } },
      { name: 'phases', selector: EHC_NUM(1, 3) },
    ],
  },
  {
    type: 'expandable', name: '', title: 'Battery', expanded: true,
    schema: [
      { name: 'battery_charge', selector: EHC_ENT },
      { name: 'battery_discharge', selector: EHC_ENT },
      { name: 'battery_soc', selector: EHC_ENT },
      { name: 'inverter_limit', selector: EHC_NUM(500, 100000, 'W', 100) },
      { name: 'battery_scale', selector: { select: { mode: 'dropdown', options: [{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }] } } },
    ],
  },
  {
    type: 'expandable', name: '', title: 'Solar', expanded: true,
    schema: [
      { name: 'solar', selector: EHC_ENT },
      { name: 'solar_battery', selector: EHC_ENT },
      { name: 'solar_max_power', selector: EHC_NUM(100, 100000, 'W', 100) },
    ],
  },
  {
    type: 'expandable', name: '', title: 'Display and behaviour', expanded: false,
    schema: [
      { name: 'auto_discover', selector: { boolean: {} } },
      { name: 'max_auto', selector: EHC_NUM(0, 19) },
      { name: 'auto_hold', selector: EHC_NUM(0, 3600, 's') },
      { name: 'slot_hold_minutes', selector: EHC_NUM(0, 1440, 'min') },
      { name: 'hide_below', selector: EHC_NUM(0, 500, 'W') },
      { name: 'flow_min', selector: EHC_NUM(0, 500, 'W') },
      { name: 'device_glow_max', selector: EHC_NUM(100, 20000, 'W', 100) },
      { name: 'speed', selector: EHC_NUM(0.1, 5, '', 0.1) },
    ],
  },
  {
    type: 'expandable', name: '', title: 'Labels (leave blank to use the Home Assistant language)', expanded: false,
    schema: ['house', 'grid', 'battery', 'solar', 'to_house', 'to_battery'].map((k) => ({ name: 'label_' + k, selector: { text: {} } })),
  },
];
const EHC_LABEL_KEYS = ['house', 'grid', 'battery', 'solar', 'to_house', 'to_battery'];
const EHC_EDITOR_DEFAULTS = {
  phases: 1, battery_scale: 'large', slot_hold_minutes: 30, grid_invert: false, fuse_rating: 100, inverter_limit: 11000, solar_max_power: 6000, auto_discover: false,
  max_auto: 6, auto_hold: 120, hide_below: 5, flow_min: 5, device_glow_max: 2000, speed: 1,
};
const EHC_EDITOR_LABELS = {
  title: 'Title', grid: 'Grid power sensor (W)', grid_invert: 'Grid sensor is + for export', fuse_rating: 'Incoming fuse rating',
  grid_current: 'Grid current sensor(s) (A, optional; several = per phase)', phases: 'Grid phases (used when no current sensor)',
  battery_scale: 'Battery size', slot_hold_minutes: 'Keep an idle device\'s position for',
  label_house: 'House label', label_grid: 'Grid label', label_battery: 'Battery label', label_solar: 'Solar label', label_to_house: '"to house" label', label_to_battery: '"to battery" label', battery_charge: 'Battery charge power (into battery, W)',
  battery_discharge: 'Battery discharge power (out to house, W)', battery_soc: 'Battery state of charge (%)',
  inverter_limit: 'Inverter limit', solar: 'Solar to house (W)', solar_battery: 'Solar direct to battery (W, optional)', solar_max_power: 'Total solar array capacity',
  auto_discover: 'Auto-discover other power sensors', max_auto: 'Maximum auto-discovered devices',
  auto_hold: 'Keep idle devices visible for', hide_below: 'Loads: treat power below this as idle', flow_min: 'Grid, battery and solar wires: idle below', device_glow_max: 'Device glow is strongest at',
  speed: 'Pulse speed multiplier', entity: 'Device power sensor (W)', name: 'Name (optional)', icon: 'Icon (grid-fed only)',
  source_grid: 'Fed from the grid (like the car charger)', always_show: 'Always show (never auto-hide)',
};
const EHC_DEVICE_SCHEMA = [
  { name: 'entity', required: true, selector: EHC_ENT },
  { type: 'grid', name: '', schema: [{ name: 'name', selector: { text: {} } }, { name: 'icon', selector: { icon: {} } }] },
  { type: 'grid', name: '', schema: [{ name: 'source_grid', selector: { boolean: {} } }, { name: 'always_show', selector: { boolean: {} } }] },
];
const ehcDevToForm = (d) => {
  d = typeof d === 'string' ? { entity: d } : d || {};
  const { source, ...rest } = d;
  return { ...rest, source_grid: source === 'grid' };
};
const ehcFormToDev = (f) => {
  const { source_grid, ...rest } = f;
  const o = {};
  Object.entries(rest).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '' && v !== false) o[k] = v;
  });
  if (source_grid) o.source = 'grid';
  return Object.keys(o).length === 1 && o.entity ? o.entity : o;
};

class EnergyHubCardEditor extends HTMLElement {
  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    this._cfg = {};
  }

  setConfig(config) {
    this._cfg = config || {};
    if (!this._main) this._build();
    this._sync();
  }

  set hass(h) {
    this._hass = h;
    if (this._main) this._main.hass = h;
    (this._rows || []).forEach((r) => (r.form.hass = h));
  }

  _label = (s) => EHC_EDITOR_LABELS[s.name] || s.title || s.name;

  _build() {
    this._root.innerHTML = `
      <style>
        :host{display:block}
        h4{margin:18px 0 6px;font-size:1em;font-weight:500}
        .dev{border:1px solid var(--divider-color,#444);border-radius:10px;padding:8px 10px;margin:8px 0}
        .bar{display:flex;gap:6px;justify-content:flex-end;margin-top:2px}
        button{font:inherit;cursor:pointer;border:1px solid var(--divider-color,#555);background:transparent;
               color:var(--primary-text-color);border-radius:8px;padding:4px 10px}
        button.add{margin-top:4px;border-color:var(--primary-color,#03a9f4);color:var(--primary-color,#03a9f4)}
        button:disabled{opacity:.4;cursor:default}
        .hint{color:var(--secondary-text-color);font-size:.85em;margin:2px 0 6px}
      </style>
      <div class="main"></div>
      <h4>Devices</h4>
      <div class="hint">Listed devices hide automatically when idle unless marked "Always show" or "Fed from the grid". Order sets their colours.</div>
      <div class="devs"></div>
      <button class="add" type="button">+ Add device</button>
      <div class="hint" style="margin-top:14px">Colours, <code>exclude</code> and other advanced options can be set in the YAML editor.</div>`;
    this._main = document.createElement('ha-form');
    this._main.schema = EHC_EDITOR_SCHEMA;
    this._main.computeLabel = this._label;
    this._main.hass = this._hass;
    this._main.addEventListener('value-changed', (e) => this._mainChanged(e.detail.value));
    this._root.querySelector('.main').appendChild(this._main);
    this._devsEl = this._root.querySelector('.devs');
    this._root.querySelector('.add').addEventListener('click', () => {
      this._emit({ ...this._cfg, devices: [...this._devices(), { entity: '' }] });
    });
    this._rows = [];
  }

  _devices() {
    return Array.isArray(this._cfg.devices) ? this._cfg.devices : [];
  }

  _sync() {
    const data = { ...EHC_EDITOR_DEFAULTS, ...this._cfg };
    if (typeof data.grid_current === 'string') data.grid_current = [data.grid_current];
    EHC_LABEL_KEYS.forEach((k) => (data['label_' + k] = (this._cfg.labels || {})[k] || ''));
    this._main.data = data;
    const devs = this._devices();
    // rebuild the device rows only when their number changes, so typing is never interrupted
    if (this._rows.length !== devs.length) {
      this._devsEl.textContent = '';
      this._rows = devs.map((_, i) => this._makeRow(i, devs.length));
    }
    this._rows.forEach((r, i) => (r.form.data = ehcDevToForm(devs[i])));
  }

  _makeRow(i, n) {
    const el = document.createElement('div');
    el.className = 'dev';
    const form = document.createElement('ha-form');
    form.schema = EHC_DEVICE_SCHEMA;
    form.computeLabel = this._label;
    form.hass = this._hass;
    form.addEventListener('value-changed', (e) => {
      const devs = this._devices().slice();
      devs[i] = ehcFormToDev(e.detail.value);
      this._emit({ ...this._cfg, devices: devs });
    });
    const bar = document.createElement('div');
    bar.className = 'bar';
    const mk = (txt, title, fn, dis) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = txt;
      b.title = title;
      b.disabled = !!dis;
      b.addEventListener('click', fn);
      bar.appendChild(b);
    };
    const move = (j) => {
      const devs = this._devices().slice();
      [devs[i], devs[j]] = [devs[j], devs[i]];
      this._emit({ ...this._cfg, devices: devs });
    };
    mk('▲', 'Move up', () => move(i - 1), i === 0);
    mk('▼', 'Move down', () => move(i + 1), i === n - 1);
    mk('Remove', 'Remove this device', () => {
      const devs = this._devices().slice();
      devs.splice(i, 1);
      this._emit({ ...this._cfg, devices: devs });
    });
    el.append(form, bar);
    this._devsEl.appendChild(el);
    return { el, form };
  }

  _mainChanged(value) {
    const out = { ...this._cfg };
    const keys = [];
    const walk = (sch) => sch.forEach((f) => (f.schema ? walk(f.schema) : f.name && keys.push(f.name)));
    walk(EHC_EDITOR_SCHEMA);
    keys.forEach((k) => {
      const v = value[k];
      const dflt = EHC_EDITOR_DEFAULTS[k];
      if (v === undefined || v === null || v === '') delete out[k];
      else if (v === dflt && !(k in this._cfg)) delete out[k]; // don't write untouched defaults
      else out[k] = v;
    });
    // per-phase current sensors: a single one is stored as a plain entity id
    if (Array.isArray(out.grid_current)) {
      if (!out.grid_current.length) delete out.grid_current;
      else if (out.grid_current.length === 1) out.grid_current = out.grid_current[0];
    }
    const labels = {};
    EHC_LABEL_KEYS.forEach((k) => {
      const v = value['label_' + k];
      if (v) labels[k] = v;
    });
    delete out.labels;
    if (Object.keys(labels).length) out.labels = labels;
    EHC_LABEL_KEYS.forEach((k) => delete out['label_' + k]);
    this._emit(out);
  }

  _emit(config) {
    if (Array.isArray(config.devices) && !config.devices.length) delete config.devices;
    this._cfg = config;
    this._sync();
    this.dispatchEvent(new CustomEvent('config-changed', { detail: { config }, bubbles: true, composed: true }));
  }
}
customElements.define('energy-hub-card-editor', EnergyHubCardEditor);

customElements.define('energy-hub-card', EnergyHubCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'energy-hub-card',
  name: 'Energy Hub',
  description: 'Hub-and-spoke power flow with rings of loads, animated pulses scaled to power, and grid-fed loads.',
});
