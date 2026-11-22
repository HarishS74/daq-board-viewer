import * as THREE from 'three';

/**
 * Creates visual signal flow conduits connecting:
 * Sensor Connector -> Analog Front End (TLV9062) -> ADC (HX711) -> MCU (STM32) -> Memory (EEPROM/SRAM) -> Ethernet Comm (W5500)
 */
export function createSignalFlowLines(componentMap, stageGroup) {
  const group = new THREE.Group();
  group.name = 'SignalFlowVisualization';

  // Find 3D centroids for key stages
  function getCenter(id) {
    const comp = componentMap.get(id);
    if (!comp || !comp.group) return null;
    const box = new THREE.Box3().setFromObject(comp.group);
    return box.getCenter(new THREE.Vector3());
  }

  // Identify nodes
  const sensorId = 'C001'; // S4B sensor header
  const afeId = 'C006';    // TLV9062 OpAmp
  const adcId = 'C055';    // HX711 24-bit ADC
  const mcuId = 'C159';    // LQFP100 STM32 MCU
  const memId = 'C043';    // SOIC-8 EEPROM / Memory
  const ethId = 'C082';    // W5500 Ethernet MAC/PHY
  const rj45Id = 'C011';   // RJ45 MagJack

  // Stages definition with labels and colors
  const flowStages = [
    { fromId: sensorId, toId: afeId, name: 'Sensor → Analog Front End', color: 0x38bdf8 },
    { fromId: afeId, toId: adcId, name: 'AFE → 24-Bit ADC', color: 0x60a5fa },
    { fromId: adcId, toId: mcuId, name: 'ADC → Processor Core', color: 0x818cf8 },
    { fromId: mcuId, toId: memId, name: 'Processor → Calibration Buffer', color: 0xa855f7 },
    { fromId: mcuId, toId: ethId, name: 'Processor → Ethernet TCP/IP', color: 0x2dd4bf },
    { fromId: ethId, toId: rj45Id, name: 'Ethernet Controller → RJ45 Interface', color: 0x34d399 }
  ];

  const curves = [];
  const particleSystems = [];

  // Material for glowing conduit tubes
  const conduitMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.8,
    roughness: 0.2,
    metalness: 0.8,
    transparent: true,
    opacity: 0.85
  });

  // Particle texture (soft radial glow dot)
  const canvas = document.createElement('canvas');
  canvas.width = 64; canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.3, 'rgba(56, 189, 248, 0.9)');
  grad.addColorStop(0.7, 'rgba(14, 165, 233, 0.3)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const particleTex = new THREE.CanvasTexture(canvas);

  let initialised = false;

  function initPositions() {
    if (initialised) return;

    flowStages.forEach((stage, idx) => {
      const p1 = getCenter(stage.fromId);
      const p2 = getCenter(stage.toId);
      if (!p1 || !p2) return;

      // Ensure slight height above PCB
      p1.y += 0.008;
      p2.y += 0.008;

      // Arc curve midpoint
      const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
      mid.y += 0.035 + idx * 0.008; // elegant upward arch

      const curve = new THREE.CatmullRomCurve3([p1, mid, p2]);
      curves.push({ curve, stage, idx });

      // Curved tube conduit
      const tubeGeom = new THREE.TubeGeometry(curve, 32, 0.004, 8, false);
      const stageMat = conduitMat.clone();
      stageMat.color.setHex(stage.color);
      stageMat.emissive.setHex(stage.color);
      stageMat.emissiveIntensity = 0.5;
      const tubeMesh = new THREE.Mesh(tubeGeom, stageMat);
      group.add(tubeMesh);

      // Flowing photon particle system along the curve
      const particleCount = 12;
      const geom = new THREE.BufferGeometry();
      const pos = new Float32Array(particleCount * 3);
      for (let i = 0; i < particleCount * 3; i++) pos[i] = 0;
      geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));

      const pMat = new THREE.PointsMaterial({
        size: 0.05,
        map: particleTex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        color: stage.color
      });

      const pMesh = new THREE.Points(geom, pMat);
      group.add(pMesh);
      particleSystems.push({ curve, pMesh, geom, particleCount, stageIdx: idx });
    });

    initialised = true;
  }

  group.visible = false;

  return {
    group,
    initPositions,
    setVisible: (v) => {
      if (v) initPositions();
      group.visible = v;
    },
    update: (time) => {
      if (!group.visible) return;
      initPositions();

      particleSystems.forEach((ps) => {
        const positions = ps.geom.attributes.position.array;
        for (let i = 0; i < ps.particleCount; i++) {
          // Staggered speed and progress
          const progress = ((time * 0.5 + i / ps.particleCount + ps.stageIdx * 0.15) % 1.0);
          const pt = ps.curve.getPoint(progress);
          positions[i * 3] = pt.x;
          positions[i * 3 + 1] = pt.y;
          positions[i * 3 + 2] = pt.z;
        }
        ps.geom.attributes.position.needsUpdate = true;
      });
    }
  };
}

