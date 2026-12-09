// AutoCAD R12 ASCII DXF writer. Units are inches; the plan's y-down
// coordinates are flipped to DXF's y-up.
import { buildPrims, type DxfLayer, type Prim } from './drawing';
import type { WallSeg } from './geometry';
import type { Level, Project } from './types';
import { sweep } from './render';

const LAYERS: Record<DxfLayer, number> = {
  'A-WALL': 7,
  'A-WALL-EXT': 7,
  'A-DOOR': 2,
  'A-GLAZ': 4,
  'A-AREA': 8,
  'A-ANNO': 7,
  'A-DIMS': 3,
  'E-POWR': 1,
  'E-LITE': 1,
  'E-WIRE': 1,
  'E-ANNO': 1,
  'M-HVAC': 5,
  'M-DUCT': 5,
  'M-ANNO': 5,
};

const num = (n: number) => (Math.round(n * 10000) / 10000).toString();

export function primsToDxf(prims: Prim[]): string {
  const o: string[] = [];
  const g = (code: number, val: string | number) => o.push(String(code), typeof val === 'number' ? num(val) : val);
  // header: inches
  g(0, 'SECTION');
  g(2, 'HEADER');
  g(9, '$ACADVER');
  g(1, 'AC1009');
  g(9, '$INSUNITS');
  g(70, '1');
  g(0, 'ENDSEC');
  // layer table
  g(0, 'SECTION');
  g(2, 'TABLES');
  g(0, 'TABLE');
  g(2, 'LTYPE');
  g(70, '1');
  g(0, 'LTYPE');
  g(2, 'CONTINUOUS');
  g(70, '0');
  g(3, 'Solid line');
  g(72, '65');
  g(73, '0');
  g(40, 0);
  g(0, 'ENDTAB');
  g(0, 'TABLE');
  g(2, 'LAYER');
  g(70, String(Object.keys(LAYERS).length));
  for (const [name, color] of Object.entries(LAYERS)) {
    g(0, 'LAYER');
    g(2, name);
    g(70, '0');
    g(62, String(color));
    g(6, 'CONTINUOUS');
  }
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');

  g(0, 'SECTION');
  g(2, 'ENTITIES');
  const line = (layer: string, x1: number, y1: number, x2: number, y2: number) => {
    g(0, 'LINE');
    g(8, layer);
    g(10, x1);
    g(20, -y1);
    g(30, 0);
    g(11, x2);
    g(21, -y2);
    g(31, 0);
  };
  for (const p of prims) {
    switch (p.t) {
      case 'line':
        line(p.layer, p.a.x, p.a.y, p.b.x, p.b.y);
        break;
      case 'poly': {
        if (p.layer === 'A-AREA' || p.worldWidth) break; // fills and duct bodies have outline lines elsewhere
        const n = p.pts.length;
        for (let i = 0; i + 1 < n; i++) line(p.layer, p.pts[i].x, p.pts[i].y, p.pts[i + 1].x, p.pts[i + 1].y);
        if (p.closed && n > 2) line(p.layer, p.pts[n - 1].x, p.pts[n - 1].y, p.pts[0].x, p.pts[0].y);
        break;
      }
      case 'circle':
        g(0, 'CIRCLE');
        g(8, p.layer);
        g(10, p.c.x);
        g(20, -p.c.y);
        g(30, 0);
        g(40, p.r);
        break;
      case 'arc': {
        // flip y: angle a -> -a; DXF arcs run counter-clockwise start->end
        const d = sweep(p.a0, p.a1);
        let s = -p.a0;
        let e = -(p.a0 + d);
        if (-d < 0) [s, e] = [e, s];
        g(0, 'ARC');
        g(8, p.layer);
        g(10, p.c.x);
        g(20, -p.c.y);
        g(30, 0);
        g(40, p.r);
        g(50, (s * 180) / Math.PI);
        g(51, (e * 180) / Math.PI);
        break;
      }
      case 'text': {
        g(0, 'TEXT');
        g(8, p.layer);
        g(10, p.p.x);
        g(20, -p.p.y);
        g(30, 0);
        g(40, p.h * 0.72);
        g(1, p.text.replace(/Ø/g, '%%c'));
        if (p.angle) g(50, -p.angle);
        if (p.anchor && p.anchor !== 'start') {
          g(72, p.anchor === 'middle' ? '1' : '2');
          g(11, p.p.x);
          g(21, -p.p.y);
          g(31, 0);
        }
        break;
      }
    }
  }
  g(0, 'ENDSEC');
  g(0, 'EOF');
  return o.join('\n');
}

export function levelToDxf(project: Project, level: Level, walls: WallSeg[]): string {
  const prims = buildPrims(project, level, walls, {
    architecture: true,
    electrical: true,
    hvac: true,
    dimensions: true,
    roomFill: false,
    wiring: true,
  });
  return primsToDxf(prims);
}
