import { CONDITIONED, DEVICES, GFCI_ROOMS, ROOM_TYPES } from './catalog';
import {
  add,
  areaSqFt,
  closestPointOnSegment,
  dist,
  mul,
  norm,
  perp,
  pointInPolygon,
  pointInRoom,
  sub,
} from './geometry';
import type { Circuit, Device, Level, Project, Room, Selection } from './types';

// ---------------- electrical ----------------

export function deviceLoad(d: Device, project?: Project): number {
  if (d.watts !== undefined) return d.watts;
  if (d.kind === 'condenser' && project) return Math.round(hvacSummary(project).tons * 1200);
  return DEVICES[d.kind].watts;
}

export function allDevices(project: Project): { d: Device; level: Level }[] {
  return project.levels.flatMap((level) => level.devices.map((d) => ({ d, level })));
}

export function circuitLoad(project: Project, c: Circuit): number {
  return allDevices(project)
    .filter(({ d }) => d.circuitId === c.id)
    .reduce((s, { d }) => s + deviceLoad(d, project), 0);
}

export interface PanelRow {
  circuit: Circuit;
  slots: number[];
  load: number;
  devices: number;
  pct: number;
}

export function panelSchedule(project: Project): { rows: PanelRow[]; spaces: number } {
  const used = new Set<number>();
  const rows: PanelRow[] = [];
  for (const c of project.circuits) {
    let slots: number[];
    if (c.voltage === 240) {
      let n = 1;
      while (used.has(n) || used.has(n + 2)) n++;
      slots = [n, n + 2];
    } else {
      let n = 1;
      while (used.has(n)) n++;
      slots = [n];
    }
    slots.forEach((s) => used.add(s));
    const load = circuitLoad(project, c);
    const devices = allDevices(project).filter(({ d }) => d.circuitId === c.id).length;
    rows.push({ circuit: c, slots, load, devices, pct: load / (c.breaker * c.voltage) });
  }
  const max = Math.max(0, ...used);
  const spaces = Math.max(20, Math.ceil(max / 10) * 10);
  return { rows, spaces };
}

export interface ServiceCalc {
  conditionedSqFt: number;
  general: number;
  fixed: number;
  hvac: number;
  demand: number;
  amps: number;
  service: number;
}

/** NEC 220.82 optional method for dwelling units (simplified). */
export function serviceCalc(project: Project): ServiceCalc {
  let sqft = 0;
  let kitchens = 0;
  let laundries = 0;
  for (const l of project.levels)
    for (const r of l.rooms) {
      if (r.type !== 'garage' && r.type !== 'porch') sqft += areaSqFt(r.points);
      if (r.type === 'kitchen') kitchens++;
      if (r.type === 'laundry') laundries++;
    }
  let fixed = 0;
  let hvac = 0;
  for (const { d } of allDevices(project)) {
    if (d.kind === 'outlet-240' || d.kind === 'exhaust-fan') fixed += deviceLoad(d, project);
    if (d.kind === 'condenser' || d.kind === 'air-handler') hvac += deviceLoad(d, project);
  }
  const general = sqft * 3 + 1500 * Math.max(2, kitchens * 2) + 1500 * Math.max(1, laundries);
  const other = general + fixed;
  const demand = Math.min(other, 10000) + Math.max(0, other - 10000) * 0.4 + hvac;
  const amps = demand / 240;
  const service = [100, 125, 150, 200, 225, 320, 400].find((s) => s >= amps * 1.0) ?? 400;
  return { conditionedSqFt: sqft, general, fixed, hvac, demand, amps, service };
}

// ---------------- HVAC ----------------

export interface RoomEdgeInfo {
  a: { x: number; y: number };
  b: { x: number; y: number };
  exterior: boolean;
  outward: { x: number; y: number };
}

export function roomEdges(room: Room, level: Level): RoomEdgeInfo[] {
  const out: RoomEdgeInfo[] = [];
  for (let i = 0; i < room.points.length; i++) {
    const a = room.points[i];
    const b = room.points[(i + 1) % room.points.length];
    const n = perp(norm(sub(b, a)));
    const mid = mul(add(a, b), 0.5);
    const p1 = add(mid, mul(n, 3));
    const outward = pointInPolygon(p1, room.points) ? mul(n, -1) : n;
    const outside = add(mid, mul(outward, 3));
    const exterior = !level.rooms.some((r) => r !== room && pointInPolygon(outside, r.points));
    out.push({ a, b, exterior, outward });
  }
  return out;
}

export interface RoomLoad {
  room: Room;
  level: Level;
  sqft: number;
  btu: number;
  cfm: number;
  supplyCfm: number;
  supplies: number;
  conditioned: boolean;
}

export interface HvacSummary {
  rooms: RoomLoad[];
  totalBtu: number;
  tons: number;
  totalCfm: number;
}

function roomGlazingSqFt(room: Room, level: Level) {
  let a = 0;
  for (const o of level.openings) {
    if (o.kind !== 'window' && o.kind !== 'sliding-door') continue;
    for (let i = 0; i < room.points.length; i++) {
      const c = closestPointOnSegment(o, room.points[i], room.points[(i + 1) % room.points.length]);
      if (c.d < 4) {
        a += (o.width * o.height) / 144;
        break;
      }
    }
  }
  return a;
}

export function hvacSummary(project: Project): HvacSummary {
  const rooms: RoomLoad[] = [];
  let totalBtu = 0;
  for (const level of project.levels) {
    for (const room of level.rooms) {
      const sqft = areaSqFt(room.points);
      const conditioned = CONDITIONED.includes(room.type);
      let btu = 0;
      if (conditioned) {
        const extFt = roomEdges(room, level)
          .filter((e) => e.exterior)
          .reduce((s, e) => s + dist(e.a, e.b) / 12, 0);
        const wallFt2 = extFt * (level.wallHeight / 12);
        const glass = roomGlazingSqFt(room, level);
        btu = sqft * project.info.climateFactor + Math.max(0, wallFt2 - glass) * 1.2 + glass * 25 + ROOM_TYPES[room.type].gain;
      }
      totalBtu += btu;
      const supplies = level.devices.filter((d) => d.kind === 'supply' && pointInPolygon(d, room.points));
      rooms.push({
        room,
        level,
        sqft,
        btu,
        cfm: 0,
        supplies: supplies.length,
        supplyCfm: supplies.reduce((s, d) => s + (d.cfm ?? 0), 0),
        conditioned,
      });
    }
  }
  const tons = Math.max(1.5, Math.ceil((totalBtu / 12000) * 2) / 2);
  const totalCfm = tons * 400;
  for (const r of rooms) r.cfm = totalBtu > 0 ? (r.btu / totalBtu) * totalCfm : 0;
  return { rooms, totalBtu, tons, totalCfm };
}

/** Round duct size for a given airflow (approx. 0.08 in.wc/100ft friction rate). */
export function ductDiameter(cfm: number): number {
  const table: [number, number][] = [
    [60, 5],
    [110, 6],
    [160, 7],
    [230, 8],
    [320, 9],
    [420, 10],
    [650, 12],
    [950, 14],
    [1300, 16],
    [1700, 18],
    [2200, 20],
  ];
  return (table.find(([c]) => cfm <= c) ?? [0, 22])[1];
}

// ---------------- code checks ----------------

export interface Issue {
  severity: 'error' | 'warn' | 'info';
  category: 'Architecture' | 'Electrical' | 'HVAC';
  message: string;
  levelId: string;
  sel?: Selection;
}

const DOORS = ['door', 'double-door', 'sliding-door', 'garage-door', 'opening'];

export function roomOpenings(room: Room, level: Level) {
  return level.openings.filter((o) => {
    for (let i = 0; i < room.points.length; i++) {
      if (closestPointOnSegment(o, room.points[i], room.points[(i + 1) % room.points.length]).d < 4) return true;
    }
    return false;
  });
}

/** Perimeter coordinate of a point lying near a room edge, or null. */
function perimeterPos(room: Room, p: { x: number; y: number }, tol: number): number | null {
  let s = 0;
  for (let i = 0; i < room.points.length; i++) {
    const a = room.points[i];
    const b = room.points[(i + 1) % room.points.length];
    const c = closestPointOnSegment(p, a, b);
    const L = dist(a, b);
    if (c.d < tol) return s + c.t * L;
    s += L;
  }
  return null;
}

function perimeter(room: Room) {
  let s = 0;
  for (let i = 0; i < room.points.length; i++) s += dist(room.points[i], room.points[(i + 1) % room.points.length]);
  return s;
}

/** Largest stretch of wall (excluding doorways) with no receptacle: NEC 210.52(A) wants <= 12 ft. */
export function maxReceptacleGap(room: Room, level: Level): number {
  const P = perimeter(room);
  const recs = level.devices
    .filter((d) => DEVICES[d.kind].isReceptacle && d.kind !== 'outlet-240' && pointInPolygon(d, room.points))
    .map((d) => perimeterPos(room, d, 10))
    .filter((x): x is number => x !== null)
    .sort((a, b) => a - b);
  const doors = roomOpenings(room, level)
    .filter((o) => DOORS.includes(o.kind))
    .map((o) => ({ s: perimeterPos(room, o, 4) ?? 0, w: o.width }));
  const doorWidthBetween = (s0: number, s1: number) =>
    doors.reduce((acc, d) => {
      const s = d.s < s0 ? d.s + P : d.s;
      return s > s0 && s < s1 ? acc + d.w : acc;
    }, 0);
  if (!recs.length) return P - doors.reduce((a, d) => a + d.w, 0);
  let maxGap = 0;
  for (let i = 0; i < recs.length; i++) {
    const s0 = recs[i];
    const s1 = i + 1 < recs.length ? recs[i + 1] : recs[0] + P;
    maxGap = Math.max(maxGap, s1 - s0 - doorWidthBetween(s0, s1));
  }
  return maxGap;
}

export function runChecks(project: Project): Issue[] {
  const issues: Issue[] = [];
  const hvac = hvacSummary(project);
  const devs = allDevices(project);
  if (!project.levels.some((l) => l.rooms.length)) {
    issues.push({ severity: 'info', category: 'Architecture', message: 'Start by drawing rooms with the Room tool.', levelId: project.levels[0].id });
    return issues;
  }
  for (const level of project.levels) {
    const R = (room: Room): Selection => ({ type: 'room', id: room.id });
    if (level.wallHeight < 84)
      issues.push({ severity: 'error', category: 'Architecture', message: `${level.name}: ceiling height below 7'-0" (IRC R305).`, levelId: level.id });
    for (const room of level.rooms) {
      const spec = ROOM_TYPES[room.type];
      const sqft = areaSqFt(room.points);
      const ops = roomOpenings(room, level);
      const name = room.name;
      if (room.type !== 'porch' && !ops.some((o) => DOORS.includes(o.kind)))
        issues.push({ severity: 'warn', category: 'Architecture', message: `${name} has no door or opening.`, levelId: level.id, sel: R(room) });
      if (room.type === 'bedroom') {
        if (!ops.some((o) => o.kind === 'window' && o.sill <= 44 && o.width * o.height >= 5.7 * 144 * 0.75))
          issues.push({ severity: 'error', category: 'Architecture', message: `${name} needs an egress window (sill <= 44", ~5.7 sq ft clear opening).`, levelId: level.id, sel: R(room) });
        if (sqft < 70) issues.push({ severity: 'warn', category: 'Architecture', message: `${name} is under 70 sq ft (IRC R304).`, levelId: level.id, sel: R(room) });
        if (!level.devices.some((d) => d.kind === 'smoke' && pointInPolygon(d, room.points)))
          issues.push({ severity: 'error', category: 'Electrical', message: `${name} needs a smoke alarm (IRC R314).`, levelId: level.id, sel: R(room) });
      }
      if (spec.habitable && room.type !== 'kitchen' && sqft >= 30 && !ops.some((o) => o.kind === 'window' || o.kind === 'sliding-door'))
        issues.push({ severity: 'warn', category: 'Architecture', message: `${name} has no natural light (windows).`, levelId: level.id, sel: R(room) });

      // electrical
      const inRoom = (d: Device) => pointInRoom(d, level.rooms) === room;
      const roomDevs = level.devices.filter(inRoom);
      const lights = roomDevs.filter((d) => DEVICES[d.kind].isLight);
      if (room.type !== 'closet' && room.type !== 'porch' && sqft > 20) {
        if (!lights.length)
          issues.push({ severity: 'warn', category: 'Electrical', message: `${name} has no light fixture (NEC 210.70).`, levelId: level.id, sel: R(room) });
        else if (!level.devices.some((s) => DEVICES[s.kind].isSwitch && s.controls?.some((c) => lights.some((l) => l.id === c))))
          issues.push({ severity: 'warn', category: 'Electrical', message: `Lights in ${name} are not controlled by a switch.`, levelId: level.id, sel: R(room) });
      }
      if (GFCI_ROOMS.includes(room.type)) {
        for (const d of roomDevs.filter((d) => d.kind === 'outlet'))
          issues.push({ severity: 'error', category: 'Electrical', message: `Receptacle in ${name} must be GFCI protected (NEC 210.8).`, levelId: level.id, sel: { type: 'device', id: d.id } });
      }
      if (room.type === 'bathroom') {
        if (!roomDevs.some((d) => DEVICES[d.kind].isReceptacle))
          issues.push({ severity: 'error', category: 'Electrical', message: `${name} needs a receptacle near the basin (NEC 210.52(D)).`, levelId: level.id, sel: R(room) });
        if (!roomDevs.some((d) => d.kind === 'exhaust-fan') && !ops.some((o) => o.kind === 'window'))
          issues.push({ severity: 'warn', category: 'HVAC', message: `${name} needs an exhaust fan or operable window (IRC R303.3).`, levelId: level.id, sel: R(room) });
      }
      if ((spec.habitable || room.type === 'hallway') && room.type !== 'kitchen') {
        const gap = maxReceptacleGap(room, level);
        const needs = room.type === 'hallway' ? perimeter(room) / 2 >= 120 && !roomDevs.some((d) => DEVICES[d.kind].isReceptacle) : gap > 144;
        if (needs)
          issues.push({
            severity: 'warn',
            category: 'Electrical',
            message:
              room.type === 'hallway'
                ? `${name}: hallways 10 ft or longer need a receptacle (NEC 210.52(H)).`
                : `${name}: ${Math.round(gap / 12)} ft of wall without a receptacle; max 12 ft (NEC 210.52(A)).`,
            levelId: level.id,
            sel: R(room),
          });
      }
      if (room.type === 'kitchen' && roomDevs.filter((d) => DEVICES[d.kind].isReceptacle && d.kind !== 'outlet-240').length < 2)
        issues.push({ severity: 'error', category: 'Electrical', message: `${name} needs at least two countertop receptacle circuits (NEC 210.11(C)(1)).`, levelId: level.id, sel: R(room) });

      // hvac
      const rl = hvac.rooms.find((r) => r.room === room);
      if (rl && rl.conditioned && room.type !== 'hallway' && room.type !== 'laundry' && rl.supplies === 0 && sqft > 30)
        issues.push({ severity: 'warn', category: 'HVAC', message: `${name} has no supply register (needs ~${Math.round(rl.cfm)} CFM).`, levelId: level.id, sel: R(room) });
    }
    for (const d of level.devices) {
      const spec = DEVICES[d.kind];
      if (spec.layer === 'electrical' && d.kind !== 'panel' && !d.circuitId && (spec.watts > 0 || spec.isSwitch === undefined))
        if (!spec.isSwitch)
          issues.push({ severity: 'warn', category: 'Electrical', message: `${spec.name} is not assigned to a circuit.`, levelId: level.id, sel: { type: 'device', id: d.id } });
      if ((d.kind === 'condenser' || d.kind === 'air-handler') && !d.circuitId)
        issues.push({ severity: 'warn', category: 'Electrical', message: `${spec.name} needs a dedicated circuit.`, levelId: level.id, sel: { type: 'device', id: d.id } });
    }
  }
  const lvl0 = project.levels[0].id;
  if (!devs.some(({ d }) => d.kind === 'panel'))
    issues.push({ severity: 'error', category: 'Electrical', message: 'No electrical panel placed.', levelId: lvl0 });
  for (const row of panelSchedule(project).rows) {
    if (row.pct > 0.8)
      issues.push({
        severity: 'error',
        category: 'Electrical',
        message: `Circuit "${row.circuit.name}" is at ${Math.round(row.pct * 100)}% of its ${row.circuit.breaker}A breaker (80% max continuous).`,
        levelId: lvl0,
      });
  }
  if (hvac.totalBtu > 0) {
    if (!devs.some(({ d }) => d.kind === 'air-handler'))
      issues.push({ severity: 'warn', category: 'HVAC', message: `No air handler placed (estimated load ${hvac.tons} tons).`, levelId: lvl0 });
    if (!devs.some(({ d }) => d.kind === 'condenser'))
      issues.push({ severity: 'warn', category: 'HVAC', message: 'No outdoor condenser placed.', levelId: lvl0 });
    if (!devs.some(({ d }) => d.kind === 'thermostat'))
      issues.push({ severity: 'warn', category: 'HVAC', message: 'No thermostat placed.', levelId: lvl0 });
    if (!devs.some(({ d }) => d.kind === 'return'))
      issues.push({ severity: 'warn', category: 'HVAC', message: 'No return air grille placed.', levelId: lvl0 });
  }
  return issues;
}

