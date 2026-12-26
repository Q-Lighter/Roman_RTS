import * as THREE from '../vendor/three.module.min.js';

// An angled top-down camera that orbits a flat target point on the map.
export class CameraRig {
  constructor(settings, aspect) {
    this.settings = settings;
    const c = settings.camera;
    this.camera = new THREE.PerspectiveCamera(c.fov, aspect, c.near, c.far);

    const pitch = THREE.MathUtils.degToRad(c.pitchDeg);
    const yaw = THREE.MathUtils.degToRad(c.yawDeg);
    this.offset = new THREE.Vector3(
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      Math.cos(yaw) * Math.cos(pitch),
    ).multiplyScalar(c.distance);

    this.limit = settings.map.size / 2 - c.boundsMargin;
    this.target = new THREE.Vector3(
      THREE.MathUtils.clamp(c.start.x, -this.limit, this.limit),
      c.targetY,
      THREE.MathUtils.clamp(c.start.z, -this.limit, this.limit),
    );
    this._apply();
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  // pan is a direction in world XZ, length at most 1.
  update(dt, pan) {
    const c = this.settings.camera;
    this.target.x = THREE.MathUtils.clamp(
      this.target.x + pan.x * c.panSpeed * dt,
      -this.limit,
      this.limit,
    );
    this.target.z = THREE.MathUtils.clamp(
      this.target.z + pan.z * c.panSpeed * dt,
      -this.limit,
      this.limit,
    );
    this._apply();
  }

  _apply() {
    this.camera.position.copy(this.target).add(this.offset);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }
}
