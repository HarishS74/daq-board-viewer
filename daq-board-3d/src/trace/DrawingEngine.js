/**
 * DrawingEngine.js
 * 
 * Interactive 3D to 2D Raycast Drawing Engine.
 * Raycasts pointer events directly onto the active 3D layer mesh plane,
 * translates UV coordinates into canvas pixels, and paints smooth,
 * gap-free interpolated strokes onto the layer's drawing canvas.
 */

import * as THREE from 'three';
import { CANVAS_WIDTH, CANVAS_HEIGHT } from './LayerManager.js';

export class DrawingEngine {
  constructor(canvasElement, camera, layerManager, controls) {
    this.canvasElement = canvasElement;
    this.camera = camera;
    this.layerManager = layerManager;
    this.controls = controls;

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();

    // Drawing Tool State
    this.tool = 'pen'; // 'pen' | 'eraser'
    this.brushSize = 6; // px on 1700x2800 canvas (~0.3mm trace)
    this.color = '#f97316'; // Default Reude orange
    this.activeNet = null; // Associated electrical net

    // Pointer state
    this.isDrawing = false;
    this.lastPoint = null;
    this.pointsBuffer = [];
    this.stage = null;
    this.dataManager = null;
    this.routeStartPart = null;

    // Listener bindings
    this.boundPointerDown = this.onPointerDown.bind(this);
    this.boundPointerMove = this.onPointerMove.bind(this);
    this.boundPointerUp = this.onPointerUp.bind(this);
    this.boundKeyDown = this.onKeyDown.bind(this);

    this.enabled = false;
    this.onChangeCallback = null;
  }

  enable() {
    if (this.enabled) return;
    this.enabled = true;

    this.canvasElement.addEventListener('pointerdown', this.boundPointerDown, { passive: false });
    window.addEventListener('pointermove', this.boundPointerMove, { passive: false });
    window.addEventListener('pointerup', this.boundPointerUp, { passive: false });
    window.addEventListener('pointercancel', this.boundPointerUp, { passive: false });
    window.addEventListener('keydown', this.boundKeyDown);

    // Save initial undo states for top and bottom if empty
    this.layerManager.getAllLayers().forEach((layer) => {
      if (layer.undoStack.length === 0) {
        this.layerManager.saveUndoState(layer.id);
      }
    });
  }

  disable() {
    if (!this.enabled) return;
    this.enabled = false;
    this.isDrawing = false;
    if (this.controls) this.controls.enabled = true;

    this.canvasElement.removeEventListener('pointerdown', this.boundPointerDown);
    window.removeEventListener('pointermove', this.boundPointerMove);
    window.removeEventListener('pointerup', this.boundPointerUp);
    window.removeEventListener('pointercancel', this.boundPointerUp);
    window.removeEventListener('keydown', this.boundKeyDown);
  }

  setTool(tool) {
    this.tool = tool; // 'pen' | 'eraser'
    this.notifyChange();
  }

  setBrushSize(size) {
    this.brushSize = Math.max(1, Math.min(80, size));
    this.notifyChange();
  }

  setColor(hexColor) {
    this.color = hexColor;
    this.notifyChange();
  }

  setActiveNet(net) {
    this.activeNet = net;
    if (net && net.color) {
      this.color = net.color;
    }
    this.notifyChange();
  }

  setOnChange(cb) {
    this.onChangeCallback = cb;
  }

  notifyChange() {
    if (this.onChangeCallback) {
      this.onChangeCallback({
        tool: this.tool,
        brushSize: this.brushSize,
        color: this.color,
        activeNet: this.activeNet,
        activeLayerId: this.layerManager.activeLayerId
      });
    }
  }

  /**
   * Raycast screen coordinates against active layer mesh
   */
  getCanvasPointFromEvent(event) {
    const rect = this.canvasElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);

    const activeLayer = this.layerManager.getActiveLayer();
    if (!activeLayer || !activeLayer.visible || !activeLayer.mesh.visible) {
      return null;
    }

    const intersects = this.raycaster.intersectObject(activeLayer.mesh, false);
    if (intersects.length > 0 && intersects[0].uv) {
      const uv = intersects[0].uv;
      // In Three.js PlaneGeometry:
      // UV (0,0) is bottom-left, (1,1) is top-right.
      // In HTML5 Canvas:
      // (0,0) is top-left, (W,H) is bottom-right.
      // Therefore canvasX = uv.x * W, canvasY = (1 - uv.y) * H.
      return {
        x: uv.x * CANVAS_WIDTH,
        y: (1 - uv.y) * CANVAS_HEIGHT,
        pressure: event.pressure !== undefined && event.pressure > 0 ? event.pressure : 0.5
      };
    }
    return null;
  }

  setStage(stage, dataManager) {
    this.stage = stage;
    this.dataManager = dataManager;
  }

  findComponentUnderPointer(e) {
    if (!this.stage || !this.dataManager) return null;
    const rect = this.canvasElement.getBoundingClientRect();
    const ptr = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ptr, this.camera);
    const intersects = this.raycaster.intersectObjects(this.stage.children, true);
    if (intersects.length > 0) {
      let cur = intersects[0].object;
      while (cur && cur !== this.stage) {
        if (cur.userData?.compId) {
          const ref = this.dataManager.getRefForCompId(cur.userData.compId);
          if (ref) return ref;
        }
        cur = cur.parent;
      }
    }
    return null;
  }

  onPointerDown(e) {
    if (!this.enabled) return;

    // Only respond to main button (left click / touch / stylus)
    if (e.button !== undefined && e.button !== 0) return;

    const pt = this.getCanvasPointFromEvent(e);
    if (!pt) return; // Pointer clicked outside board

    // If pen tool, record starting component for route validation
    if (this.tool === 'pen') {
      this.routeStartPart = this.findComponentUnderPointer(e);
    } else {
      this.routeStartPart = null;
    }

    // Disable OrbitControls while drawing
    if (this.controls) this.controls.enabled = false;
    e.preventDefault();

    this.isDrawing = true;
    this.lastPoint = pt;
    this.pointsBuffer = [pt];

    const activeLayer = this.layerManager.getActiveLayer();
    if (activeLayer) {
      // Save undo snapshot before modifying canvas
      this.layerManager.saveUndoState(activeLayer.id);

      // Draw initial dab / dot
      this.drawDab(activeLayer.drawCtx, pt);
      this.layerManager.redrawLayer(activeLayer.id);
    }
  }

  onPointerMove(e) {
    if (!this.enabled || !this.isDrawing) return;

    const pt = this.getCanvasPointFromEvent(e);
    if (!pt) return;

    e.preventDefault();

    const activeLayer = this.layerManager.getActiveLayer();
    if (!activeLayer) return;

    // Smooth interpolated line segment
    this.pointsBuffer.push(pt);
    if (this.pointsBuffer.length >= 3) {
      this.drawSmoothSegment(activeLayer.drawCtx, this.pointsBuffer);
      this.pointsBuffer = [this.pointsBuffer[this.pointsBuffer.length - 1]];
    } else {
      this.drawDirectLine(activeLayer.drawCtx, this.lastPoint, pt);
    }

    this.lastPoint = pt;
    this.layerManager.redrawLayer(activeLayer.id);
  }

  onPointerUp(e) {
    if (!this.isDrawing) return;
    this.isDrawing = false;
    this.lastPoint = null;
    this.pointsBuffer = [];

    // Re-enable OrbitControls
    if (this.controls) this.controls.enabled = true;

    // Route Validation: Check if route connected two parts on active net
    if (this.tool === 'pen' && this.routeStartPart) {
      const endPart = this.findComponentUnderPointer(e);
      if (endPart && this.routeStartPart !== endPart) {
        const netName = this.activeNet ? (this.activeNet.name.split(' ')[0] || this.activeNet.name) : null;
        if (this.dataManager) {
          const res = this.dataManager.validateRoute(this.routeStartPart, endPart, netName);
          if (!res.valid) {
            window.dispatchEvent(new CustomEvent('daq-route-warning', {
              detail: {
                refA: this.routeStartPart,
                refB: endPart,
                net: netName,
                warning: res.warning || `Warning: ${this.routeStartPart} and ${endPart} are not both on net ${netName}!`
              }
            }));
          } else if (res.valid && res.message) {
            window.dispatchEvent(new CustomEvent('daq-route-success', {
              detail: {
                refA: this.routeStartPart,
                refB: endPart,
                net: netName,
                message: res.message
              }
            }));
          }
        }
      }
      this.routeStartPart = null;
    }

    const activeLayer = this.layerManager.getActiveLayer();
    if (activeLayer) {
      this.layerManager.redrawLayer(activeLayer.id);
    }
  }

  drawDab(ctx, pt) {
    const size = Math.max(1, this.brushSize * (0.6 + pt.pressure * 0.8));
    ctx.save();

    if (this.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = this.color;
    }

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawDirectLine(ctx, p1, p2) {
    if (!p1 || !p2) return;
    const avgPressure = (p1.pressure + p2.pressure) / 2;
    const size = Math.max(1, this.brushSize * (0.6 + avgPressure * 0.8));

    ctx.save();
    if (this.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = this.color;
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = size;

    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Quadratic Bézier curve interpolation for ultra-smooth freehand tracing
   */
  drawSmoothSegment(ctx, pts) {
    if (pts.length < 3) return;

    const p0 = pts[0];
    const p1 = pts[1];
    const p2 = pts[2];

    const mid1X = (p0.x + p1.x) / 2;
    const mid1Y = (p0.y + p1.y) / 2;
    const mid2X = (p1.x + p2.x) / 2;
    const mid2Y = (p1.y + p2.y) / 2;

    const avgPressure = (p0.pressure + p1.pressure + p2.pressure) / 3;
    const size = Math.max(1, this.brushSize * (0.6 + avgPressure * 0.8));

    ctx.save();
    if (this.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = this.color;
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = size;

    ctx.beginPath();
    ctx.moveTo(mid1X, mid1Y);
    ctx.quadraticCurveTo(p1.x, p1.y, mid2X, mid2Y);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Keyboard Shortcuts
   */
  onKeyDown(e) {
    if (!this.enabled) return;

    // Ignore keyboard shortcuts if focus is inside an input/textarea
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
      return;
    }

    // P: Pen
    if (e.key === 'p' || e.key === 'P') {
      this.setTool('pen');
    }
    // E: Eraser
    else if (e.key === 'e' || e.key === 'E') {
      this.setTool('eraser');
    }
    // [ : Decrease Brush Size
    else if (e.key === '[') {
      this.setBrushSize(this.brushSize - 2);
    }
    // ] : Increase Brush Size
    else if (e.key === ']') {
      this.setBrushSize(this.brushSize + 2);
    }
    // Ctrl + Z : Undo
    else if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
      e.preventDefault();
      this.layerManager.undo(this.layerManager.activeLayerId);
    }
    // Ctrl + Y or Ctrl + Shift + Z : Redo
    else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y' || (e.shiftKey && (e.key === 'z' || e.key === 'Z')))) {
      e.preventDefault();
      this.layerManager.redo(this.layerManager.activeLayerId);
    }
    // 1: Top View / Layer
    else if (e.key === '1') {
      this.layerManager.setActiveLayer('top');
      this.layerManager.setViewMode('top');
      this.notifyChange();
    }
    // 2: Bottom View / Layer
    else if (e.key === '2') {
      this.layerManager.setActiveLayer('bottom');
      this.layerManager.setViewMode('bottom');
      this.notifyChange();
    }
    // 3: Both Overlay
    else if (e.key === '3') {
      this.layerManager.setViewMode('both');
      this.notifyChange();
    }
  }
}
