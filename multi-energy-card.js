/*
 * multi-energy-card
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
 * Install: copy to /config/www/multi-energy-card.js
 * Settings > Dashboards > Resources > /local/multi-energy-card.js (JavaScript module)
 */

const MEC_COLORS = { grid: '#4e8cff', battery: '#2ecc9a', charge: '#ff6b81', charge_shimmer: '#b44cff', solar: '#ffd23a' };
// pylon colour by incoming current as a fraction of the main fuse rating (`fuse_rating`): blue normally, then the
// colour of the highest band passed. With the default 100 A fuse these are 30 / 60 / 75 / 85 A.
const MEC_GRID_BANDS = [
  [0.85, '#b45fe0'], // purple
  [0.75, '#ff2a2a'], // red
  [0.6, '#ffaa00'], // amber
  [0.3, '#ffdd00'], // yellow
];

// battery fill colour by state of charge: blended smoothly between these points (100 % at the top, red at 10 % and below)
const MEC_FILL_STOPS = [
  [100, '#00bb44'], // rich green
  [75, '#aaee00'], // yellow-green
  [55, '#ffdd00'], // yellow
  [40, '#ffaa00'], // amber
  [25, '#ff6600'], // orange
  [10, '#ff0000'], // pure red (10 % down to 0 %)
];
const MEC_PALETTE = ['#e86bbd', '#c9d046', '#b45fe0', '#35c0b3', '#ff8a65', '#7fb4ff', '#a5d6a7', '#ffd54f', '#e57373', '#4fc3f7', '#aed581', '#ba68c8'];
const SVGNS = 'http://www.w3.org/2000/svg';

const mecUnitMul = (hass, id) => {
  const u = String((hass.states[id] && hass.states[id].attributes.unit_of_measurement) || '').toLowerCase();
  return u === 'kw' ? 1000 : u === 'mw' ? 1e6 : 1;
};
// a round step (1, 2 or 5 x 10^n) for axis ticks
const mecNice = (raw) => {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
};
const mecWatts = (hass, id) => {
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
const mecCleanName = (n) => {
  if (!n) return n;
  const t = n.replace(/[\s_:-]*\bpower\b\s*$/i, '').trim();
  return t || n;
};

const mecPretty = (id) => String(id).replace(/[_-]+/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()); // living_room -> Living Room

// names of two or more words go over two lines, split as evenly as possible ("Garage booster" -> "Garage / booster").
// Also treats underscores as natural word breaks ("R730_Power1" -> "R730 / Power1").
const mecSplitLabel = (n, maxLines = 2) => {
  const raw = String(n).trim();
  const w = raw.replace(/([a-zA-Z0-9])_([a-zA-Z0-9])/g, '$1 $2').split(/\s+/).filter(Boolean);
  if (w.length < 2) return raw;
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

const mecFmt = (w, d = 1) => (Math.abs(w) >= 1000 ? (Math.abs(w) / 1000).toFixed(d) + ' kW' : Math.round(Math.abs(w)) + ' W');

const mecBatteryIcon = (soc, charging) => {
  if (isNaN(soc)) return charging ? 'mdi:battery-charging' : 'mdi:battery';
  const n = Math.round(soc / 10) * 10;
  if (n <= 0) return charging ? 'mdi:battery-charging-outline' : 'mdi:battery-outline';
  if (n >= 100) return charging ? 'mdi:battery-charging-100' : 'mdi:battery';
  return `mdi:battery${charging ? '-charging' : ''}-${n}`;
};

const mecRgba = (hex, a) => 'rgba(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',') + ',' + a + ')';
const mecTint = (hex, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) + (255 - parseInt(hex.slice(i, i + 2), 16)) * t).toString(16).padStart(2, '0')).join('');
const mecHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mecLuminance = (col) => {
  const s = String(col || '');
  const m = s.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  const [r, g, b] = m ? [+m[1], +m[2], +m[3]] : /^#[0-9a-f]{6}$/i.test(s) ? mecHex(s) : [100, 100, 100];
  return 0.299 * r + 0.587 * g + 0.114 * b;
};
const mecFillColor = (soc) => {
  const st = MEC_FILL_STOPS;
  if (isNaN(soc)) return st[0][1];
  if (soc >= st[0][0]) return st[0][1];
  const last = st[st.length - 1];
  if (soc <= last[0]) return last[1];
  for (let i = 0; i < st.length - 1; i++) {
    const [hiP, hiC] = st[i];
    const [loP, loC] = st[i + 1];
    if (soc <= hiP && soc >= loP) {
      const t = (soc - loP) / (hiP - loP);
      const a = mecHex(loC);
      const b = mecHex(hiC);
      return 'rgb(' + a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(',') + ')';
    }
  }
  return last[1];
};

const mecColorAt = (mix, f) => {
  let acc = 0;
  for (const [frac, color] of mix) {
    acc += frac;
    if (f <= acc) return color;
  }
  return mix[mix.length - 1][1];
};

// solar panel, 80 x 64 viewBox, drawn like the pylon. `f` (0..1) is the share of the array's maximum output:
// the sun grows, its rays lengthen and brighten, light beams appear and the cells fill with colour from the sun's corner
const mecMixHex = (c1, c2, t) => {
  const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const a = p(c1);
  const b = p(c2);
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('');
};
const mecSolarSvg = (f, uid, sun) => {
  const lerp = (a, b, t) => a + (b - a) * t;
  const on = f > 0.005;
  const col = on ? mecMixHex(mecMixHex(sun, '#000000', 0.2), sun, Math.min(1, f * 1.4)) : '#5f6b7a';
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
    `><defs><radialGradient id="mecsg${uid}"><stop offset="0" stop-color="${sun}" stop-opacity=".9"/><stop offset="1" stop-color="${sun}" stop-opacity="0"/></radialGradient></defs>` +
    (on ? `<circle cx="${sx}" cy="${sy}" r="${(rad + 9 + 8 * f).toFixed(1)}" fill="url(#mecsg${uid})" stroke="none" opacity="${(0.25 + 0.6 * f).toFixed(2)}"/>` : '') +
    `<circle cx="${sx}" cy="${sy}" r="${rad.toFixed(1)}" fill="${on ? sun : 'none'}" fill-opacity="${(0.3 + 0.7 * f).toFixed(2)}" stroke="${sc}"/>` +
    `<path d="${rays}" stroke="${sc}" stroke-opacity="${on ? (0.35 + 0.65 * f).toFixed(2) : 0.35}" stroke-width="1.6"/>` +
    (on ? `<path d="${beams}" stroke="${sun}" stroke-width="1" stroke-dasharray="2 3" stroke-opacity="${(f * 0.9).toFixed(2)}"/>` : '') +
    cells +
    `<polygon points="${[BL, BR, TR, TL].map((x) => x.join(',')).join(' ')}"/>` +
    `<path d="${grid}" stroke-width="1"/><path d="M34 52 V61 M22 62 H46"/></svg>`
  );
};

// transmission pylon, 80 x 64 viewBox; the wide lower cross-arm sits at y=32 where the grid wire leaves
const mecPylonSvg = () => {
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

// sleek wall-mounted hybrid inverter icon header (DC/AC wave indicator)
const mecInverterSvg = () =>
  `<svg viewBox="0 0 64 26" xmlns="${SVGNS}" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
  `<circle class="led" cx="10" cy="13" r="3" stroke="none"/>` +
  `<path d="M22 10 H31 M22 15 H25 M28 15 H31" stroke-width="1.8"/>` +
  `<path d="M36 18 L41 8" stroke-width="1.5" opacity=".55"/>` +
  `<path d="M44 13 Q47.5 7 51 13 T58 13" stroke-width="2"/>` +
  `</svg>`;

// sleek electrical distribution panel / breaker box header (3 mini circuit breakers)
const mecPanelSvg = () =>
  `<svg viewBox="0 0 64 20" xmlns="${SVGNS}" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">` +
  `<rect x="11" y="3" width="10" height="14" rx="2"/><line x1="14" y1="8" x2="18" y2="8" stroke-width="2.2"/><circle class="led" cx="16" cy="13.5" r="1.4" stroke="none"/>` +
  `<rect x="27" y="3" width="10" height="14" rx="2"/><line x1="30" y1="8" x2="34" y2="8" stroke-width="2.2"/><circle class="led" cx="32" cy="13.5" r="1.4" stroke="none"/>` +
  `<rect x="43" y="3" width="10" height="14" rx="2"/><line x1="46" y1="8" x2="50" y2="8" stroke-width="2.2"/><circle class="led" cx="48" cy="13.5" r="1.4" stroke="none"/>` +
  `</svg>`;
const mecIsVirtualPanel = (id) => typeof id === 'string' && id.startsWith('panel:');

// direct solar -> battery sensors: battery 1's `solar_battery` plus one optional `solar_battery` on each of `batteries:` 2 and 3
const mecSbList = (c) => [c.solar_battery, ...(Array.isArray(c.batteries) ? c.batteries.slice(0, 2).map((b) => b && b.solar_battery) : [])].filter(Boolean);
const mecHasInverter = (c) => !!(c && (c.inverter || c.inverter_power));
const c0 = (c) => [c.battery_scale, !!c.solar, mecSbList(c).length, mecHasInverter(c), c.layout_mode || 'radial', c.fit_screen !== false, Number(c.max_height) || 0, String(c.column_order || ''), c.house_position, c.subdevice_display || 'always', c.subdevice_other !== false].join(','); // config that changes the geometry
// Left column order, top to bottom. `column_order` takes a list or a comma-separated string of solar, battery, grid;
// parts that are not configured are skipped and missing ones are appended in the default order.
const mecColumnOrder = (c, hasSolar, hasBat, hasSB) => {
  const def = hasSB ? ['solar', 'battery', 'grid'] : ['solar', 'grid', 'battery'];
  const want = Array.isArray(c.column_order) ? c.column_order : String(c.column_order || '').split(',');
  const ok = (k) => k === 'grid' || (k === 'solar' && hasSolar) || (k === 'battery' && hasBat);
  const out = [];
  [...want.map((k) => String(k).trim().toLowerCase()), ...def].forEach((k) => {
    if (['solar', 'battery', 'grid'].includes(k) && ok(k) && !out.includes(k)) out.push(k);
  });
  return out;
};
// Built-in label translations, picked from the Home Assistant language (machine-written: override any of them with `labels:`)
const MEC_I18N = {
  en: { hist_title: 'Grid import / export', imported: 'Imported', exported: 'Exported', hist_start: 'Start', hist_end: 'End', close: 'Close', hist_24h: 'Last 24 h', hist_7d: 'Last 7 days', hist_today: 'Today', sensor_details: 'Sensor details', loading: 'Loading…', no_data: 'No history was found for this range', bad_range: 'The end must be after the start', house: 'House', grid: 'Grid', battery: 'Battery', solar: 'Solar', inverter: 'Inverter', to_house: 'to house', to_battery: 'to battery', other: 'Other', unknown: 'Unknown', low_demand: 'Low demand' },
  fr: { house: 'Maison', grid: 'Réseau', battery: 'Batterie', solar: 'Solaire', inverter: 'Onduleur', to_house: 'vers maison', to_battery: 'vers batterie', other: 'Autres', unknown: 'Inconnu', low_demand: 'Faible conso' },
  de: { house: 'Haus', grid: 'Netz', battery: 'Batterie', solar: 'Solar', inverter: 'Wechselrichter', to_house: 'zum Haus', to_battery: 'zur Batterie', other: 'Sonstige', unknown: 'Unbekannt', low_demand: 'Geringer Bedarf' },
  es: { house: 'Casa', grid: 'Red', battery: 'Batería', solar: 'Solar', inverter: 'Inversor', to_house: 'a la casa', to_battery: 'a la batería', other: 'Otros', unknown: 'Desconocido', low_demand: 'Baja demanda' },
  nl: { house: 'Huis', grid: 'Net', battery: 'Batterij', solar: 'Zon', inverter: 'Omvormer', to_house: 'naar huis', to_battery: 'naar batterij', other: 'Overig', unknown: 'Onbekend', low_demand: 'Laag verbruik' },
  it: { house: 'Casa', grid: 'Rete', battery: 'Batteria', solar: 'Solare', inverter: 'Inverter', to_house: 'alla casa', to_battery: 'alla batteria', other: 'Altro', unknown: 'Sconosciuto', low_demand: 'Bassa richiesta' },
  pt: { house: 'Casa', grid: 'Rede', battery: 'Bateria', solar: 'Solar', inverter: 'Inversor', to_house: 'para a casa', to_battery: 'para a bateria', other: 'Outros', unknown: 'Desconhecido', low_demand: 'Baixa procura' },
  tr: { hist_title: 'Şebeke alış / veriş', imported: 'Alınan', exported: 'Verilen', hist_start: 'Başlangıç', hist_end: 'Bitiş', close: 'Kapat', hist_24h: 'Son 24 sa', hist_7d: 'Son 7 gün', hist_today: 'Bugün', sensor_details: 'Sensör detayları', loading: 'Yükleniyor…', no_data: 'Bu aralıkta kayıt bulunamadı', bad_range: 'Bitiş, başlangıçtan sonra olmalıdır', house: 'Ev', grid: 'Şebeke', battery: 'Batarya', solar: 'Güneş', inverter: 'İnverter', to_house: 'eve', to_battery: 'bataryaya', other: 'Diğer', unknown: 'Bilinmeyen', low_demand: 'Düşük tüketim' },
};
const MEC_RING_MAX = 19; // 7 inner + 12 outer positions
const MEC_BATTERY_SIZES = { tiny: [40, 64], small: [76, 125], medium: [94, 154], large: [112, 184] }; // px at full scale
// `tiny` is about the size of the pylon and the solar panel; its readings sit underneath like theirs


// ---------------------------------------------------------------------------------------------------------------
// Grid history pop-up: pick a start and end, see the grid power over that time and the energy imported and exported.
// Short ranges use the recorder history of the grid sensor (every change); ranges over a week use the long-term hourly
// statistics. The totals are the power integrated over time (each reading held until the next one).
class MecGridHistory {
  constructor(card) {
    this.card = card;
    this._tok = 0;
    this._pts = [];
    const c = card._c;
    const col = c.colors;
    const t = (k) => card._t(k);
    this.t = t;
    this.host = document.createElement('div');
    const r = this.host.attachShadow({ mode: 'open' });
    r.innerHTML = `
      <style>
        :host{all:initial}
        *{box-sizing:border-box}
        .ov{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:12px;
            font-family:var(--paper-font-body1_-_font-family,Roboto,sans-serif);color:var(--primary-text-color,#e1e1e1);color-scheme:light dark}
        .dlg{width:min(100%,780px);max-height:100%;overflow:auto;background:var(--card-background-color,#1c1c1c);border:2px solid ${col.grid};border-radius:16px;
             padding:14px 16px 16px;box-shadow:0 10px 36px rgba(0,0,0,.5)}
        .hd{display:flex;align-items:center;gap:8px;margin-bottom:12px}
        .tt{flex:1;font-size:1.15em;font-weight:600;min-width:0}
        button{font:inherit;color:inherit;cursor:pointer;background:transparent;border:1px solid var(--divider-color,#555);border-radius:8px;padding:5px 12px}
        button:hover{background:var(--secondary-background-color,#333)}
        button.x{font-weight:600;border-color:${col.grid}}
        .rng{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-bottom:12px}
        label{display:flex;flex-direction:column;gap:3px;font-size:.8em;color:var(--secondary-text-color,#aaa)}
        input{font:inherit;color:var(--primary-text-color,#e1e1e1);background:transparent;border:1px solid var(--divider-color,#555);border-radius:8px;padding:5px 8px}
        .pre{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto}
        .sum{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}
        .sm{border:1px solid var(--divider-color,#555);border-radius:12px;padding:8px 12px;border-left-width:5px}
        .sm .v{font-size:1.7em;font-weight:700;line-height:1.2}
        .sm .l{font-size:.85em;color:var(--secondary-text-color,#aaa)}
        .im{border-left-color:${col.grid}}.im .v{color:${col.grid}}
        .ex{border-left-color:${col.battery}}.ex .v{color:${col.battery}}
        .ch{position:relative;height:260px;border:1px solid var(--divider-color,#444);border-radius:12px;overflow:hidden}
        .ch svg{position:absolute;inset:0;width:100%;height:100%}
        .tip{position:absolute;pointer-events:none;background:var(--card-background-color,#222);border:1px solid var(--divider-color,#666);border-radius:6px;
             padding:3px 7px;font-size:.8em;white-space:nowrap;display:none}
        .msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--secondary-text-color,#aaa);text-align:center;padding:10px}
        .nt{margin-top:8px;font-size:.8em;color:var(--secondary-text-color,#aaa)}
        text{fill:var(--secondary-text-color,#aaa);font-size:11px;font-family:inherit}
      </style>
      <div class="ov"><div class="dlg" role="dialog" aria-modal="true">
        <div class="hd"><span class="tt"></span><button class="det" type="button"></button><button class="x" type="button"></button></div>
        <div class="rng">
          <label><span class="ls"></span><input class="s" type="datetime-local"></label>
          <label><span class="le"></span><input class="e" type="datetime-local"></label>
          <div class="pre"><button type="button" data-p="today"></button><button type="button" data-p="24"></button><button type="button" data-p="168"></button></div>
        </div>
        <div class="sum">
          <div class="sm im"><div class="v">–</div><div class="l"></div></div>
          <div class="sm ex"><div class="v">–</div><div class="l"></div></div>
        </div>
        <div class="ch"><svg></svg><div class="tip"></div><div class="msg"></div></div>
        <div class="nt"></div>
      </div></div>`;
    document.body.appendChild(this.host);
    this.r = r;
    const q = (x) => r.querySelector(x);
    q('.tt').textContent = (c.title ? c.title + ' · ' : '') + t('hist_title');
    q('.det').textContent = t('sensor_details');
    q('.x').textContent = t('close');
    q('.ls').textContent = t('hist_start');
    q('.le').textContent = t('hist_end');
    q('[data-p=today]').textContent = t('hist_today');
    q('[data-p="24"]').textContent = t('hist_24h');
    q('[data-p="168"]').textContent = t('hist_7d');
    q('.im .l').textContent = t('imported') + ' (kWh)';
    q('.ex .l').textContent = t('exported') + ' (kWh)';
    this.iv = q('.im .v');
    this.ev = q('.ex .v');
    this.sEl = q('.s');
    this.eEl = q('.e');
    this.msg = q('.msg');
    this.svg = q('svg');
    this.tip = q('.tip');
    this.nt = q('.nt');
    q('.x').addEventListener('click', () => this.close());
    q('.det').addEventListener('click', () => {
      this.close();
      card.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: c.grid } }));
    });
    this._key = (e) => e.key === 'Escape' && this.close();
    document.addEventListener('keydown', this._key, true);
    r.querySelectorAll('.pre button').forEach((b) =>
      b.addEventListener('click', () => {
        const now = Date.now();
        const p = b.dataset.p;
        const st = p === 'today' ? new Date(new Date().setHours(0, 0, 0, 0)).getTime() : now - Number(p) * 3.6e6;
        this._set(st, now);
        this._apply();
      })
    );
    let tm = 0;
    const go = () => {
      clearTimeout(tm);
      tm = setTimeout(() => this._apply(), 350);
    };
    this.sEl.addEventListener('change', go);
    this.eEl.addEventListener('change', go);
    this._ro = new ResizeObserver(() => this._pts.length && this._draw());
    this._ro.observe(q('.ch'));
    const rg = card._histRange || { s: Date.now() - 24 * 3.6e6, e: Date.now() };
    this._set(rg.s, rg.e);
    this._apply();
    q('.x').focus();
  }

  close() {
    document.removeEventListener('keydown', this._key, true);
    this._ro.disconnect();
    this._tok++;
    this.host.remove();
    if (this.card._hist === this) this.card._hist = null;
  }

  _set(s, e) {
    const pad = (n) => String(n).padStart(2, '0');
    const f = (ms) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    this.sEl.value = f(s);
    this.eEl.value = f(e);
  }

  _apply() {
    const s = new Date(this.sEl.value).getTime();
    const e = new Date(this.eEl.value).getTime();
    if (isNaN(s) || isNaN(e) || e <= s) {
      this._tok++;
      this._pts = [];
      this.svg.textContent = '';
      this.iv.textContent = this.ev.textContent = '–';
      this._say(this.t('bad_range'));
      return;
    }
    this.card._histRange = { s, e };
    this._load(s, e);
  }

  _say(text) {
    this.msg.textContent = text || '';
    this.msg.style.display = text ? 'flex' : 'none';
  }

  async _load(s, e) {
    const tok = ++this._tok;
    this._say(this.t('loading'));
    let res;
    try {
      res = await this._fetch(s, e);
    } catch (err) {
      if (tok !== this._tok) return;
      this._pts = [];
      this.svg.textContent = '';
      this.iv.textContent = this.ev.textContent = '–';
      this._say(String((err && err.message) || err || 'Error'));
      return;
    }
    if (tok !== this._tok) return;
    this.s = s;
    this.e = e;
    // intervals [t0, t1, watts] clipped to the range
    const iv = [];
    res.pts.forEach((p, i) => {
      const t0 = Math.max(p.t, s);
      const t1 = Math.min(p.te != null ? p.te : i + 1 < res.pts.length ? res.pts[i + 1].t : e, e);
      if (t1 > t0) iv.push([t0, t1, p.w]);
    });
    let imp = 0;
    let exp = 0;
    iv.forEach(([a, b, w]) => {
      if (w == null) return;
      const k = (w * (b - a)) / 3.6e9; // W x ms -> kWh
      if (k > 0) imp += k;
      else exp -= k;
    });
    this._pts = iv;
    const fmt = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
    this.iv.textContent = iv.length ? fmt(imp) : '–';
    this.ev.textContent = iv.length ? fmt(exp) : '–';
    this.nt.textContent =
      res.kind === 'stats'
        ? 'Based on the long-term hourly averages of the grid sensor, so import and export are netted within each hour. Ranges over 7 days always use these.'
        : 'Based on the recorded history of the grid sensor, each reading held until the next one.';
    if (!iv.some((x) => x[2] != null)) {
      this.svg.textContent = '';
      this.iv.textContent = this.ev.textContent = '–';
      return this._say(this.t('no_data'));
    }
    this._say('');
    this._draw();
  }

  async _fetch(s, e) {
    const h = this.card._hass;
    const c = this.card._c;
    const id = c.grid;
    const mul = mecUnitMul(h, id) * (c.grid_invert ? -1 : 1);
    const num = (v) => {
      const x = parseFloat(v);
      return isNaN(x) ? null : x * mul;
    };
    if (e - s <= 7 * 864e5) {
      try {
        const r = await h.callWS({
          type: 'history/history_during_period', start_time: new Date(s).toISOString(), end_time: new Date(e).toISOString(),
          entity_ids: [id], include_start_time_state: true, significant_changes_only: false, minimal_response: true, no_attributes: true,
        });
        const pts = (r[id] || [])
          .map((x) => ({ t: (x.lu != null ? x.lu : x.lc != null ? x.lc : Date.parse(x.last_updated) / 1000) * 1000, w: num(x.s != null ? x.s : x.state) }))
          .sort((a, b) => a.t - b.t);
        if (pts.length) return { kind: 'history', pts };
      } catch (_) {
        /* fall through to the long-term statistics */
      }
    }
    const r = await h.callWS({
      type: 'recorder/statistics_during_period', start_time: new Date(s).toISOString(), end_time: new Date(e).toISOString(),
      statistic_ids: [id], period: e - s > 120 * 864e5 ? 'day' : 'hour', types: ['mean'],
    });
    const ms = (v) => (typeof v === 'number' ? v : Date.parse(v));
    const pts = (r[id] || []).map((x) => ({ t: ms(x.start), te: ms(x.end), w: x.mean == null ? null : x.mean * mul })).sort((a, b) => a.t - b.t);
    return { kind: 'stats', pts };
  }

  _draw() {
    const box = this.svg.getBoundingClientRect();
    const W = Math.max(280, box.width || 700);
    const H = Math.max(150, box.height || 260);
    const pl = 46, pr = 12, pt = 12, pb = 24;
    const pw = W - pl - pr, ph = H - pt - pb;
    const { s, e } = this;
    const N = Math.max(2, Math.min(480, Math.round(pw / 2)));
    const span = (e - s) / N;
    const iv = this._pts;
    const bw = [];
    let j = 0;
    for (let b = 0; b < N; b++) {
      const a = s + b * span, z = a + span;
      while (j < iv.length && iv[j][1] <= a) j++;
      let sum = 0, tot = 0;
      for (let k = j; k < iv.length && iv[k][0] < z; k++) {
        if (iv[k][2] == null) continue;
        const o = Math.min(z, iv[k][1]) - Math.max(a, iv[k][0]);
        if (o > 0) { sum += iv[k][2] * o; tot += o; }
      }
      bw.push(tot > 0 ? sum / tot : null);
    }
    this._b = bw;
    this._geo = { pl, pw, pt, ph, N, W, H };
    const vals = bw.filter((v) => v != null);
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    if (hi - lo < 100) hi = lo + 100;
    const step = mecNice((hi - lo) / 4);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    const X = (b) => pl + ((b + 0.5) / N) * pw;
    const Y = (v) => pt + ((hi - v) / (hi - lo)) * ph;
    const zy = Y(0);
    const kw = Math.max(Math.abs(lo), Math.abs(hi)) >= 1000;
    const lab = (v) => (kw ? +(v / 1000).toFixed(2) : Math.round(v)) + (kw ? ' kW' : ' W');
    const col = this.card._c.colors;
    let grid = '';
    for (let v = lo; v <= hi + 1e-6; v += step) {
      grid += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="var(--divider-color,#444)" stroke-opacity="${v === 0 ? 0.9 : 0.35}"/>` +
        `<text x="${pl - 5}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${lab(v)}</text>`;
    }
    const long = e - s > 36 * 3.6e6;
    for (let i = 0; i <= 4; i++) {
      const t = new Date(s + ((e - s) * i) / 4);
      const txt = long ? t.toLocaleDateString([], { day: 'numeric', month: 'short' }) + (e - s <= 7 * 864e5 ? ' ' + t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '') : t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      grid += `<text x="${(pl + (pw * i) / 4).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${txt}</text>`;
    }
    let line = '', area = '', seg = [];
    const flush = () => {
      if (!seg.length) return;
      line += 'M' + seg.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L');
      area += `M${seg[0][0].toFixed(1)} ${zy.toFixed(1)} L` + seg.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L') + ` L${seg[seg.length - 1][0].toFixed(1)} ${zy.toFixed(1)}Z`;
      seg = [];
    };
    bw.forEach((v, b) => (v == null ? flush() : seg.push([X(b), Y(v)])));
    flush();
    this._X = X;
    this._Y = Y;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.svg.innerHTML =
      `<defs><clipPath id="up"><rect x="0" y="0" width="${W}" height="${zy.toFixed(1)}"/></clipPath><clipPath id="dn"><rect x="0" y="${zy.toFixed(1)}" width="${W}" height="${H}"/></clipPath></defs>` +
      grid +
      `<path d="${area}" fill="${col.grid}" fill-opacity=".25" clip-path="url(#up)"/><path d="${area}" fill="${col.battery}" fill-opacity=".25" clip-path="url(#dn)"/>` +
      `<path d="${line}" fill="none" stroke="${col.grid}" stroke-width="1.8" stroke-linejoin="round" clip-path="url(#up)"/><path d="${line}" fill="none" stroke="${col.battery}" stroke-width="1.8" stroke-linejoin="round" clip-path="url(#dn)"/>` +
      `<line class="cur" y1="${pt}" y2="${pt + ph}" stroke="var(--primary-text-color,#fff)" stroke-opacity=".5" style="display:none"/>`;
    const cur = this.svg.querySelector('.cur');
    const move = (ev) => {
      const rect = this.svg.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * W;
      const b = Math.max(0, Math.min(N - 1, Math.floor(((x - pl) / pw) * N)));
      const v = this._b[b];
      if (v == null || x < pl || x > W - pr) return (this.tip.style.display = cur.style.display = 'none');
      cur.setAttribute('x1', X(b)); cur.setAttribute('x2', X(b)); cur.style.display = '';
      const t = new Date(s + (b + 0.5) * span);
      this.tip.textContent = `${t.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${this.card._fmt(Math.abs(v))} ${v >= 0 ? 'import' : 'export'}`;
      this.tip.style.display = 'block';
      const tx = (X(b) / W) * rect.width;
      this.tip.style.left = Math.min(rect.width - this.tip.offsetWidth - 4, Math.max(4, tx + 8)) + 'px';
      this.tip.style.top = '6px';
    };
    this.svg.onpointermove = move;
    this.svg.onpointerleave = () => (this.tip.style.display = cur.style.display = 'none');
  }
}

class MultiEnergyCard extends HTMLElement {
  constructor() {
    super();
    this._sticky = new Map();
    this._colIdx = new Map();
    this._slots = [];
    this._avg = new Map();
    this._demoted = new Set();
    this._wires = new Map();
    this._nodes = new Map();
    this._grp = new Map(); // group id -> member entity ids
    this._grpDev = new Map(); // group id -> its current device object
    this._subDev = new Map(); // parent entity id -> resolved parent device object (with children)
    this._directChildren = new Map(); // parent entity id -> direct real child entity ids
    this._always = new Set();
    this._open = null; // id of the group or parent device whose members are showing
    this._openStack = []; // navigation stack for multi-level nested devices
    this._xKeys = [];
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
      kw_decimals: 1, // decimal places for readings of 1 kW or more (1 or 2)
      grid_history: true, // clicking the pylon opens the import / export history; false opens the sensor's details instead
      battery_invert: false, // only used with the single signed `battery` fallback sensor
      devices: [],
      subdevice_display: 'always', // always | inline | popup
      subdevice_other: true, // true: show unmeasured remainder (parent W - direct children W) as "Other"
      grouping: false, // true: gather loads into groups (by area or label); click a group to see its members
      group_by: 'area', // area | label
      group_labels: [], // group_by label: only use these labels (ids or names); empty = any label
      group_expand: 'popup', // popup | inline
      group_timeout: 20, // s before an opened group closes itself (0 = stays open until clicked again)
      group_ungrouped: 'ring', // ring: loads with no group stay as they are | other: they are collected into an "Other" group
      group_min: 2, // a group needs at least this many loads, otherwise they stay individual
      unknown: false, // true: show an "Unknown" load = house load not accounted for by the included devices
      unknown_name: '', // default: the translated "Unknown"
      unknown_color: '#9e9e9e',
      auto_discover: false,
      auto_hold: 120, // seconds a ring device stays visible after it stops drawing
      exclude: [],
      speed: 1, // pulse speed multiplier
      pulse_spacing: 26, // px between pulses (at the card's natural size)
      extra_size: 'small', // size of the second-reading circles: small | large (text 2px bigger)
      fit_screen: true, // automatically scale card so its full height fits on screen without scrolling
      max_height: 0, // optional fixed max diagram height in px (0 = automatic viewport fit when fit_screen is on)
      max_scale: 3, // the card may grow up to this many times its natural size on a wide screen (1 = never)
      inverter: false, // optional hybrid inverter node between grid/solar/battery and house
      inverter_power: '', // optional sensor for inverter power (W); if blank, computed from power passing through
      inverter_name: '', // optional custom inverter label
      inverter_extra: '', // optional second sensor on inverter (e.g. temperature or efficiency)
      inverter_limit: 11000, // W: maximum inverter / battery output; the battery outline is fully red at this discharge
      phases: 1, // 1 or 3: without grid_current, amps = grid W / (grid_voltage x phases)
      battery_scale: 'large', // tiny | small | medium | large
      layout_mode: 'radial', // radial | horizontal (widescreen left-to-right tree)
      house_position: 'grid', // grid: house level with the pylon | auto: placed so the card is as short as possible
      slot_hold_minutes: 30, // minutes a ring device keeps its position after it goes idle
      fuse_rating: 100, // A: incoming main fuse; the pylon changes colour at 30 / 60 / 75 / 85 % of this
      device_glow_max: 2000, // W at which a ring device's glow is at its strongest
      solar_max_power: 6000, // W: total array capacity; the solar icon is fully lit when solar + solar_battery reach this
      grid_voltage: 230, // V (a number, or a voltage sensor): amps are worked out from the grid power unless `grid_current` is set
      ...config,
      colors: { ...MEC_COLORS, ...(config.colors || {}) },
    };
    this._key = '';
    this._slots = [];
    this._close();
    if (this._stage) {
      const t = this._root.querySelector('.title');
      t.textContent = this._c.title || '';
      t.style.display = this._c.title ? '' : 'none';
      (this._battEls || []).forEach((e) => e && e.remove());
      this._battEls = [];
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

  // readings: watts below 1 kW, otherwise kW with `kw_decimals` (1 or 2) decimal places
  _fmt(w) {
    return mecFmt(w, Number(this._c.kw_decimals) === 2 ? 2 : 1);
  }

  _t(key) {
    const h = this._hass || {};
    const lang = String((h.locale && h.locale.language) || h.language || 'en').toLowerCase();
    const tr = MEC_I18N[lang] || MEC_I18N[lang.split('-')[0]] || MEC_I18N.en;
    const o = this._c && this._c.labels;
    return (o && o[key]) || tr[key] || MEC_I18N.en[key];
  }

  static getConfigElement() {
    return document.createElement('multi-energy-card-editor');
  }

  static getStubConfig() {
    return {
      grid: 'sensor.grid_power',
      battery_charge: 'sensor.battery_charge_power',
      battery_discharge: 'sensor.battery_discharge_power',
      battery_soc: 'sensor.battery_soc',
      devices: [],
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
      if (this._onWinResize && typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', this._onWinResize);
      this._start();
    }
  }

  disconnectedCallback() {
    if (this._hist) this._hist.close();
    clearTimeout(this._openT);
    this._open = null;
    if (this._ro) this._ro.disconnect();
    if (this._onWinResize && typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('resize', this._onWinResize);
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
          .node{position:absolute;box-sizing:border-box;border-radius:50%;border:calc(3px * var(--k,1)) solid var(--c);
                display:flex;flex-direction:column;align-items:center;justify-content:center;
                background:var(--ha-card-background,var(--card-background-color,#1c1c1c));
                cursor:pointer;text-align:center;line-height:1.15;
                transition:border-color .5s,box-shadow .5s,opacity .5s}
          .node.home{border-width:calc(4px * var(--k,1));border-color:transparent;cursor:default}
          .node.home .src{position:absolute;left:calc(-4px * var(--k,1));top:calc(-4px * var(--k,1));overflow:visible;pointer-events:none}
          .node.home .src circle{fill:none;stroke-width:calc(4px * var(--k,1));transition:stroke-dasharray .8s,stroke-dashoffset .8s}
          .node.idle{opacity:.5}
          .node.on{box-shadow:0 0 calc(var(--ng,14px) * var(--k,1)) calc(var(--ngs,-2px) * var(--k,1)) var(--c)}
          .node ha-icon{--mdc-icon-size:var(--isz,22px);display:flex;color:var(--primary-text-color)}
          .node .val,.node .val2{font-size:var(--fsz,12.5px);font-weight:600;color:var(--primary-text-color);white-space:nowrap;font-variant-numeric:tabular-nums}
          .node .sub,.node .top{font-size:calc(var(--fsz,12.5px) - 2px);color:var(--secondary-text-color);white-space:nowrap}
          .node .nm{color:var(--secondary-text-color);font-size:var(--nsz,10px);line-height:1.08;text-align:center;
                    white-space:pre-line;overflow-wrap:break-word;display:-webkit-box;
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
          .batt .nub{box-sizing:border-box;flex:none;width:36%;height:var(--nh,10px);border:calc(3px * var(--k,1)) solid var(--bc);border-bottom:0;
                     border-radius:5px 5px 0 0;margin-bottom:-3px;position:relative;z-index:1;
                     background:var(--ha-card-background,var(--card-background-color,#1c1c1c));
                     box-shadow:0 0 calc(var(--gl) * var(--k,1)) var(--bc);transition:border-color .6s,box-shadow .6s}
          .batt .body{box-sizing:border-box;position:relative;flex:1;width:100%;border:calc(3px * var(--k,1)) solid var(--bc);border-radius:12px;
                      background:var(--ha-card-background,var(--card-background-color,#1c1c1c));
                      box-shadow:0 0 calc(var(--gl) * var(--k,1)) var(--bc),inset 0 0 calc(var(--gl) * .5 * var(--k,1)) -2px var(--bc);
                      transition:border-color .6s,box-shadow .6s}
          .batt .fillwrap{position:absolute;inset:4px;border-radius:7px;overflow:hidden}
          .batt .fill{position:absolute;left:0;right:0;bottom:0;height:0;background:var(--fc,#00bb44);transition:height 1s,background-color .8s;overflow:hidden}
          .batt .sheen{position:absolute;left:0;right:0;bottom:0;height:100%;opacity:0;transform:translateY(100%);
                       background:linear-gradient(to top,var(--sh0,rgba(180,76,255,0)),var(--shc,rgba(180,76,255,.8)) 50%,var(--sh0,rgba(180,76,255,0)))}
          .batt .sheen.b{background:linear-gradient(to top,var(--sh0,rgba(230,190,255,0)) 22%,var(--shc2,rgba(230,190,255,.55)) 40%,var(--sh0,rgba(230,190,255,0)) 58%)}
          .batt.charging .sheen{opacity:1;animation:mec-rise var(--cd) linear infinite}
          .batt.charging .sheen.b{animation-duration:calc(var(--cd) * 1.6);animation-delay:calc(var(--cd) * -.7)}
          .batt .bolt{position:absolute;left:50%;top:13%;width:calc(var(--fsz,12.5px) * 2.3 * var(--bsc,1));height:auto;fill:var(--fc,#b44cff);
                      opacity:0;transform:translateX(-50%);filter:drop-shadow(0 0 2px rgba(0,0,0,.25));transition:fill .5s}
          .batt.bolt-light .bolt{fill:#fff;filter:drop-shadow(0 0 3px rgba(0,0,0,.55))}
          .batt.charging .bolt{opacity:1;animation:mec-pulse 1.1s ease-in-out infinite}
          .batt .txt{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
                     gap:2px;color:var(--primary-text-color,#e1e1e1);text-shadow:0 0 6px var(--ha-card-background,var(--card-background-color,#1c1c1c));
                     pointer-events:none;padding-top:6%;transition:color .5s}
          .batt.txt-light .txt{color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.65),0 0 2px rgba(0,0,0,.4)}
          .batt.txt-dark .txt{color:#161616;text-shadow:0 1px 2px rgba(255,255,255,.65)}
          .batt.lowh .bolt{display:none}
          .batt .nm{max-width:92%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:calc(var(--fsz,12.5px) * 1.05 * var(--bsc,1));font-weight:600;line-height:1.15;opacity:.95}
          .batt .pct{font-size:calc(var(--fsz,12.5px) * 2.7 * var(--bsc,1));font-weight:700;line-height:1;white-space:nowrap;font-variant-numeric:tabular-nums}
          .batt .kw{font-size:calc(var(--fsz,12.5px) * 1.45 * var(--bsc,1));font-weight:700;line-height:1.1;white-space:nowrap;font-variant-numeric:tabular-nums}
          .batt.cap .body{border-radius:7px}
          .batt.cap .fillwrap{inset:3px;border-radius:4px}
          .batt.cap .txt{inset:auto;top:calc(100% + 4px);left:50%;transform:translateX(-50%);padding-top:0;gap:1px;
                         flex-direction:column-reverse;color:var(--primary-text-color)!important;text-shadow:none!important}
          .batt.cap .kw{font-size:var(--fsz,12.5px);font-weight:600}
          .batt.cap .pct{font-size:calc(var(--fsz,12.5px) - 2px);font-weight:400;color:var(--secondary-text-color)}
          .node.grp{border-style:double;border-width:calc(4px * var(--k,1))}
          .node.sub{border-width:calc(2.5px * var(--k,1))}
          .node.sub .val{font-size:calc(var(--fsz,12.5px) * 0.9)}
          .node.sub ha-icon{--mdc-icon-size:calc(var(--isz,22px) * 0.72);margin-bottom:1px}
          .node.ev.on ha-icon{color:var(--c)}
          .node.subother{border-style:dashed;cursor:default}
          .node.inv{border-radius:calc(12px * var(--k,1));border-width:calc(3px * var(--k,1));padding:0 0 calc(4px * var(--k,1));justify-content:space-between;box-shadow:0 3px 10px rgba(0,0,0,.16)}
          .node.inv.on{box-shadow:0 3px 10px rgba(0,0,0,.18),0 0 calc(var(--ng,14px) * var(--k,1)) calc(var(--ngs,-2px) * var(--k,1)) var(--c)}
          .node.inv .inv-hd{box-sizing:border-box;width:100%;height:calc(24px * var(--k,1));display:flex;align-items:center;justify-content:center;color:var(--secondary-text-color);border-bottom:1px solid var(--divider-color,rgba(128,128,128,.25));border-radius:calc(9px * var(--k,1)) calc(9px * var(--k,1)) 0 0;background:color-mix(in srgb,var(--c) 11%,transparent);padding:calc(2px * var(--k,1)) calc(4px * var(--k,1));flex:none}
          .node.inv .inv-hd svg{width:92%;height:100%;display:block}
          .node.inv .inv-hd .led{fill:#666;transition:fill .4s}
          .node.inv.on .inv-hd .led{fill:var(--c)}
          .node.inv .val{font-size:calc(var(--fsz,12.5px) * 1.08);margin-top:1px}
          .node.inv .nm{font-size:calc(var(--fsz,12.5px) - 2px);font-weight:500;padding:0 3px}
          .node.panel{border-radius:calc(10px * var(--k,1));padding:0 0 calc(3px * var(--k,1));justify-content:space-between;box-shadow:0 2px 8px rgba(0,0,0,.14)}
          .node.panel.on{box-shadow:0 2px 8px rgba(0,0,0,.16),0 0 calc(var(--ng,14px) * var(--k,1)) calc(var(--ngs,-2px) * var(--k,1)) var(--c)}
          .node.panel.virt{cursor:default}
          .node.panel.grp{cursor:pointer}
          .node.panel .pnl-hd{box-sizing:border-box;width:100%;height:calc(16px * var(--k,1));display:flex;align-items:center;justify-content:center;color:var(--secondary-text-color);border-bottom:1px solid var(--divider-color,rgba(128,128,128,.24));border-radius:calc(7px * var(--k,1)) calc(7px * var(--k,1)) 0 0;background:color-mix(in srgb,var(--c) 11%,transparent);padding:calc(1.5px * var(--k,1)) calc(4px * var(--k,1));flex:none}
          .node.panel.sub .pnl-hd{height:calc(14px * var(--k,1))}
          .node.panel .pnl-hd svg{width:84%;height:100%;display:block}
          .node.panel .pnl-hd .led{fill:#666;transition:fill .4s}
          .node.panel.on .pnl-hd .led{fill:var(--c)}
          .node.panel .nm{padding:0 3px}
          .pn.panel{border-radius:12px}
          .x2{position:absolute;border-radius:50%;box-sizing:border-box;border:calc(2px * var(--k,1)) solid var(--c,var(--bc,#888));background:var(--card-background-color,#1c1c1c);color:var(--primary-text-color);
                    display:flex;align-items:center;justify-content:center;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;z-index:2}
          .node .bdg{position:absolute;right:-6px;top:-6px;min-width:18px;height:18px;padding:0 4px;box-sizing:border-box;border-radius:9px;
                     background:var(--c);color:#fff;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;line-height:1;
                     text-shadow:0 1px 2px rgba(0,0,0,.5);pointer-events:none}
          .node.xn,.node.grp.open{z-index:6}
          .scrim{position:absolute;inset:0;z-index:5;background:rgba(0,0,0,.4);border-radius:12px;display:flex;align-items:center;justify-content:center;
                 animation:mec-fade .18s ease-out}
          .scrim .bar{position:absolute;left:0;top:0;height:3px;width:100%;background:var(--c);transform-origin:left;border-radius:2px;
                      animation:mec-bar var(--dur,20s) linear forwards}
          .scrim.hold .bar{display:none}
          .scrim > svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
          .pop{position:relative;z-index:1;box-sizing:border-box;width:min(92%,440px);max-height:92%;overflow:auto;padding:10px 12px 12px;
               background:var(--ha-card-background,var(--card-background-color,#1c1c1c));border:2px solid var(--c);border-radius:16px;
               box-shadow:0 8px 28px rgba(0,0,0,.45),0 0 18px -4px var(--c)}
          .pop .ph{display:flex;align-items:center;gap:8px;margin-bottom:10px}
          .pop .ph ha-icon{--mdc-icon-size:22px;color:var(--c);display:flex}
          .pop .pt{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
          .pop .pv{font-weight:700;color:var(--primary-text-color);white-space:nowrap}
          .pop .px{font:inherit;line-height:1;cursor:pointer;border:1px solid var(--divider-color,#555);background:transparent;color:var(--primary-text-color);border-radius:50%;width:26px;height:26px;padding:0}
          .pop .pg{display:grid;grid-template-columns:repeat(auto-fill,minmax(80px,1fr));gap:10px}
          .pn{box-sizing:border-box;width:76px;height:76px;justify-self:center;border-radius:50%;border:3px solid var(--c);display:flex;flex-direction:column;
              align-items:center;justify-content:center;text-align:center;cursor:pointer;line-height:1.15;transition:opacity .5s,box-shadow .5s}
          .pn.lw,.pn.subother{border-style:dashed}
          .pn.subother{cursor:default}
          .pn.hasch{border-style:double;border-width:4px;position:relative}
          .pn .pbdg{position:absolute;right:-5px;top:-5px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:8px;
                    background:var(--c);color:#fff;font-size:9px;font-weight:700;display:flex;align-items:center;justify-content:center;line-height:1;
                    text-shadow:0 1px 2px rgba(0,0,0,.5);pointer-events:none}
          .pop .pi{font:inherit;line-height:1;cursor:pointer;border:1px solid var(--divider-color,#555);background:transparent;color:var(--primary-text-color);border-radius:12px;height:26px;padding:0 8px;font-size:.8em}
          .pop .pb{font:inherit;line-height:1;cursor:pointer;border:1px solid var(--divider-color,#555);background:transparent;color:var(--primary-text-color);border-radius:50%;width:26px;height:26px;padding:0}
          .pn.idle{opacity:.5}
          .pn.on{box-shadow:0 0 var(--ng,14px) var(--ngs,-2px) var(--c)}
          .pn .val{font-size:12.5px;font-weight:600;color:var(--primary-text-color);white-space:nowrap}
          .pn ha-icon{--mdc-icon-size:16px;display:flex;color:var(--primary-text-color);margin-bottom:1px}
          .pn.ev.on ha-icon{color:var(--c)}
          .pn .nm{font-size:9.5px;color:var(--secondary-text-color);max-width:62px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere}
          @keyframes mec-fade{from{opacity:0}to{opacity:1}}
          @keyframes mec-bar{from{transform:scaleX(1)}to{transform:scaleX(0)}}
          .stage.nofx .node,.stage.nofx .node *,.stage.nofx .batt,.stage.nofx .batt *{transition:none!important}
          @keyframes mec-rise{from{transform:translateY(100%)}to{transform:translateY(-100%)}}
          @keyframes mec-pulse{0%,100%{opacity:.5;transform:translateX(-50%) scale(.92)}50%{opacity:1;transform:translateX(-50%) scale(1.05)}}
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
    const onResize = () => {
      if (this._roRaf) return;
      this._roRaf = requestAnimationFrame(() => {
        this._roRaf = 0;
        this._update();
      });
    };
    this._onWinResize = onResize;
    this._ro = new ResizeObserver(onResize);
    this._ro.observe(this._stage);
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', onResize);
    // re-measure viewport top once HA finishes layout
    requestAnimationFrame(() => this._update());
    this._start();
  }

  _start() {
    if (!this._raf) {
      this._last = 0;
      this._raf = requestAnimationFrame(this._tickBound);
    }
  }

  // ------------------------------------------------------------ devices
  // The batteries, in order (at most 3). Battery 1 is the top-level `battery_*` keys; `batteries:` lists batteries 2 and 3.
  _batts() {
    const c = this._c;
    const out = [];
    if (c.battery_charge || c.battery_discharge || c.battery) {
      out.push({ name: c.battery_name, charge: c.battery_charge, discharge: c.battery_discharge, signed: c.battery, invert: c.battery_invert, soc: c.battery_soc, limit: c.inverter_limit, extra: c.battery_extra });
    }
    (Array.isArray(c.batteries) ? c.batteries : []).slice(0, 2).forEach((b) => {
      if (!b || typeof b !== 'object' || !(b.charge || b.discharge || b.soc)) return;
      out.push({ name: b.name, charge: b.charge, discharge: b.discharge, signed: null, invert: false, soc: b.soc, limit: b.inverter_limit > 0 ? b.inverter_limit : c.inverter_limit, extra: b.extra });
    });
    return out.slice(0, 3);
  }

  _hasBattery() {
    return this._batts().length > 0;
  }

  _collectDevices(h) {
    const c = this._c;
    const thr = c.hide_below;
    const known = new Set([c.grid, c.solar, c.inverter_power, c.inverter_extra, c.house_extra, c.grid_extra, c.solar_extra, c.battery_extra, ...(Array.isArray(c.batteries) ? c.batteries.map((b) => b && b.extra) : []), ...mecSbList(c), c.battery, c.battery_charge, c.battery_discharge, c.battery_soc].filter(Boolean));
    this._batts().forEach((b) => [b.charge, b.discharge, b.soc].forEach((x) => x && known.add(x)));
    const now = Date.now();
    // a ring device stays visible while it is drawing power, and for `auto_hold` seconds afterwards
    const recent = (id) => {
      const w = mecWatts(h, id);
      if (w !== null && w >= thr) this._sticky.set(id, now);
      const seen = this._sticky.get(id);
      return !!seen && now - seen < c.auto_hold * 1000;
    };
    // candidates: every configured device, plus (auto_discover) every power sensor. `vis` says whether it is on show right now.
    const cands = [];
    (c.devices || []).forEach((d) => {
      d = typeof d === 'string' ? { entity: d } : d;
      known.add(d.entity);
      if (d.extra) known.add(d.extra);
      if (d.enabled === false) return; // switched off in the editor: kept (with its options) but not shown, and not re-discovered
      // grid-fed loads (the car) and `always_show` devices never hide; virtual panels show when always_show or any child is active
      const isVirt = mecIsVirtualPanel(d.entity);
      const isInvSrc = mecHasInverter(c) && d.source === 'inverter';
      cands.push({ d: { ...d }, vis: d.source === 'grid' || !!d.always_show || (!isVirt && recent(d.entity)) || (isInvSrc && !!d.always_show) });
    });
    if (c.auto_discover) {
      const ex = (c.exclude || []).map((s) => s.toLowerCase());
      const found = [];
      for (const [id, st] of Object.entries(h.states)) {
        if (!id.startsWith('sensor.') || known.has(id)) continue;
        if (st.attributes.device_class !== 'power') continue;
        const fn = (st.attributes.friendly_name || '').toLowerCase();
        if (ex.some((x) => (h.states[x] ? x === id : id.toLowerCase().includes(x) || fn.includes(x)))) continue; // a full entity id matches only itself
        found.push({ id, vis: recent(id) });
      }
      found.sort((a, b) => (mecWatts(h, b.id) || 0) - (mecWatts(h, a.id) || 0) || (a.id < b.id ? -1 : 1)); // largest first
      // without grouping only the active ones matter; with it the idle ones are kept so a group can list all its members
      found.forEach((f) => cands.push({ d: { entity: f.id }, vis: f.vis, auto: true }));
    }
    const keep = (x) => x.vis; // only what is on show right now
    // Build parent-child hierarchy (with cycle protection) so nested sub-devices attach under their parent
    // and are not double-counted in the house "Unknown" load or duplicated on the main ring.
    const candById = new Map();
    cands.forEach((x) => {
      if (!candById.has(x.d.entity)) candById.set(x.d.entity, x);
    });
    const validParent = (id) => {
      const x = candById.get(id);
      const p = x && x.d.parent;
      if (!p || p === id || !candById.has(p)) return null;
      const seen = new Set([id]);
      let cur = p;
      while (cur) {
        if (seen.has(cur)) return null;
        seen.add(cur);
        const nx = candById.get(cur);
        cur = nx && nx.d.parent && candById.has(nx.d.parent) ? nx.d.parent : null;
      }
      return p;
    };
    const childrenOf = new Map();
    const topCands = [];
    this._directChildren = new Map();
    cands.forEach((x) => {
      const p = validParent(x.d.entity);
      if (p) {
        if (!childrenOf.has(p)) childrenOf.set(p, []);
        childrenOf.get(p).push(x);
      } else {
        topCands.push(x);
      }
    });
    childrenOf.forEach((arr, pid) => {
      this._directChildren.set(pid, arr.map((x) => x.d.entity));
    });
    // Propagate visibility and always_show upward so an active sub-device keeps its parent chain visible
    const propagate = (cand) => {
      const kids = childrenOf.get(cand.d.entity) || [];
      let anyVis = cand.vis;
      let anyAlways = !!cand.d.always_show;
      kids.forEach((ch) => {
        const r = propagate(ch);
        if (r.vis) anyVis = true;
        if (r.always) anyAlways = true;
      });
      cand.vis = anyVis;
      if (anyAlways) cand.d.always_show = true;
      return { vis: anyVis, always: anyAlways };
    };
    topCands.forEach(propagate);

    let list;
    const hasInv = mecHasInverter(c);
    this._grp = new Map();
    this._always = new Set();
    // Only top-level house ring devices count toward known house load; inverter-fed loads are deducted before houseLoad
    this._allIds = new Set(topCands.filter((x) => x.d.source !== 'grid' && !(hasInv && x.d.source === 'inverter')).map((x) => x.d.entity));
    this._invAllIds = new Set(hasInv ? topCands.filter((x) => x.d.source === 'inverter').map((x) => x.d.entity) : []);
    if (c.grouping) {
      list = this._group(h, topCands, keep);
    } else {
      list = topCands.filter(keep).map((x) => x.d);
    }
    // "Unknown": the part of the house load that the included devices do not account for (worked out in _apply)
    if (c.unknown) {
      if ((this._unkW || 0) >= thr) this._sticky.set('unknown:house', now);
      const seen = this._sticky.get('unknown:house');
      if (seen && now - seen < c.auto_hold * 1000) {
        list.push({ entity: 'unknown:house', isUnknown: true, name: c.unknown_name || this._t('unknown'), icon: 'mdi:help-circle-outline', color: c.unknown_color });
      }
    }
    list = this._overflow(h, list);
    // each entity keeps its colour for the life of the card: configured devices take their position in the config,
    // discovered ones the next free slot the first time they appear, so others appearing/hiding never recolours them
    if (!this._colIdx) this._colIdx = new Map();
    (c.devices || []).forEach((d, i) => {
      const id = typeof d === 'string' ? d : d.entity;
      if (!this._colIdx.has(id)) this._colIdx.set(id, i);
    });
    let nxt = Math.max(-1, ...this._colIdx.values()) + 1;
    const ensureColor = (id) => {
      if (!this._colIdx.has(id)) this._colIdx.set(id, nxt++);
    };
    list.forEach((d) => {
      if (!d.isUnknown) ensureColor(d.entity);
    });
    this._subDev = new Map();
    const buildSubTree = (entityId) => {
      const kids = childrenOf.get(entityId) || [];
      if (!kids.length) return [];
      const outKids = kids.map((ch) => {
        const cd = ch.d;
        const st = h.states[cd.entity];
        ensureColor(cd.entity);
        const color = cd.color || MEC_PALETTE[this._colIdx.get(cd.entity) % MEC_PALETTE.length];
        const subKids = buildSubTree(cd.entity);
        const realCount = subKids.filter((k) => !k.isSubOther).length;
        const ev = !!cd.ev_charger;
        const isVirt = mecIsVirtualPanel(cd.entity);
        const isPanel = !!(cd.panel || isVirt);
        const showIcon = !!(cd.icon || ev);
        const obj = {
          entity: cd.entity,
          name: cd.name || mecCleanName(st?.attributes.friendly_name) || cd.entity.replace(/^panel:/, ''),
          icon: cd.icon || (ev ? 'mdi:ev-station' : isPanel ? 'mdi:fuse' : st?.attributes.icon || 'mdi:flash'),
          showIcon,
          ev,
          isPanel,
          isVirtualPanel: isVirt,
          color,
          extra: cd.extra || undefined,
          always_show: !!cd.always_show,
          vis: ch.vis,
          parent: entityId,
          children: subKids,
          hasChildren: realCount > 0,
          realChildCount: realCount,
          members: subKids,
        };
        if (obj.hasChildren) this._subDev.set(obj.entity, obj);
        return obj;
      });
      if (c.subdevice_other !== false && !mecIsVirtualPanel(entityId)) {
        const remW = this._subOtherW(h, entityId);
        const otherId = 'subother:' + entityId;
        if (remW >= thr) this._sticky.set(otherId, now);
        const seen = this._sticky.get(otherId);
        const otherVis = !!(seen && now - seen < c.auto_hold * 1000);
        outKids.push({
          entity: otherId,
          name: this._t('other'),
          icon: 'mdi:dots-horizontal-circle',
          color: c.unknown_color || '#9e9e9e',
          isSubOther: true,
          parent: entityId,
          vis: otherVis,
          children: [],
          hasChildren: false,
          realChildCount: 0,
          members: [],
        });
      }
      return outKids;
    };
    const out = list.map((d) => {
      const st = h.states[d.entity];
      const color = d.color || MEC_PALETTE[this._colIdx.get(d.entity) % MEC_PALETTE.length];
      if (d.isGroup) {
        return {
          entity: d.entity, name: d.name, icon: d.icon, color, pin: false, isGroup: true, overflow: !!d.overflow,
          members: d.members.map((m) => {
            const subKids = buildSubTree(m.entity);
            const realCount = subKids.filter((k) => !k.isSubOther).length;
            const ev = !!m.ev_charger;
            const mObj = {
              entity: m.entity,
              name: m.name || mecCleanName(h.states[m.entity]?.attributes.friendly_name) || m.entity,
              icon: m.icon || (ev ? 'mdi:ev-station' : h.states[m.entity]?.attributes.icon || 'mdi:flash'),
              showIcon: !!(m.icon || ev),
              ev,
              color: m.color || MEC_PALETTE[(this._colIdx.get(m.entity) || 0) % MEC_PALETTE.length],
              children: subKids,
              hasChildren: realCount > 0,
              realChildCount: realCount,
              members: subKids,
            };
            if (mObj.hasChildren) this._subDev.set(mObj.entity, mObj);
            return mObj;
          }),
        };
      }
      const subKids = d.isUnknown ? [] : buildSubTree(d.entity);
      const realCount = subKids.filter((k) => !k.isSubOther).length;
      const ev = !!d.ev_charger;
      const isVirt = mecIsVirtualPanel(d.entity);
      const isPanel = !!(d.panel || isVirt);
      const obj = {
        entity: d.entity,
        name: d.name || mecCleanName(st?.attributes.friendly_name) || d.entity.replace(/^panel:/, ''),
        icon: d.icon || (ev ? 'mdi:ev-station' : isPanel ? 'mdi:fuse' : st?.attributes.icon || 'mdi:flash'),
        showIcon: !!(d.icon || ev),
        ev,
        isPanel,
        isVirtualPanel: isVirt,
        color,
        pin: d.source === 'grid',
        invPin: hasInv && d.source === 'inverter',
        extra: d.extra || undefined, // optional second reading shown in a small circle on the node
        isUnknown: !!d.isUnknown,
        children: subKids,
        hasChildren: realCount > 0,
        realChildCount: realCount,
        members: subKids,
      };
      if (obj.hasChildren) this._subDev.set(obj.entity, obj);
      return obj;
    });
    this._grpDev = new Map(out.filter((d) => d.isGroup).map((d) => [d.entity, d]));
    return out;
  }

  // Which group (if any) a load belongs to: its area (the entity's own, else its device's) or one of its labels.
  _groupOf(h, id) {
    return mecGroupOf(h, id, this._c);
  }

  // Turns the candidate loads into what goes on the ring: group nodes plus the loads left over.
  _group(h, cands, keep) {
    const c = this._c;
    const buckets = new Map();
    const solo = [];
    const hasInv = mecHasInverter(c);
    cands.forEach((x) => {
      if (x.d.source === 'grid' || (hasInv && x.d.source === 'inverter') || mecIsVirtualPanel(x.d.entity)) return solo.push(x); // grid/inverter/virtual panels stay ungrouped
      const g = this._groupOf(h, x.d.entity);
      if (!g) return solo.push(x);
      if (!buckets.has(g.key)) buckets.set(g.key, { ...g, items: [] });
      buckets.get(g.key).items.push(x);
    });
    const min = Math.max(1, Number(c.group_min) || 1);
    buckets.forEach((b, k) => {
      if (b.items.length < min) {
        solo.push(...b.items);
        buckets.delete(k);
      }
    });
    if (c.group_ungrouped === 'other') {
      const rest = solo.filter((x) => x.d.source !== 'grid' && !(hasInv && x.d.source === 'inverter') && !mecIsVirtualPanel(x.d.entity));
      if (rest.length >= min) {
        buckets.set('g:other', { key: 'g:other', name: this._t('other'), icon: 'mdi:dots-horizontal-circle', items: rest });
        rest.forEach((x) => solo.splice(solo.indexOf(x), 1));
      }
    }
    const out = solo.filter(keep).map((x) => x.d);
    buckets.forEach((b) => {
      b.items.sort((x, y) => (mecWatts(h, y.d.entity) || 0) - (mecWatts(h, x.d.entity) || 0));
      this._grp.set(b.key, b.items.map((x) => x.d.entity));
      if (b.items.some((x) => x.d.always_show)) this._always.add(b.key);
      if (b.items.some((x) => x.vis)) out.push({ entity: b.key, isGroup: true, name: b.name, icon: b.icon, members: b.items.map((x) => x.d) });
    });
    return out;
  }

  // More loads on show than the ring has room for: the busiest over the last ~5 minutes keep their own node and the rest
  // gather into one "Other" node that opens as a pop-up. Loads that are always shown, grid-fed or "Unknown" are never moved.
  _overflow(h, list) {
    const hasInv = mecHasInverter(this._c);
    const ring = list.filter((d) => d.source !== 'grid' && !(hasInv && d.source === 'inverter'));
    const ids = ring.map((d) => d.entity);
    this._trackAvg(h, ids);
    this._demoted = new Set();
    if (ring.length <= MEC_RING_MAX) return list;
    const shownNow = new Set(this._slots.filter(Boolean).map((s) => s.id));
    const fixed = (d) => d.isUnknown || d.always_show || (d.isGroup && this._always.has(d.entity));
    const room = MEC_RING_MAX - 1 - ring.filter(fixed).length; // one node is kept for the "Other" group
    // a load that is on show now is only replaced by one clearly busier (same margin as when a full ring takes a newcomer)
    const rank = (d) => (this._avg.get(d.entity) || 0) * (shownNow.has(d.entity) ? 1.3 : 1) + (shownNow.has(d.entity) ? 10 : 0);
    const movable = ring.filter((d) => !fixed(d)).sort((a, b) => rank(b) - rank(a));
    const rest = movable.slice(Math.max(0, room));
    if (!rest.length) return list;
    const restSet = new Set(rest);
    const members = [];
    rest.forEach((d) => (d.isGroup ? members.push(...d.members) : members.push(d)));
    rest.forEach((d) => this._demoted.add(d.entity));
    const ov = { entity: 'g:overflow', isGroup: true, overflow: true, name: this._t('other'), icon: 'mdi:dots-horizontal-circle', members };
    this._grp.set(ov.entity, members.map((m) => m.entity));
    this._avg.set(ov.entity, this._avg.get(ov.entity) || 0);
    return list.filter((d) => !restSet.has(d)).concat(ov);
  }

  // recent average power (a ~5 minute moving average) of ring entries; used to rank loads when there is not room for all
  _trackAvg(h, ids) {
    const now = Date.now();
    const dt = Math.min(60, (now - (this._avgT || now)) / 1000);
    this._avgT = now;
    const k = 1 - Math.exp(-dt / 300);
    ids.forEach((id) => {
      const w = this._w(h, id) || 0;
      const prev = this._avg.has(id) ? this._avg.get(id) : w;
      this._avg.set(id, prev + (w - prev) * k);
    });
  }

  // Live watts of a real sensor or recursive auto-sum of a virtual `panel:` box (never double-counts)
  _devW(h, id, seen) {
    if (!id) return 0;
    if (mecIsVirtualPanel(id)) {
      const vis = seen || new Set();
      if (vis.has(id)) return 0;
      vis.add(id);
      const kids = (this._directChildren && this._directChildren.get(id)) || [];
      return kids.reduce((a, cid) => a + this._devW(h, cid, vis), 0);
    }
    return Math.max(0, mecWatts(h, id) || 0);
  }

  // Unmeasured remainder under a metered parent device: parent W minus sum of all its direct real children / virtual sub-panels
  _subOtherW(h, parentId) {
    if (mecIsVirtualPanel(parentId)) return 0;
    const pw = Math.max(0, mecWatts(h, parentId) || 0);
    const kids = (this._directChildren && this._directChildren.get(parentId)) || [];
    const sum = kids.reduce((a, id) => a + this._devW(h, id), 0);
    return Math.max(0, pw - sum);
  }

  // power of a ring entry: a group is the sum of its members; a virtual panel sums its children; a metered device reports its sensor
  _w(h, id) {
    if (id === 'unknown:house') return this._unkW || 0;
    if (typeof id === 'string' && id.startsWith('subother:')) return this._subOtherW(h, id.slice(9));
    if (mecIsVirtualPanel(id)) return this._devW(h, id);
    const m = this._grp.get(id);
    return m ? m.reduce((a, e) => a + this._devW(h, e), 0) : mecWatts(h, id);
  }

  _subTreeKey(d) {
    if (!d) return '';
    const pf = d.isPanel ? 'P' : '';
    if (!d.hasChildren) return pf;
    if ((this._c.subdevice_display || 'always') !== 'always') return pf + '#' + d.realChildCount;
    const vis = (d.children || []).filter((k) => k.vis || k.always_show);
    return pf + '(' + vis.map((k) => k.entity + this._subTreeKey(k)).join(',') + ')';
  }

  // Available height (px) for the diagram stage when `fit_screen` or `max_height` is active.
  _availHeight() {
    const c = this._c || {};
    const explicit = Number(c.max_height);
    if (explicit > 0) return Math.max(200, explicit);
    if (c.fit_screen === false) return 0;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 0;
    if (!vh) return 0;
    let top = 0;
    if (this._stage && typeof this._stage.getBoundingClientRect === 'function') {
      const r = this._stage.getBoundingClientRect();
      if (r && r.top >= 0 && r.top < vh * 0.48) top = r.top;
    }
    const usable = top > 0 ? vh - top - 24 : vh * 0.88 - 24;
    return Math.max(280, Math.round(usable));
  }

  // ------------------------------------------------------------- update
  _update() {
    const h = this._hass;
    if (!h || !this._stage || !this._c) return;
    const vis = this._collectDevices(h);
    const slots = this._assignSlots(h, vis.filter((d) => !d.pin && !d.invPin)); // ring positions; null = held but idle
    const devs = vis.filter((d) => d.pin || d.invPin).concat(slots.filter(Boolean));
    const W = Math.max(240, this._stage.clientWidth || 360);
    const availH = this._availHeight();
    const key = [
      Math.round(W / 8), Math.round(availH / 8), this._batts().length, c0(this._c),
      devs.filter((d) => d.pin).map((d) => d.entity + '*' + this._subTreeKey(d)).join(','),
      devs.filter((d) => d.invPin).map((d) => d.entity + '^' + this._subTreeKey(d)).join(','),
      slots.map((d) => (d ? d.entity + this._subTreeKey(d) : '_')).join(','),
    ].join('|');
    if (key !== this._key) {
      this._key = key;
      this._build(W, devs, slots, availH);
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
    this._trackAvg(h, [...new Set([...byId.keys(), ...slots.filter(Boolean).map((s) => s.id)])]);
    const avg = (id) => this._avg.get(id) || 0;
    const always = new Set([...(c.devices || []).filter((d) => d && d.always_show).map((d) => d.entity), ...this._always]);
    slots.forEach((s) => {
      if (s && byId.has(s.id)) s.seen = now;
    });
    let released = false;
    const freed = new Set(); // spots given up because the load moved into the "Other" node
    slots.forEach((s, i) => {
      if (!s || byId.has(s.id)) return;
      if (this._demoted.has(s.id)) {
        slots[i] = null;
        freed.add(i);
      } else if (now - s.seen > hold) {
        slots[i] = null;
        released = true;
      }
    });
    const held = new Set(slots.filter(Boolean).map((s) => s.id));
    const fresh = ring.filter((d) => !held.has(d.entity)).sort((a, b) => avg(b.entity) - avg(a.entity)); // biggest first, so they land nearest the hub
    for (const d of fresh) {
      let i = slots.indexOf(null);
      if (i < 0 && slots.length < MEC_RING_MAX) i = slots.length;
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
    for (const i of [...freed].sort((a, b) => b - a)) if (slots[i] === null) slots.splice(i, 1); // a spot nobody took over: close it
    if (released) this._slots = slots.filter(Boolean); // close the gaps left by released spots
    const out = this._slots;
    while (out.length && !out[out.length - 1]) out.pop();
    return out.map((s) => (s && byId.has(s.id) ? byId.get(s.id) : null));
  }

  // ------------------------------------------------------------- layout
  // Pure geometry, hub at (0,0). Everything scales linearly with `u`.
  _layout(u, ring, pinned, hasBat, hasSolar, hasSB, hasInv, invPinned = []) {
    const D = 76 * u; // ring device diameter
    const r = D / 2;
    const hr = 46 * u; // house hub radius
    const rg = 42 * u; // grid and grid-fed loads (car charger)
    const pw = 80 * u; // pylon width
    const pTop = -32 * u; // pylon box top and bottom, relative to the grid wire row (the hub's y)
    const pBot = 64 * u;
    const nb = hasBat ? Math.max(1, this._batts().length) : 0;
    const multi = nb > 1;
    // several batteries sit side by side, so each is capped in size to keep the row compact
    const sizes = ['tiny', 'small', 'medium', 'large'];
    let want = sizes.indexOf(this._c && this._c.battery_scale) >= 0 ? sizes.indexOf(this._c.battery_scale) : 3;
    if (multi) want = Math.max(1, Math.min(want, nb >= 3 ? 1 : 2)); // `tiny` is for a single battery: with several it becomes `small`
    const bsz = MEC_BATTERY_SIZES[sizes[want]];
    const bw = bsz[0] * u; // battery width
    const bgap = 18 * u; // space between batteries
    const busH = 16 * u; // the shared bus sits this far beyond the batteries
    const Wb = nb * bw + Math.max(0, nb - 1) * bgap; // width of the whole row
    const bh = bsz[1] * u; // battery height (large = twice the old 92 px circle)
    const batCap = !multi && this._c && this._c.battery_scale === 'tiny' ? 36 * u : 0; // readings under a tiny battery
    const gapV = 34 * u;
    const pad = 10 * u;
    const EX = 45; // half-angle (deg) of the empty wedge on the left, kept clear for the grid/battery wires
    const span = 360 - 2 * EX;
    let R1 = 1.85 * D;
    let R2 = R1 + D + 40 * u;
    const rad = (d) => (d * Math.PI) / 180;
    const subAlways = (this._c && this._c.subdevice_display ? this._c.subdevice_display : 'always') === 'always';
    const isHoriz = (this._c && this._c.layout_mode) === 'horizontal';
    const visKidsOf = (dev) => (dev && dev.hasChildren ? (dev.children || []).filter((k) => k.vis || k.always_show) : []);
    const hasRingSubs = !isHoriz && subAlways && ring.some((d) => visKidsOf(d).length > 0);

    const items = [];
    const trunks = [];
    const subItems = [];
    let dropped = 0;

    if (isHoriz) {
      // Horizontal (widescreen) left-to-right tree layout for House loads and their nested panels/sub-devices
      const hSubD = (depth, isPanel) => Math.max(46 * u, D * (depth === 0 ? 1 : isPanel ? 0.84 : depth === 1 ? 0.78 : 0.72));
      const hBoxW = (sz, isPanel) => (isPanel ? sz * 1.12 : sz);
      const hBoxH = (sz, isPanel) => (isPanel ? sz * 1.06 : sz);
      const rowGap = 10 * u;
      const colGap = 58 * u;
      const kidsOfH = (dev) => (subAlways ? visKidsOf(dev) : []);
      const treeH = (dev, depth) => {
        if (!dev) return D;
        const sz = hSubD(depth, !!dev.isPanel);
        const ownH = hBoxH(sz, !!dev.isPanel);
        const kids = kidsOfH(dev);
        if (!kids.length) return ownH;
        const sumH = kids.reduce((a, k) => a + treeH(k, depth + 1), 0) + (kids.length - 1) * rowGap;
        return Math.max(ownH, sumH);
      };
      const activeRing = ring.filter(Boolean);
      if (activeRing.length) {
        const heights = activeRing.map((d) => treeH(d, 0));
        const totH = heights.reduce((a, b) => a + b, 0) + (activeRing.length - 1) * rowGap;
        let curY = -totH / 2;
        const placeRight = (parNode, dev, depth, y0, slotH) => {
          const kids = kidsOfH(dev);
          if (!kids.length) return;
          const parHalfW = hBoxW(parNode.D, !!(parNode.dev && parNode.dev.isPanel)) / 2;
          const maxKidHalfW = Math.max(...kids.map((k) => hBoxW(hSubD(depth, !!k.isPanel), !!k.isPanel) / 2));
          const nextX = parNode.x + parHalfW + colGap + maxKidHalfW;
          const khs = kids.map((k) => treeH(k, depth));
          const kTotH = khs.reduce((a, b) => a + b, 0) + (kids.length - 1) * rowGap;
          let cy = y0 + (slotH - kTotH) / 2;
          kids.forEach((kd, idx) => {
            const Dc = hSubD(depth, !!kd.isPanel);
            const hSlot = khs[idx];
            const node = {
              dev: kd,
              par: parNode,
              D: Dc,
              r: hBoxW(Dc, !!kd.isPanel) / 2,
              hr2: hBoxH(Dc, !!kd.isPanel) / 2,
              x: nextX,
              y: cy + hSlot / 2,
              depth,
              fromGrid: false,
              horiz: 1,
            };
            subItems.push(node);
            placeRight(node, kd, depth + 1, cy, hSlot);
            cy += hSlot + rowGap;
          });
        };
        activeRing.forEach((dev, idx) => {
          const hSlot = heights[idx];
          const cy = curY + hSlot / 2;
          const cx = hr + colGap + hBoxW(D, !!dev.isPanel) / 2;
          const it = {
            dev, R: Math.hypot(cx, cy), D, r: hBoxW(D, !!dev.isPanel) / 2, hr2: hBoxH(D, !!dev.isPanel) / 2,
            ux: 1, uy: 0, x: cx, y: cy, horiz: 1,
          };
          items.push(it);
          placeRight(it, dev, 1, curY, hSlot);
          curY += hSlot + rowGap;
        });
      }
    } else if (hasRingSubs) {
      // Disjoint-wedge radial tree layout: every top-level ring device owns an exclusive polar wedge
      // around the hub, and all of its nested sub-devices stay strictly inside that wedge at outer radii,
      // so no wire can ever cross under another device or sibling sub-device.
      const subD = (depth, isPanel) => Math.max(46 * u, D * (isPanel ? 0.84 : depth === 1 ? 0.78 : 0.72));
      const subR = (depth, isPanel) => (subD(depth, isPanel) * (isPanel ? 1.12 : 1)) / 2;
      const ringRadiusAt = (rRoot, depth) => {
        let R = rRoot;
        for (let d = 1; d <= depth; d++) {
          const prevR = d === 1 ? r : subR(d - 1, false);
          R += prevR + subR(d, false) + (d === 1 ? 28 : 24) * u;
        }
        return R;
      };
      const needSubAng = (dev, rRoot, depth) => {
        const Rc = ringRadiusAt(rRoot, depth);
        const effD = subD(depth, !!dev.isPanel) * (dev.isPanel ? 1.12 : 1);
        const own = 2 * Math.asin(Math.min(0.98, (effD + 10 * u) / (2 * Rc)));
        const kids = visKidsOf(dev);
        if (!kids.length) return own;
        const kidsSum = kids.reduce((a, k) => a + needSubAng(k, rRoot, depth + 1), 0);
        return Math.max(own, kidsSum);
      };
      const needSlotAng = (dev, rRoot) => {
        const selfA = 2 * Math.asin(Math.min(0.98, (D + 12 * u) / (2 * rRoot)));
        const kids = visKidsOf(dev);
        if (!kids.length) return selfA;
        const kidsSum = kids.reduce((a, k) => a + needSubAng(k, rRoot, 1), 0);
        return Math.max(selfA, kidsSum);
      };
      const spanRad = rad(span);
      const startRad = rad(180 + EX);
      const nSlots = ring.length;
      if (nSlots > 0) {
        // Grow R1 just enough that every root node and its full sub-device fan fit inside disjoint wedges
        for (let step = 0; step < 30; step++) {
          const tot = ring.reduce((a, d) => a + needSlotAng(d, R1), 0);
          if (tot <= spanRad * 0.99 || R1 >= 4.4 * D) break;
          R1 *= 1.06;
        }
        R2 = R1 + D + 40 * u;
        const needs = ring.map((d) => needSlotAng(d, R1));
        const totNeed = needs.reduce((a, b) => a + b, 0) || 1;
        const extraSlack = Math.max(0, spanRad - totNeed);
        // Distribute any leftover arc evenly so single/few devices stay balanced across the 270 deg arc
        const wedges = needs.map((w) => (totNeed > spanRad ? (w / totNeed) * spanRad : w + extraSlack / nSlots));

        const placeSubWedge = (parNode, parRad, dev, w0, w1, depth, fromGrid) => {
          const kids = visKidsOf(dev);
          if (!kids.length) return;
          const maxRc = Math.max(...kids.map((k) => subR(depth, !!k.isPanel)));
          let Rc = parRad + parNode.r + maxRc + (depth === 1 ? 28 : 24) * u;
          const kNeeds = kids.map((k) => needSubAng(k, R1, depth));
          const kTot = kNeeds.reduce((a, b) => a + b, 0) || 0.01;
          const avail = Math.max(0.01, w1 - w0);
          // Keep siblings naturally tight when wedge has excess slack, but never exceed [w0, w1]
          const used = Math.min(avail, kTot * 1.08);
          const halfUsed = used / 2;
          // If a parent has a very wide fan, push its children slightly further out so rays enter steeply and never graze neighbours
          if (halfUsed > 0.6) Rc += (halfUsed - 0.6) * 42 * u;
          const mid = (w0 + w1) / 2;
          let curA = mid - halfUsed;
          kids.forEach((kd, idx) => {
            const Dc = subD(depth, !!kd.isPanel);
            const rc = subR(depth, !!kd.isPanel);
            const swA = (kNeeds[idx] / kTot) * used;
            const a = curA + swA / 2;
            const node = {
              dev: kd,
              par: parNode,
              D: Dc,
              r: rc,
              x: Rc * Math.cos(a),
              y: Rc * Math.sin(a),
              depth,
              fromGrid,
            };
            subItems.push(node);
            placeSubWedge(node, Rc, kd, curA, curA + swA, depth + 1, fromGrid);
            curA += swA;
          });
        };

        let curA = startRad;
        for (let i = 0; i < nSlots; i++) {
          const w = wedges[i];
          const mid = curA + w / 2;
          const dev = ring[i];
          if (dev) {
            const it = { dev, R: R1, ux: Math.cos(mid), uy: Math.sin(mid), x: R1 * Math.cos(mid), y: R1 * Math.sin(mid) };
            items.push(it);
            placeSubWedge({ x: it.x, y: it.y, r: dev.isPanel ? (D * 1.12) / 2 : r, D, dev }, R1, dev, curA, curA + w, 1, false);
          }
          curA += w;
        }
      }
    } else {
      const sigMin = (2 * Math.asin(Math.min(1, (D + 10 * u) / (2 * R1))) * 180) / Math.PI;
      const cap = Math.max(1, Math.floor(span / sigMin));
      const nIn = Math.min(ring.length, cap);
      const nOut = Math.min(ring.length - nIn, 2 * Math.max(0, nIn - 1)); // up to two outer nodes per gap
      const sig = nIn ? span / nIn : span;
      dropped = ring.length - nIn - nOut;

      const mk = (dev, theta, R) => {
        if (!dev) return; // an idle load's held position: leave the space empty
        const t = rad(theta);
        items.push({ dev, R, ux: Math.cos(t), uy: Math.sin(t), x: R * Math.cos(t), y: R * Math.sin(t) });
      };
      for (let i = 0; i < nIn; i++) mk(ring[i], 180 + EX + (i + 0.5) * sig, R1);
      // outer ring: one connector per gap between inner nodes. With few outer nodes each gap
      // carries one straight spoke; beyond that, spokes switch to a trunk that forks into two curves.
      const G = Math.max(0, nIn - 1);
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
    }

    // Left column, top to bottom in `column_order`. Default: solar, battery, grid when solar also feeds the battery
    // directly (so that cable runs straight down), otherwise solar, grid, battery. Grid-fed loads (car charger) hang
    // off the pylon on the side away from the battery.
    const order = mecColumnOrder(this._c, hasSolar, hasBat, hasSB);
    const iS = order.indexOf('solar'), iB = order.indexOf('battery'), iG = order.indexOf('grid');
    const sbAdj = hasSB && iB === iS + 1; // solar directly above the battery: straight cable down between them
    const sbLane = hasSB && !sbAdj; // otherwise the solar -> battery cable runs down the left of the column
    const gbAdj = hasBat && Math.abs(iB - iG) === 1;
    const pinsBelow = hasBat && iB < iG; // battery above the pylon: grid-fed loads hang below it
    const sw = 80 * u;
    const sh = 64 * u;
    // one reading centred under the panel: "to house" without solar_battery, "to battery" when that cable uses the lane
    const readUnder = hasSolar && (hasSB ? sbLane : true);
    const pinH = pinned.length * (2 * rg + gapV);
    const height = { solar: sh + (readUnder ? 38 * u : 0), battery: bh + batCap + (multi ? 2 * busH : 0), grid: pBot - pTop + pinH };
    const gapAfter = (k, next) => (k === 'solar' ? (sbAdj && next === 'battery' ? 76 * u : readUnder ? 8 * u : gapV) : gapV);
    const blk = {};
    let cur = 0;
    order.forEach((k, i) => {
      blk[k] = { t: cur, b: cur + height[k] };
      cur = blk[k].b + (i < order.length - 1 ? gapAfter(k, order[i + 1]) : 0);
    });
    // the pylon's wire row, in stacking coordinates
    const row0 = blk.grid.t + (pinsBelow ? 0 : pinH) - pTop;
    const colTop0 = blk[order[0]].t - row0;
    const colBot0 = blk[order[order.length - 1]].b - row0;

    // Vertical placement. `house_position: grid` (default) keeps the house level with the pylon. `auto` moves it to where
    // the column and the ring overlap best, so the card is as short as it can be; among equally short placements the one
    // closest to the pylon's row wins (a level grid wire).
    const ringTop = Math.min(-hr, ...items.map((it) => it.y - r), ...subItems.map((s) => s.y - s.r));
    const ringBot = Math.max(hr, ...items.map((it) => it.y + r), ...subItems.map((s) => s.y + s.r));
    const lo0 = colBot0 - colTop0 <= ringBot - ringTop ? ringTop - colTop0 : ringBot - colBot0;
    const hi0 = colBot0 - colTop0 <= ringBot - ringTop ? ringBot - colBot0 : ringTop - colTop0;
    const gy = this._c && this._c.house_position === 'auto' ? Math.max(Math.min(lo0, hi0), Math.min(Math.max(lo0, hi0), 0)) : 0; // pylon row relative to the hub

    let by0 = 0, by1 = 0; // battery top and bottom, relative to the hub
    if (hasBat) {
      by0 = blk.battery.t - row0 + gy + (multi ? busH : 0); // several batteries: the top bus sits busH above
      by1 = by0 + bh;
    }
    const busT = by0 - busH; // top and bottom bus of several batteries, relative to the hub
    const busB = by1 + busH;
    const pTopH = gy + pTop;
    const pBotH = gy + pBot;
    // where the battery wire leaves: the right side of a single battery, or the right end of the bus nearer the hub
    const batAy = !hasBat ? 0 : multi ? (Math.abs(busT) <= Math.abs(busB) ? busT : busB) : Math.max(by0 + 14 * u, Math.min(by1 - 14 * u, 0));

    // Horizontal placement: clear of BOTH the ring AND any ring sub-devices, and far enough left that wires stay shallow
    const solT = hasSolar ? blk.solar.t - row0 + gy : 0; // panel top, relative to the hub
    const tanW = Math.tan((32 * Math.PI) / 180);
    const minLeft = items.length || subItems.length
      ? Math.min(...items.map((it) => it.x - r), ...subItems.map((s) => s.x - s.r))
      : -(hr + 10 * u);
    const colHalfR = Math.max(pw / 2, hasBat ? (multi ? Wb : bw) / 2 : 0);
    let inv = null;
    const invItems = [];
    let xc;
    if (hasInv) {
      const iw = 76 * u;
      const ih = 82 * u;
      const iy = 0;
      // Pre-compute inverter-fed branches (e.g. Garden Panel) as a clean vertical tidy tree
      // growing upward (dir = -1) or downward (dir = +1) from the inverter with zero overlaps.
      const relInv = [];
      const relInvSubs = [];
      if (invPinned.length) {
        const invSubD = (depth, isPanel) => Math.max(46 * u, D * (isPanel ? 0.84 : depth === 1 ? 0.78 : 0.72));
        const boxW = (sz, isPanel) => (isPanel ? sz * 1.12 : sz);
        const boxH = (sz, isPanel) => (isPanel ? sz * 1.06 : sz);
        if (isHoriz) {
          // In widescreen horizontal mode, inverter branches sit above/below the inverter and expand horizontally LEFT
          // (clear of Solar / Battery), keeping vertical height compact so the whole diagram scales up across the widescreen!
          const rowGap = 10 * u;
          const colGap = 44 * u;
          const kidsOfI = (dev) => (subAlways ? visKidsOf(dev) : []);
          const invTreeH = (dev, depth) => {
            const sz = depth === 0 ? D : invSubD(depth, !!dev.isPanel);
            const ownH = boxH(sz, !!dev.isPanel);
            const kids = kidsOfI(dev);
            if (!kids.length) return ownH;
            const sumH = kids.reduce((a, k) => a + invTreeH(k, depth + 1), 0) + (kids.length - 1) * rowGap;
            return Math.max(ownH, sumH);
          };
          const placeInvLeft = (parRel, dev, depth, y0, slotH) => {
            const kids = kidsOfI(dev);
            if (!kids.length) return [];
            const parHalfW = boxW(parRel.D, !!(parRel.dev && parRel.dev.isPanel)) / 2;
            const maxKidHalfW = Math.max(...kids.map((k) => boxW(invSubD(depth, !!k.isPanel), !!k.isPanel) / 2));
            const nextX = parRel.rx - parHalfW - colGap - maxKidHalfW;
            const khs = kids.map((k) => invTreeH(k, depth));
            const kTotH = khs.reduce((a, b) => a + b, 0) + (kids.length - 1) * rowGap;
            let cy = y0 + (slotH - kTotH) / 2;
            const out = [];
            kids.forEach((kd, idx) => {
              const Dc = invSubD(depth, !!kd.isPanel);
              const hSlot = khs[idx];
              const sn = {
                dev: kd, par: parRel, D: Dc, r: boxW(Dc, !!kd.isPanel) / 2, hr2: boxH(Dc, !!kd.isPanel) / 2,
                rx: nextX, ry: cy + hSlot / 2,
                depth, fromGrid: false, fromInv: true, horiz: -1,
              };
              out.push(sn);
              out.push(...placeInvLeft(sn, kd, depth + 1, cy, hSlot));
              cy += hSlot + rowGap;
            });
            return out;
          };
          const topList = invPinned.filter((_, idx) => idx % 2 === 0);
          const botList = invPinned.filter((_, idx) => idx % 2 === 1);
          const colTopEdge = Math.min(hasSolar ? solT - 10 * u : pTopH, pTopH);
          const colBotEdge = Math.max(hasBat ? (multi ? busB : by1 + batCap) : pBotH, pBotH);
          let curTopY = Math.min(-ih / 2 - 34 * u, colTopEdge - 20 * u);
          topList.forEach((dev) => {
            const th = invTreeH(dev, 0);
            const ry = curTopY - th / 2;
            const root = { dev, dir: -1, D, r: boxW(D, !!dev.isPanel) / 2, hr2: boxH(D, !!dev.isPanel) / 2, rx: 0, ry };
            const subs = placeInvLeft(root, dev, 1, curTopY - th, th);
            relInv.push(root);
            relInvSubs.push(...subs);
            curTopY -= th + 18 * u;
          });
          let curBotY = Math.max(ih / 2 + 34 * u, colBotEdge + 20 * u);
          botList.forEach((dev) => {
            const th = invTreeH(dev, 0);
            const ry = curBotY + th / 2;
            const root = { dev, dir: 1, D, r: boxW(D, !!dev.isPanel) / 2, hr2: boxH(D, !!dev.isPanel) / 2, rx: 0, ry };
            const subs = placeInvLeft(root, dev, 1, curBotY, th);
            relInv.push(root);
            relInvSubs.push(...subs);
            curBotY += th + 18 * u;
          });
        } else {
          const hGap = 16 * u;
          const vGap = 28 * u;
          const subTreeW = (dev, depth) => {
            const sz = depth === 0 ? D : invSubD(depth, !!dev.isPanel);
            const ownW = boxW(sz, !!dev.isPanel);
            const kids = subAlways ? visKidsOf(dev) : [];
            if (!kids.length) return ownW;
            const kidsW = kids.reduce((a, k) => a + subTreeW(k, depth + 1), 0) + (kids.length - 1) * hGap;
            return Math.max(ownW, kidsW);
          };
          const placeInvTree = (parRel, dev, dir, depth) => {
            const kids = subAlways ? visKidsOf(dev) : [];
            if (!kids.length) return [];
            const widths = kids.map((k) => subTreeW(k, depth));
            const totW = widths.reduce((a, b) => a + b, 0) + (kids.length - 1) * hGap;
            const parHalfH = boxH(parRel.D, !!(parRel.dev && parRel.dev.isPanel)) / 2;
            const maxKidHalfH = Math.max(...kids.map((k) => boxH(invSubD(depth, !!k.isPanel), !!k.isPanel) / 2));
            const nextY = parRel.ry + dir * (parHalfH + maxKidHalfH + vGap);
            let curX = parRel.rx - totW / 2;
            const out = [];
            kids.forEach((kd, idx) => {
              const Dc = invSubD(depth, !!kd.isPanel);
              const bwK = boxW(Dc, !!kd.isPanel);
              const wSlot = widths[idx];
              const sn = {
                dev: kd, par: parRel, D: Dc, r: bwK / 2,
                rx: curX + wSlot / 2, ry: nextY,
                depth, fromGrid: false, fromInv: true,
              };
              out.push(sn);
              out.push(...placeInvTree(sn, kd, dir, depth + 1));
              curX += wSlot + hGap;
            });
            return out;
          };
          const topList = invPinned.filter((_, idx) => idx % 2 === 0);
          const botList = invPinned.filter((_, idx) => idx % 2 === 1);
          [[-1, topList], [1, botList]].forEach(([dir, arr]) => {
            if (!arr.length) return;
            const groups = arr.map((dev) => {
              const rootH = boxH(D, !!dev.isPanel);
              const y0 = dir * (ih / 2 + 34 * u + rootH / 2);
              const root = { dev, dir, D, r: boxW(D, !!dev.isPanel) / 2, rx: 0, ry: y0 };
              const subs = placeInvTree(root, dev, dir, 1);
              const allN = [root, ...subs];
              const minRx = Math.min(...allN.map((n) => n.rx - n.r));
              const maxRx = Math.max(...allN.map((n) => n.rx + n.r));
              return { root, subs, minRx, maxRx, w: maxRx - minRx };
            });
            const gapX = 20 * u;
            const totW = groups.reduce((a, g) => a + g.w, 0) + Math.max(0, groups.length - 1) * gapX;
            let curX = -totW / 2;
            groups.forEach((g) => {
              const shiftX = arr.length === 1 ? 0 : curX - g.minRx;
              g.root.rx += shiftX;
              g.subs.forEach((s) => (s.rx += shiftX));
              relInv.push(g.root);
              relInvSubs.push(...g.subs);
              curX += g.w + gapX;
            });
          });
        }
      }
      const allRel = [...relInv, ...relInvSubs];
      const invHalfR = allRel.length ? Math.max(iw / 2, ...allRel.map((n) => n.rx + n.r)) : iw / 2;
      // In horizontal mode the inverter branch sits cleanly ABOVE solar / BELOW battery, so xc stays close to the inverter!
      const invHalfL = !isHoriz && allRel.length ? Math.max(iw / 2, ...allRel.map((n) => -(n.rx - n.r))) : iw / 2;
      const ix = Math.min(minLeft - 28 * u - invHalfR, -(hr + iw / 2 + 44 * u));
      inv = { x: ix, y: iy, w: iw, h: ih };
      const invL = ix - iw / 2;
      xc = Math.min(
        ix - invHalfL - (isHoriz ? 52 : 44) * u - colHalfR,
        invL - 48 * u - colHalfR,
        invL - Math.abs(gy - iy) / tanW - pw / 2,
        hasBat ? invL - Math.abs(batAy - iy) / tanW - (multi ? Wb / 2 + 10 * u : bw / 2) : invL - 48 * u - colHalfR,
        ...(hasSolar && hasSB ? [invL - 12 * u - sw / 2 - 84 * u] : [])
      );
      relInv.forEach((n) => {
        n.x = ix + n.rx;
        n.y = iy + n.ry;
        invItems.push(n);
      });
      relInvSubs.forEach((s) => {
        s.x = ix + s.rx;
        s.y = iy + s.ry;
        subItems.push(s);
      });
    } else {
      xc = Math.min(
        minLeft - 34 * u - colHalfR,
        -(hr + pw / 2 + 40 * u),
        -(Math.abs(gy) / tanW + pw / 2 + hr * 0.5),
        hasBat ? -(Math.abs(batAy) / tanW + (multi ? Wb / 2 + 10 * u : bw / 2) + hr * 0.5) : 0,
        // the "to house" reading right of the panel must clear ring loads at the panel's height
        ...(hasSolar && hasSB
          ? items
              .filter((it) => it.y + r > solT - 10 * u && it.y - r < solT + sh)
              .map((it) => it.x - r - 8 * u - sw / 2 - 84 * u)
          : [])
      ); // left column centre x
    }
    const pins = pinned.map((dev, k) => ({
      dev, k, x: xc, y: pinsBelow ? pBotH + gapV + rg + k * (2 * rg + gapV) : pTopH - gapV - rg - k * (2 * rg + gapV),
    }));
    let sol = null;
    if (hasSolar) sol = { w: sw, h: sh, t: solT };
    // left lane for cables between column blocks that are not neighbours
    const colHalfL = Math.max(pw / 2, hasBat ? (multi ? Wb : bw) / 2 : 0, hasSolar ? sw / 2 : 0, pins.length ? rg : 0);
    const laneX = xc - colHalfL - 14 * u;
    const lane = (!hasInv && hasBat && !gbAdj) || sbLane;

    // Sub-devices of grid-fed pinned loads (if any) fan cleanly to the left of the column
    if (subAlways && pins.length) {
      const placePinKids = (parNode, dev, baseAng, depth) => {
        const visKids = visKidsOf(dev);
        if (!visKids.length) return;
        const Dc = Math.max(44 * u, D * (depth === 1 ? 0.76 : 0.68));
        const rc = Dc / 2;
        const m = visKids.length;
        let dist = parNode.r + rc + 24 * u;
        const minStep = (dd) => 2 * Math.asin(Math.min(0.95, (Dc + 8 * u) / (2 * dd)));
        while (m > 1 && (m - 1) * minStep(dist) > 2.0) dist *= 1.08;
        const step = m > 1 ? Math.max(minStep(dist), 0.44) : 0;
        visKids.forEach((kd, idx) => {
          const a = baseAng + (idx - (m - 1) / 2) * step;
          const node = {
            dev: kd, par: parNode, D: Dc, r: rc,
            x: parNode.x + dist * Math.cos(a), y: parNode.y + dist * Math.sin(a),
            depth, fromGrid: true,
          };
          subItems.push(node);
          placePinKids(node, kd, a, depth + 1);
        });
      };
      pins.forEach((p) => placePinKids({ x: p.x, y: p.y, r: rg }, p.dev, Math.PI, 1));
    }

    const boxes = [];
    const addR = (x1, y1, x2, y2) => boxes.push([x1, y1, x2, y2]);
    const add = (x, y, rr) => addR(x - rr, y - rr, x + rr, y + rr);
    add(0, 0, hr);
    addR(xc - pw / 2, pTopH, xc + pw / 2, pBotH);
    if (hasBat) {
      const hw = multi ? Wb / 2 : Math.max(bw / 2, batCap ? 34 * u : 0);
      addR(xc - hw, multi ? busT : by0, xc + hw + (multi ? 10 * u : 0), multi ? busB : by1 + batCap);
    }
    pins.forEach((p) => add(p.x, p.y, rg));
    if (sol) addR(xc - sw / 2 - 8 * u, sol.t - 10 * u, xc + sw / 2 + 84 * u, sol.t + height.solar);
    if (inv) addR(inv.x - inv.w / 2, inv.y - inv.h / 2, inv.x + inv.w / 2, inv.y + inv.h / 2);
    invItems.forEach((it) => add(it.x, it.y, it.r));
    if (lane) addR(laneX - 4 * u, colTop0 + gy, xc, colBot0 + gy);
    items.forEach((it) => add(it.x, it.y, r));
    subItems.forEach((s) => add(s.x, s.y, s.r));
    const minX = Math.min(...boxes.map((b) => b[0]));
    const maxX = Math.max(...boxes.map((b) => b[2]));
    const minY = Math.min(...boxes.map((b) => b[1]));
    const maxY = Math.max(...boxes.map((b) => b[3]));
    return {
      u, D, r, hr, rg, pw, pTop: pTopH, pBot: pBotH, gy, bw, bh, batCap, by0, by1, batAy, xc, sol, inv, invItems, items, pins, trunks, subItems, R1, R2,
      nb, multi, bgap, busH, Wb, busT, busB,
      order, sbAdj, sbLane, gbAdj, pinsBelow, readUnder, laneX,
      dropped,
      needW: maxX - minX + 2 * pad, H: maxY - minY + 2 * pad,
      ox: pad - minX, oy: pad - minY,
    };
  }

  _build(W, devs, slots, availH = 0) {
    const c = this._c;
    const hasBat = this._hasBattery();
    const ring = slots || devs.filter((d) => !d.pin && !d.invPin);
    const pinned = devs.filter((d) => d.pin).slice(0, 4);
    const invPinned = devs.filter((d) => d.invPin).slice(0, 4);

    const sbl = mecSbList(c);
    const hasSolar = !!(c.solar || sbl.length);
    const hasSB = !!(sbl.length && hasBat);
    const hasInv = mecHasInverter(c);
    let L = this._layout(1, ring, pinned, hasBat, hasSolar, hasSB, hasInv, invPinned);
    // Scale proportionally to fit BOTH width AND (when fit_screen / max_height is active) available screen height.
    const uW = W / L.needW;
    const uMax = Math.max(1, Number(c.max_scale) || 3);
    const uH = availH > 0 ? availH / L.H : Infinity;
    const u = Math.max(0.35, Math.min(uMax, uW, uH));
    this._k = Math.max(1, u); // sizes that are fixed in pixels (lines, borders, glows, pulses) grow with it
    if (u !== 1) L = this._layout(u, ring, pinned, hasBat, hasSolar, hasSB, hasInv, invPinned);
    const { D, r, hr, rg, pw, pTop, pBot, bw, bh, by0, by1, xc, nb, multi, Wb, busT, busB } = L;
    const sx = L.ox + Math.max(0, (W - L.needW) / 2); // hub x
    const sy = L.oy; // hub y
    const gx = sx + xc;
    L.hx = sx;
    L.hy = sy;

    this._gw.textContent = '';
    this._gd.textContent = '';
    this._stage.querySelectorAll('.node').forEach((n) => n.remove());
    // the battery elements are kept across rebuilds (they are only repositioned), so a fill never resets or flashes
    this._battEls = (this._battEls || []).map((e, i) => {
      if (e && (!hasBat || i >= nb)) e.remove();
      return !hasBat || i >= nb ? null : e;
    });
    this._stage.querySelectorAll('.batt').forEach((n) => !this._battEls.includes(n) && n.remove()); // any stray copy
    this._stage.querySelectorAll('.scrim').forEach((n) => n.remove());
    this._scrim = null;
    this._xKeys = [];
    this._wires.clear();
    this._nodes.clear();
    this._layoutInfo = L;
    this._stageW = W;

    this._stage.style.height = Math.ceil(L.H) + 'px';
    this._svg.setAttribute('viewBox', `0 0 ${W} ${Math.ceil(L.H)}`);
    this._svg.setAttribute('preserveAspectRatio', 'none');
    this._stage.style.setProperty('--fsz', Math.max(8.5, 12.5 * u).toFixed(1) + 'px');
    this._stage.style.setProperty('--isz', Math.max(14, 22 * u).toFixed(1) + 'px');
    this._stage.style.setProperty('--k', this._k.toFixed(3));

    const col = c.colors;

    // ---- wires (path is drawn source -> sink; the sign of the flow picks the direction)
    const toHub = (x, y) => {
      const dx = sx - x, dy = sy - y, d = Math.hypot(dx, dy);
      return [sx - (dx / d) * hr, sy - (dy / d) * hr];
    };
    // polyline with rounded corners
    const rounded = (pts, rr) => {
      let d = `M${pts[0][0]} ${pts[0][1]}`;
      for (let i = 1; i < pts.length - 1; i++) {
        const [p0, p1, p2] = [pts[i - 1], pts[i], pts[i + 1]];
        const l1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        const k1 = Math.min(rr, l1 / 2), k2 = Math.min(rr, l2 / 2);
        d += ` L${p1[0] + ((p0[0] - p1[0]) / l1) * k1} ${p1[1] + ((p0[1] - p1[1]) / l1) * k1}`;
        d += ` Q${p1[0]} ${p1[1]} ${p1[0] + ((p2[0] - p1[0]) / l2) * k2} ${p1[1] + ((p2[1] - p1[1]) / l2) * k2}`;
      }
      return d + ` L${pts[pts.length - 1][0]} ${pts[pts.length - 1][1]}`;
    };
    const gyA = sy + L.gy; // the pylon's wire row
    const ivx = L.inv ? sx + L.inv.x : 0;
    const ivy = L.inv ? sy + L.inv.y : 0;
    const ivL = L.inv ? ivx - L.inv.w / 2 : 0;
    const ivR = L.inv ? ivx + L.inv.w / 2 : 0;
    if (L.inv) {
      this._addWire('grid', `M${gx + pw / 2} ${gyA} L${ivL} ${ivy}`);
      this._addWire('inv', `M${ivR} ${ivy} L${sx - hr} ${sy}`);
    } else {
      const gH = toHub(gx + pw / 2, gyA);
      this._addWire('grid', `M${gx + pw / 2} ${gyA} L${gH[0]} ${gH[1]}`);
    }
    const angOf = (x, y) => (Math.atan2(sy - y, sx - x) * 180) / Math.PI; // > 0 when the wire comes down into the hub
    const wireAngles = [angOf(gx + pw / 2, gyA)];
    const lx = sx + L.laneX; // left lane x, for cables between blocks that are not neighbours
    const cxs = Array.from({ length: nb }, (_, i) => gx + (i - (nb - 1) / 2) * (bw + L.bgap)); // battery centres
    const x1 = cxs[0];
    const xn = cxs[nb - 1];
    const yT = sy + L.busT; // the batteries' top and bottom buses (several batteries only)
    const yB = sy + L.busB;
    const stubs = (y, edge) => cxs.map((x) => `M${x} ${y} L${x} ${edge}`).join(' ');
    // continues a cable that has just reached the middle of a bus: along the bus both ways and down to every battery
    const fan = (y, edge) => `L${x1} ${y} M${gx} ${y} L${xn} ${y} ` + stubs(y, edge);
    const leftEdge = (k) =>
      k === 'battery' ? [gx - (multi ? Wb : bw) / 2, sy + (by0 + by1) / 2] : k === 'grid' ? [gx - pw / 2 + 4 * u, gyA] : [gx - L.sol.w / 2 + 4 * u, sy + L.sol.t + 40 * u];
    const viaLane = (a, b) => {
      const A = leftEdge(a), B = leftEdge(b);
      if (!multi) return rounded([A, [lx, A[1]], [lx, B[1]], B], 14 * u);
      // several batteries: the cable meets the left end of the bus on its own side (above or below the row), then runs along it
      const up = L.order.indexOf(a) < L.order.indexOf('battery');
      const y = up ? yT : yB;
      return rounded([A, [lx, A[1]], [lx, y], [x1, y]], 14 * u) + ` M${x1} ${y} L${xn} ${y} ` + stubs(y, up ? sy + by0 : sy + by1);
    };
    if (hasBat) {
      // battery -> house (or -> inverter in hybrid inverter mode)
      const bx = multi ? gx + Wb / 2 + 10 * u : gx + bw / 2;
      const by = sy + L.batAy;
      const bTarget = L.inv ? [ivL, ivy + L.inv.h * 0.28] : toHub(bx, by);
      wireAngles.push(angOf(bx, by));
      if (multi) {
        const edge = L.batAy === L.busT ? sy + by0 : sy + by1;
        this._addWire('bat', cxs.map((x) => `M${x} ${edge} L${x} ${by}`).join(' ') + ` M${x1} ${by} L${bx} ${by} M${bx} ${by} L${bTarget[0]} ${bTarget[1]}`);
      } else {
        this._addWire('bat', `M${bx} ${by} L${bTarget[0]} ${bTarget[1]}`);
      }
      if (!L.inv) {
        if (L.gbAdj) {
          // grid -> battery, straight between the two (past any grid-fed loads hanging on that side)
          if (multi) {
            this._addWire('gb', L.pinsBelow ? `M${gx} ${sy + pTop} L${gx} ${yB} ` + fan(yB, sy + by1) : `M${gx} ${sy + pBot} L${gx} ${yT} ` + fan(yT, sy + by0));
          } else {
            this._addWire('gb', L.pinsBelow ? `M${gx} ${sy + pTop} L${gx} ${sy + by1 + L.batCap}` : `M${gx} ${sy + pBot} L${gx} ${sy + by0}`);
          }
        } else {
          this._addWire('gb', viaLane('grid', 'battery'));
        }
      }
      if (hasSB) {
        const sTop = sy + L.sol.t + 62 * u;
        this._addWire('sb', L.sbAdj ? (multi ? `M${gx} ${sTop} L${gx} ${yT} ` + fan(yT, sy + by0) : `M${gx} ${sTop} L${gx} ${sy + by0}`) : viaLane('solar', 'battery')); // solar -> battery
      }
    }
    L.pins.forEach((p) => {
      const y = sy + p.y;
      const key = 'd:' + p.dev.entity;
      const dir = L.pinsBelow ? 1 : -1; // loads hang on the side of the pylon away from the battery
      const edge = L.pinsBelow ? sy + pBot : sy + pTop;
      if (p.k === 0) {
        this._addWire(key, `M${gx} ${edge} L${gx} ${y - dir * rg}`);
      } else {
        const tx = gx + rg + 12 * u; // shared trunk running along the right of the column
        const y1 = edge + dir * 12 * u;
        this._addWire(key, `M${gx} ${edge} L${gx} ${y1} L${tx} ${y1} L${tx} ${y} L${gx + rg} ${y}`);
      }
    });
    if (L.sol && c.solar) {
      // solar -> inverter (when hybrid inverter enabled) or solar -> house
      const px = gx + L.sol.w / 2;
      const py = sy + L.sol.t + 40 * u;
      if (L.inv) {
        const qx = ivL;
        const qy = ivy - L.inv.h * 0.28;
        const blockList = [...(L.invItems || []), ...(L.subItems || []).filter((s) => s.fromInv)];
        const seg2 = (qx - px) ** 2 + (qy - py) ** 2 || 1;
        const clear = blockList.every((n) => {
          const cx = sx + n.x, cy = sy + n.y;
          const t = Math.max(0, Math.min(1, ((cx - px) * (qx - px) + (cy - py) * (qy - py)) / seg2));
          return Math.hypot(px + (qx - px) * t - cx, py + (qy - py) * t - cy) > n.r + 10 * u;
        });
        if (clear) this._addWire('sol', `M${px} ${py} L${qx} ${qy}`);
        else this._addWire('sol', rounded([[px, py], [px + 16 * u, py], [px + 16 * u, qy], [qx, qy]], 12 * u));
      } else {
        const [qx, qy] = toHub(px, py);
        const segClear = (ax, ay, bx2, by2) => {
          const seg2 = (bx2 - ax) ** 2 + (by2 - ay) ** 2;
          const near = (cx, cy) => {
            const t = Math.max(0, Math.min(1, ((cx - ax) * (bx2 - ax) + (cy - ay) * (by2 - ay)) / seg2));
            return Math.hypot(ax + (bx2 - ax) * t - cx, ay + (by2 - ay) * t - cy);
          };
          const ringOk = L.items.every((it) => near(sx + it.x, sy + it.y) > r + 12 * u);
          // the column's own blocks below the panel (battery, pylon) must not be cut either
          const rects = [[gx - pw / 2, sy + pTop, gx + pw / 2, sy + pBot]];
          if (hasBat) rects.push([gx - (multi ? Wb : bw) / 2, sy + (multi ? busT : by0), gx + (multi ? Wb : bw) / 2 + (multi ? 10 * u : 0), sy + (multi ? busB : by1)]);
          const rectOk = rects.every(([x1, y1, x2, y2]) => {
            for (let i = 0; i <= 40; i++) {
              const t = i / 40, x = ax + (bx2 - ax) * t, y = ay + (by2 - ay) * t;
              if (x > x1 - 6 * u && x < x2 + 6 * u && y > y1 - 6 * u && y < y2 + 6 * u) return false;
            }
            return true;
          });
          return ringOk && rectOk;
        };
        if (segClear(px, py, qx, qy)) {
          this._addWire('sol', `M${px} ${py} L${qx} ${qy}`);
        } else {
          // out to the right of the column (clear of the car charger and its trunk), down, then a shallow run into the house
          const xb = gx + Math.max(rg, pw / 2, hasBat ? (multi ? Wb : bw) / 2 : 0) + (!L.pinsBelow && L.pins.length > 1 ? 34 : 18) * u;
          const run = (deg) => {
            const yt = sy - Math.abs(sx - xb) * Math.tan((deg * Math.PI) / 180); // where the shallow run starts
            return { yt, H: toHub(xb, yt) };
          };
          // the run into the house must stay steeper than any column wire coming down into the hub, so they never cross
          const minDeg = Math.max(14, ...wireAngles.filter((a) => a > 0).map((a) => a + 8));
          let pick = run(Math.max(minDeg, 40));
          for (let deg = Math.max(42, minDeg); deg >= minDeg; deg -= 2) {
            pick = run(deg);
            if (segClear(xb, pick.yt, pick.H[0], pick.H[1])) break;
          }
          this._addWire('sol', rounded([[px, py], [xb, py], [xb, pick.yt], pick.H], 18 * u));
        }
      }
    }
    L.trunks.forEach((t) => {
      this._addWire(t.key, `M${sx + t.ux * hr} ${sy + t.uy * hr} L${sx + t.ux * t.Rs} ${sy + t.uy * t.Rs}`);
    });
    // Exact border intersection point for either a circle or rectangular panel box
    const edgePt = (cx, cy, sz, isRect, dx, dy) => {
      const d = Math.hypot(dx, dy) || 1;
      const ux = dx / d, uy = dy / d;
      if (!isRect) return [cx + ux * (sz / 2), cy + uy * (sz / 2)];
      const hw = (sz * 1.12) / 2, hh = (sz * 1.06) / 2;
      const t = Math.min(Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : 1e9, Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : 1e9);
      return [cx + ux * t, cy + uy * t];
    };
    L.items.forEach((it) => {
      if (it.horiz) {
        const x0 = sx + hr, y0 = sy;
        const hw = ((it.D || D) * (it.dev.isPanel ? 1.12 : 1)) / 2;
        const x1 = sx + it.x - hw, y1 = sy + it.y;
        const mx = (x0 + x1) / 2;
        this._addWire('d:' + it.dev.entity, `M${x0} ${y0} C${mx} ${y0} ${mx} ${y1} ${x1} ${y1}`);
      } else if (it.fork) {
        // curved branch from the trunk's split point out to the node
        const S = [sx + it.fork.ux * it.fork.Rs, sy + it.fork.uy * it.fork.Rs];
        const C = [sx + it.x, sy + it.y];
        const dv = Math.hypot(S[0] - C[0], S[1] - C[1]);
        const v = [(S[0] - C[0]) / dv, (S[1] - C[1]) / dv];
        const E = edgePt(C[0], C[1], D, !!it.dev.isPanel, v[0], v[1]);
        const k = 0.5 * Math.hypot(E[0] - S[0], E[1] - S[1]);
        const c1 = [S[0] + it.fork.ux * k, S[1] + it.fork.uy * k];
        const c2 = [E[0] + v[0] * k, E[1] + v[1] * k];
        this._addWire('d:' + it.dev.entity, `M${S[0]} ${S[1]} C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${E[0]} ${E[1]}`);
      } else {
        const [ex, ey] = edgePt(sx + it.x, sy + it.y, D, !!it.dev.isPanel, -it.ux, -it.uy);
        this._addWire('d:' + it.dev.entity, `M${sx + it.ux * hr} ${sy + it.uy * hr} L${ex} ${ey}`);
      }
    });

    // ---- nodes
    this._addNode('home', sx, sy, hr * 2, { icon: 'mdi:home', color: col.grid, home: true, colors: col, extra: c.house_extra, xa: (3 * Math.PI) / 4 });
    if (L.inv) {
      this._addNode('inv', ivx, ivy, L.inv.w, {
        inv: true,
        box: { l: ivL, t: ivy - L.inv.h / 2, w: L.inv.w, h: L.inv.h },
        color: col.grid,
        entity: c.inverter_power || undefined,
        label: c.inverter_name || this._t('inverter'),
        extra: c.inverter_extra || undefined,
        xa: -Math.PI / 2,
      });
    }
    this._addNode('grid', gx, sy + L.gy, pw, {
      pylon: true, box: { l: gx - pw / 2, t: sy + pTop, w: pw, h: pBot - pTop }, color: col.grid, entity: c.grid, extra: c.grid_extra, xa: Math.PI,
      onClick: c.grid_history === false ? null : () => this._openHistory(),
    });
    this._batts().forEach((b, i) => {
      this._addBattery(i, cxs[i] - bw / 2, sy + by0, bw, bh, { entity: b.soc || b.discharge || b.charge || b.signed, extra: b.extra });
    });
    if (L.sol) {
      this._addNode('sol', gx, sy + L.sol.t + L.sol.h / 2, L.sol.w, {
        solar: true, box: { l: gx - L.sol.w / 2, t: sy + L.sol.t, w: L.sol.w, h: L.sol.h }, color: col.solar, entity: c.solar || sbl[0], extra: c.solar_extra, xa: Math.PI,
      });
      const under = { l: gx - L.sol.w / 2, t: sy + L.sol.t + L.sol.h + 4 * u, w: L.sol.w, h: 34 * u };
      // one reading per cable: "to house" sits right of the panel above its cable when solar_battery is set, otherwise
      // centred under the panel; "to battery" sits beside a straight cable down, or under the panel when it uses the lane
      if (c.solar) {
        const box = hasSB ? { l: gx + L.sol.w / 2 + 6 * u, t: sy + L.sol.t + 2 * u, w: 78 * u, h: 34 * u } : under;
        this._addNode('solh', 0, 0, 0, { rd: true, ctr: !hasSB, box, color: col.solar, entity: c.solar });
      }
      if (hasSB) {
        const midY = (sy + L.sol.t + 62 * u + sy + by0) / 2;
        const box = L.sbAdj ? { l: gx + 8 * u, t: midY - 17 * u, w: 62 * u, h: 34 * u } : under;
        this._addNode('solb', 0, 0, 0, { rd: true, ctr: !L.sbAdj, box, color: col.solar, entity: sbl[0] });
      }
    }
    const subMode = c.subdevice_display || 'always';
    (L.invItems || []).forEach((it) => {
      const cx = sx + it.x, cy = sy + it.y;
      const ax = ivx + Math.max(-L.inv.w * 0.28, Math.min(L.inv.w * 0.28, cx - ivx));
      const ay = ivy + it.dir * (L.inv.h / 2);
      const [ex, ey] = edgePt(cx, cy, it.D || D, !!it.dev.isPanel, ax - cx, ay - cy);
      this._addWire('d:' + it.dev.entity, `M${ax} ${ay} L${ex} ${ey}`);
    });
    (L.subItems || []).forEach((s) => {
      const px = sx + s.par.x, py = sy + s.par.y;
      const cx = sx + s.x, cy = sy + s.y;
      const parSz = s.par.D || (s.par.r * 2);
      const parRect = !!(s.par.dev && s.par.dev.isPanel);
      if (s.horiz) {
        const parHW = (parSz * (parRect ? 1.12 : 1)) / 2;
        const chHW = (s.D * (s.dev.isPanel ? 1.12 : 1)) / 2;
        const x0 = px + s.horiz * parHW, y0 = py;
        const x1 = cx - s.horiz * chHW, y1 = cy;
        const mx = (x0 + x1) / 2;
        this._addWire('sub:' + s.dev.entity, `M${x0} ${y0} C${mx} ${y0} ${mx} ${y1} ${x1} ${y1}`);
      } else {
        const [sx0, sy0] = edgePt(px, py, parSz, parRect, cx - px, cy - py);
        const [ex0, ey0] = edgePt(cx, cy, s.D, !!s.dev.isPanel, px - cx, py - cy);
        this._addWire('sub:' + s.dev.entity, `M${sx0} ${sy0} L${ex0} ${ey0}`);
      }
    });
    L.pins.forEach((p) => {
      const exp = subMode !== 'always' && p.dev.hasChildren;
      this._addNode('d:' + p.dev.entity, gx, sy + p.y, rg * 2, {
        icon: p.dev.icon, color: col.grid, entity: (exp || p.dev.isVirtualPanel) ? undefined : p.dev.entity, label: p.dev.name, dropIconWhenSmall: true,
        panel: !!p.dev.isPanel, virt: !!p.dev.isVirtualPanel,
        grp: exp, badge: exp ? p.dev.realChildCount : undefined, onClick: exp ? () => this._toggle(p.dev.entity) : null,
        extra: p.dev.extra, xa: (L.pinsBelow ? 1 : -1) * Math.PI / 2, // the cable arrives from the pylon, so the extra sits on the far side
      });
    });
    (L.invItems || []).forEach((it) => {
      const exp = subMode !== 'always' && it.dev.hasChildren;
      const hasIco = !!it.dev.showIcon;
      this._addNode('d:' + it.dev.entity, sx + it.x, sy + it.y, D, {
        icon: hasIco ? it.dev.icon : undefined,
        noIcon: !hasIco,
        dropIconWhenSmall: true,
        ev: !!it.dev.ev,
        panel: !!it.dev.isPanel,
        virt: !!it.dev.isVirtualPanel,
        grp: exp,
        badge: exp ? it.dev.realChildCount : undefined,
        onClick: exp ? () => this._toggle(it.dev.entity) : null,
        color: it.dev.color,
        entity: (exp || it.dev.isVirtualPanel) ? undefined : it.dev.entity,
        label: it.dev.name,
        extra: it.dev.extra,
        xa: (it.dir * Math.PI) / 2,
      });
    });
    L.items.forEach((it) => {
      const g = it.dev.isGroup;
      const exp = !g && subMode !== 'always' && it.dev.hasChildren;
      const hasIco = !!it.dev.showIcon;
      this._addNode('d:' + it.dev.entity, sx + it.x, sy + it.y, D, g
        ? { icon: it.dev.icon, dropIconWhenSmall: true, grp: true, badge: it.dev.members.length, color: it.dev.color, label: it.dev.name, onClick: () => this._toggle(it.dev.entity) }
        : exp
          ? { icon: hasIco ? it.dev.icon : undefined, noIcon: !hasIco, dropIconWhenSmall: true, ev: !!it.dev.ev, panel: !!it.dev.isPanel, virt: !!it.dev.isVirtualPanel, grp: true, badge: it.dev.realChildCount, color: it.dev.color, label: it.dev.name, extra: it.dev.extra, xa: Math.atan2(it.y, it.x), onClick: () => this._toggle(it.dev.entity) }
          : { icon: hasIco ? it.dev.icon : undefined, noIcon: !hasIco, dropIconWhenSmall: true, ev: !!it.dev.ev, panel: !!it.dev.isPanel, virt: !!it.dev.isVirtualPanel, color: it.dev.color, entity: (it.dev.isUnknown || it.dev.isVirtualPanel) ? undefined : it.dev.entity, label: it.dev.name, extra: it.dev.extra, xa: Math.atan2(it.y, it.x) }); // the cable arrives from the hub: the extra sits opposite
    });
    (L.subItems || []).forEach((s) => {
      const cx = sx + s.x, cy = sy + s.y;
      const px = sx + s.par.x, py = sy + s.par.y;
      const hasIco = !!s.dev.showIcon;
      this._addNode('sub:' + s.dev.entity, cx, cy, s.D, {
        icon: hasIco ? s.dev.icon : undefined,
        noIcon: !hasIco,
        dropIconWhenSmall: true,
        ev: !!s.dev.ev,
        panel: !!s.dev.isPanel,
        virt: !!s.dev.isVirtualPanel,
        sub: true,
        subother: !!s.dev.isSubOther,
        color: s.dev.color,
        entity: (s.dev.isSubOther || s.dev.isVirtualPanel) ? undefined : s.dev.entity,
        label: s.dev.name,
        extra: s.dev.extra,
        xa: Math.atan2(cy - py, cx - px),
      });
    });
    this._placeExtras();
    if (this._open) this._expand(); // a rebuild (resize, a device appearing) keeps an open group open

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
    const k = this._k || 1;
    path.setAttribute('stroke-width', (2 * k).toFixed(2));
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('stroke', 'var(--divider-color,#555)');
    path.setAttribute('opacity', '0.6');
    this._gw.appendChild(path);
    const len = Math.max(1, path.getTotalLength());
    const n = Math.max(1, Math.round(len / (this._c.pulse_spacing * k)));
    const g = document.createElementNS(SVGNS, 'g');
    g.style.display = 'none';
    const dots = [];
    for (let i = 0; i < n; i++) {
      const dot = document.createElementNS(SVGNS, 'circle');
      dot.setAttribute('r', (3 * k).toFixed(2));
      dot.setAttribute('stroke-opacity', '0.3');
      dot.setAttribute('stroke-width', (5 * k).toFixed(2));
      g.appendChild(dot);
      dots.push(dot);
    }
    this._gd.appendChild(g);
    this._wires.set(key, {
      path, g, dots, len, n, spacing: len / n, phase: Math.random() * len,
      speed: 0, dir: 1, active: false, mixKey: '',
    });
  }

  // the small second-reading circle; `meta` is queued for _placeExtras, which picks its spot once every element exists
  _makeExtra(host, box, o, size, round) {
    const u = this._layoutInfo.u;
    const big = this._c.extra_size === 'large'; // large: the text is 2px bigger and the circle grows to hold it
    const d = Math.max(22, Math.round(size * 0.4)) + (big ? 4 : 0);
    const fs = Math.max(8, 10 * Math.max(0.8, u)) + (big ? 2 : 0);
    const x2 = document.createElement('div');
    x2.className = 'x2';
    x2.style.cssText = `width:${d}px;height:${d}px;font-size:${fs.toFixed(1)}px`;
    x2.dataset.fs = fs.toFixed(1);
    x2.textContent = '–';
    x2.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: o.extra } }));
    });
    host.appendChild(x2);
    (this._x2list = this._x2list || []).push({ el: x2, node: host, box, d, round, bw: round ? 3 * (this._k || 1) : 0, a: o.xa == null ? -Math.PI / 2 : o.xa });
    return x2;
  }

  _addNode(key, x, y, size, o) {
    const pw0 = o.panel && !o.box ? size * 1.12 : size;
    const ph0 = o.panel && !o.box ? size * 1.06 : size;
    const box = o.box || { l: x - pw0 / 2, t: y - ph0 / 2, w: pw0, h: ph0 };
    const el = document.createElement('div');
    el.className = 'node idle' + (o.home ? ' home' : '') + (o.pylon ? ' pylon' : '') + (o.solar ? ' solar' : '') + (o.inv ? ' inv' : '') + (o.panel ? ' panel' : '') + (o.virt ? ' virt' : '') + (o.rd ? ' rd' : '') + (o.ctr ? ' ctr' : '') + (o.grp ? ' grp' : '') + (o.xn ? ' xn' : '') + (o.sub ? ' sub' : '') + (o.subother ? ' subother' : '') + (o.ev ? ' ev' : '');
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
      holder.innerHTML = mecPylonSvg();
      const svg = holder.firstElementChild;
      svg.style.width = '100%';
      svg.style.height = 64 * this._layoutInfo.u + 'px';
      icon.replaceWith(svg);
      icon = svg;
    } else if (o.inv) {
      const hd = document.createElement('div');
      hd.className = 'inv-hd';
      hd.innerHTML = mecInverterSvg();
      icon.replaceWith(hd);
      icon = hd;
    } else if (o.panel && (!o.icon || o.noIcon)) {
      const hd = document.createElement('div');
      hd.className = 'pnl-hd';
      hd.innerHTML = mecPanelSvg();
      icon.replaceWith(hd);
      icon = hd;
    } else {
      // on very narrow screens drop the icon so the text still fits the circle
      if (o.icon) icon.setAttribute('icon', o.icon);
      const minU = o.ev ? 0.5 : 0.65;
      if (!o.icon || o.noIcon || (o.dropIconWhenSmall && this._layoutInfo.u < minU)) icon.style.display = 'none';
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
        ci.setAttribute('r', sz / 2 - 2 * (this._k || 1)); // the middle of the hub's border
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
      const text = mecSplitLabel(o.label, o.noIcon && !o.panel ? 3 : 2);
      const longest = Math.max(...text.split('\n').map((l) => l.length));
      const base = longest <= 6 ? 10.5 : longest <= 8 ? 9.4 : longest <= 10 ? 8.3 : longest <= 12 ? 7.5 : 6.9;
      const subScale = o.sub ? 0.92 : 1;
      const nm = el.querySelector('.nm');
      nm.textContent = text;
      nm.style.setProperty('--nsz', (base * subScale * Math.max(0.75, this._layoutInfo.u)).toFixed(1) + 'px');
      nm.style.setProperty('--nl', Math.max(2, text.split('\n').length));
      nm.style.maxWidth = Math.round(box.w * (o.panel || o.inv ? 0.9 : 0.82)) + 'px';
      el.title = o.label;
    }
    let badge = null;
    if (o.badge != null) {
      badge = document.createElement('div');
      badge.className = 'bdg';
      badge.textContent = o.badge;
      el.appendChild(badge);
    }
    const x2 = o.extra ? this._makeExtra(el, box, o, size, !o.box) : null;
    if (o.onClick) {
      el.addEventListener('click', o.onClick);
    } else if (o.entity) {
      el.addEventListener('click', () =>
        this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: o.entity } }))
      );
    }
    this._stage.appendChild(el);
    this._nodes.set(key, {
      el, icon, val: el.querySelector('.val'), val2: el.querySelector('.val2'),
      top: el.querySelector('.top'), sub: el.querySelector('.sub'), segs, badge, x2,
    });
  }

  _addBattery(i, l, t, w, h, o) {
    const u = this._layoutInfo.u;
    this._battEls = this._battEls || [];
    let el = this._battEls[i];
    // `isConnected` is false while Home Assistant has the whole card detached (edit mode): never use it to decide
    // the battery is gone, or a second one is created next to the first
    if (!el || el.parentNode !== this._stage) {
      if (el) el.remove();
      el = document.createElement('div');
      el.className = 'batt';
      el.innerHTML =
        '<div class="nub"></div><div class="body">' +
        '<div class="fillwrap"><div class="fill"><div class="sheen"></div><div class="sheen b"></div></div></div>' +
        '<svg class="bolt" viewBox="0 0 24 24"><path d="M7 2v11h3v9l7-12h-4l4-8z"/></svg>' +
        '<div class="txt"><div class="nm"></div><div class="pct"></div><div class="kw"></div></div></div>';
      if (o.entity) {
        el.addEventListener('click', () =>
          this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: o.entity } }))
        );
      }
      this._stage.appendChild(el);
      this._battEls[i] = el;
    }
    // geometry only: never touch the colour / fill custom properties so the element keeps its state
    el.style.left = l + 'px';
    el.style.top = t + 'px';
    el.style.width = w + 'px';
    el.style.height = h + 'px';
    el.classList.toggle('lowh', h < 100); // a very small battery has no room for the charging bolt as well as its name
    const cap = !!this._layoutInfo.batCap;
    el.classList.toggle('cap', cap); // tiny battery: readings underneath, like the pylon and the panel
    el.style.setProperty('--nh', ((cap ? 6 : 10) * u).toFixed(1) + 'px');
    el.style.setProperty('--bsc', Math.min(1, w / (112 * u)).toFixed(3)); // text shrinks with a smaller battery
    // while charging the whole fill is `charge_shimmer` (purple); the shimmer bands sweeping through it are a lighter tint of it
    const hi = mecTint(this._c.colors.charge_shimmer, 0.6);
    el.style.setProperty('--sh0', mecRgba(hi, 0));
    el.style.setProperty('--shc', mecRgba(hi, 0.75));
    el.style.setProperty('--shc2', mecRgba(hi, 0.55));
    el.querySelectorAll(':scope > .x2').forEach((n) => n.remove());
    const bx2 = o.extra ? this._makeExtra(el, { l, t, w, h }, { extra: o.extra, xa: Math.PI / 4 }, Math.min(w, h), false) : null;
    this._nodes.set(i ? 'battery' + (i + 1) : 'battery', {
      x2: bx2, el, fill: el.querySelector('.fill'), pct: el.querySelector('.pct'), kw: el.querySelector('.kw'), nm: el.querySelector('.nm'),
    });
  }

  // -------------------------------------------------------------- state
  _apply(h, devs) {
    const c = this._c;
    const thr = c.flow_min; // grid / battery / solar wires and readouts
    const dthr = c.hide_below; // ring loads only
    const col = c.colors;
    const hasBat = this._hasBattery();

    let G = mecWatts(h, c.grid) || 0;
    if (c.grid_invert) G = -G;

    // batteries: separate "into battery" and "out to house" sensors (or a single signed one as a fallback); the wires use the totals
    const bats = this._batts();
    const per = bats.map((b) => {
      let ch = 0;
      let di = 0;
      if (b.charge || b.discharge) {
        ch = Math.max(0, mecWatts(h, b.charge) || 0);
        di = Math.max(0, mecWatts(h, b.discharge) || 0);
      } else if (b.signed) {
        let B = mecWatts(h, b.signed) || 0;
        if (b.invert) B = -B;
        di = Math.max(0, B);
        ch = Math.max(0, -B);
      }
      return { chg: ch, dis: di, soc: b.soc ? parseFloat(h.states[b.soc]?.state) : NaN };
    });
    const chg = per.reduce((a, x) => a + x.chg, 0);
    const dis = per.reduce((a, x) => a + x.dis, 0);

    const S = c.solar ? Math.max(0, mecWatts(h, c.solar) || 0) : 0; // solar -> house
    const sbl = mecSbList(c);
    const SB = hasBat ? sbl.reduce((a, id) => a + Math.max(0, mecWatts(h, id) || 0), 0) : 0; // solar -> batteries, direct (all units added up)
    const ws = devs.map((d) => Math.max(0, this._w(h, d.entity) || 0));
    const pinned = devs.reduce((a, d, i) => a + (d.pin ? ws[i] : 0), 0);

    // grid power is split: pinned loads and battery charging come straight off the grid;
    // whatever is left feeds the inverter / house hub (negative = exporting through the hub)
    const hasInv = mecHasInverter(c);
    const gridToBat = Math.max(0, chg - SB); // the rest of the charging comes off the grid
    const toHub = G - pinned - gridToBat;
    const invTotalOut = Math.max(0, toHub + S + dis); // total AC output available from inverter / supply
    let invBranchW = 0;
    if (hasInv) (this._invAllIds || []).forEach((id) => (invBranchW += this._devW(h, id)));
    const hubLoad = hasInv ? Math.max(0, invTotalOut - invBranchW) : invTotalOut; // power remaining for the house itself
    // "Unknown" = what the house draws beyond every included top-level house ring device (idle or hidden ones count too)
    let known = 0;
    (this._allIds || []).forEach((id) => (known += this._devW(h, id)));
    const unkW = c.unknown ? Math.max(0, hubLoad - known) : 0;
    this._unkW = unkW;
    devs.forEach((d, i) => {
      if (d.isUnknown) ws[i] = unkW;
    });


    // the wires to the loads keep their original grid / battery colour mix; only the solar wire is yellow
    const sup = [
      [Math.max(0, toHub), col.grid],
      [dis, col.battery],
    ].filter((s) => s[0] > 0);
    const supTot = sup.reduce((a, s) => a + s[0], 0);
    const mix = supTot > 0 ? sup.map((s) => [s[0] / supTot, s[1]]) : [[1, col.grid]];
    const invSup = [[Math.max(0, toHub), col.grid], [dis, col.battery], [S, col.solar]].filter((x) => x[0] > 0);
    const invTot = invSup.reduce((a, x) => a + x[0], 0);
    const invMix = invTot > 0 ? invSup.map((x) => [x[0] / invTot, x[1]]) : [[1, col.grid]];
    const hubColor = [[Math.max(0, toHub), col.grid], [dis, col.battery], [S, col.solar]].reduce((a, b) => (b[0] > a[0] ? b : a))[1];

    // ---- wires
    if (hasInv) {
      const gridToInv = G - pinned; // total grid import/export through the hybrid inverter
      this._flow('grid', gridToInv, gridToInv >= 0 ? [[1, col.grid]] : [[1, col.battery]]);
      if (c.solar) this._flow('sol', S, [[1, col.solar]]);
      const batToInv = dis - gridToBat; // + discharging to inverter, - charging from inverter
      this._flow('bat', batToInv, batToInv >= 0 ? [[1, col.battery]] : [[1, col.charge_shimmer]]);
      if (SB > 0 || sbl.length) this._flow('sb', SB, [[1, col.solar]]);
      this._flow('inv', hubLoad, invMix);
    } else {
      this._flow('grid', toHub, toHub >= 0 ? [[1, col.grid]] : [[1, col.battery]]);
      if (c.solar) this._flow('sol', S, [[1, col.solar]]);
      this._flow('bat', dis, [[1, col.battery]]);
      this._flow('gb', gridToBat, [[1, col.grid]]);
      if (SB > 0 || sbl.length) this._flow('sb', SB, [[1, col.solar]]);
    }
    devs.forEach((d, i) => this._flow('d:' + d.entity, ws[i], d.pin ? [[1, col.grid]] : d.invPin ? invMix : mix, dthr));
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
      const bands = (c.grid_bands || MEC_GRID_BANDS.map(([f, col2]) => [f * (c.fuse_rating > 0 ? c.fuse_rating : 100), col2])).slice().sort((a, b) => b[0] - a[0]);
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
        sn.icon.innerHTML = mecSolarSvg(q / 50, this._uid, col.solar);
      }
      if (sn.x2 && c.solar_extra) this._setExtra(sn.x2, this._extraText(h, c.solar_extra));
      sn.el.classList.toggle('on', tot >= thr);
      sn.el.classList.toggle('idle', tot < thr);
      this._node('solh', { val: this._fmt(S), valColor: S >= thr ? col.solar : '', sub: sbl.length ? this._t('to_house') : this._t('solar'), active: S >= thr });
      this._node('solb', { val: this._fmt(SB), valColor: SB >= thr ? col.solar : '', sub: this._t('to_battery'), active: SB >= thr });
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
    this._node('home', { val: this._fmt(hubLoad), sub: this._t('house'), active: true, color: hubColor, x2: c.house_extra ? this._extraText(h, c.house_extra) : undefined });
    if (hasInv) {
      const rawInv = c.inverter_power ? mecWatts(h, c.inverter_power) : null;
      const invW = rawInv != null ? Math.abs(rawInv) : invTotalOut;
      const invLim = c.inverter_limit > 0 ? c.inverter_limit : 11000;
      const invF = Math.min(1, invW / invLim);
      const invActive = invW >= thr || gridToBat >= thr;
      const invCol = invF > 0.75 ? `hsl(${Math.round(120 * (1 - invF))} 90% 50%)` : hubColor;
      this._node('inv', {
        val: this._fmt(invW),
        active: invActive,
        color: invCol,
        glow: { blur: 4 + 22 * invF, spread: -2 + 4 * invF },
        x2: c.inverter_extra ? this._extraText(h, c.inverter_extra) : undefined,
      });
    }
    this._node('grid', {
      val: (G >= thr ? '→ ' : G <= -thr ? '← ' : '') + this._fmt(G),
      sub: this._t('grid'),
      color: gridColor,
      active: Math.abs(G) >= thr,
      x2: c.grid_extra ? this._extraText(h, c.grid_extra) : undefined,
    });
    bats.forEach((b, i) => {
      // outline: green unless discharging; it then runs towards red as the discharge approaches the battery's `inverter_limit`.
      // The fill colour follows the state of charge. The reading is whichever of charge / discharge is flowing.
      const x = per[i];
      const f = Math.min(1, x.dis / (b.limit > 0 ? b.limit : 11000));
      const charging = x.chg >= thr;
      this._battery({
        key: i ? 'battery' + (i + 1) : 'battery',
        name: b.name || (bats.length > 1 ? this._t('battery') + ' ' + (i + 1) : ''),
        soc: x.soc,
        fill: charging ? c.colors.charge_shimmer : c.colors.battery_fill || mecFillColor(x.soc), // purple while charging, else by state of charge (colors.battery_fill forces one fixed colour)
        color: `hsl(${Math.round(120 * (1 - f))} 90% 50%)`,
        glow: 6 + 16 * f,
        charging,
        kw: charging ? '↓ ' + this._fmt(x.chg) : x.dis >= thr ? '↑ ' + this._fmt(x.dis) : '0 W',
        cd: 2.4 - 1.6 * f, // charging sweep gets faster with the charge rate
        x2: b.extra ? this._extraText(h, b.extra) : undefined,
      });
    });
    const subMode = c.subdevice_display || 'always';
    devs.forEach((d, i) => {
      // background glow grows with power up to `device_glow_max`
      const f = Math.min(1, ws[i] / (c.device_glow_max > 0 ? c.device_glow_max : 2000));
      const badge = d.isGroup ? d.members.length : (subMode !== 'always' && d.hasChildren ? d.realChildCount : undefined);
      this._node('d:' + d.entity, { val: this._fmt(ws[i]), active: ws[i] >= dthr, glow: d.pin ? null : { blur: 4 + 30 * f, spread: -2 + 6 * f }, badge, x2: d.extra ? this._extraText(h, d.extra) : undefined });
    });
    ((this._layoutInfo && this._layoutInfo.subItems) || []).forEach((s) => {
      const w = s.dev.isSubOther ? this._subOtherW(h, s.dev.parent) : this._devW(h, s.dev.entity);
      const key = 'sub:' + s.dev.entity;
      const f = Math.min(1, w / (c.device_glow_max > 0 ? c.device_glow_max : 2000));
      this._flow(key, w, s.fromGrid ? [[1, col.grid]] : s.fromInv ? invMix : mix, dthr);
      this._node(key, { val: this._fmt(w), active: w >= dthr, glow: { blur: 4 + 30 * f, spread: -2 + 6 * f }, x2: s.dev.extra ? this._extraText(h, s.dev.extra) : undefined });
    });
    this._mix = mix;
    this._dthr = dthr;
    this._syncExpansion();
    this._applyExpansion(h, mix, dthr);
  }

  // ------------------------------------------------------- group & sub-device expansion
  _expandTarget(key) {
    return key ? (this._grpDev.get(key) || this._subDev.get(key) || null) : null;
  }

  _toggle(key) {
    if (this._open === key && !(this._openStack && this._openStack.length)) return this._close();
    this._openStack = [];
    this._open = key;
    this._low = false;
    this._arm();
    this._expand();
    this._refresh();
  }

  _drillInto(key) {
    if (!this._expandTarget(key)) return;
    this._openStack = this._openStack || [];
    if (this._open) this._openStack.push(this._open);
    this._open = key;
    this._low = false;
    this._arm();
    this._expand();
    this._refresh();
  }

  _back() {
    if (this._low) return this._toggleLow();
    if (this._openStack && this._openStack.length) {
      this._open = this._openStack.pop();
      this._low = false;
      this._arm();
      this._expand();
      this._refresh();
    }
  }

  _toggleLow() {
    this._low = !this._low;
    this._arm();
    this._expand();
    this._refresh();
  }

  _refresh() {
    if (this._open && this._mix) this._applyExpansion(this._hass, this._mix, this._dthr); // show values straight away
  }

  _close() {
    clearTimeout(this._openT);
    this._open = null;
    this._openStack = [];
    this._low = false;
    this._collapse();
  }

  // (re)starts the self-close countdown and its progress bar
  _arm() {
    clearTimeout(this._openT);
    this._armT = Date.now();
    const s = Number(this._c.group_timeout);
    if (this._scrim) {
      const bar = this._scrim.querySelector('.bar');
      if (bar) {
        bar.style.animation = 'none';
        void bar.offsetWidth;
        bar.style.animation = '';
        bar.style.animationDelay = '';
      }
    }
    if (s > 0) this._openT = setTimeout(() => this._close(), s * 1000);
  }

  // moving over an open group keeps it open (re-arms at most once a second and a half)
  _touch() {
    if (this._open && Date.now() - (this._armT || 0) > 1500) this._arm();
  }

  _collapse() {
    this._xKeys.forEach((k) => {
      const n = this._nodes.get(k);
      if (n) n.el.remove();
      this._nodes.delete(k);
      this._wires.delete(k);
    });
    this._xKeys = [];
    this._xRows = null;
    this._xHead = null;
    this._xLowIds = [];
    this._xSig = '';
    if (this._scrim) {
      this._scrim.remove();
      this._scrim = null;
    }
    if (this._root) this._root.querySelectorAll('.node.grp.open').forEach((n) => n.classList.remove('open'));
  }

  _memberW(h, m) {
    if (!m) return 0;
    if (m.isSubOther) return this._subOtherW(h, m.parent);
    return this._devW(h, m.entity);
  }

  // members of a group or parent device split by the display threshold: loads below `hide_below` gather under "Low demand"
  _lowSplit(dev) {
    const h = this._hass;
    const thr = this._c.hide_below;
    const shown = [], low = [];
    let subOther = null;
    (dev.members || []).forEach((m) => {
      if (m.isSubOther) {
        if (this._subOtherW(h, m.parent) >= thr) subOther = m;
        return;
      }
      (this._memberW(h, m) < thr ? low : shown).push(m);
    });
    const by = (a, b) => this._memberW(h, b) - this._memberW(h, a);
    if (low.length < 2) shown.push(...low.splice(0)); // a "Low demand" tile needs at least two devices
    shown.sort(by);
    if (subOther) shown.push(subOther);
    return { shown, low: low.sort(by) };
  }

  _sigOf(dev) {
    const { shown, low } = this._lowSplit(dev);
    const lows = new Set(low.map((m) => m.entity));
    return [...shown, ...low].map((m) => m.entity + (lows.has(m.entity) ? 'L' : '') + (m.hasChildren ? '#' + m.realChildCount : '')).sort().join(',');
  }

  _expand() {
    this._collapse();
    const key = this._open;
    const dev = this._expandTarget(key);
    const L = this._layoutInfo;
    const rootKey = (this._openStack && this._openStack.length) ? this._openStack[0] : key;
    const it = L && (L.items.find((i) => i.dev.entity === rootKey) || L.pins.find((p) => p.dev.entity === rootKey) || (L.invItems || []).find((i) => i.dev.entity === rootKey));
    const node = this._nodes.get('d:' + rootKey);
    if (!dev || !it || !node) {
      this._open = null;
      this._openStack = [];
      return;
    }
    const { shown, low } = this._lowSplit(dev);
    if (!low.length) this._low = false;
    this._xLowIds = low.map((m) => m.entity);
    this._xSig = this._sigOf(dev);
    const secs = Number(this._c.group_timeout);
    const scrim = document.createElement('div');
    scrim.className = 'scrim' + (secs > 0 ? '' : ' hold');
    scrim.style.setProperty('--c', dev.color);
    scrim.style.setProperty('--dur', secs + 's');
    scrim.innerHTML = '<div class="bar"></div>';
    if (secs > 0) scrim.querySelector('.bar').style.animationDelay = '-' + ((Date.now() - (this._armT || Date.now())) / 1000).toFixed(2) + 's';
    scrim.addEventListener('click', (e) => {
      if (e.target === scrim) this._close();
    });
    this._stage.appendChild(scrim);
    this._scrim = scrim;
    node.el.classList.add('open');
    const inlineMode = dev.isGroup ? (this._c.group_expand === 'inline' && !dev.overflow) : (this._c.subdevice_display === 'inline');
    const drilled = !!(this._openStack && this._openStack.length);
    if (inlineMode && !drilled) this._expandInline(dev, it, shown, low, scrim);
    else this._expandPopup(dev, shown, low, scrim);
  }

  _openHistory() {
    if (this._hist || !this._hass) return;
    this._hist = new MecGridHistory(this);
  }

  _moreInfo(entityId) {
    this.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId } }));
  }

  // pop-up: a panel over the card listing the members. Loads below the threshold sit behind one "Low demand" tile.
  _expandPopup(dev, shown, low, scrim) {
    const lowName = this._t('low_demand');
    const pop = document.createElement('div');
    pop.className = 'pop';
    const canInfo = !dev.isGroup && !dev.isUnknown && !dev.isSubOther && !dev.isVirtualPanel;
    pop.innerHTML =
      '<div class="ph"><button class="pb" type="button" aria-label="Back">←</button><ha-icon></ha-icon><span class="pt"></span><span class="pv"></span>' +
      (canInfo ? '<button class="pi" type="button"></button>' : '') +
      '<button class="px" type="button" aria-label="Close">✕</button></div><div class="pg"></div>';
    pop.querySelector('ha-icon').setAttribute('icon', dev.icon || 'mdi:flash');
    pop.querySelector('.pt').textContent = this._low ? dev.name + ' · ' + lowName : dev.name;
    const back = pop.querySelector('.pb');
    back.style.display = (this._low || (this._openStack && this._openStack.length)) ? '' : 'none';
    back.addEventListener('click', () => this._back());
    if (canInfo) {
      const pi = pop.querySelector('.pi');
      pi.textContent = this._t('sensor_details');
      pi.addEventListener('click', () => {
        this._arm();
        this._moreInfo(dev.entity);
      });
    }
    pop.querySelector('.px').addEventListener('click', () => this._close());
    pop.addEventListener('pointermove', () => this._touch());
    const grid = pop.querySelector('.pg');
    const tile = (m, lowTile) => {
      const el = document.createElement('div');
      el.className = 'pn idle' + (lowTile ? ' lw' : '') + (m && m.isSubOther ? ' subother' : '') + (m && m.hasChildren ? ' hasch' : '') + (m && m.isPanel ? ' panel' : '') + (m && m.ev ? ' ev' : '');
      el.style.setProperty('--c', (m && m.color) || dev.color);
      el.innerHTML = (m && m.showIcon ? '<ha-icon></ha-icon>' : '') + '<div class="val"></div><div class="nm"></div>' + (m && m.hasChildren ? `<div class="pbdg">${m.realChildCount}</div>` : '');
      if (m && m.showIcon && el.querySelector('ha-icon')) el.querySelector('ha-icon').setAttribute('icon', m.icon);
      el.querySelector('.nm').textContent = lowTile ? `${lowName} (${low.length})` : m.name;
      el.title = lowTile ? lowName : m.name;
      el.addEventListener('click', () => {
        if (lowTile) return this._toggleLow();
        if (m.isSubOther) return;
        if (m.hasChildren) return this._drillInto(m.entity);
        if (m.isVirtualPanel) return;
        this._arm();
        this._moreInfo(m.entity);
      });
      grid.appendChild(el);
      return { entity: lowTile ? null : m.entity, low: lowTile, isSubOther: !!(m && m.isSubOther), parent: m && m.parent, el, val: el.querySelector('.val') };
    };
    this._xRows = (this._low ? low : shown).map((m) => tile(m, false));
    if (!this._low && low.length) this._xRows.push(tile(null, true));
    this._xHead = pop.querySelector('.pv');
    scrim.appendChild(pop);
  }

  // places n nodes of diameter Dm in a fan round a parent node: away from the hub when there is room, otherwise turned
  // towards the space; kept on the card and clear of the obstacles
  _fan(cx, cy, cr, out, n, Dm, obstacles, W, H, u) {
    const rm = Dm / 2;
    const stepOf = (R) => 2 * Math.asin(Math.min(1, (Dm + 8) / (2 * R)));
    let Rc = cr + rm + 14 * u;
    while ((n - 1) * stepOf(Rc) > 4.9) Rc *= 1.06; // at most about 280 degrees
    const st = n > 1 ? stepOf(Rc) : 0;
    const mg = rm + 3;
    const clamp = (q) => {
      q.x = Math.max(mg, Math.min(W - mg, q.x));
      q.y = Math.max(mg, Math.min(H - mg, q.y));
    };
    const hit = (q) => obstacles.reduce((a, o) => a + Math.max(0, o.r + rm + 4 - Math.hypot(q.x - o.x, q.y - o.y)), 0);
    let best = null;
    [0, 40, -40, 80, -80, 120, -120, 180].forEach((off) => {
      const base = out + (off * Math.PI) / 180;
      let cost = 0;
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = base + (i - (n - 1) / 2) * st;
        const q = { x: cx + Rc * Math.cos(a), y: cy + Rc * Math.sin(a) };
        const x0 = q.x, y0 = q.y;
        clamp(q);
        cost += Math.hypot(q.x - x0, q.y - y0) + hit(q) * 1.5;
        pts.push(q);
      }
      if (!best || cost < best.cost - 1) best = { cost, pts };
    });
    const pts = best.pts;
    for (let k = 0; k < 60; k++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        let dx = pts[i].x - cx, dy = pts[i].y - cy, d = Math.hypot(dx, dy) || 1;
        const need = cr + rm + 8;
        if (d < need - 0.5) {
          pts[i].x = cx + (dx / d) * need;
          pts[i].y = cy + (dy / d) * need;
          moved = true;
        }
        obstacles.forEach((o) => {
          dx = pts[i].x - o.x;
          dy = pts[i].y - o.y;
          d = Math.hypot(dx, dy) || 1;
          const nd = o.r + rm + 4;
          if (d < nd - 0.5) {
            pts[i].x = o.x + (dx / d) * nd;
            pts[i].y = o.y + (dy / d) * nd;
            moved = true;
          }
        });
        for (let j = i + 1; j < n; j++) {
          dx = pts[j].x - pts[i].x;
          dy = pts[j].y - pts[i].y;
          d = Math.hypot(dx, dy) || 0.01;
          if (d < Dm + 6 - 0.5) {
            const push = (Dm + 6 - d) / 2, ux = dx / d, uy = dy / d;
            pts[i].x -= ux * push; pts[i].y -= uy * push;
            pts[j].x += ux * push; pts[j].y += uy * push;
            moved = true;
          }
        }
        clamp(pts[i]);
      }
      if (!moved) break;
    }
    return pts;
  }

  // in place: the members appear as smaller nodes round the group, wired to it. The "Low demand" node fans out its own members.
  _expandInline(dev, it, shown, low, scrim) {
    const L = this._layoutInfo;
    const u = L.u;
    const vb = (this._svg.getAttribute('viewBox') || '0 0 360 400').split(/\s+/).map(Number);
    const W = vb[2], H = vb[3];
    const gx = L.hx + it.x, gy = L.hy + it.y;
    const parR = it.dev.pin ? L.rg : L.r;
    const outAng = it.dev.pin ? Math.PI : it.dev.invPin ? (it.dir * Math.PI) / 2 : Math.atan2(it.uy, it.ux);
    const Dm = Math.max(44, L.D * 0.74);
    const rm = Dm / 2;
    const items = shown.slice(0, low.length ? 11 : 12).map((m) => ({
      key: 'x:' + m.entity, entity: m.entity, name: m.name, color: m.color || dev.color,
      icon: m.icon, showIcon: !!m.showIcon, ev: !!m.ev,
      isSubOther: !!m.isSubOther, hasChildren: !!m.hasChildren, realChildCount: m.realChildCount || 0,
    }));
    if (low.length) items.push({ key: 'x:__low', low: true, name: this._t('low_demand'), color: dev.color });
    const pts = this._fan(gx, gy, parR, outAng, items.length, Dm, [], W, H, u);
    // wires live in the scrim's own svg so the dimming does not fade them
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.innerHTML = '<g class="gw"></g><g class="gd"></g>';
    scrim.appendChild(svg);
    const [ogw, ogd] = [this._gw, this._gd];
    this._gw = svg.querySelector('.gw');
    this._gd = svg.querySelector('.gd');
    const draw = (par, q, m) => {
      const dx = q.x - par.x, dy = q.y - par.y, d = Math.hypot(dx, dy) || 1;
      const ux = dx / d, uy = dy / d;
      this._addWire(m.key, `M${par.x + ux * par.r} ${par.y + uy * par.r} L${q.x - ux * rm} ${q.y - uy * rm}`);
      this._addNode(
        m.key, q.x, q.y, Dm,
        m.low
          ? { noIcon: true, grp: true, badge: low.length, color: dev.color, label: m.name, xn: true, onClick: () => this._toggleLow() }
          : m.hasChildren
            ? { icon: m.showIcon ? m.icon : undefined, noIcon: !m.showIcon, dropIconWhenSmall: true, ev: !!m.ev, grp: true, badge: m.realChildCount, color: m.color, label: m.name, xn: true, onClick: () => this._drillInto(m.entity) }
            : { icon: m.showIcon ? m.icon : undefined, noIcon: !m.showIcon, dropIconWhenSmall: true, ev: !!m.ev, subother: !!m.isSubOther, color: m.color, entity: m.isSubOther ? undefined : m.entity, label: m.name, xn: true }
      );
      const el = this._nodes.get(m.key).el;
      if (!m.low && !m.hasChildren) el.addEventListener('click', () => this._arm());
      el.addEventListener('pointerenter', () => this._touch());
      this._xKeys.push(m.key);
    };
    const gp = { x: gx, y: gy, r: parR };
    items.forEach((m, i) => draw(gp, pts[i], m));
    if (this._low && low.length) {
      const ti = items.length - 1, tp = pts[ti];
      const obstacles = [gp, ...pts.slice(0, ti).map((q) => ({ x: q.x, y: q.y, r: rm }))];
      const sub = low.slice(0, 12).map((m) => ({
        key: 'x:' + m.entity, entity: m.entity, name: m.name, color: m.color || dev.color,
        hasChildren: !!m.hasChildren, realChildCount: m.realChildCount || 0,
      }));
      const pts2 = this._fan(tp.x, tp.y, rm, Math.atan2(tp.y - gy, tp.x - gx), sub.length, Dm, obstacles, W, H, u);
      sub.forEach((m, i) => draw({ x: tp.x, y: tp.y, r: rm }, pts2[i], m));
    }
    this._gw = ogw;
    this._gd = ogd;
  }

  // a group or parent device whose members changed (or that is no longer on show) is rebuilt or closed
  _syncExpansion() {
    if (!this._open) return;
    const dev = this._expandTarget(this._open);
    const L = this._layoutInfo;
    const rootKey = (this._openStack && this._openStack.length) ? this._openStack[0] : this._open;
    const hasRoot = L && (L.items.some((i) => i.dev.entity === rootKey) || L.pins.some((p) => p.dev.entity === rootKey) || (L.invItems || []).some((i) => i.dev.entity === rootKey));
    if (!dev || !hasRoot) return this._close();
    if (this._sigOf(dev) !== this._xSig) this._expand();
  }

  _applyExpansion(h, mix, dthr) {
    if (!this._open) return;
    const gmax = this._c.device_glow_max > 0 ? this._c.device_glow_max : 2000;
    const glow = (w) => {
      const f = Math.min(1, w / gmax);
      return { blur: 4 + 30 * f, spread: -2 + 6 * f };
    };
    const lowW = (this._xLowIds || []).reduce((a, e) => a + this._devW(h, e), 0);
    if (this._xRows) {
      this._xRows.forEach((r) => {
        const w = r.low ? lowW : r.isSubOther ? this._subOtherW(h, r.parent) : this._devW(h, r.entity);
        const g = glow(w);
        r.val.textContent = this._fmt(w);
        r.el.classList.toggle('idle', w < dthr);
        r.el.classList.toggle('on', w >= dthr);
        r.el.style.setProperty('--ng', g.blur.toFixed(1) + 'px');
        r.el.style.setProperty('--ngs', g.spread.toFixed(1) + 'px');
      });
      if (this._xHead) this._xHead.textContent = this._fmt(this._low ? lowW : this._w(h, this._open));
    }
    this._xKeys.forEach((k) => {
      const isLow = k === 'x:__low';
      const id = k.slice(2);
      const w = isLow ? lowW : id.startsWith('subother:') ? this._subOtherW(h, id.slice(9)) : this._devW(h, id);
      this._node(k, { val: this._fmt(w), active: w >= dthr, glow: glow(w), badge: isLow ? this._xLowIds.length : undefined });
      this._flow(k, w, mix, dthr);
    });
  }

  _battery(o) {
    const n = this._nodes.get(o.key || 'battery');
    if (!n) return;
    n.nm.textContent = o.name || '';
    n.nm.style.display = o.name ? '' : 'none';
    n.el.title = o.name || this._t('battery');
    n.el.style.setProperty('--bc', o.color);
    n.el.style.setProperty('--fc', o.fill);
    n.el.style.setProperty('--gl', o.glow.toFixed(1) + 'px');
    n.el.style.setProperty('--cd', o.cd.toFixed(2) + 's');
    const socVal = isNaN(o.soc) ? 0 : Math.max(0, Math.min(100, o.soc));
    n.fill.style.height = socVal + '%';
    n.pct.textContent = isNaN(o.soc) ? '–' : Math.round(o.soc) + '%';
    n.kw.textContent = o.kw;
    if (n.x2 && o.x2 != null) this._setExtra(n.x2, o.x2);
    n.el.classList.toggle('charging', !!o.charging);
    // Adaptive contrast: when fill covers the centre text (>= 55%), pick white on dark/rich fill or dark on bright yellow fill;
    // below 55% the text sits on the card background so it uses var(--primary-text-color) (black in light theme, white in dark theme).
    const covered = !isNaN(o.soc) && socVal >= 55;
    const brightFill = covered && mecLuminance(o.fill) >= 170;
    n.el.classList.toggle('txt-light', covered && !brightFill);
    n.el.classList.toggle('txt-dark', covered && brightFill);
    n.el.classList.toggle('bolt-light', !isNaN(o.soc) && socVal >= 82);
  }

  _node(key, o) {
    const n = this._nodes.get(key);
    if (!n) return;
    n.val.textContent = o.val;
    n.val.style.color = o.valColor || '';
    n.val2.textContent = o.val2 || '';
    n.val2.style.display = o.val2 ? '' : 'none';
    n.val2.style.color = o.val2Color || '';
    if (o.badge != null && n.badge && n.badge.textContent !== String(o.badge)) n.badge.textContent = o.badge;
    if (n.x2 && o.x2 != null) this._setExtra(n.x2, o.x2);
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

  // Each extra circle starts opposite its incoming cable. If that spot leaves the card or lands on another node it
  // moves round the node (45 degrees at a time) to the nearest free spot.
  _placeExtras() {
    const list = this._x2list || [];
    this._x2list = [];
    if (!list.length) return;
    const W = this._stageW || 1e4;
    const H = this._layoutInfo.H;
    const boxes = [...this._stage.querySelectorAll('.node,.batt')].map((n) => ({ n, l: n.offsetLeft, t: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight }));
    const hit = (x, y, d, own) => boxes.some((b) => b.n !== own && x < b.l + b.w && x + d > b.l && y < b.t + b.h && y + d > b.t);
    list.forEach((m) => {
      const cx = m.box.l + m.box.w / 2;
      const cy = m.box.t + m.box.h / 2;
      let best = null;
      for (const off of [0, 45, -45, 90, -90, 135, -135, 180]) {
        const a = m.a + (off * Math.PI) / 180;
        // distance from the centre to the edge: a circle for round nodes, the rectangle's edge for the pylon, panel and batteries
        const co = Math.abs(Math.cos(a)) || 1e-6;
        const si = Math.abs(Math.sin(a)) || 1e-6;
        const r = m.round ? m.box.w / 2 : Math.min(m.box.w / 2 / co, m.box.h / 2 / si);
        const x = cx + r * Math.cos(a) - m.d / 2;
        const y = cy + r * Math.sin(a) - m.d / 2;
        const inside = x >= 0 && y >= 0 && x + m.d <= W && y + m.d <= H;
        // overlap with its own node is expected (the circle straddles the edge); only the others count
        if (inside && !hit(x + m.d * 0.15, y + m.d * 0.15, m.d * 0.7, m.node)) {
          best = { x, y };
          break;
        }
        if (!best && off === 0) best = { x: Math.max(0, Math.min(W - m.d, x)), y: Math.max(0, Math.min(H - m.d, y)) };
      }
      m.el.style.left = (best.x - m.box.l - m.bw).toFixed(1) + 'px';
      m.el.style.top = (best.y - m.box.t - m.bw).toFixed(1) + 'px';
    });
  }

  _setExtra(el, txt) {
    if (el.textContent === txt) return;
    el.textContent = txt;
    // a long reading shrinks to stay inside its circle
    el.style.fontSize = Math.max(6, parseFloat(el.dataset.fs) * Math.min(1, 4.5 / txt.length)).toFixed(1) + 'px';
  }

  // the optional extra reading of an element: its state (rounded) and unit, or a dash while it is unknown
  _extraText(h, id) {
    const st = h.states[id];
    if (!st || st.state === 'unknown' || st.state === 'unavailable') return '–';
    const n = parseFloat(st.state);
    if (isNaN(n)) return String(st.state).slice(0, 6);
    const unit = st.attributes.unit_of_measurement || '';
    return (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10) + (unit === '%' ? '%' : unit.length <= 3 ? ' ' + unit : '');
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
    w.speed = active && !reduce ? (this._k || 1) * c.speed * (12 + 52.5 * Math.sqrt(a / 1000)) : 0;
    w.g.style.display = active ? '' : 'none';
    const r = 2.5 + Math.min(1.8, a / 6000);
    const mixKey = mix.map((m) => m[1] + m[0].toFixed(2)).join(',') + '|' + r.toFixed(1);
    if (mixKey !== w.mixKey) {
      w.mixKey = mixKey;
      w.dots.forEach((dot, i) => {
        const colr = mecColorAt(mix, (i + 0.5) / w.n);
        dot.setAttribute('fill', colr);
        dot.setAttribute('stroke', colr);
        dot.setAttribute('r', (r * (this._k || 1)).toFixed(1));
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
const MEC_ENT = { entity: { domain: 'sensor' } };
const MEC_NUM = (min, max, unit, step) => ({ number: { min, max, step: step || 1, mode: 'box', ...(unit ? { unit_of_measurement: unit } : {}) } });
function mecGroupOf(h, id, c) {
  const e = h.entities && h.entities[id];
  if (c.group_by === 'label') {
    const want = (Array.isArray(c.group_labels) ? c.group_labels : []).map((x) => String(x).toLowerCase());
    const found = ((e && e.labels) || []).map((l) => {
      const lab = h.labels && h.labels[l];
      return { id: l, name: (lab && lab.name) || mecPretty(l), icon: lab && lab.icon };
    });
    let pool = found;
    if (want.length) {
      pool = found.filter((l) => want.includes(l.id.toLowerCase()) || want.includes(l.name.toLowerCase()));
      pool.sort((a, b) => want.findIndex((x) => x === a.id.toLowerCase() || x === a.name.toLowerCase()) - want.findIndex((x) => x === b.id.toLowerCase() || x === b.name.toLowerCase()));
    } else {
      pool.sort((a, b) => a.name.localeCompare(b.name)); // several labels: the first alphabetically
    }
    const l = pool[0];
    return l ? { key: 'g:label:' + l.id, name: l.name, icon: l.icon || 'mdi:label' } : null;
  }
  const dev = e && e.device_id && h.devices && h.devices[e.device_id];
  const aid = (e && e.area_id) || (dev && dev.area_id);
  if (!aid) return null;
  const a = h.areas && h.areas[aid];
  return { key: 'g:area:' + aid, name: (a && a.name) || mecPretty(aid), icon: (a && a.icon) || 'mdi:floor-plan' };
}

const MEC_LABEL_KEYS = ['house', 'grid', 'battery', 'solar', 'inverter', 'to_house', 'to_battery', 'unknown', 'low_demand'];
const MEC_SEL = (opts) => ({ select: { mode: 'dropdown', options: opts } });
const MEC_TAB_POWER = [
  {
    type: 'expandable', name: '', title: 'Grid',
    schema: [
      { name: 'grid', required: true, selector: MEC_ENT },
      { name: 'grid_invert', selector: { boolean: {} } },
      { name: 'grid_history', selector: { boolean: {} } },
      { name: 'fuse_rating', selector: MEC_NUM(10, 300, 'A') },
      { name: 'grid_current', selector: { entity: { domain: 'sensor', multiple: true } } },
      { name: 'phases', selector: MEC_NUM(1, 3) },
      { name: 'grid_extra', selector: MEC_ENT },
    ],
  },
  {
    type: 'expandable', name: '', title: 'Battery',
    schema: [
      { name: 'battery_name', selector: { text: {} } },
      { name: 'battery_charge', selector: MEC_ENT },
      { name: 'battery_discharge', selector: MEC_ENT },
      { name: 'battery_soc', selector: MEC_ENT },
      { name: 'battery_extra', selector: MEC_ENT },
      { name: 'inverter_limit', selector: MEC_NUM(500, 100000, 'W', 100) },
      { name: 'battery_scale', selector: MEC_SEL([{ value: 'tiny', label: 'Tiny (single battery only)' }, { value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }]) },
    ],
  },
  // up to two more batteries, all in parallel with the first; stored as `batteries:` in the YAML
  ...[2, 3].map((n) => ({
    type: 'expandable', name: '', title: `Battery ${n} (optional)`,
    schema: [
      { name: `b${n}_name`, selector: { text: {} } },
      { name: `b${n}_charge`, selector: MEC_ENT },
      { name: `b${n}_discharge`, selector: MEC_ENT },
      { name: `b${n}_soc`, selector: MEC_ENT },
      { name: `b${n}_solar`, selector: MEC_ENT },
      { name: `b${n}_extra`, selector: MEC_ENT },
      { name: `b${n}_limit`, selector: MEC_NUM(500, 100000, 'W', 100) },
    ],
  })),
  {
    type: 'expandable', name: '', title: 'Solar',
    schema: [
      { name: 'solar', selector: MEC_ENT },
      { name: 'solar_battery', selector: MEC_ENT },
      { name: 'solar_max_power', selector: MEC_NUM(100, 100000, 'W', 100) },
      { name: 'solar_extra', selector: MEC_ENT },
    ],
  },
  {
    type: 'expandable', name: '', title: 'Inverter (optional)',
    schema: [
      { name: 'inverter', selector: { boolean: {} } },
      { name: 'inverter_name', selector: { text: {} } },
      { name: 'inverter_power', selector: MEC_ENT },
      { name: 'inverter_extra', selector: MEC_ENT },
      { name: 'inverter_limit', selector: MEC_NUM(500, 100000, 'W', 100) },
    ],
  },
  {
    type: 'expandable', name: '', title: 'House',
    schema: [{ name: 'house_extra', selector: MEC_ENT }],
  },
];
const MEC_TAB_DEVICES = [
  { name: 'auto_discover', selector: { boolean: {} } },
  { name: 'unknown', selector: { boolean: {} } },
  { name: 'unknown_name', selector: { text: {} } },
  {
    name: 'subdevice_display',
    selector: MEC_SEL([
      { value: 'always', label: 'Always show as branches' },
      { value: 'inline', label: 'Expand in place on click' },
      { value: 'popup', label: 'Open pop-up on click' },
    ]),
  },
  { name: 'subdevice_other', selector: { boolean: {} } },
];
// the group options are greyed out until grouping is switched on
const mecTabGroups = (on) =>
  [
    { name: 'grouping', selector: { boolean: {} } },
    { name: 'group_by', selector: MEC_SEL([{ value: 'area', label: 'Area' }, { value: 'label', label: 'Label' }]) },
    { name: 'group_expand', selector: MEC_SEL([{ value: 'popup', label: 'Pop-up' }, { value: 'inline', label: 'In place' }]) },
    { name: 'group_timeout', selector: MEC_NUM(0, 300, 's') },
    { name: 'group_min', selector: MEC_NUM(1, 10) },
    { name: 'group_ungrouped', selector: MEC_SEL([{ value: 'ring', label: 'Leave as they are' }, { value: 'other', label: 'Collect into "Other"' }]) },
    { name: 'group_labels', selector: { text: { multiple: true } } },
  ].map((f, i) => (i && !on ? { ...f, disabled: true } : f));
const MEC_TAB_DISPLAY = [
  { name: 'title', selector: { text: {} } },
  {
    name: 'layout_mode',
    selector: MEC_SEL([
      { value: 'radial', label: 'Radial (classic ring)' },
      { value: 'horizontal', label: 'Horizontal (widescreen tree)' },
    ]),
  },
  { name: 'house_position', selector: MEC_SEL([{ value: 'grid', label: 'Level with the grid pylon' }, { value: 'auto', label: 'Automatic (shortest card)' }]) },
  {
    name: 'column_order',
    selector: MEC_SEL(
      [['auto', 'Automatic'], ['solar,battery,grid', 'Solar, battery, grid'], ['solar,grid,battery', 'Solar, grid, battery'], ['battery,solar,grid', 'Battery, solar, grid'],
        ['grid,solar,battery', 'Grid, solar, battery'], ['battery,grid,solar', 'Battery, grid, solar'], ['grid,battery,solar', 'Grid, battery, solar']].map(([value, label]) => ({ value, label }))
    ),
  },
  { name: 'auto_hold', selector: MEC_NUM(0, 3600, 's') },
  { name: 'slot_hold_minutes', selector: MEC_NUM(0, 1440, 'min') },
  { name: 'hide_below', selector: MEC_NUM(0, 500, 'W') },
  { name: 'kw_decimals', selector: MEC_NUM(1, 2, '', 1) },
  { name: 'extra_size', selector: MEC_SEL([{ value: 'small', label: 'Small' }, { value: 'large', label: 'Large (text 2 px bigger)' }]) },
  { name: 'fit_screen', selector: { boolean: {} } },
  { name: 'max_height', selector: MEC_NUM(0, 2400, 'px', 10) },
  { name: 'max_scale', selector: MEC_NUM(1, 5, '', 0.5) },
  { name: 'flow_min', selector: MEC_NUM(0, 500, 'W') },
  { name: 'device_glow_max', selector: MEC_NUM(100, 20000, 'W', 100) },
  { name: 'speed', selector: MEC_NUM(0.1, 5, '', 0.1) },
];
const MEC_TAB_LABELS = MEC_LABEL_KEYS.map((k) => ({ name: 'label_' + k, selector: { text: {} } }));
const MEC_TABS = [['power', 'Power'], ['devices', 'Devices'], ['groups', 'Groups'], ['display', 'Display'], ['labels', 'Labels']];
const MEC_EDITOR_DEFAULTS = {
  phases: 1, battery_scale: 'large', layout_mode: 'radial', house_position: 'grid', column_order: 'auto', slot_hold_minutes: 30, grid_invert: false, grid_history: true, kw_decimals: 1, extra_size: 'small', fit_screen: true, max_height: 0, max_scale: 3, fuse_rating: 100, inverter: false, inverter_limit: 11000, solar_max_power: 6000, auto_discover: false,
  grouping: false, group_by: 'area', group_expand: 'popup', group_timeout: 20, group_ungrouped: 'ring', group_min: 2,
  unknown: false, subdevice_display: 'always', subdevice_other: true, auto_hold: 120, hide_below: 5, flow_min: 5, device_glow_max: 2000, speed: 1,
};
const MEC_EDITOR_LABELS = {
  title: 'Title', grid: 'Grid power sensor (W)', grid_invert: 'Grid sensor is + for export', grid_history: 'Clicking the pylon shows import / export history', grid_extra: 'Extra reading (optional sensor)', battery_extra: 'Extra reading (optional sensor)', solar_extra: 'Extra reading (optional sensor)', house_extra: 'Extra reading on the house (optional sensor)', extra_size: 'Size of the extra readings', fit_screen: 'Auto-fit card to screen height (no scrolling on tablets/monitors)', max_height: 'Fixed max height (px; 0 = automatic screen fit)', max_scale: 'Maximum enlargement on wide cards (1 = never enlarge)', kw_decimals: 'Decimal places for readings of 1 kW or more (1 or 2)', fuse_rating: 'Incoming fuse rating',
  grid_current: 'Grid current sensor(s) (A, optional; several = per phase)', phases: 'Grid phases (used when no current sensor)',
  battery_scale: 'Battery size (shrinks automatically with 2 or 3 batteries)', battery_name: 'Name (optional)',
  b2_name: 'Name (optional)', b2_charge: 'Charge power (into battery, W)', b2_discharge: 'Discharge power (out to house, W)', b2_soc: 'State of charge (%)', b2_solar: 'Solar direct to this battery (W, optional)', b2_extra: 'Extra reading (optional sensor)', b2_limit: 'Max discharge (W; blank = inverter limit)',
  b3_name: 'Name (optional)', b3_charge: 'Charge power (into battery, W)', b3_discharge: 'Discharge power (out to house, W)', b3_soc: 'State of charge (%)', b3_solar: 'Solar direct to this battery (W, optional)', b3_extra: 'Extra reading (optional sensor)', b3_limit: 'Max discharge (W; blank = inverter limit)', slot_hold_minutes: 'Keep an idle device\'s position for', layout_mode: 'Diagram layout', column_order: 'Left column order, top to bottom', house_position: 'House position',
  label_house: 'House label', label_grid: 'Grid label', label_battery: 'Battery label', label_solar: 'Solar label', label_inverter: 'Inverter label', label_to_house: '"to house" label', label_to_battery: '"to battery" label', battery_charge: 'Battery charge power (into battery, W)',
  battery_discharge: 'Battery discharge power (out to house, W)', battery_soc: 'Battery state of charge (%)',
  inverter: 'Show Hybrid Inverter (Grid + Solar + Battery → Inverter → House)', inverter_name: 'Inverter name (optional)', inverter_power: 'Inverter power sensor (W, optional; blank = auto)', inverter_extra: 'Extra reading (optional sensor, e.g. temperature)',
  inverter_limit: 'Inverter limit', solar: 'Solar to house (W)', solar_battery: 'Solar direct to battery 1 (W, optional)', solar_max_power: 'Total solar array capacity',
  auto_discover: 'Auto-discover other power sensors',
  auto_hold: 'Keep idle devices visible for', hide_below: 'Loads: treat power below this as idle', flow_min: 'Grid, battery and solar wires: idle below', device_glow_max: 'Device glow is strongest at',
  speed: 'Pulse speed multiplier', entity: 'Device power sensor (W)', name: 'Name (optional)', icon: 'Icon (optional, e.g. mdi:ev-station)',
  grouping: 'Group loads (by area or label)', group_by: 'Group by', group_labels: 'Only use these labels (optional)', group_expand: 'Show a group\'s members as',
  group_timeout: 'Close an opened group after (0 = never)', group_ungrouped: 'Loads with no group', group_min: 'Smallest group',
  exclude_words: 'Leave out devices with these words in their name (separate with commas)',
  ev_charger: 'EV / Car Charger (icon & charging highlight)', panel: 'Electrical Panel / Distribution Box style', source: 'Feed source (top-level only)', always_show: 'Always show (never auto-hide)', extra: 'Extra reading (optional sensor, e.g. the car\'s charge %)', color: 'Colour (hex, optional)', parent: 'Parent device / panel (nest underneath)',
  unknown: 'Show an "Unknown" load (house load the devices do not account for)', unknown_name: 'Unknown load name (optional)', subdevice_display: 'Sub-devices display', subdevice_other: 'Show unmeasured remainder as "Other" under parent devices', label_unknown: '"Unknown" label', label_low_demand: '"Low demand" label (groups)',
};
const MEC_SOURCE_OPTS = [
  { value: 'house', label: 'House (default — on house ring)' },
  { value: 'inverter', label: 'Hybrid Inverter (separate branch off inverter)' },
  { value: 'grid', label: 'Grid directly (above pylon, e.g. direct EV)' },
];
const mecDeviceSchema = (parentOpts) => [
  { name: 'parent', selector: MEC_SEL(parentOpts) },
  { name: 'source', selector: MEC_SEL(MEC_SOURCE_OPTS) },
  { type: 'grid', name: '', schema: [{ name: 'name', selector: { text: {} } }, { name: 'icon', selector: { icon: {} } }] },
  { type: 'grid', name: '', schema: [{ name: 'panel', selector: { boolean: {} } }, { name: 'ev_charger', selector: { boolean: {} } }] },
  { name: 'always_show', selector: { boolean: {} } },
  { name: 'extra', selector: MEC_ENT },
  { name: 'color', selector: { text: {} } },
];
const mecDevToForm = (d) => {
  d = typeof d === 'string' ? { entity: d } : d || {};
  const { source, enabled, ...rest } = d;
  const isVirt = mecIsVirtualPanel(d.entity);
  return { parent: '', source: source === 'grid' || source === 'inverter' ? source : 'house', panel: isVirt || !!d.panel, ...rest };
};
const mecFormToDev = (f) => {
  const { source, ...rest } = f;
  const o = {};
  Object.entries(rest).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '' && v !== false) o[k] = v;
  });
  if ((source === 'grid' || source === 'inverter') && !o.parent) o.source = source;
  return o;
};
const mecEntId = (d) => (typeof d === 'string' ? d : d && d.entity);

class MultiEnergyCardEditor extends HTMLElement {
  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    this._cfg = {};
    this._tab = 'power';
    this._forms = {};
    this._rows = [];
  }

  setConfig(config) {
    this._cfg = config || {};
    if (!this._built) this._build();
    this._sync();
  }

  set hass(h) {
    this._hass = h;
    Object.values(this._forms).forEach((f) => (f.hass = h));
    if (this._addForm) this._addForm.hass = h;
    if (this._exForm) this._exForm.hass = h;
    this._rows.forEach((r) => r.form && (r.form.hass = h));
    this._devices_render();
    this._preview();
  }

  _label = (s) => MEC_EDITOR_LABELS[s.name] || s.title || s.name;

  _schemaFor(name) {
    return { power: MEC_TAB_POWER, devices: MEC_TAB_DEVICES, groups: mecTabGroups(!!this._cfg.grouping), display: MEC_TAB_DISPLAY, labels: MEC_TAB_LABELS }[name];
  }

  _build() {
    this._built = true;
    this._root.innerHTML = `
      <style>
        :host{display:block}
        .tabs{display:flex;flex-wrap:wrap;gap:2px;border-bottom:1px solid var(--divider-color,#444);margin:0 0 14px}
        .tab{font:inherit;font-weight:500;font-size:.95em;cursor:pointer;background:none;border:0;border-bottom:2px solid transparent;color:var(--secondary-text-color);padding:10px 12px;margin-bottom:-1px}
        .tab.on{color:var(--primary-color);border-bottom-color:var(--primary-color)}
        .tab small{background:var(--divider-color,#444);color:var(--primary-text-color);border-radius:9px;padding:0 6px;font-size:.8em;margin-left:5px}
        .pane{display:none}.pane.on{display:block}
        h4{margin:18px 0 6px;font-size:1em;font-weight:500}
        .hint{color:var(--secondary-text-color);font-size:.85em;margin:2px 0 6px}
        .flt{box-sizing:border-box;width:100%;margin:6px 0;padding:6px 8px;font:inherit;color:var(--primary-text-color);background:transparent;border:1px solid var(--divider-color,#555);border-radius:8px}
        .add-panel{display:flex;gap:6px;margin:8px 0 4px}
        .add-panel input{flex:1;min-width:0;box-sizing:border-box;padding:6px 8px;font:inherit;color:var(--primary-text-color);background:transparent;border:1px solid var(--divider-color,#555);border-radius:8px}
        .add-panel button{flex:none;font:inherit;font-weight:500;cursor:pointer;padding:6px 12px;border-radius:8px;border:1px solid var(--primary-color,#4e8cff);background:rgba(78,140,255,.12);color:var(--primary-text-color)}
        .add-panel button:hover{background:rgba(78,140,255,.24)}
        .dl{max-height:560px;overflow:auto}
        .root-drop{display:none;margin:4px 0 6px;padding:8px 10px;border:2px dashed var(--divider-color,#666);border-radius:8px;text-align:center;font-size:.85em;color:var(--secondary-text-color);transition:border-color .15s,background .15s,color .15s}
        .root-drop.show{display:block}
        .root-drop.over{border-color:var(--primary-color,#4e8cff);background:rgba(78,140,255,.12);color:var(--primary-text-color)}
        .dv{border-top:1px solid var(--divider-color,#333);padding:4px 0;border-radius:6px;transition:background .12s,outline-color .12s}
        .dv.subrow{border-left:2px solid var(--divider-color,#444);padding-left:8px}
        .dv.dragging{opacity:.45}
        .dv.drag-over{background:rgba(78,140,255,.14);outline:2px dashed var(--primary-color,#4e8cff);outline-offset:-2px}
        .dv.drag-bad{background:rgba(255,60,60,.12);outline:2px dashed #ff5252;outline-offset:-2px}
        .dh{display:flex;align-items:center;gap:8px;padding:4px 4px;cursor:pointer}
        .dh .grip{flex:none;cursor:grab;color:var(--secondary-text-color);font-size:1.1em;line-height:1;user-select:none;padding:2px 2px;opacity:.7}
        .dh .grip:hover{opacity:1;color:var(--primary-text-color)}
        .dh .br{flex:none;color:var(--secondary-text-color);font-size:.9em;user-select:none;opacity:.75}
        .dh input{flex:none;width:18px;height:18px}
        .dh .t{min-width:0;flex:1}.dh .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .dh .i{color:var(--secondary-text-color);font-size:.8em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .dh .unnest,.dh .delbtn{flex:none;font:inherit;font-size:.8em;cursor:pointer;background:transparent;color:var(--secondary-text-color);border:1px solid var(--divider-color,#555);border-radius:6px;padding:2px 6px}
        .dh .unnest:hover{color:var(--primary-text-color);border-color:var(--primary-color,#4e8cff)}
        .dh .delbtn:hover{color:#ff5252;border-color:#ff5252}
        .dh .tag{display:inline-block;font-size:.72em;padding:0 5px;border-radius:5px;border:1px solid var(--divider-color,#555);color:var(--secondary-text-color);margin-left:5px;vertical-align:middle}
        .dv.off .n{opacity:.55;text-decoration:line-through}
        .dv details{margin:2px 0 6px 32px}
        .dv summary{cursor:pointer;color:var(--secondary-text-color);font-size:.9em;padding:2px 0}
        .chip{display:inline-block;border:1px solid var(--divider-color,#555);border-radius:12px;padding:1px 10px;font-size:.85em;margin:2px 4px 2px 0}
      </style>
      <div class="tabs"></div>
      <div class="pane" data-p="power"><div class="f"></div></div>
      <div class="pane" data-p="devices">
        <div class="f"></div>
        <div class="hint">Every power sensor and custom Panel / Box. Drag any device onto a Panel or another meter to nest it underneath. Virtual panels automatically sum the power of their devices; metered panels read their own sensor.</div>
        <div class="add-panel"><input class="pnl-in" type="text" placeholder="New Panel / Box name (e.g. Bahçe Panosu, Ev Panosu)"><button class="pnl-btn" type="button">+ Add Panel / Box</button></div>
        <div class="exw"></div>
        <input class="flt" type="search" placeholder="Filter">
        <div class="root-drop">Drop here to move back to top level</div>
        <div class="dl"></div>
        <h4>Add a sensor that is not listed</h4>
        <div class="add"></div>
      </div>
      <div class="pane" data-p="groups">
        <div class="hint">Gather loads by area or label. Click a group to see its members; loads below the hide threshold sit under "Low demand". With more than 19 loads showing, the busiest keep their own node and the rest gather in "Other".</div>
        <div class="f"></div>
        <div class="gprev"></div>
      </div>
      <div class="pane" data-p="display"><div class="f"></div></div>
      <div class="pane" data-p="labels"><div class="hint">Leave blank to use the Home Assistant language.</div><div class="f"></div></div>
      <div class="hint" style="margin-top:14px">Advanced options (<code>exclude</code> text patterns, <code>group_labels</code>, ...) can also be set in the YAML editor.</div>`;
    const bar = this._root.querySelector('.tabs');
    MEC_TABS.forEach(([id, label]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tab';
      b.dataset.t = id;
      b.textContent = label;
      if (id === 'devices') {
        this._badge = document.createElement('small');
        b.appendChild(this._badge);
      }
      b.addEventListener('click', () => this._show(id));
      bar.appendChild(b);
    });
    this._exForm = document.createElement('ha-form');
    this._exForm.schema = [{ name: 'exclude_words', selector: { text: {} } }];
    this._exForm.computeLabel = this._label;
    this._exForm.hass = this._hass;
    this._exForm.addEventListener('value-changed', (e) => this._setWords(e.detail.value && e.detail.value.exclude_words));
    this._root.querySelector('.exw').appendChild(this._exForm);
    this._dl = this._root.querySelector('.dl');
    this._rootDrop = this._root.querySelector('.root-drop');
    this._rootDrop.addEventListener('dragover', (e) => {
      if (!this._dragId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      this._rootDrop.classList.add('over');
    });
    this._rootDrop.addEventListener('dragleave', () => this._rootDrop.classList.remove('over'));
    this._rootDrop.addEventListener('drop', (e) => {
      e.preventDefault();
      this._rootDrop.classList.remove('over', 'show');
      const id = this._dragId || e.dataTransfer.getData('text/plain');
      this._dragId = null;
      if (id) this._setParent(id, '');
    });
    const pnlIn = this._root.querySelector('.pnl-in');
    const pnlBtn = this._root.querySelector('.pnl-btn');
    const doAddPanel = () => {
      const name = (pnlIn.value || '').trim();
      if (!name) return;
      pnlIn.value = '';
      this._addPanel(name);
    };
    pnlBtn.addEventListener('click', doAddPanel);
    pnlIn.addEventListener('keydown', (e) => e.key === 'Enter' && doAddPanel());
    this._root.querySelector('.flt').addEventListener('input', () => this._devices_render());
    this._addForm = document.createElement('ha-form');
    this._addForm.schema = [{ name: 'entity', selector: { entity: {} } }];
    this._addForm.computeLabel = () => 'Sensor';
    this._addForm.hass = this._hass;
    this._addForm.data = {};
    this._addForm.addEventListener('value-changed', (e) => {
      const id = e.detail.value && e.detail.value.entity;
      if (!id) return;
      this._addForm.data = {};
      this._setInclude(id, true, true);
    });
    this._root.querySelector('.add').appendChild(this._addForm);
    this._show(this._tab);
  }

  // a tab's form is only built when the tab is first opened
  _show(id) {
    this._tab = id;
    this._root.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.t === id));
    this._root.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.p === id));
    if (!this._forms[id]) {
      const f = document.createElement('ha-form');
      f.schema = this._schemaFor(id);
      f.computeLabel = this._label;
      f.hass = this._hass;
      f.addEventListener('value-changed', (e) => this._formChanged(id, e.detail.value));
      this._root.querySelector(`.pane[data-p="${id}"] .f`).appendChild(f);
      this._forms[id] = f;
      if (this._data) f.data = this._data;
    }
    this._preview();
  }

  _devices() {
    return Array.isArray(this._cfg.devices) ? this._cfg.devices : [];
  }

  // `exclude` holds two kinds of entry: full entity ids (the ticks below) and words matched against ids and names
  _isId(x) {
    return /^[a-z0-9_]+\.[a-z0-9_]+$/i.test(String(x).trim());
  }

  _words() {
    return this._excl().filter((x) => !this._isId(x));
  }

  // the words field: whatever is typed becomes the word entries, the id entries are kept
  _setWords(text) {
    const words = String(text || '').split(',').map((w) => w.trim()).filter(Boolean);
    const ids = this._excl().filter((x) => this._isId(x));
    this._typed = words.join(',');
    this._commit(this._devices().slice(), [...ids, ...words]);
  }

  _excl() {
    const e = this._cfg.exclude;
    return (Array.isArray(e) ? e : e ? [e] : []).map((x) => String(x));
  }

  _sync() {
    const data = { ...MEC_EDITOR_DEFAULTS, ...this._cfg };
    if (Array.isArray(data.column_order)) data.column_order = data.column_order.join(',');
    if (typeof data.grid_current === 'string') data.grid_current = [data.grid_current];
    MEC_LABEL_KEYS.forEach((k) => (data['label_' + k] = (this._cfg.labels || {})[k] || ''));
    [2, 3].forEach((n) => {
      const b = (Array.isArray(this._cfg.batteries) && this._cfg.batteries[n - 2]) || {};
      data[`b${n}_name`] = b.name || '';
      data[`b${n}_charge`] = b.charge || '';
      data[`b${n}_discharge`] = b.discharge || '';
      data[`b${n}_soc`] = b.soc || '';
      data[`b${n}_solar`] = b.solar_battery || '';
      data[`b${n}_extra`] = b.extra || '';
      data[`b${n}_limit`] = b.inverter_limit || '';
    });
    this._data = data;
    Object.values(this._forms).forEach((f) => (f.data = data));
    const on = !!this._cfg.grouping;
    if (this._forms.groups && this._gOn !== on) this._forms.groups.schema = mecTabGroups(on);
    this._gOn = on;
    const w = this._words();
    if (this._exForm && w.join(',') !== this._typed) {
      this._typed = w.join(',');
      this._exForm.data = { exclude_words: w.join(', ') };
    }
    this._devices_render();
    this._preview();
  }

  // the groups the included devices would fall into, so you can see what grouping does before relying on it
  _preview() {
    const el = this._root && this._root.querySelector('.gprev');
    if (!el) return;
    el.textContent = '';
    if (!this._cfg.grouping || !this._hass || this._tab !== 'groups') return;
    const cfg = { ...this._cfg, group_by: this._cfg.group_by || 'area' };
    const min = Math.max(1, Number(this._cfg.group_min == null ? 2 : this._cfg.group_min) || 1);
    const by = new Map();
    let none = 0;
    this._model()
      .filter((r) => r.on && !mecIsVirtualPanel(r.id) && !(r.d && typeof r.d === 'object' && (r.d.source === 'grid' || r.d.source === 'inverter' || r.d.parent)))
      .forEach((r) => {
        const g = mecGroupOf(this._hass, r.id, cfg);
        if (!g) none++;
        else by.set(g.key, { name: g.name, n: (by.get(g.key) ? by.get(g.key).n : 0) + 1 });
      });
    const chips = [];
    [...by.values()].sort((a, b) => b.n - a.n).forEach((g) => (g.n < min ? (none += g.n) : chips.push(`${g.name} · ${g.n}`)));
    if (none) chips.push(`${this._cfg.group_ungrouped === 'other' ? 'Other' : 'No group'} · ${none}`);
    const h = document.createElement('h4');
    h.textContent = 'Preview of the groups';
    el.appendChild(h);
    if (!chips.length) {
      const e = document.createElement('div');
      e.className = 'hint';
      e.textContent = 'No devices to group yet.';
      el.appendChild(e);
    }
    chips.forEach((c) => {
      const s = document.createElement('span');
      s.className = 'chip';
      s.textContent = c;
      el.appendChild(s);
    });
  }

  // one entry per power sensor (plus any configured sensor that is not one), each with an include tick and its options
  _model() {
    const cfg = this._cfg;
    const st = (this._hass && this._hass.states) || {};
    const auto = !!cfg.auto_discover;
    const main = new Set([cfg.grid, cfg.solar, cfg.inverter_power, cfg.inverter_extra, cfg.house_extra, cfg.grid_extra, cfg.solar_extra, cfg.battery_extra, ...(Array.isArray(cfg.batteries) ? cfg.batteries.map((b) => b && b.extra) : []), ...mecSbList(cfg), cfg.battery, cfg.battery_charge, cfg.battery_discharge, cfg.battery_soc].filter(Boolean));
    (Array.isArray(cfg.batteries) ? cfg.batteries : []).forEach((b) => b && [b.charge, b.discharge, b.soc].forEach((x) => x && main.add(x)));
    const ex = this._excl().map((x) => x.toLowerCase());
    const entries = new Map();
    this._devices().forEach((d) => {
      const id = mecEntId(d);
      if (id && !entries.has(id)) entries.set(id, d);
    });
    const ids = new Set(entries.keys());
    Object.entries(st).forEach(([id, s]) => {
      if (id.startsWith('sensor.') && s.attributes && s.attributes.device_class === 'power' && !main.has(id)) ids.add(id);
    });
    const rows = [...ids].map((id) => {
      const s = st[id];
      const d = entries.get(id);
      const isVirt = mecIsVirtualPanel(id);
      const name = (isVirt && d && typeof d === 'object' && d.name) || (s && s.attributes && s.attributes.friendly_name) || (isVirt ? id.slice(6) : id);
      const pat = isVirt ? null : ex.find((x) => (st[x] ? x === id : id.includes(x) || name.toLowerCase().includes(x))); // same rule as the card
      const viaPattern = !!pat && pat !== id && d === undefined; // patterns only act on discovery, never on a configured device
      const on = d !== undefined ? !(typeof d === 'object' && d.enabled === false) : auto && !pat;
      return { id, name, d, on, viaPattern, pat, isVirt };
    });
    rows.sort((a, b) => (a.isVirt === b.isVirt ? a.name.localeCompare(b.name) : a.isVirt ? -1 : 1));
    return rows;
  }

  // Check whether childId can be nested under parentId without creating a cycle
  _canNest(childId, parentId, model) {
    if (!childId || !parentId || childId === parentId) return false;
    const all = model || this._model();
    const byId = new Map(all.map((r) => [r.id, r]));
    if (!byId.has(parentId)) return false;
    const seen = new Set([childId]);
    let cur = parentId;
    while (cur) {
      if (seen.has(cur)) return false;
      seen.add(cur);
      const r = byId.get(cur);
      cur = r && r.d && typeof r.d === 'object' ? r.d.parent : null;
    }
    return true;
  }

  _parentOptionsFor(id, all) {
    const opts = [{ value: '', label: '— None (top level) —' }];
    all.forEach((r) => {
      if (!r.on || r.id === id) return;
      if (!this._canNest(id, r.id, all)) return;
      const lbl = (r.d && typeof r.d === 'object' && r.d.name) || r.name;
      opts.push({ value: r.id, label: lbl !== r.id ? `${lbl} (${r.id})` : r.id });
    });
    return opts;
  }

  _devices_render() {
    if (!this._dl) return;
    const q = (this._root.querySelector('.flt').value || '').toLowerCase();
    const all = this._model();
    const byId = new Map(all.map((r) => [r.id, r]));
    const dispName = (r) => (r.d && typeof r.d === 'object' && r.d.name) || r.name;
    // Resolve valid parent links for tree display
    const parentOf = new Map();
    const kidsOf = new Map();
    all.forEach((r) => {
      const p = r.d && typeof r.d === 'object' ? r.d.parent : '';
      if (p && byId.has(p) && this._canNest(r.id, p, all)) {
        parentOf.set(r.id, p);
        if (!kidsOf.has(p)) kidsOf.set(p, []);
        kidsOf.get(p).push(r);
      }
    });
    let ordered;
    if (q) {
      ordered = all
        .filter((r) => r.id.toLowerCase().includes(q) || dispName(r).toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
        .map((r) => ({ ...r, depth: 0, parent: parentOf.get(r.id) || '', parentName: parentOf.get(r.id) ? dispName(byId.get(parentOf.get(r.id))) : '' }));
    } else {
      ordered = [];
      const visit = (r, depth) => {
        const p = parentOf.get(r.id) || '';
        ordered.push({ ...r, depth, parent: p, parentName: p ? dispName(byId.get(p)) : '' });
        (kidsOf.get(r.id) || []).forEach((ch) => visit(ch, depth + 1));
      };
      all.filter((r) => !parentOf.has(r.id)).forEach((r) => visit(r, 0));
    }
    if (this._badge) this._badge.textContent = all.filter((r) => r.on).length;
    // rebuild only when the list, ticks, or nesting hierarchy change, so typing in an option is never interrupted
    const sig = ordered.map((r) => {
      const obj = r.d && typeof r.d === 'object' ? r.d : null;
      return r.id + (r.on ? '+' : '-') + (r.viaPattern ? 'p' : '') + (obj && obj.panel ? 'B' : '') + (obj && obj.source ? ':' + obj.source : '') + '>' + r.parent + '@' + r.depth;
    }).join(',') + '|' + !!this._cfg.auto_discover + '|' + (q ? 'q' : '');
    if (sig !== this._devSig) {
      this._devSig = sig;
      this._dl.textContent = '';
      this._rows = [];
      if (!ordered.length) {
        const e = document.createElement('div');
        e.className = 'hint';
        e.textContent = all.length ? 'No match.' : 'No power sensors found.';
        this._dl.appendChild(e);
      }
      ordered.slice(0, 300).forEach((r) => this._dl.appendChild(this._makeRow(r, all)));
      if (ordered.length > 300) {
        const e = document.createElement('div');
        e.className = 'hint';
        e.textContent = `Showing 300 of ${ordered.length}. Use the filter.`;
        this._dl.appendChild(e);
      }
    }
    this._rows.forEach((row) => {
      const r = byId.get(row.id);
      if (row.form && r) {
        row.form.schema = mecDeviceSchema(this._parentOptionsFor(row.id, all));
        row.form.data = { entity: row.id, ...mecDevToForm(r.d) };
      }
    });
  }

  _makeRow(r, all) {
    const el = document.createElement('div');
    el.className = 'dv' + (r.on ? '' : ' off') + (r.depth > 0 ? ' subrow' : '');
    if (r.depth > 0) el.style.marginLeft = Math.min(r.depth, 5) * 22 + 'px';
    const head = document.createElement('label');
    head.className = 'dh';
    if (!r.viaPattern) {
      head.draggable = true;
      const grip = document.createElement('span');
      grip.className = 'grip';
      grip.textContent = '⠿';
      grip.title = 'Drag onto another device to nest underneath it';
      grip.addEventListener('click', (e) => e.preventDefault());
      head.appendChild(grip);
    }
    if (r.depth > 0) {
      const br = document.createElement('span');
      br.className = 'br';
      br.textContent = '↳';
      head.appendChild(br);
    }
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = r.on;
    cb.disabled = r.viaPattern;
    const t = document.createElement('div');
    t.className = 't';
    t.innerHTML = '<div class="n"></div><div class="i"></div>';
    const obj = r.d && typeof r.d === 'object' ? r.d : null;
    const isPnl = r.isVirt || !!(obj && obj.panel);
    const src = obj && obj.source;
    const nEl = t.querySelector('.n');
    nEl.textContent = (obj && obj.name) || r.name;
    if (isPnl) {
      const tg = document.createElement('span');
      tg.className = 'tag';
      tg.textContent = r.isVirt ? '▣ Panel (auto)' : '▣ Panel';
      nEl.appendChild(tg);
    }
    if (src === 'inverter') {
      const tg = document.createElement('span');
      tg.className = 'tag';
      tg.textContent = 'Inverter';
      nEl.appendChild(tg);
    } else if (src === 'grid') {
      const tg = document.createElement('span');
      tg.className = 'tag';
      tg.textContent = 'Grid';
      nEl.appendChild(tg);
    }
    t.querySelector('.i').textContent = (r.isVirt ? 'Virtual distribution panel' : r.id) + (r.parentName ? ` · ↳ ${r.parentName}` : '') + (r.viaPattern ? ` · excluded by "${r.pat}" in YAML` : '');
    head.append(cb, t);
    if (r.parent) {
      const un = document.createElement('button');
      un.type = 'button';
      un.className = 'unnest';
      un.textContent = '↑';
      un.title = 'Move back to top level';
      un.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._setParent(r.id, '');
      });
      head.appendChild(un);
    }
    if (r.isVirt) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'delbtn';
      del.textContent = '✕';
      del.title = 'Delete panel (devices inside return to top level)';
      del.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._removePanel(r.id);
      });
      head.appendChild(del);
    }
    cb.addEventListener('change', () => this._setInclude(r.id, cb.checked));
    // Drag-and-drop to nest one device under another
    if (!r.viaPattern) {
      head.addEventListener('dragstart', (e) => {
        this._dragId = r.id;
        el.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', r.id);
        }
        if (this._rootDrop && r.parent) this._rootDrop.classList.add('show');
      });
      head.addEventListener('dragend', () => {
        this._dragId = null;
        el.classList.remove('dragging');
        this._dl.querySelectorAll('.drag-over,.drag-bad').forEach((n) => n.classList.remove('drag-over', 'drag-bad'));
        if (this._rootDrop) this._rootDrop.classList.remove('show', 'over');
      });
      el.addEventListener('dragover', (e) => {
        const src = this._dragId;
        if (!src || src === r.id) return;
        const ok = this._canNest(src, r.id);
        if (ok) {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        }
        el.classList.toggle('drag-over', ok);
        el.classList.toggle('drag-bad', !ok);
      });
      el.addEventListener('dragleave', (e) => {
        if (!el.contains(e.relatedTarget)) el.classList.remove('drag-over', 'drag-bad');
      });
      el.addEventListener('drop', (e) => {
        el.classList.remove('drag-over', 'drag-bad');
        const src = this._dragId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
        this._dragId = null;
        if (this._rootDrop) this._rootDrop.classList.remove('show', 'over');
        if (src && src !== r.id && this._canNest(src, r.id)) {
          e.preventDefault();
          this._setParent(src, r.id);
        }
      });
    }
    el.appendChild(head);
    const row = { id: r.id, form: null };
    if (r.on) {
      // every option a manually added device has; the form is only built when the section is opened
      const det = document.createElement('details');
      const sum = document.createElement('summary');
      sum.textContent = 'Options';
      det.appendChild(sum);
      const build = () => {
        if (row.form) return;
        const form = document.createElement('ha-form');
        const latest = this._model();
        form.schema = mecDeviceSchema(this._parentOptionsFor(r.id, latest));
        form.computeLabel = this._label;
        form.hass = this._hass;
        form.addEventListener('value-changed', (e) => this._setOptions(r.id, e.detail.value));
        det.appendChild(form);
        row.form = form;
        const cur = latest.find((x) => x.id === r.id);
        form.data = { entity: r.id, ...mecDevToForm(cur && cur.d) };
      };
      det.addEventListener('toggle', () => det.open && build());
      // every device's options start collapsed; a dot after the word shows that the device has custom settings
      if (r.d && typeof r.d === 'object' && Object.keys(r.d).some((k) => !['entity', 'enabled'].includes(k))) sum.textContent = 'Options \u2022';
      el.appendChild(det);
    }
    this._rows.push(row);
    return el;
  }

  // Nest `childId` under `parentId` (or pass '' to move back to top level)
  _setParent(childId, parentId) {
    if (parentId && !this._canNest(childId, parentId)) return;
    const auto = !!this._cfg.auto_discover;
    const devs = this._devices().slice();
    let ex = this._excl();
    const ensureEnabled = (id) => {
      ex = ex.filter((x) => x.toLowerCase() !== id.toLowerCase());
      const idx = devs.findIndex((d) => mecEntId(d) === id);
      if (idx >= 0) {
        if (typeof devs[idx] === 'object' && devs[idx].enabled === false) {
          const { enabled, ...rest } = devs[idx];
          devs[idx] = Object.keys(rest).length === 1 ? id : rest;
        }
      } else if (!auto) {
        devs.push(id);
      }
    };
    if (parentId) {
      ensureEnabled(parentId);
      ex = ex.filter((x) => x.toLowerCase() !== childId.toLowerCase());
      const ci = devs.findIndex((d) => mecEntId(d) === childId);
      const base = ci >= 0 ? (typeof devs[ci] === 'object' ? { ...devs[ci] } : { entity: childId }) : { entity: childId };
      delete base.enabled;
      delete base.source;
      base.parent = parentId;
      if (ci >= 0) devs[ci] = base;
      else devs.push(base);
    } else {
      const ci = devs.findIndex((d) => mecEntId(d) === childId);
      if (ci >= 0 && typeof devs[ci] === 'object') {
        const { parent, ...rest } = devs[ci];
        const plain = Object.keys(rest).length === 1;
        if (plain && auto) devs.splice(ci, 1);
        else devs[ci] = plain ? childId : rest;
      }
    }
    this._commit(devs, ex);
  }

  _commit(devs, ex) {
    const out = { ...this._cfg };
    if (devs.length) out.devices = devs;
    else delete out.devices;
    if (ex.length) out.exclude = ex;
    else delete out.exclude;
    this._emit(out);
  }

  // ticking / unticking a sensor
  _setInclude(id, on, add) {
    const auto = !!this._cfg.auto_discover;
    const devs = this._devices().slice();
    const i = devs.findIndex((d) => mecEntId(d) === id);
    let ex = this._excl().filter((x) => x.toLowerCase() !== id.toLowerCase());
    if (on) {
      if (i >= 0) {
        const { enabled, ...d } = typeof devs[i] === 'object' ? devs[i] : { entity: id };
        if (Object.keys(d).length === 1 && auto) devs.splice(i, 1); // plain and auto-discovered: no entry needed
        else devs[i] = Object.keys(d).length === 1 ? id : d;
      } else if (!auto || add) {
        devs.push(id); // `add`: a sensor picked by hand, which discovery would not find
      }
    } else if (i >= 0) {
      devs[i] = { ...(typeof devs[i] === 'object' ? devs[i] : { entity: id }), enabled: false }; // keeps its options
    } else if (auto) {
      ex = [...ex, id];
    }
    this._commit(devs, ex);
  }

  _addPanel(name) {
    const trMap = { ç: 'c', ğ: 'g', ı: 'i', İ: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'c', Ğ: 'g', Ö: 'o', Ş: 's', Ü: 'u' };
    const slug = String(name)
      .replace(/[çğıİöşüÇĞÖŞÜ]/g, (ch) => trMap[ch] || ch)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'panel';
    const devs = this._devices().slice();
    const existing = new Set(devs.map((d) => mecEntId(d)));
    let id = 'panel:' + slug;
    let n = 2;
    while (existing.has(id)) id = `panel:${slug}_${n++}`;
    devs.unshift({ entity: id, name, panel: true, always_show: true });
    this._commit(devs, this._excl());
  }

  _removePanel(panelId) {
    const devs = this._devices()
      .filter((d) => mecEntId(d) !== panelId)
      .map((d) => {
        if (d && typeof d === 'object' && d.parent === panelId) {
          const { parent, ...rest } = d;
          return Object.keys(rest).length === 1 ? rest.entity : rest;
        }
        return d;
      });
    this._commit(devs, this._excl());
  }

  // editing a sensor's options
  _setOptions(id, value) {
    const auto = !!this._cfg.auto_discover;
    const devs = this._devices().slice();
    const i = devs.findIndex((d) => mecEntId(d) === id);
    const prev = i >= 0 && typeof devs[i] === 'object' ? devs[i] : {};
    const prevSrc = prev.source || 'house';
    const nextVal = { ...value, entity: id };
    const nextSrc = nextVal.source || 'house';
    // Allow clean switching between top-level feed source (inverter/grid) and nesting under a parent
    if ((nextSrc === 'grid' || nextSrc === 'inverter') && nextSrc !== prevSrc && nextVal.parent) delete nextVal.parent;
    else if (nextVal.parent && nextVal.parent !== prev.parent && nextSrc !== 'house') nextVal.source = 'house';
    const o = mecFormToDev(nextVal);
    if (mecIsVirtualPanel(id)) o.panel = true;
    const plain = Object.keys(o).length === 1 && !mecIsVirtualPanel(id);
    if (plain && auto) {
      if (i >= 0) devs.splice(i, 1);
    } else {
      const v = plain ? id : o;
      if (i >= 0) devs[i] = v;
      else devs.push(v);
    }
    this._commit(devs, this._excl());
  }

  _formChanged(name, value) {
    const out = { ...this._cfg };
    const keys = [];
    const walk = (sch) => sch.forEach((f) => (f.schema ? walk(f.schema) : f.name && keys.push(f.name)));
    walk(this._schemaFor(name));
    keys.filter((k) => !/^b[23]_/.test(k)).forEach((k) => {
      const v = value[k];
      const dflt = MEC_EDITOR_DEFAULTS[k];
      if (v === undefined || v === null || v === '' || (k === 'column_order' && v === 'auto')) delete out[k];
      else if (v === dflt && !(k in this._cfg)) delete out[k]; // don't write untouched defaults
      else out[k] = v;
    });
    // per-phase current sensors: a single one is stored as a plain entity id
    if (Array.isArray(out.grid_current)) {
      if (!out.grid_current.length) delete out.grid_current;
      else if (out.grid_current.length === 1) out.grid_current = out.grid_current[0];
    }
    if (name === 'power') {
      // batteries 2 and 3 are stored as a list; an empty slot is kept only while a later one is set, so each stays in its own section
      const list = [2, 3].map((n) => {
        const o = {};
        [['name', 'name'], ['charge', 'charge'], ['discharge', 'discharge'], ['soc', 'soc'], ['solar', 'solar_battery'], ['extra', 'extra'], ['limit', 'inverter_limit']].forEach(([f, k]) => {
          const v = value[`b${n}_${f}`];
          if (v !== undefined && v !== null && v !== '' && !(f === 'limit' && !(v > 0))) o[k] = v;
        });
        return o;
      });
      while (list.length && !Object.keys(list[list.length - 1]).length) list.pop();
      delete out.batteries;
      if (list.length) out.batteries = list;
    }
    if (name === 'labels') {
      const labels = {};
      MEC_LABEL_KEYS.forEach((k) => {
        const v = value['label_' + k];
        if (v) labels[k] = v;
      });
      delete out.labels;
      if (Object.keys(labels).length) out.labels = labels;
      MEC_LABEL_KEYS.forEach((k) => delete out['label_' + k]);
    }
    this._emit(out);
  }

  _emit(config) {
    if (Array.isArray(config.devices) && !config.devices.length) delete config.devices;
    this._cfg = config;
    this._sync();
    this.dispatchEvent(new CustomEvent('config-changed', { detail: { config }, bubbles: true, composed: true }));
  }
}
customElements.define('multi-energy-card-editor', MultiEnergyCardEditor);

customElements.define('multi-energy-card', MultiEnergyCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'multi-energy-card',
  name: 'Multi Energy Card',
  description: 'Hub-and-spoke power flow with rings of loads, animated pulses scaled to power, and grid-fed loads.',
});
