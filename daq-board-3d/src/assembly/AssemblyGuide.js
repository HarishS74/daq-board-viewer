/**
 * AssemblyGuide.js
 * 
 * Clean 3D Assembly Engine for the 20Kg DAQ Board (Rev 1.4).
 * - Board stays locked at center (0, 0, 0); panning disabled during guide mode.
 * - Start empty: bare board on open, parts appear only with their step.
 * - Fixed 1.5 s animation duration; autoplay delay 0.5 s.
 * - Smooth fly-in with orange landing pulse; backward navigation flies parts out and hides them.
 * - No ghosting, no camera fly-to on part click (in-place pulse only).
 */

import * as THREE from 'three';
import { ISO_CAMERA_CONFIG } from '../main.js';
import { SolderDemoManager } from './SolderDemoManager.js';

export class AssemblyGuide {
  constructor({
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
  }) {
    this.scene = scene;
    this.camera = camera;
    this.controls = controls;
    this.componentMap = componentMap;
    this.pcb = pcb;
    this.dataManager = dataManager;
    this.requestRender = requestRender;
    this.animateCameraTo = animateCameraTo;
    this.setHUD = setHUD;
    this.setButtonActive = setButtonActive;

    this.isActive = false;
    this.currentStep = 0; // 0 = bare board (empty), 1..9 = assembly steps
    this.totalSteps = 9;

    this.testPointGroup = new THREE.Group();
    this.testPointGroup.name = 'Stage3TestPointsGroup';
    this.scene.add(this.testPointGroup);
    this.testPointGroup.visible = false;

    // Fixed timing per requirement:
    // "Each step's animation lasts exactly 1.5 seconds (parts staggered inside that time). Autoplay waits about 0.5 s after each step before the next one."
    this.STEP_DURATION = 1.5;
    this.AUTOPLAY_WAIT = 0.5;

    this.isPlaying = false;
    this.playTimer = null;

    // Component transform cache:
    // compId -> { compId, obj, basePos, baseRot, explodedPos, explodedRot, meshRecords }
    this.compCache = new Map();
    this.isInitialized = false;

    // Active animating components:
    // Array of { compId, cacheItem, obj, startPos, endPos, elapsed, delay, duration, landingFlashed, isFlyIn }
    this.animatingParts = [];
    this.flashingMeshes = [];

    // Callbacks for step changes
    this.onStepChangeCallbacks = new Set();

    // Camera animation state for per-step angles and per-part close-up focus
    this.cameraAnimating = false;
    this.cameraAnimElapsed = 0;
    this.cameraAnimDuration = 0.9; // 900 ms ease-in-out
    this.camStartAzimuth = 0;
    this.camStartElevation = 0;
    this.camStartDistance = 4.0;
    this.camEndAzimuth = 0;
    this.camEndElevation = 0;
    this.camEndDistance = 4.0;
    this.camDeltaAzimuth = 0;
    this.isElevationCrossing = false;
    this.camStartTarget = new THREE.Vector3(0, 0, 0);
    this.camEndTarget = new THREE.Vector3(0, 0, 0);
    this._tmpTarget = new THREE.Vector3();

    // Solder Demo Engine for in-place component demo
    this.solderDemo = new SolderDemoManager({
      scene: this.scene,
      dataManager: this.dataManager,
      requestRender: this.requestRender,
      onStepProgress: (stepIdx, total) => {
        window.dispatchEvent(new CustomEvent('assembly-solder-step-progress', {
          detail: { stepIdx, total }
        }));
      },
      onPhaseChange: (phase, info) => {
        if (phase === 2 && info?.isThroughHole && info?.solderFromBottom && this.activeDemoPartId === info.compId) {
          const item = this.compCache.get(info.compId);
          if (item) {
            this.focusCameraOnPart(info.compId, item, info.partMeta, { forceBackside: true, transitionMs: 900 });
          }
        }
      },
      onComplete: () => {
        window.dispatchEvent(new CustomEvent('assembly-solder-complete'));
        // Do not auto-resume autoplay while user is inspecting the solder card
      }
    });
    this.activeDemoPartId = null;
    this.wasPlayingBeforeDemo = false;
    this.demoPrevCameraPos = null;
    this.demoPrevControlsTarget = null;
    this.demoPrevNear = 0.1;
    this._onControlsStart = () => {
      if (this.isActive && this.cameraAnimating) {
        this.cameraAnimating = false;
      }
    };
  }

  init() {
    if (this.isInitialized || !this.componentMap || this.componentMap.size === 0) return;
    this.totalSteps = this.dataManager.assemblyData?.steps?.length || 9;

    // Cancel automatic camera animation if user starts manually orbiting
    this.controls?.addEventListener('start', this._onControlsStart);

    let zmid = 0;
    let cx = 0;
    let cy = 0;
    if (this.pcb) {
      const pcbBox = new THREE.Box3().setFromObject(this.pcb);
      zmid = (pcbBox.min.z + pcbBox.max.z) / 2;
      cx = (pcbBox.min.x + pcbBox.max.x) / 2;
      cy = (pcbBox.min.y + pcbBox.max.y) / 2;
      // Ensure the PCB body is ALWAYS visible
      this.pcb.visible = true;
      this.pcb.traverse((child) => { child.visible = true; });
    }

    this.componentMap.forEach((obj, compId) => {
      // CLASSIFICATION GUARD: Never put the PCB body/layers into parts cache!
      if (compId === 'PCB' || compId.toLowerCase().includes('pcb') || obj.userData?.isPCB) {
        return;
      }

      const basePos = obj.position.clone();
      const baseRot = obj.quaternion.clone();

      const worldPos = new THREE.Vector3();
      obj.getWorldPosition(worldPos);

      const partMeta = this.dataManager.getPartByCompId(compId);
      const isBottom = partMeta ? partMeta.side === 'bottom' : (worldPos.z < zmid || worldPos.y < zmid);

      const liftDist = isBottom ? -0.065 : 0.075;
      const spreadX = (worldPos.x - cx) * 0.15;
      const spreadY = (worldPos.y - cy) * 0.15;

      const explodedPos = basePos.clone();
      explodedPos.z += liftDist;
      explodedPos.x += spreadX;
      explodedPos.y += spreadY;

      const meshRecords = [];
      obj.traverse((child) => {
        if (child.isMesh && child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((m) => {
            meshRecords.push({
              mesh: child,
              material: m,
              origTransparent: m.transparent,
              origOpacity: m.opacity,
              origDepthWrite: m.depthWrite,
              origEmissive: m.emissive ? m.emissive.clone() : new THREE.Color(0x000000),
              origEmissiveIntensity: m.emissiveIntensity || 0
            });
          });
        }
      });

      this.compCache.set(compId, {
        compId,
        obj,
        side: isBottom ? 'bottom' : 'top',
        basePos,
        baseRot,
        explodedPos,
        explodedRot: baseRot.clone(),
        meshRecords
      });
    });

    this.isInitialized = true;
  }

  activate() {
    if (!this.isInitialized) {
      this.init();
    }

    this.isActive = true;

    // 1. Save previous camera state for clean restoration on close
    if (this.camera && this.controls) {
      this.prevCameraPos = this.camera.position.clone();
      this.prevControlsTarget = this.controls.target.clone();
      this.prevControlsEnablePan = this.controls.enablePan;
    }

    // 2. Lock camera target to exact board center (0,0,0) & disable panning
    if (this.controls) {
      this.controls.enablePan = false;
      this.controls.target.copy(ISO_CAMERA_CONFIG.target);
      this.controls.minDistance = 1.0;
      this.controls.maxDistance = 6.0;
    }

    // Set camera immediately to Step 1 preset (Bottom-side view from underneath)
    const preset1 = this.getStepCameraPreset(1);
    const pos1 = this.positionFromSpherical(preset1.azimuth, preset1.elevation, preset1.distance);
    if (this.camera) {
      this.camera.position.copy(pos1);
      this.camera.lookAt(0, 0, 0);
      this.camera.updateProjectionMatrix();
    }

    // 3. Ensure the bare green PCB board is ALWAYS fully visible
    if (this.pcb) {
      this.pcb.visible = true;
      this.pcb.traverse((child) => { child.visible = true; });
    }

    // 4. Start completely empty: NO parts visible (not even for one frame)
    this.compCache.forEach(({ obj, basePos, baseRot }) => {
      obj.position.copy(basePos);
      obj.quaternion.copy(baseRot);
      obj.visible = false;
    });

    this.animatingParts = [];
    this.clearAllFlashes();
    this._clearTestPointMarkers();

    // 5. Reset to Step 1 with bare board
    this.currentStep = 1;
    this.notifyStepChange();

    // 6. Autoplay starts after about 0.8s: step 1 parts fly in
    this.pause();
    this.isPlaying = true;
    this.playTimer = setTimeout(() => {
      if (!this.isActive || !this.isPlaying) return;
      this.goToStep(1, true);
    }, 800);

    window.dispatchEvent(new CustomEvent('assembly-guide-activated'));
    this.requestRender();
  }

  deactivate() {
    this.pause();
    this.stopPartSolderDemo(false);
    this.isActive = false;
    this.cameraAnimating = false;
    this.animatingParts = [];
    this.clearAllFlashes();
    this._clearTestPointMarkers();

    // Restore OrbitControls panning
    if (this.controls) {
      this.controls.enablePan = this.prevControlsEnablePan !== undefined ? this.prevControlsEnablePan : true;
      this.controls.minDistance = 0.35;
      this.controls.maxDistance = 16;
    }

    // Restore previous camera view
    if (this.prevCameraPos && this.prevControlsTarget) {
      this.animateCameraTo(this.prevControlsTarget, this.prevCameraPos);
    }

    // Restore full assembled view (all parts visible on pads)
    this.compCache.forEach(({ obj, basePos, baseRot, meshRecords }) => {
      obj.position.copy(basePos);
      obj.quaternion.copy(baseRot);
      obj.visible = true;

      meshRecords.forEach((rec) => {
        const m = rec.material;
        m.transparent = rec.origTransparent;
        m.opacity = rec.origOpacity;
        m.depthWrite = rec.origDepthWrite;
        if (m.emissive) m.emissive.copy(rec.origEmissive);
        m.emissiveIntensity = rec.origEmissiveIntensity;
      });
    });

    // Ensure PCB is visible
    if (this.pcb) {
      this.pcb.visible = true;
      this.pcb.traverse((child) => { child.visible = true; });
    }

    window.dispatchEvent(new CustomEvent('assembly-guide-deactivated'));
    this.requestRender();
  }

  toggle() {
    if (this.isActive) {
      this.deactivate();
      return false;
    } else {
      this.activate();
      return true;
    }
  }

  onStepChange(fn) {
    this.onStepChangeCallbacks.add(fn);
    return () => this.onStepChangeCallbacks.delete(fn);
  }

  notifyStepChange() {
    this.onStepChangeCallbacks.forEach((fn) => fn(this.currentStep, this.getStepData(this.currentStep)));
  }

  getStepData(stepNum) {
    if (!this.dataManager.assemblyData || !this.dataManager.assemblyData.steps) return null;
    return this.dataManager.assemblyData.steps.find((s) => s.step === stepNum) || null;
  }

  // ─── Camera Angles & Spherical Interpolation ────────────────────────────────
  getStepCameraPreset(stepNum) {
    const stepData = this.getStepData(stepNum);
    if (stepData && stepData.camera_preset) {
      return stepData.camera_preset;
    }
    if (stepNum === 1) {
      return { azimuth: 40.0, elevation: -60.0, distance: 3.85, transition_ms: 900, label: 'Bottom 3/4 View' };
    }
    return { azimuth: 42.8, elevation: 27.5, distance: 4.23, transition_ms: 900, label: 'Isometric View' };
  }

  sphericalFromPosition(pos) {
    const r = Math.max(pos.length(), 0.001);
    const elevation = Math.asin(Math.max(-1, Math.min(1, pos.y / r))) * (180 / Math.PI);
    const azimuth = Math.atan2(pos.x, pos.z) * (180 / Math.PI);
    return { azimuth, elevation, distance: r };
  }

  positionFromSpherical(azimuthDeg, elevationDeg, distance) {
    const theta = azimuthDeg * (Math.PI / 180);
    const phi = elevationDeg * (Math.PI / 180);
    const rCosPhi = distance * Math.cos(phi);
    return new THREE.Vector3(
      rCosPhi * Math.sin(theta),
      distance * Math.sin(phi),
      rCosPhi * Math.cos(theta)
    );
  }

  animateCameraToPreset(preset, targetPoint = null) {
    if (!this.camera || !preset) return;
    this.camStartTarget.copy(this.controls ? this.controls.target : ISO_CAMERA_CONFIG.target);
    this.camEndTarget.copy(targetPoint || ISO_CAMERA_CONFIG.target);

    const startOffset = this.camera.position.clone().sub(this.camStartTarget);
    const currentSpherical = this.sphericalFromPosition(startOffset);

    this.camStartAzimuth = currentSpherical.azimuth;
    this.camStartElevation = currentSpherical.elevation;
    this.camStartDistance = currentSpherical.distance;

    this.camEndAzimuth = preset.azimuth;
    this.camEndElevation = preset.elevation;
    this.camEndDistance = preset.distance;

    let delta = this.camEndAzimuth - this.camStartAzimuth;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    this.camDeltaAzimuth = delta;

    this.isElevationCrossing = (this.camStartElevation * this.camEndElevation < 0);
    this.cameraAnimDuration = (preset.transition_ms || 900) / 1000;
    this.cameraAnimElapsed = 0;
    this.cameraAnimating = true;

    this.requestRender();
  }

  resetToCurrentStepCamera() {
    if (this.controls) {
      this.controls.minDistance = 1.0;
    }
    const preset = this.getStepCameraPreset(this.currentStep);
    this.animateCameraToPreset(preset, ISO_CAMERA_CONFIG.target);
  }

  focusCameraOnPart(compId, item, partMeta, opts = {}) {
    if (!this.camera || !item?.obj) return;

    item.obj.updateMatrixWorld(true);
    const focusBox = new THREE.Box3().setFromObject(item.obj);
    if (this.solderDemo && Array.isArray(this.solderDemo.pads)) {
      this.solderDemo.pads.forEach((pad) => {
        if (pad?.worldPos) focusBox.expandByPoint(pad.worldPos);
      });
    }

    const targetCenter = new THREE.Vector3();
    focusBox.getCenter(targetCenter);
    const boxSize = new THREE.Vector3();
    focusBox.getSize(boxSize);

    const partSpan = Math.max(boxSize.x, boxSize.z, boxSize.y, 0.02);
    const isTH = partMeta?.mount_type === 'through_hole';
    const placementBackside = partMeta ? partMeta.side === 'bottom' : (item.side === 'bottom');
    const solderBackside = this.solderDemo ? !!this.solderDemo.solderFromBottom : (isTH || placementBackside);
    const focusBackside = (typeof opts.forceBackside === 'boolean')
      ? opts.forceBackside
      : solderBackside;

    const curTarget = this.controls ? this.controls.target : ISO_CAMERA_CONFIG.target;
    const curSph = this.sphericalFromPosition(this.camera.position.clone().sub(curTarget));
    const targetAzimuth = Math.abs(curSph.elevation) > 80 ? 40.0 : curSph.azimuth;
    const clampedElev = Math.max(-82.0, Math.min(82.0, focusBackside ? -52.0 : 50.0));
    const targetDistance = Math.min(1.15, Math.max(0.28, partSpan * 3.8));

    // Dynamically pull near plane closer so small passives do not clip while zoomed in
    const nextNear = Math.max(0.005, Math.min(0.1, targetDistance * 0.05));
    if (Math.abs(this.camera.near - nextNear) > 1e-4) {
      this.camera.near = nextNear;
      this.camera.updateProjectionMatrix();
    }

    if (this.controls) {
      this.controls.minDistance = 0.14;
    }

    this.animateCameraToPreset({
      azimuth: targetAzimuth,
      elevation: clampedElev,
      distance: targetDistance,
      transition_ms: opts.transitionMs || 900
    }, targetCenter);
  }

  // ─── Step Navigation & Animation ───────────────────────────────────────────
  goToStep(targetStep, animate = true) {
    if (!this.isInitialized) this.init();

    if (this.solderDemo && this.solderDemo.isActive) {
      this.solderDemo.stopDemo();
      this.activeDemoPartId = null;
    }
    if (this.controls) {
      this.controls.minDistance = 1.0;
    }

    if (this.playTimer) {
      clearTimeout(this.playTimer);
      this.playTimer = null;
    }

    const prevStep = this.currentStep;
    const clampedStep = Math.max(1, Math.min(this.totalSteps, targetStep));
    this.currentStep = clampedStep;

    const stepData = this.getStepData(this.currentStep);
    const preset = this.getStepCameraPreset(this.currentStep);

    // Apply per-step camera angle
    if (animate) {
      this.animateCameraToPreset(preset);
    } else {
      const pos = this.positionFromSpherical(preset.azimuth, preset.elevation, preset.distance);
      this.camera.position.copy(pos);
      this.camera.lookAt(0, 0, 0);
      this.controls?.target.set(0, 0, 0);
    }

    // Ensure PCB is ALWAYS visible
    if (this.pcb) {
      this.pcb.visible = true;
      this.pcb.traverse((child) => { child.visible = true; });
    }

    this.animatingParts = [];
    this.clearAllFlashes();
    this._clearTestPointMarkers();

    const steps = this.dataManager.assemblyData?.steps || [];
    const priorIds = new Set();
    const currentIds = new Set();
    const laterIds = new Set();

    steps.forEach((s) => {
      const ids = s.part_ids || [];
      if (s.step < this.currentStep) {
        ids.forEach((id) => priorIds.add(id));
      } else if (s.step === this.currentStep) {
        ids.forEach((id) => currentIds.add(id));
      } else {
        ids.forEach((id) => laterIds.add(id));
      }
    });

    const isMovingForward = clampedStep > prevStep || clampedStep === 1;
    const isSingleStepBack = clampedStep === prevStep - 1;

    // 1. Prior parts: immediately placed solid on pads
    priorIds.forEach((id) => {
      const item = this.compCache.get(id);
      if (item) {
        item.obj.position.copy(item.basePos);
        item.obj.quaternion.copy(item.baseRot);
        item.obj.visible = true;
      }
    });

    // 2. Later parts: completely hidden
    laterIds.forEach((id) => {
      const item = this.compCache.get(id);
      if (item) {
        item.obj.visible = false;
      }
    });

    // 3. Current step parts:
    if (animate && isMovingForward) {
      // Fly in from exploded position to pad
      const count = currentIds.size || 1;
      let idx = 0;

      currentIds.forEach((id) => {
        const item = this.compCache.get(id);
        if (!item) return;

        item.obj.position.copy(item.explodedPos);
        item.obj.quaternion.copy(item.baseRot);
        item.obj.visible = true;

        // Total step duration is 1.5s; camera starts moving first over 900ms, parts stagger in
        const baseDelay = 0.20;
        const maxStagger = count > 50 ? 0.65 : (count > 20 ? 0.40 : 0.25);
        const delay = baseDelay + (idx / Math.max(count, 1)) * maxStagger;
        const duration = Math.max(0.45, this.STEP_DURATION - delay);
        idx++;

        this.animatingParts.push({
          compId: id,
          cacheItem: item,
          obj: item.obj,
          startPos: item.explodedPos.clone(),
          endPos: item.basePos.clone(),
          elapsed: 0,
          delay,
          duration,
          landingFlashed: false,
          isFlyIn: true
        });
      });
    } else if (animate && isSingleStepBack) {
      // Going 1 step backward: prevStep parts fly back out to exploded position and hide
      const prevStepParts = this.getStepData(prevStep)?.part_ids || [];
      const count = prevStepParts.length || 1;
      let idx = 0;

      prevStepParts.forEach((id) => {
        const item = this.compCache.get(id);
        if (!item) return;

        item.obj.position.copy(item.basePos);
        item.obj.visible = true;

        const maxStagger = count > 50 ? 0.65 : (count > 20 ? 0.40 : 0.25);
        const delay = (idx / Math.max(count, 1)) * maxStagger;
        const duration = this.STEP_DURATION - delay;
        idx++;

        this.animatingParts.push({
          compId: id,
          cacheItem: item,
          obj: item.obj,
          startPos: item.basePos.clone(),
          endPos: item.explodedPos.clone(),
          elapsed: 0,
          delay,
          duration,
          landingFlashed: true,
          isFlyIn: false // Flies out then hides
        });
      });

      // Current step parts stay solid on pads
      currentIds.forEach((id) => {
        const item = this.compCache.get(id);
        if (item) {
          item.obj.position.copy(item.basePos);
          item.obj.visible = true;
        }
      });
    } else {
      // Instant placement
      currentIds.forEach((id) => {
        const item = this.compCache.get(id);
        if (item) {
          item.obj.position.copy(item.basePos);
          item.obj.quaternion.copy(item.baseRot);
          item.obj.visible = true;
        }
      });
    }

    this.notifyStepChange();
    this.requestRender();

    // If autoplaying, schedule next step after 1.5s animation + 0.5s pause = 2.0s
    if (this.isPlaying) {
      const totalWait = (this.STEP_DURATION + this.AUTOPLAY_WAIT) * 1000;
      this.playTimer = setTimeout(() => {
        if (!this.isPlaying || !this.isActive) return;
        if (this.currentStep < this.totalSteps) {
          this.goToStep(this.currentStep + 1, true);
        } else {
          this.pause(); // All steps finished
        }
      }, totalWait);
    }
  }

  nextStep() {
    if (this.currentStep < this.totalSteps) {
      this.goToStep(this.currentStep + 1, true);
    }
  }

  prevStep() {
    if (this.currentStep > 1) {
      this.goToStep(this.currentStep - 1, true);
    }
  }

  play() {
    if (this.isPlaying) return;
    this.isPlaying = true;

    if (this.currentStep >= this.totalSteps) {
      this.goToStep(1, true);
    } else {
      this.scheduleAutoplay();
    }
  }

  pause() {
    this.isPlaying = false;
    if (this.playTimer) {
      clearTimeout(this.playTimer);
      this.playTimer = null;
    }
  }

  togglePlay() {
    if (this.isPlaying) {
      this.pause();
      return false;
    } else {
      this.play();
      return true;
    }
  }

  scheduleAutoplay() {
    if (!this.isPlaying) return;
    if (this.playTimer) clearTimeout(this.playTimer);

    const totalStepTime = (this.STEP_DURATION + this.AUTOPLAY_WAIT) * 1000;
    this.playTimer = setTimeout(() => {
      if (!this.isPlaying || !this.isActive) return;
      if (this.currentStep < this.totalSteps) {
        this.nextStep();
      } else {
        this.pause();
      }
    }, totalStepTime);
  }

  // ─── Highlight Pulse & Solder Demo on Component Click ───────────────────────
  pulsePart(compId) {
    if (!compId) return;
    const item = this.compCache.get(compId);
    if (!item) return;

    // Make sure it's visible
    item.obj.visible = true;

    this.triggerLandingFlash(item, 0.6);
    this.requestRender();
  }

  startPartSolderDemo(compId) {
    if (!compId) return;
    const item = this.compCache.get(compId);
    if (!item) return;

    const partMeta = this.dataManager.getPartByCompId(compId);
    const holdSt = this.dataManager.getPartHoldStatus(partMeta);
    if (holdSt?.blocked) {
      this.focusPartOnly(compId);
      window.dispatchEvent(new CustomEvent('assembly-part-hold-blocked', {
        detail: { compId, partMeta, reason: holdSt.reason }
      }));
      return;
    }

    // Ensure component is seated at base transform and visible
    item.obj.position.copy(item.basePos);
    item.obj.quaternion.copy(item.baseRot);
    item.obj.visible = true;
    item.obj.updateMatrixWorld(true);

    // Pause autoplay if active
    if (this.isPlaying) {
      this.wasPlayingBeforeDemo = true;
      this.pause();
    }

    if (!this.activeDemoPartId && this.camera) {
      this.demoPrevCameraPos = this.camera.position.clone();
      this.demoPrevControlsTarget = this.controls ? this.controls.target.clone() : ISO_CAMERA_CONFIG.target.clone();
      this.demoPrevNear = this.camera.near;
    }

    const prevMeta = this.dataManager.getPartByCompId(compId);
    this.activeDemoPartId = compId;
    this.solderDemo.startDemo(compId, item.obj, prevMeta);

    const isTH = prevMeta?.mount_type === 'through_hole';
    const phase1Backside = isTH
      ? (prevMeta?.side === 'bottom')
      : !!(this.solderDemo ? this.solderDemo.solderFromBottom : (prevMeta?.side === 'bottom' || item.side === 'bottom'));

    this.focusCameraOnPart(compId, item, prevMeta, {
      forceBackside: phase1Backside,
      transitionMs: 900
    });

    const isPartBottom = this.solderDemo
      ? !!this.solderDemo.solderFromBottom
      : ((prevMeta?.mount_type === 'through_hole') || (prevMeta ? prevMeta.side === 'bottom' : (item.side === 'bottom')));

    window.dispatchEvent(new CustomEvent('assembly-solder-demo-started', {
      detail: {
        compId,
        partMeta: prevMeta,
        isOccluded: false,
        isBottom: isPartBottom,
        targetPreset: isPartBottom ? this.getStepCameraPreset(1) : this.getStepCameraPreset(2)
      }
    }));
  }

  focusPartOnly(compId) {
    if (!compId) return;
    const item = this.compCache.get(compId);
    if (!item) return;
    item.obj.position.copy(item.basePos);
    item.obj.quaternion.copy(item.baseRot);
    item.obj.visible = true;
    item.obj.updateMatrixWorld(true);
    if (!this.activeDemoPartId && this.camera) {
      this.demoPrevCameraPos = this.camera.position.clone();
      this.demoPrevControlsTarget = this.controls ? this.controls.target.clone() : ISO_CAMERA_CONFIG.target.clone();
      this.demoPrevNear = this.camera.near;
    }
    const partMeta = this.dataManager.getPartByCompId(compId);
    this.activeDemoPartId = compId;
    this.triggerLandingFlash(item, 0.8);
    this.focusCameraOnPart(compId, item, partMeta, {
      forceBackside: partMeta?.side === 'bottom',
      transitionMs: 900
    });
    window.dispatchEvent(new CustomEvent('assembly-solder-demo-started', {
      detail: {
        compId,
        partMeta,
        isOccluded: false,
        isBottom: partMeta?.side === 'bottom',
        targetPreset: this.getStepCameraPreset(this.currentStep || 1)
      }
    }));
  }

  _clearTestPointMarkers() {
    if (!this.testPointGroup) return;
    while (this.testPointGroup.children.length > 0) {
      const c = this.testPointGroup.children[0];
      this.testPointGroup.remove(c);
      if (c.geometry) c.geometry.dispose();
      if (c.material) c.material.dispose();
    }
    this.testPointGroup.visible = false;
  }

  _updateStage3TestPointMarkers(show) {
    this._clearTestPointMarkers();
    if (!show || !this.pcb) return;
    const st3 = this.dataManager.getStageData(3);
    const tps = st3?.test_points || [];
    if (!tps.length) return;

    this.pcb.updateMatrixWorld(true);
    const pcbBox = new THREE.Box3().setFromObject(this.pcb);
    const topY = pcbBox.max.y + 0.004;

    const anchorMap = {
      'PCB-085': 'U8',
      'PCB-086': 'IC1',
      'PCB-087': 'IC2',
      'PCB-092': 'U3',
      'PCB-091': 'J7'
    };
    const offsetMap = {
      'PCB-085': [0.05, 0.02],
      'PCB-086': [0.035, -0.02],
      'PCB-087': [0.035, -0.02],
      'PCB-092': [0.035, 0.02],
      'PCB-091': [0.06, 0.03]
    };

    tps.forEach((tp) => {
      const hostRef = anchorMap[tp.bom_id];
      const hostMeta = hostRef ? this.dataManager.getPartByRef(hostRef) : null;
      const hostItem = hostMeta ? this.compCache.get(hostMeta.id) : null;
      let wx = 0;
      let wz = 0;
      if (hostItem) {
        const b = new THREE.Box3().setFromObject(hostItem.obj);
        const c = new THREE.Vector3();
        b.getCenter(c);
        const [ox, oz] = offsetMap[tp.bom_id] || [0.03, 0.02];
        wx = c.x + ox;
        wz = c.z + oz;
      }

      const ringGeom = new THREE.RingGeometry(0.012, 0.022, 24);
      ringGeom.rotateX(-Math.PI / 2);
      const isGnd = tp.label === 'GND';
      const ringMat = new THREE.MeshBasicMaterial({
        color: isGnd ? 0x0ea5e9 : 0xf59e0b,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92
      });
      const ring = new THREE.Mesh(ringGeom, ringMat);
      ring.position.set(wx, topY, wz);
      this.testPointGroup.add(ring);

      const dotGeom = new THREE.CircleGeometry(0.008, 16);
      dotGeom.rotateX(-Math.PI / 2);
      const dotMat = new THREE.MeshBasicMaterial({
        color: isGnd ? 0x38bdf8 : 0xfde68a,
        side: THREE.DoubleSide
      });
      const dot = new THREE.Mesh(dotGeom, dotMat);
      dot.position.set(wx, topY + 0.0005, wz);
      this.testPointGroup.add(dot);
    });
    this.testPointGroup.visible = true;
  }

  stopPartSolderDemo(restoreCamera = true) {
    if (this.solderDemo && this.solderDemo.isActive) {
      this.solderDemo.stopDemo();
    }
    this.activeDemoPartId = null;

    if (this.camera && this.demoPrevNear) {
      this.camera.near = this.demoPrevNear;
      this.camera.updateProjectionMatrix();
    }

    if (restoreCamera && this.isActive) {
      if (this.demoPrevCameraPos && this.demoPrevControlsTarget) {
        if (this.controls) this.controls.minDistance = 1.0;
        const sph = this.sphericalFromPosition(
          this.demoPrevCameraPos.clone().sub(this.demoPrevControlsTarget)
        );
        this.animateCameraToPreset({
          azimuth: sph.azimuth,
          elevation: Math.max(-82, Math.min(82, sph.elevation)),
          distance: sph.distance,
          transition_ms: 900
        }, this.demoPrevControlsTarget.clone());
      } else {
        this.resetToCurrentStepCamera();
      }
    }
    this.demoPrevCameraPos = null;
    this.demoPrevControlsTarget = null;

    window.dispatchEvent(new CustomEvent('assembly-solder-demo-stopped'));
    if (this.wasPlayingBeforeDemo) {
      this.wasPlayingBeforeDemo = false;
      this.play();
    }
  }

  replayPartSolderDemo() {
    if (this.solderDemo) {
      this.solderDemo.replay();
    }
  }

  triggerLandingFlash(cacheItem, duration = 0.45) {
    const { meshRecords } = cacheItem;
    meshRecords.forEach((rec) => {
      const m = rec.material;
      if (m && m.emissive) {
        m.emissive.setHex(0xf97316); // Orange pulse
        m.emissiveIntensity = 0.95;

        this.flashingMeshes.push({
          material: m,
          elapsed: 0,
          duration,
          origEmissive: rec.origEmissive,
          origIntensity: rec.origEmissiveIntensity
        });
      }
    });
  }

  clearAllFlashes() {
    this.flashingMeshes.forEach(({ material, origEmissive, origIntensity }) => {
      if (material && material.emissive) {
        material.emissive.copy(origEmissive);
        material.emissiveIntensity = origIntensity;
      }
    });
    this.flashingMeshes = [];
  }

  // ─── Render Frame Animation Update ─────────────────────────────────────────
  update(dt) {
    let needsRender = false;

    // 0a. Solder demo animation
    if (this.solderDemo && this.solderDemo.isActive) {
      needsRender = this.solderDemo.update(dt) || needsRender;
    }

    // 0b. Smooth spherical camera angle transition (900 ms ease-in-out)
    if (this.cameraAnimating) {
      needsRender = true;
      this.cameraAnimElapsed += dt;
      const p = Math.min(this.cameraAnimElapsed / this.cameraAnimDuration, 1.0);
      // Ease in-out cubic
      const easeP = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;

      const currentAzimuth = this.camStartAzimuth + this.camDeltaAzimuth * easeP;
      const currentElevation = this.camStartElevation + (this.camEndElevation - this.camStartElevation) * easeP;
      let currentDist = this.camStartDistance + (this.camEndDistance - this.camStartDistance) * easeP;

      // If crossing the board plane (negative to positive or vice-versa), outward arc ensures no clipping
      if (this.isElevationCrossing) {
        currentDist += 0.45 * Math.sin(Math.PI * easeP);
      }

      this._tmpTarget.lerpVectors(this.camStartTarget, this.camEndTarget, easeP);
      if (this.camera && this.camera.position && Number.isFinite(this.camera.position.length())) {
        const curTarget = this.controls ? this.controls.target : this._tmpTarget;
        const clamped = Math.max(-82, Math.min(82, currentElevation));
        const pos = this._tmpTarget.clone().add(this.positionFromSpherical(currentAzimuth, clamped, currentDist));
        this.camera.position.copy(pos);
        this.camera.lookAt(this._tmpTarget);
        if (this.controls) {
          this.controls.target.copy(this._tmpTarget);
        }
      }

      if (p >= 1.0) {
        this.cameraAnimating = false;
      }
    }

    // 1. Moving parts (fly-in / fly-out over exactly 1.5s)
    if (this.animatingParts.length > 0) {
      needsRender = true;

      for (let i = this.animatingParts.length - 1; i >= 0; i--) {
        const item = this.animatingParts[i];
        item.elapsed += dt;

        if (item.elapsed < item.delay) {
          continue;
        }

        const activeT = Math.min((item.elapsed - item.delay) / item.duration, 1.0);
        // Smooth ease-out cubic
        const easeT = 1 - Math.pow(1 - activeT, 3);

        item.obj.position.lerpVectors(item.startPos, item.endPos, easeT);

        // Flash pulse when landing on pad
        if (activeT >= 0.95 && !item.landingFlashed && item.isFlyIn) {
          item.landingFlashed = true;
          this.triggerLandingFlash(item.cacheItem);
        }

        if (activeT >= 1.0) {
          item.obj.position.copy(item.endPos);
          if (!item.isFlyIn) {
            item.obj.visible = false; // Hide on fly-out finish
          }
          this.animatingParts.splice(i, 1);
        }
      }
    }

    // 2. Flashing pulse fade-out
    if (this.flashingMeshes.length > 0) {
      needsRender = true;

      for (let i = this.flashingMeshes.length - 1; i >= 0; i--) {
        const flash = this.flashingMeshes[i];
        flash.elapsed += dt;
        const p = Math.min(flash.elapsed / flash.duration, 1.0);

        const currentIntensity = (1.0 - p) * 0.95;
        flash.material.emissiveIntensity = THREE.MathUtils.lerp(
          currentIntensity,
          flash.origIntensity,
          p
        );

        if (p >= 1.0) {
          flash.material.emissive.copy(flash.origEmissive);
          flash.material.emissiveIntensity = flash.origIntensity;
          this.flashingMeshes.splice(i, 1);
        }
      }
    }

    return needsRender;
  }

  dispose() {
    if (this.playTimer) {
      clearTimeout(this.playTimer);
      this.playTimer = null;
    }
    this.clearAllFlashes();
    this._clearTestPointMarkers();
    if (this.testPointGroup) {
      this.scene.remove(this.testPointGroup);
      this.testPointGroup = null;
    }
    this.controls?.removeEventListener('start', this._onControlsStart);
    this.solderDemo?.dispose?.();
    this.onStepChangeCallbacks?.clear();
  }
}
