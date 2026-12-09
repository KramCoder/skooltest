import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { DEVICES, ROOM_TYPES } from './catalog';
import { bounds, fromAngle, openingsOnWall, perp, type WallSeg } from './geometry';
import type { Store } from './store';
import type { Device, Level, Room } from './types';

const FT = 1 / 12; // scene units are feet

const mat = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });

export class Viewer3D {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  root = new THREE.Group();
  private needsFit = true;
  private rebuildTimer: number | undefined;
  private store: Store;
  private el: HTMLElement;
  /** Fraction of wall height to draw (cutaway). */
  cutaway = 1;
  private mats = {
    wallInt: mat('#f4f1ea'),
    wallExt: mat('#e8e2d6'),
    wallTop: mat('#9a948a'),
    door: mat('#9b6a3c', { roughness: 0.6 }),
    frame: mat('#ffffff'),
    glass: new THREE.MeshStandardMaterial({ color: '#9cc9f0', transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0.1 }),
    plate: mat('#fafafa', { roughness: 0.4 }),
    elec: mat('#c0392b', { roughness: 0.5 }),
    light: new THREE.MeshStandardMaterial({ color: '#fff6d8', emissive: '#ffe9a8', emissiveIntensity: 0.9 }),
    supply: mat('#2f6fd6', { metalness: 0.4, roughness: 0.4 }),
    ret: mat('#8a4fc0', { metalness: 0.4, roughness: 0.4 }),
    metal: mat('#b8bec6', { metalness: 0.6, roughness: 0.35 }),
    panel: mat('#6b7280', { metalness: 0.5, roughness: 0.4 }),
    stair: mat('#b98d5f'),
  };

  constructor(el: HTMLElement, store: Store) {
    this.el = el;
    this.store = store;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color('#dfe6ee');
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    this.camera.position.set(40, 45, 60);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;

    const hemi = new THREE.HemisphereLight('#ffffff', '#b9b2a4', 1.6);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight('#ffffff', 2.2);
    sun.position.set(60, 100, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = sc.bottom = -120;
    sc.right = sc.top = 120;
    sc.far = 400;
    this.scene.add(sun);
    this.scene.add(sun.target);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), mat('#cfd8c4'));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.05;
    ground.receiveShadow = true;
    this.scene.add(ground);
    const grid = new THREE.GridHelper(400, 400, '#b5bfae', '#c3ccb9');
    grid.position.y = -0.04;
    this.scene.add(grid);
    this.scene.add(this.root);

    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    store.subscribe((r) => {
      if (r === 'project' || r === 'view' || r === 'level') this.scheduleRebuild();
    });
    this.rebuild();
    const loop = () => {
      requestAnimationFrame(loop);
      if (!this.el.offsetParent) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  resize() {
    const w = this.el.clientWidth || 1;
    const h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (!this.sized && w > 50 && h > 50) {
      this.sized = true;
      this.fit();
    }
  }
  private sized = false;

  scheduleRebuild() {
    window.clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => this.rebuild(), 120);
  }

  fit() {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    this.controls.target.copy(c);
    const k = this.camera.aspect < 1 ? 1.3 / this.camera.aspect : 1;
    this.camera.position.set(c.x + size * 0.5 * k, c.y + size * 0.7 * k, c.z + size * 0.8 * k);
    this.controls.update();
  }

  rebuild() {
    for (const child of [...this.root.children]) {
      this.root.remove(child);
      child.traverse((o) => {
        if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose();
      });
    }
    const { project, layers } = this.store;
    const active = this.store.level;
    project.levels.forEach((level) => {
      if (!this.store.showAllLevels && level !== active) return;
      const g = new THREE.Group();
      g.position.y = level.elevation * FT;
      this.buildLevel(g, level, this.store.wallsOf(level), layers.electrical, layers.hvac);
      this.root.add(g);
    });
    if (this.needsFit && this.root.children.length) {
      this.fit();
      this.needsFit = false;
    }
  }

  private buildLevel(g: THREE.Group, level: Level, walls: WallSeg[], elec: boolean, hvac: boolean) {
    const H = level.wallHeight * this.cutaway;
    // floors
    for (const r of level.rooms) {
      const shape = new THREE.Shape(r.points.map((p) => new THREE.Vector2(p.x * FT, p.y * FT)));
      const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.5, bevelEnabled: false });
      geo.rotateX(Math.PI / 2);
      const m = new THREE.Mesh(geo, mat(ROOM_TYPES[r.type].color));
      m.position.y = 0;
      m.receiveShadow = true;
      g.add(m);
      if (r.type === 'stairs') this.stairs(g, r, level);
    }
    // walls with openings
    for (const w of walls) {
      const ops = openingsOnWall(w, level.openings);
      const th = w.thickness * FT;
      const box = (t0: number, t1: number, y0: number, y1: number, m: THREE.Material, inset = 0, thick = th) => {
        const len = (t1 - t0) * FT;
        const hh = (y1 - y0) * FT;
        if (len <= 0.001 || hh <= 0.001) return null;
        const geo = new THREE.BoxGeometry(len, hh, thick);
        const mesh = new THREE.Mesh(geo, m);
        const tm = (t0 + t1) / 2;
        const p = { x: w.a.x + w.dir.x * tm, y: w.a.y + w.dir.y * tm };
        const n = perp(w.dir);
        mesh.position.set((p.x + n.x * inset) * FT, ((y0 + y1) / 2) * FT, (p.y + n.y * inset) * FT);
        mesh.rotation.y = -Math.atan2(w.dir.y, w.dir.x);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        g.add(mesh);
        return mesh;
      };
      const wm = w.exterior ? this.mats.wallExt : this.mats.wallInt;
      const ext = w.thickness / 2;
      let t = -ext;
      const end = w.length + ext;
      for (const { o, t0, t1 } of ops) {
        if (t0 > t) box(t, t0, 0, H, wm);
        const top = Math.min(o.sill + o.height, level.wallHeight);
        if (o.sill > 0) box(t0, t1, 0, Math.min(o.sill, H), wm);
        if (top < H) box(t0, t1, top, H, wm);
        if (o.kind === 'window' && o.sill < H) {
          box(t0, t1, o.sill, Math.min(top, H), this.mats.glass, 0, 0.08);
          box(t0, t1, o.sill - 1, o.sill, this.mats.frame, 0, th + 0.1);
        } else if (o.kind !== 'opening' && top <= H) {
          const doorMat = o.kind === 'sliding-door' ? this.mats.glass : this.mats.door;
          const thick = o.kind === 'garage-door' ? 0.12 : 0.15;
          if (o.kind === 'door') {
            // open 70 degrees on the swing side
            const hingeT = o.hinge > 0 ? t1 : t0;
            const n = perp(w.dir);
            const hp = { x: w.a.x + w.dir.x * hingeT + n.x * o.swing * ext, y: w.a.y + w.dir.y * hingeT + n.y * o.swing * ext };
            const ang = Math.atan2(w.dir.y, w.dir.x) + (o.hinge > 0 ? Math.PI : 0) + o.swing * (o.hinge > 0 ? -1 : 1) * 1.2;
            const leaf = new THREE.Mesh(new THREE.BoxGeometry(o.width * FT, o.height * FT, 0.12), this.mats.door);
            const d = fromAngle(ang);
            leaf.position.set((hp.x + (d.x * o.width) / 2) * FT, (o.height / 2) * FT, (hp.y + (d.y * o.width) / 2) * FT);
            leaf.rotation.y = -ang;
            leaf.castShadow = true;
            g.add(leaf);
          } else box(t0, t1, 0, top, doorMat, 0, thick);
        }
        t = t1;
      }
      if (t < end) box(t, end, 0, H, wm);
    }
    // devices
    for (const d of level.devices) {
      const spec = DEVICES[d.kind];
      if (spec.layer === 'electrical' && !elec) continue;
      if (spec.layer === 'hvac' && !hvac) continue;
      const obj = this.deviceMesh(d, level);
      if (obj) g.add(obj);
    }
    // ducts in the plenum above the ceiling
    if (hvac)
      for (const duct of level.ducts) {
        if (duct.points.length < 2) continue;
        const y = (level.wallHeight + duct.diameter / 2 + 2) * FT;
        const m = duct.kind === 'supply' ? this.mats.supply : this.mats.ret;
        for (let i = 0; i + 1 < duct.points.length; i++) {
          const a = new THREE.Vector3(duct.points[i].x * FT, y, duct.points[i].y * FT);
          const b = new THREE.Vector3(duct.points[i + 1].x * FT, y, duct.points[i + 1].y * FT);
          const L = a.distanceTo(b);
          if (L < 0.01) continue;
          const cyl = new THREE.Mesh(new THREE.CylinderGeometry((duct.diameter / 2) * FT, (duct.diameter / 2) * FT, L, 16), m);
          cyl.position.copy(a.clone().add(b).multiplyScalar(0.5));
          cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
          g.add(cyl);
          const joint = new THREE.Mesh(new THREE.SphereGeometry((duct.diameter / 2) * FT, 12, 8), m);
          joint.position.copy(b);
          g.add(joint);
        }
      }
  }

  private stairs(g: THREE.Group, r: Room, level: Level) {
    const b = bounds(r.points);
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    const rise = level.wallHeight + 12;
    const n = Math.max(2, Math.round(rise / 7.5));
    const horiz = w >= h;
    const run = (horiz ? w : h) / n;
    for (let i = 0; i < n; i++) {
      const sh = (rise * (i + 1)) / n;
      const geo = horiz ? new THREE.BoxGeometry(run * FT, sh * FT, h * FT) : new THREE.BoxGeometry(w * FT, sh * FT, run * FT);
      const m = new THREE.Mesh(geo, this.mats.stair);
      const cx = horiz ? b.minX + run * (i + 0.5) : (b.minX + b.maxX) / 2;
      const cz = horiz ? (b.minY + b.maxY) / 2 : b.minY + run * (i + 0.5);
      m.position.set(cx * FT, (sh / 2) * FT, cz * FT);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
  }

  private deviceMesh(d: Device, level: Level): THREE.Object3D | null {
    const spec = DEVICES[d.kind];
    const grp = new THREE.Group();
    grp.position.set(d.x * FT, 0, d.y * FT);
    grp.rotation.y = -d.angle;
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z = 0) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x * FT, y * FT, z * FT);
      mesh.castShadow = true;
      grp.add(mesh);
      return mesh;
    };
    const ch = level.wallHeight;
    const mh = d.mountHeight ?? spec.height;
    switch (d.kind) {
      case 'outlet':
      case 'outlet-gfci':
      case 'outlet-240':
        add(new THREE.BoxGeometry(0.6 * FT, 4.5 * FT, 2.8 * FT), d.kind === 'outlet-240' ? this.mats.panel : this.mats.plate, 0.3, mh);
        break;
      case 'switch':
      case 'switch-3way':
        add(new THREE.BoxGeometry(0.6 * FT, 4.5 * FT, 2.8 * FT), this.mats.plate, 0.3, mh);
        add(new THREE.BoxGeometry(0.8 * FT, 1 * FT, 0.5 * FT), this.mats.elec, 0.6, mh);
        break;
      case 'light-wall':
        add(new THREE.SphereGeometry(3 * FT, 12, 8), this.mats.light, 3, mh);
        break;
      case 'light-ceiling':
        add(new THREE.CylinderGeometry(6 * FT, 7 * FT, 2 * FT, 20), this.mats.light, 0, ch - 1.5);
        break;
      case 'light-recessed':
        add(new THREE.CylinderGeometry(3 * FT, 3 * FT, 0.6 * FT, 16), this.mats.light, 0, ch - 0.4);
        break;
      case 'fan': {
        add(new THREE.CylinderGeometry(4 * FT, 4 * FT, 4 * FT, 16), this.mats.light, 0, ch - 12);
        add(new THREE.CylinderGeometry(0.6 * FT, 0.6 * FT, 10 * FT, 8), this.mats.metal, 0, ch - 5);
        for (let i = 0; i < 4; i++) {
          const blade = add(new THREE.BoxGeometry(20 * FT, 0.4 * FT, 5 * FT), this.mats.door, 0, ch - 10.5);
          blade.rotation.y = (i * Math.PI) / 2;
          blade.position.x = Math.cos((i * Math.PI) / 2) * 12 * FT;
          blade.position.z = -Math.sin((i * Math.PI) / 2) * 12 * FT;
        }
        break;
      }
      case 'exhaust-fan':
        add(new THREE.BoxGeometry(10 * FT, 1 * FT, 10 * FT), this.mats.plate, 0, ch - 0.5);
        break;
      case 'smoke':
        add(new THREE.CylinderGeometry(3 * FT, 3 * FT, 1.2 * FT, 16), this.mats.plate, 0, ch - 0.6);
        add(new THREE.SphereGeometry(0.5 * FT, 8, 6), this.mats.elec, 0, ch - 1.3);
        break;
      case 'panel':
        add(new THREE.BoxGeometry(4 * FT, 30 * FT, 16 * FT), this.mats.panel, 2, 60);
        break;
      case 'thermostat':
        add(new THREE.BoxGeometry(1 * FT, 4 * FT, 5 * FT), this.mats.plate, 0.5, mh);
        break;
      case 'supply':
        add(new THREE.BoxGeometry(12 * FT, 0.6 * FT, 8 * FT), this.mats.supply, 0, ch - 0.3);
        break;
      case 'return':
        add(new THREE.BoxGeometry(1 * FT, 14 * FT, 24 * FT), this.mats.ret, 0.5, mh);
        break;
      case 'air-handler':
        add(new THREE.BoxGeometry(22 * FT, 60 * FT, 24 * FT), this.mats.metal, 0, 30);
        break;
      case 'condenser': {
        add(new THREE.BoxGeometry(30 * FT, 2 * FT, 30 * FT), this.mats.panel, 0, 1);
        add(new THREE.BoxGeometry(28 * FT, 32 * FT, 28 * FT), this.mats.metal, 0, 18);
        add(new THREE.CylinderGeometry(11 * FT, 11 * FT, 1 * FT, 20), this.mats.panel, 0, 34.5);
        break;
      }
      default:
        return null;
    }
    return grp;
  }

  snapshot(width = 1600, height = 1000): string {
    const prevSize = new THREE.Vector2();
    this.renderer.getSize(prevSize);
    const prevAspect = this.camera.aspect;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL('image/jpeg', 0.9);
    this.renderer.setSize(prevSize.x, prevSize.y, false);
    this.camera.aspect = prevAspect;
    this.camera.updateProjectionMatrix();
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    return url;
  }

  async exportGLB(): Promise<Blob> {
    const exporter = new GLTFExporter();
    const res = await exporter.parseAsync(this.root, { binary: true });
    return new Blob([res as ArrayBuffer], { type: 'model/gltf-binary' });
  }
}
