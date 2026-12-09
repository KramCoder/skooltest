import { deriveWalls, type WallSeg } from './geometry';
import type { Layer, Level, Project, Selection } from './types';

export type Tool =
  | 'select'
  | 'pan'
  | 'room-rect'
  | 'room-poly'
  | 'wall'
  | 'measure'
  | 'duct-supply'
  | 'duct-return'
  | 'wire'
  | `opening:${string}`
  | `device:${string}`;

export type ViewMode = 'split' | 'plan' | '3d';

type Listener = (reason: ChangeReason) => void;
export type ChangeReason = 'project' | 'selection' | 'tool' | 'view' | 'level';

const STORAGE_KEY = 'house-designer:project';

export class Store {
  project: Project;
  activeLevelId: string;
  selection: Selection | null = null;
  tool: Tool = 'select';
  view: ViewMode = 'split';
  layers: Record<Layer, boolean> = { architecture: true, electrical: true, wiring: false, hvac: true, dimensions: true };
  /** In 3D: show all levels or only the active one. */
  showAllLevels = true;

  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private listeners: Listener[] = [];
  private wallCache = new Map<string, { key: string; walls: WallSeg[] }>();
  private saveTimer: number | undefined;

  constructor(project: Project) {
    this.project = project;
    this.activeLevelId = project.levels[0].id;
  }

  get level(): Level {
    return this.project.levels.find((l) => l.id === this.activeLevelId) ?? this.project.levels[0];
  }

  wallsOf(level: Level): WallSeg[] {
    const key = JSON.stringify([level.rooms, level.walls, this.project.settings.exteriorWall, this.project.settings.interiorWall]);
    const c = this.wallCache.get(level.id);
    if (c && c.key === key) return c.walls;
    const walls = deriveWalls(level, this.project.settings);
    this.wallCache.set(level.id, { key, walls });
    return walls;
  }

  subscribe(fn: Listener) {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  emit(reason: ChangeReason) {
    for (const l of this.listeners) l(reason);
  }

  /** Snapshot for undo, apply mutation, notify. */
  mutate(fn: (p: Project) => void) {
    this.checkpoint();
    fn(this.project);
    this.changed();
  }

  /** Record an undo point without notifying (used at the start of drags). */
  checkpoint() {
    this.undoStack.push(JSON.stringify(this.project));
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  changed() {
    this.emit('project');
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.save(), 400);
  }

  undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push(JSON.stringify(this.project));
    this.restore(s);
  }

  redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(JSON.stringify(this.project));
    this.restore(s);
  }

  private restore(s: string) {
    this.project = JSON.parse(s);
    if (!this.project.levels.some((l) => l.id === this.activeLevelId)) this.activeLevelId = this.project.levels[0].id;
    this.selection = null;
    this.changed();
    this.emit('selection');
  }

  load(project: Project, keepHistory = true) {
    if (keepHistory) this.checkpoint();
    else {
      this.undoStack = [];
      this.redoStack = [];
    }
    this.project = project;
    this.activeLevelId = project.levels[0].id;
    this.selection = null;
    this.changed();
    this.emit('level');
    this.emit('selection');
  }

  select(sel: Selection | null) {
    this.selection = sel;
    this.emit('selection');
  }

  setTool(t: Tool) {
    this.tool = t;
    this.emit('tool');
  }

  setLevel(id: string) {
    this.activeLevelId = id;
    this.selection = null;
    this.emit('level');
    this.emit('selection');
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.project));
    } catch {
      /* storage full or unavailable */
    }
  }

  static loadSaved(): Project | null {
    try {
      const s = localStorage.getItem(STORAGE_KEY);
      if (!s) return null;
      const p = JSON.parse(s) as Project;
      return p && p.version === 1 && Array.isArray(p.levels) && p.levels.length ? p : null;
    } catch {
      return null;
    }
  }

  /** Find an entity on the active level. */
  find(sel: Selection | null) {
    if (!sel) return null;
    const l = this.level;
    switch (sel.type) {
      case 'room':
        return l.rooms.find((r) => r.id === sel.id) ?? null;
      case 'wall':
        return l.walls.find((r) => r.id === sel.id) ?? null;
      case 'opening':
        return l.openings.find((r) => r.id === sel.id) ?? null;
      case 'device':
        return l.devices.find((r) => r.id === sel.id) ?? null;
      case 'duct':
        return l.ducts.find((r) => r.id === sel.id) ?? null;
    }
  }

  deleteSelection() {
    const sel = this.selection;
    if (!sel) return;
    this.mutate(() => {
      const l = this.level;
      if (sel.vertex !== undefined && (sel.type === 'room' || sel.type === 'duct')) {
        const e = this.find(sel) as { points: unknown[] } | null;
        const min = sel.type === 'room' ? 3 : 2;
        if (e && e.points.length > min) {
          e.points.splice(sel.vertex, 1);
          return;
        }
      }
      const key = (sel.type + 's') as 'rooms' | 'walls' | 'openings' | 'devices' | 'ducts';
      (l[key] as { id: string }[]).splice(
        (l[key] as { id: string }[]).findIndex((e) => e.id === sel.id),
        1,
      );
      if (sel.type === 'device') for (const d of l.devices) if (d.controls) d.controls = d.controls.filter((c) => c !== sel.id);
    });
    this.select(null);
  }
}
