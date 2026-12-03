/**
 * SolderDemoManager.js
 *
 * 3D in-place component solder demo engine:
 * - Board, camera, and all other parts stay strictly fixed.
 * - Clicked part lifts off pads, floats, and smoothly reseats (~1.5s).
 * - Pads are rendered from /data/pads.json at their true positions, sizes, and shapes.
 * - Soldering sequence follows footprint-aware solder_order (mechanical first, corner tack + edges, etc.).
 * - Thermal / exposed pads are highlighted differently (violet) and NOT animated with the iron.
 * - Through-hole parts animate the iron from the opposite side.
 * - Same 7.0s timeline, same lift-off/reseat, same finish flash.
 */

import * as THREE from 'three';

const WORLD_UNITS_PER_MM = 0.01; // stage.scale = 10, GLB units = meters (1mm = 0.001m -> 0.01 world)

export class SolderDemoManager {
  constructor({ scene, dataManager, requestRender, onStepProgress, onPhaseChange, onComplete }) {
    this.scene = scene;
    this.dataManager = dataManager;
    this.requestRender = requestRender;
    this.onStepProgress = onStepProgress;
    this.onPhaseChange = onPhaseChange;
    this.onComplete = onComplete;

    this.isActive = false;
    this.isCompleted = false;
    this.elapsed = 0;
    this.duration = 7.0;
    this._currentPhase = 0;
    this._isThroughHole = false;

    this.currentCompId = null;
    this.currentPartMeta = null;
    this.currentPadInfo = null;
    this.currentObj = null;
    this.basePos = new THREE.Vector3();
    this.origMaterials = new Map();

    this.demoGroup = new THREE.Group();
    this.demoGroup.name = 'SolderDemoGroup';
    this.scene.add(this.demoGroup);
    this.demoGroup.visible = false;

    // All rendered pad entries + ordered iron-animated subset
    this.pads = [];
    this.orderedPads = [];
    this.thermalPads = [];
    this.solderFromBottom = false;
    this.guideStepCount = 4;

    this.pin1Marker = null;
    this.ironTip = null;
    this.ironTipLight = null;

    this._vTmp1 = new THREE.Vector3();
    this._boxTmp = new THREE.Box3();

    this._createIronTip();
  }

  _createIronTip() {
    this.ironTip = new THREE.Group();
    this.ironTip.name = 'SolderingIronTip';

    const coneGeom = new THREE.ConeGeometry(0.0035, 0.022, 16);
    coneGeom.rotateX(Math.PI);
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

    const barrelGeom = new THREE.CylinderGeometry(0.0045, 0.0045, 0.035, 16);
    barrelGeom.translate(0, 0.035, 0);
    const barrelMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      metalness: 0.9,
      roughness: 0.3
    });
    const barrelMesh = new THREE.Mesh(barrelGeom, barrelMat);
    this.ironTip.add(barrelMesh);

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
    this._currentPhase = 1;
    this.currentCompId = compId;
    this.currentPartMeta = partMeta;
    this.currentObj = obj;

    this.basePos.copy(obj.position);

    this.origMaterials.clear();
    obj.traverse((child) => {
      if (child.isMesh && child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        this.origMaterials.set(child, mats.map((m) => ({
          mat: m,
          emissive: m?.emissive ? m.emissive.clone() : new THREE.Color(0),
          emissiveIntensity: m?.emissiveIntensity !== undefined ? m.emissiveIntensity : 0
        })));
      }
    });

    obj.visible = true;
    obj.traverse((c) => { c.visible = true; });

    this.currentPadInfo = this.dataManager?.getPadsForPart(compId, partMeta?.reference) || null;
    const guideData = this.dataManager?.getSolderGuideForPart(partMeta);
    this.guideStepCount = Math.max(guideData?.guide?.steps?.length || 4, 3);

    this._buildPads(obj, partMeta, this.currentPadInfo);

    this.demoGroup.visible = true;
    this.requestRender();
  }

  _getGltfRoot(obj) {
    // Walk up from component obj (child of N[1]) to gltfScene root (N[0] parent)
    let cur = obj;
    while (cur && cur.parent && cur.parent !== this.scene) {
      if (cur.name === 'Root' || cur.name === 'Scene') return cur;
      cur = cur.parent;
    }
    return obj.parent?.parent || obj.parent || null;
  }

  _buildPads(obj, partMeta, padInfo) {
    this._clearPads();

    this._boxTmp.setFromObject(obj);
    const size = new THREE.Vector3();
    this._boxTmp.getSize(size);
    const center = new THREE.Vector3();
    this._boxTmp.getCenter(center);

    const gltfRoot = this._getGltfRoot(obj);
    if (gltfRoot) gltfRoot.updateMatrixWorld(true);

    const padSide = padInfo?.side || partMeta?.side || 'top';
    const isBottomPad = padSide === 'bottom';
    const isTH = padInfo ? !!padInfo.solder_from_opposite_side : (partMeta?.mount_type === 'through_hole');
    this._isThroughHole = isTH;
    this.solderFromBottom = isTH ? true : isBottomPad;

    // Flip iron tip orientation depending on solder side
    this.ironTip.rotation.x = this.solderFromBottom ? Math.PI : 0;

    const padMapByNumber = new Map();

    if (padInfo && Array.isArray(padInfo.pads) && padInfo.pads.length > 0 && gltfRoot) {
      padInfo.pads.forEach((padRec) => {
        const worldPos = new THREE.Vector3(padRec.x_glb_m, padRec.y_glb_m, padRec.z_glb_m);
        gltfRoot.localToWorld(worldPos);

        const wWorld = Math.max((padRec.width_mm || 0.8) * WORLD_UNITS_PER_MM, 0.0022);
        const hWorld = Math.max((padRec.height_mm || 0.8) * WORLD_UNITS_PER_MM, 0.0022);

        const padGroup = new THREE.Group();
        padGroup.position.copy(worldPos);

        let padGeom;
        if (padRec.shape === 'circle') {
          padGeom = new THREE.CircleGeometry(Math.max(wWorld, hWorld) * 0.5, 20);
        } else {
          padGeom = new THREE.PlaneGeometry(wWorld, hWorld);
        }
        padGeom.rotateX(-Math.PI / 2);

        if (padRec.rotation_deg) {
          padGeom.rotateY((-padRec.rotation_deg * Math.PI) / 180);
        }

        const isThermal = !!padRec.is_thermal;
        const isMech = !!padRec.is_mechanical;
        const baseColor = isThermal ? 0xa855f7 : (isMech ? 0xf59e0b : 0xf97316);

        const padMat = new THREE.MeshStandardMaterial({
          color: baseColor,
          emissive: baseColor,
          emissiveIntensity: isThermal ? 0.65 : 0.8,
          roughness: 0.35,
          metalness: 0.55,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2
        });

        const padMesh = new THREE.Mesh(padGeom, padMat);
        padGroup.add(padMesh);

        const outlineGeom = new THREE.EdgesGeometry(padGeom);
        const outlineMat = new THREE.LineBasicMaterial({
          color: isThermal ? 0xf3e8ff : 0xffedd5,
          transparent: true,
          opacity: 0.95
        });
        const outlineMesh = new THREE.LineSegments(outlineGeom, outlineMat);
        padGroup.add(outlineMesh);

        this.demoGroup.add(padGroup);

        const entry = {
          group: padGroup,
          mesh: padMesh,
          mat: padMat,
          outline: outlineMesh,
          worldPos: worldPos.clone(),
          isSoldered: false,
          isThermal,
          isMechanical: isMech,
          padNumber: String(padRec.number),
          baseColor
        };
        this.pads.push(entry);
        padMapByNumber.set(entry.padNumber, entry);
      });

      const orderNums = padInfo.solder_order || [];
      this.orderedPads = orderNums.map((n) => padMapByNumber.get(String(n))).filter(Boolean);
      if (this.orderedPads.length === 0) {
        this.orderedPads = this.pads.filter((p) => !p.isThermal);
      }
      this.thermalPads = this.pads.filter((p) => p.isThermal);

      const pin1Entry = padMapByNumber.get('1') || this.orderedPads[0] || this.pads[0];
      if (pin1Entry) {
        this._createPin1Marker(pin1Entry.worldPos, this.solderFromBottom);
      }
      return;
    }

    // Minimal fallback if pads.json failed to load
    const isXLonger = size.x >= size.z;
    const offset = Math.max((isXLonger ? size.x : size.z) * 0.4, 0.004);
    const fallbackPositions = isXLonger
      ? [new THREE.Vector3(center.x - offset, center.y, center.z), new THREE.Vector3(center.x + offset, center.y, center.z)]
      : [new THREE.Vector3(center.x, center.y, center.z - offset), new THREE.Vector3(center.x, center.y, center.z + offset)];

    fallbackPositions.forEach((pos, idx) => {
      const padGroup = new THREE.Group();
      padGroup.position.copy(pos);
      const padGeom = new THREE.PlaneGeometry(0.008, 0.008);
      padGeom.rotateX(-Math.PI / 2);
      const padMat = new THREE.MeshStandardMaterial({
        color: 0xf97316,
        emissive: 0xf97316,
        emissiveIntensity: 0.8,
        side: THREE.DoubleSide
      });
      const padMesh = new THREE.Mesh(padGeom, padMat);
      padGroup.add(padMesh);
      const outlineMesh = new THREE.LineSegments(new THREE.EdgesGeometry(padGeom), new THREE.LineBasicMaterial({ color: 0xffedd5 }));
      padGroup.add(outlineMesh);
      this.demoGroup.add(padGroup);

      const entry = {
        group: padGroup,
        mesh: padMesh,
        mat: padMat,
        outline: outlineMesh,
        worldPos: pos.clone(),
        isSoldered: false,
        isThermal: false,
        isMechanical: false,
        padNumber: String(idx + 1),
        baseColor: 0xf97316
      };
      this.pads.push(entry);
      this.orderedPads.push(entry);
    });

    if (this.pads.length > 0) {
      this._createPin1Marker(this.pads[0].worldPos, isBottomPad);
    }
  }

  _createPin1Marker(pos, isBottom) {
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
    this.pin1Marker.scale.set(0.011, 0.011, 0.011);
    this.pin1Marker.position.copy(pos);
    this.pin1Marker.position.y += isBottom ? -0.008 : 0.008;
    this.pin1Marker.position.x -= 0.005;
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
    this.orderedPads = [];
    this.thermalPads = [];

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
    const ironNormalSign = this.solderFromBottom ? -1 : 1;

    // ─── PHASE 1: Lift off pads and return (0.0s to 1.5s) ────────────────────
    if (t <= 1.5) {
      let liftNorm = 0;
      if (t < 0.6) {
        liftNorm = Math.sin((t / 0.6) * (Math.PI / 2));
      } else if (t < 1.0) {
        liftNorm = 1.0 + Math.sin((t - 0.6) * 10) * 0.04;
      } else {
        const k = (t - 1.0) / 0.5;
        liftNorm = Math.cos(k * (Math.PI / 2));
      }

      this.currentObj.position.copy(this.basePos);
      this.currentObj.position.z += liftDist * liftNorm;

      const glow = 0.5 + Math.sin(t * 8) * 0.3;
      this.pads.forEach((p) => {
        p.mat.emissiveIntensity = glow;
      });

      this.onStepProgress?.(1, this.guideStepCount);
      return true;
    }

    this.currentObj.position.copy(this.basePos);

    // ─── PHASE 2: Soldering Sequence (1.5s to 5.8s) ──────────────────────────
    if (t > 1.5 && t <= 5.8) {
      if (this._currentPhase !== 2) {
        this._currentPhase = 2;
        this.onPhaseChange?.(2, {
          compId: this.currentCompId,
          partMeta: this.currentPartMeta,
          isThroughHole: this._isThroughHole,
          solderFromBottom: this.solderFromBottom
        });
      }
      const seqPads = this.orderedPads.length > 0 ? this.orderedPads : this.pads;
      const padCount = Math.max(seqPads.length, 1);
      const solderT = t - 1.5;
      const solderDur = 4.3;
      const timePerPad = solderDur / padCount;

      const currentPadIdx = Math.min(Math.floor(solderT / timePerPad), padCount - 1);
      const padProgress = (solderT % timePerPad) / timePerPad;

      // Ensure all prior pads in order are marked green even if dt jumped over multiple pads (e.g. 100-pin QFP)
      for (let i = 0; i < currentPadIdx; i++) {
        const prev = seqPads[i];
        if (!prev.isSoldered) {
          prev.isSoldered = true;
          prev.mat.color.setHex(0x22c55e);
          prev.mat.emissive.setHex(0x22c55e);
          prev.mat.emissiveIntensity = 0.65;
        }
      }

      const targetPad = seqPads[currentPadIdx];
      if (targetPad) {
        this.ironTip.visible = true;
        if (padProgress < 0.25) {
          const p0 = currentPadIdx > 0 ? seqPads[currentPadIdx - 1].worldPos : targetPad.worldPos;
          this.ironTip.position.lerpVectors(p0, targetPad.worldPos, padProgress / 0.25);
          this.ironTip.position.y += ironNormalSign * 0.012 * (1 - padProgress / 0.25);
        } else if (padProgress < 0.85) {
          this.ironTip.position.copy(targetPad.worldPos);
          this.ironTip.position.y += ironNormalSign * 0.001;

          const heatK = (padProgress - 0.25) / 0.6;
          targetPad.mat.color.setHex(0x22c55e);
          targetPad.mat.emissive.setHex(0x22c55e);
          targetPad.mat.emissiveIntensity = 0.6 + heatK * 0.4;
          targetPad.isSoldered = true;
        } else {
          this.ironTip.position.copy(targetPad.worldPos);
          this.ironTip.position.y += ironNormalSign * 0.012 * ((padProgress - 0.85) / 0.15);
        }

        const frac = (currentPadIdx + 0.5) / padCount;
        const activeCardStep = Math.min(this.guideStepCount, Math.max(2, Math.round(2 + frac * (this.guideStepCount - 2))));
        this.onStepProgress?.(activeCardStep, this.guideStepCount);
      } else {
        this.ironTip.visible = false;
      }
      return true;
    }

    // ─── PHASE 3: Inspection & Green Finish Flash (5.8s to 6.6s) ─────────────
    if (t > 5.8 && t <= 6.6) {
      this._currentPhase = 3;
      this.ironTip.visible = false;
      const flashT = (t - 5.8) / 0.8;
      const flashIntensity = Math.sin(flashT * Math.PI) * 0.9;

      this.currentObj.traverse((child) => {
        if (child.isMesh && child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((m) => {
            m?.emissive?.setHex(0x22c55e);
            if (m && m.emissiveIntensity !== undefined) m.emissiveIntensity = flashIntensity;
          });
        }
      });

      this.orderedPads.forEach((p) => {
        p.mat.color.setHex(0x22c55e);
        p.mat.emissive.setHex(0x22c55e);
        p.mat.emissiveIntensity = 0.8 + flashIntensity * 0.4;
      });
      // Thermal pads stay distinctly violet (paste/hot-air reminder)
      this.thermalPads.forEach((p) => {
        p.mat.color.setHex(0xa855f7);
        p.mat.emissive.setHex(0xa855f7);
        p.mat.emissiveIntensity = 0.75;
      });

      this.onStepProgress?.(this.guideStepCount, this.guideStepCount);
      return true;
    }

    // ─── PHASE 4: Completion & Hold in Soldered State (>= 6.6s) ──────────────
    if (t > 6.6 && !this.isCompleted) {
      this._currentPhase = 4;
      this.isCompleted = true;
      this.ironTip.visible = false;

      this.origMaterials.forEach((recs) => {
        recs.forEach((rec) => {
          if (rec?.mat) {
            if (rec.mat.emissive) rec.mat.emissive.copy(rec.emissive);
            rec.mat.emissiveIntensity = rec.emissiveIntensity;
          }
        });
      });

      this.orderedPads.forEach((p) => {
        p.mat.emissive.setHex(0x22c55e);
        p.mat.emissiveIntensity = 0.55;
        p.group.visible = true;
      });
      this.thermalPads.forEach((p) => {
        p.mat.color.setHex(0xa855f7);
        p.mat.emissive.setHex(0xa855f7);
        p.mat.emissiveIntensity = 0.65;
        p.group.visible = true;
      });

      this.onStepProgress?.(this.guideStepCount, this.guideStepCount);
      this.onComplete?.();
      this.requestRender();
      return false;
    }

    if (this.isCompleted) {
      return false;
    }

    return true;
  }

  stopDemo() {
    if (!this.isActive && !this.isCompleted) return;

    if (this.currentObj) {
      this.currentObj.position.copy(this.basePos);

      this.origMaterials.forEach((recs) => {
        recs.forEach((rec) => {
          if (rec?.mat) {
            if (rec.mat.emissive) rec.mat.emissive.copy(rec.emissive);
            rec.mat.emissiveIntensity = rec.emissiveIntensity;
          }
        });
      });
    }

    this._clearPads();
    this.demoGroup.visible = false;
    this.isActive = false;
    this.isCompleted = false;
    this._currentPhase = 0;
    this.currentCompId = null;
    this.currentPartMeta = null;
    this.currentPadInfo = null;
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

  dispose() {
    this.stopDemo();
    if (this.ironTip) {
      this.ironTip.traverse((c) => {
        c.geometry?.dispose?.();
        if (Array.isArray(c.material)) c.material.forEach((m) => m?.dispose?.());
        else c.material?.dispose?.();
      });
    }
    this.scene?.remove(this.demoGroup);
  }
}
