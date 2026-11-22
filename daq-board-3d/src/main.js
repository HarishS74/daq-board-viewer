import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { TraceMode } from './trace/TraceMode.js';

// ─── DOM Helpers ─────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// ─── Component Data & Schematic Mappings ─────────────────────────────────────
const SCHEMATIC_COMPONENTS = {
  IC1: {
    compId: 'C159',
    badge: 'IC1',
    title: 'STM32 Cortex-M4 Master MCU',
    category: 'Processor & Digital Core',
    desc: 'High-performance central MCU responsible for orchestrating multi-channel ADC sampling, digital filtering, timestamping, and protocol packetization.',
    specs: ['168 MHz Clock', 'LQFP-100 (14×14mm)', 'Hardware FPU', 'Direct DMA Access']
  },
  IC2: {
    compId: 'C082',
    badge: 'IC2',
    title: 'W5500 Hardware TCP/IP Ethernet',
    category: 'Communication Core',
    desc: 'Hardwired TCP/IP embedded Ethernet controller providing robust 10/100 Mbps telemetry streaming with 32KB internal socket memory buffers.',
    specs: ['10/100 Mbps PHY', '32KB TX/RX Buffer', '8 Sockets', '80 MHz High-Speed SPI']
  },
  IC3: {
    compId: 'C055',
    badge: 'IC3',
    title: 'HX711 24-Bit Precision ADC',
    category: 'Analog Front End / ADC',
    desc: 'Precision 24-bit delta-sigma analog-to-digital converter for high-resolution strain gauge and bridge sensor measurement (3 independent channels on board).',
    specs: ['24-Bit Delta-Sigma', 'Gain 32/64/128', 'Differential Inputs', 'Low-Noise PGA']
  },
  IC4: {
    compId: 'C067',
    badge: 'IC4',
    title: 'LM76003 Synchronous Buck Regulator',
    category: 'Power Delivery Network',
    desc: '3.5A continuous synchronous step-down voltage regulator delivering ultra-clean, low-ripple power to digital and sensitive analog rails.',
    specs: ['3.5V to 60V Input', '3.5A Continuous Output', '95% Peak Efficiency', 'Spread-Spectrum EMI']
  },
  CON2: {
    compId: 'C011',
    badge: 'CON2',
    title: 'HR911105A RJ45 Modular Jack',
    category: 'Ethernet Interface',
    desc: 'Industrial 10/100Base-T Ethernet connector featuring integrated 1:1 isolation transformers, common-mode filtering, and robust nickel shielding.',
    specs: ['1500 Vrms Isolation', 'Integrated Magnetics', 'Internal Status LEDs', 'Nickel-Plated Shield']
  },
  CON1: {
    compId: 'C100',
    badge: 'CON1',
    title: 'USB Type-C Configuration Port',
    category: 'Communication Interface',
    desc: 'Mid-mount USB 2.0/Power Delivery connector used for board diagnostics, high-speed telemetry logging, and direct in-system firmware updates.',
    specs: ['5A / 20V Rated (100W)', '16-Pin Mid-Mount', '10,000 Cycle Durability', 'Through-Hole Ground Stakes']
  },
  CON4: {
    compId: 'C009',
    badge: 'CON4',
    title: 'XT60PW-F High-Current DC Connector',
    category: 'Main DC Power Input',
    desc: 'Polarized right-angle DC power connector engineered for high continuous current delivery with heavy gold-plated spring pins.',
    specs: ['30A Cont. / 60A Peak', 'Gold-Plated Contacts', '< 0.50 mΩ Resistance', 'Keyed Polarity Nylon']
  },
  CON5: {
    compId: 'C190',
    badge: 'CON5',
    title: 'Industrial DC Barrel Jack',
    category: 'Auxiliary Power Input',
    desc: 'Standard center-positive 2.1mm DC barrel jack serving as auxiliary laboratory and bench power input for field calibration.',
    specs: ['2.1mm Pin', '5A Current Rating', 'Internal Ground Shunt', 'Horizontal Through-Hole']
  },
  LCD1: {
    compId: 'C137',
    badge: 'LCD1',
    title: 'Display & Header Interface',
    category: 'User Interface / Expansion',
    desc: '2.54mm pitch breakout header providing direct SPI/I2C and GPIO lines to external TFT/OLED displays and status indicators.',
    specs: ['2.54mm Pitch', 'Gold-Plated Pins', 'Multi-Protocol Bus', 'Direct MCU Lines']
  },
  AFE: {
    compId: 'C006',
    badge: 'AFE',
    title: 'TLV9062 Precision Dual Op-Amps',
    category: 'Analog Signal Conditioning',
    desc: 'Rail-to-rail input and output dual operational amplifiers engineered for low-noise instrumentation signal amplification before ADC conversion.',
    specs: ['10 MHz GBW', '6.5 V/µs Slew Rate', '0.3 mV Offset', 'RRIO Architecture']
  },
  XTAL: {
    compId: 'C016',
    badge: 'XTAL',
    title: '25.000 MHz Master Reference Oscillator',
    category: 'Clock & Synchronization',
    desc: 'Hermetically seam-sealed SMD quartz crystal resonator providing low-jitter reference timing for the MCU and Ethernet PHY.',
    specs: ['25.000 MHz', '±10 ppm Stability', '3.2×2.5mm Package', 'Low Phase Jitter']
  },
  SENSORS: {
    compId: 'C001',
    badge: 'JST',
    title: 'JST PH Sensor Input Headers',
    category: 'Analog Bridge Channels',
    desc: 'Shrouded 2.0mm pitch right-angle headers linking multi-channel external Wheatstone bridge load cells and analog force transducers.',
    specs: ['2.00mm Pitch', 'Friction Lock', 'Gold-Plated Contacts', '4-Pin Differential']
  }
};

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

// Component lookup map: compId -> THREE.Object3D
const componentMap = new Map();
let activeHighlightedMeshes = [];
let highlightTimer = null;
let beaconObject = null;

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

// Optimization: Strictly cap pixel ratio at 1.5 to eliminate high-DPI GPU fillrate bottleneck
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

// Shadow Map: 512x512 with PCFShadowMap (4x reduction from 1024x1024 PCFSoft, crisp shadows, high FPS)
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
keyLight.shadow.mapSize.set(512, 512); // Optimized shadow map resolution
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

function boot() {
  setBar(8, 'Connecting to 3D pipeline…');

  // Initialize Trace Mode orchestrator
  traceMode = new TraceMode({
    scene,
    camera,
    renderer,
    controls,
    pcbNode: null,
    stage,
    container: $('app')
  });

  // Setup GLTF loader with Draco and Meshopt decompression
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
        const pct = Math.min(98, Math.max(8, Math.round((evt.loaded / evt.total) * 95)));
        const loadedMB = (evt.loaded / (1024 * 1024)).toFixed(1);
        const totalMB = (evt.total / (1024 * 1024)).toFixed(1);
        setBar(pct, `Loading Draco geometry ${loadedMB} MB / ${totalMB} MB`);
      } else if (evt.loaded > 0) {
        const estimatedTotal = 2695480;
        const pct = Math.min(95, Math.max(10, Math.round((evt.loaded / estimatedTotal) * 90)));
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

  // Traverse and index all component nodes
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

  // Bind TraceMode directly to PCB node so layer planes animate with exploded view
  if (pcb && traceMode) {
    traceMode.setPcbNode(pcb);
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
  bindSchematicInteractions();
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
  $$('.schema-hotspot').forEach((h) => h.classList.remove('active'));

  requestRender();
}

function focusAndHighlightComponent(refKey) {
  const compData = SCHEMATIC_COMPONENTS[refKey];
  if (!compData) return;

  clearActiveHighlights();

  $$(`.part-card[data-ref="${refKey}"]`).forEach((c) => c.classList.add('active'));
  $$(`.schema-hotspot[data-ref="${refKey}"]`).forEach((h) => h.classList.add('active'));

  const targetObj = componentMap.get(compData.compId);
  if (!targetObj) {
    console.warn('Could not find 3D node for compId:', compData.compId);
    showComponentDetail(compData);
    return;
  }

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

  showComponentDetail(compData);

  highlightTimer = setTimeout(() => {
    clearActiveHighlights();
  }, 4500);

  requestRender();
}

function showComponentDetail(data) {
  const card = $('compDetailCard');
  if (!card) return;

  $('cardBadge').textContent = data.badge;
  $('cardTitle').textContent = data.title;
  $('cardCat').textContent = data.category;
  $('cardDesc').textContent = data.desc;

  const specsWrap = $('cardSpecs');
  specsWrap.innerHTML = '';
  data.specs.forEach((s) => {
    const pill = document.createElement('span');
    pill.className = 'spec-pill';
    pill.textContent = s;
    specsWrap.appendChild(pill);
  });

  card.style.display = 'flex';
}

function hideComponentDetail() {
  const card = $('compDetailCard');
  if (card) card.style.display = 'none';
}

// ─── UI Interactions & Schematic Binding ─────────────────────────────────────
function bindSchematicInteractions() {
  const toggleBtn = $('btnSchematic');
  const drawer = $('schematicDrawer');
  const closeBtn = $('drawerClose');

  function openDrawer() {
    drawer.classList.add('open');
    toggleBtn.classList.add('open');
  }
  function closeDrawer() {
    drawer.classList.remove('open');
    toggleBtn.classList.remove('open');
  }

  toggleBtn?.addEventListener('click', () => {
    drawer.classList.contains('open') ? closeDrawer() : openDrawer();
  });
  closeBtn?.addEventListener('click', closeDrawer);

  $$('.part-card').forEach((card) => {
    card.addEventListener('click', () => {
      const ref = card.getAttribute('data-ref');
      focusAndHighlightComponent(ref);
    });
  });

  $$('.schema-hotspot').forEach((spot) => {
    spot.addEventListener('click', (e) => {
      e.stopPropagation();
      const ref = spot.getAttribute('data-ref');
      focusAndHighlightComponent(ref);
    });
  });

  $('cardClose')?.addEventListener('click', () => {
    hideComponentDetail();
    clearActiveHighlights();
  });

  $('btnResetView')?.addEventListener('click', resetCameraView);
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

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      // Do not toggle exploded view if user is typing in trace panel inputs
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      e.preventDefault();
      (state === 'assembled' || state === 'assembling') ? triggerExplode() : triggerAssemble();
    }
  });

  // 3D Raycasting: Direct clicking on 3D PCB parts (only when Trace Mode is not drawing)
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();

  canvas.addEventListener('click', (evt) => {
    if (traceMode && traceMode.isActive) {
      return; // In Trace Mode, clicks on board are reserved for drawing/inspecting traces
    }

    const rect = canvas.getBoundingClientRect();
    mouse.x = ((evt.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((evt.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const intersects = raycaster.intersectObjects(stage.children, true);

    if (intersects.length > 0) {
      let cur = intersects[0].object;
      let matchedRef = null;

      while (cur && cur !== stage) {
        if (cur.userData?.compId) {
          for (const [ref, data] of Object.entries(SCHEMATIC_COMPONENTS)) {
            if (data.compId === cur.userData.compId) {
              matchedRef = ref;
              break;
            }
          }
        }
        if (matchedRef) break;
        cur = cur.parent;
      }

      if (matchedRef) {
        focusAndHighlightComponent(matchedRef);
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
