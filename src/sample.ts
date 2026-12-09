import { autoCircuits, autoElectrical, autoHvac } from './auto';
import { OPENINGS } from './catalog';
import { uid } from './geometry';
import type { Level, OpeningKind, Project, RoomType } from './types';

const FT = 12;

export function emptyProject(): Project {
  const today = new Date().toISOString().slice(0, 10);
  return {
    version: 1,
    info: { name: 'New Residence', address: '', client: '', designer: '', date: today, climateFactor: 15 },
    settings: { exteriorWall: 6, interiorWall: 4.5, gridSize: 12, snap: 6 },
    levels: [newLevel('Main Floor', 0)],
    circuits: [],
  };
}

export function newLevel(name: string, elevation: number, wallHeight = 108): Level {
  return { id: uid('lvl'), name, elevation, wallHeight, rooms: [], walls: [], openings: [], devices: [], ducts: [] };
}

/** A three-bedroom, two-bath ranch with an attached garage. */
export function sampleProject(): Project {
  const p = emptyProject();
  p.info = {
    ...p.info,
    name: 'Maple Ridge Residence',
    address: '1204 Maple Ridge Lane, Springfield',
    client: 'Sample Client',
    designer: 'House Designer 3D',
  };
  const L = p.levels[0];
  const room = (name: string, type: RoomType, x0: number, y0: number, x1: number, y1: number) =>
    L.rooms.push({
      id: uid('room'),
      name,
      type,
      points: [
        { x: x0 * FT, y: y0 * FT },
        { x: x1 * FT, y: y0 * FT },
        { x: x1 * FT, y: y1 * FT },
        { x: x0 * FT, y: y1 * FT },
      ],
    });
  room('Kitchen', 'kitchen', 0, 0, 14, 12);
  room('Dining', 'dining', 14, 0, 26, 12);
  room('Living Room', 'living', 0, 12, 20, 34);
  room('Foyer', 'hallway', 20, 12, 26, 34);
  room('Hall', 'hallway', 26, 12, 58, 16);
  room('Bedroom 2', 'bedroom', 26, 0, 38, 12);
  room('Bath 2', 'bathroom', 38, 0, 46, 12);
  room('Bedroom 3', 'bedroom', 46, 0, 58, 12);
  room('Primary Bedroom', 'bedroom', 26, 16, 42, 34);
  room('Walk-in Closet', 'closet', 42, 16, 50, 24);
  room('Laundry', 'laundry', 50, 16, 58, 24);
  room('Primary Bath', 'bathroom', 42, 24, 58, 34);
  room('Garage', 'garage', -24, 12, 0, 34);

  const H = 0;
  const V = Math.PI / 2;
  const op = (kind: OpeningKind, xft: number, yft: number, angle: number, opts: { w?: number; h?: number; sill?: number; swing?: 1 | -1; hinge?: 1 | -1 } = {}) => {
    const s = OPENINGS[kind];
    L.openings.push({
      id: uid('op'),
      kind,
      x: xft * FT,
      y: yft * FT,
      angle,
      width: opts.w ?? s.width,
      height: opts.h ?? s.height,
      sill: opts.sill ?? s.sill,
      swing: opts.swing ?? 1,
      hinge: opts.hinge ?? 1,
    });
  };
  // doors
  op('door', 23, 34, H, { w: 36, swing: -1 });
  op('opening', 26, 14, V, { w: 36 });
  op('door', 32, 12, H, { swing: -1, hinge: -1 });
  op('door', 42, 12, H, { w: 30, swing: -1 });
  op('door', 50, 12, H, { swing: -1, hinge: -1 });
  op('door', 30, 16, H, { swing: 1 });
  op('door', 54, 16, H, { w: 30, swing: 1 });
  op('door', 42, 20, V, { w: 28, swing: -1 });
  op('door', 42, 29, V, { w: 30, swing: -1 });
  op('opening', 7, 12, H, { w: 60 });
  op('opening', 14, 6, V, { w: 60 });
  op('opening', 20, 24, V, { w: 72 });
  op('door', 0, 16, V, { w: 32, swing: 1 });
  op('garage-door', -12, 34, H, { w: 192 });
  op('sliding-door', 20, 0, H, { w: 72 });
  // windows
  op('window', 6, 34, H, { w: 48, h: 60, sill: 24 });
  op('window', 14, 34, H, { w: 48, h: 60, sill: 24 });
  op('window', 7, 0, H, { w: 36, h: 36, sill: 42 });
  op('window', 32, 0, H, { w: 48, h: 48, sill: 30 });
  op('window', 42, 0, H, { w: 24, h: 36, sill: 48 });
  op('window', 52, 0, H, { w: 48, h: 48, sill: 30 });
  op('window', 58, 6, V, { w: 36, h: 48, sill: 30 });
  op('window', 31, 34, H, { w: 48, h: 48, sill: 30 });
  op('window', 37, 34, H, { w: 48, h: 48, sill: 30 });
  op('window', 50, 34, H, { w: 36, h: 36, sill: 48 });
  op('window', 58, 29, V, { w: 36, h: 36, sill: 48 });
  op('window', 58, 20, V, { w: 24, h: 36, sill: 48 });
  op('window', -24, 23, V, { w: 36, h: 36, sill: 48 });

  autoElectrical(p, L);
  autoHvac(p);
  autoCircuits(p);
  return p;
}
