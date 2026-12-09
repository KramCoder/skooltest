import { hvacSummary, panelSchedule, runChecks, serviceCalc, type Issue } from './analysis';
import { autoCircuits, autoElectrical, autoHvac } from './auto';
import { CIRCUIT_COLORS, DEVICES, OPENINGS, ROOM_TYPES } from './catalog';
import { circuitNumberMap } from './drawing';
import { areaSqFt, dist, fmtFtIn, parseFtIn, uid } from './geometry';
import { newLevel } from './sample';
import type { Store, Tool } from './store';
import type { Circuit, Device, Duct, Opening, Room, RoomType, Wall } from './types';

// ---------- tiny DOM helper ----------

type Attrs = Record<string, string | number | boolean | ((e: any) => void) | undefined>;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string | null | false | undefined)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else if (k === 'checked') (el as HTMLInputElement).checked = !!v;
    else if (k === 'html') el.innerHTML = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c !== null && c !== false && c !== undefined) el.append(c);
  return el;
}

function field(label: string, input: HTMLElement, hint?: string) {
  return h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);
}

function lengthInput(value: number, onSet: (v: number) => void, min = 0) {
  const inp = h('input', { type: 'text', value: fmtFtIn(value), spellcheck: 'false' });
  inp.addEventListener('change', () => {
    const v = parseFtIn(inp.value);
    if (v === null || v < min) {
      inp.classList.add('bad');
      return;
    }
    inp.classList.remove('bad');
    onSet(v);
  });
  return inp;
}

function numInput(value: number, onSet: (v: number) => void, step = 1) {
  const inp = h('input', { type: 'number', value, step });
  inp.addEventListener('change', () => {
    const v = parseFloat(inp.value);
    if (!isNaN(v)) onSet(v);
  });
  return inp;
}

function textInput(value: string, onSet: (v: string) => void) {
  const inp = h('input', { type: 'text', value });
  inp.addEventListener('change', () => onSet(inp.value));
  return inp;
}

function select<T extends string>(value: T, options: [T, string][], onSet: (v: T) => void) {
  const s = h('select', {}, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  s.value = value;
  s.addEventListener('change', () => onSet(s.value as T));
  return s;
}

// ---------- tool palette ----------

interface ToolDef {
  tool: Tool;
  label: string;
  key?: string;
  icon: string;
}

const ic = (path: string) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;

export const TOOL_GROUPS: { title: string; tools: ToolDef[] }[] = [
  {
    title: 'Draw',
    tools: [
      { tool: 'select', label: 'Select', key: 'v', icon: ic('<path d="M5 3l13 8-6 1.5L9 19z"/>') },
      { tool: 'pan', label: 'Pan', key: 'h', icon: ic('<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>') },
      { tool: 'room-rect', label: 'Room', key: 'r', icon: ic('<rect x="4" y="5" width="16" height="14"/><path d="M4 5l3 3M20 19l-3-3"/>') },
      { tool: 'room-poly', label: 'Shape room', key: 'p', icon: ic('<path d="M4 6h9v5h7v9H4z"/>') },
      { tool: 'wall', label: 'Wall', key: 'w', icon: ic('<path d="M3 17h18M3 13h18"/><path d="M6 13v4M12 13v4M18 13v4"/>') },
      { tool: 'measure', label: 'Measure', key: 'm', icon: ic('<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>') },
    ],
  },
  {
    title: 'Doors & Windows',
    tools: [
      { tool: 'opening:door', label: 'Door', key: 'd', icon: ic('<path d="M4 20h16M6 20V6M6 6a14 14 0 0 1 14 14"/>') },
      { tool: 'opening:double-door', label: 'Double door', icon: ic('<path d="M3 20h18M4 20v-8M20 20v-8M4 12a8 8 0 0 1 8 8M20 12a8 8 0 0 0-8 8"/>') },
      { tool: 'opening:sliding-door', label: 'Slider', icon: ic('<path d="M3 10h11M10 14h11M3 7v10M21 7v10"/>') },
      { tool: 'opening:garage-door', label: 'Garage door', icon: ic('<path d="M3 21V9l9-5 9 5v12"/><path d="M6 21v-9h12v9M6 15h12M6 18h12"/>') },
      { tool: 'opening:window', label: 'Window', key: 'n', icon: ic('<rect x="3" y="9" width="18" height="6"/><path d="M3 12h18"/>') },
      { tool: 'opening:opening', label: 'Opening', icon: ic('<path d="M3 12h5M16 12h5M8 9v6M16 9v6" /><path d="M8 12h8" stroke-dasharray="2 2"/>') },
    ],
  },
  {
    title: 'Electrical',
    tools: [
      { tool: 'device:outlet', label: 'Outlet', key: 'o', icon: ic('<circle cx="12" cy="12" r="5"/><path d="M10 5v14M14 5v14"/>') },
      { tool: 'device:outlet-gfci', label: 'GFCI', icon: ic('<circle cx="12" cy="10" r="4"/><path d="M10 4v12M14 4v12"/><path d="M8 21h8"/>') },
      { tool: 'device:outlet-240', label: '240V', icon: ic('<circle cx="12" cy="12" r="6"/><path d="M9 15l3-6 3 6z"/>') },
      { tool: 'device:switch', label: 'Switch', key: 's', icon: '<b class="glyph">S</b>' },
      { tool: 'device:switch-3way', label: '3-way', icon: '<b class="glyph">S3</b>' },
      { tool: 'device:light-ceiling', label: 'Ceiling light', key: 'l', icon: ic('<circle cx="12" cy="12" r="7"/><path d="M7 7l10 10M17 7L7 17"/>') },
      { tool: 'device:light-recessed', label: 'Recessed', icon: ic('<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>') },
      { tool: 'device:light-wall', label: 'Sconce', icon: ic('<path d="M6 12a6 6 0 0 1 12 0M12 12v6M8 18h8"/>') },
      { tool: 'device:fan', label: 'Fan', icon: ic('<circle cx="12" cy="12" r="2"/><path d="M12 10c-1-4 3-7 4-4M14 12c4-1 7 3 4 4M12 14c1 4-3 7-4 4M10 12c-4 1-7-3-4-4"/>') },
      { tool: 'device:exhaust-fan', label: 'Exhaust', icon: ic('<rect x="4" y="4" width="16" height="16"/><circle cx="12" cy="12" r="5"/>') },
      { tool: 'device:smoke', label: 'Smoke/CO', icon: '<b class="glyph">SD</b>' },
      { tool: 'device:panel', label: 'Panel', icon: ic('<rect x="6" y="3" width="12" height="18"/><path d="M9 7h6M9 10h6M9 13h6M9 16h6"/>') },
      { tool: 'wire', label: 'Switch leg', key: 'k', icon: ic('<path d="M4 18c4-12 12-12 16 0" stroke-dasharray="3 2"/><circle cx="4" cy="18" r="2"/><circle cx="20" cy="18" r="2"/>') },
    ],
  },
  {
    title: 'HVAC',
    tools: [
      { tool: 'device:supply', label: 'Supply', icon: ic('<rect x="4" y="7" width="16" height="10"/><path d="M4 7l16 10M20 7L4 17"/>') },
      { tool: 'device:return', label: 'Return', icon: ic('<rect x="3" y="8" width="18" height="8"/><path d="M6 8l3 8M10 8l3 8M14 8l3 8"/>') },
      { tool: 'device:thermostat', label: 'Thermostat', icon: '<b class="glyph">T</b>' },
      { tool: 'device:air-handler', label: 'Air handler', icon: ic('<rect x="5" y="3" width="14" height="18"/><path d="M5 3l14 18"/>') },
      { tool: 'device:condenser', label: 'Condenser', icon: ic('<rect x="3" y="3" width="18" height="18"/><circle cx="12" cy="12" r="6"/>') },
      { tool: 'duct-supply', label: 'Supply duct', icon: ic('<path d="M3 9h12v6H3M15 9v-6h6v12" />') },
      { tool: 'duct-return', label: 'Return duct', icon: ic('<path d="M3 9h12v6H3M15 9v-6h6v12" stroke-dasharray="3 2"/>') },
    ],
  },
];

export function buildPalette(el: HTMLElement, store: Store) {
  const buttons = new Map<Tool, HTMLButtonElement>();
  for (const g of TOOL_GROUPS) {
    el.append(h('div', { class: 'pal-title' }, g.title));
    const grid = h('div', { class: 'pal-grid' });
    for (const t of g.tools) {
      const b = h('button', { class: 'tool', title: `${t.label}${t.key ? ` (${t.key.toUpperCase()})` : ''}`, onclick: () => store.setTool(t.tool) });
      b.innerHTML = `${t.icon}<span>${t.label}</span>`;
      buttons.set(t.tool, b);
      grid.append(b);
    }
    el.append(grid);
  }
  const sync = () => buttons.forEach((b, t) => b.classList.toggle('active', store.tool === t));
  store.subscribe((r) => r === 'tool' && sync());
  sync();
}

export function toolForKey(key: string): Tool | undefined {
  for (const g of TOOL_GROUPS) for (const t of g.tools) if (t.key === key.toLowerCase()) return t.tool;
  return undefined;
}

// ---------- right panel ----------

type Tab = 'props' | 'elec' | 'hvac' | 'checks';

export class SidePanel {
  tab: Tab = 'props';
  private body: HTMLElement;
  private tabs: Map<Tab, HTMLButtonElement> = new Map();
  private store: Store;
  private timer: number | undefined;
  getNewRoomType: () => RoomType = () => 'bedroom';
  setNewRoomType: (t: RoomType) => void = () => {};
  onIssue: (i: Issue) => void = () => {};

  constructor(el: HTMLElement, store: Store) {
    this.store = store;
    const bar = h('div', { class: 'tabs' });
    for (const [id, label] of [
      ['props', 'Properties'],
      ['elec', 'Electrical'],
      ['hvac', 'HVAC'],
      ['checks', 'Checks'],
    ] as [Tab, string][]) {
      const b = h('button', { class: 'tab', onclick: () => this.show(id) }, label);
      this.tabs.set(id, b);
      bar.append(b);
    }
    this.body = h('div', { class: 'panel-body' });
    el.append(bar, this.body);
    store.subscribe((r) => {
      if (r === 'tool') return;
      // avoid rebuilding forms while the user types
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.render(), r === 'selection' ? 0 : 150);
    });
    this.show('props');
  }

  show(tab: Tab) {
    this.tab = tab;
    this.tabs.forEach((b, t) => b.classList.toggle('active', t === tab));
    this.render();
  }

  render() {
    const active = document.activeElement;
    if (active && this.body.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'SELECT')) return;
    const issues = runChecks(this.store.project);
    const errs = issues.filter((i) => i.severity === 'error').length;
    const warns = issues.filter((i) => i.severity === 'warn').length;
    const cb = this.tabs.get('checks')!;
    cb.innerHTML = `Checks ${errs ? `<em class="badge err">${errs}</em>` : ''}${warns ? `<em class="badge warn">${warns}</em>` : ''}`;
    this.body.replaceChildren();
    if (this.tab === 'props') this.renderProps();
    else if (this.tab === 'elec') this.renderElectrical();
    else if (this.tab === 'hvac') this.renderHvac();
    else this.renderChecks(issues);
  }

  private section(title: string, ...kids: (Node | null | false)[]) {
    this.body.append(h('section', {}, h('h3', {}, title), ...kids));
  }

  // ----- properties -----
  private renderProps() {
    const s = this.store;
    const sel = s.selection;
    const ent = s.find(sel);
    if (!sel || !ent) return this.renderLevelProps();
    const m = (fn: () => void) => s.mutate(fn);
    const del = h('button', { class: 'btn danger', onclick: () => s.deleteSelection() }, sel.vertex !== undefined ? 'Delete vertex' : 'Delete');
    if (sel.type === 'room') {
      const r = ent as Room;
      let per = 0;
      r.points.forEach((p, i) => (per += dist(p, r.points[(i + 1) % r.points.length])));
      this.section(
        'Room',
        field('Name', textInput(r.name, (v) => m(() => (r.name = v)))),
        field('Type', select(r.type, Object.entries(ROOM_TYPES).map(([k, v]) => [k as RoomType, v.name]), (v) => m(() => (r.type = v)))),
        h('div', { class: 'stats' }, stat('Area', `${areaSqFt(r.points).toFixed(1)} SF`), stat('Perimeter', fmtFtIn(per)), stat('Corners', `${r.points.length}`)),
        h('p', { class: 'hint' }, 'Drag the room to move it with its doors and devices. Drag the square handles to reshape; select a handle and press Delete to remove a corner.'),
        h('div', { class: 'row' }, del),
      );
    } else if (sel.type === 'opening') {
      const o = ent as Opening;
      this.section(
        OPENINGS[o.kind].name,
        field('Type', select(o.kind, Object.values(OPENINGS).map((x) => [x.kind, x.name]), (v) => m(() => (o.kind = v)))),
        field('Width', lengthInput(o.width, (v) => m(() => (o.width = v)), 6)),
        field('Height', lengthInput(o.height, (v) => m(() => (o.height = v)), 6)),
        field('Sill height', lengthInput(o.sill, (v) => m(() => (o.sill = v)))),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn', onclick: () => m(() => (o.swing = (o.swing * -1) as 1 | -1)) }, 'Flip swing'),
          h('button', { class: 'btn', onclick: () => m(() => (o.hinge = (o.hinge * -1) as 1 | -1)) }, 'Flip hinge'),
          del,
        ),
      );
    } else if (sel.type === 'device') {
      const d = ent as Device;
      const spec = DEVICES[d.kind];
      const circuits = s.project.circuits;
      const nums = circuitNumberMap(s.project);
      this.section(
        spec.name,
        spec.layer === 'electrical' || d.kind === 'condenser' || d.kind === 'air-handler'
          ? field(
              'Circuit',
              select(d.circuitId ?? '', [['', '— none —'], ...circuits.map((c) => [c.id, `${nums.get(c.id)}: ${c.name} (${c.breaker}A)`] as [string, string])], (v) =>
                m(() => (d.circuitId = v || undefined)),
              ),
            )
          : null,
        field('Label', textInput(d.label ?? '', (v) => m(() => (d.label = v || undefined)))),
        spec.layer === 'electrical' || d.kind === 'condenser' || d.kind === 'air-handler'
          ? field('Load (VA)', numInput(d.watts ?? spec.watts, (v) => m(() => (d.watts = v)), 10))
          : null,
        spec.mount === 'wall' ? field('Mounting height', lengthInput(d.mountHeight ?? spec.height, (v) => m(() => (d.mountHeight = v)))) : null,
        d.kind === 'supply' || d.kind === 'return' ? field('Airflow (CFM)', numInput(d.cfm ?? 0, (v) => m(() => (d.cfm = v)), 5)) : null,
        spec.isSwitch
          ? h('p', { class: 'hint' }, `Controls ${d.controls?.length ?? 0} fixture(s). Use the Switch leg tool to change which lights this switch controls.`)
          : null,
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => m(() => (d.angle += Math.PI / 2)) }, 'Rotate 90°'), del),
      );
    } else if (sel.type === 'duct') {
      const d = ent as Duct;
      let L = 0;
      for (let i = 0; i + 1 < d.points.length; i++) L += dist(d.points[i], d.points[i + 1]);
      this.section(
        'Duct',
        field('Type', select(d.kind, [['supply', 'Supply'], ['return', 'Return']], (v) => m(() => (d.kind = v)))),
        field('Diameter (in)', numInput(d.diameter, (v) => m(() => (d.diameter = Math.max(3, v))))),
        h('div', { class: 'stats' }, stat('Length', fmtFtIn(L)), stat('Segments', `${d.points.length - 1}`)),
        h('div', { class: 'row' }, del),
      );
    } else if (sel.type === 'wall') {
      const w = ent as Wall;
      this.section(
        'Wall',
        field('Thickness', lengthInput(w.thickness, (v) => m(() => (w.thickness = v)), 1)),
        h('div', { class: 'stats' }, stat('Length', fmtFtIn(dist(w.a, w.b)))),
        h('div', { class: 'row' }, del),
      );
    }
  }

  private renderLevelProps() {
    const s = this.store;
    const l = s.level;
    const p = s.project;
    const m = (fn: () => void) => s.mutate(fn);
    this.section(
      'New rooms',
      field(
        'Room type',
        select(this.getNewRoomType(), Object.entries(ROOM_TYPES).map(([k, v]) => [k as RoomType, v.name]), (v) => {
          this.setNewRoomType(v);
          if (s.tool !== 'room-poly') s.setTool('room-rect');
        }),
        'Used by the Room and Shape room tools.',
      ),
    );
    const lvlIdx = p.levels.indexOf(l);
    this.section(
      'Level',
      field('Name', textInput(l.name, (v) => m(() => (l.name = v)))),
      field('Floor elevation', lengthInput(l.elevation, (v) => m(() => (l.elevation = v)), -1e6)),
      field('Ceiling height', lengthInput(l.wallHeight, (v) => m(() => (l.wallHeight = v)), 60)),
      h(
        'div',
        { class: 'stats' },
        stat('Rooms', `${l.rooms.length}`),
        stat('Area', `${Math.round(l.rooms.reduce((a, r) => a + areaSqFt(r.points), 0))} SF`),
        stat('Devices', `${l.devices.length}`),
      ),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn', onclick: () => addLevel(s, false) }, 'Add level'),
        h('button', { class: 'btn', onclick: () => addLevel(s, true), title: 'New level above with the same outline' }, 'Add level (copy outline)'),
        p.levels.length > 1
          ? h(
              'button',
              {
                class: 'btn danger',
                onclick: () => {
                  if (!confirm(`Delete level "${l.name}" and everything on it?`)) return;
                  m(() => p.levels.splice(lvlIdx, 1));
                  s.setLevel(p.levels[Math.max(0, lvlIdx - 1)].id);
                },
              },
              'Delete level',
            )
          : null,
      ),
    );
    this.section(
      'Project',
      field('Project name', textInput(p.info.name, (v) => m(() => (p.info.name = v)))),
      field('Address', textInput(p.info.address, (v) => m(() => (p.info.address = v)))),
      field('Client', textInput(p.info.client, (v) => m(() => (p.info.client = v)))),
      field('Designer / firm', textInput(p.info.designer, (v) => m(() => (p.info.designer = v)))),
      field('Drawing date', h('input', { type: 'date', value: p.info.date, onchange: (e: Event) => m(() => (p.info.date = (e.target as HTMLInputElement).value)) })),
    );
    this.section(
      'Drafting',
      field('Exterior wall', lengthInput(p.settings.exteriorWall, (v) => m(() => (p.settings.exteriorWall = v)), 1)),
      field('Interior wall', lengthInput(p.settings.interiorWall, (v) => m(() => (p.settings.interiorWall = v)), 1)),
      field('Grid', lengthInput(p.settings.gridSize, (v) => m(() => (p.settings.gridSize = v)), 1)),
      field('Snap', lengthInput(p.settings.snap, (v) => m(() => (p.settings.snap = v)), 0)),
    );
  }

  // ----- electrical -----
  private renderElectrical() {
    const s = this.store;
    const p = s.project;
    const m = (fn: () => void) => s.mutate(fn);
    this.section(
      'Automatic layout',
      h('p', { class: 'hint' }, 'Generates receptacles (12 ft rule, GFCI where required), lights, switches at doors, smoke alarms and the panel, then circuits everything. Replaces existing electrical devices on this level.'),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              if (s.level.devices.some((d) => DEVICES[d.kind].layer === 'electrical') && !confirm('Replace the electrical devices on this level?')) return;
              m(() => {
                autoElectrical(p, s.level);
                autoCircuits(p);
              });
            },
          },
          'Auto-layout this level',
        ),
        h('button', { class: 'btn', onclick: () => m(() => autoCircuits(p)) }, 'Re-circuit all'),
      ),
    );
    const sc = serviceCalc(p);
    this.section(
      'Service',
      h('div', { class: 'stats' }, stat('Demand', `${(sc.demand / 1000).toFixed(1)} kVA`), stat('Current', `${sc.amps.toFixed(0)} A`), stat('Service', `${sc.service} A`)),
    );
    const sched = panelSchedule(p);
    const nums = circuitNumberMap(p);
    const tbl = h('table', { class: 'grid' });
    tbl.append(h('tr', {}, h('th', {}, '#'), h('th', {}, 'Circuit'), h('th', {}, 'Bkr'), h('th', {}, 'V'), h('th', {}, 'Load'), h('th', {})));
    for (const row of sched.rows) {
      const c = row.circuit;
      const pct = Math.round(row.pct * 100);
      tbl.append(
        h(
          'tr',
          {},
          h('td', {}, h('span', { class: 'swatch', style: `background:${c.color}` }), nums.get(c.id) ?? ''),
          h('td', {}, inlineText(c.name, (v) => m(() => (c.name = v)))),
          h('td', {}, inlineSelect(String(c.breaker), ['15', '20', '25', '30', '40', '50', '60'], (v) => m(() => (c.breaker = +v)))),
          h('td', {}, inlineSelect(String(c.voltage), ['120', '240'], (v) => m(() => (c.voltage = +v as 120 | 240)))),
          h('td', { class: pct > 80 ? 'over' : '' }, h('div', { class: 'meter' }, h('i', { style: `width:${Math.min(100, pct)}%` })), `${Math.round(row.load)} VA · ${row.devices}`),
          h(
            'td',
            {},
            h(
              'button',
              {
                class: 'icon-btn',
                title: 'Remove circuit',
                onclick: () =>
                  m(() => {
                    p.circuits = p.circuits.filter((x) => x.id !== c.id);
                    for (const l of p.levels) for (const d of l.devices) if (d.circuitId === c.id) d.circuitId = undefined;
                  }),
              },
              '×',
            ),
          ),
        ),
      );
    }
    this.section(
      `Panel schedule (${p.circuits.length} circuits)`,
      tbl,
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn',
            onclick: () =>
              m(() => {
                const c: Circuit = { id: uid('ckt'), name: `Circuit ${p.circuits.length + 1}`, breaker: 15, voltage: 120, protection: 'afci', color: CIRCUIT_COLORS[p.circuits.length % CIRCUIT_COLORS.length] };
                p.circuits.push(c);
              }),
          },
          'Add circuit',
        ),
        s.selection?.type === 'device' ? h('span', { class: 'hint' }, 'Assign the selected device in Properties.') : null,
      ),
    );
  }

  // ----- hvac -----
  private renderHvac() {
    const s = this.store;
    const p = s.project;
    const m = (fn: () => void) => s.mutate(fn);
    const sum = hvacSummary(p);
    this.section(
      'System',
      h('div', { class: 'stats' }, stat('Cooling load', `${Math.round(sum.totalBtu).toLocaleString()} BTU/h`), stat('Equipment', `${sum.tons} ton`), stat('Airflow', `${sum.totalCfm} CFM`)),
      field('Load factor (BTU/SF)', numInput(p.info.climateFactor, (v) => m(() => (p.info.climateFactor = Math.max(5, v)))), 'Baseline before envelope and internal gains: ~12 mild, 15 moderate, 20-25 hot climates.'),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              if (p.levels.some((l) => l.ducts.length || l.devices.some((d) => DEVICES[d.kind].layer === 'hvac')) && !confirm('Replace all HVAC equipment, registers and ducts?')) return;
              m(() => {
                autoHvac(p);
                autoCircuits(p);
              });
            },
          },
          'Auto-design HVAC',
        ),
      ),
      h('p', { class: 'hint' }, 'Places the air handler, condenser, thermostat, supply registers sized per room, a central return and a trunk-and-branch duct layout. Circuits are refreshed.'),
    );
    const tbl = h('table', { class: 'grid' });
    tbl.append(h('tr', {}, h('th', {}, 'Room'), h('th', {}, 'SF'), h('th', {}, 'BTU/h'), h('th', {}, 'CFM'), h('th', {}, 'Supply')));
    for (const r of sum.rooms.filter((r) => r.conditioned)) {
      const low = r.supplyCfm < r.cfm * 0.8;
      tbl.append(
        h(
          'tr',
          { class: 'clickable', onclick: () => (s.setLevel(r.level.id), s.select({ type: 'room', id: r.room.id })) },
          h('td', {}, r.room.name),
          h('td', {}, `${Math.round(r.sqft)}`),
          h('td', {}, `${Math.round(r.btu).toLocaleString()}`),
          h('td', {}, `${Math.round(r.cfm)}`),
          h('td', { class: low ? 'over' : '' }, `${r.supplies} / ${Math.round(r.supplyCfm)}`),
        ),
      );
    }
    this.section('Room loads', tbl);
  }

  // ----- checks -----
  private renderChecks(issues: Issue[]) {
    if (!issues.length) {
      this.section('Code checks', h('p', { class: 'ok' }, 'No issues found.'));
      return;
    }
    const levels = new Map(this.store.project.levels.map((l) => [l.id, l.name]));
    for (const cat of ['Architecture', 'Electrical', 'HVAC'] as const) {
      const list = issues.filter((i) => i.category === cat).sort((a, b) => (a.severity === 'error' ? -1 : 1) - (b.severity === 'error' ? -1 : 1));
      if (!list.length) continue;
      const ul = h('ul', { class: 'issues' });
      for (const i of list)
        ul.append(
          h(
            'li',
            { class: `sev-${i.severity}`, onclick: () => this.onIssue(i) },
            h('b', {}, i.severity === 'error' ? 'Error' : i.severity === 'warn' ? 'Warning' : 'Info'),
            h('span', {}, i.message),
            this.store.project.levels.length > 1 ? h('small', {}, levels.get(i.levelId) ?? '') : null,
          ),
        );
      this.section(`${cat} (${list.length})`, ul);
    }
    this.body.append(h('p', { class: 'hint pad' }, 'Checks are guidance based on common IRC/NEC requirements. Your local code and plan reviewer have the final say.'));
  }
}

function stat(label: string, value: string) {
  return h('div', { class: 'stat' }, h('small', {}, label), h('b', {}, value));
}

function inlineText(value: string, onSet: (v: string) => void) {
  const i = h('input', { class: 'inline', value });
  i.addEventListener('change', () => onSet(i.value));
  return i;
}

function inlineSelect(value: string, opts: string[], onSet: (v: string) => void) {
  const s = h('select', { class: 'inline' }, ...opts.map((o) => h('option', { value: o, selected: o === value }, o)));
  if (!opts.includes(value)) s.append(h('option', { value, selected: true }, value));
  s.value = value;
  s.addEventListener('change', () => onSet(s.value));
  return s;
}

export function addLevel(store: Store, copyOutline: boolean) {
  const p = store.project;
  const top = p.levels.reduce((a, b) => (b.elevation > a.elevation ? b : a), p.levels[0]);
  const lvl = newLevel(p.levels.length === 1 ? 'Second Floor' : `Level ${p.levels.length + 1}`, top.elevation + top.wallHeight + 12, top.wallHeight);
  if (copyOutline) {
    const pts = top.rooms.filter((r) => r.type !== 'garage' && r.type !== 'porch');
    if (pts.length) {
      const xs = pts.flatMap((r) => r.points.map((q) => q.x));
      const ys = pts.flatMap((r) => r.points.map((q) => q.y));
      const x0 = Math.min(...xs);
      const y0 = Math.min(...ys);
      const x1 = Math.max(...xs);
      const y1 = Math.max(...ys);
      lvl.rooms.push({
        id: uid('room'),
        name: 'Open Area',
        type: 'other',
        points: [
          { x: x0, y: y0 },
          { x: x1, y: y0 },
          { x: x1, y: y1 },
          { x: x0, y: y1 },
        ],
      });
    }
  }
  store.mutate(() => p.levels.push(lvl));
  store.setLevel(lvl.id);
}

