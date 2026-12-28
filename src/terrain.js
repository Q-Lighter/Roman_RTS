import * as THREE from '../vendor/three.module.min.js';

// Update 13A: two kinds of map share one terrain class.
// - 'test' (and old saves): one smooth height function built from hills (the old procedural map).
// - 'dartmoor': real land from OS Terrain 50 ASCII grids (SX47 and SX57), with a flat, buildable
//   start terrace blended into the real hillside, plus a colouring pass for woods, heath, down
//   and bare rock, and low-poly tors.
// The mesh, the game rules, sight and picking all use heightAt().

function smoothStep(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function hash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// Smooth value noise in [0, 1], used only to break up ground colours.
function valueNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// Parses one ESRI ASCII grid file (OS Terrain 50): header lines, then nrows x ncols heights in metres.
export function parseAsc(text, name = 'terrain') {
  const lines = text.split(/\r?\n/);
  const header = {};
  let lineIndex = 0;
  for (; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex].trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (/^[A-Za-z_]/.test(parts[0])) {
      header[parts[0].toLowerCase()] = Number(parts[1]);
    } else {
      break;
    }
  }
  const ncols = header.ncols;
  const nrows = header.nrows;
  const cellsize = header.cellsize;
  if (!Number.isInteger(ncols) || !Number.isInteger(nrows) || ncols < 2 || nrows < 2 || !(cellsize > 0)) {
    throw new Error(`Terrain file ${name} has no valid grid header.`);
  }
  const xll = header.xllcorner !== undefined ? header.xllcorner : (header.xllcenter !== undefined ? header.xllcenter - cellsize / 2 : NaN);
  const yll = header.yllcorner !== undefined ? header.yllcorner : (header.yllcenter !== undefined ? header.yllcenter - cellsize / 2 : NaN);
  if (!Number.isFinite(xll) || !Number.isFinite(yll)) {
    throw new Error(`Terrain file ${name} has no grid origin.`);
  }
  const nodata = header.nodata_value !== undefined ? header.nodata_value : -9999;
  const values = new Float32Array(ncols * nrows);
  let count = 0;
  for (let i = lineIndex; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    for (let k = 0; k < parts.length; k++) {
      if (count >= values.length) break;
      const v = Number(parts[k]);
      values[count] = (Number.isFinite(v) && v !== nodata) ? v : 0;
      count += 1;
    }
  }
  if (count < values.length) {
    throw new Error(`Terrain file ${name} is too short (${count} of ${values.length} heights).`);
  }
  return { name, ncols, nrows, cellsize, xll, yll, values };
}

const tileCache = new Map();
const fieldCache = new Map();

async function fetchTile(file) {
  if (tileCache.has(file)) return tileCache.get(file);
  const url = new URL(`../${file}`, import.meta.url).href;
  let response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(`Could not load terrain file ${file}. Put the OS Terrain 50 files in data/terrain50/ and serve the game over http or https.`);
  }
  if (!response.ok) {
    throw new Error(`Terrain file ${file} is missing (${response.status}). Put SX47.asc and SX57.asc in data/terrain50/.`);
  }
  const tile = parseAsc(await response.text(), file);
  tileCache.set(file, tile);
  return tile;
}

// Bilinear height in metres at OS National Grid (easting, northing) from a loaded tile.
function sampleTile(tile, easting, northing) {
  const { ncols, nrows, cellsize, xll, yll, values } = tile;
  let fc = (easting - xll) / cellsize - 0.5;
  let fr = nrows - 0.5 - (northing - yll) / cellsize;
  fc = Math.max(0, Math.min(ncols - 1, fc));
  fr = Math.max(0, Math.min(nrows - 1, fr));
  const c0 = Math.min(ncols - 2, Math.floor(fc));
  const r0 = Math.min(nrows - 2, Math.floor(fr));
  const tx = fc - c0;
  const tz = fr - r0;
  const a = values[r0 * ncols + c0];
  const b = values[r0 * ncols + c0 + 1];
  const c = values[(r0 + 1) * ncols + c0];
  const d = values[(r0 + 1) * ncols + c0 + 1];
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}

function tileCovers(tile, e, n) {
  const span = tile.ncols * tile.cellsize;
  const spanN = tile.nrows * tile.cellsize;
  return e >= tile.xll && e <= tile.xll + span && n >= tile.yll && n <= tile.yll + spanN;
}

function sampleTiles(tiles, e, n) {
  let tile = tiles.find((t) => tileCovers(t, e, n));
  if (!tile) {
    // Fall back to the nearest tile so the edge of the map never has a hole.
    let best = Infinity;
    for (const t of tiles) {
      const span = t.ncols * t.cellsize;
      const spanN = t.nrows * t.cellsize;
      const dx = Math.max(t.xll - e, 0, e - (t.xll + span));
      const dn = Math.max(t.yll - n, 0, n - (t.yll + spanN));
      const d = dx * dx + dn * dn;
      if (d < best) {
        best = d;
        tile = t;
      }
    }
  }
  return sampleTile(tile, e, n);
}

// Loads the OS tiles for a map and crops the playable square into a height grid (metres).
export async function loadHeightfield(map) {
  const key = map.id + JSON.stringify(map.terrain);
  if (fieldCache.has(key)) return fieldCache.get(key);
  const t = map.terrain;
  const tiles = [];
  for (const file of t.tiles) tiles.push(await fetchTile(file));
  const area = t.area;
  const spacing = t.sampleSpacingMetres;
  const nx = Math.round(area.widthMetres / spacing) + 1;
  const nz = Math.round(area.depthMetres / spacing) + 1;
  const north = area.southNorthing + area.depthMetres;
  const fields = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    const northing = north - j * spacing;
    for (let i = 0; i < nx; i++) {
      const easting = area.westEasting + i * spacing;
      fields[j * nx + i] = sampleTiles(tiles, easting, northing);
    }
  }
  const result = {
    fields, nx, nz,
    stepX: map.size / (nx - 1),
    stepZ: map.size / (nz - 1),
    tiles: tiles.map((tile) => tile.name),
  };
  fieldCache.set(key, result);
  return result;
}

export class Terrain {
  constructor(settings) {
    this.settings = settings;
    this.map = settings.map;
    this.half = settings.map.size / 2;
    this.fields = null;
    this.props = null;
    this.mesh = null;
  }

  // Loads real height data when the map uses it, then builds the ground mesh (and tors).
  async load() {
    const t = this.map.terrain;
    if (t && t.type === 'heightfield') {
      const field = await loadHeightfield(this.map);
      this.fields = field.fields;
      this.nx = field.nx;
      this.nz = field.nz;
      this.stepX = field.stepX;
      this.stepZ = field.stepZ;
      this.metresPerUnit = t.metresPerUnit;
      this.exaggeration = t.heightExaggeration;
      this.referenceMetres = t.referenceMetres;
      this.flatten = this.map.startFlatten || null;
      if (this.flatten) this.flattenHeight = this._rawHeight(this.flatten.x, this.flatten.z);
    }
    this.mesh = this._createMesh();
    if (Array.isArray(this.map.tors) && this.map.tors.length > 0) {
      this.props = this._createTors();
    }
    return this;
  }

  // Real heights in metres at world (x, z), bilinear over the 50 m OS grid.
  _rawHeight(x, z) {
    const fx = Math.max(0, Math.min(this.nx - 1, (x + this.half) / this.stepX));
    const fz = Math.max(0, Math.min(this.nz - 1, (z + this.half) / this.stepZ));
    const ix = Math.min(this.nx - 2, Math.floor(fx));
    const iz = Math.min(this.nz - 2, Math.floor(fz));
    const tx = fx - ix;
    const tz = fz - iz;
    const a = this.fields[iz * this.nx + ix];
    const b = this.fields[iz * this.nx + ix + 1];
    const c = this.fields[(iz + 1) * this.nx + ix];
    const d = this.fields[(iz + 1) * this.nx + ix + 1];
    const metres = (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
    return ((metres - this.referenceMetres) / this.metresPerUnit) * this.exaggeration;
  }

  heightAt(x, z) {
    if (this.fields) {
      const base = this._rawHeight(x, z);
      const f = this.flatten;
      if (f) {
        const d = Math.hypot(x - f.x, z - f.z);
        if (d <= f.flatRadius) return this.flattenHeight;
        if (d < f.blendRadius) {
          const s = smoothStep((d - f.flatRadius) / (f.blendRadius - f.flatRadius));
          return this.flattenHeight * (1 - s) + base * s;
        }
      }
      return base;
    }
    let y = this.map.baseHeight;
    const hills = this.map.hills || [];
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

  // Cell of a real-land mask (woodMask / moorMask): 50 x 50 cells over the map.
  _maskCell(x, z) {
    const n = 50;
    const ix = Math.max(0, Math.min(n - 1, Math.floor(((x + this.half) / this.map.size) * n)));
    const iz = Math.max(0, Math.min(n - 1, Math.floor(((z + this.half) / this.map.size) * n)));
    return iz * n + ix;
  }

  woodDensityAt(x, z) {
    const mask = this.map.woodMask;
    if (!mask) return 0;
    const n = 50;
    const ix = Math.max(0, Math.min(n - 1, Math.floor(((x + this.half) / this.map.size) * n)));
    const iz = Math.max(0, Math.min(n - 1, Math.floor(((z + this.half) / this.map.size) * n)));
    const row = mask[iz];
    if (!row) return 0;
    return row.charCodeAt(ix) - 48;
  }

  moorAt(x, z) {
    const mask = this.map.moorMask;
    if (!mask) return '.';
    const n = 50;
    const ix = Math.max(0, Math.min(n - 1, Math.floor(((x + this.half) / this.map.size) * n)));
    const iz = Math.max(0, Math.min(n - 1, Math.floor(((z + this.half) / this.map.size) * n)));
    const row = mask[iz];
    return row ? row[ix] : '.';
  }

  // Ground colour multiplier for real land: grass, woods, open down, heath, high moor and rock.
  _groundTint(x, z, height, slope, out) {
    const pal = this.map.palette || {};
    const grass = pal.grass || [1, 1, 1];
    let r = grass[0];
    let g = grass[1];
    let b = grass[2];
    const mix = (c, k) => {
      r += (c[0] - r) * k;
      g += (c[1] - g) * k;
      b += (c[2] - b) * k;
    };
    const wood = pal.wood || [0.7, 0.8, 0.7];
    const down = pal.down || [1.1, 1.05, 0.9];
    const heath = pal.heath || [1.1, 0.9, 0.7];
    const highMoor = pal.highMoor || [1.05, 0.9, 0.75];
    const rock = pal.rock || [0.8, 0.8, 0.84];

    const moor = this.moorAt(x, z);
    const high = smoothStep((height - 8.5) / 6) * (moor === 'h' ? 1 : 0.55);
    if (moor === 'g') mix(down, 0.85);
    if (moor === 'h') mix(heath, 0.9);
    if (high > 0) mix(highMoor, high * 0.75);

    // Open heath around the tors, so the granite sits on moor rather than plain grass.
    const tors = this.map.tors || [];
    let torMix = 0;
    for (let i = 0; i < tors.length; i++) {
      const t = tors[i];
      const reach = t.radius * (pal.torHeathReach ?? 4.5);
      const d = Math.hypot(x - t.x, z - t.z);
      if (d < reach) torMix = Math.max(torMix, 1 - d / reach);
    }
    if (torMix > 0) {
      mix(heath, torMix * 0.85);
      mix(highMoor, torMix * 0.35);
    }

    const density = this.woodDensityAt(x, z);
    if (density > 0) mix(wood, Math.min(1, density / 5));

    const rockSlope = pal.rockSlope ?? 0.5;
    const rockHeight = pal.rockHeight ?? 15.5;
    const steep = smoothStep((slope - rockSlope) / 0.32) * 0.8;
    const crest = smoothStep((height - rockHeight) / 3.5) * 0.65;
    const bare = Math.max(steep, crest);
    if (bare > 0) mix(rock, bare);

    // Break up flat colour with soft patches so the land does not look painted on.
    const noise = (valueNoise(x * 0.23 + 11.3, z * 0.23 + 4.7) - 0.5) * 2;
    const pn = pal.patchNoise ?? 0.07;
    const k = 1 + noise * pn;
    out[0] = r * k;
    out[1] = g * (1 + noise * pn * 0.6);
    out[2] = b * (1 - noise * pn * 0.4);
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

    const usingField = Boolean(this.fields);
    const material = new THREE.MeshStandardMaterial({
      color: m.color,
      roughness: m.roughness,
      metalness: m.metalness,
      flatShading: m.flatShading,
      vertexColors: usingField,
    });

    if (usingField) {
      // Real land: colour each vertex from woods, open down, heath, high moor and bare rock.
      const normal = geometry.attributes.normal;
      const colors = new Float32Array(position.count * 3);
      const tint = [1, 1, 1];
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i);
        const y = position.getY(i);
        const z = position.getZ(i);
        const ny = Math.max(0.05, normal.getY(i));
        const slope = Math.sqrt(Math.max(0, 1 - ny * ny)) / ny;
        this._groundTint(x, z, y, slope, tint);
        colors[i * 3] = tint[0];
        colors[i * 3 + 1] = tint[1];
        colors[i * 3 + 2] = tint[2];
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'terrain';
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    return mesh;
  }

  // Low-poly granite tors on the open moor (one instanced mesh of stacked boulders).
  _createTors() {
    const tors = this.map.tors;
    let total = 0;
    for (const tor of tors) total += tor.rocks;
    const geo = new THREE.DodecahedronGeometry(1, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x9a9892, roughness: 0.95, metalness: 0, flatShading: true,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, total));
    mesh.name = 'tors';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const dummy = new THREE.Object3D();
    let n = 0;
    for (let ti = 0; ti < tors.length; ti++) {
      const tor = tors[ti];
      for (let k = 0; k < tor.rocks; k++) {
        const a = (k / tor.rocks) * Math.PI * 2 + hash2(ti * 3.1 + k, 7.7) * 1.3;
        const dist = (k === 0 ? 0 : (0.35 + 0.5 * hash2(k * 1.7 + ti, 3.3)) * tor.radius);
        const x = tor.x + Math.cos(a) * dist;
        const z = tor.z + Math.sin(a) * dist;
        const size = (k === 0 ? 1.25 : 0.55 + 0.55 * hash2(k + 2.2, ti * 5.1)) * (tor.radius * 0.62);
        const lift = k === 0 ? size * 0.55 : size * 0.35 + (hash2(k * 4.1, ti + 9.2) > 0.6 ? size * 0.7 : 0);
        dummy.position.set(x, this.heightAt(x, z) + lift, z);
        dummy.rotation.set(hash2(k, ti) * 0.7, hash2(k + 5, ti) * Math.PI * 2, hash2(k + 9, ti) * 0.7);
        dummy.scale.set(size * (0.9 + 0.4 * hash2(k + 1, ti + 3)), size * (0.75 + 0.5 * hash2(k + 3, ti + 1)), size * (0.9 + 0.4 * hash2(k + 2, ti + 6)));
        dummy.updateMatrix();
        mesh.setMatrixAt(n, dummy.matrix);
        n += 1;
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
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
