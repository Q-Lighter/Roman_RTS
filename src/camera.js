import * as THREE from '../vendor/three.module.min.js';

// An angled top-down camera that orbits a flat target point on the map.
// Update 13: yaw rotation, zoom, reset and movement relative to the camera facing.
export class CameraRig {
  constructor(settings, aspect) {
    this.settings = settings;
    const c = settings.camera;
    this.camera = new THREE.PerspectiveCamera(c.fov, aspect, c.near, c.far);

    this.defaultYaw = THREE.MathUtils.degToRad(c.yawDeg);
    this.defaultPitch = THREE.MathUtils.degToRad(c.pitchDeg);
    this.defaultDistance = c.distance;
    this.yaw = this.defaultYaw;
    this.pitch = this.defaultPitch;
    this.distance = this.defaultDistance;
    this.offset = new THREE.Vector3();

    this.limit = settings.map.size / 2 - c.boundsMargin;
    this.target = new THREE.Vector3(
      THREE.MathUtils.clamp(c.start.x, -this.limit, this.limit),
      c.targetY,
      THREE.MathUtils.clamp(c.start.z, -this.limit, this.limit),
    );
    this._refreshOffset();
    this._apply();
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  get yawDeg() {
    return THREE.MathUtils.radToDeg(this.yaw);
  }

  // pan is a direction on the screen: x right, z down, length at most 1.
  // rotate is +1 for left rotation (Q) and -1 for right rotation (E), or 0.
  update(dt, pan, rotate = 0) {
    const c = this.settings.camera;
    if (pan && (pan.x !== 0 || pan.z !== 0)) {
      // Turn the screen direction into a world direction using the camera yaw.
      const sin = Math.sin(this.yaw);
      const cos = Math.cos(this.yaw);
      const dx = pan.x * cos + pan.z * sin;
      const dz = -pan.x * sin + pan.z * cos;
      this.target.x = THREE.MathUtils.clamp(
        this.target.x + dx * c.panSpeed * dt,
        -this.limit,
        this.limit,
      );
      this.target.z = THREE.MathUtils.clamp(
        this.target.z + dz * c.panSpeed * dt,
        -this.limit,
        this.limit,
      );
    }
    if (rotate) {
      this.rotateByDegrees(rotate * c.rotateSpeedDegPerSec * dt);
    }
    this._apply();
  }

  // Rotate the orbit yaw by a number of degrees. Positive turns left.
  rotateByDegrees(degrees) {
    this.yaw = Math.atan2(
      Math.sin(this.yaw + THREE.MathUtils.degToRad(degrees)),
      Math.cos(this.yaw + THREE.MathUtils.degToRad(degrees)),
    );
    this._apply();
  }

  // Zoom in with a negative delta and out with a positive delta (natural log scale).
  zoomBy(delta) {
    const c = this.settings.camera;
    this.distance = THREE.MathUtils.clamp(
      this.distance * Math.exp(delta),
      c.minDistance,
      c.maxDistance,
    );
    this._apply();
  }

  // Move the camera target to a world point without changing yaw or zoom.
  focusOn(x, z) {
    this.target.x = THREE.MathUtils.clamp(x, -this.limit, this.limit);
    this.target.z = THREE.MathUtils.clamp(z, -this.limit, this.limit);
    this._apply();
  }

  // Reset yaw, zoom and target to the starting view (compass button).
  resetView() {
    const c = this.settings.camera;
    this.yaw = this.defaultYaw;
    this.pitch = this.defaultPitch;
    this.distance = this.defaultDistance;
    this.target.x = THREE.MathUtils.clamp(c.start.x, -this.limit, this.limit);
    this.target.z = THREE.MathUtils.clamp(c.start.z, -this.limit, this.limit);
    this._refreshOffset();
    this._apply();
  }

  _refreshOffset() {
    this.offset.set(
      Math.sin(this.yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      Math.cos(this.yaw) * Math.cos(this.pitch),
    ).multiplyScalar(this.distance);
  }

  _apply() {
    this._refreshOffset();
    this.camera.position.copy(this.target).add(this.offset);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }
}
