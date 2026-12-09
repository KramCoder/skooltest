// Automatic layout helpers: code-minded electrical layout, circuiting and
// HVAC registers/ducts. These generate a sensible starting point that the
// user then edits by hand.
import { ductDiameter, hvacSummary, roomEdges, roomOpenings, type RoomEdgeInfo } from './analysis';
import { CIRCUIT_COLORS, DEVICES, GFCI_ROOMS } from './catalog';
import {
  add,
  areaSqFt,
  bounds,
  closestPointOnSegment,
  dist,
  dot,
  fromAngle,
  labelPoint,
  lerp,
  mul,
  norm,
  pointInPolygon,
  sub,
  uid,
} from './geometry';
import type { Circuit, Device, DeviceKind, Duct, Level, Project, Room, Vec2 } from './types';

const DOOR_KINDS = ['door', 'double-door', 'sliding-door', 'garage-door', 'opening'];

function edgeThickness(e: RoomEdgeInfo, project: Project) {
  return e.exterior ? project.settings.exteriorWall : project.settings.interiorWall;
}

function wallDevice(kind: DeviceKind, e: RoomEdgeInfo, t: number, project: Project, extra: Partial<Device> = {}): Device {
  const dir = norm(sub(e.b, e.a));
  const inward = mul(e.outward, -1);
  const p = add(add(e.a, mul(dir, t)), mul(inward, edgeThickness(e, project) / 2 + 1));
  return { id: uid('dev'), kind, x: p.x, y: p.y, angle: Math.atan2(inward.y, inward.x), ...extra };
}

/** Openings along an edge as [t0, t1] intervals. */
function blockedOnEdge(e: RoomEdgeInfo, level: Level, pad: number) {
  const L = dist(e.a, e.b);
  const res: [number, number][] = [];
  for (const o of level.openings) {
    const c = closestPointOnSegment(o, e.a, e.b);
    if (c.d > 4) continue;
    const t = c.t * L;
    res.push([t - o.width / 2 - pad, t + o.width / 2 + pad]);
  }
  return res;
}

function freeT(t: number, L: number, blocked: [number, number][], margin = 8): number | null {
  const ok = (x: number) => x >= margin && x <= L - margin && !blocked.some(([a, b]) => x > a && x < b);
  if (ok(t)) return t;
  for (let d = 6; d < L; d += 6) {
    if (ok(t + d)) return t + d;
    if (ok(t - d)) return t - d;
  }
  return null;
}

/**
 * Walk the room perimeter and drop receptacles so that no stretch of wall
 * (doorways excluded) is longer than maxGap between receptacles.
 */
function placeAroundPerimeter(level: Level, edges: RoomEdgeInfo[], maxGap: number): { e: RoomEdgeInfo; t: number }[] {
  const segs: { e: RoomEdgeInfo; L: number; start: number; blocked: [number, number][] }[] = [];
  const doors: [number, number][] = [];
  let P = 0;
  for (const e of edges) {
    const L = dist(e.a, e.b);
    segs.push({ e, L, start: P, blocked: blockedOnEdge(e, level, 4) });
    for (const o of level.openings) {
      if (!DOOR_KINDS.includes(o.kind)) continue;
      const c = closestPointOnSegment(o, e.a, e.b);
      if (c.d > 4) continue;
      doors.push([P + c.t * L - o.width / 2, P + c.t * L + o.width / 2]);
    }
    P += L;
  }
  if (P <= 0) return [];
  const locate = (s: number) => {
    const m = ((s % P) + P) % P;
    const seg = segs.find((g) => m >= g.start && m < g.start + g.L) ?? segs[segs.length - 1];
    return { seg, t: m - seg.start };
  };
  const valid = (s: number) => {
    const { seg, t } = locate(s);
    return seg.L >= 24 && t >= 8 && t <= seg.L - 8 && !seg.blocked.some(([a, b]) => t > a && t < b);
  };
  const doorLen = (a: number, b: number) => {
    let sum = 0;
    for (const shift of [0, P, 2 * P])
      for (const [d0, d1] of doors) sum += Math.max(0, Math.min(b, d1 + shift) - Math.max(a, d0 + shift));
    return sum;
  };
  const eff = (a: number, b: number) => b - a - doorLen(a, b);
  const step = 3;
  let first = -1;
  for (let s = 0; s < P; s += step)
    if (valid(s)) {
      first = s;
      break;
    }
  if (first < 0) return [];
  const pos = [first];
  let s = first;
  while (eff(s, first + P) > maxGap) {
    let best: number | null = null;
    for (let x = s + step; x < first + P; x += step) {
      if (eff(s, x) > maxGap) break;
      if (valid(x)) best = x;
    }
    if (best === null)
      for (let x = s + step; x < first + P; x += step)
        if (valid(x)) {
          best = x;
          break;
        }
    if (best === null) break;
    pos.push(best);
    s = best;
  }
  return pos.map((p) => {
    const { seg, t } = locate(p);
    return { e: seg.e, t };
  });
}

export function gridPoints(room: Room, spacing: number, margin = 24): Vec2[] {
  const b = bounds(room.points);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const nx = Math.max(1, Math.round(w / spacing));
  const ny = Math.max(1, Math.round(h / spacing));
  const pts: Vec2[] = [];
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      const p = { x: b.minX + (w * (i + 0.5)) / nx, y: b.minY + (h * (j + 0.5)) / ny };
      if (pointInPolygon(p, room.points) && distToEdges(p, room) >= Math.min(margin, Math.min(w, h) / 3)) pts.push(p);
    }
  return pts.length ? pts : [labelPoint(room.points)];
}

function distToEdges(p: Vec2, room: Room) {
  let d = Infinity;
  for (let i = 0; i < room.points.length; i++) d = Math.min(d, closestPointOnSegment(p, room.points[i], room.points[(i + 1) % room.points.length]).d);
  return d;
}

/** n points spread along the long axis of the room. */
function pointsAlongRoom(room: Room, n: number): Vec2[] {
  const b = bounds(room.points);
  const c = labelPoint(room.points);
  const horiz = b.maxX - b.minX >= b.maxY - b.minY;
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n;
    const p = horiz ? { x: b.minX + (b.maxX - b.minX) * f, y: c.y } : { x: c.x, y: b.minY + (b.maxY - b.minY) * f };
    pts.push(pointInPolygon(p, room.points) ? p : c);
  }
  return pts;
}

// ---------------- electrical ----------------

export function autoElectrical(project: Project, level: Level) {
  const keep = level.devices.filter((d) => DEVICES[d.kind].layer !== 'electrical');
  const out: Device[] = [];
  const hasPanelElsewhere = project.levels.some((l) => l !== level && l.devices.some((d) => d.kind === 'panel'));

  for (const room of level.rooms) {
    const edges = roomEdges(room, level);
    const sqft = areaSqFt(room.points);
    const gfci = GFCI_ROOMS.includes(room.type);
    const recKind: DeviceKind = gfci ? 'outlet-gfci' : 'outlet';
    const placeAlong = (maxGap: number, kind: DeviceKind) => {
      for (const { e, t } of placeAroundPerimeter(level, edges, maxGap))
        out.push(wallDevice(kind, e, t, project, room.type === 'kitchen' ? { mountHeight: 42 } : {}));
    };
    const longest = (pred: (e: RoomEdgeInfo) => boolean = () => true) =>
      edges.filter(pred).sort((a, b) => dist(b.a, b.b) - dist(a.a, a.b))[0] ?? edges[0];
    const placeOne = (kind: DeviceKind, e: RoomEdgeInfo, frac = 0.5, extra: Partial<Device> = {}) => {
      const L = dist(e.a, e.b);
      const t = freeT(L * frac, L, blockedOnEdge(e, level, 4));
      if (t !== null) out.push(wallDevice(kind, e, t, project, extra));
    };

    // receptacles
    switch (room.type) {
      case 'kitchen':
        placeAlong(44, 'outlet-gfci');
        placeOne('outlet-240', longest((e) => !e.exterior) ?? longest(), 0.3, { label: 'Range', watts: 8000 });
        break;
      case 'bathroom':
        placeOne('outlet-gfci', longest(), 0.5, { mountHeight: 42 });
        break;
      case 'laundry':
        placeOne('outlet-gfci', longest(), 0.35);
        placeOne('outlet-240', longest(), 0.7, { label: 'Dryer', watts: 5000 });
        break;
      case 'garage':
        placeAlong(132, 'outlet-gfci');
        break;
      case 'hallway':
        if (Math.max(...edges.map((e) => dist(e.a, e.b))) >= 120) placeOne('outlet', longest());
        break;
      case 'closet':
      case 'stairs':
      case 'porch':
        break;
      default:
        placeAlong(132, recKind);
    }

    // lights
    const lights: Device[] = [];
    const ceiling = (kind: DeviceKind, p: Vec2) => {
      const d: Device = { id: uid('dev'), kind, x: p.x, y: p.y, angle: 0 };
      lights.push(d);
      out.push(d);
    };
    const c = labelPoint(room.points);
    switch (room.type) {
      case 'kitchen':
        gridPoints(room, 60).forEach((p) => ceiling('light-recessed', p));
        break;
      case 'bedroom':
      case 'living':
      case 'family':
        ceiling('fan', c);
        if (sqft > 250) gridPoints(room, 96, 30).forEach((p) => dist(p, c) > 30 && ceiling('light-recessed', p));
        break;
      case 'bathroom':
        ceiling('light-ceiling', c);
        ceiling('exhaust-fan', add(c, { x: 24, y: 0 }));
        break;
      case 'hallway': {
        const b = bounds(room.points);
        const n = Math.max(1, Math.round(Math.max(b.maxX - b.minX, b.maxY - b.minY) / 120));
        pointsAlongRoom(room, n).forEach((p) => ceiling('light-ceiling', p));
        break;
      }
      case 'garage':
        gridPoints(room, 120).forEach((p) => ceiling('light-ceiling', p));
        break;
      case 'closet':
        if (sqft > 12) ceiling('light-ceiling', c);
        break;
      case 'porch':
        ceiling('light-ceiling', c);
        break;
      default:
        ceiling('light-ceiling', c);
    }

    // switches at the latch side of each door into the room
    const doors = roomOpenings(room, level).filter((o) => DOOR_KINDS.includes(o.kind) && o.kind !== 'garage-door');
    const switchDoors = doors.length ? (doors.length > 1 && room.type !== 'closet' ? doors.slice(0, 2) : doors.slice(0, 1)) : [];
    const switchKind: DeviceKind = switchDoors.length > 1 ? 'switch-3way' : 'switch';
    const controls = lights.map((l) => l.id);
    if (lights.length) {
      if (!switchDoors.length) placeOne('switch', edges[0], 0.2, { controls });
      for (const o of switchDoors) {
        const e = edges.find((e) => closestPointOnSegment(o, e.a, e.b).d < 4);
        if (!e) continue;
        const L = dist(e.a, e.b);
        const dir = norm(sub(e.b, e.a));
        const t0 = closestPointOnSegment(o, e.a, e.b).t * L;
        const hingeDir = dot(fromAngle(o.angle), dir) * o.hinge;
        const latch = -Math.sign(hingeDir || 1);
        const candidates = [t0 + latch * (o.width / 2 + 6), t0 - latch * (o.width / 2 + 6)];
        const t = candidates.find((x) => x > 4 && x < L - 4);
        if (t !== undefined) out.push(wallDevice(switchKind, e, t, project, { controls }));
      }
    }

    if (room.type === 'bedroom' || room.type === 'hallway') {
      const p = room.type === 'bedroom' ? add(c, { x: 0, y: -36 }) : lerp(c, pointsAlongRoom(room, 1)[0], 0.5);
      out.push({ id: uid('dev'), kind: 'smoke', x: p.x, y: p.y, angle: 0 });
    }
  }

  // At least one smoke alarm per story.
  if (!out.some((d) => d.kind === 'smoke') && level.rooms.length) {
    const r = [...level.rooms].sort((a, b) => areaSqFt(b.points) - areaSqFt(a.points))[0];
    const p = add(labelPoint(r.points), { x: 30, y: 30 });
    out.push({ id: uid('dev'), kind: 'smoke', x: p.x, y: p.y, angle: 0 });
  }

  // Panel
  if (!hasPanelElsewhere && level.rooms.length) {
    const prio = ['garage', 'utility', 'laundry', 'hallway'];
    const room = [...level.rooms].sort((a, b) => (prio.indexOf(a.type) + 1 || 99) - (prio.indexOf(b.type) + 1 || 99))[0];
    const edges = roomEdges(room, level);
    const e = edges.filter((x) => x.exterior).sort((a, b) => dist(b.a, b.b) - dist(a.a, a.b))[0] ?? edges[0];
    const L = dist(e.a, e.b);
    const t = freeT(L * 0.15, L, blockedOnEdge(e, level, 6)) ?? L / 2;
    out.push(wallDevice('panel', e, t, project, { label: 'MP' }));
  }

  level.devices = [...keep, ...out];
}

// ---------------- circuits ----------------

export function autoCircuits(project: Project) {
  const circuits: Circuit[] = [];
  const add = (name: string, breaker: number, voltage: 120 | 240, protection: Circuit['protection']): Circuit => {
    const c: Circuit = { id: uid('ckt'), name, breaker, voltage, protection, color: CIRCUIT_COLORS[circuits.length % CIRCUIT_COLORS.length] };
    circuits.push(c);
    return c;
  };
  const tons = hvacSummary(project).tons;

  let bathCkt: Circuit | null = null;
  let smokeCkt: Circuit | null = null;
  const general: { c: Circuit; va: number; n: number }[] = [];
  const lighting: { c: Circuit; va: number; n: number }[] = [];
  const pool = (list: typeof general, prefix: string, va: number, maxN: number) => {
    let g = list[list.length - 1];
    if (!g || g.va + va > 1440 || g.n >= maxN) {
      g = { c: add(`${prefix} ${list.length + 1}`, 15, 120, 'afci'), va: 0, n: 0 };
      list.push(g);
    }
    g.va += va;
    g.n++;
    return g.c;
  };

  for (const level of project.levels) {
    const roomOf = (d: Device) => {
      const inside = level.rooms.filter((r) => pointInPolygon(d, r.points));
      return inside.sort((a, b) => areaSqFt(a.points) - areaSqFt(b.points))[0];
    };
    const bedroomCkts = new Map<string, { c: Circuit; va: number; n: number }>();
    const kitchenCkts = new Map<string, Circuit[]>();
    const kitchenIdx = new Map<string, number>();
    const roomCkt = new Map<string, Circuit>();
    // walk devices room by room so pooled circuits stay local
    const spatial = [...level.rooms].sort((a, b) => labelPoint(a.points).x - labelPoint(b.points).x);
    const rIdx = (d: Device) => {
      const r = roomOf(d);
      return r ? spatial.indexOf(r) : 1e6;
    };
    const ordered = [...level.devices].sort((a, b) => rIdx(a) - rIdx(b) || a.x + a.y - (b.x + b.y));
    for (const d of ordered) {
      const spec = DEVICES[d.kind];
      d.circuitId = undefined;
      if (spec.isSwitch || d.kind === 'panel' || d.kind === 'supply' || d.kind === 'return' || d.kind === 'thermostat') continue;
      const room = roomOf(d);
      const va = d.watts ?? spec.watts;
      if (d.kind === 'condenser') {
        const br = Math.max(20, Math.ceil((tons * 10) / 5) * 5);
        d.circuitId = add(`A/C condenser (${tons} ton)`, br, 240, 'none').id;
        continue;
      }
      if (d.kind === 'air-handler') {
        d.circuitId = add('Air handler', 20, 240, 'none').id;
        continue;
      }
      if (d.kind === 'outlet-240') {
        const label = d.label || (room ? room.name : '240V');
        const br = va >= 8000 ? 50 : va >= 5000 ? 30 : va >= 3600 ? 20 : 20;
        d.circuitId = add(label, br, 240, 'none').id;
        continue;
      }
      if (d.kind === 'smoke') {
        smokeCkt ??= add('Smoke / CO alarms', 15, 120, 'afci');
        d.circuitId = smokeCkt.id;
        continue;
      }
      if (!room) {
        d.circuitId = pool(general, 'General', va, 10).id;
        continue;
      }
      if (spec.isReceptacle) {
        if (room.type === 'kitchen') {
          let list = kitchenCkts.get(room.id);
          if (!list) {
            list = [add(`${room.name} countertop 1`, 20, 120, 'dual'), add(`${room.name} countertop 2`, 20, 120, 'dual')];
            kitchenCkts.set(room.id, list);
          }
          const i = kitchenIdx.get(room.id) ?? 0;
          kitchenIdx.set(room.id, i + 1);
          d.circuitId = list[i % 2].id;
          continue;
        }
        if (room.type === 'bathroom') {
          bathCkt ??= add('Bathroom receptacles', 20, 120, 'gfci');
          d.circuitId = bathCkt.id;
          continue;
        }
        if (room.type === 'laundry' || room.type === 'garage' || room.type === 'utility' || room.type === 'porch') {
          let c = roomCkt.get(room.id);
          if (!c) {
            c = add(`${room.name} receptacles`, 20, 120, room.type === 'laundry' ? 'dual' : 'gfci');
            roomCkt.set(room.id, c);
          }
          d.circuitId = c.id;
          continue;
        }
      }
      if (room.type === 'bedroom') {
        let g = bedroomCkts.get(room.id);
        if (!g || g.va + va > 1440) {
          const n = g ? g.n + 1 : 1;
          g = { c: add(n > 1 ? `${room.name} (${n})` : room.name, 15, 120, 'afci'), va: 0, n };
          bedroomCkts.set(room.id, g);
        }
        g.va += va;
        d.circuitId = g.c.id;
        continue;
      }
      d.circuitId = spec.isLight ? pool(lighting, 'Lighting', va, 12).id : pool(general, 'Receptacles', va, 10).id;
    }
  }
  // Order: 240V loads first like a typical panel, then the rest.
  circuits.sort((a, b) => b.voltage - a.voltage);
  project.circuits = circuits;
}

// ---------------- HVAC ----------------

export function autoHvac(project: Project) {
  const summary = hvacSummary(project);
  for (const l of project.levels) {
    l.devices = l.devices.filter((d) => DEVICES[d.kind].layer !== 'hvac');
    l.ducts = [];
  }
  const base = project.levels.find((l) => l.rooms.length);
  if (!base) return;

  // Air handler location
  const prio = ['utility', 'laundry', 'closet', 'hallway', 'garage'];
  const ahRoom = [...base.rooms].sort((a, b) => (prio.indexOf(a.type) + 1 || 99) - (prio.indexOf(b.type) + 1 || 99))[0];
  const ahPos = labelPoint(ahRoom.points);
  const ah: Device = { id: uid('dev'), kind: 'air-handler', x: ahPos.x, y: ahPos.y, angle: 0, label: `AHU-1 ${summary.tons} ton`, cfm: summary.totalCfm };
  base.devices.push(ah);

  // Condenser outside the nearest exterior wall
  let best: { p: Vec2; out: Vec2; d: number } | null = null;
  for (const r of base.rooms)
    for (const e of roomEdges(r, base)) {
      if (!e.exterior) continue;
      const c = closestPointOnSegment(ahPos, e.a, e.b);
      if (!best || c.d < best.d) best = { p: c.point, out: e.outward, d: c.d };
    }
  if (best) {
    const p = add(best.p, mul(best.out, project.settings.exteriorWall / 2 + 30));
    base.devices.push({ id: uid('dev'), kind: 'condenser', x: p.x, y: p.y, angle: Math.atan2(best.out.y, best.out.x), label: `CU-1 ${summary.tons} ton` });
  }

  // Thermostat on an interior wall of the hall or living room
  const tRoom =
    base.rooms.find((r) => r.type === 'hallway') ?? base.rooms.find((r) => r.type === 'living' || r.type === 'family') ?? base.rooms[0];
  const tEdge = roomEdges(tRoom, base).filter((e) => !e.exterior).sort((a, b) => dist(b.a, b.b) - dist(a.a, a.b))[0];
  if (tEdge) {
    const L = dist(tEdge.a, tEdge.b);
    const t = freeT(L / 2, L, blockedOnEdge(tEdge, base, 6));
    if (t !== null) base.devices.push(wallDevice('thermostat', tEdge, t, project));
  }

  for (const level of project.levels) {
    const loads = summary.rooms.filter((r) => r.level === level);
    if (!loads.length) continue;
    const supplies: Device[] = [];
    for (const rl of loads) {
      if (!rl.conditioned || rl.cfm < 15) continue;
      if (rl.room.type === 'hallway' && rl.sqft < 80) continue;
      const n = Math.max(1, Math.ceil(rl.cfm / 130));
      const rb = bounds(rl.room.points);
      const longX = rb.maxX - rb.minX >= rb.maxY - rb.minY;
      const shortSide = longX ? rb.maxY - rb.minY : rb.maxX - rb.minX;
      const ext = roomEdges(rl.room, level).filter((e) => e.exterior);
      const c0 = labelPoint(rl.room.points);
      const shiftFor = (sgn: number) => (longX ? { x: 0, y: sgn * shortSide * 0.28 } : { x: sgn * shortSide * 0.28, y: 0 });
      const score = (sgn: number) => Math.min(Infinity, ...ext.map((e) => closestPointOnSegment(add(c0, shiftFor(sgn)), e.a, e.b).d));
      const shift = shiftFor(score(1) <= score(-1) ? 1 : -1);
      for (const p0 of pointsAlongRoom(rl.room, n)) {
        const p = pointInPolygon(add(p0, shift), rl.room.points) ? add(p0, shift) : p0;
        const d: Device = { id: uid('dev'), kind: 'supply', x: p.x, y: p.y, angle: 0, cfm: Math.round(rl.cfm / n) };
        supplies.push(d);
      }
    }
    level.devices.push(...supplies);

    // central return
    const levelCfm = loads.reduce((s, r) => s + r.cfm, 0);
    const rRoom =
      level.rooms.filter((r) => r.type === 'hallway').sort((a, b) => areaSqFt(b.points) - areaSqFt(a.points))[0] ??
      level.rooms.filter((r) => r.type === 'living' || r.type === 'family').sort((a, b) => areaSqFt(b.points) - areaSqFt(a.points))[0] ??
      level.rooms[0];
    let ret: Device | null = null;
    const rEdges = roomEdges(rRoom, level)
      .filter((e) => !e.exterior)
      .sort((a, b) => closestPointOnSegment(ahPos, a.a, a.b).d - closestPointOnSegment(ahPos, b.a, b.b).d);
    for (const e of rEdges) {
      const L = dist(e.a, e.b);
      const t = freeT(closestPointOnSegment(ahPos, e.a, e.b).t * L, L, blockedOnEdge(e, level, 6), 18);
      if (t !== null) {
        ret = wallDevice('return', e, t, project, { cfm: Math.round(levelCfm) });
        break;
      }
    }
    if (!ret) {
      const p = labelPoint(rRoom.points);
      ret = { id: uid('dev'), kind: 'return', x: p.x, y: p.y, angle: 0, cfm: Math.round(levelCfm) };
    }
    level.devices.push(ret);

    // Ducts: a trunk along the long axis through the air handler, with branches.
    if (!supplies.length) continue;
    const b = bounds(supplies.map((s) => s as Vec2).concat([ahPos]));
    const horiz = b.maxX - b.minX >= b.maxY - b.minY;
    const axis = (p: Vec2) => (horiz ? p.x : p.y);
    const at = (a: number): Vec2 => (horiz ? { x: a, y: ahPos.y } : { x: ahPos.x, y: a });
    const ducts: Duct[] = [];
    for (const side of [-1, 1]) {
      const group = supplies.filter((s) => (axis(s) - axis(ahPos)) * side > 0 || (side === 1 && axis(s) === axis(ahPos)));
      group.sort((a, b2) => Math.abs(axis(a) - axis(ahPos)) - Math.abs(axis(b2) - axis(ahPos)));
      let prev = axis(ahPos);
      for (let i = 0; i < group.length; i++) {
        const s = group[i];
        const downstream = group.slice(i).reduce((acc, g) => acc + (g.cfm ?? 0), 0);
        if (Math.abs(axis(s) - prev) > 1) {
          ducts.push({ id: uid('duct'), kind: 'supply', points: [at(prev), at(axis(s))], diameter: ductDiameter(downstream) });
          prev = axis(s);
        }
        const take = at(axis(s));
        if (dist(take, s) > 6) ducts.push({ id: uid('duct'), kind: 'supply', points: [take, { x: s.x, y: s.y }], diameter: ductDiameter(s.cfm ?? 100) });
      }
    }
    // return duct (L-shaped)
    const r = ret as Vec2;
    const trunkD = ductDiameter(supplies.reduce((acc, s) => acc + (s.cfm ?? 0), 0));
    const off = (trunkD + ductDiameter(levelCfm)) / 2 + 6;
    const corner = horiz ? { x: r.x, y: ahPos.y + off } : { x: ahPos.x + off, y: r.y };
    const start = horiz ? { x: ahPos.x, y: ahPos.y + off } : { x: ahPos.x + off, y: ahPos.y };
    ducts.push({ id: uid('duct'), kind: 'return', points: [{ x: r.x, y: r.y }, corner, start], diameter: ductDiameter(levelCfm) });
    level.ducts = ducts;
  }
}
