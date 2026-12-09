// Composes printable construction-document sheets (SVG, paper inches):
// cover sheet, floor plans, electrical plans and mechanical plans, each
// with a title block, scale, north arrow, legends and schedules.
import { hvacSummary, panelSchedule, serviceCalc } from './analysis';
import { DEVICES, OPENINGS } from './catalog';
import { buildPrims, circuitNumberMap, deviceSymbol, hvacSymbol, openingTag, type Prim } from './drawing';
import { areaSqFt, bounds, fmtFtIn, type Bounds, type WallSeg } from './geometry';
import { esc, primsToSvg } from './render';
import type { Device, DeviceKind, Level, Project } from './types';

export interface SheetSize {
  id: string;
  name: string;
  w: number;
  h: number;
}

export const SHEET_SIZES: SheetSize[] = [
  { id: 'arch-d', name: 'ARCH D 36" x 24"', w: 36, h: 24 },
  { id: 'arch-c', name: 'ARCH C 24" x 18"', w: 24, h: 18 },
  { id: 'ansi-b', name: 'Tabloid 17" x 11"', w: 17, h: 11 },
];

export interface Sheet {
  number: string;
  title: string;
  svg: string;
  w: number;
  h: number;
}

/** Standard architectural scales, paper inches per foot. */
const SCALES: [number, string][] = [
  [1 / 2, '1/2" = 1\'-0"'],
  [1 / 4, '1/4" = 1\'-0"'],
  [3 / 16, '3/16" = 1\'-0"'],
  [1 / 8, '1/8" = 1\'-0"'],
  [3 / 32, '3/32" = 1\'-0"'],
  [1 / 16, '1/16" = 1\'-0"'],
  [1 / 32, '1/32" = 1\'-0"'],
];

interface Ctx {
  project: Project;
  size: SheetSize;
  walls: (l: Level) => WallSeg[];
  sheetIndex: { number: string; title: string }[];
  image3d?: string;
}

const n2 = (n: number) => (Math.round(n * 1000) / 1000).toString();

// ---------- generic svg helpers (paper inches) ----------

function txt(x: number, y: number, s: string, size: number, opts: { anchor?: string; bold?: boolean; fill?: string } = {}) {
  return `<text x="${n2(x)}" y="${n2(y)}" font-size="${n2(size)}" font-family="Helvetica, Arial, sans-serif"${opts.bold ? ' font-weight="bold"' : ''} text-anchor="${opts.anchor ?? 'start'}" fill="${opts.fill ?? '#111'}">${esc(s)}</text>`;
}
function rect(x: number, y: number, w: number, h: number, sw = 0.01, fill = 'none') {
  return `<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" fill="${fill}" stroke="#111" stroke-width="${sw}"/>`;
}
function hline(x1: number, x2: number, y: number, sw = 0.008) {
  return `<line x1="${n2(x1)}" y1="${n2(y)}" x2="${n2(x2)}" y2="${n2(y)}" stroke="#111" stroke-width="${sw}"/>`;
}
function vline(x: number, y1: number, y2: number, sw = 0.008) {
  return `<line x1="${n2(x)}" y1="${n2(y1)}" x2="${n2(x)}" y2="${n2(y2)}" stroke="#111" stroke-width="${sw}"/>`;
}

interface TableSpec {
  title: string;
  cols: { label: string; w: number; align?: 'start' | 'middle' | 'end' }[];
  rows: string[][];
  rowH?: number;
  font?: number;
}

/** Renders a schedule table; returns markup and its height. */
function table(x: number, y: number, width: number, spec: TableSpec): { svg: string; h: number } {
  const rowH = spec.rowH ?? 0.2;
  const font = spec.font ?? 0.1;
  const totalW = spec.cols.reduce((s, c) => s + c.w, 0);
  const k = width / totalW;
  const out: string[] = [];
  out.push(txt(x, y + 0.16, spec.title.toUpperCase(), font * 1.35, { bold: true }));
  let yy = y + 0.26;
  const h = rowH * (spec.rows.length + 1);
  out.push(rect(x, yy, width, h, 0.015));
  out.push(`<rect x="${n2(x)}" y="${n2(yy)}" width="${n2(width)}" height="${n2(rowH)}" fill="#e9ecef" stroke="#111" stroke-width="0.012"/>`);
  let cx = x;
  for (const c of spec.cols) {
    const cw = c.w * k;
    const tx = c.align === 'end' ? cx + cw - 0.05 : c.align === 'middle' ? cx + cw / 2 : cx + 0.05;
    out.push(txt(tx, yy + rowH * 0.68, c.label, font * 0.95, { bold: true, anchor: c.align ?? 'start' }));
    cx += cw;
    if (cx < x + width - 0.001) out.push(vline(cx, yy, yy + h));
  }
  spec.rows.forEach((r, i) => {
    const ry = yy + rowH * (i + 1);
    out.push(hline(x, x + width, ry));
    let cx2 = x;
    spec.cols.forEach((c, j) => {
      const cw = c.w * k;
      const tx = c.align === 'end' ? cx2 + cw - 0.05 : c.align === 'middle' ? cx2 + cw / 2 : cx2 + 0.05;
      const maxChars = Math.floor(cw / (font * 0.55));
      let s = r[j] ?? '';
      if (s.length > maxChars) s = s.slice(0, Math.max(1, maxChars - 1)) + '…';
      out.push(txt(tx, ry + rowH * 0.68, s, font, { anchor: c.align ?? 'start' }));
      cx2 += cw;
    });
  });
  return { svg: out.join('\n'), h: 0.26 + h + 0.25 };
}

function notes(x: number, y: number, width: number, title: string, items: string[], font = 0.095): { svg: string; h: number } {
  const out = [txt(x, y + 0.16, title.toUpperCase(), font * 1.35, { bold: true })];
  let yy = y + 0.38;
  const maxChars = Math.floor(width / (font * 0.52));
  items.forEach((item, i) => {
    const words = item.split(' ');
    const lines: string[] = [];
    let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length > maxChars - 4) {
        lines.push(cur.trim());
        cur = w;
      } else cur += ' ' + w;
    }
    if (cur.trim()) lines.push(cur.trim());
    lines.forEach((l, j) => {
      out.push(txt(x + (j ? 0.25 : 0), yy, j ? l : `${i + 1}.  ${l}`, font));
      yy += font * 1.45;
    });
    yy += font * 0.4;
  });
  return { svg: out.join('\n'), h: yy - y + 0.1 };
}

// ---------- frame & title block ----------

function frame(ctx: Ctx, number: string, title: string, scaleLabel: string): { svg: string; area: { x: number; y: number; w: number; h: number } } {
  const { w, h } = ctx.size;
  const m = w >= 30 ? 0.5 : 0.35;
  const tbW = w >= 30 ? 3.25 : w >= 20 ? 2.6 : 2.1;
  const f = w >= 30 ? 1 : w >= 20 ? 0.85 : 0.68;
  const info = ctx.project.info;
  const out: string[] = [];
  out.push(rect(m, m, w - 2 * m, h - 2 * m, 0.03));
  const tx = w - m - tbW;
  out.push(vline(tx, m, h - m, 0.025));
  const pad = 0.15 * f;
  let y = m + 0.35 * f;
  out.push(txt(tx + pad, y, (info.designer || 'DESIGNER').toUpperCase(), 0.16 * f, { bold: true }));
  y += 0.22 * f;
  out.push(txt(tx + pad, y, 'Residential Design', 0.1 * f, { fill: '#555' }));
  y += 0.25 * f;
  out.push(hline(tx, w - m, y, 0.015));
  y += 0.32 * f;
  out.push(txt(tx + pad, y, 'PROJECT', 0.08 * f, { fill: '#666' }));
  y += 0.26 * f;
  out.push(txt(tx + pad, y, (info.name || 'Untitled').toUpperCase(), 0.17 * f, { bold: true }));
  y += 0.22 * f;
  for (const line of wrap(info.address || '', 34)) {
    out.push(txt(tx + pad, y, line, 0.1 * f));
    y += 0.16 * f;
  }
  if (info.client) {
    out.push(txt(tx + pad, y, `Client: ${info.client}`, 0.1 * f));
    y += 0.16 * f;
  }
  y += 0.12 * f;
  out.push(hline(tx, w - m, y, 0.015));

  // revisions
  y += 0.3 * f;
  out.push(txt(tx + pad, y, 'REVISIONS', 0.08 * f, { fill: '#666' }));
  y += 0.08 * f;
  for (let i = 0; i < 4; i++) {
    y += 0.22 * f;
    out.push(hline(tx + pad, w - m - pad, y, 0.006));
  }
  y += 0.2 * f;
  out.push(hline(tx, w - m, y, 0.015));

  // disclaimer
  y += 0.25 * f;
  for (const line of wrap(
    'These drawings are design documents. Verify all dimensions on site. Structural, electrical and mechanical work must be reviewed and stamped by licensed professionals as required by the authority having jurisdiction before construction.',
    Math.floor((tbW - 2 * pad) / (0.075 * f * 0.52)),
  )) {
    out.push(txt(tx + pad, y, line, 0.075 * f, { fill: '#555' }));
    y += 0.115 * f;
  }

  // bottom block
  const by = h - m - 2.3 * f;
  out.push(hline(tx, w - m, by, 0.015));
  const rows: [string, string][] = [
    ['DATE', info.date],
    ['SCALE', scaleLabel],
    ['DRAWN BY', info.designer || '-'],
  ];
  let ry = by;
  for (const [k, val] of rows) {
    ry += 0.18 * f;
    out.push(txt(tx + pad, ry, k, 0.075 * f, { fill: '#666' }));
    ry += 0.17 * f;
    out.push(txt(tx + pad, ry, val, 0.11 * f, { bold: true }));
    ry += 0.05 * f;
  }
  ry += 0.1 * f;
  out.push(hline(tx, w - m, ry, 0.015));
  out.push(txt(tx + pad, ry + 0.22 * f, 'SHEET TITLE', 0.075 * f, { fill: '#666' }));
  out.push(txt(tx + pad, ry + 0.42 * f, title.toUpperCase(), 0.12 * f, { bold: true }));
  out.push(hline(tx, w - m, h - m - 0.75 * f, 0.015));
  out.push(txt(tx + tbW / 2, h - m - 0.22 * f, number, 0.42 * f, { bold: true, anchor: 'middle' }));
  return { svg: out.join('\n'), area: { x: m + 0.3, y: m + 0.3, w: tx - m - 0.6, h: h - 2 * m - 0.6 } };
}

function wrap(s: string, max: number) {
  const words = s.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max) {
      if (cur) lines.push(cur);
      cur = w;
    } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

// ---------- plan placement ----------

function primBounds(prims: Prim[]): Bounds {
  const pts: { x: number; y: number }[] = [];
  for (const p of prims) {
    if (p.t === 'line') pts.push(p.a, p.b);
    else if (p.t === 'poly') pts.push(...p.pts);
    else if (p.t === 'circle' || p.t === 'arc') pts.push({ x: p.c.x - p.r, y: p.c.y - p.r }, { x: p.c.x + p.r, y: p.c.y + p.r });
    else pts.push(p.p);
  }
  return pts.length ? bounds(pts) : { minX: 0, minY: 0, maxX: 120, maxY: 120 };
}

function placePlan(prims: Prim[], area: { x: number; y: number; w: number; h: number }) {
  const b = primBounds(prims);
  const pad = 12;
  const W = b.maxX - b.minX + pad * 2;
  const H = b.maxY - b.minY + pad * 2;
  const avail = { w: area.w, h: area.h - 0.9 }; // room for title under plan
  let chosen = SCALES[SCALES.length - 1];
  for (const s of SCALES) {
    const k = s[0] / 12;
    if (W * k <= avail.w && H * k <= avail.h) {
      chosen = s;
      break;
    }
  }
  const k = chosen[0] / 12;
  const ox = area.x + (area.w - W * k) / 2 - (b.minX - pad) * k;
  const oy = area.y + (avail.h - H * k) / 2 - (b.minY - pad) * k;
  const svg = `<g transform="translate(${n2(ox)} ${n2(oy)}) scale(${k})">\n${primsToSvg(prims, k)}\n</g>`;
  return { svg, k, label: chosen[1], planBottom: oy + (b.maxY + pad) * k, planLeft: ox + (b.minX - pad) * k, planRight: ox + (b.maxX + pad) * k };
}

function drawingTitle(x: number, y: number, title: string, scaleLabel: string, num: string) {
  const out: string[] = [];
  out.push(`<circle cx="${n2(x + 0.22)}" cy="${n2(y + 0.22)}" r="0.22" fill="none" stroke="#111" stroke-width="0.02"/>`);
  out.push(txt(x + 0.22, y + 0.27, num, 0.13, { anchor: 'middle', bold: true }));
  out.push(txt(x + 0.55, y + 0.2, title.toUpperCase(), 0.17, { bold: true }));
  out.push(hline(x + 0.5, x + 4.2, y + 0.27, 0.025));
  out.push(txt(x + 0.55, y + 0.43, `SCALE: ${scaleLabel}`, 0.1));
  return out.join('\n');
}

function northArrow(x: number, y: number) {
  return [
    `<circle cx="${n2(x)}" cy="${n2(y)}" r="0.3" fill="none" stroke="#111" stroke-width="0.015"/>`,
    `<polygon points="${n2(x)},${n2(y - 0.42)} ${n2(x + 0.12)},${n2(y + 0.15)} ${n2(x)},${n2(y + 0.05)} ${n2(x - 0.12)},${n2(y + 0.15)}" fill="#111"/>`,
    txt(x, y - 0.48, 'N', 0.16, { anchor: 'middle', bold: true }),
  ].join('\n');
}

function scaleBar(x: number, y: number, k: number) {
  // k = paper inches per world inch; bar in 0..16 ft
  const steps = [0, 2, 4, 8, 16];
  const out: string[] = [];
  for (let i = 0; i + 1 < steps.length; i++) {
    const x0 = x + steps[i] * 12 * k;
    const x1 = x + steps[i + 1] * 12 * k;
    out.push(`<rect x="${n2(x0)}" y="${n2(y)}" width="${n2(x1 - x0)}" height="0.06" fill="${i % 2 ? '#fff' : '#111'}" stroke="#111" stroke-width="0.01"/>`);
  }
  for (const s of steps) out.push(txt(x + s * 12 * k, y + 0.2, `${s}'`, 0.08, { anchor: 'middle' }));
  return out.join('\n');
}

// ---------- legends ----------

function symbolLegend(x: number, y: number, kinds: DeviceKind[], title: string, rowH = 0.32): { svg: string; h: number } {
  const out = [txt(x, y + 0.16, title.toUpperCase(), 0.13, { bold: true })];
  kinds.forEach((kind, i) => {
    const cy = y + 0.45 + i * rowH;
    const d: Device = { id: 'x', kind, x: 0, y: 0, angle: DEVICES[kind].mount === 'wall' ? -Math.PI / 2 : 0, cfm: undefined, label: kind === 'panel' ? 'MP' : undefined };
    const prims: Prim[] = [];
    if (DEVICES[kind].layer === 'hvac') hvacSymbol(prims, d);
    else deviceSymbol(prims, d);
    const b = primBounds(prims);
    const box = rowH * 0.85;
    const k = Math.min(1 / 40, box / Math.max(b.maxX - b.minX, b.maxY - b.minY, 1));
    const cx = (b.minX + b.maxX) / 2;
    const cyy = (b.minY + b.maxY) / 2;
    out.push(`<g transform="translate(${n2(x + 0.3 - cx * k)} ${n2(cy - cyy * k)}) scale(${n2(k)})">${primsToSvg(prims, k)}</g>`);
    out.push(txt(x + 0.75, cy + 0.04, DEVICES[kind].name, 0.1));
  });
  return { svg: out.join('\n'), h: 0.45 + kinds.length * rowH + 0.2 };
}

// ---------- sheets ----------

function coverSheet(ctx: Ctx): Sheet {
  const { project, size } = ctx;
  const fr = frame(ctx, 'G-001', 'Cover Sheet', 'NTS');
  const a = fr.area;
  const out = [fr.svg];
  const f = size.w >= 30 ? 1 : size.w >= 20 ? 0.8 : 0.6;
  out.push(txt(a.x, a.y + 0.6 * f, (project.info.name || 'Untitled Residence').toUpperCase(), 0.6 * f, { bold: true }));
  out.push(txt(a.x, a.y + 1.0 * f, project.info.address, 0.22 * f));
  out.push(hline(a.x, a.x + a.w, a.y + 1.25 * f, 0.03));

  const colW = a.w * 0.38;
  const right = a.x + a.w - colW;
  let ry = a.y + 1.5 * f;
  if (ctx.image3d) {
    const imgW = a.w - colW - 0.4;
    const imgH = Math.min(a.h - 1.8 * f, imgW * 0.62);
    out.push(`<image x="${n2(a.x)}" y="${n2(a.y + 1.5 * f)}" width="${n2(imgW)}" height="${n2(imgH)}" href="${ctx.image3d}" preserveAspectRatio="xMidYMid meet"/>`);
    out.push(rect(a.x, a.y + 1.5 * f, imgW, imgH, 0.01));
  }
  // sheet index
  const idx = table(right, ry, colW, {
    title: 'Sheet Index',
    cols: [
      { label: 'SHEET', w: 1 },
      { label: 'TITLE', w: 3 },
    ],
    rows: ctx.sheetIndex.map((s) => [s.number, s.title]),
    rowH: 0.22 * Math.max(f, 0.75),
    font: 0.1 * Math.max(f, 0.75),
  });
  out.push(idx.svg);
  ry += idx.h;
  // area summary
  const areaRows: string[][] = [];
  let total = 0;
  let garage = 0;
  for (const l of project.levels) {
    let cond = 0;
    for (const r of l.rooms) {
      const s = areaSqFt(r.points);
      if (r.type === 'garage') garage += s;
      else if (r.type !== 'porch') cond += s;
    }
    total += cond;
    areaRows.push([`${l.name} (living)`, `${Math.round(cond)} SF`]);
  }
  if (garage) areaRows.push(['Garage', `${Math.round(garage)} SF`]);
  areaRows.push(['TOTAL LIVING AREA', `${Math.round(total)} SF`]);
  const at = table(right, ry, colW, {
    title: 'Area Summary',
    cols: [
      { label: 'AREA', w: 3 },
      { label: 'SQ FT', w: 1, align: 'end' },
    ],
    rows: areaRows,
    rowH: 0.22 * Math.max(f, 0.75),
    font: 0.1 * Math.max(f, 0.75),
  });
  out.push(at.svg);
  ry += at.h;
  const hv = hvacSummary(project);
  const sc = serviceCalc(project);
  const dt = table(right, ry, colW, {
    title: 'Design Data',
    cols: [
      { label: 'ITEM', w: 3 },
      { label: 'VALUE', w: 2, align: 'end' },
    ],
    rows: [
      ['Stories', `${project.levels.length}`],
      ['Est. cooling load', `${Math.round(hv.totalBtu).toLocaleString()} BTU/h`],
      ['HVAC system', `${hv.tons} ton / ${hv.totalCfm} CFM`],
      ['Electrical service', `${sc.service} A, 120/240 V 1Ø`],
      ['Branch circuits', `${project.circuits.length}`],
      ['Code basis', 'IRC / NEC (verify local)'],
    ],
    rowH: 0.22 * Math.max(f, 0.75),
    font: 0.1 * Math.max(f, 0.75),
  });
  out.push(dt.svg);
  return wrapSheet(ctx, 'G-001', 'Cover Sheet', out.join('\n'));
}

function wrapSheet(ctx: Ctx, number: string, title: string, body: string): Sheet {
  const { w, h } = ctx.size;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}in" height="${h}in" viewBox="0 0 ${w} ${h}">\n<rect x="0" y="0" width="${w}" height="${h}" fill="#fff"/>\n${body}\n</svg>`;
  return { number, title, svg, w, h };
}

function sideColumn(area: { x: number; y: number; w: number; h: number }, frac = 0.3) {
  const cw = Math.min(area.w * frac, 6.5);
  return { plan: { ...area, w: area.w - cw - 0.3 }, col: { x: area.x + area.w - cw, y: area.y, w: cw, h: area.h } };
}

function floorPlanSheet(ctx: Ctx, level: Level, idx: number): Sheet {
  const { project } = ctx;
  const number = `A-${101 + idx}`;
  const title = `${level.name} Floor Plan`;
  const prims = buildPrims(project, level, ctx.walls(level), { architecture: true, electrical: false, hvac: false, dimensions: true, roomFill: false });
  const pre = frame(ctx, number, title, '');
  const { plan, col } = sideColumn(pre.area);
  const placed = placePlan(prims, plan);
  const fr = frame(ctx, number, title, placed.label);
  const out = [fr.svg, placed.svg];
  const ty = Math.min(placed.planBottom + 0.2, plan.y + plan.h - 0.6);
  out.push(drawingTitle(plan.x, ty, title, placed.label, `${idx + 1}`));
  out.push(northArrow(plan.x + plan.w - 0.5, ty + 0.1));
  out.push(scaleBar(plan.x + 4.6, ty + 0.18, placed.k));

  const fs = col.w > 5 ? 0.095 : 0.08;
  const rh = col.w > 5 ? 0.2 : 0.17;
  let y = col.y;
  const rooms = table(col.x, y, col.w, {
    title: 'Room Schedule',
    cols: [
      { label: 'ROOM', w: 3 },
      { label: 'AREA', w: 1.2, align: 'end' },
      { label: 'CLG HT', w: 1.2, align: 'end' },
      { label: 'FLOOR', w: 1.8 },
    ],
    rows: level.rooms.map((r) => [
      r.name,
      `${Math.round(areaSqFt(r.points))} SF`,
      fmtFtIn(level.wallHeight),
      ['bathroom', 'laundry', 'kitchen'].includes(r.type) ? 'Tile' : r.type === 'garage' || r.type === 'porch' ? 'Concrete' : r.type === 'bedroom' ? 'Carpet' : 'Hardwood',
    ]),
    rowH: rh,
    font: fs,
  });
  out.push(rooms.svg);
  y += rooms.h;
  const counts = new Map<string, { o: (typeof level.openings)[0]; n: number }>();
  for (const o of level.openings) {
    const key = `${o.kind}|${Math.round(o.width)}|${Math.round(o.height)}|${Math.round(o.sill)}`;
    const c = counts.get(key);
    if (c) c.n++;
    else counts.set(key, { o, n: 1 });
  }
  const entries = [...counts.values()].sort((a, b) => a.o.kind.localeCompare(b.o.kind));
  const ow = table(col.x, y, col.w, {
    title: 'Door & Window Schedule',
    cols: [
      { label: 'TAG', w: 1 },
      { label: 'TYPE', w: 2 },
      { label: 'SIZE (W x H)', w: 2 },
      { label: 'SILL', w: 1, align: 'end' },
      { label: 'QTY', w: 0.7, align: 'end' },
    ],
    rows: entries.map(({ o, n }) => [openingTag(o), OPENINGS[o.kind].name, `${fmtFtIn(o.width)} x ${fmtFtIn(o.height)}`, o.sill ? fmtFtIn(o.sill) : '-', `${n}`]),
    rowH: rh,
    font: fs,
  });
  out.push(ow.svg);
  y += ow.h;
  if (idx === 0 && y < col.y + col.h - 2) {
    const nt = notes(col.x, y, col.w, 'General Notes', [
      'Dimensions are to centerline of walls unless noted otherwise. Do not scale drawings.',
      `Exterior walls ${fmtFtIn(project.settings.exteriorWall)} nominal; interior partitions ${fmtFtIn(project.settings.interiorWall)} nominal.`,
      'Door tags show width in feet and inches (e.g. 210 = 2\'-10"). Window tags show width then height.',
      'Bedroom windows shall meet emergency escape requirements: 5.7 SF min. net clear opening, 44" max. sill height (IRC R310).',
      'Provide smoke and CO alarms per IRC R314/R315, interconnected and hard-wired with battery backup.',
      'Contractor shall verify all conditions and dimensions in the field and report discrepancies before proceeding.',
    ], fs);
    out.push(nt.svg);
  }
  return wrapSheet(ctx, number, title, out.join('\n'));
}

function electricalSheet(ctx: Ctx, level: Level, idx: number): Sheet {
  const { project } = ctx;
  const number = `E-${101 + idx}`;
  const title = `${level.name} Electrical Plan`;
  const prims = buildPrims(project, level, ctx.walls(level), {
    architecture: true,
    electrical: true,
    hvac: false,
    dimensions: false,
    roomFill: false,
    ghostWalls: true,
    wiring: true,
    circuitColors: true,
  });
  const pre = frame(ctx, number, title, '');
  const { plan, col } = sideColumn(pre.area, 0.36);
  const placed = placePlan(prims, plan);
  const fr = frame(ctx, number, title, placed.label);
  const out = [fr.svg, placed.svg];
  const ty = Math.min(placed.planBottom + 0.2, plan.y + plan.h - 0.6);
  out.push(drawingTitle(plan.x, ty, title, placed.label, `${idx + 1}`));
  out.push(northArrow(plan.x + plan.w - 0.5, ty + 0.1));

  const fs = col.w > 5 ? 0.09 : 0.075;
  const rh = col.w > 5 ? 0.19 : 0.155;
  let y = col.y;
  const kinds = [...new Set(level.devices.map((d) => d.kind))].filter((k) => DEVICES[k].layer === 'electrical');
  const leg = symbolLegend(col.x, y, kinds.length ? kinds : ['outlet', 'switch', 'light-ceiling'], 'Electrical Legend', col.w > 5 ? 0.3 : 0.26);
  out.push(leg.svg);
  y += leg.h;
  if (idx === 0) {
    const sched = panelSchedule(project);
    const nums = circuitNumberMap(project);
    const t = table(col.x, y, col.w, {
      title: `Panel Schedule – ${serviceCalc(project).service}A Main, 120/240V 1Ø 3W`,
      cols: [
        { label: 'CKT', w: 0.8 },
        { label: 'DESCRIPTION', w: 3.4 },
        { label: 'BKR', w: 0.9, align: 'end' },
        { label: 'P', w: 0.4, align: 'middle' },
        { label: 'PROT', w: 0.9, align: 'middle' },
        { label: 'VA', w: 1, align: 'end' },
      ],
      rows: sched.rows.map((r) => [
        nums.get(r.circuit.id) ?? '',
        r.circuit.name,
        `${r.circuit.breaker}A`,
        r.circuit.voltage === 240 ? '2' : '1',
        r.circuit.protection === 'none' ? '-' : r.circuit.protection.toUpperCase(),
        `${Math.round(r.load)}`,
      ]),
      rowH: rh,
      font: fs,
    });
    out.push(t.svg);
    y += t.h;
    const sc = serviceCalc(project);
    const lc = table(col.x, y, col.w, {
      title: 'Service Load Calculation (NEC 220.82)',
      cols: [
        { label: 'ITEM', w: 3 },
        { label: 'VA', w: 1.2, align: 'end' },
      ],
      rows: [
        [`General lighting @ 3 VA/SF (${Math.round(sc.conditionedSqFt)} SF) + small appl. + laundry`, `${Math.round(sc.general)}`],
        ['Fixed appliances (240V, fans)', `${Math.round(sc.fixed)}`],
        ['Heating / cooling @ 100%', `${Math.round(sc.hvac)}`],
        ['Demand load (first 10 kVA @100%, rest @40%)', `${Math.round(sc.demand)}`],
        [`Calculated current @ 240V`, `${sc.amps.toFixed(1)} A`],
        ['Recommended service', `${sc.service} A`],
      ],
      rowH: rh,
      font: fs,
    });
    out.push(lc.svg);
    y += lc.h;
  }
  if (y < col.y + col.h - 1.6) {
    out.push(
      notes(col.x, y, col.w, 'Electrical Notes', [
        'All work per NEC as adopted locally. Receptacles in kitchens, baths, garages, laundry and outdoors shall be GFCI protected.',
        'AFCI protection required for 120V 15/20A branch circuits supplying habitable rooms (NEC 210.12).',
        'Numbers at home-run arrows indicate panel circuit numbers. Dashed arcs show switch legs.',
        'Device mounting heights to center: receptacles 16", countertop 42", switches 48" AFF, unless noted.',
      ], fs).svg,
    );
  }
  return wrapSheet(ctx, number, title, out.join('\n'));
}

function mechanicalSheet(ctx: Ctx, level: Level, idx: number): Sheet {
  const { project } = ctx;
  const number = `M-${101 + idx}`;
  const title = `${level.name} HVAC Plan`;
  const prims = buildPrims(project, level, ctx.walls(level), {
    architecture: true,
    electrical: false,
    hvac: true,
    dimensions: false,
    roomFill: false,
    ghostWalls: true,
  });
  const pre = frame(ctx, number, title, '');
  const { plan, col } = sideColumn(pre.area, 0.32);
  const placed = placePlan(prims, plan);
  const fr = frame(ctx, number, title, placed.label);
  const out = [fr.svg, placed.svg];
  const ty = Math.min(placed.planBottom + 0.2, plan.y + plan.h - 0.6);
  out.push(drawingTitle(plan.x, ty, title, placed.label, `${idx + 1}`));
  out.push(northArrow(plan.x + plan.w - 0.5, ty + 0.1));

  const fs = col.w > 5 ? 0.09 : 0.075;
  const rh = col.w > 5 ? 0.19 : 0.155;
  let y = col.y;
  const kinds = (['supply', 'return', 'thermostat', 'air-handler', 'condenser'] as DeviceKind[]).filter((k) => level.devices.some((d) => d.kind === k));
  const leg = symbolLegend(col.x, y, kinds.length ? kinds : ['supply', 'return'], 'HVAC Legend', col.w > 5 ? 0.36 : 0.3);
  out.push(leg.svg);
  y += leg.h;
  const hv = hvacSummary(project);
  const rows = hv.rooms
    .filter((r) => r.level === level && r.conditioned)
    .map((r) => [r.room.name, `${Math.round(r.sqft)}`, `${Math.round(r.btu).toLocaleString()}`, `${Math.round(r.cfm)}`, `${r.supplies}`, `${Math.round(r.supplyCfm)}`]);
  const t = table(col.x, y, col.w, {
    title: 'Room Load & Airflow Schedule',
    cols: [
      { label: 'ROOM', w: 2.6 },
      { label: 'SF', w: 0.8, align: 'end' },
      { label: 'BTU/H', w: 1.2, align: 'end' },
      { label: 'REQ CFM', w: 1.1, align: 'end' },
      { label: 'REG', w: 0.6, align: 'end' },
      { label: 'SUP CFM', w: 1.1, align: 'end' },
    ],
    rows,
    rowH: rh,
    font: fs,
  });
  out.push(t.svg);
  y += t.h;
  if (idx === 0) {
    const eq = table(col.x, y, col.w, {
      title: 'Equipment Schedule',
      cols: [
        { label: 'TAG', w: 0.8 },
        { label: 'DESCRIPTION', w: 3 },
        { label: 'CAPACITY', w: 2, align: 'end' },
      ],
      rows: [
        ['AHU-1', 'Air handler / furnace, variable speed', `${hv.totalCfm} CFM`],
        ['CU-1', 'Split-system condenser / heat pump', `${hv.tons} ton (${(hv.tons * 12000).toLocaleString()} BTU/h)`],
        ['T-1', 'Programmable thermostat', '-'],
      ],
      rowH: rh,
      font: fs,
    });
    out.push(eq.svg);
    y += eq.h;
  }
  if (y < col.y + col.h - 1.6) {
    out.push(
      notes(col.x, y, col.w, 'Mechanical Notes', [
        `Loads are an estimate (${project.info.climateFactor} BTU/SF baseline + envelope + internal gains). Final equipment sizing shall be verified with ACCA Manual J/S/D.`,
        'Duct sizes shown are round equivalent diameters. Seal all joints with mastic; insulate ducts in unconditioned space to R-8 min.',
        'Provide return air path (transfer grille or jumper duct) from each bedroom with door closed.',
        'Bath and kitchen exhaust to terminate outdoors.',
      ], fs).svg,
    );
  }
  return wrapSheet(ctx, number, title, out.join('\n'));
}

export function buildSheets(project: Project, size: SheetSize, walls: (l: Level) => WallSeg[], image3d?: string): Sheet[] {
  const levels = project.levels.filter((l) => l.rooms.length || l.devices.length);
  const index: { number: string; title: string }[] = [{ number: 'G-001', title: 'Cover Sheet' }];
  levels.forEach((l, i) => index.push({ number: `A-${101 + i}`, title: `${l.name} Floor Plan` }));
  levels.forEach((l, i) => index.push({ number: `E-${101 + i}`, title: `${l.name} Electrical Plan` }));
  levels.forEach((l, i) => index.push({ number: `M-${101 + i}`, title: `${l.name} HVAC Plan` }));
  const ctx: Ctx = { project, size, walls, sheetIndex: index, image3d };
  const sheets: Sheet[] = [coverSheet(ctx)];
  levels.forEach((l, i) => sheets.push(floorPlanSheet(ctx, l, i)));
  levels.forEach((l, i) => sheets.push(electricalSheet(ctx, l, i)));
  levels.forEach((l, i) => sheets.push(mechanicalSheet(ctx, l, i)));
  return sheets;
}

