import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { TraceMode } from './trace/TraceMode.js';
import { dataManager } from './dataManager.js';

// ─── DOM Helpers ─────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// ─── App State ───────────────────────────────────────────────────────────────
let mixer = null;
let stage = null;
let pcb = null;
let traceMode = null;
let state = 'assembled'; // assembled | exploding | exploded | assembling
let currentT = 0;
const T_EXPLODE = 2.5;
const ANIM_SPEED = 1.35; // Snappy, responsive animation speed

// Camera Target Animation (Smooth Exponential Damping)
const cameraTargetPos = new THREE.Vector3();
const controlsTargetPos = new THREE.Vector3();
let isCameraAnimating = false;
const defaultCameraPos = new THREE.Vector3(2.4, 1.7, 2.7);
const defaultControlsTarget = new THREE.Vector3(0, 0, 0);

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

// Performance optimization: Cap pixel ratio at 1.5 to eliminate high-DPI GPU fillrate bottleneck
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

// Shadow Map: 512x512 with PCFShadowMap (crisp shadows, high FPS)
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(GRAY_TONES.medium.color);

// Studio Environment Reflections
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

// Perspective Camera
const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 100);
camera.position.copy(defaultCameraPos);

// Orbit Controls with smooth damping
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.zoomToCursor = true;
controls.minDistance = 0.35;
controls.maxDistance = 16;
controls.target.copy(defaultControlsTarget);

// Trigger on-demand rendering whenever camera controls change
controls.addEventListener('change', requestRender);

// ─── Studio Lighting Setup ───────────────────────────────────────────────────
const hemiLight = new THREE.HemisphereLight(0xffffff, 0xcbd0d8, 0.85);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
keyLight.position.set(3.5, 6.0, 3.5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(512, 512);
keyLight.shadow.camera.near = 0.1;
keyLight.shadow.camera.far = 20;
keyLight.shadow.camera.left = -3.5;
keyLight.shadow.camera.right = 3.5;
keyLight.shadow.camera.top = 3.5;
keyLight.shadow.camera.bottom = -3.5;
keyLight.shadow.bias = -0.0004;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xe5e7eb, 0.75);
fillLight.position.set(-3.5, 2.5, -3.0);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xf97316, 0.45);
rimLight.position.set(-3.0, 2.0, 2.5);
scene.add(rimLight);

// Table Contact Shadow Ground Plane
const groundMat = new THREE.ShadowMaterial({ opacity: GRAY_TONES.medium.shadowOpacity });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.06;
ground.receiveShadow = true;
scene.add(ground);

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

// ─── Window Resize Handler ───────────────────────────────────────────────────
function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  requestRender();
}
window.addEventListener('resize', resize);
resize();

// ─── HUD & Controls Helpers ──────────────────────────────────────────────────
function setHUD(text, dotClass) {
  const txt = $('statusText');
  const dot = $('statusDot');
  if (txt) txt.textContent = text;
  if (dot) dot.className = `status-dot ${dotClass}`;
}

function setButtonActive(which) {
  $('bExplode')?.classList.toggle('active', which === 'explode');
  $('bAssemble')?.classList.toggle('active', which === 'assemble');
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

// ─── Model Loading with Real-time Progress Bar ───────────────────────────────
function setBar(pct, details = '') {
  const b = $('loadBar');
  const p = $('loadPercent');
  const d = $('loadText');
  const rounded = Math.round(Math.min(100, Math.max(0, pct)));
  if (b) b.style.width = `${rounded}%`;
  if (p) p.textContent = `${rounded}%`;
  if (d && details) d.textContent = details;
}

async function boot() {
  setBar(8, 'Loading verified schematic data…');

  // 1. Initialize central DataManager
  await dataManager.init();

  setBar(20, 'Connecting to 3D pipeline…');

  // 2. Initialize Trace Mode orchestrator
  traceMode = new TraceMode({
    scene,
    camera,
    renderer,
    controls,
    pcbNode: null,
    stage,
    container: $('app')
  });

  // 3. Setup GLTF loader with Draco and Meshopt decompression
  const loader = new GLTFLoader();
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('/draco/');
  loader.setDRACOLoader(dracoLoader);
  loader.setMeshoptDecoder(MeshoptDecoder);

  loader.load(
    '/DAQ_board.glb',

    (gltf) => {
      setBar(100, 'Decompressing geometry & assembling scene…');
      requestAnimationFrame(() => {
        try {
          setupModel(gltf);
          setBar(100, 'Ready');
          requestRender();
          setTimeout(() => {
            $('loading')?.classList.add('done');
            dracoLoader.dispose(); // Free worker memory
          }, 250);
        } catch (err) {
          console.error('setupModel error:', err);
          setBar(100, 'Model setup error: ' + err.message);
        }
      });
    },

    (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(98, Math.max(20, Math.round((evt.loaded / evt.total) * 95)));
        const loadedMB = (evt.loaded / (1024 * 1024)).toFixed(1);
        const totalMB = (evt.total / (1024 * 1024)).toFixed(1);
        setBar(pct, `Loading Draco geometry ${loadedMB} MB / ${totalMB} MB`);
      } else if (evt.loaded > 0) {
        const estimatedTotal = 2695480;
        const pct = Math.min(95, Math.max(20, Math.round((evt.loaded / estimatedTotal) * 90)));
        const loadedMB = (evt.loaded / (1024 * 1024)).toFixed(1);
        setBar(pct, `Loading Draco geometry ${loadedMB} MB (${pct}%)`);
      }
    },

    (err) => {
      console.error('GLTF loading error:', err);
      setBar(0, 'Could not load 3D model file.\nEnsure the dev server is active.');
      const btn = $('loadingRetry');
      if (btn) btn.style.display = 'inline-flex';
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

  // Traverse and index all component nodes by compId
  gltfScene.traverse((o) => {
    if (o.userData?.compId) {
      componentMap.set(o.userData.compId, o);
    }
    if (o.userData?.compId === 'PCB' || o.name?.includes('PCB')) {
      pcb = o;
    }
  });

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

  // Bind TraceMode directly to PCB node so layer planes follow animation
  if (pcb && traceMode) {
    traceMode.setPcbNode(pcb);
    traceMode.setStage(stage, dataManager);
  }

  // AnimationMixer for Exploded View Cycle
  const clip = gltf.animations?.[0];
  if (clip) {
    mixer = new THREE.AnimationMixer(gltfScene);
    const action = mixer.clipAction(clip);
    action.play();
    mixer.setTime(0);
  }

  // Bind all user interactions
  bindControls();
  bindCameraPresets();
  bindPartSearch();
  bindSchematicDrawer();
  bindPartMappingModal();
  bindShortcutsModal();
  initGrayPicker();

  setHUD('ASSEMBLED VIEW', 'assembled');
  setButtonActive('assemble');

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
  animateCameraTo(defaultControlsTarget, defaultCameraPos);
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

export function focusAndHighlightPart(ref, explicitCompId = null) {
  const part = dataManager.getPartByRef(ref);
  const compId = explicitCompId || (part ? dataManager.getCompIdForRef(ref) : null);

  clearActiveHighlights();

  $$(`.part-card[data-ref="${ref}"]`).forEach((c) => c.classList.add('active'));

  if (!compId || !componentMap.has(compId)) {
    // Show detail in card even if 3D mapping is not yet established
    showComponentDetail(part, compId);
    return;
  }

  const targetObj = componentMap.get(compId);
  targetObj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(targetObj);
  const worldPos = box.getCenter(new THREE.Vector3());

  if (beaconObject) {
    beaconObject.position.set(worldPos.x, worldPos.y + 0.005, worldPos.z);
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

  const offset = new THREE.Vector3(0.45, 0.55, 0.55);
  const newEye = worldPos.clone().add(offset);
  animateCameraTo(worldPos, newEye);

  showComponentDetail(part, compId);

  highlightTimer = setTimeout(() => {
    clearActiveHighlights();
  }, 4500);

  requestRender();
}

function showComponentDetail(part, compId) {
  const card = $('compDetailCard');
  if (!card) return;

  const ref = part ? part.reference : (dataManager.getRefForCompId(compId) || 'UNMAPPED');
  const title = part ? part.name : (compId ? `CAD Node ${compId}` : 'Unmapped Part');
  const cat = part ? part.sheet : '3D Geometry';
  const desc = part ? part.function : 'This component does not have a confirmed schematic designator yet.';

  $('cardBadge').textContent = ref;
  $('cardTitle').textContent = title;
  $('cardCat').textContent = cat;
  $('cardDesc').textContent = desc;

  // Render Connected Nets
  const netsWrap = $('cardNets');
  if (netsWrap) {
    netsWrap.innerHTML = '';
    const nets = dataManager.getNetsForRef(ref);
    if (nets.length > 0) {
      nets.forEach((n) => {
        const pill = document.createElement('span');
        pill.className = 'net-badge-pill';
        pill.innerHTML = `
          <span class="net-badge-dot" style="background:${n.color}"></span>
          <span>${n.net}</span>
        `;
        netsWrap.appendChild(pill);
      });
    } else {
      netsWrap.innerHTML = '<span style="font-size:10px; color:var(--text-muted);">None listed in netlist</span>';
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

      const lookAt = new THREE.Vector3(0, 0, 0);
      let eye = defaultCameraPos.clone();

      if (type === 'top') {
        eye.set(0, 2.3, 0.001);
      } else if (type === 'bottom') {
        eye.set(0, -2.3, 0.001);
      } else if (type === 'iso') {
        eye.set(2.4, 1.7, 2.7);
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
      return (
        p.reference.toLowerCase().includes(q) ||
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.function && p.function.toLowerCase().includes(q))
      );
    }).slice(0, 8);

    dropdown.innerHTML = '';
    if (matches.length === 0) {
      dropdown.innerHTML = '<div style="padding:8px 12px; font-size:11px; color:var(--text-muted)">No matching parts found.</div>';
    } else {
      matches.forEach((part) => {
        const item = document.createElement('div');
        item.className = 'search-item';
        item.innerHTML = `
          <div class="search-item-left">
            <span class="search-item-ref">${part.reference}</span>
            <span class="search-item-name">${part.name}</span>
          </div>
          <span class="search-item-sheet">${part.sheet.split(':')[0]}</span>
        `;
        item.addEventListener('click', () => {
          focusAndHighlightPart(part.reference);
          dropdown.style.display = 'none';
          searchInput.value = part.reference;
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

// ─── 4-Sheet KiCad Schematic Drawer & Pan/Zoom Engine ─────────────────────────
function bindSchematicDrawer() {
  const toggleBtn = $('btnSchematic');
  const drawer = $('schematicDrawer');
  const closeBtn = $('drawerClose');

  const sheets = {
    '1': {
      title: 'Sheet 1: Root / MCU + Connectors + LDOs',
      src: '/schematics/sheet1_mcu.jpg'
    },
    '2': {
      title: 'Sheet 2: Sensors / HX711 x3 + TLV9062 Op-Amps',
      src: '/schematics/sheet2_sensors.png'
    },
    '3': {
      title: 'Sheet 3: Ethernet (W5500) + CAN (TJA1051T)',
      src: '/schematics/sheet3_ethernet_can.png'
    },
    '4': {
      title: 'Sheet 4: Buck Converter (LM76003 12V->5V)',
      src: '/schematics/sheet4_buck_converter.png'
    }
  };

  let currentSheetId = '1';

  // Zoom & Pan state
  let zoom = 1.0;
  let panX = 0;
  let panY = 0;
  let isPanning = false;
  let startX = 0;
  let startY = 0;

  const stageEl = $('schematicStage');
  const viewportEl = $('schematicViewport');
  const imgEl = $('schematicImg');
  const titleEl = $('schematicSheetTitle');
  const zoomText = $('zoomLevelText');

  function updateTransform() {
    if (stageEl) {
      stageEl.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    }
    if (zoomText) {
      zoomText.textContent = `${Math.round(zoom * 100)}%`;
    }
  }

  function resetZoomPan() {
    zoom = 1.0;
    panX = 0;
    panY = 0;
    updateTransform();
  }

  function switchSheet(sheetId) {
    const s = sheets[sheetId];
    if (!s) return;
    currentSheetId = sheetId;

    if (titleEl) titleEl.textContent = s.title;
    if (imgEl) imgEl.src = s.src;

    $$('.schematic-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.getAttribute('data-sheet') === sheetId);
    });

    const sheetFilter = $('partSheetFilter');
    if (sheetFilter) {
      sheetFilter.value = `Sheet ${sheetId}`;
      renderPartDirectory();
    }

    resetZoomPan();
  }

  // Bind Sheet Tabs
  $$('.schematic-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const sheetId = tab.getAttribute('data-sheet');
      switchSheet(sheetId);
    });
  });

  // Zoom Buttons
  $('btnZoomIn')?.addEventListener('click', () => {
    zoom = Math.min(4.0, zoom + 0.25);
    updateTransform();
  });
  $('btnZoomOut')?.addEventListener('click', () => {
    zoom = Math.max(0.4, zoom - 0.25);
    updateTransform();
  });
  $('btnZoomReset')?.addEventListener('click', resetZoomPan);

  // Pan Events (Drag to pan)
  viewportEl?.addEventListener('mousedown', (e) => {
    isPanning = true;
    startX = e.clientX - panX;
    startY = e.clientY - panY;
    viewportEl.classList.add('grabbing');
  });

  window.addEventListener('mousemove', (e) => {
    if (!isPanning) return;
    panX = e.clientX - startX;
    panY = e.clientY - startY;
    updateTransform();
  });

  window.addEventListener('mouseup', () => {
    if (isPanning) {
      isPanning = false;
      viewportEl?.classList.remove('grabbing');
    }
  });

  // Wheel to Zoom
  viewportEl?.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.85;
    zoom = Math.max(0.4, Math.min(4.0, zoom * factor));
    updateTransform();
  }, { passive: false });

  // Open / Close Drawer
  function openDrawer() {
    drawer.classList.add('open');
    toggleBtn.classList.add('open');
    renderPartDirectory();
  }
  function closeDrawer() {
    drawer.classList.remove('open');
    toggleBtn.classList.remove('open');
  }

  toggleBtn?.addEventListener('click', () => {
    drawer.classList.contains('open') ? closeDrawer() : openDrawer();
  });
  closeBtn?.addEventListener('click', closeDrawer);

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
      const matchesText = (
        p.reference.toLowerCase().includes(filterText) ||
        (p.name && p.name.toLowerCase().includes(filterText)) ||
        (p.function && p.function.toLowerCase().includes(filterText))
      );

      const matchesSheet = sheetFilter === 'all' || p.sheet.toLowerCase().includes(sheetFilter.toLowerCase());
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
      card.setAttribute('data-ref', p.reference);

      card.innerHTML = `
        <div class="part-card-top">
          <span class="part-chip orange">${p.reference}</span>
          <span class="part-name">${p.name}</span>
          <span class="part-sheet-badge">${p.sheet.split(':')[0]}</span>
          <span class="part-action-hint">Locate ➔</span>
        </div>
        <div class="part-detail">${p.function}</div>
      `;

      card.addEventListener('click', () => {
        focusAndHighlightPart(p.reference);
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
    dataManager.parts.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.reference;
      opt.textContent = `${p.reference} — ${p.name} (${p.sheet.split(':')[0]})`;
      if (preselectRef && p.reference.toLowerCase() === preselectRef.toLowerCase()) {
        opt.selected = true;
      }
      refSelect.appendChild(opt);
    });
  }

  // Update Stats
  const stats = dataManager.getMappingStats();
  if ($('pmMappedStat')) $('pmMappedStat').textContent = `Mapped: ${stats.mapped} / ${stats.total}`;
  if ($('pmUnmappedStat')) $('pmUnmappedStat').textContent = `Unmapped: ${stats.unmapped.length}`;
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
  setButtonActive('explode');
  requestRender();
}

function triggerAssemble() {
  if (state === 'assembling' || state === 'assembled') return;
  state = 'assembling';
  setHUD('ASSEMBLING TO ORIGIN…', 'assembling');
  setButtonActive('assemble');
  requestRender();
}

function bindControls() {
  $('bExplode')?.addEventListener('click', triggerExplode);
  $('bAssemble')?.addEventListener('click', triggerAssemble);

  // Trace Mode Toggle Button
  $('bTrace')?.addEventListener('click', () => {
    if (traceMode) {
      const isActive = traceMode.toggle();
      $('bTrace').classList.toggle('active', isActive);
      requestRender();
    }
  });

  window.addEventListener('trace-panel-closed', () => {
    $('bTrace')?.classList.remove('active');
    requestRender();
  });

  window.addEventListener('trace-mode-deactivated', () => {
    $('bTrace')?.classList.remove('active');
    requestRender();
  });

  window.addEventListener('trace-mode-activated', () => {
    $('bTrace')?.classList.add('active');
    requestRender();
  });

  window.addEventListener('trace-render-needed', () => {
    requestRender();
  });

  // Listen for smooth Ortho camera snaps from Trace Mode
  window.addEventListener('trace-camera-snap', (e) => {
    if (e.detail && e.detail.lookAt && e.detail.eye) {
      animateCameraTo(e.detail.lookAt, e.detail.eye);
    }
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
    if (e.code === 'Space') {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      e.preventDefault();
      (state === 'assembled' || state === 'assembling') ? triggerExplode() : triggerAssemble();
    }
    if (e.code === 'Escape') {
      closePartMapModal();
      $('shortcutsModal').style.display = 'none';
      hideComponentDetail();
      clearActiveHighlights();
      if (traceMode && traceMode.isActive) {
        traceMode.disable();
      }
    }
  });

  // 3D Raycasting: Direct clicking on 3D PCB parts
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();

  canvas.addEventListener('click', (evt) => {
    if (traceMode && traceMode.isActive && traceMode.drawingEngine && traceMode.drawingEngine.isDrawing) {
      return;
    }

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
        setButtonActive('explode');
      } else {
        needsNextFrame = true;
      }
    } else if (state === 'assembling') {
      currentT = Math.max(currentT - dt * ANIM_SPEED, 0);
      mixer.setTime(currentT);
      if (currentT <= 0) {
        state = 'assembled';
        setHUD('ASSEMBLED VIEW', 'assembled');
        setButtonActive('assemble');
      } else {
        needsNextFrame = true;
      }
    }
  }

  // 4. OrbitControls Damping: controls.update() returns true while damping/rotating!
  const controlsMoving = controls.update();
  if (controlsMoving) {
    needsNextFrame = true;
  }

  // 5. Active Pointer Drawing in Trace Mode
  if (traceMode && traceMode.isActive && traceMode.drawingEngine && traceMode.drawingEngine.isDrawing) {
    needsNextFrame = true;
  }

  // Render Scene
  renderer.render(scene, camera);

  // If ongoing animation, damping, or drawing requires continued frames, schedule next tick
  if (needsNextFrame) {
    requestRender();
  }
}

// Initial draw and boot
requestRender();
boot();
