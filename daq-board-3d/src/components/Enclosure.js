import * as THREE from 'three';

/**
 * Creates ultra-premium enclosure layers:
 * 1. Precision CNC Top Enclosure with tinted tempered-glass viewport
 * 2. Front I/O Precision Bezel
 * 3. CNC Aerospace Aluminum Baseplate with laser-etched markings & mounting standoffs
 * 4. Corner Brass Standoffs & Fasteners
 */
export function createEnclosureLayers(pcbSizeMm = [85, 140, 1.51]) {
  const group = new THREE.Group();
  group.name = 'Enclosure_System';

  // Board dimensions in model units (1 unit = 100mm, so 85mm = 0.85, 140mm = 1.4)
  const [wMm, lMm] = pcbSizeMm;
  const w = wMm / 100;
  const l = lMm / 100;
  const margin = 0.05; // 5mm margin around board
  const encW = w + margin * 2;
  const encL = l + margin * 2;
  const wallThick = 0.015;

  // Premium PBR Materials
  // Apple Space Gray / Obsidian anodized aluminum
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x181a20,
    metalness: 0.92,
    roughness: 0.28,
    envMapIntensity: 1.8,
  });

  // Dark matte precision interior
  const darkBezelMat = new THREE.MeshStandardMaterial({
    color: 0x0f1115,
    metalness: 0.85,
    roughness: 0.35,
    envMapIntensity: 1.2,
  });

  // Smoked tempered glass with high specular reflection
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x111622,
    metalness: 0.1,
    roughness: 0.08,
    transmission: 0.72,
    thickness: 0.04,
    transparent: true,
    opacity: 0.65,
    reflectivity: 0.9,
    envMapIntensity: 2.2,
    clearcoat: 1.0,
    clearcoatRoughness: 0.1
  });

  // Industrial laser-etched chamfer / copper / gold accent
  const goldAccentMat = new THREE.MeshStandardMaterial({
    color: 0xd4af37,
    metalness: 0.95,
    roughness: 0.2,
    envMapIntensity: 2.0
  });

  // 1. TOP COVER (Lifts to +100mm in exploded view)
  const topCover = new THREE.Group();
  topCover.name = 'Top_Cover_Assembly';
  topCover.userData = {
    role: 'Top Cover Assembly',
    category: 'Enclosure',
    layerIndex: 1,
    defaultY: 0.04,
    explodedY: 1.00, // 100 mm
    pitchOffset: 0.03
  };

  // Top bezel frame
  const topFrameGeom = new THREE.BoxGeometry(encW, 0.012, encL);
  const topFrame = new THREE.Mesh(topFrameGeom, metalMat);
  topFrame.castShadow = true;
  topFrame.receiveShadow = true;
  topCover.add(topFrame);

  // Top window inset
  const glassGeom = new THREE.BoxGeometry(encW * 0.75, 0.008, encL * 0.75);
  const glass = new THREE.Mesh(glassGeom, glassMat);
  glass.position.y = 0.002;
  topCover.add(glass);

  // Elegant laser-etched logo badge on top cover
  const badgeGeom = new THREE.BoxGeometry(0.18, 0.004, 0.04);
  const badge = new THREE.Mesh(badgeGeom, goldAccentMat);
  badge.position.set(0, 0.008, encL * 0.4);
  topCover.add(badge);

  // 2. FRONT PANEL (Lifts to +75mm or slides forward)
  const frontPanel = new THREE.Group();
  frontPanel.name = 'Front_Panel_Assembly';
  frontPanel.userData = {
    role: 'Front I/O Port Bezel',
    category: 'Enclosure',
    layerIndex: 2,
    defaultY: 0.02,
    explodedY: 0.75, // 75 mm
    pitchOffset: 0.02
  };
  const frontGeom = new THREE.BoxGeometry(encW, 0.025, 0.015);
  const frontMesh = new THREE.Mesh(frontGeom, darkBezelMat);
  frontMesh.position.set(0, 0, encL * 0.5 + 0.005);
  frontMesh.castShadow = true;
  frontPanel.add(frontMesh);

  // Port cutouts accent rings
  const portAccentGeom = new THREE.BoxGeometry(0.12, 0.012, 0.018);
  const portAccent = new THREE.Mesh(portAccentGeom, metalMat);
  portAccent.position.set(0, 0, encL * 0.5 + 0.005);
  frontPanel.add(portAccent);

  // 3. INTERNAL STANDOFFS (4 Corner Supports)
  const standoffs = new THREE.Group();
  standoffs.name = 'Internal_Standoffs';
  standoffs.userData = {
    role: 'Precision Hex Standoffs',
    category: 'Hardware',
    layerIndex: 4,
    defaultY: 0,
    explodedY: 0.50, // 50 mm
    pitchOffset: 0
  };

  const hexGeom = new THREE.CylinderGeometry(0.015, 0.015, 0.04, 6);
  const standoffPositions = [
    [-encW * 0.44, 0, -encL * 0.44],
    [encW * 0.44, 0, -encL * 0.44],
    [-encW * 0.44, 0, encL * 0.44],
    [encW * 0.44, 0, encL * 0.44]
  ];
  standoffPositions.forEach(([x, y, z]) => {
    const mesh = new THREE.Mesh(hexGeom, goldAccentMat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    standoffs.add(mesh);
  });

  // 4. BASE PLATE (Moves downward to -45mm in exploded view)
  const basePlate = new THREE.Group();
  basePlate.name = 'Base_Plate_Assembly';
  basePlate.userData = {
    role: 'Precision CNC Anodized Baseplate',
    category: 'Enclosure',
    layerIndex: 9,
    defaultY: -0.018,
    explodedY: -0.45, // -45 mm
    pitchOffset: -0.02
  };
  const baseGeom = new THREE.BoxGeometry(encW, 0.012, encL);
  const baseMesh = new THREE.Mesh(baseGeom, metalMat);
  baseMesh.position.y = -0.006;
  baseMesh.castShadow = true;
  baseMesh.receiveShadow = true;
  basePlate.add(baseMesh);

  // Rubber feet / thermal transfer pads
  const footGeom = new THREE.CylinderGeometry(0.02, 0.02, 0.006, 16);
  const footMat = new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.9, metalness: 0.1 });
  standoffPositions.forEach(([x, _, z]) => {
    const foot = new THREE.Mesh(footGeom, footMat);
    foot.position.set(x, -0.014, z);
    basePlate.add(foot);
  });

  group.add(topCover);
  group.add(frontPanel);
  group.add(standoffs);
  group.add(basePlate);

  return {
    group,
    parts: {
      topCover,
      frontPanel,
      standoffs,
      basePlate
    },
    updateExplosion: (progress) => {
      // Staggered easing for enclosure parts
      // Top Cover starts immediately (0.0 -> 0.7)
      const pTop = THREE.MathUtils.smoothstep(progress, 0.0, 0.7);
      topCover.position.y = THREE.MathUtils.lerp(topCover.userData.defaultY, topCover.userData.explodedY, pTop);
      topCover.rotation.x = THREE.MathUtils.lerp(0, 0.04, pTop);

      // Front panel starts at 0.15 -> 0.85
      const pFront = THREE.MathUtils.smoothstep(progress, 0.15, 0.85);
      frontPanel.position.y = THREE.MathUtils.lerp(frontPanel.userData.defaultY, frontPanel.userData.explodedY, pFront);
      frontPanel.position.z = THREE.MathUtils.lerp(0, 0.15, pFront);

      // Standoffs start at 0.25 -> 0.9
      const pStandoffs = THREE.MathUtils.smoothstep(progress, 0.25, 0.9);
      standoffs.position.y = THREE.MathUtils.lerp(standoffs.userData.defaultY, standoffs.userData.explodedY, pStandoffs);

      // Base plate drops down starting at 0.2 -> 0.85
      const pBase = THREE.MathUtils.smoothstep(progress, 0.2, 0.85);
      basePlate.position.y = THREE.MathUtils.lerp(basePlate.userData.defaultY, basePlate.userData.explodedY, pBase);
      basePlate.rotation.x = THREE.MathUtils.lerp(0, -0.03, pBase);
    }
  };
}

