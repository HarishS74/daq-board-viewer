import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createEnclosureLayers } from './Enclosure.js';
import { createSignalFlowLines } from './SignalFlow.js';

const SCALE = 10;
const ACCENT = 0x38bdf8;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/**
 * Apple / DJI Style Interactive 3D Product Canvas
 * Supports scroll-driven presentation, interactive exploded-view, hot-spots, and custom themes
 */
export class PCBViewer {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.cb = callbacks;
    this.coarse = window.matchMedia('(pointer: coarse)').matches;

    this.components = new Map();
    this.meshToComp = new Map();
    this.allMeshes = [];
    this.selectedId = null;
    this.pcb = null;

    this.mixer = null;
    this.t = 0;
    this.mode = 'idle';
    this.loop = true;
    this.tE = 2.5; this.tH = 1.5; this.tR = 2.5; this.tEnd = 6.5;

    // Scroll-driven presentation state
    this.scrollProgress = 0;
    this.isScrollDriven = true;
    this.autoRotate = true;
    this.enclosureVisible = true;
    this.signalFlowVisible = false;
    this.colorTheme = 'dark'; // dark | studio | titanium

    this.dirty = true;
    this.inView = true;
    this.tweens = [];
    this._hl = [];
    this._boxHelper = null;
    this._clock = new THREE.Clock();
    this._ray = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._down = null;
    this._fit = { center: new THREE.Vector3(), radius: 1 };

    this._initRenderer();
    this._initScene();
    this._initLighting();
    this._initControls();
    this._bindEvents();
    this._resize();
    this._tick = this._tick.bind(this);
    this._raf = requestAnimationFrame(this._tick);
  }

  _initRenderer() {
    const r = (this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true
    }));
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.coarse ? 1.5 : 2));
    r.setClearColor(0x000000, 0); // Transparent canvas for seamless hero blending
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.2;
    this.shadowsOn = !this.coarse;
    r.shadowMap.enabled = this.shadowsOn;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = true;
    r.domElement.style.cssText = 'display:block;width:100%;height:100%;outline:none';
    r.domElement.tabIndex = 0;
    this.container.appendChild(r.domElement);
  }

  _initScene() {
    this.scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const env = new RoomEnvironment();
    this.envTexture = pmrem.fromScene(env, 0.04).texture;
    pmrem.dispose();
    env.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    this.scene.environment = this.envTexture;
    this.scene.environmentIntensity = 0.9;

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.05, 80);
    this.camera.position.set(2.4, 1.6, 2.7);

    // Floor with soft ambient shadow
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.ShadowMaterial({ opacity: 0.45 })
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;

    this.grid = new THREE.GridHelper(16, 64, 0x1e293b, 0x0f172a);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.25;
    this.scene.add(this.ground, this.grid);
  }

  _initLighting() {
    // 1. Soft Key Light
    this.key = new THREE.DirectionalLight(0xffffff, 2.6);
    this.key.position.set(3.5, 5.0, 3.2);
    if (this.shadowsOn) {
      this.key.castShadow = true;
      this.key.shadow.mapSize.set(2048, 2048);
      this.key.shadow.bias = -0.0003;
      this.key.shadow.normalBias = 0.015;
    }

    // 2. Cyan Rim / Edge Highlight Light
    this.rimLight = new THREE.DirectionalLight(0x7dd3fc, 3.2);
    this.rimLight.position.set(-4.5, 3.5, -4.0);

    // 3. Warm Edge Light
    this.edgeLight = new THREE.DirectionalLight(0x38bdf8, 1.8);
    this.edgeLight.position.set(4.0, -1.0, -3.5);

    // 4. Low Fill Light
    this.fill = new THREE.DirectionalLight(0x0ea5e9, 0.8);
    this.fill.position.set(-3.5, 1.5, 2.5);

    // 5. Overhead Accent Spotlight
    this.spotLight = new THREE.SpotLight(0xffffff, 3.5, 12, Math.PI / 6, 0.4, 1.2);
    this.spotLight.position.set(0, 4.0, 0);

    this.scene.add(this.key, this.key.target, this.rimLight, this.edgeLight, this.fill, this.spotLight);
  }

  _initControls() {
    const c = (this.controls = new OrbitControls(this.camera, this.renderer.domElement));
    c.enableDamping = true;
    c.dampingFactor = 0.06;
    c.screenSpacePanning = true;
    c.minDistance = 0.15;
    c.maxDistance = 18;
    c.maxPolarAngle = Math.PI * 0.96;
    c.addEventListener('start', () => {
      this.autoRotate = false;
    });
    c.addEventListener('change', () => (this.dirty = true));
  }

  _bindEvents() {
    const el = this.renderer.domElement;
    this._onDown = (e) => { this._down = { x: e.clientX, y: e.clientY, t: performance.now() }; };
    this._onUp = (e) => {
      const d = this._down;
      this._down = null;
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5 && performance.now() - d.t < 600) this._pick(e);
    };
    el.addEventListener('pointerdown', this._onDown);
    el.addEventListener('pointerup', this._onUp);

    this._onLost = (e) => e.preventDefault();
    this._onRestored = () => (this.dirty = true);
    el.addEventListener('webglcontextlost', this._onLost);
    el.addEventListener('webglcontextrestored', this._onRestored);

    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(this.container);
    this._io = new IntersectionObserver(([entry]) => {
      this.inView = entry.isIntersecting;
      if (this.inView) this.dirty = true;
    });
    this._io.observe(this.container);
  }

  _resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  async load(url, meta, onProgress) {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url, (e) => onProgress?.(e.loaded, e.lengthComputable ? e.total : 0));
    this._setup(gltf, meta);
  }

  _setup(gltf, meta) {
    const model = gltf.scene;
    const extras = [];
    model.traverse((o) => { if (o.isLight || o.isCamera) extras.push(o); });
    extras.forEach((o) => o.removeFromParent());

    this.orient = new THREE.Group();
    this.orient.rotation.x = -Math.PI / 2;
    this.orient.add(model);

    this.stage = new THREE.Group();
    this.stage.scale.setScalar(SCALE);
    this.stage.add(this.orient);
    this.scene.add(this.stage);
    this.model = model;

    // Enhance Materials for Apple / DJI Photorealistic Quality
    model.traverse((o) => {
      if (o.isMesh && o.material) {
        const mat = o.material;
        mat.envMapIntensity = 1.6;
        if (mat.roughness !== undefined) {
          mat.roughness = THREE.MathUtils.clamp(mat.roughness * 0.85, 0.15, 0.9);
        }
        if (mat.metalness !== undefined && mat.metalness > 0.1) {
          mat.metalness = Math.min(1.0, mat.metalness * 1.15);
        }
      }
    });

    const metaById = new Map((meta?.components ?? []).map((c) => [c.id, c]));
    model.traverse((o) => {
      const id = o.userData?.compId;
      if (!id) return;
      const rec = {
        id,
        group: o,
        meshes: [],
        category: o.userData.category,
        meta: metaById.get(id) ?? null,
        basePos: o.position.clone()
      };
      o.traverse((m) => {
        if (m.isMesh) {
          rec.meshes.push(m);
          this.meshToComp.set(m, id);
          this.allMeshes.push(m);
        }
      });
      this.components.set(id, rec);
      if (id === 'PCB') this.pcb = o;
    });

    for (const m of this.allMeshes) {
      m.castShadow = this.shadowsOn;
      if (this.meshToComp.get(m) === 'PCB') m.receiveShadow = this.shadowsOn;
    }

    // Centre the board at the origin
    this.stage.updateMatrixWorld(true);
    const pcbBox = new THREE.Box3().setFromObject(this.pcb ?? model);
    this.stage.position.sub(pcbBox.getCenter(new THREE.Vector3()));
    this.stage.updateMatrixWorld(true);

    // Build Enclosure and Signal Flow Systems
    this.enclosure = createEnclosureLayers(meta?.pcb?.sizeMm ?? [85, 140, 1.51]);
    this.stage.add(this.enclosure.group);

    this.signalFlow = createSignalFlowLines(this.components, this.stage);
    this.stage.add(this.signalFlow.group);

    // Animation clip
    const clip = gltf.animations?.[0];
    if (clip) {
      this.mixer = new THREE.AnimationMixer(model);
      this.action = this.mixer.clipAction(clip);
      this.action.play();
      const c = meta?.clip;
      this.tE = c?.explode ?? this.tE;
      this.tH = c?.hold ?? this.tH;
      this.tR = c?.return ?? this.tR;
      this.tEnd = c?.duration ?? clip.duration;
    }

    this._apply(this.tE);
    this.stage.updateMatrixWorld(true);
    const exp = new THREE.Box3().setFromObject(model);
    this._apply(0);
    this.stage.updateMatrixWorld(true);

    const size = exp.getSize(new THREE.Vector3());
    this._fit.radius = size.length() / 2;
    this._fit.center.set(0, exp.getCenter(new THREE.Vector3()).y * 0.4, 0);
    this.ground.position.y = this.grid.position.y = exp.min.y - 0.25;

    if (this.shadowsOn) {
      const r = this._fit.radius * 1.6;
      const sc = this.key.shadow.camera;
      sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r; sc.near = 0.5; sc.far = 20;
      sc.updateProjectionMatrix();
    }
    this.key.target.position.copy(this._fit.center);
    this.spotLight.target.position.copy(this._fit.center);

    const v = this._defaultView();
    this.camera.position.copy(v.position);
    this.controls.target.copy(v.target);
    this.controls.update();
    this.dirty = true;
    this._emit();
  }

  _defaultView() {
    const { center, radius } = this._fit;
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const dist = (radius / Math.sin(Math.min(vFov, hFov) / 2)) * 0.95;
    const dir = new THREE.Vector3(0.55, 0.45, 0.75).normalize();
    return { position: center.clone().add(dir.multiplyScalar(dist)), target: center.clone() };
  }

  amount() {
    const t = this.t;
    if (t <= this.tE) return t / this.tE;
    if (t <= this.tE + this.tH) return 1;
    return clamp(1 - (t - this.tE - this.tH) / this.tR, 0, 1);
  }

  _apply(t) {
    this.t = clamp(t, 0, this.tEnd - 1e-4);
    this.mixer?.setTime(this.t);
    this.enclosure?.updateExplosion(this.amount());
    this.dirty = true;
  }

  _emit() {
    this.cb.onAnimation?.({
      amount: this.amount(),
      playing: this.mode === 'play',
      mode: this.mode,
      scrollProgress: this.scrollProgress
    });
  }

  setAmount(p) {
    this.mode = 'idle';
    this._apply(clamp(p, 0, 1) * this.tE);
    this._emit();
  }

  /**
   * Scroll-driven storytelling transition (0.0 to 1.0)
   * Converts scroll progress across the customer experience journey
   */
  setScrollProgress(progress) {
    this.scrollProgress = clamp(progress, 0, 1);
    this.mode = 'idle';

    const p = this.scrollProgress;
    const c = this._fit.center;

    // Stage 1: Assembled Hero (0.0 -> 0.25)
    if (p < 0.25) {
      const localP = p / 0.25;
      this._apply(0);
      this.signalFlow?.setVisible(false);
      
      const angle = THREE.MathUtils.lerp(0.8, 1.4, localP);
      this.camera.position.set(Math.cos(angle) * 2.3, 1.4, Math.sin(angle) * 2.3);
      this.controls.target.set(c.x, c.y + 0.05, c.z);
      this.camera.fov = 34;
      this.stage.rotation.y = localP * 0.2;
    }
    // Stage 2: Controlled Layer Separation (0.25 -> 0.55)
    else if (p < 0.55) {
      const localP = (p - 0.25) / 0.3;
      const easeP = easeInOutCubic(localP);
      this._apply(easeP * this.tE);
      this.signalFlow?.setVisible(false);

      const angle = THREE.MathUtils.lerp(1.4, 2.2, localP);
      const dist = THREE.MathUtils.lerp(2.3, 3.1, localP);
      this.camera.position.set(Math.cos(angle) * dist, THREE.MathUtils.lerp(1.4, 2.1, localP), Math.sin(angle) * dist);
      this.controls.target.set(c.x, c.y + 0.15 * easeP, c.z);
      this.stage.rotation.y = 0.2 + localP * 0.25;
    }
    // Stage 3: Architecture & Signal Flow Reveal (0.55 -> 0.8)
    else if (p < 0.8) {
      const localP = (p - 0.55) / 0.25;
      this._apply(this.tE);
      this.signalFlow?.setVisible(true);
      this.signalFlow?.update(performance.now() * 0.001);

      const angle = THREE.MathUtils.lerp(2.2, 2.8, localP);
      this.camera.position.set(Math.cos(angle) * 2.2, 2.1, Math.sin(angle) * 2.2);
      this.controls.target.set(c.x, c.y + 0.1, c.z);
      this.camera.fov = 32;
    }
    // Stage 4: Suspended Strata & Silicon Detail (0.8 -> 1.0)
    else {
      const localP = (p - 0.8) / 0.2;
      this._apply(this.tE);
      this.signalFlow?.setVisible(false);

      const angle = THREE.MathUtils.lerp(2.8, 3.6, localP);
      this.camera.position.set(Math.cos(angle) * 2.8, 1.7, Math.sin(angle) * 2.8);
      this.controls.target.set(c.x, c.y + 0.08, c.z);
      this.camera.fov = 34;
    }

    this.camera.updateProjectionMatrix();
    this.dirty = true;
    this._emit();
  }

  toggleEnclosure(v) {
    if (this.enclosure) {
      this.enclosure.group.visible = v !== undefined ? v : !this.enclosure.group.visible;
      this.dirty = true;
    }
  }

  toggleSignalFlow(v) {
    if (this.signalFlow) {
      const target = v !== undefined ? v : !this.signalFlow.group.visible;
      this.signalFlow.setVisible(target);
      this.dirty = true;
    }
  }

  setColorTheme(theme) {
    this.colorTheme = theme;
    if (theme === 'titanium') {
      this.ground.material.color.setHex(0x1a202c);
      this.key.color.setHex(0xfff7ed);
      this.rimLight.color.setHex(0xfbbf24);
    } else if (theme === 'studio') {
      this.ground.material.color.setHex(0x0f172a);
      this.key.color.setHex(0xffffff);
      this.rimLight.color.setHex(0x93c5fd);
    } else {
      // Obsidian Dark default
      this.ground.material.color.setHex(0x05070a);
      this.key.color.setHex(0xffffff);
      this.rimLight.color.setHex(0x7dd3fc);
    }
    this.dirty = true;
  }

  explode() {
    this.mode = this.mode === 'explode-fwd' ? 'idle' : 'explode-fwd';
    this._emit();
  }

  assemble() {
    this.mode = this.mode === 'explode-back' ? 'idle' : 'explode-back';
    this._emit();
  }

  resetCamera() {
    const v = this._defaultView();
    this._tweenTo(v.position, v.target, 0.7);
  }

  _tweenTo(position, target, dur) {
    this.tweens = [{ t: 0, dur, p0: this.camera.position.clone(), p1: position, g0: this.controls.target.clone(), g1: target }];
  }

  _updateTweens(dt) {
    if (!this.tweens.length) return false;
    const tw = this.tweens[0];
    tw.t = Math.min(tw.t + dt, tw.dur);
    const k = easeInOutCubic(tw.t / tw.dur);
    this.camera.position.lerpVectors(tw.p0, tw.p1, k);
    this.controls.target.lerpVectors(tw.g0, tw.g1, k);
    if (tw.t >= tw.dur) this.tweens = [];
    return true;
  }

  _step(dt) {
    let changed = false;

    // Gentle ambient floating rotation if not actively dragged
    if (this.autoRotate && this.stage && this.mode === 'idle') {
      this.stage.rotation.y += dt * 0.08;
      changed = true;
    }

    if (this.signalFlow?.group?.visible) {
      this.signalFlow.update(performance.now() * 0.001);
      changed = true;
    }

    if (this.mode === 'explode-fwd') {
      let t = this.t + dt * 1.2;
      if (t >= this.tE) { t = this.tE; this.mode = 'idle'; }
      this._apply(t);
      this._emit();
      changed = true;
    } else if (this.mode === 'explode-back') {
      let t = this.t - dt * 1.2;
      if (t <= 0) { t = 0; this.mode = 'idle'; }
      this._apply(t);
      this._emit();
      changed = true;
    }

    return changed;
  }

  _pick(e) {
    if (!this.allMeshes.length) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    this._ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this._ray.setFromCamera(this._ndc, this.camera);
    for (const hit of this._ray.intersectObjects(this.allMeshes, false)) {
      const rec = this.components.get(this.meshToComp.get(hit.object));
      if (rec && rec.group.visible) return this.select(rec.id);
    }
    this.select(null);
  }

  select(id, { focus = false } = {}) {
    if (id && !this.components.has(id)) id = null;
    this._clearHighlight();
    this.selectedId = id;
    if (id) {
      const rec = this.components.get(id);
      for (const m of rec.meshes) {
        m.userData._origMat = m.material;
        const c = m.material.clone();
        c.emissive = new THREE.Color(ACCENT);
        c.emissiveIntensity = id === 'PCB' ? 0.35 : 0.8;
        m.material = c;
        this._hl.push(m);
      }
      this._boxHelper = new THREE.BoxHelper(rec.group, ACCENT);
      this._boxHelper.material.depthTest = false;
      this._boxHelper.renderOrder = 10;
      this.scene.add(this._boxHelper);
      if (focus) this.focus(id);
    }
    this.dirty = true;
    this.cb.onSelect?.(id);
  }

  _clearHighlight() {
    for (const m of this._hl) {
      m.material.dispose();
      m.material = m.userData._origMat;
      delete m.userData._origMat;
    }
    this._hl = [];
    if (this._boxHelper) {
      this._boxHelper.removeFromParent();
      this._boxHelper.geometry.dispose();
      this._boxHelper.material.dispose();
      this._boxHelper = null;
    }
  }

  setVisible(id, v) {
    const rec = this.components.get(id);
    if (!rec) return;
    rec.group.visible = !!v;
    this.dirty = true;
  }
  isVisible(id) { return this.components.get(id)?.group.visible ?? true; }
  setCategoryVisible(category, v) {
    for (const rec of this.components.values()) if (rec.category === category && rec.id !== 'PCB') rec.group.visible = !!v;
    this.dirty = true;
  }
  showAll() { for (const rec of this.components.values()) rec.group.visible = true; this.dirty = true; }

  focus(id) {
    const rec = this.components.get(id);
    if (!rec) return;
    this.autoRotate = false;
    const box = new THREE.Box3().setFromObject(rec.group);
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = clamp(radius * 3.2, 0.35, 1.8);
    this._tweenTo(center.clone().add(dir.multiplyScalar(dist)), center, 0.7);
  }

  _tick() {
    this._raf = requestAnimationFrame(this._tick);
    const dt = Math.min(this._clock.getDelta(), 0.1);
    if (!this.inView || document.hidden) return;
    let need = this.dirty;
    if (this._step(dt)) need = true;
    if (this._updateTweens(dt)) need = true;
    if (this.controls.update()) need = true;
    if (!need) return;

    if (this._boxHelper) this._boxHelper.update();
    if (this.shadowsOn) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._ro?.disconnect();
    this._io?.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this._onDown);
    el.removeEventListener('pointerup', this._onUp);
    el.removeEventListener('webglcontextlost', this._onLost);
    el.removeEventListener('webglcontextrestored', this._onRestored);
    this._clearHighlight();
    this.controls.dispose();
    this.mixer?.stopAllAction();
    const mats = new Set();
    this.scene.traverse((o) => {
      o.geometry?.dispose?.();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m));
    });
    mats.forEach((m) => m.dispose());
    this.envTexture?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    el.remove();
  }
}
