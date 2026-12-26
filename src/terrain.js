import * as THREE from '../vendor/three.module.min.js';

// The terrain is one smooth height function. The mesh and all game rules use it.
export class Terrain {
  constructor(settings) {
    this.settings = settings;
    this.map = settings.map;
    this.half = settings.map.size / 2;
    this.mesh = this._createMesh();
  }

  heightAt(x, z) {
    let y = this.map.baseHeight;
    const hills = this.map.hills;
    for (let i = 0; i < hills.length; i++) {
      const h = hills[i];
      const dx = x - h.x;
      const dz = z - h.z;
      const d2 = dx * dx + dz * dz;
      const r = h.radius;
      if (d2 < r * r) {
        const t = 1 - Math.sqrt(d2) / r;
        y += h.height * t * t * (3 - 2 * t);
      }
    }
    return y;
  }

  slopeAt(x, z) {
    const e = this.map.slopeSampleEps;
    const dx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const dz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return Math.hypot(dx, dz);
  }

  inBounds(x, z, margin = 0) {
    const limit = this.half - margin;
    return x >= -limit && x <= limit && z >= -limit && z <= limit;
  }

  _createMesh() {
    const m = this.map;
    const geometry = new THREE.PlaneGeometry(m.size, m.size, m.segments, m.segments);
    geometry.rotateX(-Math.PI / 2);

    const position = geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      position.setY(i, this.heightAt(position.getX(i), position.getZ(i)));
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const material = new THREE.MeshStandardMaterial({
      color: m.color,
      roughness: m.roughness,
      metalness: m.metalness,
      flatShading: m.flatShading,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'terrain';
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    return mesh;
  }

  // Finds where a camera ray meets the terrain inside the map.
  // Returns the same `out` object with x, z and y, or null.
  pickGround(ray, out = {}) {
    const o = ray.origin;
    const d = ray.direction;
    if (d.y >= -1e-5) return null;

    const half = this.half;
    const base = this.map.baseHeight;
    const tBase = (base - o.y) / d.y;
    if (tBase <= 0) return null;

    let tMinX = -Infinity;
    let tMaxX = Infinity;
    let tMinZ = -Infinity;
    let tMaxZ = Infinity;

    if (Math.abs(d.x) < 1e-8) {
      if (o.x < -half || o.x > half) return null;
    } else {
      let a = (-half - o.x) / d.x;
      let b = (half - o.x) / d.x;
      if (a > b) [a, b] = [b, a];
      tMinX = a;
      tMaxX = b;
    }

    if (Math.abs(d.z) < 1e-8) {
      if (o.z < -half || o.z > half) return null;
    } else {
      let a = (-half - o.z) / d.z;
      let b = (half - o.z) / d.z;
      if (a > b) [a, b] = [b, a];
      tMinZ = a;
      tMaxZ = b;
    }

    const tStart = Math.max(0, tMinX, tMinZ);
    const tEnd = Math.min(this.map.pickMaxDistance, tMaxX, tMaxZ, tBase);
    if (tStart > tEnd) return null;

    const x0 = o.x + d.x * tStart;
    const y0 = o.y + d.y * tStart;
    const z0 = o.z + d.z * tStart;
    if (y0 <= this.heightAt(x0, z0)) {
      out.x = x0;
      out.z = z0;
      out.y = this.heightAt(x0, z0);
      return out;
    }

    const step = this.map.pickStep;
    let prevT = tStart;
    for (let t = tStart + step; ; t += step) {
      const clampedT = Math.min(t, tEnd);
      const x = o.x + d.x * clampedT;
      const y = o.y + d.y * clampedT;
      const z = o.z + d.z * clampedT;

      if (y <= this.heightAt(x, z)) {
        let lo = prevT;
        let hi = clampedT;
        for (let i = 0; i < 16; i++) {
          const mid = (lo + hi) / 2;
          const mx = o.x + d.x * mid;
          const my = o.y + d.y * mid;
          const mz = o.z + d.z * mid;
          if (my <= this.heightAt(mx, mz)) hi = mid;
          else lo = mid;
        }
        const hitT = (lo + hi) / 2;
        out.x = o.x + d.x * hitT;
        out.z = o.z + d.z * hitT;
        out.y = this.heightAt(out.x, out.z);
        return out;
      }

      prevT = clampedT;
      if (clampedT >= tEnd) break;
    }

    return null;
  }
}
