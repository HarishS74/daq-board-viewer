/**
 * SolderDemoManager.js
 * 
 * 3D in-place component solder demo engine:
 * - Board, camera, and all other parts stay strictly fixed.
 * - Clicked part lifts off pads, floats, and smoothly reseats (~1.5s).
 * - Procedural pads glow orange with Pin 1 marker & polarity indicator.
 * - Heated soldering-iron tip marker travels between pads in sequence.
 * - Pads transition from orange to soft green (#22c55e) upon soldering.
 * - Concludes with a brief green quality inspection flash and returns to placed state.
 * - Render on-demand when idle, zero per-frame garbage collection.
 */

import * as THREE from 'three';

export class SolderDemoManager {
  constructor({ scene, requestRender, onStepProgress, onComplete }) {
    this.scene = scene;
    this.requestRender = requestRender;
    this.onStepProgress = onStepProgress;
    this.onComplete = onComplete;

    this.isActive = false;
    this.isCompleted = false;
    this.elapsed = 0;
    this.duration = 7.0; // Total 7.0s demo duration

    this.currentCompId = null;
    this.currentPartMeta = null;
    this.currentObj = null;
    this.basePos = new THREE.Vector3();
    this.origMaterials = new Map(); // mesh -> { emissive, emissiveIntensity }

    // Demo visual group (holds pads, pin 1 marker, iron tip)
    this.demoGroup = new THREE.Group();
    this.demoGroup.name = 'SolderDemoGroup';
    this.scene.add(this.demoGroup);
    this.demoGroup.visible = false;

    // Pad objects: array of { mesh, outline, worldPos, isSoldered, padIndex }
    this.pads = [];
    this.pin1Marker = null;
    this.ironTip = null;
    this.ironTipLight = null;

    // Pre-allocated reusable math objects
    this._vTmp1 = new THREE.Vector3();
    this._vTmp2 = new THREE.Vector3();
    this._boxTmp = new THREE.Box3();

    this._createIronTip();
  }

  _createIronTip() {
    this.ironTip = new THREE.Group();
    this.ironTip.name = 'SolderingIronTip';

    // Slender heated conical tip
    const coneGeom = new THREE.ConeGeometry(0.0035, 0.022, 16);
    coneGeom.rotateX(Math.PI); // Point down towards pad
    coneGeom.translate(0, 0.011, 0);

    const tipMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.8,
      metalness: 0.85,
      roughness: 0.25
    });

    const tipMesh = new THREE.Mesh(coneGeom, tipMat);
    this.ironTip.add(tipMesh);

    // Iron shank / barrel
    const barrelGeom = new THREE.CylinderGeometry(0.0045, 0.0045, 0.035, 16);
    barrelGeom.translate(0, 0.035, 0);
    const barrelMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      metalness: 0.9,
      roughness: 0.3
    });
    const barrelMesh = new THREE.Mesh(barrelGeom, barrelMat);
    this.ironTip.add(barrelMesh);

    // Warm thermal glow light
    this.ironTipLight = new THREE.PointLight(0xf59e0b, 0.4, 0.08);
    this.ironTipLight.position.set(0, 0.005, 0);
    this.ironTip.add(this.ironTipLight);

    this.ironTip.visible = false;
    this.demoGroup.add(this.ironTip);
  }

  startDemo(compId, obj, partMeta) {
    if (!obj) return;
    this.stopDemo();

    this.isActive = true;
    this.isCompleted = false;
    this.elapsed = 0;
    this.currentCompId = compId;
    this.currentPartMeta = partMeta;
    this.currentObj = obj;

    this.basePos.copy(obj.position);

    // Store original mesh materials
    this.origMaterials.clear();
    obj.traverse((child) => {
      if (child.isMesh && child.material) {
        const m = child.material;
        this.origMaterials.set(child, {
          emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0),
          emissiveIntensity: m.emissiveIntensity !== undefined ? m.emissiveIntensity : 0
        });
      }
    });

    // Make sure obj and all children are visible
    obj.visible = true;
    obj.traverse((c) => { c.visible = true; });

    // Build pads for this component
    this._buildPads(obj, partMeta);

    this.demoGroup.visible = true;
    this.requestRender();
  }

  _buildPads(obj, partMeta) {
    // Clear old pads
    this._clearPads();

    this._boxTmp.setFromObject(obj);
    const size = new THREE.Vector3();
    this._boxTmp.getSize(size);
    const center = new THREE.Vector3();
    this._boxTmp.getCenter(center);

    const isBottom = partMeta?.side === 'bottom';
    const normalSign = isBottom ? -1 : 1;
    const padZ = isBottom ? this._boxTmp.max.y : this._boxTmp.min.y; // board surface level

    // Determine layout based on footprint/category
    const cat = partMeta?.category || '';
    const fp = (partMeta?.footprint || '').toUpperCase();
    const padPositions = [];

    // Length along primary axis (X or Z in world space)
    const isXLonger = size.x >= size.z;
    const len = isXLonger ? size.x : size.z;
    const wid = isXLonger ? size.z : size.x;

    if (cat === 'Resistors' || cat === 'Capacitors' || (len < 0.015 && !fp.includes('SOT') && !fp.includes('SOIC'))) {
      // 2-terminal chip passive
      const offset = Math.max(len * 0.42, 0.003);
      if (isXLonger) {
        padPositions.push(new THREE.Vector3(center.x - offset, center.y, center.z));
        padPositions.push(new THREE.Vector3(center.x + offset, center.y, center.z));
      } else {
        padPositions.push(new THREE.Vector3(center.x, center.y, center.z - offset));
        padPositions.push(new THREE.Vector3(center.x, center.y, center.z + offset));
      }
    } else if (fp.includes('SOT-23') || fp.includes('SOT23')) {
      // 3-terminal SOT-23
      const ox = Math.max(size.x * 0.35, 0.0035);
      const oz = Math.max(size.z * 0.35, 0.0035);
      padPositions.push(new THREE.Vector3(center.x - ox, center.y, center.z - oz));
      padPositions.push(new THREE.Vector3(center.x + ox, center.y, center.z - oz));
      padPositions.push(new THREE.Vector3(center.x, center.y, center.z + oz));
    } else if (fp.includes('LQFP') || fp.includes('QFP') || fp.includes('QFN')) {
      // 4-quadrant peripheral pads
      const ox = Math.max(size.x * 0.46, 0.008);
      const oz = Math.max(size.z * 0.46, 0.008);
      padPositions.push(new THREE.Vector3(center.x - ox, center.y, center.z - oz)); // Pin 1
      padPositions.push(new THREE.Vector3(center.x + ox, center.y, center.z - oz));
      padPositions.push(new THREE.Vector3(center.x + ox, center.y, center.z + oz));
      padPositions.push(new THREE.Vector3(center.x - ox, center.y, center.z + oz));
    } else if (cat === 'Connectors' && (fp.includes('PH') || fp.includes('SM4'))) {
      // Multi-pin connector
      const pinCount = fp.includes('S2B') ? 2 : fp.includes('S3B') ? 3 : fp.includes('S4B') ? 4 : fp.includes('S6B') ? 6 : 4;
      const step = len / (pinCount + 1);
      for (let i = 1; i <= pinCount; i++) {
        const offset = -len / 2 + step * i;
        if (isXLonger) {
          padPositions.push(new THREE.Vector3(center.x + offset, center.y, center.z - wid * 0.35));
        } else {
          padPositions.push(new THREE.Vector3(center.x - wid * 0.35, center.y, center.z + offset));
        }
      }
    } else {
      // Default dual pads
      const offset = Math.max(len * 0.4, 0.004);
      padPositions.push(new THREE.Vector3(center.x - offset, center.y, center.z));
      padPositions.push(new THREE.Vector3(center.x + offset, center.y, center.z));
    }

    // Create pad meshes
    padPositions.forEach((pos, idx) => {
      const padGroup = new THREE.Group();
      padGroup.position.copy(pos);

      // Pad copper rectangle
      const padGeom = new THREE.PlaneGeometry(Math.max(wid * 0.7, 0.004), Math.max(len * 0.3, 0.004));
      padGeom.rotateX(-Math.PI / 2); // Lay flat on PCB

      const padMat = new THREE.MeshStandardMaterial({
        color: 0xf97316,
        emissive: 0xf97316,
        emissiveIntensity: 0.8,
        roughness: 0.4,
        metalness: 0.6,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });

      const padMesh = new THREE.Mesh(padGeom, padMat);
      padGroup.add(padMesh);

      // Glowing outline
      const outlineGeom = new THREE.EdgesGeometry(padGeom);
      const outlineMat = new THREE.LineBasicMaterial({
        color: 0xffedd5,
        linewidth: 2,
        transparent: true,
        opacity: 0.95
      });
      const outlineMesh = new THREE.LineSegments(outlineGeom, outlineMat);
      padGroup.add(outlineMesh);

      this.demoGroup.add(padGroup);
      this.pads.push({
        group: padGroup,
        mesh: padMesh,
        mat: padMat,
        outline: outlineMesh,
        worldPos: pos.clone(),
        isSoldered: false,
        padIndex: idx + 1
      });
    });

    // Pin 1 indicator dot
    if (this.pads.length > 0) {
      this._createPin1Marker(this.pads[0].worldPos);
    }
  }

  _createPin1Marker(pos) {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, Math.PI * 2);
    ctx.fillStyle = '#f97316';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 32px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('1', 32, 34);

    const texture = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: texture, depthTest: false });
    this.pin1Marker = new THREE.Sprite(spriteMat);
    this.pin1Marker.scale.set(0.009, 0.009, 0.009);
    this.pin1Marker.position.copy(pos);
    this.pin1Marker.position.y += 0.008; // slightly above pad
    this.pin1Marker.position.x -= 0.006;
    this.demoGroup.add(this.pin1Marker);
  }

  _clearPads() {
    this.pads.forEach((p) => {
      this.demoGroup.remove(p.group);
      p.mesh.geometry.dispose();
      p.mat.dispose();
      p.outline.geometry.dispose();
      p.outline.material.dispose();
    });
    this.pads = [];

    if (this.pin1Marker) {
      this.demoGroup.remove(this.pin1Marker);
      this.pin1Marker.material.map?.dispose();
      this.pin1Marker.material.dispose();
      this.pin1Marker = null;
    }

    if (this.ironTip) {
      this.ironTip.visible = false;
    }
  }

  update(dt) {
    if (!this.isActive || !this.currentObj) return false;

    this.elapsed += dt;
    const t = this.elapsed;
    const isBottom = this.currentPartMeta?.side === 'bottom';
    const liftDist = isBottom ? -0.045 : 0.045;

    // ─── PHASE 1: Lift off pads and return (0.0s to 1.5s) ────────────────────
    if (t <= 1.5) {
      let liftNorm = 0;
      if (t < 0.6) {
        // Lift up
        liftNorm = Math.sin((t / 0.6) * (Math.PI / 2));
      } else if (t < 1.0) {
        // Float
        liftNorm = 1.0 + Math.sin((t - 0.6) * 10) * 0.04;
      } else {
        // Return down onto pads
        const k = (t - 1.0) / 0.5;
        liftNorm = Math.cos(k * (Math.PI / 2));
      }

      this.currentObj.position.copy(this.basePos);
      this.currentObj.position.z += liftDist * liftNorm;

      // Pulse pad outline
      const glow = 0.5 + Math.sin(t * 8) * 0.3;
      this.pads.forEach((p) => {
        p.mat.emissiveIntensity = glow;
      });

      this.onStepProgress?.(1, 5); // Step 1: Pre-tin & Align
      return true;
    }

    // Ensure part is firmly seated at base position
    this.currentObj.position.copy(this.basePos);

    // ─── PHASE 2: Soldering Sequence (1.5s to 5.8s) ──────────────────────────
    if (t > 1.5 && t <= 5.8) {
      this.ironTip.visible = true;
      const solderT = t - 1.5;
      const solderDur = 5.8 - 1.5; // 4.3 seconds
      const padCount = Math.max(this.pads.length, 1);
      const timePerPad = solderDur / padCount;

      const currentPadIdx = Math.min(Math.floor(solderT / timePerPad), padCount - 1);
      const padProgress = (solderT % timePerPad) / timePerPad;

      const targetPad = this.pads[currentPadIdx];
      const nextPad = this.pads[Math.min(currentPadIdx + 1, padCount - 1)];

      if (targetPad) {
        // Solder tip position
        if (padProgress < 0.25) {
          // Approach pad
          const p0 = (currentPadIdx > 0 ? this.pads[currentPadIdx - 1].worldPos : targetPad.worldPos);
          this.ironTip.position.lerpVectors(p0, targetPad.worldPos, padProgress / 0.25);
          this.ironTip.position.y += 0.012 * (1 - padProgress / 0.25);
        } else if (padProgress < 0.85) {
          // Touching pad & feeding solder
          this.ironTip.position.copy(targetPad.worldPos);
          this.ironTip.position.y += 0.001; // touch surface

          // Pad turns from orange to soft green (#22c55e)
          const heatK = (padProgress - 0.25) / 0.6;
          targetPad.mat.color.setHex(0x22c55e);
          targetPad.mat.emissive.setHex(0x22c55e);
          targetPad.mat.emissiveIntensity = 0.6 + heatK * 0.4;
          targetPad.isSoldered = true;
        } else {
          // Retract tip upward
          this.ironTip.position.copy(targetPad.worldPos);
          this.ironTip.position.y += 0.012 * ((padProgress - 0.85) / 0.15);
        }

        // Notify card of step progress (mapping 1..padCount into steps 2..4)
        const guideStep = Math.min(2 + currentPadIdx, 5);
        this.onStepProgress?.(guideStep, 5);
      }
      return true;
    }

    // ─── PHASE 3: Inspection & Green Finish Flash (5.8s to 6.6s) ─────────────
    if (t > 5.8 && t <= 6.6) {
      this.ironTip.visible = false;
      const flashT = (t - 5.8) / 0.8;
      const flashIntensity = Math.sin(flashT * Math.PI) * 0.9;

      // Pulse green on all component meshes
      this.currentObj.traverse((child) => {
        if (child.isMesh && child.material) {
          child.material.emissive?.setHex(0x22c55e);
          child.material.emissiveIntensity = flashIntensity;
        }
      });

      this.pads.forEach((p) => {
        p.mat.emissive.setHex(0x22c55e);
        p.mat.emissiveIntensity = 0.8 + flashIntensity * 0.4;
      });

      this.onStepProgress?.(5, 5); // Step 5: Final Inspection
      return true;
    }

    // ─── PHASE 4: Completion & Hold in Soldered State (>= 6.6s) ──────────────
    if (t > 6.6 && !this.isCompleted) {
      this.isCompleted = true;
      this.ironTip.visible = false;

      // Restore component mesh materials from the green flash
      this.origMaterials.forEach((rec, mesh) => {
        if (mesh && mesh.material) {
          if (mesh.material.emissive) mesh.material.emissive.copy(rec.emissive);
          mesh.material.emissiveIntensity = rec.emissiveIntensity;
        }
      });

      // Keep soldered pads softly visible in clean green (#22c55e)
      this.pads.forEach((p) => {
        p.mat.emissive.setHex(0x22c55e);
        p.mat.emissiveIntensity = 0.55;
        p.group.visible = true;
      });

      // Keep Step 5 highlighted in card
      this.onStepProgress?.(5, 5);
      this.onComplete?.();
      this.requestRender();
      return false; // Done animating, stay idle in completed state
    }

    if (this.isCompleted) {
      return false;
    }

    return true;
  }

  stopDemo() {
    if (!this.isActive && !this.isCompleted) return;

    // Restore component position
    if (this.currentObj) {
      this.currentObj.position.copy(this.basePos);

      // Restore original materials
      this.origMaterials.forEach((rec, mesh) => {
        if (mesh && mesh.material) {
          if (mesh.material.emissive) mesh.material.emissive.copy(rec.emissive);
          mesh.material.emissiveIntensity = rec.emissiveIntensity;
        }
      });
    }

    this._clearPads();
    this.demoGroup.visible = false;
    this.isActive = false;
    this.isCompleted = false;
    this.currentCompId = null;
    this.currentPartMeta = null;
    this.currentObj = null;

    this.requestRender();
  }

  replay() {
    if (this.currentCompId && this.currentObj && this.currentPartMeta) {
      const id = this.currentCompId;
      const obj = this.currentObj;
      const meta = this.currentPartMeta;
      this.startDemo(id, obj, meta);
    }
  }
}
