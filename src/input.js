// Keyboard and pointer state. Game actions are passed to callbacks in main.js.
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
      insideCanvas: false,
      leftDown: false,
      rightDown: false,
      pointerId: null,
    };

    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onPointerCancel = this._onPointerCancel.bind(this);
    this._onBlur = this._onBlur.bind(this);
    this._onDocumentLeave = this._onDocumentLeave.bind(this);
    this._onContextMenu = (event) => event.preventDefault();

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    document.documentElement.addEventListener('mouseleave', this._onDocumentLeave);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('contextmenu', this._onContextMenu);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerCancel);
  }

  _onKeyDown(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.panKeys[event.code]) {
      event.preventDefault();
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
    this.pointer.insideCanvas = false;
    this.pointer.pointerId = null;
    if (this.callbacks.onBlur) this.callbacks.onBlur();
  }

  _onDocumentLeave() {
    this.pointer.insideCanvas = false;
  }

  _updatePosition(event) {
    this.pointer.x = event.clientX;
    this.pointer.y = event.clientY;
  }

  _onPointerDown(event) {
    if (event.target !== this.canvas) return;
    if (event.button !== 0 && event.button !== 2) return;

    this._updatePosition(event);
    this.pointer.insideCanvas = true;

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
    const captured = this.pointer.leftDown && event.pointerId === this.pointer.pointerId;
    this.pointer.insideCanvas = event.target === this.canvas || captured;
    if (this.callbacks.onPointerMove) this.callbacks.onPointerMove(event);
  }

  _onPointerUp(event) {
    this._updatePosition(event);

    const wasLeft = event.button === 0 && this.pointer.leftDown;
    const wasRight = event.button === 2 && this.pointer.rightDown;

    if (event.button === 0) {
      this.pointer.leftDown = false;
      if (this.pointer.pointerId === event.pointerId) this.pointer.pointerId = null;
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
    if (event.button === 2) this.pointer.rightDown = false;

    const topElement = document.elementFromPoint(event.clientX, event.clientY);
    this.pointer.insideCanvas = topElement === this.canvas;

    if ((wasLeft || wasRight) && this.callbacks.onPointerUp) {
      this.callbacks.onPointerUp(event);
    }
  }

  _onPointerCancel(event) {
    this._updatePosition(event);
    if (event.pointerId === this.pointer.pointerId || this.pointer.pointerId === null) {
      this.pointer.leftDown = false;
      this.pointer.rightDown = false;
      this.pointer.pointerId = null;
    }
    this.pointer.insideCanvas = false;
    if (this.callbacks.onPointerCancel) this.callbacks.onPointerCancel(event);
  }

  // Camera direction from held keys and the screen edges, length at most 1.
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
    if (p.insideCanvas && !p.leftDown && !p.rightDown) {
      const rect = this.canvas.getBoundingClientRect();
      const edge = this.settings.camera.edgeMarginPx;
      if (p.x <= rect.left + edge) x -= 1;
      else if (p.x >= rect.right - edge) x += 1;
      if (p.y <= rect.top + edge) z -= 1;
      else if (p.y >= rect.bottom - edge) z += 1;
    }

    const length = Math.hypot(x, z);
    if (length > 1) {
      x /= length;
      z /= length;
    }
    return { x, z };
  }
}
