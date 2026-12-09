import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { AssemblyGuide } from './assembly/AssemblyGuide.js';
import { AssemblyPanel } from './assembly/AssemblyPanel.js';
import { InventoryMode } from './inventory/InventoryMode.js';
import { InventoryPanel } from './inventory/InventoryPanel.js';
import { dataManager } from './dataManager.js';

// ─── DOM Helpers ─────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
function escHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── App State ───────────────────────────────────────────────────────────────
let mixer = null;
let stage = null;
let pcb = null;
let assemblyGuide = null;
let assemblyPanel = null;
let inventoryMode = null;
let inventoryPanel = null;
let state = 'assembled'; // assembled | exploding | exploded | assembling
let currentT = 0;
const T_EXPLODE = 2.5;
const ANIM_SPEED = 1.35; // Snappy, responsive animation speed

// Camera Target Animation (Smooth Exponential Damping)
const cameraTargetPos = new THREE.Vector3();
const controlsTargetPos = new THREE.Vector3();
let isCameraAnimating = false;

// ─── Shared Isometric Camera Configuration ──────────────────────────────────
export const ISO_CAMERA_CONFIG = {
  position: new THREE.Vector3(2.55, 1.95, 2.75),
  target: new THREE.Vector3(0, 0, 0),
  fov: 32
};

// Component lookup map: compId (C001..C254) -> THREE.Object3D
const componentMap = new Map();
let activeHighlightedMeshes = [];
let highlightTimer = null;
let beaconObject = null;

// Part Mapping Mode state
let isPartMapModalOpen = false;
let selectedMapCompId = null;
let isUnmappedHighlightActive = false;
let unmappedHighlightedMeshes = [];

// ─── Render On Demand Architecture ──────────────────────────────────────────
let renderRequested = false;

export function requestRender() {
  if (!renderRequested) {
    renderRequested = true;
    requestAnimationFrame(renderFrame);
  }
}

// ─── Gray Theme Presets ──────────────────────────────────────────────────────
const GRAY_TONES = {
  medium: {
    color: 0xcbd0d8, // Studio Neutral Gray (#D9DCE1 / #CBD0D8)
    cssBg: 'radial-gradient(130% 100% at 50% 30%, #d9dce1 0%, #cbd0d8 55%, #bfc4cb 100%)',
    shadowOpacity: 0.22
  },
  light: {
    color: 0xe2e5e9, // Light Soft Gray
    cssBg: 'radial-gradient(130% 100% at 50% 30%, #f0f2f5 0%, #e2e5e9 55%, #d5d9df 100%)',
    shadowOpacity: 0.18
  },
  deep: {
    color: 0x9ca3af, // Deep Slate Gray
    cssBg: 'radial-gradient(130% 100% at 50% 30%, #b8bdc7 0%, #9ca3af 55%, #828996 100%)',
    shadowOpacity: 0.32
  }
};
let currentGrayTone = 'medium';

// ─── 1. High-Performance Renderer & Scene Setup ──────────────────────────────
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: 'high-performance',
  stencil: false,
  depth: true
});

// Performance optimization: Cap pixel ratio at 1.75 to eliminate high-DPI GPU fillrate bottleneck
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

// Shadow Map: 2048x2048 with PCFSoftShadowMap (silky soft shadows, tight shadow frustum)
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(GRAY_TONES.medium.color);

// Studio Environment Reflections
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

// Perspective Camera with tuned near/far (0.1 - 25m) to maximize 24-bit depth precision and eliminate Z-fighting
const camera = new THREE.PerspectiveCamera(ISO_CAMERA_CONFIG.fov, 1, 0.1, 25);
camera.position.copy(ISO_CAMERA_CONFIG.position);

// Orbit Controls with smooth damping
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.zoomToCursor = true;
controls.minDistance = 0.35;
controls.maxDistance = 16;
controls.target.copy(ISO_CAMERA_CONFIG.target);

// Trigger on-demand rendering whenever camera controls change
controls.addEventListener('change', () => {
  updateLightingForCamera(camera.position);
  requestRender();
});

// ─── Studio Lighting Setup ───────────────────────────────────────────────────
const hemiLight = new THREE.HemisphereLight(0xffffff, 0xcbd0d8, 0.85);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
keyLight.position.set(3.5, 6.0, 3.5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 1.0;
keyLight.shadow.camera.far = 12.0;
keyLight.shadow.camera.left = -1.5;
keyLight.shadow.camera.right = 1.5;
keyLight.shadow.camera.top = 1.5;
keyLight.shadow.camera.bottom = -1.5;
keyLight.shadow.bias = -0.0001;
keyLight.shadow.normalBias = 0.02;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xe5e7eb, 0.75);
fillLight.position.set(-3.5, 2.5, -3.0);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xf97316, 0.45);
rimLight.position.set(-3.0, 2.0, 2.5);
scene.add(rimLight);

// Bottom Lighting for Underneath & Step 1 Views
const bottomLight = new THREE.DirectionalLight(0xffffff, 1.35);
bottomLight.position.set(2.5, -5.0, 2.5);
bottomLight.visible = false;
scene.add(bottomLight);

const bottomFillLight = new THREE.DirectionalLight(0xcbd0d8, 0.75);
bottomFillLight.position.set(-2.5, -4.5, -2.5);
bottomFillLight.visible = false;
scene.add(bottomFillLight);

// Table Contact Shadow Ground Plane
const groundMat = new THREE.ShadowMaterial({ opacity: GRAY_TONES.medium.shadowOpacity });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.06;
ground.receiveShadow = true;
scene.add(ground);

function updateLightingForCamera(camPos) {
  if (!camPos) return;
  const targetY = controls ? controls.target.y : 0;
  const isBelow = camPos.y < (targetY - 0.05);
  if (bottomLight.visible !== isBelow) {
    bottomLight.visible = isBelow;
    bottomFillLight.visible = isBelow;
    ground.visible = !isBelow;
    requestRender();
  }
}

// ─── Gray Tone Switcher Logic ────────────────────────────────────────────────
function setGrayTone(toneKey) {
  const preset = GRAY_TONES[toneKey];
  if (!preset) return;
  currentGrayTone = toneKey;

  scene.background.setHex(preset.color);
  hemiLight.groundColor.setHex(preset.color);
  groundMat.opacity = preset.shadowOpacity;

  const appEl = document.getElementById('app');
  if (appEl) appEl.style.background = preset.cssBg;

  $$('.btn-gray').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-tone') === toneKey);
  });

  requestRender();
}

function initGrayPicker() {
  $$('.btn-gray').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tone = btn.getAttribute('data-tone');
      setGrayTone(tone);
    });
  });
}

// ─── 3D Highlight Beacon Ring ────────────────────────────────────────────────
function createBeacon() {
  const group = new THREE.Group();

  const ringGeom = new THREE.RingGeometry(0.025, 0.038, 32);
  ringGeom.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xea580c,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.85
  });
  const ringMesh = new THREE.Mesh(ringGeom, ringMat);
  group.add(ringMesh);

  const pulseGeom = new THREE.RingGeometry(0.042, 0.048, 32);
  pulseGeom.rotateX(-Math.PI / 2);
  const pulseMat = new THREE.MeshBasicMaterial({
    color: 0xf97316,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.45
  });
  const pulseMesh = new THREE.Mesh(pulseGeom, pulseMat);
  pulseMesh.name = 'pulse';
  group.add(pulseMesh);

  const pinGeom = new THREE.CylinderGeometry(0.002, 0.002, 0.05, 8);
  pinGeom.translate(0, 0.025, 0);
  const pinMat = new THREE.MeshBasicMaterial({ color: 0xea580c });
  const pinMesh = new THREE.Mesh(pinGeom, pinMat);
  group.add(pinMesh);

  const sphereGeom = new THREE.SphereGeometry(0.006, 16, 16);
  sphereGeom.translate(0, 0.05, 0);
  const sphereMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const sphereMesh = new THREE.Mesh(sphereGeom, sphereMat);
  group.add(sphereMesh);

  group.visible = false;
  scene.add(group);
  return group;
}
beaconObject = createBeacon();

// ─── Window Resize Handler (Debounced with rAF) ──────────────────────────────
let resizePending = false;
function resize() {
  if (!resizePending) {
    resizePending = true;
    requestAnimationFrame(() => {
      resizePending = false;
      const w = window.innerWidth;
      const h = window.innerHeight;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    });
  }
}
window.addEventListener('resize', resize);
resize();

// ─── WebGL Context Loss / Restore Handling ──────────────────────────────────
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  console.warn('WebGL context lost. Rendering paused.');
}, false);

canvas.addEventListener('webglcontextrestored', () => {
  console.info('WebGL context restored. Re-rendering scene.');
  requestRender();
}, false);

// ─── Mode Definitions & State Management ─────────────────────────────────────
const MODE_DEFS = {
  assemble: {
    label: 'Assembled View',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
  },
  explode: {
    label: 'Exploded View',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
  },
  assemblyGuide: {
    label: 'Assembly Guide',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>'
  },
  schematic: {
    label: 'Schematic & Directory',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="8" height="8" rx="1.5"/><rect x="14" y="2" width="8" height="8" rx="1.5"/><rect x="2" y="14" width="8" height="8" rx="1.5"/><path d="M14 18h8M18 14v8"/></svg>'
  },
  inventory: {
    label: 'Inventory',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>'
  }
};

let currentAppMode = 'assemble'; // assemble | explode | assemblyGuide | schematic | inventory
let openSchematicDrawer = () => {};
let closeSchematicDrawer = () => {};

function renderModeDropdownOptions() {
  const menu = $('topRightModeMenu');
  if (!menu) return;
  menu.innerHTML = '';

  // Menu Header: uppercase "VIEW MODE"
  const header = document.createElement('div');
  header.className = 'top-mode-menu-header';
  header.textContent = 'VIEW MODE';
  menu.appendChild(header);

  const allModes = ['assemble', 'explode', 'assemblyGuide', 'schematic', 'inventory'];
  // Show the other 4 modes in open dropdown menu
  const otherModes = allModes.filter((m) => m !== currentAppMode);

  otherModes.forEach((mKey) => {
    const def = MODE_DEFS[mKey];
    const btn = document.createElement('button');
    btn.className = 'top-mode-item';
    btn.setAttribute('data-mode', mKey);
    btn.setAttribute('role', 'menuitem');
    btn.innerHTML = `
      <span class="top-mode-item-icon">${def.icon}</span>
      <span class="top-mode-item-text">${def.label}</span>
    `;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setAppMode(mKey);
    });
    menu.appendChild(btn);
  });
}

function updateModeButtonUI(modeKey) {
  const def = MODE_DEFS[modeKey];
  if (!def) return;
  const labelEl = $('modeBtnLabel');
  const iconEl = $('modeBtnIcon');
  if (labelEl) labelEl.textContent = def.label;
  if (iconEl) iconEl.innerHTML = def.icon;
  renderModeDropdownOptions();
}

function toggleTopRightModeMenu() {
  const menu = $('topRightModeMenu');
  const btn = $('topRightModeBtn');
  if (!menu || !btn) return;
  const isOpen = menu.classList.contains('open');
  if (isOpen) {
    closeTopRightModeMenu();
  } else {
    renderModeDropdownOptions();
    menu.style.display = 'flex';
    requestAnimationFrame(() => {
      menu.classList.add('open');
      btn.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
    });
  }
}

function closeTopRightModeMenu() {
  const menu = $('topRightModeMenu');
  const btn = $('topRightModeBtn');
  if (menu) {
    menu.classList.remove('open');
    setTimeout(() => {
      if (!menu.classList.contains('open')) {
        menu.style.display = 'none';
      }
    }, 150);
  }
  if (btn) {
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
  }
}

function setAppMode(targetMode, triggeredByPanelClose = false) {
  if (currentAppMode === targetMode && !triggeredByPanelClose) {
    closeTopRightModeMenu();
    return;
  }

  currentAppMode = targetMode;
  closeTopRightModeMenu();

  // Mutual exclusivity: deactivate other panels/modes
  if (targetMode !== 'assemblyGuide' && assemblyGuide?.isActive) {
    assemblyGuide.deactivate();
  }

  if (targetMode !== 'schematic') {
    closeSchematicDrawer();
  }

  if (targetMode !== 'inventory') {
    inventoryPanel?.hide();
    inventoryMode?.disable();
  }

  if (targetMode === 'assemble') {
    triggerAssemble();
    assemblyPanel?.showAssembledPartsList();
  } else if (targetMode === 'explode') {
    triggerExplode();
    assemblyPanel?.hide();
  } else if (targetMode === 'assemblyGuide') {
    if (assemblyGuide && !assemblyGuide.isActive) {
      assemblyGuide.activate();
    }
  } else if (targetMode === 'schematic') {
    assemblyPanel?.hide();
    openSchematicDrawer();
  } else if (targetMode === 'inventory') {
    assemblyPanel?.hide();
    hideComponentDetail();
    clearActiveHighlights();
    if (mixer && currentT > 0) {
      mixer.setTime(0);
      currentT = 0;
      state = 'assembled';
    }
    inventoryMode?.enable();
    inventoryPanel?.show();
    setHUD('INVENTORY MODE', 'assembled');
  }

  updateModeButtonUI(targetMode);
  requestRender();
}

// ─── HUD & Controls Helpers ──────────────────────────────────────────────────
function setHUD(text, dotClass) {
  const txt = $('statusText');
  const dot = $('statusDot');
  if (txt) txt.textContent = text;
  if (dot) dot.className = `status-dot ${dotClass}`;
}

function setButtonActive(which) {
  if (['assemble', 'explode', 'assemblyGuide', 'schematic', 'inventory'].includes(which)) {
    updateModeButtonUI(which);
  }
}

// ─── Floating Toast Alerts ───────────────────────────────────────────────────
export function showToast(message, type = 'info') {
  const container = $('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `daq-toast ${type}`;
  toast.innerHTML = `
    <span>${message}</span>
  `;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(20px)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ─── Model Loading with Real-time Monotonic Progress Bar ─────────────────────
let currentProgress = 0;
function setBar(pct) {
  const b = $('loadBar');
  if (!b) return;
  const rounded = Math.round(Math.min(100, Math.max(0, pct)));
  if (rounded > currentProgress) {
    currentProgress = rounded;
    b.style.width = `${currentProgress}%`;
  }
}

async function boot() {
  setBar(12);

  // Wire retry button to reload
  $('loadingRetry')?.addEventListener('click', () => {
    window.location.reload();
  });

  // 1. Initialize central DataManager
  await dataManager.init();
  setBar(25);

  // 2. Setup GLTF loader with LoadingManager, Draco, and Meshopt decompression
  const loadingManager = new THREE.LoadingManager();

  loadingManager.onProgress = (url, itemsLoaded, itemsTotal) => {
    const pct = Math.min(95, Math.max(25, Math.round((itemsLoaded / itemsTotal) * 90)));
    setBar(pct);
  };

  loadingManager.onError = (url) => {
    console.error('LoadingManager error on asset:', url);
  };

  const dracoLoader = new DRACOLoader(loadingManager);
  dracoLoader.setDecoderPath('/draco/');

  const loader = new GLTFLoader(loadingManager);
  loader.setDRACOLoader(dracoLoader);
  loader.setMeshoptDecoder(MeshoptDecoder);

  loader.load(
    '/DAQ_board.glb',

    (gltf) => {
      setBar(98);
      requestAnimationFrame(() => {
        try {
          setupModel(gltf);
          setBar(100);

          // Render initial frame while stage is positioned
          requestRender();

          // Reveal stage smoothly
          if (stage) {
            stage.visible = true;
          }
          requestRender();

          // Reveal UI and smoothly fade out minimal loading screen
          $('appUI')?.classList.add('ready');
          setTimeout(() => {
            $('loading')?.classList.add('done');
            dracoLoader.dispose(); // Free worker memory
          }, 300);
        } catch (err) {
          console.error('setupModel error:', err);
          const btn = $('loadingRetry');
          if (btn) btn.style.display = 'block';
        }
      });
    },

    (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(95, Math.max(25, Math.round((evt.loaded / evt.total) * 92)));
        setBar(pct);
      } else if (evt.loaded > 0) {
        const estimatedTotal = 2695480;
        const pct = Math.min(95, Math.max(25, Math.round((evt.loaded / estimatedTotal) * 88)));
        setBar(pct);
      }
    },

    (err) => {
      console.error('GLTF loading error:', err);
      const btn = $('loadingRetry');
      if (btn) btn.style.display = 'block';
    }
  );
}

// ─── Optimized Model Setup & Material Polish ─────────────────────────────────
function setupModel(gltf) {
  const gltfScene = gltf.scene;

  // Remove exporter lights / cameras
  const extras = [];
  gltfScene.traverse((o) => { if (o.isLight || o.isCamera) extras.push(o); });
  extras.forEach((o) => o.removeFromParent());

  // Explicit Mesh Classification: BOARD vs PARTS
  let boardNodesCount = 0;
  let partNodesCount = 0;

  gltfScene.traverse((o) => {
    const cid = o.userData?.compId;
    const name = (o.name || '').toLowerCase();
    const isBoard = cid === 'PCB' || o.userData?.isPCB || name.includes('pcb') || name.includes('board');

    if (isBoard) {
      if (!pcb) pcb = o;
      o.visible = true;
      boardNodesCount++;
    } else if (cid && cid.startsWith('C')) {
      componentMap.set(cid, o);
      partNodesCount++;
    }
  });

  console.log(`[Classification] Explicit Mesh Separation: BOARD = ${boardNodesCount} nodes, PARTS = ${partNodesCount} components (from parts.json).`);

  // Performance Optimization: Only key structural objects cast shadows
  gltfScene.traverse((o) => {
    if (!o.isMesh) return;

    const name = (o.name || '').toLowerCase();
    const parentName = (o.parent?.name || '').toLowerCase();
    const isPassive = name.startsWith('r_') || name.startsWith('c_') || parentName.startsWith('r_') || parentName.startsWith('c_');

    o.receiveShadow = true;
    o.castShadow = !isPassive; // Skips shadow-pass on 190+ tiny passives for max FPS

    const mats = Array.isArray(o.material) ? o.material : [o.material];

    mats.forEach((m) => {
      if (!m) return;
      m.side = THREE.DoubleSide; // Render double-sided for board substrate and components from all angles

      if (m.roughness !== undefined && m.roughness < 0.2) {
        m.roughness = 0.48;
      }
      m.envMapIntensity = 0.35;

      // PCB Solder Mask
      if (o.userData?.compId === 'PCB' || name.includes('pcb') || parentName.includes('pcb')) {
        m.color.setHex(0x133e29);
        m.roughness = 0.55;
        m.metalness = 0.04;
      }
      // Integrated Circuits
      else if (
        name.includes('lqfp') || parentName.includes('lqfp') ||
        name.includes('w5500') || parentName.includes('w5500') ||
        name.includes('hx711') || parentName.includes('hx711') ||
        name.includes('soic') || parentName.includes('soic') ||
        name.includes('sot-23') || parentName.includes('sot-23') ||
        name.includes('lm76003') || parentName.includes('lm76003') ||
        name.includes('tlv9062') || parentName.includes('tlv9062')
      ) {
        if (name.includes('part 2') || name.includes('pin') || name.includes('lead')) {
          m.color.setHex(0xd1d5db);
          m.metalness = 0.85;
          m.roughness = 0.25;
        } else {
          m.color.setHex(0x1c1e23);
          m.roughness = 0.62;
          m.metalness = 0.05;
        }
      }
      // RJ45 Ethernet Connector
      else if (name.includes('hr911105a') || parentName.includes('hr911105a')) {
        if (name.includes('part') || name.includes('shield')) {
          m.color.setHex(0x848d98);
          m.metalness = 0.78;
          m.roughness = 0.32;
        }
      }
      // XT60 Power Connector
      else if (name.includes('xt60') || parentName.includes('xt60')) {
        if (name.includes('contact') || name.includes('pin')) {
          m.color.setHex(0xeab308);
          m.metalness = 0.9;
          m.roughness = 0.2;
        } else {
          m.color.setHex(0xf59e0b);
          m.roughness = 0.45;
          m.metalness = 0.0;
        }
      }
      // USB-C Receptacle
      else if (name.includes('usb') || parentName.includes('usb')) {
        m.color.setHex(0x94a3b8);
        m.metalness = 0.82;
        m.roughness = 0.28;
      }
      // Barrel Jack
      else if (name.includes('barreljack') || parentName.includes('barreljack')) {
        m.color.setHex(0x18181b);
        m.roughness = 0.55;
        m.metalness = 0.05;
      }
      // JST PH Shrouded Headers
      else if (name.includes('ph-sm4') || parentName.includes('ph-sm4') || name.includes('s4b') || name.includes('s2b')) {
        if (name.includes('pin') || name.includes('contact')) {
          m.color.setHex(0xf59e0b);
          m.metalness = 0.85;
          m.roughness = 0.2;
        } else {
          m.color.setHex(0xd5dde5);
          m.roughness = 0.65;
          m.metalness = 0.0;
        }
      }
    });
  });

  // Stage Setup: Scale from meter units to world units
  stage = new THREE.Group();
  stage.scale.setScalar(10);
  stage.visible = false; // Kept hidden until setup is complete to eliminate visual pop-in

  const orient = new THREE.Group();
  orient.rotation.x = -Math.PI / 2; // Normal Z -> Y
  orient.add(gltfScene);
  stage.add(orient);
  scene.add(stage);

  // Center the PCB at origin
  stage.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(stage);
  const center = box.getCenter(new THREE.Vector3());
  stage.position.sub(center);
  stage.updateMatrixWorld(true);

  // AnimationMixer for Exploded View Cycle
  const clip = gltf.animations?.[0];
  if (clip) {
    mixer = new THREE.AnimationMixer(gltfScene);
    const action = mixer.clipAction(clip);
    action.play();
    mixer.setTime(0);
  }

  // Initialize Assembly Guide & Soldering Timeline Engine
  assemblyGuide = new AssemblyGuide({
    scene,
    camera,
    controls,
    componentMap,
    pcb,
    dataManager,
    requestRender,
    animateCameraTo,
    setHUD,
    setButtonActive
  });
  assemblyGuide.init();

  assemblyPanel = new AssemblyPanel({
    guide: assemblyGuide,
    dataManager,
    showToast,
    requestRender
  });

  inventoryMode = new InventoryMode({
    scene,
    camera,
    controls,
    compCache: assemblyGuide.compCache,
    pcb,
    dataManager,
    requestRender
  });

  inventoryPanel = new InventoryPanel({
    dataManager,
    inventoryMode,
    onHighlightBomParts: (bomId, specificRef) => {
      // Highlights 3D meshes and updates floating icon+text badge WITHOUT moving camera
      inventoryMode?.setSelectedHighlight(bomId, specificRef || null);
      requestRender();
    },
    onClose: () => {
      setAppMode(state === 'exploded' ? 'explode' : 'assemble', true);
    },
    showToast
  });

  // Bind all user interactions
  bindControls();
  bindCameraPresets();
  bindPartSearch();
  bindSchematicDrawer();
  bindPartMappingModal();
  bindShortcutsModal();
  initGrayPicker();

  setHUD('ASSEMBLED VIEW', 'assembled');
  updateModeButtonUI('assemble');
  currentAppMode = 'assemble';
  window.focusAndHighlightPart = focusAndHighlightPart;

  // Ensure default Iso camera preset button is marked active
  $$('.btn-cam-preset').forEach((b) => b.classList.remove('active'));
  document.querySelector('.btn-cam-preset[data-cam="iso"]')?.classList.add('active');

  requestRender();
}

// ─── Camera Tweening & Component Highlighting ────────────────────────────────
function animateCameraTo(targetLookAt, targetEye) {
  controlsTargetPos.copy(targetLookAt);
  cameraTargetPos.copy(targetEye);
  isCameraAnimating = true;
  requestRender();
}

function resetCameraView() {
  if (camera.near !== 0.1) {
    camera.near = 0.1;
    camera.updateProjectionMatrix();
  }
  if (controls) {
    controls.minDistance = 0.8;
  }
  if (assemblyGuide && assemblyGuide.isActive) {
    assemblyGuide.resetToCurrentStepCamera();
    hideComponentDetail();
    clearActiveHighlights();
    return;
  }

  animateCameraTo(ISO_CAMERA_CONFIG.target, ISO_CAMERA_CONFIG.position);
  $$('.btn-cam-preset').forEach((b) => b.classList.remove('active'));
  document.querySelector('.btn-cam-preset[data-cam="iso"]')?.classList.add('active');
  hideComponentDetail();
  clearActiveHighlights();
}

function clearActiveHighlights() {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
  activeHighlightedMeshes.forEach(({ mesh, originalEmissive, originalEmissiveIntensity }) => {
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m) => {
        m.emissive.copy(originalEmissive);
        m.emissiveIntensity = originalEmissiveIntensity;
      });
    }
  });
  activeHighlightedMeshes = [];
  if (beaconObject) beaconObject.visible = false;

  $$('.part-card').forEach((c) => c.classList.remove('active'));
  requestRender();
}

export function focusAndHighlightPart(ref, explicitCompId = null, options = {}) {
  const cleanRef = (ref || '').trim();
  const part = (explicitCompId ? dataManager.getPartByCompId(explicitCompId) : null)
    || (cleanRef ? dataManager.getPartByRef(cleanRef) : null);
  const compId = explicitCompId || (part ? (part.id || dataManager.getCompIdForRef(cleanRef)) : dataManager.getCompIdForRef(cleanRef));

  clearActiveHighlights();

  if (cleanRef) {
    $$(`.part-card[data-ref="${cleanRef}"]`).forEach((c) => c.classList.add('active'));
  } else if (compId) {
    $$(`.part-card[data-comp-id="${compId}"]`).forEach((c) => c.classList.add('active'));
  }

  if (!compId || !componentMap.has(compId)) {
    // Show detail in card even if 3D mapping is not yet established
    showComponentDetail(part, compId);
    return;
  }

  const targetObj = componentMap.get(compId);
  targetObj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(targetObj);
  const worldPos = box.getCenter(new THREE.Vector3());
  const boxSize = box.getSize(new THREE.Vector3());

  const isBottomSide = part?.side
    ? part.side === 'bottom'
    : (worldPos.y < -0.004);

  if (beaconObject) {
    const beaconY = isBottomSide ? (box.min.y - 0.008) : (box.max.y + 0.008);
    beaconObject.position.set(worldPos.x, beaconY, worldPos.z);
    beaconObject.visible = true;
  }

  targetObj.traverse((o) => {
    if (o.isMesh && o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        activeHighlightedMeshes.push({
          mesh: o,
          originalEmissive: m.emissive.clone(),
          originalEmissiveIntensity: m.emissiveIntensity || 0
        });
        m.emissive.setHex(0xea580c);
        m.emissiveIntensity = 0.85;
      });
    }
  });

  // Never move or flip the camera when Map Parts modal is active (unless explicitly requested)
  if (!isPartMapModalOpen || options.forceMoveCamera) {
    const span = Math.max(boxSize.x, boxSize.y, boxSize.z, 0.025);
    const dist = Math.min(1.15, Math.max(0.32, span * 3.8));
    const curTarget = controls ? controls.target : new THREE.Vector3();
    const curOffset = camera.position.clone().sub(curTarget);
    let azRad = Math.atan2(curOffset.x, curOffset.z);
    if (!Number.isFinite(azRad) || Math.hypot(curOffset.x, curOffset.z) < 0.02) {
      azRad = Math.PI * 0.22;
    }
    const elevDeg = Math.max(-82, Math.min(82, isBottomSide ? -50 : 50));
    const phi = THREE.MathUtils.degToRad(elevDeg);
    const cosPhi = Math.cos(phi);
    const offset = new THREE.Vector3(
      dist * cosPhi * Math.sin(azRad),
      dist * Math.sin(phi),
      dist * cosPhi * Math.cos(azRad)
    );
    const nextNear = Math.max(0.005, Math.min(0.1, dist * 0.05));
    if (Math.abs(camera.near - nextNear) > 1e-4) {
      camera.near = nextNear;
      camera.updateProjectionMatrix();
    }
    if (controls) {
      controls.minDistance = 0.14;
    }
    const newEye = worldPos.clone().add(offset);
    animateCameraTo(worldPos, newEye);
  }

  showComponentDetail(part, compId);

  highlightTimer = setTimeout(() => {
    clearActiveHighlights();
  }, 4500);

  requestRender();
}

function showComponentDetail(part, compId) {
  const card = $('compDetailCard');
  if (!card) return;

  const ref = (part?.reference || (compId ? dataManager.getRefForCompId(compId) : '') || '').trim();
  const titleParts = [];
  if (part?.value) titleParts.push(part.value);
  if (part?.mpn && part.mpn !== part.value) titleParts.push(part.mpn);
  if (part?.manufacturer) titleParts.push(part.manufacturer);
  const title = part?.display_name || titleParts.join(' · ');

  const catParts = [];
  if (part?.type) catParts.push(part.type);
  if (part?.sheet) catParts.push(part.sheet);
  if (part?.footprint) catParts.push(part.footprint);
  if (part?.side) catParts.push(part.side === 'bottom' ? 'Bottom' : 'Top');
  const cat = catParts.join(' · ');

  const descParts = [];
  if (part?.description) descParts.push(part.description);
  if (part?.function && part.function !== part.description) descParts.push(part.function);
  const desc = descParts.join(' — ');

  $('cardBadge').textContent = ref;
  $('cardTitle').textContent = title;
  $('cardCat').textContent = cat;
  $('cardDesc').textContent = desc;

  // Render Connected Nets & Connector Pinout
  const netsWrap = $('cardNets');
  if (netsWrap) {
    netsWrap.innerHTML = '';
    const nets = ref ? dataManager.getNetsForRef(ref) : [];
    if (nets.length > 0) {
      nets.forEach((n) => {
        const pill = document.createElement('span');
        pill.className = 'net-badge-pill';
        pill.innerHTML = `
          <span class="net-badge-dot" style="background:${n.color}"></span>
          <span>${escHtml(n.net)}</span>
        `;
        netsWrap.appendChild(pill);
      });
    } else if (Array.isArray(part?.nets) && part.nets.length > 0) {
      part.nets.forEach((netName) => {
        const pill = document.createElement('span');
        pill.className = 'net-badge-pill';
        pill.innerHTML = `
          <span class="net-badge-dot" style="background:#3b82f6"></span>
          <span>${escHtml(netName)}</span>
        `;
        netsWrap.appendChild(pill);
      });
    }
    if (Array.isArray(part?.pin_names) && part.pin_names.length > 0) {
      const pinListEl = document.createElement('div');
      pinListEl.className = 'card-pin-list';
      pinListEl.innerHTML = part.pin_names
        .map((pin) => `<span class="net-badge-pill"><span class="net-badge-dot" style="background:#f97316"></span><span>${escHtml(pin)}</span></span>`)
        .join('');
      netsWrap.appendChild(pinListEl);
    }
  }

  // Render Mapping Action
  const mapActionWrap = $('cardMapAction');
  if (mapActionWrap) {
    mapActionWrap.innerHTML = '';
    const mappedCompId = compId || (part ? dataManager.getCompIdForRef(part.reference) : null);

    if (mappedCompId) {
      mapActionWrap.innerHTML = `
        <span class="comp-map-status-pill">3D Mesh: <strong>${mappedCompId}</strong></span>
        <button class="btn-card-map" id="btnEditMapping" type="button">Edit Mapping</button>
      `;
      $('btnEditMapping')?.addEventListener('click', () => {
        openPartMapModal(mappedCompId, ref);
      });
    } else {
      mapActionWrap.innerHTML = `
        <span class="comp-map-status-pill" style="color:#ef4444">Not mapped in 3D</span>
        <button class="btn-card-map" id="btnEditMapping" type="button">Map Part</button>
      `;
      $('btnEditMapping')?.addEventListener('click', () => {
        openPartMapModal(null, ref);
      });
    }
  }

  card.style.display = 'flex';
}

function hideComponentDetail() {
  const card = $('compDetailCard');
  if (card) card.style.display = 'none';
}

// ─── Camera Presets (Top, Bottom, Iso, Front) ────────────────────────────────
function bindCameraPresets() {
  $$('.btn-cam-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = btn.getAttribute('data-cam');
      $$('.btn-cam-preset').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');

      const lookAt = ISO_CAMERA_CONFIG.target.clone();
      let eye = ISO_CAMERA_CONFIG.position.clone();

      if (type === 'top') {
        eye.set(0, 2.3, 0.001);
      } else if (type === 'bottom') {
        eye.set(0, -2.3, 0.001);
      } else if (type === 'iso') {
        eye.copy(ISO_CAMERA_CONFIG.position);
      } else if (type === 'front') {
        eye.set(0, 0.35, 2.6);
      }

      animateCameraTo(lookAt, eye);
    });
  });
}

// ─── Quick Part Search in Topbar ─────────────────────────────────────────────
function bindPartSearch() {
  const searchInput = $('partSearchInput');
  const dropdown = $('searchDropdown');
  const clearBtn = $('searchClear');

  if (!searchInput || !dropdown) return;

  function handleSearch() {
    const q = searchInput.value.trim().toLowerCase();
    if (!q) {
      dropdown.style.display = 'none';
      if (clearBtn) clearBtn.style.display = 'none';
      return;
    }

    if (clearBtn) clearBtn.style.display = 'block';

    const matches = dataManager.parts.filter((p) => {
      const compId = p.id || dataManager.getCompIdForRef(p.reference);
      if (!compId || !componentMap.has(compId)) return false;

      const haystack = [
        p.reference, p.value, p.mpn, p.manufacturer,
        p.description, p.function, p.footprint
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(q);
    }).slice(0, 8);

    dropdown.innerHTML = '';
    if (matches.length === 0) {
      dropdown.innerHTML = '<div style="padding:8px 12px; font-size:11px; color:var(--text-muted)">No matching parts found.</div>';
    } else {
      matches.forEach((part) => {
        const item = document.createElement('div');
        item.className = 'search-item';
        const pRef = part.reference || '';
        const pName = [part.value || part.mpn || '', part.footprint].filter(Boolean).join(' · ');
        const pSheet = part.sheet ? part.sheet.split(':')[0] : '';
        item.innerHTML = `
          <div class="search-item-left">
            <span class="search-item-ref">${escHtml(pRef)}</span>
            <span class="search-item-name">${escHtml(pName)}</span>
          </div>
          <span class="search-item-sheet">${escHtml(pSheet)}</span>
        `;
        item.addEventListener('click', () => {
          focusAndHighlightPart(part.reference, part.id);
          dropdown.style.display = 'none';
          searchInput.value = part.reference || part.value || '';
        });
        dropdown.appendChild(item);
      });
    }

    dropdown.style.display = 'flex';
  }

  searchInput.addEventListener('input', handleSearch);
  searchInput.addEventListener('focus', handleSearch);

  clearBtn?.addEventListener('click', () => {
    searchInput.value = '';
    dropdown.style.display = 'none';
    clearBtn.style.display = 'none';
  });

  document.addEventListener('click', (e) => {
    if (!searchInput.contains(e.target) && !dropdown.contains(e.target)) {
      dropdown.style.display = 'none';
    }
  });
}

// ─── 4-Sheet KiCad Schematic Drawer & Lazy PDF.js Viewer ──────────────────────
function bindSchematicDrawer() {
  const toggleBtn = $('btnSchematic');
  const drawer = $('schematicDrawer');
  const closeBtn = $('drawerClose');

  let currentSheetId = '1';
  let pdfViewer = null;
  let pdfViewerPromise = null;

  const viewportEl = $('schematicViewport');
  const titleEl = $('schematicSheetTitle');
  const zoomText = $('zoomLevelText');
  const loadingBarEl = $('schematicPdfProgress');

  async function ensurePdfViewer() {
    if (pdfViewer) return pdfViewer;
    if (!pdfViewerPromise) {
      pdfViewerPromise = import('./schematic/PdfSchematicViewer.js').then(({ PdfSchematicViewer }) => {
        pdfViewer = new PdfSchematicViewer({
          viewportEl,
          toolbarTitleEl: titleEl,
          zoomTextEl: zoomText,
          loadingBarEl,
          onLocatePart: (ref) => {
            focusAndHighlightPart(ref);
          },
          onSheetTitlesLoaded: (titles) => {
            Object.entries(titles).forEach(([pageNum, label]) => {
              const tab = document.querySelector(`.schematic-tab[data-sheet="${pageNum}"]`);
              if (tab && label) {
                tab.title = label;
              }
            });
          },
          showToast
        });
        return pdfViewer;
      });
    }
    return pdfViewerPromise;
  }

  async function switchSheet(sheetId) {
    currentSheetId = String(sheetId || '1');

    $$('.schematic-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-sheet') === currentSheetId);
    });

    const sheetFilter = $('partSheetFilter');
    if (sheetFilter) {
      sheetFilter.value = `Sheet ${currentSheetId}`;
      renderPartDirectory();
    }

    if (pdfViewer) {
      await pdfViewer.showPage(Number(currentSheetId));
    }
  }

  // Bind Sheet Tabs
  $$('.schematic-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const sheetId = tab.getAttribute('data-sheet');
      switchSheet(sheetId);
    });
  });

  // Open / Close Drawer (PDF.js is lazy-loaded only when the panel opens)
  openSchematicDrawer = async () => {
    if (drawer) drawer.classList.add('open');
    if (toggleBtn) toggleBtn.classList.add('open');
    renderPartDirectory();

    const viewer = await ensurePdfViewer();
    if (viewer) {
      await viewer.showPage(Number(currentSheetId));
    }
  };

  closeSchematicDrawer = () => {
    if (drawer) drawer.classList.remove('open');
    if (toggleBtn) toggleBtn.classList.remove('open');
  };

  toggleBtn?.addEventListener('click', () => {
    drawer.classList.contains('open') ? setAppMode(state === 'exploded' ? 'explode' : 'assemble') : setAppMode('schematic');
  });

  closeBtn?.addEventListener('click', () => {
    closeSchematicDrawer();
    if (currentAppMode === 'schematic') {
      setAppMode(state === 'exploded' ? 'explode' : 'assemble', true);
    }
  });

  $('cardClose')?.addEventListener('click', () => {
    hideComponentDetail();
    clearActiveHighlights();
  });

  // Filter and Directory Rendering
  function renderPartDirectory() {
    const list = $('partDirectoryList');
    if (!list) return;

    const filterText = ($('partFilterInput')?.value || '').toLowerCase();
    const sheetFilter = $('partSheetFilter')?.value || 'all';

    const parts = dataManager.parts.filter((p) => {
      // Strictly exclude any component not mapped to a 3D mesh on the board
      const compId = p.id || dataManager.getCompIdForRef(p.reference);
      if (!compId || !componentMap.has(compId)) return false;

      const haystack = [
        p.reference, p.value, p.mpn, p.manufacturer,
        p.description, p.function, p.footprint
      ].filter(Boolean).join(' ').toLowerCase();
      const pSheet = (p.sheet || '').toLowerCase();

      const matchesText = !filterText || haystack.includes(filterText);
      const matchesSheet = sheetFilter === 'all' || pSheet.includes(sheetFilter.toLowerCase());
      return matchesText && matchesSheet;
    });

    list.innerHTML = '';
    if (parts.length === 0) {
      list.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:10px 0;">No matching components found.</div>';
      return;
    }

    parts.forEach((p) => {
      const card = document.createElement('div');
      card.className = 'part-card';
      if (p.reference) card.setAttribute('data-ref', p.reference);
      if (p.id) card.setAttribute('data-comp-id', p.id);

      const pRef = p.reference || '-';
      const pName = [p.value || p.mpn || '', p.type || '', p.footprint || ''].filter(Boolean).join(' · ');
      const pSheet = p.sheet ? p.sheet.split(':')[0] : '';
      const pDetail = p.description || p.function || '';

      card.innerHTML = `
        <div class="part-card-top">
          <span class="part-chip orange">${escHtml(pRef)}</span>
          <span class="part-name">${escHtml(pName)}</span>
          <span class="part-sheet-badge">${escHtml(pSheet)}</span>
          <span class="part-action-hint">Locate ➔</span>
        </div>
        <div class="part-detail">${escHtml(pDetail)}</div>
      `;

      card.addEventListener('click', () => {
        focusAndHighlightPart(p.reference, p.id);
      });

      list.appendChild(card);
    });
  }

  $('partFilterInput')?.addEventListener('input', renderPartDirectory);
  $('partSheetFilter')?.addEventListener('change', renderPartDirectory);

  // CSV Export Button
  $('btnExportCSV')?.addEventListener('click', () => {
    dataManager.exportPartsCSV();
    showToast('Exported verified parts directory to CSV', 'success');
  });

  renderPartDirectory();
}

// ─── 3D Part Mapping Modal & Workflow ────────────────────────────────────────
function openPartMapModal(preselectCompId = null, preselectRef = null) {
  const modal = $('partMapModal');
  if (!modal) return;

  isPartMapModalOpen = true;
  modal.style.display = 'flex';

  populatePartMapModalUI(preselectCompId, preselectRef);
}

function closePartMapModal() {
  const modal = $('partMapModal');
  if (modal) modal.style.display = 'none';
  isPartMapModalOpen = false;
}

function populatePartMapModalUI(preselectCompId = null, preselectRef = null) {
  selectedMapCompId = preselectCompId || selectedMapCompId;

  const compIdEl = $('pmSelectedCompId');
  const currentMapEl = $('pmCurrentMapping');
  const refSelect = $('pmRefSelect');

  if (compIdEl) {
    compIdEl.textContent = selectedMapCompId ? selectedMapCompId : 'None (Click part on 3D board)';
  }

  if (currentMapEl) {
    if (selectedMapCompId) {
      const mappedRef = dataManager.getRefForCompId(selectedMapCompId);
      currentMapEl.textContent = mappedRef ? `${mappedRef} (Verified)` : 'Unmapped';
      currentMapEl.style.color = mappedRef ? 'var(--orange)' : 'var(--text-muted)';
    } else {
      currentMapEl.textContent = '—';
      currentMapEl.style.color = 'var(--text-muted)';
    }
  }

  if (refSelect) {
    refSelect.innerHTML = '<option value="">-- Choose Schematic Reference --</option>';
    const schematicParts = [...dataManager.parts].sort((a, b) =>
      String(a.reference || '').localeCompare(String(b.reference || ''), undefined, { numeric: true })
    );
    schematicParts.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.reference;
      const pRef = p.reference || p.id;
      const pName = p.value || p.mpn || p.description || pRef;
      const pSheet = (p.sheet || 'Sheet 1').split(':')[0];
      opt.textContent = `${pRef} — ${pName} (${pSheet})`;
      if (preselectRef && p.reference.toLowerCase() === preselectRef.toLowerCase()) {
        opt.selected = true;
      }
      refSelect.appendChild(opt);
    });
  }

  // Non-blocking bottom-side indicator without flipping the camera
  const bottomHint = $('pmBottomHint');
  if (bottomHint) {
    const selPart = selectedMapCompId
      ? dataManager.getPartByCompId(selectedMapCompId)
      : (preselectRef ? dataManager.getPartByRef(preselectRef) : null);
    const isBottom = selPart?.side === 'bottom';
    const cameraAbove = camera && controls ? (camera.position.y >= controls.target.y) : true;
    bottomHint.hidden = !(isBottom && cameraAbove);
  }

  // Update Stats & Unmapped Queue
  const stats = dataManager.getMappingStats();
  if ($('pmMappedStat')) $('pmMappedStat').textContent = `Mapped: ${stats.mapped} / ${stats.total}`;
  if ($('pmUnmappedStat')) $('pmUnmappedStat').textContent = `Unmapped: ${stats.unmapped.length}`;

  const queueEl = $('pmUnmappedQueue');
  if (queueEl) {
    if (stats.unmapped.length === 0) {
      queueEl.innerHTML = `<div class="pm-queue-ok">All ${stats.total} components are mapped 1-to-1.</div>`;
    } else {
      const itemsHtml = stats.unmapped.slice(0, 24).map((u) =>
        `<button type="button" class="pm-queue-pill" data-ref="${escHtml(u.reference)}" data-comp-id="${escHtml(u.id || '')}">${escHtml(u.reference)}</button>`
      ).join('');
      queueEl.innerHTML = `<div class="pm-queue-label">Unmapped queue (${stats.unmapped.length}):</div><div class="pm-queue-pills">${itemsHtml}</div>`;
      queueEl.querySelectorAll('.pm-queue-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cid = btn.getAttribute('data-comp-id') || null;
          const r = btn.getAttribute('data-ref') || null;
          populatePartMapModalUI(cid, r);
        });
      });
    }
  }
}

function bindPartMappingModal() {
  $('closePartMap')?.addEventListener('click', closePartMapModal);

  window.addEventListener('daq-open-part-map', () => {
    openPartMapModal();
  });

  // Map Part Action
  $('pmBtnSaveMapping')?.addEventListener('click', () => {
    if (!selectedMapCompId) {
      alert('Please click a part on the 3D board to select it first.');
      return;
    }
    const ref = $('pmRefSelect')?.value;
    if (!ref) {
      alert('Please choose a KiCad schematic reference from the dropdown.');
      return;
    }

    dataManager.setMapping(selectedMapCompId, ref);
    populatePartMapModalUI(selectedMapCompId, ref);
    showToast(`✓ Mapped mesh ${selectedMapCompId} to ${ref}`, 'success');
  });

  // Unmap Action
  $('pmBtnUnmap')?.addEventListener('click', () => {
    if (!selectedMapCompId) return;
    dataManager.removeMapping(selectedMapCompId);
    populatePartMapModalUI(selectedMapCompId, null);
    showToast(`Unmapped mesh ${selectedMapCompId}`, 'info');
  });

  // Highlight Unmapped Key Parts Toggle
  $('pmToggleHighlightUnmapped')?.addEventListener('change', (e) => {
    toggleUnmappedHighlights(e.target.checked);
  });

  // Export JSON
  $('pmBtnExportJSON')?.addEventListener('click', () => {
    dataManager.exportMappingJSON();
    showToast('Exported part mappings JSON', 'success');
  });

  // Import JSON
  $('pmFileInput')?.addEventListener('change', async (e) => {
    if (e.target.files && e.target.files[0]) {
      try {
        await dataManager.importMappingJSON(e.target.files[0]);
        populatePartMapModalUI();
        showToast('Successfully imported part mappings', 'success');
      } catch (err) {
        alert('Invalid mappings file: ' + err.message);
      }
    }
  });

  // Reset Defaults
  $('pmBtnResetMappings')?.addEventListener('click', () => {
    if (confirm('Reset part mappings to factory defaults?')) {
      dataManager.resetMappings();
      populatePartMapModalUI();
      showToast('Part mappings reset to defaults', 'info');
    }
  });

  // Explicit "View bottom" button inside Map Parts modal (never auto-flips)
  $('pmViewBottomBtn')?.addEventListener('click', () => {
    const refVal = $('pmRefSelect')?.value || null;
    if (selectedMapCompId || refVal) {
      focusAndHighlightPart(refVal, selectedMapCompId, { forceMoveCamera: true });
    } else {
      animateCameraTo(ISO_CAMERA_CONFIG.target, new THREE.Vector3(0.45, -1.65, 0.45));
    }
    if ($('pmBottomHint')) $('pmBottomHint').hidden = true;
  });
}

function toggleUnmappedHighlights(enable) {
  isUnmappedHighlightActive = enable;

  if (!enable) {
    unmappedHighlightedMeshes.forEach(({ mesh, originalEmissive, originalIntensity }) => {
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => {
          m.emissive.copy(originalEmissive);
          m.emissiveIntensity = originalIntensity;
        });
      }
    });
    unmappedHighlightedMeshes = [];
    requestRender();
    return;
  }

  // Find all unmapped components
  componentMap.forEach((obj, compId) => {
    const isMapped = !!dataManager.getRefForCompId(compId);
    if (!isMapped) {
      obj.traverse((o) => {
        if (o.isMesh && o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => {
            unmappedHighlightedMeshes.push({
              mesh: o,
              originalEmissive: m.emissive.clone(),
              originalIntensity: m.emissiveIntensity || 0
            });
            m.emissive.setHex(0xeab308); // Amber highlight for unmapped
            m.emissiveIntensity = 0.65;
          });
        }
      });
    }
  });

  requestRender();
}

// ─── Shortcuts Help Modal ────────────────────────────────────────────────────
function bindShortcutsModal() {
  $('btnShortcutsHelp')?.addEventListener('click', () => {
    $('shortcutsModal').style.display = 'flex';
  });
  $('closeShortcuts')?.addEventListener('click', () => {
    $('shortcutsModal').style.display = 'none';
  });
}

// ─── Primary Controls & Animation Logic ──────────────────────────────────────
function triggerExplode() {
  if (state === 'exploding' || state === 'exploded') return;
  state = 'exploding';
  setHUD('EXPLODING VIEW…', 'exploding');
  updateModeButtonUI('explode');
  requestRender();
}

function triggerAssemble() {
  if (state === 'assembling' || state === 'assembled') return;
  state = 'assembling';
  setHUD('ASSEMBLING TO ORIGIN…', 'assembling');
  updateModeButtonUI('assemble');
  requestRender();
}

function bindControls() {
  // ─── Top-Right Step-by-Step Assembly Manual PDF Button ───
  $('topRightManualBtn')?.addEventListener('click', async () => {
    try {
      showToast('Generating Step-by-Step Assembly Manual PDF…', 'info');
      const { exportAssemblyGuidePDF } = await import('./pdf/PdfExportService.js');
      await exportAssemblyGuidePDF(dataManager, { captureBoardIso: window.captureDAQ3DSnapshot });
      showToast('Downloaded Step-by-Step Assembly Manual PDF', 'success');
    } catch (err) {
      console.error('Manual PDF export error:', err);
      showToast('Failed to generate Assembly Manual PDF', 'error');
    }
  });

  // ─── Top-Right Mode Switcher Controls ───
  $('topRightModeBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleTopRightModeMenu();
  });

  // Close top-right mode menu on outside click
  document.addEventListener('click', (e) => {
    const wrap = $('topRightModeWrap');
    if (wrap && !wrap.contains(e.target)) {
      closeTopRightModeMenu();
    }
  });

  // Legacy fallback button listeners if present
  $('bExplode')?.addEventListener('click', () => setAppMode('explode'));
  $('bAssemble')?.addEventListener('click', () => setAppMode('assemble'));
  $('bAssemblyGuide')?.addEventListener('click', () => setAppMode(assemblyGuide?.isActive ? 'assemble' : 'assemblyGuide'));

  window.addEventListener('assembly-guide-activated', () => {
    document.body.classList.add('guide-mode-active');
    assemblyPanel?.show();
    closeSchematicDrawer();
    updateModeButtonUI('assemblyGuide');
    requestRender();
  });

  window.addEventListener('assembly-guide-deactivated', () => {
    document.body.classList.remove('guide-mode-active');
    if (currentAppMode === 'assemblyGuide') {
      setAppMode(state === 'exploded' ? 'explode' : 'assemble', true);
    } else if (currentAppMode === 'assemble') {
      assemblyPanel?.showAssembledPartsList();
    } else {
      assemblyPanel?.hide();
    }
    requestRender();
  });

  // Net Explorer Highlighting
  window.addEventListener('daq-highlight-net', (e) => {
    const { net, color } = e.detail;
    clearActiveHighlights();

    const partsOnNet = dataManager.getPartsForNet(net);
    const colorHex = color ? parseInt(color.replace('#', '0x'), 16) : 0x3b82f6;

    let highlightedCount = 0;
    partsOnNet.forEach((p) => {
      const compId = dataManager.getCompIdForRef(p.reference);
      if (compId && componentMap.has(compId)) {
        const obj = componentMap.get(compId);
        obj.traverse((o) => {
          if (o.isMesh && o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => {
              activeHighlightedMeshes.push({
                mesh: o,
                originalEmissive: m.emissive.clone(),
                originalEmissiveIntensity: m.emissiveIntensity || 0
              });
              m.emissive.setHex(colorHex);
              m.emissiveIntensity = 0.85;
            });
          }
        });
        highlightedCount++;
      }
    });

    requestRender();
    showToast(`Highlighting ${highlightedCount} parts on net ${net}`, 'info');
  });

  // Route Validation Events
  window.addEventListener('daq-route-warning', (e) => {
    showToast(e.detail.warning, 'warning');
  });
  window.addEventListener('daq-route-success', (e) => {
    showToast(e.detail.message, 'success');
  });

  $('btnResetView')?.addEventListener('click', resetCameraView);

  window.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;

    if (e.code === 'Space') {
      e.preventDefault();
      if (assemblyGuide && assemblyGuide.isActive) {
        // Spacebar steps through the assembly sequence instead of a single jump
        if (assemblyGuide.currentStep < assemblyGuide.totalSteps) {
          assemblyGuide.nextStep();
        } else {
          assemblyGuide.goToStep(1, true);
        }
      } else {
        (state === 'assembled' || state === 'assembling') ? setAppMode('explode') : setAppMode('assemble');
      }
    }
    if (e.code === 'ArrowRight' && assemblyGuide && assemblyGuide.isActive) {
      e.preventDefault();
      if (assemblyGuide.activeDemoPartId) {
        assemblyPanel?.nextPart();
      } else {
        assemblyGuide.nextStep();
      }
      return;
    }
    if (e.code === 'ArrowLeft' && assemblyGuide && assemblyGuide.isActive) {
      e.preventDefault();
      if (assemblyGuide.activeDemoPartId) {
        assemblyPanel?.prevPart();
      } else {
        assemblyGuide.prevStep();
      }
      return;
    }
    if (e.code === 'Escape') {
      closeTopRightModeMenu();
      closePartMapModal();
      $('shortcutsModal').style.display = 'none';
      hideComponentDetail();
      clearActiveHighlights();
      if (assemblyGuide && assemblyGuide.isActive && assemblyGuide.activeDemoPartId) {
        assemblyGuide.stopPartSolderDemo();
        return;
      }
      if (currentAppMode === 'assemblyGuide' || currentAppMode === 'schematic' || currentAppMode === 'inventory') {
        setAppMode(state === 'exploded' ? 'explode' : 'assemble');
      }
    }
  });

  // 3D Raycasting: Direct clicking on 3D PCB parts
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();

  canvas.addEventListener('click', (evt) => {
    const rect = canvas.getBoundingClientRect();
    mouse.x = ((evt.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((evt.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const intersects = raycaster.intersectObjects(stage.children, true);

    if (intersects.length > 0) {
      let cur = intersects[0].object;
      let clickedCompId = null;

      while (cur && cur !== stage) {
        if (cur.userData?.compId) {
          clickedCompId = cur.userData.compId;
          break;
        }
        cur = cur.parent;
      }

      if (clickedCompId) {
        // In Assembly Guide mode only: start in-place part solder demo without moving camera or shifting board
        if (assemblyGuide && assemblyGuide.isActive) {
          assemblyGuide.startPartSolderDemo(clickedCompId);
          return;
        }

        if (inventoryMode && inventoryMode.isActive) {
          const pMeta = dataManager.getPartByCompId(clickedCompId);
          if (pMeta?.bom_id) {
            inventoryMode.setSelectedHighlight(pMeta.bom_id, pMeta.reference);
            if (inventoryPanel) {
              inventoryPanel.focusedBomId = pMeta.bom_id;
              inventoryPanel.expandedBomIds.add(pMeta.bom_id);
              inventoryPanel.render();
            }
          }
          return;
        }

        // If Part Mapping Modal is open, set as selected mesh for mapping
        if (isPartMapModalOpen) {
          selectedMapCompId = clickedCompId;
          const mappedRef = dataManager.getRefForCompId(clickedCompId);
          populatePartMapModalUI(clickedCompId, mappedRef);

          // Flash highlight on selected mesh
          const targetObj = componentMap.get(clickedCompId);
          if (targetObj) {
            targetObj.traverse((o) => {
              if (o.isMesh && o.material) {
                const mats = Array.isArray(o.material) ? o.material : [o.material];
                mats.forEach((m) => {
                  const orig = m.emissive.clone();
                  m.emissive.setHex(0xf97316);
                  m.emissiveIntensity = 0.9;
                  setTimeout(() => {
                    m.emissive.copy(orig);
                    m.emissiveIntensity = 0;
                    requestRender();
                  }, 400);
                });
              }
            });
            requestRender();
          }
          return;
        }

        // Regular Part Inspector click
        const mappedRef = dataManager.getRefForCompId(clickedCompId);
        if (mappedRef) {
          focusAndHighlightPart(mappedRef, clickedCompId);
        } else {
          showComponentDetail(null, clickedCompId);
        }
      }
    }
  });
}

// ─── On-Demand Render Loop (0 FPS at Idle, Smooth 60 FPS when Active) ────────
const clock = new THREE.Clock();

function renderFrame() {
  renderRequested = false;
  const dt = Math.min(clock.getDelta(), 0.05);
  let needsNextFrame = false;

  // 1. Smooth Camera Tweening
  if (isCameraAnimating) {
    const factor = 1.0 - Math.exp(-dt * 6.5);
    camera.position.lerp(cameraTargetPos, factor);
    controls.target.lerp(controlsTargetPos, factor);
    if (camera.position.distanceTo(cameraTargetPos) < 0.002 && controls.target.distanceTo(controlsTargetPos) < 0.002) {
      camera.position.copy(cameraTargetPos);
      controls.target.copy(controlsTargetPos);
      isCameraAnimating = false;
    } else {
      needsNextFrame = true;
    }
  }

  // 2. Beacon Pulsing
  if (beaconObject && beaconObject.visible) {
    const pulse = beaconObject.getObjectByName('pulse');
    if (pulse) {
      const s = 1.0 + Math.sin(clock.getElapsedTime() * 5.0) * 0.18;
      pulse.scale.set(s, s, s);
    }
    needsNextFrame = true;
  }

  // 3. Exploded View Animation Mixer
  if (mixer) {
    if (state === 'exploding') {
      currentT = Math.min(currentT + dt * ANIM_SPEED, T_EXPLODE);
      mixer.setTime(currentT);
      if (currentT >= T_EXPLODE) {
        state = 'exploded';
        setHUD('EXPLODED VIEW', 'exploded');
        if (currentAppMode === 'explode') updateModeButtonUI('explode');
      } else {
        needsNextFrame = true;
      }
    } else if (state === 'assembling') {
      currentT = Math.max(currentT - dt * ANIM_SPEED, 0);
      mixer.setTime(currentT);
      if (currentT <= 0) {
        state = 'assembled';
        setHUD('ASSEMBLED VIEW', 'assembled');
        if (currentAppMode === 'assemble') updateModeButtonUI('assemble');
      } else {
        needsNextFrame = true;
      }
    }
  }

  // 4. Assembly Guide & Solder Demo Animation Engine
  if (assemblyGuide && (assemblyGuide.isActive || (assemblyGuide.solderDemo && (assemblyGuide.solderDemo.isActive || assemblyGuide.solderDemo.isCompleted)))) {
    const guideNeedsFrame = assemblyGuide.update(dt);
    if (guideNeedsFrame) {
      needsNextFrame = true;
    }
  }

  // 5. OrbitControls Damping: controls.update() returns true while damping/rotating!
  const controlsMoving = controls.update();
  if (controlsMoving) {
    needsNextFrame = true;
  }

  // 6. Update lighting for current camera angle (bottom lights when viewed from underneath)
  updateLightingForCamera(camera.position);

  // Render Scene
  renderer.render(scene, camera);

  // If ongoing animation, damping, or drawing requires continued frames, schedule next tick
  if (needsNextFrame) {
    requestRender();
  }
}

// 3D Snapshot helper for Per-Part PDF export
window.captureDAQ3DSnapshot = function captureDAQ3DSnapshot() {
  try {
    if (!renderer || !scene || !camera) return null;
    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');
    return dataUrl && dataUrl.startsWith('data:image/') ? dataUrl : null;
  } catch (e) {
    return null;
  }
};

window.addEventListener('beforeunload', () => {
  try {
    assemblyGuide?.dispose?.();
    inventoryMode?.dispose?.();
    scene.traverse((obj) => {
      if (obj.isMesh) {
        obj.geometry?.dispose?.();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m?.dispose?.());
      }
    });
    renderer?.dispose?.();
  } catch (_err) {
    // Ignore cleanup errors during unload
  }
});

// Initial draw and boot
requestRender();
boot();
