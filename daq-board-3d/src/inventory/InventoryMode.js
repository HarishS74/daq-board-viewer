/**
 * InventoryMode.js
 *
 * 3D viewport tinting and floating status badge for Inventory Mode.
 * Clones materials per-mesh (never mutating shared materials), restores exact originals on exit,
 * never tints the bare PCB, and supports "Show only missing" dimming.
 */
import * as THREE from 'three';

const COLOR_COVERED = new THREE.Color('#43C59E');
const COLOR_MISSING = new THREE.Color('#C62828');
const COLOR_UNLINKED = new THREE.Color('#94A3B8');

export class InventoryMode {
  constructor({ scene, camera, controls, compCache, pcb, dataManager, requestRender }) {
    this.scene = scene;
    this.camera = camera;
    this.controls = controls;
    this.compCache = compCache;
    this.pcb = pcb;
    this.dataManager = dataManager;
    this.requestRender = requestRender || (() => {});

    this.isActive = false;
    this.showOnlyMissing = false;
    this.selectedBomId = null;
    this.selectedRef = null;

    // Mesh -> original material (or Material[])
    this.originalMeshMaterials = new Map();
    // Mesh -> cloned material(s) created specifically for Inventory mode
    this.clonedMeshMaterials = new Map();

    this._unsubscribeData = null;
    this._onControlsChange = () => this._updateFloatingBadgePosition();
    this._badgeEl = null;
    this._tempVec = new THREE.Vector3();
    this._tempBox = new THREE.Box3();
  }

  enable() {
    if (this.isActive) return;
    this.isActive = true;

    // Ensure board is assembled and bare PCB is visible & untinted
    if (this.pcb) {
      this.pcb.visible = true;
      this.pcb.traverse((child) => { child.visible = true; });
    }
    this.compCache.forEach((item) => {
      item.obj.position.copy(item.basePos);
      item.obj.quaternion.copy(item.baseRot);
      item.obj.visible = true;
    });

    this._ensureBadgeElement();
    this._unsubscribeData = this.dataManager.onChange(() => {
      if (this.isActive) {
        this.applyTints();
        this._updateFloatingBadgeContent();
      }
    });
    this.controls?.addEventListener('change', this._onControlsChange);

    this.applyTints();
    this._updateFloatingBadgeContent();
    this.requestRender();
  }

  disable() {
    if (!this.isActive) return;
    this.isActive = false;
    this.selectedBomId = null;
    this.selectedRef = null;

    if (this._unsubscribeData) {
      this._unsubscribeData();
      this._unsubscribeData = null;
    }
    this.controls?.removeEventListener('change', this._onControlsChange);
    this._removeBadgeElement();
    this.restoreAllMaterials();
    this.requestRender();
  }

  setShowOnlyMissing(flag) {
    this.showOnlyMissing = Boolean(flag);
    if (this.isActive) {
      this.applyTints();
      this.requestRender();
    }
  }

  setSelectedHighlight(bomId, ref = null) {
    this.selectedBomId = bomId || null;
    this.selectedRef = ref || null;
    if (this.isActive) {
      this.applyTints();
      this._updateFloatingBadgeContent();
      this.requestRender();
    }
  }

  _cloneMaterialForMesh(mesh) {
    if (!this.originalMeshMaterials.has(mesh)) {
      this.originalMeshMaterials.set(mesh, mesh.material);
    }
    if (this.clonedMeshMaterials.has(mesh)) {
      return this.clonedMeshMaterials.get(mesh);
    }
    const orig = this.originalMeshMaterials.get(mesh);
    const cloneOne = (m) => {
      if (!m || typeof m.clone !== 'function') return m;
      const c = m.clone();
      c.userData = { ...(c.userData || {}), _invCloned: true, _origColor: c.color?.clone(), _origOpacity: c.opacity ?? 1, _origTransparent: Boolean(c.transparent) };
      return c;
    };
    const cloned = Array.isArray(orig) ? orig.map(cloneOne) : cloneOne(orig);
    this.clonedMeshMaterials.set(mesh, cloned);
    mesh.material = cloned;
    return cloned;
  }

  applyTints() {
    if (!this.isActive) return;
    const cov = this.dataManager.getPartCoverageMap();

    this.compCache.forEach((item, compId) => {
      const partMeta = this.dataManager.getPartByCompId(compId);
      const covInfo = cov.byId[compId] || { status: 'unlinked', bomId: '' };
      const isSelected = Boolean(
        (this.selectedRef && partMeta?.reference === this.selectedRef) ||
        (this.selectedBomId && !this.selectedRef && covInfo.bomId === this.selectedBomId)
      );

      let targetColor = COLOR_UNLINKED;
      let tintMix = 0.55;
      let emissiveIntensity = 0.25;
      let dimCovered = false;

      if (covInfo.status === 'covered') {
        targetColor = COLOR_COVERED;
        tintMix = 0.62;
        emissiveIntensity = 0.28;
        if (this.showOnlyMissing && !isSelected) {
          dimCovered = true;
        }
      } else if (covInfo.status === 'missing') {
        targetColor = COLOR_MISSING;
        tintMix = 0.72;
        emissiveIntensity = 0.42;
      }

      if (isSelected) {
        emissiveIntensity += 0.35;
      }

      item.obj.traverse((child) => {
        if (!child.isMesh || !child.material) return;
        const matOrArr = this._cloneMaterialForMesh(child);
        const mats = Array.isArray(matOrArr) ? matOrArr : [matOrArr];
        mats.forEach((m) => {
          if (!m) return;
          const origCol = m.userData?._origColor;
          if (m.color && origCol) {
            m.color.copy(origCol).lerp(targetColor, dimCovered ? 0.25 : tintMix);
          }
          if (m.emissive) {
            m.emissive.copy(targetColor);
            m.emissiveIntensity = dimCovered ? 0.04 : emissiveIntensity;
          }
          if (dimCovered) {
            m.transparent = true;
            m.opacity = 0.16;
            m.depthWrite = false;
          } else {
            m.transparent = Boolean(m.userData?._origTransparent);
            m.opacity = m.userData?._origOpacity ?? 1;
            m.depthWrite = !m.transparent;
          }
          m.needsUpdate = true;
        });
      });
    });

    this._updateFloatingBadgePosition();
  }

  restoreAllMaterials() {
    this.clonedMeshMaterials.forEach((cloned, mesh) => {
      const orig = this.originalMeshMaterials.get(mesh);
      if (orig) {
        mesh.material = orig;
      }
      const mats = Array.isArray(cloned) ? cloned : [cloned];
      mats.forEach((m) => {
        if (m && typeof m.dispose === 'function') m.dispose();
      });
    });
    this.clonedMeshMaterials.clear();
    this.originalMeshMaterials.clear();
  }

  _ensureBadgeElement() {
    if (this._badgeEl) return;
    const div = document.createElement('div');
    div.id = 'inventoryFloatingBadge';
    div.className = 'inv-floating-badge';
    div.style.display = 'none';
    document.body.appendChild(div);
    this._badgeEl = div;
  }

  _removeBadgeElement() {
    if (this._badgeEl) {
      this._badgeEl.remove();
      this._badgeEl = null;
    }
  }

  _getBadgeAnchorObject() {
    if (this.selectedRef) {
      const p = this.dataManager.getPartByRef(this.selectedRef);
      if (p && this.compCache.has(p.id)) return { obj: this.compCache.get(p.id).obj, part: p };
    }
    if (this.selectedBomId) {
      const p = this.dataManager.parts.find((x) => x.bom_id === this.selectedBomId && this.compCache.has(x.id));
      if (p) return { obj: this.compCache.get(p.id).obj, part: p };
    }
    return null;
  }

  _updateFloatingBadgeContent() {
    if (!this._badgeEl || !this.isActive) return;
    const anchor = this._getBadgeAnchorObject();
    if (!anchor) {
      this._badgeEl.style.display = 'none';
      return;
    }
    const p = anchor.part;
    const cov = this.dataManager.getPartCoverageMap();
    const covInfo = cov.byId[p.id];
    const lineSt = p.bom_id ? this.dataManager.getBomLineStatus(p.bom_id) : null;
    const hold = this.dataManager.getPartHoldStatus(p);

    let icon = '○';
    let label = 'Unlinked';
    let cls = 'neutral';
    if (hold.blocked) {
      icon = '⏸';
      label = 'HOLD';
      cls = 'hold';
    } else if (covInfo?.status === 'covered') {
      icon = '✓';
      label = lineSt?.substituteConfirm ? 'In Kit (Substitute)' : 'In Kit';
      cls = 'covered';
    } else if (covInfo?.status === 'missing') {
      icon = '○';
      label = 'Needed';
      cls = 'missing';
    }

    this._badgeEl.className = `inv-floating-badge ${cls}`;
    this._badgeEl.innerHTML = `<span class="inv-fb-icon">${icon}</span><strong>${p.reference}</strong><span>${label}</span>`;
    this._badgeEl.style.display = 'flex';
    this._updateFloatingBadgePosition();
  }

  _updateFloatingBadgePosition() {
    if (!this._badgeEl || !this.isActive || this._badgeEl.style.display === 'none') return;
    const anchor = this._getBadgeAnchorObject();
    if (!anchor || !this.camera) {
      this._badgeEl.style.display = 'none';
      return;
    }
    this._tempBox.setFromObject(anchor.obj);
    this._tempBox.getCenter(this._tempVec);
    this._tempVec.y += 0.08;
    this._tempVec.project(this.camera);

    const x = (this._tempVec.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-this._tempVec.y * 0.5 + 0.5) * window.innerHeight;
    if (this._tempVec.z > 1 || x < 10 || x > window.innerWidth - 10 || y < 56 || y > window.innerHeight - 10) {
      this._badgeEl.style.opacity = '0.25';
    } else {
      this._badgeEl.style.opacity = '1';
    }
    this._badgeEl.style.left = `${Math.round(x)}px`;
    this._badgeEl.style.top = `${Math.round(y)}px`;
  }

  dispose() {
    this.disable();
  }
}
