import { describe, expect, it } from 'vitest';
import { hvacSummary, maxReceptacleGap, panelSchedule, runChecks, serviceCalc } from '../src/analysis';
import { buildSheets, SHEET_SIZES } from '../src/blueprint';
import { levelToDxf } from '../src/dxf';
import { areaSqFt, deriveWalls, fmtFtIn, openingsOnWall, parseFtIn, pointInPolygon } from '../src/geometry';
import { emptyProject, sampleProject } from '../src/sample';
import type { Level, Room } from '../src/types';

const rect = (id: string, x0: number, y0: number, x1: number, y1: number): Room => ({
  id,
  name: id,
  type: 'bedroom',
  points: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
});

describe('units', () => {
  it('formats feet-inches', () => {
    expect(fmtFtIn(150)).toBe(`12'-6"`);
    expect(fmtFtIn(144)).toBe(`12'-0"`);
    expect(fmtFtIn(4.5)).toBe(`0'-4 1/2"`);
    expect(fmtFtIn(143.9)).toBe(`12'-0"`);
  });
  it('parses common notations', () => {
    expect(parseFtIn(`12'6"`)).toBe(150);
    expect(parseFtIn(`12' 6`)).toBe(150);
    expect(parseFtIn(`12'-6 1/2"`)).toBe(150.5);
    expect(parseFtIn(`10'`)).toBe(120);
    expect(parseFtIn('36')).toBe(36);
    expect(parseFtIn('36"')).toBe(36);
    expect(parseFtIn('4 1/2')).toBe(4.5);
    expect(parseFtIn('abc')).toBeNull();
    expect(parseFtIn(fmtFtIn(201.5))).toBe(201.5);
  });
});

describe('derived walls', () => {
  const settings = emptyProject().settings;
  const level = (rooms: Room[]): Level => ({ id: 'l', name: 'L', elevation: 0, wallHeight: 96, rooms, walls: [], openings: [], devices: [], ducts: [] });

  it('a single room yields four exterior walls', () => {
    const walls = deriveWalls(level([rect('a', 0, 0, 120, 96)]), settings);
    expect(walls).toHaveLength(4);
    expect(walls.every((w) => w.exterior && w.thickness === settings.exteriorWall)).toBe(true);
    for (const w of walls) {
      // outward normal points away from the room
      const mid = { x: (w.a.x + w.b.x) / 2 + w.outward!.x * 5, y: (w.a.y + w.b.y) / 2 + w.outward!.y * 5 };
      expect(pointInPolygon(mid, level([rect('a', 0, 0, 120, 96)]).rooms[0].points)).toBe(false);
    }
  });

  it('shared edges collapse into one interior wall', () => {
    const walls = deriveWalls(level([rect('a', 0, 0, 120, 96), rect('b', 120, 0, 240, 96)]), settings);
    const interior = walls.filter((w) => !w.exterior);
    expect(interior).toHaveLength(1);
    expect(interior[0].length).toBe(96);
    expect(interior[0].thickness).toBe(settings.interiorWall);
    // top and bottom exterior runs merge across both rooms
    expect(walls.filter((w) => w.exterior && w.length === 240)).toHaveLength(2);
  });

  it('partially shared edges split into interior and exterior pieces', () => {
    const walls = deriveWalls(level([rect('a', 0, 0, 120, 120), rect('b', 120, 0, 240, 60)]), settings);
    const onX120 = walls.filter((w) => Math.abs(w.a.x - 120) < 1e-6 && Math.abs(w.b.x - 120) < 1e-6);
    expect(onX120.map((w) => [w.exterior, w.length]).sort()).toEqual([
      [false, 60],
      [true, 60],
    ]);
  });

  it('finds openings on a wall', () => {
    const l = level([rect('a', 0, 0, 120, 96)]);
    l.openings.push({ id: 'o', kind: 'door', x: 60, y: 0, angle: 0, width: 32, height: 80, sill: 0, swing: 1, hinge: 1 });
    const walls = deriveWalls(l, settings);
    const top = walls.find((w) => Math.abs(w.a.y) < 1e-6 && Math.abs(w.b.y) < 1e-6)!;
    const ops = openingsOnWall(top, l.openings);
    expect(ops).toHaveLength(1);
    expect(ops[0].t1 - ops[0].t0).toBe(32);
  });
});

describe('sample project', () => {
  const p = sampleProject();
  const L = p.levels[0];

  it('has a sensible floor area', () => {
    const total = L.rooms.filter((r) => r.type !== 'garage').reduce((s, r) => s + areaSqFt(r.points), 0);
    expect(total).toBeGreaterThan(1800);
    expect(total).toBeLessThan(2100);
  });

  it('auto electrical satisfies the receptacle spacing rule in habitable rooms', () => {
    for (const r of L.rooms.filter((r) => ['bedroom', 'living', 'dining'].includes(r.type))) expect(maxReceptacleGap(r, L)).toBeLessThanOrEqual(144);
  });

  it('assigns every powered device to a circuit with no overloaded breakers', () => {
    const sched = panelSchedule(p);
    expect(sched.rows.length).toBeGreaterThan(8);
    expect(sched.rows.every((r) => r.pct <= 0.8)).toBe(true);
    const unassigned = L.devices.filter((d) => ['outlet', 'outlet-gfci', 'light-ceiling', 'light-recessed', 'fan', 'smoke'].includes(d.kind) && !d.circuitId);
    expect(unassigned).toHaveLength(0);
  });

  it('sizes HVAC and electrical service', () => {
    const hv = hvacSummary(p);
    expect(hv.tons).toBeGreaterThanOrEqual(2.5);
    expect(hv.tons).toBeLessThanOrEqual(5);
    const supplied = hv.rooms.filter((r) => r.conditioned && r.room.type !== 'hallway').every((r) => r.supplies > 0);
    expect(supplied).toBe(true);
    expect([100, 125, 150, 200]).toContain(serviceCalc(p).service);
  });

  it('passes the code checks without errors', () => {
    const errors = runChecks(p).filter((i) => i.severity === 'error');
    expect(errors.map((e) => e.message)).toEqual([]);
  });

  it('builds a complete blueprint set', () => {
    const settings = p.settings;
    const sheets = buildSheets(p, SHEET_SIZES[0], (l) => deriveWalls(l, settings));
    expect(sheets.map((s) => s.number)).toEqual(['G-001', 'A-101', 'E-101', 'M-101']);
    for (const s of sheets) {
      expect(s.svg.startsWith('<svg')).toBe(true);
      expect(s.svg).not.toContain('NaN');
      expect(s.svg).not.toContain('undefined');
    }
    expect(sheets[1].svg).toContain('PRIMARY BEDROOM');
    expect(sheets[2].svg).toContain('Panel Schedule'.toUpperCase());
  });

  it('writes a DXF file', () => {
    const dxf = levelToDxf(p, L, deriveWalls(L, p.settings));
    expect(dxf).toContain('SECTION');
    expect(dxf).toContain('A-WALL-EXT');
    expect(dxf).toContain('E-POWR');
    expect(dxf.trim().endsWith('EOF')).toBe(true);
    expect(dxf).not.toContain('NaN');
  });
});
