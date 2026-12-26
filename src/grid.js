import * as THREE from '../vendor/three.module.min.js';

// The building grid. All buildings snap to it; units do not use it for movement.
export class BuildGrid {
  constructor(scene, terrain, settings) {
    this.terrain = terrain;
    this.settings = settings;
    this.g = settings.buildings.grid;
    this.cell = this.g.cellSize;
    this.half = terrain.half;
    this.cols = Math.floor(settings.map.size / this.cell);
    this.mesh = this._createMesh();
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  // Turns a footprint by quarter turns. Odd turns swap its width and depth.
  rotatedFootprint(typeId, rot = 0) {
    const def = this.settings.buildings.types[typeId];
    const steps = this.settings.buildings.rotationSteps;
    const rotation = ((rot % steps) + steps) % steps;
    const swapped = rotation % 2 === 1;
    return {
      rot: rotation,
      w: swapped ? def.footprint.d : def.footprint.w,
      d: swapped ? def.footprint.w : def.footprint.d,
    };
  }

  // Start cell and snapped world centre for a footprint (in cells) near (x, z).
  snap(typeId, x, z, rot = 0) {
    const { rot: rotation, w, d } = this.rotatedFootprint(typeId, rot);
    const gx = Math.round((x + this.half) / this.cell - w / 2);
    const gz = Math.round((z + this.half) / this.cell - d / 2);
    return {
      gx,
      gz,
      w,
      d,
      rot: rotation,
      x: -this.half + (gx + w / 2) * this.cell,
      z: -this.half + (gz + d / 2) * this.cell,
      width: w * this.cell,
      depth: d * this.cell,
    };
  }

  isOnMap(gx, gz) {
    return gx >= 0 && gz >= 0 && gx < this.cols && gz < this.cols;
  }

  // Highest terrain slope inside one grid cell (sampled including the centre).
  cellMaxSlope(gx, gz) {
    const n = this.g.slopeSamples;
    let maxSlope = 0;
    const left = -this.half + gx * this.cell;
    const top = -this.half + gz * this.cell;
    for (let j = 0; j < n; j++) {
      const z = top + ((j + 0.5) / n) * this.cell;
      for (let i = 0; i < n; i++) {
        const x = left + ((i + 0.5) / n) * this.cell;
        maxSlope = Math.max(maxSlope, this.terrain.slopeAt(x, z));
      }
    }
    return maxSlope;
  }

  show() {
    this.mesh.visible = true;
  }

  hide() {
    this.mesh.visible = false;
  }

  // Grid lines are draped over the terrain, so they rise and fall with the hills.
  _createMesh() {
    const lines = this.cols + 1;
    const span = this.cols * this.cell;
    const step = this.g.lineStep;
    const perLine = Math.round(span / step);
    const positions = [];
    const height = (x, z) => this.terrain.heightAt(x, z) + this.g.lineOffset;

    for (let i = 0; i < lines; i++) {
      const t = -this.half + i * this.cell;
      for (let k = 0; k < perLine; k++) {
        const a = -this.half + k * step;
        const b = a + step;
        positions.push(t, height(t, a), a, t, height(t, b), b);
        positions.push(a, height(a, t), t, b, height(b, t), t);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({
      color: this.g.lineColor,
      transparent: true,
      opacity: this.g.lineOpacity,
      depthWrite: false,
    });
    const mesh = new THREE.LineSegments(geometry, material);
    mesh.name = 'building-grid';
    mesh.renderOrder = 1;
    mesh.frustumCulled = false;
    return mesh;
  }
}
