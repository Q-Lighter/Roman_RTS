// Keyboard and pointer state. Game actions are passed to callbacks in main.js.
// Update 13: camera orbiting, wheel/touchpad zoom and middle-button drag.
const INTERACTIVE_SELECTOR = [
  'button', 'input', 'select', 'textarea', 'a',
  '.bottom-bar', '.minimap-cluster', '.build-menu', '.top-detail',
  '.alert-area', '.tutorial-panel', '.help-screen', '.main-menu', '.formation-editor', '.research-screen', '.records-screen', '.game-over',
].join(',');

export class Input {
  constructor(canvas, settings, callbacks) {
    this.canvas = canvas;
    this.settings = settings;
    this.callbacks = callbacks;
    this.keys = new Set();
    this.panKeys = settings.controls.panKeys;

    this.pointer = {
      x: 0,
      y: 0,
      moved: false,
      insideCanvas: false,
      overControl: false,
      leftDown: false,
      rightDown: false,
      middleDown: false,
      pointerId: null,
      middlePointerId: null,
      middleLastX: 0,
    };

    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onPointerCancel = this._onPointerCancel.bind(this);
    this._onWheel = this._onWheel.bind(this);
    this._onBlur = this._onBlur.bind(this);
    this._onDocumentLeave = this._onDocumentLeave.bind(this);
    this._onContextMenu = (event) => event.preventDefault();
    this._onAuxClick = (event) => event.preventDefault();
    this._onGlobalWheel = (event) => {
      // Stop pinch or Ctrl+wheel from zooming the browser page.
      // Also stop horizontal two-finger swipes from going back or forward in history.
      if (event.ctrlKey || Math.abs(event.deltaX || 0) > Math.abs(event.deltaY || 0) * 1.05) {
        event.preventDefault();
      }
    };
    this._onGesture = (event) => event.preventDefault();

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    document.documentElement.addEventListener('mouseleave', this._onDocumentLeave);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('contextmenu', this._onContextMenu);
    this.canvas.addEventListener('auxclick', this._onAuxClick);
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
    window.addEventListener('wheel', this._onGlobalWheel, { passive: false });
    window.addEventListener('gesturestart', this._onGesture, { passive: false });
    window.addEventListener('gesturechange', this._onGesture, { passive: false });
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerCancel);
  }

  _isEditable(target) {
    if (!target || !target.tagName) return false;
    const tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target.isContentEditable);
  }

  _isCameraKey(code) {
    const controls = this.settings.controls;
    return Boolean(this.panKeys[code]) || code === controls.rotateLeftKey || code === controls.rotateRightKey;
  }

  _onKeyDown(event) {
    if (this._isEditable(event.target)) {
      // Typing in a name field must not move the camera or trigger orders.
      // Escape still closes the panel and leaves the field.
      if (event.code === this.settings.controls.cancelKey) {
        if (typeof event.target.blur === 'function') event.target.blur();
        if (this.callbacks.onKeyDown) this.callbacks.onKeyDown(event);
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (this._isCameraKey(event.code)) {
      if (this.panKeys[event.code]) event.preventDefault();
      this.keys.add(event.code);
    }
    if (this.callbacks.onKeyDown) this.callbacks.onKeyDown(event);
  }

  _onKeyUp(event) {
    this.keys.delete(event.code);
  }

  _onBlur() {
    this.keys.clear();
    this.pointer.leftDown = false;
    this.pointer.rightDown = false;
    this.pointer.middleDown = false;
    this.pointer.insideCanvas = false;
    this.pointer.pointerId = null;
    this.pointer.middlePointerId = null;
    if (this.callbacks.onBlur) this.callbacks.onBlur();
  }

  _onDocumentLeave() {
    this.pointer.insideCanvas = false;
  }

  _updatePosition(event) {
    this.pointer.x = event.clientX;
    this.pointer.y = event.clientY;
    this.pointer.moved = true;
  }

  _onPointerDown(event) {
    if (event.target !== this.canvas) return;
    if (event.button === 1) {
      // Middle-button drag rotates the camera.
      this._updatePosition(event);
      this.pointer.insideCanvas = true;
      this.pointer.middleDown = true;
      this.pointer.middlePointerId = event.pointerId;
      this.pointer.middleLastX = event.clientX;
      event.preventDefault();
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is a convenience; dragging still works inside the window.
      }
      return;
    }
    if (event.button !== 0 && event.button !== 2) return;

    this._updatePosition(event);
    this.pointer.insideCanvas = true;
    this.pointer.overControl = false;

    if (event.button === 0) {
      this.pointer.leftDown = true;
      this.pointer.pointerId = event.pointerId;
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is a convenience; dragging still works inside the window.
      }
    } else {
      this.pointer.rightDown = true;
    }

    if (this.callbacks.onPointerDown) this.callbacks.onPointerDown(event);
  }

  _onPointerMove(event) {
    this._updatePosition(event);
    const p = this.pointer;
    if (p.middleDown) {
      const dx = event.clientX - p.middleLastX;
      p.middleLastX = event.clientX;
      p.insideCanvas = true;
      p.overControl = false;
      if (dx !== 0) this.callbacks.onMiddleDrag?.(dx, event);
      return;
    }
    const captured = p.leftDown && event.pointerId === p.pointerId;
    p.insideCanvas = event.target === this.canvas || captured;
    p.overControl = captured ? false : Boolean(
      event.target && event.target.closest && event.target.closest(INTERACTIVE_SELECTOR),
    );
    if (this.callbacks.onPointerMove) this.callbacks.onPointerMove(event);
  }

  _onPointerUp(event) {
    this._updatePosition(event);
    const p = this.pointer;

    if (event.button === 1 && p.middleDown) {
      p.middleDown = false;
      if (p.middlePointerId === event.pointerId) p.middlePointerId = null;
      try {
        if (this.canvas.hasPointerCapture && this.canvas.hasPointerCapture(event.pointerId)) {
          this.canvas.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore capture release errors from cancelled pointers.
      }
      event.preventDefault();
      return;
    }

    const wasLeft = event.button === 0 && p.leftDown;
    const wasRight = event.button === 2 && p.rightDown;

    if (event.button === 0) {
      p.leftDown = false;
      if (p.pointerId === event.pointerId) p.pointerId = null;
      try {
        if (
          this.canvas.hasPointerCapture &&
          this.canvas.hasPointerCapture(event.pointerId)
        ) {
          this.canvas.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore capture release errors from cancelled pointers.
      }
    }
    if (event.button === 2) p.rightDown = false;

    const topElement = document.elementFromPoint(event.clientX, event.clientY);
    p.insideCanvas = topElement === this.canvas;
    p.overControl = Boolean(topElement && topElement.closest && topElement.closest(INTERACTIVE_SELECTOR));

    if ((wasLeft || wasRight) && this.callbacks.onPointerUp) {
      this.callbacks.onPointerUp(event);
    }
  }

  _onPointerCancel(event) {
    this._updatePosition(event);
    const p = this.pointer;
    if (event.pointerId === p.pointerId || p.pointerId === null) {
      p.leftDown = false;
      p.rightDown = false;
      p.pointerId = null;
    }
    if (event.pointerId === p.middlePointerId || p.middlePointerId === null) {
      p.middleDown = false;
      p.middlePointerId = null;
    }
    p.insideCanvas = false;
    if (this.callbacks.onPointerCancel) this.callbacks.onPointerCancel(event);
  }

  _wheelDelta(event) {
    if (event.deltaMode === 1) return event.deltaY * 16;
    if (event.deltaMode === 2) return event.deltaY * window.innerHeight;
    return event.deltaY;
  }

  _onWheel(event) {
    // Wheel on the map must never scroll the page, zoom the page or go back in history.
    event.preventDefault();
    event.stopPropagation();
    const camera = this.settings.camera;
    const modeScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    const dx = (event.deltaX || 0) * modeScale;
    const dy = this._wheelDelta(event);
    if (event.ctrlKey) {
      // Trackpad pinch arrives as Ctrl+wheel.
      this.callbacks.onCameraZoom?.(dy * camera.pinchZoomSpeed);
      return;
    }
    if (Math.abs(dx) > Math.abs(dy) * 1.05) {
      // Two-finger swipe left or right rotates the camera.
      this.callbacks.onCameraRotate?.(-dx * camera.wheelRotateDegPerPx);
    } else {
      // Two-finger swipe up or down and the mouse wheel zoom.
      this.callbacks.onCameraZoom?.(dy * camera.wheelZoomSpeed);
    }
  }

  // Camera turn from held keys: +1 turns left (Q), -1 turns right (E).
  getRotateVector() {
    const controls = this.settings.controls;
    let rotate = 0;
    if (this.keys.has(controls.rotateLeftKey)) rotate += 1;
    if (this.keys.has(controls.rotateRightKey)) rotate -= 1;
    return rotate;
  }

  // Camera direction from held keys and the screen edges, length at most 1.
  // x is screen right; z is screen down. The camera turns it to face-relative movement.
  getPanVector() {
    let x = 0;
    let z = 0;

    for (const code of this.keys) {
      switch (this.panKeys[code]) {
        case 'up':
          z -= 1;
          break;
        case 'down':
          z += 1;
          break;
        case 'left':
          x -= 1;
          break;
        case 'right':
          x += 1;
          break;
        default:
          break;
      }
    }

    const p = this.pointer;
    if (p.moved && !p.leftDown && !p.rightDown && !p.middleDown && !p.overControl) {
      const edge = this.settings.camera.edgeMarginPx;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const nearEdge = p.insideCanvas
        || p.x <= edge || p.x >= width - edge || p.y <= edge || p.y >= height - edge;
      if (nearEdge) {
        if (p.x <= edge) x -= 1;
        else if (p.x >= width - edge) x += 1;
        if (p.y <= edge) z -= 1;
        else if (p.y >= height - edge) z += 1;
      }
    }

    const length = Math.hypot(x, z);
    if (length > 1) {
      x /= length;
      z /= length;
    }
    return { x, z };
  }
}
