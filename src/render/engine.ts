import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { inverseNeutralToneMap } from './toneInverse';
import type { BuiltPart } from '@/core/types';
import { euler } from '@/core/geom';
import { MATERIALS } from '@/catalog';
import { allMaterials, getMaterial, makeStudioEnvironment } from './materials';

export interface ViewOptions { ao: boolean; wire: boolean; section: boolean; sectionOffset: number; rotate: boolean; bbox: boolean }

export class Engine {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(28, 1, 0.1, 5000);
  controls: OrbitControls;
  composer: EffectComposer;
  gtao: GTAOPass;
  key: THREE.DirectionalLight;
  top: THREE.DirectionalLight;
  ground: THREE.Mesh;
  root = new THREE.Group(); // CAD (Z вверх) → мир (Y вверх)
  pose = new THREE.Group();
  holder = new THREE.Group();
  bboxHelper: THREE.Box3Helper | null = null;
  private showBbox = false;
  dirty = true;
  raf = 0;
  radius = 50;
  center = new THREE.Vector3();
  opts: ViewOptions = { ao: true, wire: false, section: false, sectionOffset: 0, rotate: false, bbox: false };
  plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  extra: THREE.Mesh[] = [];
  ro: ResizeObserver;
  anim: { t0: number; from: THREE.Vector3; to: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3 } | null = null;
  size = new THREE.Vector2(1, 1);
  view: [number, number] = [38, 30];

  constructor(public host: HTMLElement) {
    const r = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.renderer = r;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.localClippingEnabled = true;
    host.appendChild(r.domElement);
    r.domElement.style.display = 'block';

    // фон — токен viewport-mid текущей темы (src/ui/theme.ts → setBackground); до вызова — светлый
    this.scene.background = new THREE.Color('#eceef1');
    this.scene.environment = makeStudioEnvironment(r);
    this.scene.environmentIntensity = 1.0;

    this.root.rotation.x = -Math.PI / 2;
    this.root.add(this.pose);
    this.holder.add(this.root);
    this.scene.add(this.holder);

    // ключевой тёплый и верхний холодный источники с тенями (proto-3 «Итерация 7», lighting/lights.ts)
    this.key = new THREE.DirectionalLight(0xfff4e6, 1.5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = 5;
    this.key.shadow.blurSamples = 16;
    this.top = new THREE.DirectionalLight(0xe8f0ff, 0.5);
    this.top.castShadow = true;
    this.top.shadow.mapSize.set(1024, 1024);
    this.top.shadow.radius = 8;
    this.top.shadow.blurSamples = 16;
    this.scene.add(this.key, this.key.target, this.top, this.top.target);

    const gm = new THREE.ShadowMaterial({ opacity: 0.32, color: 0x1a1d22 });
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), gm);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    this.camera.position.set(80, 60, 90);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.8;
    this.controls.autoRotateSpeed = 1.2;
    this.controls.addEventListener('change', () => (this.dirty = true));
    r.domElement.addEventListener('dblclick', () => this.fit(true));

    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.gtao = new GTAOPass(this.scene, this.camera, 4, 4);
    this.gtao.blendIntensity = 0.9;
    this.composer.addPass(this.gtao);
    this.composer.addPass(new OutputPass());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    // Цикл отрисовки останавливается, пока вкладка скрыта (экономия CPU/GPU и батареи).
    document.addEventListener('visibilitychange', this.onVisibility);
    this.loop();
  }

  private readonly loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    this.tick();
  };

  private readonly onVisibility = () => {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (!document.hidden) {
      this.dirty = true;
      this.loop();
    }
  };

  resize() {
    const w = Math.max(2, this.host.clientWidth), h = Math.max(2, this.host.clientHeight);
    this.size.set(w, h);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private tick() {
    if (this.anim) {
      const k = Math.min(1, (performance.now() - this.anim.t0) / 650);
      const e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(this.anim.from, this.anim.to, e);
      this.controls.target.lerpVectors(this.anim.fromT, this.anim.toT, e);
      this.dirty = true;
      if (k >= 1) this.anim = null;
    }
    this.controls.autoRotate = this.opts.rotate;
    if (this.controls.update()) this.dirty = true;
    if (this.opts.rotate) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    this.gtao.enabled = this.opts.ao && !this.opts.wire && !this.opts.section;
    this.composer.render();
  }

  /** Подгоняет сцену под деталь. */
  setModel(part: BuiltPart | null) {
    const old = new Set<THREE.BufferGeometry>();
    for (const c of [...this.pose.children]) {
      this.pose.remove(c);
      const g = (c as THREE.Mesh).geometry;
      if (g) old.add(g);
    }
    this.extra = [];
    const keep = new Set(part?.meshes.map((m) => m.geometry) ?? []);
    for (const g of old) if (!keep.has(g)) g.dispose();
    if (!part) return;
    const rot = part.def.display?.rot ?? [0, 0, 0];
    this.view = part.def.display?.view ?? [38, 30];
    this.pose.matrixAutoUpdate = false;
    this.pose.matrix.copy(euler(rot));
    this.pose.matrixWorldNeedsUpdate = true;
    for (const bm of part.meshes) {
      const mesh = new THREE.Mesh(bm.geometry, getMaterial(bm.material));
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(bm.matrix);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = bm.path;
      this.pose.add(mesh);
    }
    this.holder.position.set(0, 0, 0);
    this.holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.holder);
    const c = box.getCenter(new THREE.Vector3());
    this.holder.position.set(-c.x, -box.min.y, -c.z);
    this.holder.updateMatrixWorld(true);
    const box2 = new THREE.Box3().setFromObject(this.holder);
    if (this.bboxHelper) {
      this.scene.remove(this.bboxHelper);
      this.bboxHelper.geometry.dispose();
      (this.bboxHelper.material as THREE.Material).dispose();
      this.bboxHelper = null;
    }
    if (!box2.isEmpty()) {
      this.bboxHelper = new THREE.Box3Helper(box2, 0x2563eb);
      this.bboxHelper.visible = this.showBbox;
      this.scene.add(this.bboxHelper);
    }
    const sphere = box2.getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(sphere.radius, 1);
    this.center.copy(sphere.center);

    const R = this.radius;
    const gsz = R * 40;
    this.ground.scale.set(gsz, gsz, 1);
    this.ground.position.set(0, 0.001 * R, 0);
    this.key.position.set(this.center.x - R * 2.2, this.center.y + R * 3.4, this.center.z + R * 2.6);
    this.top.position.set(this.center.x - R * 0.6, this.center.y + R * 5, this.center.z - R * 0.4);
    for (const L of [this.key, this.top]) {
      L.target.position.copy(this.center);
      const sc = L.shadow.camera;
      sc.left = -R * 1.8; sc.right = R * 1.8; sc.top = R * 1.8; sc.bottom = -R * 1.8;
      sc.near = R * 0.5; sc.far = R * 9;
      sc.updateProjectionMatrix();
      L.shadow.bias = -0.0002;
      L.shadow.normalBias = R * 0.004;
    }
    this.camera.near = R * 0.05;
    this.camera.far = R * 60;
    this.camera.updateProjectionMatrix();
    this.gtao.updateGtaoMaterial({ radius: R * 0.09, distanceExponent: 1.4, thickness: R * 0.12, scale: 1.2, samples: 16, distanceFallOff: 1, screenSpaceRadius: false });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 16 });
    this.controls.minDistance = R * 0.6;
    this.controls.maxDistance = R * 14;
    this.applySection();
    this.applyWire();
    this.fit(false);
    this.dirty = true;
  }

  fit(animate: boolean) {
    // prefers-reduced-motion: перелёт камеры заменяется мгновенной сменой вида
    if (animate && prefersReducedMotion()) animate = false;
    const R = this.radius;
    // вписываем сферу радиуса R по меньшему из углов обзора: в портретной ориентации (телефон)
    // ограничивает горизонтальный угол, иначе деталь обрезается по бокам
    const vHalf = (this.camera.fov * Math.PI) / 360;
    const hHalf = Math.atan(Math.tan(vHalf) * this.camera.aspect);
    const dist = (R / Math.sin(Math.min(vHalf, hHalf))) * 1.12;
    const az = (this.view[0] * Math.PI) / 180, el = (this.view[1] * Math.PI) / 180;
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const to = this.center.clone().add(dir.multiplyScalar(dist));
    if (animate) {
      this.anim = { t0: performance.now(), from: this.camera.position.clone(), to, fromT: this.controls.target.clone(), toT: this.center.clone() };
    } else {
      this.camera.position.copy(to);
      this.controls.target.copy(this.center);
      this.controls.update();
    }
    this.dirty = true;
  }

  setOptions(o: Partial<ViewOptions>) {
    if (o.bbox !== undefined) {
      this.showBbox = o.bbox;
      if (this.bboxHelper) this.bboxHelper.visible = o.bbox;
    }
    this.opts = { ...this.opts, ...o };
    this.applyWire();
    this.applySection();
    this.dirty = true;
  }

  private applyWire() {
    for (const m of allMaterials()) m.wireframe = this.opts.wire;
  }

  private applySection() {
    for (const e of this.extra) this.pose.remove(e);
    this.extra = [];
    const mats = allMaterials();
    if (!this.opts.section) {
      for (const m of mats) { m.clippingPlanes = null; m.side = THREE.DoubleSide; m.needsUpdate = true; }
      return;
    }
    this.plane.constant = this.center.z + this.opts.sectionOffset * this.radius;
    for (const m of mats) { m.clippingPlanes = [this.plane]; m.clipShadows = true; m.side = THREE.FrontSide; m.needsUpdate = true; }
    // «заливка» среза: внутренние (задние) грани тел окрашиваются цветом материала
    const caps = new Map<string, THREE.MeshBasicMaterial>();
    const meshes: THREE.Mesh[] = [];
    this.pose.traverse((o) => { if ((o as THREE.Mesh).isMesh && !this.extra.includes(o as THREE.Mesh)) meshes.push(o as THREE.Mesh); });
    for (const mesh of meshes) {
      const id = (mesh.material as THREE.Material).name;
      let cm = caps.get(id);
      if (!cm) {
        const col = new THREE.Color(MATERIALS[id]?.color ?? '#999').multiplyScalar(0.62);
        cm = new THREE.MeshBasicMaterial({ color: col, side: THREE.BackSide, clippingPlanes: [this.plane] });
        caps.set(id, cm);
      }
      const back = new THREE.Mesh(mesh.geometry, cm);
      back.matrixAutoUpdate = false;
      back.matrix.copy(mesh.matrix);
      this.pose.add(back);
      this.extra.push(back);
    }
  }

  /** PNG-снимок текущего кадра. */
  snapshot(): Promise<Blob | null> {
    this.composer.render();
    return new Promise((res) => this.renderer.domElement.toBlob((b) => res(b), 'image/png'));
  }

  /** Фон сцены (CSS-цвет токена темы). Некорректное значение игнорируется. */
  setBackground(color: string) {
    const bg = this.scene.background;
    if (!color || !(bg instanceof THREE.Color)) return;
    const c = new THREE.Color();
    try {
      c.setStyle(color);
    } catch {
      return;
    }
    // фон проходит через OutputPass: подаём цвет, который тональная кривая вернёт в цвет токена
    const [r, g, b] = inverseNeutralToneMap([c.r, c.g, c.b]);
    c.setRGB(r, g, b);
    if (!c.equals(bg)) {
      bg.copy(c);
      this.dirty = true;
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.scene.environment?.dispose();
    this.scene.environment = null;
    this.ro.disconnect();
    this.controls.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/** Пользователь просит минимум анимации (настройка ОС / браузера). */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
