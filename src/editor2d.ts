import { DEVICES, OPENINGS, ROOM_TYPES } from './catalog';
import { buildPrims, type Prim } from './drawing';
import {
  add,
  closestPointOnSegment,
  cross,
  dist,
  fmtFtIn,
  fromAngle,
  levelBounds,
  mul,
  nearestWall,
  perp,
  pointInPolygon,
  polygonArea,
  snapValue,
  sub,
  uid,
  type WallHit,
} from './geometry';
import { drawPrimsCanvas, toScreen, type CanvasView } from './render';
import type { Store } from './store';
import type { Device, DeviceKind, Duct, OpeningKind, Room, RoomType, Selection, Vec2 } from './types';

type Drag =
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'move'; sel: Selection; start: Vec2; orig: string; moved: boolean; attached: { id: string; x: number; y: number }[] }
  | { kind: 'vertex'; sel: Selection; index: number; moved: boolean }
  | { kind: 'rect'; start: Vec2 }
  | { kind: 'measure'; start: Vec2 };

export class Editor2D {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  view: CanvasView = { scale: 1, ox: 0, oy: 0 };
  newRoomType: RoomType = 'bedroom';
  private store: Store;
  private prims: Prim[] = [];
  private ghost: Room[] = [];
  private mouse: Vec2 = { x: 0, y: 0 };
  private mouseScreen: Vec2 = { x: 0, y: 0 };
  private hoverSnap: Vec2 | null = null;
  private drag: Drag | null = null;
  private path: Vec2[] = [];
  private wireSource: string | null = null;
  private measureEnd: Vec2 | null = null;
  private raf = 0;
  private fitted = false;
  private spaceDown = false;
  onStatus: (s: string) => void = () => {};
  onPick: (sel: Selection | null) => void = () => {};

  constructor(canvas: HTMLCanvasElement, store: Store) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.store = store;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    store.subscribe((r) => {
      if (r === 'project' || r === 'level' || r === 'view') this.rebuild();
      if (r === 'tool') {
        this.path = [];
        this.wireSource = null;
        this.measureEnd = null;
        this.canvas.style.cursor = store.tool === 'select' ? 'default' : store.tool === 'pan' ? 'grab' : 'crosshair';
        this.status();
      }
      this.requestDraw();
    });
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('dblclick', (e) => this.onDbl(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isTyping()) this.spaceDown = true;
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceDown = false;
    });
    this.rebuild();
    this.resize();
  }

  resize() {
    const p = this.canvas.parentElement!;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = p.clientWidth * dpr;
    this.canvas.height = p.clientHeight * dpr;
    this.canvas.style.width = `${p.clientWidth}px`;
    this.canvas.style.height = `${p.clientHeight}px`;
    if (!this.fitted && p.clientWidth > 50) {
      this.fit();
      this.fitted = true;
    }
    this.requestDraw();
  }

  fit() {
    const b = levelBounds(this.store.level) ?? { minX: 0, minY: 0, maxX: 480, maxY: 360 };
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || 600;
    const pad = 60;
    const s = Math.min((w - pad * 2) / Math.max(120, b.maxX - b.minX + 160), (h - pad * 2) / Math.max(120, b.maxY - b.minY + 160));
    this.view.scale = Math.max(0.05, Math.min(20, s));
    this.view.ox = w / 2 - ((b.minX + b.maxX) / 2) * this.view.scale;
    this.view.oy = h / 2 - ((b.minY + b.maxY) / 2) * this.view.scale;
    this.requestDraw();
  }

  zoom(f: number, at?: Vec2) {
    const c = at ?? { x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2 };
    const ns = Math.max(0.05, Math.min(20, this.view.scale * f));
    const k = ns / this.view.scale;
    this.view.ox = c.x - (c.x - this.view.ox) * k;
    this.view.oy = c.y - (c.y - this.view.oy) * k;
    this.view.scale = ns;
    this.requestDraw();
  }

  rebuild() {
    const s = this.store;
    const L = s.layers;
    this.prims = buildPrims(s.project, s.level, s.wallsOf(s.level), {
      architecture: L.architecture,
      electrical: L.electrical,
      hvac: L.hvac,
      dimensions: L.dimensions,
      roomFill: true,
      wiring: L.wiring,
      circuitColors: true,
    });
    const idx = s.project.levels.indexOf(s.level);
    this.ghost = idx > 0 ? s.project.levels[idx - 1].rooms : [];
    this.requestDraw();
  }

  requestDraw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  // ---------- coordinates & snapping ----------

  private toWorld(e: { clientX: number; clientY: number }): Vec2 {
    const r = this.canvas.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    this.mouseScreen = { x: sx, y: sy };
    return { x: (sx - this.view.ox) / this.view.scale, y: (sy - this.view.oy) / this.view.scale };
  }

  private px(n: number) {
    return n / this.view.scale;
  }

  private snap(p: Vec2, ortho?: Vec2 | null, shift = false): Vec2 {
    const tol = this.px(10);
    const level = this.store.level;
    let best: Vec2 | null = null;
    let bd = tol;
    for (const r of level.rooms)
      for (const q of r.points) {
        const d = dist(p, q);
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
    for (const w of level.walls)
      for (const q of [w.a, w.b]) {
        const d = dist(p, q);
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
    if (best) {
      this.hoverSnap = best;
      return { ...best };
    }
    this.hoverSnap = null;
    const step = this.store.project.settings.snap;
    let s = { x: snapValue(p.x, step), y: snapValue(p.y, step) };
    if (ortho && shift) {
      if (Math.abs(s.x - ortho.x) > Math.abs(s.y - ortho.y)) s = { x: s.x, y: ortho.y };
      else s = { x: ortho.x, y: s.y };
    }
    return s;
  }

  private wallHit(p: Vec2): WallHit | null {
    return nearestWall(p, this.store.wallsOf(this.store.level), Math.max(24, this.px(18)));
  }

  // ---------- hit testing ----------

  hitTest(p: Vec2): Selection | null {
    const level = this.store.level;
    const L = this.store.layers;
    const tol = Math.max(this.px(7), 3);
    const sel = this.store.selection;
    // vertex handles of the selected room/duct
    if (sel && (sel.type === 'room' || sel.type === 'duct')) {
      const e = this.store.find(sel) as Room | Duct | null;
      if (e) {
        const i = e.points.findIndex((q) => dist(q, p) < this.px(8));
        if (i >= 0) return { type: sel.type, id: sel.id, vertex: i };
      }
    }
    for (const d of [...level.devices].reverse()) {
      const spec = DEVICES[d.kind];
      if ((spec.layer === 'electrical' && !L.electrical) || (spec.layer === 'hvac' && !L.hvac)) continue;
      const r = d.kind === 'condenser' ? 16 : d.kind === 'air-handler' ? 15 : d.kind === 'panel' ? 12 : d.kind === 'return' ? 12 : 8;
      const c = spec.mount === 'wall' ? add(d, mul(fromAngle(d.angle), 4)) : d;
      if (dist(c, p) < r + tol) return { type: 'device', id: d.id };
    }
    if (L.architecture)
      for (const o of level.openings) {
        const dir = fromAngle(o.angle);
        const a = add(o, mul(dir, -o.width / 2));
        const b = add(o, mul(dir, o.width / 2));
        if (closestPointOnSegment(p, a, b).d < 6 + tol) return { type: 'opening', id: o.id };
      }
    if (L.hvac)
      for (const d of level.ducts)
        for (let i = 0; i + 1 < d.points.length; i++)
          if (closestPointOnSegment(p, d.points[i], d.points[i + 1]).d < d.diameter / 2 + tol) return { type: 'duct', id: d.id };
    for (const w of level.walls) if (closestPointOnSegment(p, w.a, w.b).d < w.thickness / 2 + tol) return { type: 'wall', id: w.id };
    if (L.architecture) {
      const rooms = level.rooms.filter((r) => pointInPolygon(p, r.points)).sort((a, b) => Math.abs(polygonArea(a.points)) - Math.abs(polygonArea(b.points)));
      if (rooms.length) return { type: 'room', id: rooms[0].id };
    }
    return null;
  }

  // ---------- events ----------

  private onDown(e: PointerEvent) {
    this.canvas.setPointerCapture(e.pointerId);
    const p = this.toWorld(e);
    this.mouse = p;
    const tool = this.store.tool;
    if (e.button === 1 || e.button === 2 || tool === 'pan' || this.spaceDown) {
      this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: this.view.ox, oy: this.view.oy };
      return;
    }
    if (tool === 'select') {
      const hit = this.hitTest(p);
      this.store.select(hit);
      this.onPick(hit);
      if (hit) {
        if (hit.vertex !== undefined) this.drag = { kind: 'vertex', sel: hit, index: hit.vertex, moved: false };
        else this.drag = { kind: 'move', sel: hit, start: this.snap(p), orig: JSON.stringify(this.store.find(hit)), moved: false, attached: this.attachedTo(hit) };
      } else this.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: this.view.ox, oy: this.view.oy };
      return;
    }
    const sp = this.snap(p, this.path[this.path.length - 1], e.shiftKey);
    if (tool === 'room-rect') {
      this.drag = { kind: 'rect', start: sp };
      return;
    }
    if (tool === 'measure') {
      this.drag = { kind: 'measure', start: sp };
      this.measureEnd = sp;
      return;
    }
    if (tool === 'room-poly' || tool === 'wall' || tool === 'duct-supply' || tool === 'duct-return') {
      if (tool === 'room-poly' && this.path.length >= 3 && dist(sp, this.path[0]) < this.px(10)) {
        this.finishPath();
        return;
      }
      if (this.path.length && dist(sp, this.path[this.path.length - 1]) < 0.5) return;
      if (tool === 'wall' && this.path.length === 1) {
        const a = this.path[0];
        this.store.mutate(() => this.store.level.walls.push({ id: uid('wall'), a, b: sp, thickness: this.store.project.settings.interiorWall }));
        this.path = [sp];
        return;
      }
      this.path.push(sp);
      this.requestDraw();
      return;
    }
    if (tool.startsWith('opening:')) {
      this.placeOpening(tool.slice(8) as OpeningKind, p);
      return;
    }
    if (tool.startsWith('device:')) {
      this.placeDevice(tool.slice(7) as DeviceKind, p);
      return;
    }
    if (tool === 'wire') {
      const hit = this.hitTest(p);
      const dev = hit?.type === 'device' ? this.store.level.devices.find((d) => d.id === hit.id) : undefined;
      if (!dev) {
        this.wireSource = null;
      } else if (DEVICES[dev.kind].isSwitch) {
        this.wireSource = dev.id;
        this.store.select({ type: 'device', id: dev.id });
      } else if (this.wireSource && DEVICES[dev.kind].isLight) {
        const src = this.wireSource;
        this.store.mutate(() => {
          const s = this.store.level.devices.find((d) => d.id === src)!;
          s.controls = s.controls ?? [];
          const i = s.controls.indexOf(dev.id);
          if (i >= 0) s.controls.splice(i, 1);
          else s.controls.push(dev.id);
        });
      }
      this.status();
      this.requestDraw();
    }
  }

  private onMove(e: PointerEvent) {
    const p = this.toWorld(e);
    this.mouse = p;
    const d = this.drag;
    if (d?.kind === 'pan') {
      this.view.ox = d.ox + (e.clientX - d.sx);
      this.view.oy = d.oy + (e.clientY - d.sy);
    } else if (d?.kind === 'move') {
      const sp = this.snap(p);
      const delta = sub(sp, d.start);
      if (!d.moved && Math.hypot(delta.x, delta.y) < 0.5) return this.requestDraw();
      if (!d.moved) {
        this.store.checkpoint();
        d.moved = true;
      }
      this.applyMove(d.sel, JSON.parse(d.orig), delta, p);
      for (const a of d.attached) {
        const ent = this.store.level.devices.find((x) => x.id === a.id) ?? this.store.level.openings.find((x) => x.id === a.id);
        if (ent) {
          ent.x = a.x + delta.x;
          ent.y = a.y + delta.y;
        }
      }
      this.store.changed();
    } else if (d?.kind === 'vertex') {
      const e2 = this.store.find(d.sel) as Room | Duct | null;
      if (e2) {
        const prev = e2.points[(d.index - 1 + e2.points.length) % e2.points.length];
        const sp = this.snap(p, prev, e.shiftKey);
        if (!d.moved) {
          this.store.checkpoint();
          d.moved = true;
        }
        e2.points[d.index] = sp;
        this.store.changed();
      }
    } else if (d?.kind === 'measure') {
      this.measureEnd = this.snap(p, d.start, e.shiftKey);
    } else {
      this.snap(p, this.path[this.path.length - 1], e.shiftKey);
    }
    this.status();
    this.requestDraw();
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (d?.kind === 'rect') {
      const p = this.snap(this.toWorld(e));
      const w = Math.abs(p.x - d.start.x);
      const h = Math.abs(p.y - d.start.y);
      if (w >= 24 && h >= 24) {
        const x0 = Math.min(p.x, d.start.x);
        const y0 = Math.min(p.y, d.start.y);
        this.addRoom([
          { x: x0, y: y0 },
          { x: x0 + w, y: y0 },
          { x: x0 + w, y: y0 + h },
          { x: x0, y: y0 + h },
        ]);
      }
    }
    if (d?.kind === 'move' && d.moved && d.sel.type === 'opening') this.store.changed();
    this.requestDraw();
  }

  private onDbl(e: MouseEvent) {
    const t = this.store.tool;
    if (t === 'room-poly' || t === 'duct-supply' || t === 'duct-return' || t === 'wall') {
      e.preventDefault();
      this.finishPath();
    }
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    this.toWorld(e);
    if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) this.zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), this.mouseScreen);
    else {
      this.view.ox -= e.deltaX;
      this.requestDraw();
    }
  }

  /** Keyboard entry point from main. Returns true if handled. */
  key(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      if (this.path.length || this.wireSource) {
        this.path = [];
        this.wireSource = null;
      } else if (this.store.tool !== 'select') this.store.setTool('select');
      else this.store.select(null);
      this.requestDraw();
      return true;
    }
    if (e.key === 'Enter') {
      this.finishPath();
      return true;
    }
    if (e.key === 'Backspace' && this.path.length) {
      this.path.pop();
      this.requestDraw();
      return true;
    }
    return false;
  }

  finishPath() {
    const t = this.store.tool;
    const pts = this.path;
    this.path = [];
    if (t === 'room-poly' && pts.length >= 3) this.addRoom(pts);
    if ((t === 'duct-supply' || t === 'duct-return') && pts.length >= 2) {
      const kind = t === 'duct-supply' ? 'supply' : 'return';
      const duct: Duct = { id: uid('duct'), kind, points: pts, diameter: kind === 'supply' ? 8 : 14 };
      this.store.mutate(() => this.store.level.ducts.push(duct));
      this.store.select({ type: 'duct', id: duct.id });
    }
    this.requestDraw();
  }

  private addRoom(points: Vec2[]) {
    const type = this.newRoomType;
    const base = ROOM_TYPES[type].name;
    const count = this.store.level.rooms.filter((r) => r.type === type).length;
    const room: Room = { id: uid('room'), name: count ? `${base} ${count + 1}` : base, type, points };
    this.store.mutate(() => this.store.level.rooms.push(room));
    this.store.select({ type: 'room', id: room.id });
  }

  private applyMove(sel: Selection, orig: any, delta: Vec2, raw: Vec2) {
    const level = this.store.level;
    if (sel.type === 'room') {
      const r = level.rooms.find((x) => x.id === sel.id)!;
      r.points = (orig as Room).points.map((q) => add(q, delta));
    } else if (sel.type === 'duct') {
      const d = level.ducts.find((x) => x.id === sel.id)!;
      d.points = (orig as Duct).points.map((q) => add(q, delta));
    } else if (sel.type === 'wall') {
      const w = level.walls.find((x) => x.id === sel.id)!;
      w.a = add(orig.a, delta);
      w.b = add(orig.b, delta);
    } else if (sel.type === 'opening') {
      const o = level.openings.find((x) => x.id === sel.id)!;
      const hit = this.wallHit(raw);
      if (hit) {
        const t = snapValue(hit.t, 1);
        const p = add(hit.wall.a, mul(hit.wall.dir, t));
        o.x = p.x;
        o.y = p.y;
        o.angle = Math.atan2(hit.wall.dir.y, hit.wall.dir.x);
      }
    } else if (sel.type === 'device') {
      const d = level.devices.find((x) => x.id === sel.id)!;
      const spec = DEVICES[d.kind];
      if (spec.mount === 'wall') {
        const placed = this.wallPlacement(raw);
        if (placed) {
          d.x = placed.p.x;
          d.y = placed.p.y;
          d.angle = placed.angle;
          return;
        }
      }
      d.x = orig.x + delta.x;
      d.y = orig.y + delta.y;
    }
  }

  /** Devices and openings that travel with a room when it is moved. */
  private attachedTo(sel: Selection): { id: string; x: number; y: number }[] {
    if (sel.type !== 'room') return [];
    const room = this.store.level.rooms.find((r) => r.id === sel.id);
    if (!room) return [];
    const onEdge = (p: Vec2, tol: number) =>
      room.points.some((q, i) => closestPointOnSegment(p, q, room.points[(i + 1) % room.points.length]).d < tol);
    const level = this.store.level;
    const shared = (p: Vec2) => level.rooms.some((r) => r !== room && r.points.some((q, i) => closestPointOnSegment(p, q, r.points[(i + 1) % r.points.length]).d < 4));
    return [
      ...level.devices.filter((d) => pointInPolygon(d, room.points) || (onEdge(d, 10) && !shared(d))),
      ...level.openings.filter((o) => onEdge(o, 4) && !shared(o)),
    ].map((e) => ({ id: e.id, x: e.x, y: e.y }));
  }

  private wallPlacement(p: Vec2): { p: Vec2; angle: number } | null {
    const hit = this.wallHit(p);
    if (!hit) return null;
    const n = perp(hit.wall.dir);
    const side = Math.sign(cross(hit.wall.dir, sub(p, hit.point))) || 1;
    const normal = mul(n, side);
    const t = snapValue(hit.t, 1);
    const base = add(hit.wall.a, mul(hit.wall.dir, t));
    return { p: add(base, mul(normal, hit.wall.thickness / 2 + 1)), angle: Math.atan2(normal.y, normal.x) };
  }

  private placeOpening(kind: OpeningKind, p: Vec2) {
    const hit = this.wallHit(p);
    if (!hit) {
      this.onStatus('Openings must be placed on a wall — hover over a wall.');
      return;
    }
    const spec = OPENINGS[kind];
    const t = Math.max(spec.width / 2, Math.min(hit.wall.length - spec.width / 2, snapValue(hit.t, 1)));
    const c = add(hit.wall.a, mul(hit.wall.dir, t));
    const side = cross(hit.wall.dir, sub(p, hit.point)) >= 0 ? 1 : -1;
    const o = {
      id: uid('op'),
      kind,
      x: c.x,
      y: c.y,
      angle: Math.atan2(hit.wall.dir.y, hit.wall.dir.x),
      width: Math.min(spec.width, hit.wall.length),
      height: spec.height,
      sill: spec.sill,
      swing: side as 1 | -1,
      hinge: 1 as const,
    };
    this.store.mutate(() => this.store.level.openings.push(o));
    this.store.select({ type: 'opening', id: o.id });
  }

  private placeDevice(kind: DeviceKind, p: Vec2) {
    const spec = DEVICES[kind];
    let pos = this.snap(p);
    let angle = 0;
    if (spec.mount === 'wall') {
      const w = this.wallPlacement(p);
      if (w) {
        pos = w.p;
        angle = w.angle;
      }
    }
    const d: Device = { id: uid('dev'), kind, x: pos.x, y: pos.y, angle };
    if (kind === 'panel') d.label = 'MP';
    this.store.mutate(() => this.store.level.devices.push(d));
    this.store.select({ type: 'device', id: d.id });
  }

  // ---------- status ----------

  private status() {
    const t = this.store.tool;
    const hints: Record<string, string> = {
      select: 'Click to select · drag to move · drag vertex handles to reshape · Del deletes · Space+drag or right-drag pans',
      pan: 'Drag to pan the plan',
      'room-rect': 'Drag a rectangle to create a room',
      'room-poly': 'Click corners · click the first point, double-click or Enter to close · Shift = orthogonal',
      wall: 'Click to start, click to place each wall · Esc to finish',
      measure: 'Drag to measure',
      'duct-supply': 'Click to route the duct · double-click or Enter to finish',
      'duct-return': 'Click to route the duct · double-click or Enter to finish',
      wire: this.wireSource ? 'Click lights to toggle control by this switch · Esc to finish' : 'Click a switch, then click the lights it controls',
    };
    const hint = hints[t] ?? (t.startsWith('opening:') ? 'Click on a wall to place · side of the click sets the swing' : 'Click to place · wall devices snap to the nearest wall');
    let extra = '';
    if (this.drag?.kind === 'rect') {
      const p = this.snap(this.mouse);
      extra = ` · ${fmtFtIn(Math.abs(p.x - this.drag.start.x))} × ${fmtFtIn(Math.abs(p.y - this.drag.start.y))}`;
    }
    if (this.path.length) extra = ` · segment ${fmtFtIn(dist(this.path[this.path.length - 1], this.snap(this.mouse)))}`;
    this.onStatus(`X ${fmtFtIn(this.mouse.x)}  Y ${fmtFtIn(this.mouse.y)}${extra}  —  ${hint}`);
  }

  // ---------- drawing ----------

  draw() {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const W = this.canvas.width / dpr;
    const H = this.canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#f7f8fa';
    ctx.fillRect(0, 0, W, H);
    this.drawGrid(W, H);

    const v = this.view;
    // level below as a reference
    if (this.ghost.length) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#a8b0bb';
      ctx.lineWidth = 1;
      for (const r of this.ghost) {
        ctx.beginPath();
        r.points.forEach((q, i) => {
          const s = toScreen(v, q);
          i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y);
        });
        ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();
    }

    drawPrimsCanvas(ctx, this.prims, v);
    this.drawSelection();
    this.drawPreview();
  }

  private drawGrid(W: number, H: number) {
    const ctx = this.ctx;
    const v = this.view;
    const g = this.store.project.settings.gridSize;
    let step = g;
    while (step * v.scale < 10) step *= 2;
    const major = step * 5;
    const x0 = Math.floor(-v.ox / v.scale / step) * step;
    const y0 = Math.floor(-v.oy / v.scale / step) * step;
    ctx.lineWidth = 1;
    for (let x = x0; x * v.scale + v.ox < W; x += step) {
      const sx = Math.round(x * v.scale + v.ox) + 0.5;
      ctx.strokeStyle = Math.abs(x % major) < 0.01 ? '#dde1e7' : '#eceef2';
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, H);
      ctx.stroke();
    }
    for (let y = y0; y * v.scale + v.oy < H; y += step) {
      const sy = Math.round(y * v.scale + v.oy) + 0.5;
      ctx.strokeStyle = Math.abs(y % major) < 0.01 ? '#dde1e7' : '#eceef2';
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(W, sy);
      ctx.stroke();
    }
  }

  private drawSelection() {
    const ctx = this.ctx;
    const v = this.view;
    const sel = this.store.selection;
    const level = this.store.level;
    const ACC = '#2563eb';
    ctx.save();
    if (sel) {
      ctx.strokeStyle = ACC;
      ctx.fillStyle = ACC;
      ctx.lineWidth = 2;
      if (sel.type === 'room' || sel.type === 'duct') {
        const e = this.store.find(sel) as Room | Duct | null;
        if (e) {
          ctx.beginPath();
          e.points.forEach((q, i) => {
            const s = toScreen(v, q);
            i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y);
          });
          if (sel.type === 'room') {
            ctx.closePath();
            ctx.fillStyle = 'rgba(37,99,235,0.08)';
            ctx.fill();
          }
          ctx.stroke();
          e.points.forEach((q, i) => {
            const s = toScreen(v, q);
            ctx.fillStyle = i === sel.vertex ? ACC : '#fff';
            ctx.beginPath();
            ctx.rect(s.x - 4.5, s.y - 4.5, 9, 9);
            ctx.fill();
            ctx.stroke();
          });
          if (sel.type === 'room') {
            // edge lengths
            ctx.font = '11px system-ui, sans-serif';
            ctx.fillStyle = ACC;
            ctx.textAlign = 'center';
            e.points.forEach((q, i) => {
              const r = e.points[(i + 1) % e.points.length];
              const m = toScreen(v, mul(add(q, r), 0.5));
              ctx.fillText(fmtFtIn(dist(q, r)), m.x, m.y - 6);
            });
          }
        }
      } else if (sel.type === 'device') {
        const d = level.devices.find((x) => x.id === sel.id);
        if (d) {
          const s = toScreen(v, d);
          ctx.beginPath();
          ctx.arc(s.x, s.y, Math.max(10, 12 * v.scale), 0, Math.PI * 2);
          ctx.stroke();
          // show controlled lights for switches
          for (const id of d.controls ?? []) {
            const t = level.devices.find((x) => x.id === id);
            if (!t) continue;
            const ts = toScreen(v, t);
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.arc(ts.x, ts.y, Math.max(8, 9 * v.scale), 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      } else if (sel.type === 'opening') {
        const o = level.openings.find((x) => x.id === sel.id);
        if (o) {
          const d = fromAngle(o.angle);
          const a = toScreen(v, add(o, mul(d, -o.width / 2)));
          const b = toScreen(v, add(o, mul(d, o.width / 2)));
          ctx.lineWidth = 5;
          ctx.globalAlpha = 0.6;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      } else if (sel.type === 'wall') {
        const w = level.walls.find((x) => x.id === sel.id);
        if (w) {
          const a = toScreen(v, w.a);
          const b = toScreen(v, w.b);
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }
    if (this.wireSource) {
      const d = level.devices.find((x) => x.id === this.wireSource);
      if (d) {
        const s = toScreen(v, d);
        const m = toScreen(v, this.mouse);
        ctx.strokeStyle = '#b4232a';
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(m.x, m.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawPreview() {
    const ctx = this.ctx;
    const v = this.view;
    const tool = this.store.tool;
    const m = this.snap(this.mouse, this.path[this.path.length - 1], false);
    ctx.save();
    ctx.strokeStyle = '#2563eb';
    ctx.fillStyle = 'rgba(37,99,235,0.1)';
    ctx.lineWidth = 1.5;
    if (this.hoverSnap && tool !== 'select') {
      const s = toScreen(v, this.hoverSnap);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (this.drag?.kind === 'rect') {
      const a = toScreen(v, this.drag.start);
      const b = toScreen(v, m);
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      this.label(`${fmtFtIn(Math.abs(m.x - this.drag.start.x))} × ${fmtFtIn(Math.abs(m.y - this.drag.start.y))}`, b);
    }
    if (this.path.length) {
      ctx.beginPath();
      const pts = [...this.path, m];
      pts.forEach((q, i) => {
        const s = toScreen(v, q);
        i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y);
      });
      if (tool === 'room-poly') ctx.fill();
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const q of this.path) {
        const s = toScreen(v, q);
        ctx.fillStyle = '#fff';
        ctx.fillRect(s.x - 3, s.y - 3, 6, 6);
        ctx.strokeRect(s.x - 3, s.y - 3, 6, 6);
      }
      this.label(fmtFtIn(dist(this.path[this.path.length - 1], m)), toScreen(v, m));
    }
    if (tool === 'measure' && this.drag?.kind === 'measure' && this.measureEnd) {
      const a = toScreen(v, this.drag.start);
      const b = toScreen(v, this.measureEnd);
      ctx.strokeStyle = '#d97706';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      this.label(fmtFtIn(dist(this.drag.start, this.measureEnd)), b);
    }
    if (tool.startsWith('opening:')) {
      const hit = this.wallHit(this.mouse);
      if (hit) {
        const spec = OPENINGS[tool.slice(8) as OpeningKind];
        const a = toScreen(v, add(hit.point, mul(hit.wall.dir, -spec.width / 2)));
        const b = toScreen(v, add(hit.point, mul(hit.wall.dir, spec.width / 2)));
        ctx.lineWidth = Math.max(4, hit.wall.thickness * v.scale);
        ctx.strokeStyle = 'rgba(37,99,235,0.55)';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    if (tool.startsWith('device:')) {
      const kind = tool.slice(7) as DeviceKind;
      let p = m;
      if (DEVICES[kind].mount === 'wall') p = this.wallPlacement(this.mouse)?.p ?? m;
      const s = toScreen(v, p);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  private label(text: string, at: Vec2) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '600 12px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = '#1e293b';
    ctx.globalAlpha = 0.9;
    ctx.fillRect(at.x + 12, at.y + 10, w, 20);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    ctx.fillText(text, at.x + 17, at.y + 24);
    ctx.restore();
  }
}

export function isTyping() {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a as HTMLElement).isContentEditable);
}
