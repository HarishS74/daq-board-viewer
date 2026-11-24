/**
 * LayerManager.js
 * 
 * Extensible multi-layer PCB tracing architecture.
 * Manages offscreen canvases, CanvasTextures, alignment transformations (offset, scale, rotation, flip),
 * grayscale filters, and Three.js plane meshes parented to the PCB board.
 */

import * as THREE from 'three';

export const BOARD_WIDTH_M = 0.085;
export const BOARD_HEIGHT_M = 0.140;
export const BOARD_THICKNESS_M = 0.00151;

export const CANVAS_WIDTH = 1244;
export const CANVAS_HEIGHT = 2048;

export class LayerManager {
  constructor(scene, pcbNode) {
    this.scene = scene;
    this.pcbNode = pcbNode;
    this.layers = new Map();
    this.activeLayerId = 'top';
    this.viewMode = 'top'; // 'top' | 'bottom' | 'both'

    // Root group for all tracing planes, parented to the PCB node
    this.traceGroup = new THREE.Group();
    this.traceGroup.name = 'PCB_Trace_Layer_Group';
    this.traceGroup.visible = false; // INACTIVE ON LOAD

    if (this.pcbNode) {
      this.pcbNode.add(this.traceGroup);
    }

    this.initDefaultLayers();
  }

  registerLayer(config) {
    const {
      id,
      name,
      side = 'top',
      visible = true,
      opacity = 0.85,
      grayscale = false,
      flipH = side === 'bottom',
      offsetZ = side === 'top' ? 0.00151 + 0.00012 : -0.00012
    } = config;

    // 1. Offscreen composite canvas
    const canvas = document.createElement('canvas');
    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // 2. Offscreen strokes canvas
    const drawCanvas = document.createElement('canvas');
    drawCanvas.width = CANVAS_WIDTH;
    drawCanvas.height = CANVAS_HEIGHT;
    const drawCtx = drawCanvas.getContext('2d', { willReadFrequently: true });

    // 3. Three.js CanvasTexture
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;

    // 4. PolygonOffset material prevents z-fighting with PCB
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: opacity,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide
    });

    const geometry = new THREE.PlaneGeometry(BOARD_WIDTH_M, BOARD_HEIGHT_M);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `TracePlane_${id}`;
    mesh.userData = { isTracePlane: true, layerId: id };

    const localCenterX = 0.106812;
    const localCenterY = -0.101156;

    if (side === 'top') {
      mesh.position.set(localCenterX, localCenterY, offsetZ);
    } else {
      mesh.position.set(localCenterX, localCenterY, offsetZ);
      mesh.rotation.y = Math.PI; // Correct reverse orientation for bottom face
    }

    this.traceGroup.add(mesh);

    const layerObj = {
      id,
      name,
      side,
      visible,
      opacity,
      grayscale,
      flipH,
      alignment: {
        offsetX: 0,
        offsetY: 0,
        scale: 1.0,
        rotation: 0
      },
      image: null,
      canvas,
      ctx,
      drawCanvas,
      drawCtx,
      texture,
      material,
      mesh,
      undoStack: [],
      redoStack: []
    };

    this.layers.set(id, layerObj);
    this.redrawLayer(id);

    return layerObj;
  }

  initDefaultLayers() {
    this.registerLayer({
      id: 'top',
      name: 'Top Layer',
      side: 'top',
      visible: true,
      opacity: 0.85
    });

    this.registerLayer({
      id: 'bottom',
      name: 'Bottom Layer',
      side: 'bottom',
      visible: false,
      opacity: 0.85,
      flipH: true
    });
  }

  setPcbNode(node) {
    this.pcbNode = node;
    if (this.pcbNode && this.traceGroup.parent !== this.pcbNode) {
      this.pcbNode.add(this.traceGroup);
    }
  }

  setVisible(active) {
    this.traceGroup.visible = active;
    if (active) {
      this.updateMeshVisibilities();
    }
    window.dispatchEvent(new CustomEvent('trace-render-needed'));
  }

  getLayer(id) {
    return this.layers.get(id);
  }

  getActiveLayer() {
    return this.layers.get(this.activeLayerId);
  }

  setActiveLayer(id) {
    if (this.layers.has(id)) {
      this.activeLayerId = id;
      this.updateMeshVisibilities();
    }
  }

  getAllLayers() {
    return Array.from(this.layers.values());
  }

  loadImage(layerId, imageSource) {
    return new Promise((resolve, reject) => {
      const layer = this.layers.get(layerId);
      if (!layer) return reject(new Error(`Layer ${layerId} not found`));

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        layer.image = img;
        this.saveUndoState(layerId);
        this.redrawLayer(layerId);
        resolve(img);
      };
      img.onerror = (err) => reject(err);

      if (typeof imageSource === 'string') {
        img.src = imageSource;
      } else if (imageSource instanceof File || imageSource instanceof Blob) {
        const reader = new FileReader();
        reader.onload = (e) => { img.src = e.target.result; };
        reader.readAsDataURL(imageSource);
      } else if (imageSource instanceof HTMLImageElement) {
        img.src = imageSource.src;
      }
    });
  }

  removeImage(layerId) {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    layer.image = null;
    this.redrawLayer(layerId);
  }

  updateAlignment(layerId, delta) {
    const layer = this.layers.get(layerId);
    if (!layer) return;

    if (delta.offsetX !== undefined) layer.alignment.offsetX = delta.offsetX;
    if (delta.offsetY !== undefined) layer.alignment.offsetY = delta.offsetY;
    if (delta.scale !== undefined) layer.alignment.scale = Math.max(0.1, Math.min(5.0, delta.scale));
    if (delta.rotation !== undefined) layer.alignment.rotation = delta.rotation;
    if (delta.flipH !== undefined) layer.flipH = delta.flipH;

    this.redrawLayer(layerId);
  }

  resetAlignment(layerId) {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    layer.alignment = { offsetX: 0, offsetY: 0, scale: 1.0, rotation: 0 };
    layer.flipH = layer.side === 'bottom';
    this.redrawLayer(layerId);
  }

  setLayerOpacity(layerId, opacity) {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    layer.opacity = opacity;
    layer.material.opacity = opacity;
    window.dispatchEvent(new CustomEvent('trace-render-needed'));
  }

  setLayerVisibility(layerId, visible) {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    layer.visible = visible;
    this.updateMeshVisibilities();
  }

  setLayerGrayscale(layerId, grayscale) {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    layer.grayscale = !!grayscale;
    this.redrawLayer(layerId);
  }

  setViewMode(mode) {
    this.viewMode = mode;
    this.updateMeshVisibilities();
  }

  updateMeshVisibilities() {
    this.layers.forEach((layer) => {
      let isVisible = layer.visible;
      if (this.viewMode === 'top') {
        isVisible = isVisible && layer.side === 'top';
      } else if (this.viewMode === 'bottom') {
        isVisible = isVisible && layer.side === 'bottom';
      }
      layer.mesh.visible = isVisible;
    });
    window.dispatchEvent(new CustomEvent('trace-render-needed'));
  }

  redrawLayer(layerId) {
    const layer = this.layers.get(layerId);
    if (!layer) return;

    const { ctx, canvas, drawCanvas, image, alignment, flipH, grayscale } = layer;
    const w = canvas.width;
    const h = canvas.height;

    ctx.clearRect(0, 0, w, h);

    if (image && image.complete && image.naturalWidth > 0) {
      ctx.save();
      ctx.filter = grayscale ? 'grayscale(100%) contrast(120%) brightness(95%)' : 'none';
      ctx.translate(w / 2 + alignment.offsetX, h / 2 + alignment.offsetY);
      ctx.rotate((alignment.rotation * Math.PI) / 180);

      const scaleX = alignment.scale * (flipH ? -1 : 1);
      const scaleY = alignment.scale;
      ctx.scale(scaleX, scaleY);

      ctx.drawImage(image, -w / 2, -h / 2, w, h);
      ctx.restore();
    }

    ctx.drawImage(drawCanvas, 0, 0);
    layer.texture.needsUpdate = true;
    window.dispatchEvent(new CustomEvent('trace-render-needed'));
  }

  saveUndoState(layerId) {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    try {
      const snapshot = layer.drawCtx.getImageData(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      layer.undoStack.push(snapshot);
      if (layer.undoStack.length > 35) layer.undoStack.shift();
      layer.redoStack = [];
    } catch (e) {
      console.warn('Undo snapshot error:', e);
    }
  }

  undo(layerId) {
    const layer = this.layers.get(layerId);
    if (!layer || layer.undoStack.length <= 1) return false;

    const current = layer.undoStack.pop();
    layer.redoStack.push(current);
    const prev = layer.undoStack[layer.undoStack.length - 1];
    if (prev) {
      layer.drawCtx.putImageData(prev, 0, 0);
      this.redrawLayer(layerId);
      return true;
    }
    return false;
  }

  redo(layerId) {
    const layer = this.layers.get(layerId);
    if (!layer || layer.redoStack.length === 0) return false;

    const next = layer.redoStack.pop();
    layer.undoStack.push(next);
    layer.drawCtx.putImageData(next, 0, 0);
    this.redrawLayer(layerId);
    return true;
  }

  clearLayerStrokes(layerId) {
    const layer = this.layers.get(layerId);
    if (!layer) return;
    this.saveUndoState(layerId);
    layer.drawCtx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    this.redrawLayer(layerId);
  }

  exportLayerPNG(layerId, includeImage = false) {
    const layer = this.layers.get(layerId);
    if (!layer) return null;
    return includeImage ? layer.canvas.toDataURL('image/png') : layer.drawCanvas.toDataURL('image/png');
  }

  dispose() {
    this.layers.forEach((layer) => {
      layer.material.dispose();
      layer.texture.dispose();
      layer.mesh.geometry.dispose();
    });
    if (this.traceGroup.parent) {
      this.traceGroup.removeFromParent();
    }
  }
}
