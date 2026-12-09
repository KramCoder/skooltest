import type { Level, Opening, Room, Settings, Vec2 } from './types';

export const EPS = 1e-6;

export const v = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;
export const len = (a: Vec2) => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
export const norm = (a: Vec2): Vec2 => {
  const l = len(a);
  return l < EPS ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
};
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const fromAngle = (a: number): Vec2 => ({ x: Math.cos(a), y: Math.sin(a) });

let idCounter = 0;
export function uid(prefix = 'id'): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}${idCounter.toString(36)}`;
}

export function snapValue(value: number, step: number) {
  return step > 0 ? Math.round(value / step) * step : value;
}

// ---------- polygons ----------

export function polygonArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function areaSqFt(pts: Vec2[]) {
  return Math.abs(polygonArea(pts)) / 144;
}

export function polygonCentroid(pts: Vec2[]): Vec2 {
  const a = polygonArea(pts);
  if (Math.abs(a) < EPS) {
    const s = pts.reduce((acc, p) => add(acc, p), v(0, 0));
    return mul(s, 1 / Math.max(1, pts.length));
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const f = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

/** A point guaranteed inside the polygon (centroid if inside, else best scanline midpoint). */
export function labelPoint(pts: Vec2[]): Vec2 {
  const c = polygonCentroid(pts);
  if (pointInPolygon(c, pts)) return c;
  const b = bounds(pts);
  let best = c;
  let bestW = -1;
  for (let i = 1; i < 20; i++) {
    const y = b.minY + ((b.maxY - b.minY) * i) / 20;
    const xs: number[] = [];
    for (let j = 0; j < pts.length; j++) {
      const p = pts[j];
      const q = pts[(j + 1) % pts.length];
      if ((p.y <= y && q.y > y) || (q.y <= y && p.y > y)) {
        xs.push(p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x));
      }
    }
    xs.sort((a, b2) => a - b2);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const w = xs[k + 1] - xs[k];
      if (w > bestW) {
        bestW = w;
        best = { x: (xs[k] + xs[k + 1]) / 2, y };
      }
    }
  }
  return best;
}

export function pointInPolygon(p: Vec2, pts: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function bounds(pts: Vec2[]): Bounds {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

export function levelBounds(level: Level): Bounds | null {
  const pts: Vec2[] = [];
  level.rooms.forEach((r) => pts.push(...r.points));
  level.walls.forEach((w) => pts.push(w.a, w.b));
  level.devices.forEach((d) => pts.push(d))
  level.ducts.forEach((d) => pts.push(...d.points));
  if (!pts.length) return null;
  return bounds(pts);
}

export function isRectangle(pts: Vec2[]) {
  if (pts.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    if (Math.abs(a.x - b.x) > EPS && Math.abs(a.y - b.y) > EPS) return false;
  }
  return true;
}

export function closestPointOnSegment(p: Vec2, a: Vec2, b: Vec2): { point: Vec2; t: number; d: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 < EPS ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  const point = lerp(a, b, t);
  return { point, t, d: dist(p, point) };
}

export function pointInRoom(p: Vec2, rooms: Room[]): Room | undefined {
  // Prefer the smallest containing room (e.g. a closet drawn inside a bedroom).
  let best: Room | undefined;
  let bestA = Infinity;
  for (const r of rooms) {
    if (pointInPolygon(p, r.points)) {
      const a = Math.abs(polygonArea(r.points));
      if (a < bestA) {
        bestA = a;
        best = r;
      }
    }
  }
  return best;
}

// ---------- derived walls ----------

export interface WallSeg {
  a: Vec2;
  b: Vec2;
  /** unit direction a->b */
  dir: Vec2;
  thickness: number;
  exterior: boolean;
  /** For exterior walls, unit normal pointing outside. */
  outward?: Vec2;
  length: number;
}

interface Interval {
  t0: number;
  t1: number;
  thickness?: number; // free walls carry their own thickness
}

/**
 * Turn room outlines and free walls into a set of non-overlapping wall
 * segments. Collinear edges shared by neighbouring rooms collapse into one
 * interior wall; edges with outside space on one side become exterior walls.
 */
export function deriveWalls(level: Level, settings: Settings): WallSeg[] {
  const groups = new Map<string, { dir: Vec2; off: number; items: Interval[] }>();
  const addEdge = (a: Vec2, b: Vec2, thickness?: number) => {
    let d = sub(b, a);
    if (len(d) < 0.5) return;
    d = norm(d);
    // canonical direction
    if (d.x < -EPS || (Math.abs(d.x) <= EPS && d.y < 0)) d = mul(d, -1);
    const n = perp(d);
    const off = dot(n, a);
    const ang = Math.round(Math.atan2(d.y, d.x) * 1000);
    const key = `${ang}:${Math.round(off * 2)}`;
    let g = groups.get(key);
    if (!g) {
      g = { dir: d, off, items: [] };
      groups.set(key, g);
    }
    const ta = dot(d, a);
    const tb = dot(d, b);
    g.items.push({ t0: Math.min(ta, tb), t1: Math.max(ta, tb), thickness });
  };
  for (const r of level.rooms) {
    for (let i = 0; i < r.points.length; i++) addEdge(r.points[i], r.points[(i + 1) % r.points.length]);
  }
  for (const w of level.walls) addEdge(w.a, w.b, w.thickness);

  const out: WallSeg[] = [];
  const insideAny = (p: Vec2) => level.rooms.some((r) => pointInPolygon(p, r.points));
  for (const g of groups.values()) {
    const ts = Array.from(new Set(g.items.flatMap((i) => [i.t0, i.t1]))).sort((a, b) => a - b);
    const n = perp(g.dir);
    const pt = (t: number) => add(mul(g.dir, t), mul(n, g.off));
    type Piece = { t0: number; t1: number; ext: boolean; outward?: Vec2; th: number };
    const pieces: Piece[] = [];
    for (let i = 0; i + 1 < ts.length; i++) {
      const t0 = ts[i];
      const t1 = ts[i + 1];
      if (t1 - t0 < 0.25) continue;
      const covering = g.items.filter((it) => it.t0 <= t0 + EPS && it.t1 >= t1 - EPS);
      if (!covering.length) continue;
      const mid = pt((t0 + t1) / 2);
      const s1 = insideAny(add(mid, mul(n, 2)));
      const s2 = insideAny(add(mid, mul(n, -2)));
      const ext = s1 !== s2;
      const free = covering.find((c) => c.thickness !== undefined);
      const roomEdge = covering.some((c) => c.thickness === undefined);
      const th = roomEdge ? (ext ? settings.exteriorWall : settings.interiorWall) : free!.thickness!;
      const outward = ext ? (s1 ? mul(n, -1) : n) : undefined;
      const prev = pieces[pieces.length - 1];
      if (prev && Math.abs(prev.t1 - t0) < EPS && prev.ext === ext && prev.th === th) prev.t1 = t1;
      else pieces.push({ t0, t1, ext, outward, th });
    }
    for (const p of pieces) {
      const a = pt(p.t0);
      const b = pt(p.t1);
      out.push({ a, b, dir: g.dir, thickness: p.th, exterior: p.ext, outward: p.outward, length: p.t1 - p.t0 });
    }
  }
  return out;
}

export interface WallHit {
  wall: WallSeg;
  point: Vec2;
  t: number; // distance along the wall from a
  d: number;
}

export function nearestWall(p: Vec2, walls: WallSeg[], maxDist = Infinity): WallHit | null {
  let best: WallHit | null = null;
  for (const w of walls) {
    const c = closestPointOnSegment(p, w.a, w.b);
    if (c.d < maxDist && (!best || c.d < best.d)) best = { wall: w, point: c.point, t: c.t * w.length, d: c.d };
  }
  return best;
}

/** Openings lying on a wall segment, as intervals along it (sorted). */
export function openingsOnWall(w: WallSeg, openings: Opening[]): { o: Opening; t0: number; t1: number }[] {
  const res: { o: Opening; t0: number; t1: number }[] = [];
  for (const o of openings) {
    const od = fromAngle(o.angle);
    if (Math.abs(cross(od, w.dir)) > 0.02) continue;
    const rel = sub(o, w.a);
    const off = Math.abs(cross(w.dir, rel));
    if (off > Math.max(2, w.thickness)) continue;
    const t = dot(rel, w.dir);
    if (t < -1 || t > w.length + 1) continue;
    res.push({ o, t0: Math.max(0, t - o.width / 2), t1: Math.min(w.length, t + o.width / 2) });
  }
  return res.sort((a, b) => a.t0 - b.t0);
}

// ---------- units ----------

/** Format inches as feet-inches, e.g. 150 -> 12'-6". */
export function fmtFtIn(inches: number, precision = 0.5): string {
  const neg = inches < 0;
  let total = Math.round(Math.abs(inches) / precision) * precision;
  let ft = Math.floor(total / 12 + EPS);
  let inch = total - ft * 12;
  if (inch >= 12 - EPS) {
    ft += 1;
    inch = 0;
  }
  const inStr = Number.isInteger(inch) ? `${inch}` : fracStr(inch);
  return `${neg ? '-' : ''}${ft}'-${inStr}"`;
}

function fracStr(x: number) {
  const whole = Math.floor(x);
  const frac = x - whole;
  const map: [number, string][] = [
    [0.25, '1/4'],
    [0.5, '1/2'],
    [0.75, '3/4'],
  ];
  const f = map.find(([n]) => Math.abs(n - frac) < 0.01);
  return f ? (whole ? `${whole} ${f[1]}` : f[1]) : x.toFixed(2);
}

/** Parse 12'6", 12' 6, 12'-6 1/2", 150", 12.5' or a bare number (inches). */
export function parseFtIn(s: string): number | null {
  const t = s.trim().replace(/[’′]/g, "'").replace(/[”″]/g, '"');
  if (!t) return null;
  const frac = (x: string) => {
    const m = x.trim().match(/^(\d+(?:\.\d+)?)?\s*(?:(\d+)\/(\d+))?$/);
    if (!m || (!m[1] && !m[2])) return NaN;
    return (m[1] ? parseFloat(m[1]) : 0) + (m[2] ? parseInt(m[2]) / parseInt(m[3]) : 0);
  };
  const m = t.match(/^(-?\d+(?:\.\d+)?)\s*'\s*-?\s*([\d./ ]*)\s*"?$/);
  if (m) {
    const ft = parseFloat(m[1]);
    const inch = m[2].trim() ? frac(m[2]) : 0;
    if (isNaN(inch)) return null;
    return ft * 12 + Math.sign(ft || 1) * inch;
  }
  const mi = t.match(/^(-?[\d./ ]+)\s*(?:"|in)?$/);
  if (mi) {
    const val = frac(mi[1].replace('-', ''));
    if (isNaN(val)) return null;
    return mi[1].trim().startsWith('-') ? -val : val;
  }
  return null;
}
