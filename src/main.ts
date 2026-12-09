import './style.css';
import { buildSheets, SHEET_SIZES, type Sheet } from './blueprint';
import { levelToDxf } from './dxf';
import { Editor2D, isTyping } from './editor2d';
import { download, printSheets, sheetsToHtml, sheetsToPdf, slug } from './exporters';
import { emptyProject, sampleProject } from './sample';
import { Store, type ViewMode } from './store';
import type { Layer, Project } from './types';
import { buildPalette, h, SidePanel, toolForKey } from './ui';
import { Viewer3D } from './viewer3d';

const store = new Store(Store.loadSaved() ?? sampleProject());

const $ = (id: string) => document.getElementById(id)!;

const editor = new Editor2D($('plan') as HTMLCanvasElement, store);
const viewer = new Viewer3D($('view3d'), store);
buildPalette($('palette'), store);
const panel = new SidePanel($('side'), store);
panel.getNewRoomType = () => editor.newRoomType;
panel.setNewRoomType = (t) => (editor.newRoomType = t);
panel.onIssue = (i) => {
  if (store.activeLevelId !== i.levelId) store.setLevel(i.levelId);
  if (i.sel) store.select(i.sel);
  store.setTool('select');
};
editor.onStatus = (s) => ($('status').textContent = s);
editor.onPick = (sel) => {
  if (sel && panel.tab !== 'props') panel.show('props');
};

// ---------- header ----------

function setView(v: ViewMode) {
  store.view = v;
  document.body.dataset.view = v;
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  store.emit('view');
  requestAnimationFrame(() => {
    editor.resize();
    viewer.resize();
    editor.fit();
  });
}
document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view as ViewMode)));
setView('split');

$('btn-undo').onclick = () => store.undo();
$('btn-redo').onclick = () => store.redo();
$('btn-new').onclick = () => {
  if (!confirm('Start a new, empty project? Unsaved changes to the current project will be lost (save it first with Save).')) return;
  store.load(emptyProject());
  editor.fit();
};
$('btn-sample').onclick = () => {
  if (!confirm('Load the sample house? This replaces the current project.')) return;
  store.load(sampleProject());
  editor.fit();
  viewer.fit();
};
$('btn-save').onclick = () => download(`${slug(store.project.info.name)}.house.json`, JSON.stringify(store.project, null, 1), 'application/json');
$('btn-open').onclick = () => ($('file-open') as HTMLInputElement).click();
$('file-open').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    const p = JSON.parse(await f.text()) as Project;
    if (p.version !== 1 || !Array.isArray(p.levels) || !p.levels.length) throw new Error('Not a House Designer project file');
    store.load(p);
    editor.fit();
    viewer.fit();
  } catch (err) {
    alert(`Could not open file: ${(err as Error).message}`);
  }
  (e.target as HTMLInputElement).value = '';
});

// export menu
const menu = $('export-menu');
$('btn-export').onclick = (e) => {
  e.stopPropagation();
  menu.classList.toggle('open');
};
document.addEventListener('click', () => menu.classList.remove('open'));
$('ex-blueprints').onclick = () => openBlueprints();
$('ex-dxf').onclick = () => {
  for (const l of store.project.levels) {
    if (!l.rooms.length && !l.devices.length) continue;
    download(`${slug(store.project.info.name)}-${slug(l.name)}.dxf`, levelToDxf(store.project, l, store.wallsOf(l)), 'application/dxf');
  }
};
$('ex-glb').onclick = async () => download(`${slug(store.project.info.name)}.glb`, await viewer.exportGLB());
$('ex-png').onclick = () => {
  const url = viewer.snapshot(2400, 1500);
  fetch(url)
    .then((r) => r.blob())
    .then((b) => download(`${slug(store.project.info.name)}-3d.jpg`, b));
};
$('ex-json').onclick = () => $('btn-save').click();

// ---------- levels & layers ----------

function renderLevels() {
  const bar = $('levels');
  bar.replaceChildren(
    ...store.project.levels.map((l) =>
      h('button', { class: `level${l.id === store.activeLevelId ? ' active' : ''}`, onclick: () => (store.setLevel(l.id), editor.fit()) }, l.name),
    ),
  );
}
store.subscribe((r) => {
  if (r === 'level' || r === 'project') renderLevels();
});
renderLevels();

const layerBox = $('layers');
for (const [k, label] of [
  ['architecture', 'Architecture'],
  ['electrical', 'Electrical'],
  ['wiring', 'Wiring'],
  ['hvac', 'HVAC'],
  ['dimensions', 'Dimensions'],
] as [Layer, string][]) {
  const cb = h('input', { type: 'checkbox', checked: store.layers[k] });
  cb.addEventListener('change', () => {
    store.layers[k] = cb.checked;
    store.emit('view');
  });
  layerBox.append(h('label', { class: 'chk' }, cb, label));
}
const allLv = h('input', { type: 'checkbox', checked: store.showAllLevels });
allLv.addEventListener('change', () => {
  store.showAllLevels = allLv.checked;
  store.emit('view');
});
$('view3d-opts').append(
  h('label', { class: 'chk' }, allLv, 'All levels'),
  h('button', { class: 'btn small', onclick: () => viewer.fit() }, 'Reset camera'),
  h('label', { class: 'chk' }, 'Wall height', (() => {
    const r = h('input', { type: 'range', min: 0.15, max: 1, step: 0.05, value: 1 });
    r.addEventListener('input', () => {
      viewer.cutaway = parseFloat(r.value);
      viewer.scheduleRebuild();
    });
    return r;
  })()),
);
$('zoom-in').onclick = () => editor.zoom(1.25);
$('zoom-out').onclick = () => editor.zoom(0.8);
$('zoom-fit').onclick = () => editor.fit();

// ---------- keyboard ----------

window.addEventListener('keydown', (e) => {
  if (isTyping()) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    e.shiftKey ? store.redo() : store.undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    store.redo();
    return;
  }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    $('btn-save').click();
    return;
  }
  if (mod) return;
  if (editor.key(e)) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    store.deleteSelection();
    return;
  }
  if (e.key === 'f') {
    editor.fit();
    return;
  }
  const t = toolForKey(e.key);
  if (t) store.setTool(t);
});

// ---------- blueprint modal ----------

let sheets: Sheet[] = [];
let sizeId = 'arch-d';
let current = 0;

function openBlueprints() {
  const modal = $('bp-modal');
  modal.classList.add('open');
  buildBlueprintSet();
}

function buildBlueprintSet() {
  const size = SHEET_SIZES.find((s) => s.id === sizeId)!;
  let img: string | undefined;
  try {
    img = viewer.snapshot(1800, 1100);
  } catch {
    img = undefined;
  }
  sheets = buildSheets(store.project, size, (l) => store.wallsOf(l), img);
  current = Math.min(current, sheets.length - 1);
  renderBlueprints();
}

function renderBlueprints() {
  const list = $('bp-list');
  list.replaceChildren(
    ...sheets.map((s, i) =>
      h(
        'button',
        { class: `bp-thumb${i === current ? ' active' : ''}`, onclick: () => ((current = i), renderBlueprints()) },
        h('div', { class: 'bp-mini', html: s.svg }),
        h('span', {}, h('b', {}, s.number), ' ', s.title),
      ),
    ),
  );
  $('bp-view').innerHTML = sheets[current]?.svg ?? '';
}

const sizeSel = $('bp-size') as HTMLSelectElement;
for (const s of SHEET_SIZES) sizeSel.append(h('option', { value: s.id, selected: s.id === sizeId }, s.name));
sizeSel.onchange = () => {
  sizeId = sizeSel.value;
  buildBlueprintSet();
};
$('bp-close').onclick = () => $('bp-modal').classList.remove('open');
$('bp-pdf').onclick = async () => {
  const b = $('bp-pdf') as HTMLButtonElement;
  b.disabled = true;
  b.textContent = 'Building PDF…';
  try {
    download(`${slug(store.project.info.name)}-blueprints.pdf`, await sheetsToPdf(sheets));
  } catch (err) {
    console.error(err);
    alert(`PDF export failed: ${(err as Error).message}. Try Print instead.`);
  } finally {
    b.disabled = false;
    b.textContent = 'Download PDF';
  }
};
$('bp-print').onclick = () => printSheets(sheets, store.project.info.name);
$('bp-svg').onclick = () => {
  const s = sheets[current];
  if (s) download(`${slug(store.project.info.name)}-${s.number}.svg`, s.svg, 'image/svg+xml');
};
$('bp-html').onclick = () => download(`${slug(store.project.info.name)}-blueprints.html`, sheetsToHtml(sheets, store.project.info.name), 'text/html');
$('bp-dxf').onclick = () => $('ex-dxf').click();
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('bp-modal').classList.remove('open');
});

// for debugging / automation
(window as unknown as { app: unknown }).app = { store, editor, viewer };
