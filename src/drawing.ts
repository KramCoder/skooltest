// Builds resolution-independent drawing primitives (in plan inches) for a
// level. The same primitives feed the on-screen canvas, the SVG/PDF
// blueprint sheets and the DXF export, so what you see is what you export.
import { DEVICES, ROOM_TYPES } from './catalog';
import {
  add,
  areaSqFt,
  bounds,
  fmtFtIn,
  fromAngle,
  isRectangle,
  labelPoint,
  mul,
  openingsOnWall,
  pointInPolygon,
  perp,
  type WallSeg,
} from './geometry';
import type { Circuit, Device, Duct, Level, Opening, Project, Vec2 } from './types';

export type DxfLayer =
  | 'A-WALL'
  | 'A-WALL-EXT'
  | 'A-DOOR'
  | 'A-GLAZ'
  | 'A-AREA'
  | 'A-ANNO'
  | 'A-DIMS'
  | 'E-POWR'
  | 'E-LITE'
  | 'E-WIRE'
  | 'E-ANNO'
  | 'M-HVAC'
  | 'M-DUCT'
  | 'M-ANNO';

interface Base {
  layer: DxfLayer;
  stroke?: string;
  /** Pen width in mm on paper. */
  w?: number;
  dash?: number[];
}

export type Prim =
  | (Base & { t: 'line'; a: Vec2; b: Vec2 })
  | (Base & { t: 'poly'; pts: Vec2[]; closed?: boolean; fill?: string; worldWidth?: number; opacity?: number })
  | (Base & { t: 'circle'; c: Vec2; r: number; fill?: string })
  | (Base & { t: 'arc'; c: Vec2; r: number; a0: number; a1: number })
  | (Base & { t: 'text'; p: Vec2; text: string; h: number; anchor?: 'start' | 'middle' | 'end'; angle?: number; fill?: string; bold?: boolean });

export interface DrawOptions {
  architecture: boolean;
  electrical: boolean;
  hvac: boolean;
  dimensions: boolean;
  roomFill: boolean;
  /** Draw walls lighter as a background for MEP sheets. */
  ghostWalls?: boolean;
  wiring?: boolean;
  circuitColors?: boolean;
  labels?: boolean;
}

const INK = '#1b1f24';
const WALL_FILL = '#2b2f36';
const ELEC = '#b4232a';
const HVAC_SUP = '#1f5fbf';
const HVAC_RET = '#7a3fb0';

export function buildPrims(project: Project, level: Level, walls: WallSeg[], opt: DrawOptions): Prim[] {
  const P: Prim[] = [];
  const ghost = !!opt.ghostWalls;

  // room fills & labels
  for (const r of level.rooms) {
    if (opt.roomFill) P.push({ t: 'poly', pts: r.points, closed: true, fill: ROOM_TYPES[r.type].color, layer: 'A-AREA', stroke: 'none' });
  }

  // walls
  for (const w of walls) {
    const ops = openingsOnWall(w, level.openings);
    const n = perp(w.dir);
    const h = w.thickness / 2;
    let t = 0;
    const pieces: [number, number][] = [];
    for (const o of ops) {
      if (o.t0 > t) pieces.push([t, o.t0]);
      t = Math.max(t, o.t1);
    }
    if (t < w.length) pieces.push([t, w.length]);
    for (const [t0, t1] of pieces) {
      // extend wall ends so corners overlap cleanly
      const e0 = t0 <= 0.01 ? -h : 0;
      const e1 = t1 >= w.length - 0.01 ? h : 0;
      const a = add(w.a, mul(w.dir, t0 + e0));
      const b = add(w.a, mul(w.dir, t1 + e1));
      const pts = [add(a, mul(n, h)), add(b, mul(n, h)), add(b, mul(n, -h)), add(a, mul(n, -h))];
      P.push({
        t: 'poly',
        pts,
        closed: true,
        fill: ghost ? '#c9ccd1' : WALL_FILL,
        stroke: ghost ? '#9aa0a8' : INK,
        w: ghost ? 0.13 : 0.35,
        layer: w.exterior ? 'A-WALL-EXT' : 'A-WALL',
      });
    }
    for (const o of ops) drawOpening(P, o.o, w, ghost);
  }

  if (opt.labels !== false)
    for (const r of level.rooms) {
      let c = labelPoint(r.points);
      if (ghost) {
        const bb = bounds(r.points);
        const top = { x: c.x, y: bb.minY + Math.min(22, (bb.maxY - bb.minY) * 0.22) };
        if (pointInPolygon(top, r.points)) c = top;
      }
      const sqft = areaSqFt(r.points);
      const b = bounds(r.points);
      const small = Math.min(b.maxX - b.minX, b.maxY - b.minY) < 72;
      const th = small ? 6 : 9;
      P.push({ t: 'text', p: { x: c.x, y: c.y - th * 0.4 }, text: r.name.toUpperCase(), h: th, anchor: 'middle', layer: 'A-ANNO', bold: true, fill: ghost ? '#8a9099' : INK });
      const dims = isRectangle(r.points) ? `${fmtFtIn(b.maxX - b.minX)} x ${fmtFtIn(b.maxY - b.minY)}` : '';
      const lines = [dims, `${Math.round(sqft)} SF`].filter(Boolean);
      lines.forEach((s, i) =>
        P.push({ t: 'text', p: { x: c.x, y: c.y + th * 0.9 + i * th * 0.85 }, text: s, h: th * 0.62, anchor: 'middle', layer: 'A-ANNO', fill: ghost ? '#9aa0a8' : '#444' }),
      );
    }

  if (opt.dimensions) drawDimensions(P, walls, level);
  if (opt.hvac) drawHvac(P, level);
  if (opt.electrical) drawElectrical(P, project, level, opt);
  return P;
}

function drawOpening(P: Prim[], o: Opening, w: WallSeg, ghost: boolean) {
  const d = fromAngle(o.angle);
  const n = perp(d);
  const h = w.thickness / 2;
  const half = o.width / 2;
  const c = { x: o.x, y: o.y };
  const A = add(c, mul(d, -half));
  const B = add(c, mul(d, half));
  const ink = ghost ? '#9aa0a8' : INK;
  const jamb = (p: Vec2) => P.push({ t: 'line', a: add(p, mul(n, h)), b: add(p, mul(n, -h)), layer: 'A-DOOR', stroke: ink, w: 0.25 });
  if (o.kind === 'window') {
    const G = '#3b7dd8';
    P.push({ t: 'line', a: add(A, mul(n, h)), b: add(B, mul(n, h)), layer: 'A-GLAZ', stroke: ink, w: 0.18 });
    P.push({ t: 'line', a: add(A, mul(n, -h)), b: add(B, mul(n, -h)), layer: 'A-GLAZ', stroke: ink, w: 0.18 });
    P.push({ t: 'line', a: A, b: B, layer: 'A-GLAZ', stroke: ghost ? ink : G, w: 0.25 });
    jamb(A);
    jamb(B);
    return;
  }
  jamb(A);
  jamb(B);
  const s = o.swing;
  const face = (p: Vec2) => add(p, mul(n, s * h));
  if (o.kind === 'door') {
    const hingeP = o.hinge > 0 ? B : A;
    const along = o.hinge > 0 ? -1 : 1;
    const hp = face(hingeP);
    const leafEnd = add(hp, mul(n, s * o.width));
    P.push({ t: 'line', a: hp, b: leafEnd, layer: 'A-DOOR', stroke: ink, w: 0.3 });
    const a0 = Math.atan2(n.y * s, n.x * s);
    const a1 = Math.atan2(d.y * along, d.x * along);
    P.push({ t: 'arc', c: hp, r: o.width, a0, a1, layer: 'A-DOOR', stroke: ink, w: 0.13, dash: [4, 3] });
  } else if (o.kind === 'double-door') {
    for (const [p, along] of [
      [A, 1],
      [B, -1],
    ] as [Vec2, number][]) {
      const hp = face(p);
      P.push({ t: 'line', a: hp, b: add(hp, mul(n, s * half)), layer: 'A-DOOR', stroke: ink, w: 0.3 });
      P.push({ t: 'arc', c: hp, r: half, a0: Math.atan2(n.y * s, n.x * s), a1: Math.atan2(d.y * along, d.x * along), layer: 'A-DOOR', stroke: ink, w: 0.13, dash: [4, 3] });
    }
  } else if (o.kind === 'sliding-door') {
    const o1 = mul(n, h * 0.35);
    P.push({ t: 'line', a: add(A, o1), b: add(c, add(o1, mul(d, 3))), layer: 'A-DOOR', stroke: ink, w: 0.3 });
    P.push({ t: 'line', a: add(c, add(mul(o1, -1), mul(d, -3))), b: add(B, mul(o1, -1)), layer: 'A-DOOR', stroke: ink, w: 0.3 });
  } else if (o.kind === 'garage-door') {
    P.push({ t: 'line', a: add(A, mul(n, -h * s)), b: add(B, mul(n, -h * s)), layer: 'A-DOOR', stroke: ink, w: 0.2, dash: [8, 4] });
    P.push({ t: 'line', a: add(A, mul(n, h * s)), b: add(B, mul(n, h * s)), layer: 'A-DOOR', stroke: ink, w: 0.2, dash: [8, 4] });
  } else {
    P.push({ t: 'line', a: add(A, mul(n, h)), b: add(B, mul(n, h)), layer: 'A-DOOR', stroke: ink, w: 0.1, dash: [3, 3] });
  }
  if (!ghost && o.kind !== 'opening') {
    const lp = add(c, mul(n, -s * (h + 7)));
    P.push({ t: 'text', p: lp, text: openingTag(o), h: 4.5, anchor: 'middle', layer: 'A-ANNO', fill: '#555', angle: readableAngle(o.angle) });
  }
}

export function openingTag(o: Opening) {
  const w = Math.round(o.width);
  const h = Math.round(o.height);
  const ft = (x: number) => `${Math.floor(x / 12)}${String(x % 12).padStart(2, '0')}`;
  return o.kind === 'window' ? `${ft(w)} ${ft(h)}` : `${ft(w)}`;
}

function readableAngle(a: number) {
  let deg = (a * 180) / Math.PI;
  while (deg > 90) deg -= 180;
  while (deg <= -90) deg += 180;
  return deg;
}

function drawDimensions(P: Prim[], walls: WallSeg[], level: Level) {
  const ext = walls.filter((w) => w.exterior && w.outward && w.length >= 24);
  for (const w of ext) {
    const off = w.thickness / 2 + 30;
    const o = w.outward!;
    const a = add(w.a, mul(o, off));
    const b = add(w.b, mul(o, off));
    dimLine(P, a, b, w.a, w.b, o, fmtFtIn(w.length));
  }
  // overall dimensions
  if (!level.rooms.length) return;
  const bb = bounds(level.rooms.flatMap((r) => r.points));
  const pad = 70;
  const W = bb.maxX - bb.minX;
  const H = bb.maxY - bb.minY;
  dimLine(P, { x: bb.minX, y: bb.minY - pad }, { x: bb.maxX, y: bb.minY - pad }, { x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.minY }, { x: 0, y: -1 }, fmtFtIn(W));
  dimLine(P, { x: bb.minX - pad, y: bb.maxY }, { x: bb.minX - pad, y: bb.minY }, { x: bb.minX, y: bb.maxY }, { x: bb.minX, y: bb.minY }, { x: -1, y: 0 }, fmtFtIn(H));
}

function dimLine(P: Prim[], a: Vec2, b: Vec2, fa: Vec2, fb: Vec2, out: Vec2, label: string) {
  const C = '#3a3f47';
  P.push({ t: 'line', a, b, layer: 'A-DIMS', stroke: C, w: 0.13 });
  // extension lines
  for (const [p, f] of [
    [a, fa],
    [b, fb],
  ] as [Vec2, Vec2][]) {
    P.push({ t: 'line', a: add(f, mul(out, 8)), b: add(p, mul(out, 4)), layer: 'A-DIMS', stroke: C, w: 0.1 });
    // 45deg tick
    const d = { x: b.x - a.x, y: b.y - a.y };
    const L = Math.hypot(d.x, d.y) || 1;
    const u = { x: d.x / L, y: d.y / L };
    const tick = add(mul(u, 3), mul(out, 3));
    P.push({ t: 'line', a: add(p, mul(tick, -1)), b: add(p, tick), layer: 'A-DIMS', stroke: C, w: 0.3 });
  }
  const mid = mul(add(a, b), 0.5);
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  P.push({ t: 'text', p: add(mid, mul(out, 3)), text: label, h: 6, anchor: 'middle', layer: 'A-DIMS', fill: C, angle: readableAngle(ang) });
}

// ---------------- electrical symbols ----------------

export function circuitNumberMap(project: Project): Map<string, string> {
  const m = new Map<string, string>();
  let n = 1;
  const used = new Set<number>();
  for (const c of project.circuits) {
    while (used.has(n)) n++;
    if (c.voltage === 240) {
      let k = 1;
      while (used.has(k) || used.has(k + 2)) k++;
      used.add(k);
      used.add(k + 2);
      m.set(c.id, `${k},${k + 2}`);
    } else {
      used.add(n);
      m.set(c.id, `${n}`);
    }
  }
  return m;
}

function drawElectrical(P: Prim[], project: Project, level: Level, opt: DrawOptions) {
  const circuits = new Map<string, Circuit>(project.circuits.map((c) => [c.id, c]));
  const nums = circuitNumberMap(project);
  const byId = new Map(level.devices.map((d) => [d.id, d]));
  if (opt.wiring !== false) {
    // switch legs
    const chained = new Set<string>();
    for (const s of level.devices) {
      const targets = (s.controls ?? []).map((id) => byId.get(id)).filter((t): t is Device => !!t);
      if (!targets.length) continue;
      const nearest = targets.reduce((a, b) => (Math.hypot(a.x - s.x, a.y - s.y) <= Math.hypot(b.x - s.x, b.y - s.y) ? a : b));
      P.push({ t: 'poly', pts: arcPts(s, nearest), layer: 'E-WIRE', stroke: ELEC, w: 0.18, dash: [5, 3] });
      const key = targets.map((t) => t.id).sort().join('|');
      if (chained.has(key)) continue;
      chained.add(key);
      const chain = nearestChain(targets);
      for (let i = 0; i + 1 < chain.length; i++) P.push({ t: 'poly', pts: arcPts(chain[i], chain[i + 1], 0.12), layer: 'E-WIRE', stroke: ELEC, w: 0.18, dash: [5, 3] });
    }
    // circuit runs: chain devices of the same circuit by nearest neighbour
    const groups = new Map<string, Device[]>();
    for (const d of level.devices) {
      if (!d.circuitId || DEVICES[d.kind].isSwitch) continue;
      if (!groups.has(d.circuitId)) groups.set(d.circuitId, []);
      groups.get(d.circuitId)!.push(d);
    }
    for (const [cid, devs] of groups) {
      const color = opt.circuitColors ? circuits.get(cid)?.color ?? ELEC : ELEC;
      const order = nearestChain(devs);
      for (let i = 0; i + 1 < order.length; i++)
        P.push({ t: 'poly', pts: arcPts(order[i], order[i + 1], 0.15), layer: 'E-WIRE', stroke: color, w: 0.25 });
      // home-run arrow from the first device
      const first = order[0];
      if (first) {
        const dir = { x: 0.7, y: -0.7 };
        const tip = add(first, mul(dir, 22));
        P.push({ t: 'line', a: first, b: tip, layer: 'E-WIRE', stroke: color, w: 0.25 });
        P.push({ t: 'line', a: tip, b: add(tip, { x: -6, y: 0 }), layer: 'E-WIRE', stroke: color, w: 0.25 });
        P.push({ t: 'line', a: tip, b: add(tip, { x: 0, y: 6 }), layer: 'E-WIRE', stroke: color, w: 0.25 });
        P.push({ t: 'text', p: add(tip, { x: 3, y: -2 }), text: `${nums.get(cid) ?? '?'}`, h: 5.5, layer: 'E-ANNO', fill: color, bold: true });
      }
    }
  }
  for (const d of level.devices) if (DEVICES[d.kind].layer === 'electrical') deviceSymbol(P, d, opt.circuitColors ? circuits.get(d.circuitId ?? '')?.color : undefined);
}

function nearestChain<T extends Vec2>(items: T[]): T[] {
  if (!items.length) return [];
  const rest = [...items];
  rest.sort((a, b) => a.x + a.y - (b.x + b.y));
  const out = [rest.shift()!];
  while (rest.length) {
    const last = out[out.length - 1];
    let bi = 0;
    let bd = Infinity;
    rest.forEach((r, i) => {
      const d = Math.hypot(r.x - last.x, r.y - last.y);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    out.push(rest.splice(bi, 1)[0]);
  }
  return out;
}

function arcPts(a: Vec2, b: Vec2, bulge = 0.25): Vec2[] {
  const m = mul(add(a, b), 0.5);
  const d = { x: b.x - a.x, y: b.y - a.y };
  const ctrl = add(m, mul(perp(d), bulge));
  const pts: Vec2[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const u = 1 - t;
    pts.push({ x: u * u * a.x + 2 * u * t * ctrl.x + t * t * b.x, y: u * u * a.y + 2 * u * t * ctrl.y + t * t * b.y });
  }
  return pts;
}

export function deviceSymbol(P: Prim[], d: Device, color?: string) {
  const C = color ?? ELEC;
  const p = { x: d.x, y: d.y };
  const L: DxfLayer = DEVICES[d.kind].isLight ? 'E-LITE' : 'E-POWR';
  const f = fromAngle(d.angle);
  const s = perp(f);
  const circle = (r: number, fill = '#fff', c = p) => P.push({ t: 'circle', c, r, layer: L, stroke: C, w: 0.25, fill });
  const line = (a: Vec2, b: Vec2, w = 0.25) => P.push({ t: 'line', a, b, layer: L, stroke: C, w });
  const text = (t: string, h = 5, at = p) => P.push({ t: 'text', p: { x: at.x, y: at.y + h * 0.36 }, text: t, h, anchor: 'middle', layer: L, fill: C, bold: true });
  switch (d.kind) {
    case 'outlet':
    case 'outlet-gfci':
    case 'outlet-240': {
      const c = add(p, mul(f, 4));
      circle(4, '#fff', c);
      line(add(c, add(mul(s, -2), mul(f, -6))), add(c, add(mul(s, -2), mul(f, 6))));
      line(add(c, add(mul(s, 2), mul(f, -6))), add(c, add(mul(s, 2), mul(f, 6))));
      if (d.kind === 'outlet-gfci') text('GFI', 4, add(c, mul(f, 9)));
      if (d.kind === 'outlet-240') {
        P.push({ t: 'poly', pts: [add(c, mul(f, -4)), add(c, add(mul(f, 4), mul(s, 4))), add(c, add(mul(f, 4), mul(s, -4)))], closed: true, layer: L, stroke: C, w: 0.25, fill: C });
        if (d.label) text(d.label.toUpperCase(), 4, add(c, mul(f, 10)));
      }
      break;
    }
    case 'switch':
    case 'switch-3way': {
      const c = add(p, mul(f, 6));
      text(d.kind === 'switch' ? 'S' : 'S3', 7, c);
      line(p, add(p, mul(f, 2)));
      break;
    }
    case 'light-ceiling':
      circle(6);
      line(add(p, { x: -4.2, y: -4.2 }), add(p, { x: 4.2, y: 4.2 }));
      line(add(p, { x: -4.2, y: 4.2 }), add(p, { x: 4.2, y: -4.2 }));
      break;
    case 'light-recessed':
      circle(4.5);
      circle(2, C);
      break;
    case 'light-wall': {
      const c = add(p, mul(f, 3));
      P.push({ t: 'arc', c: p, r: 5, a0: d.angle - Math.PI / 2, a1: d.angle + Math.PI / 2, layer: L, stroke: C, w: 0.3 });
      line(add(c, mul(s, -3)), add(c, mul(s, 3)));
      break;
    }
    case 'fan':
      circle(8);
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + Math.PI / 4;
        const q = add(p, mul(fromAngle(a), 7));
        P.push({ t: 'poly', pts: [p, add(q, mul(fromAngle(a + 1.2), 2.5)), q], closed: true, layer: L, stroke: C, w: 0.15, fill: C });
      }
      circle(2.5);
      break;
    case 'exhaust-fan':
      P.push({ t: 'poly', pts: sq(p, 6), closed: true, layer: L, stroke: C, w: 0.25, fill: '#fff' });
      circle(4);
      text('EF', 3.6);
      break;
    case 'smoke':
      circle(6);
      text('SD', 4.4);
      break;
    case 'panel': {
      const a = add(p, mul(s, -12));
      const b = add(p, mul(s, 12));
      P.push({ t: 'poly', pts: [a, b, add(b, mul(f, 5)), add(a, mul(f, 5))], closed: true, layer: L, stroke: C, w: 0.35, fill: C });
      text(d.label || 'PANEL', 5, add(p, mul(f, 13)));
      break;
    }
    default:
      break;
  }
}

function sq(c: Vec2, h: number): Vec2[] {
  return [
    { x: c.x - h, y: c.y - h },
    { x: c.x + h, y: c.y - h },
    { x: c.x + h, y: c.y + h },
    { x: c.x - h, y: c.y + h },
  ];
}

// ---------------- HVAC ----------------

function drawHvac(P: Prim[], level: Level) {
  for (const duct of level.ducts) ductPrims(P, duct);
  for (const d of level.devices) if (DEVICES[d.kind].layer === 'hvac') hvacSymbol(P, d);
}

export function ductPrims(P: Prim[], duct: Duct) {
  const C = duct.kind === 'supply' ? HVAC_SUP : HVAC_RET;
  P.push({ t: 'poly', pts: duct.points, layer: 'M-DUCT', stroke: C, worldWidth: duct.diameter, opacity: 0.22 });
  for (let i = 0; i + 1 < duct.points.length; i++) {
    const a = duct.points[i];
    const b = duct.points[i + 1];
    const d = { x: b.x - a.x, y: b.y - a.y };
    const L = Math.hypot(d.x, d.y) || 1;
    const n = { x: -d.y / L, y: d.x / L };
    const h = duct.diameter / 2;
    P.push({ t: 'line', a: add(a, mul(n, h)), b: add(b, mul(n, h)), layer: 'M-DUCT', stroke: C, w: 0.25 });
    P.push({ t: 'line', a: add(a, mul(n, -h)), b: add(b, mul(n, -h)), layer: 'M-DUCT', stroke: C, w: 0.25 });
    if (L > 60) {
      const m = mul(add(a, b), 0.5);
      P.push({ t: 'text', p: add(m, mul(n, -(h + 3))), text: `${duct.diameter}"Ø`, h: 4.5, anchor: 'middle', layer: 'M-ANNO', fill: C, angle: readableAngle(Math.atan2(d.y, d.x)) });
    }
  }
}

export function hvacSymbol(P: Prim[], d: Device) {
  const p = { x: d.x, y: d.y };
  const f = fromAngle(d.angle);
  const s = perp(f);
  const L: DxfLayer = 'M-HVAC';
  const text = (t: string, h: number, at: Vec2, fill = HVAC_SUP, bold = true) =>
    P.push({ t: 'text', p: { x: at.x, y: at.y + h * 0.36 }, text: t, h, anchor: 'middle', layer: 'M-ANNO', fill, bold });
  switch (d.kind) {
    case 'supply': {
      const box = [add(p, { x: -7, y: -5 }), add(p, { x: 7, y: -5 }), add(p, { x: 7, y: 5 }), add(p, { x: -7, y: 5 })];
      P.push({ t: 'poly', pts: box, closed: true, layer: L, stroke: HVAC_SUP, w: 0.3, fill: '#fff' });
      P.push({ t: 'line', a: box[0], b: box[2], layer: L, stroke: HVAC_SUP, w: 0.2 });
      P.push({ t: 'line', a: box[1], b: box[3], layer: L, stroke: HVAC_SUP, w: 0.2 });
      if (d.cfm) text(`${d.cfm} CFM`, 4, add(p, { x: 0, y: 11 }), HVAC_SUP, false);
      break;
    }
    case 'return': {
      const c = add(p, mul(f, 4));
      const a = add(c, mul(s, -12));
      const b = add(c, mul(s, 12));
      const box = [add(a, mul(f, -4)), add(b, mul(f, -4)), add(b, mul(f, 4)), add(a, mul(f, 4))];
      P.push({ t: 'poly', pts: box, closed: true, layer: L, stroke: HVAC_RET, w: 0.3, fill: '#fff' });
      for (let i = -2; i <= 2; i++) P.push({ t: 'line', a: add(add(c, mul(s, i * 4)), mul(f, -4)), b: add(add(c, mul(s, i * 4 + 4)), mul(f, 4)), layer: L, stroke: HVAC_RET, w: 0.15 });
      text(`RA${d.cfm ? ' ' + d.cfm : ''}`, 4.2, add(c, mul(f, 11)), HVAC_RET);
      break;
    }
    case 'thermostat': {
      const c = add(p, mul(f, 5));
      P.push({ t: 'circle', c, r: 5, layer: L, stroke: HVAC_SUP, w: 0.3, fill: '#fff' });
      text('T', 6, c);
      break;
    }
    case 'air-handler': {
      const box = [add(p, { x: -15, y: -12 }), add(p, { x: 15, y: -12 }), add(p, { x: 15, y: 12 }), add(p, { x: -15, y: 12 })];
      P.push({ t: 'poly', pts: box, closed: true, layer: L, stroke: HVAC_SUP, w: 0.4, fill: '#e8f0fb' });
      P.push({ t: 'line', a: box[0], b: box[2], layer: L, stroke: HVAC_SUP, w: 0.15 });
      text('AHU', 6, add(p, { x: 0, y: -1 }));
      if (d.label) text(d.label.replace(/^AHU-1\s*/, ''), 3.6, add(p, { x: 0, y: 7 }), HVAC_SUP, false);
      break;
    }
    case 'condenser': {
      const box = sq(p, 15);
      P.push({ t: 'poly', pts: box, closed: true, layer: L, stroke: HVAC_SUP, w: 0.4, fill: '#e8f0fb' });
      P.push({ t: 'circle', c: p, r: 11, layer: L, stroke: HVAC_SUP, w: 0.25, fill: 'none' });
      text('CU', 6, p);
      break;
    }
    default:
      break;
  }
}
