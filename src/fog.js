import * as THREE from '../vendor/three.module.min.js';

// Explored land, current sight and the fog overlay (Update 5).
// Cells are one world unit. 0 = unexplored (hidden), 1 = explored out of sight (dull grey),
// 2 = in sight now. Roman troops are only shown in cells that are in sight now.

export function encodeBytes(bytes) {
  let text = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(text);
}

export function decodeBytes(text) {
  try {
    const raw = atob(text);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// Update 7: the 200-unit map has a 400 x 400 fog grid, so explored land is stored as
// packed bits with a 'b1.' prefix to keep saves small. Raw base64 from older saves still loads.
export function encodeExplored(bytes) {
  const length = bytes.length;
  const packed = new Uint8Array(4 + Math.ceil(length / 8));
  packed[0] = length & 255;
  packed[1] = (length >> 8) & 255;
  packed[2] = (length >> 16) & 255;
  packed[3] = (length >>> 24) & 255;
  for (let i = 0; i < length; i++) {
    if (bytes[i]) packed[4 + (i >> 3)] |= 1 << (i & 7);
  }
  return `b1.${encodeBytes(packed)}`;
}

export function decodeExplored(text) {
  if (typeof text !== 'string') return null;
  if (!text.startsWith('b1.')) return decodeBytes(text);
  const packed = decodeBytes(text.slice(3));
  if (!packed || packed.length < 4) return null;
  const length = (packed[0] | (packed[1] << 8) | (packed[2] << 16) | (packed[3] << 24)) >>> 0;
  if (length === 0 || packed.length < 4 + Math.ceil(length / 8)) return null;
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (packed[4 + (i >> 3)] >> (i & 7)) & 1;
  return out;
}

export class FogOfWar {
  constructor(scene, terrain, nav, settings) {
    this.scene = scene;
    this.terrain = terrain;
    this.nav = nav;
    this.settings = settings;
    this.sc = settings.scouting;
    this.cfg = this.sc.fog;
    this.sightCfg = this.sc.sight;
    this.half = terrain.half;
    this.cell = this.cfg.cellSize;
    this.cols = Math.floor(settings.map.size / this.cell);
    this.count = this.cols * this.cols;

    this.explored = new Uint8Array(this.count);
    this.visible = new Uint8Array(this.count);
    this.state = new Uint8Array(this.count);
    this.data = new Uint8Array(this.count * 4);
    this.texture = new THREE.DataTexture(this.data, this.cols, this.cols, THREE.RGBAFormat);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.needsUpdate = true;

    const geometry = terrain.mesh.geometry.clone();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uFog: { value: this.texture },
        uLift: { value: this.cfg.lift },
      },
      vertexShader: `
        uniform float uLift;
        varying vec2 vFogUv;
        void main() {
          vFogUv = uv;
          vec3 p = position;
          p.y += uLift;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uFog;
        varying vec2 vFogUv;
        void main() {
          vec4 f = texture2D(uFog, vFogUv);
          if (f.a < 0.004) discard;
          gl_FragColor = vec4(f.rgb, f.a);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.name = 'fog-of-war';
    this.mesh.renderOrder = 20;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    this.night = false;
    // Update 8: fog weather shortens sight, including watchtowers. Set by main each frame.
    this.sightMult = 1;
    this.timeSince = 0;
    this.dirty = true;
    this.testReveal = false;
    this.lastRevealAt = -1;
    this._color = new THREE.Color();
    this._grey = new THREE.Color(0x5f646c);
    this._writeTexture();
  }

  cellAt(x, z) {
    const ix = Math.floor((x + this.half) / this.cell);
    const iz = Math.floor((z + this.half) / this.cell);
    if (ix < 0 || iz < 0 || ix >= this.cols || iz >= this.cols) return -1;
    return iz * this.cols + ix;
  }

  cellState(x, z) {
    const index = this.cellAt(x, z);
    return index < 0 ? 0 : this.state[index];
  }

  isVisibleAt(x, z) {
    return this.testReveal || this.cellState(x, z) === 2;
  }

  isExploredAt(x, z) {
    return this.testReveal || this.cellState(x, z) >= 1;
  }

  exploredCount() {
    let n = 0;
    for (let i = 0; i < this.count; i++) if (this.explored[i]) n++;
    return n;
  }

  visibleCount() {
    let n = 0;
    for (let i = 0; i < this.count; i++) if (this.state[i] === 2) n++;
    return n;
  }

  reset() {
    this.explored.fill(0);
    this.visible.fill(0);
    this.state.fill(0);
    this.dirty = true;
    this.timeSince = this.cfg.refreshSeconds;
    this._writeTexture();
  }

  // Accepts this grid, or an older smaller map grid which is scaled onto the new map.
  restoreExplored(bytes) {
    this.explored.fill(0);
    if (bytes && bytes.length === this.count) {
      this.explored.set(bytes);
    } else if (bytes && bytes.length > 0) {
      const colsOld = Math.round(Math.sqrt(bytes.length));
      if (colsOld * colsOld === bytes.length && colsOld !== this.cols) {
        const ratio = this.cols / colsOld;
        for (let iz = 0; iz < this.cols; iz++) {
          const oz = Math.min(colsOld - 1, Math.floor((iz + 0.5) / ratio));
          for (let ix = 0; ix < this.cols; ix++) {
            const ox = Math.min(colsOld - 1, Math.floor((ix + 0.5) / ratio));
            if (bytes[oz * colsOld + ox]) this.explored[iz * this.cols + ix] = 1;
          }
        }
      }
    }
    this.dirty = true;
    this.timeSince = this.cfg.refreshSeconds;
  }

  exportExplored() {
    return encodeExplored(this.explored);
  }

  setTestReveal(value, town, unitSystem) {
    this.testReveal = Boolean(value);
    if (town && unitSystem) this._applyGroups(town, unitSystem);
  }

  _stamp(x, z, radius) {
    if (!(radius > 0)) return;
    const { half, cell, cols, visible, explored } = this;
    const r2 = radius * radius;
    const i0 = Math.max(0, Math.floor((x - radius + half) / cell));
    const i1 = Math.min(cols - 1, Math.floor((x + radius + half) / cell));
    const j0 = Math.max(0, Math.floor((z - radius + half) / cell));
    const j1 = Math.min(cols - 1, Math.floor((z + radius + half) / cell));
    for (let iz = j0; iz <= j1; iz++) {
      const dz = -half + (iz + 0.5) * cell - z;
      const row = iz * cols;
      for (let ix = i0; ix <= i1; ix++) {
        const dx = -half + (ix + 0.5) * cell - x;
        if (dx * dx + dz * dz > r2) continue;
        const index = row + ix;
        visible[index] = 1;
        explored[index] = 1;
      }
    }
  }

  _sources(town, unitSystem) {
    const night = this.night;
    const s = this.sightCfg;
    const light = this.sc.light;
    const bSight = this.sc.buildingSight;
    const list = [];

    const scoutSight = town.hasResearch?.('scoutingSkills')
      ? (this.settings.research.effects.scoutingSightMultiplier || 1) : 1;
    for (const unit of unitSystem.units) {
      if (unit.dead || unit.team !== 'town') continue;
      if (unit.isScout) {
        list.push({ x: unit.x, z: unit.z, r: (night ? s.scoutNight : s.scoutDay) * scoutSight });
      } else if (unit.isKing) {
        list.push({ x: unit.x, z: unit.z, r: night ? s.kingNight : s.kingDay });
      } else if (unit.kind === 'person' && !unit.wounded) {
        list.push({ x: unit.x, z: unit.z, r: night ? s.peopleNight : s.peopleDay });
      }
    }

    for (const b of town.buildings) {
      if (b.health <= 0) continue;
      if (night) {
        const lightRadius = b.completed ? (light[b.type] || 0) : 0;
        if (lightRadius > 0) list.push({ x: b.x, z: b.z, r: lightRadius });
      } else {
        const def = bSight[b.type] || bSight.default;
        const r = b.completed ? def.day : Math.max(2, def.day * 0.35);
        if (r > 0) list.push({ x: b.x, z: b.z, r });
      }
    }
    return list;
  }

  _reveal(town, unitSystem, time) {
    this.visible.fill(0);
    const sources = this._sources(town, unitSystem);
    for (const source of sources) this._stamp(source.x, source.z, source.r * this.sightMult);

    const { cols, count, visible, explored, state, data } = this;
    const ue = this.cfg.unexploredColor;
    const ex = this.cfg.exploredColor;
    const ueR = (ue >> 16) & 255;
    const ueG = (ue >> 8) & 255;
    const ueB = ue & 255;
    const exR = (ex >> 16) & 255;
    const exG = (ex >> 8) & 255;
    const exB = ex & 255;
    const ueA = Math.round(this.cfg.unexploredAlpha * 255);
    const exA = Math.round(this.cfg.exploredAlpha * 255);
    for (let iz = 0; iz < cols; iz++) {
      const row = iz * cols;
      const texRow = (cols - 1 - iz) * cols;
      for (let ix = 0; ix < cols; ix++) {
        const index = row + ix;
        const value = visible[index] ? 2 : (explored[index] ? 1 : 0);
        state[index] = value;
        const base = (texRow + ix) * 4;
        if (value === 2) {
          data[base] = 0;
          data[base + 1] = 0;
          data[base + 2] = 0;
          data[base + 3] = 0;
        } else if (value === 1) {
          data[base] = exR;
          data[base + 1] = exG;
          data[base + 2] = exB;
          data[base + 3] = exA;
        } else {
          data[base] = ueR;
          data[base + 1] = ueG;
          data[base + 2] = ueB;
          data[base + 3] = ueA;
        }
      }
    }
    this.texture.needsUpdate = true;
    this.lastRevealAt = time;
    // Compile the fog state for any cell as explored if visible.
    for (let i = 0; i < count; i++) if (state[i] === 2) explored[i] = 1;
  }

  _writeTexture() {
    const { cols, state, data } = this;
    const ue = this.cfg.unexploredColor;
    const ex = this.cfg.exploredColor;
    for (let iz = 0; iz < cols; iz++) {
      const texRow = (cols - 1 - iz) * cols;
      for (let ix = 0; ix < cols; ix++) {
        const value = state[iz * cols + ix];
        const base = (texRow + ix) * 4;
        if (value === 2) {
          data[base] = 0; data[base + 1] = 0; data[base + 2] = 0; data[base + 3] = 0;
        } else if (value === 1) {
          data[base] = (ex >> 16) & 255; data[base + 1] = (ex >> 8) & 255; data[base + 2] = ex & 255;
          data[base + 3] = Math.round(this.cfg.exploredAlpha * 255);
        } else {
          data[base] = (ue >> 16) & 255; data[base + 1] = (ue >> 8) & 255; data[base + 2] = ue & 255;
          data[base + 3] = Math.round(this.cfg.unexploredAlpha * 255);
        }
      }
    }
    this.texture.needsUpdate = true;
  }

  _applyBuildingDim(building, dim) {
    if (building._fogDim === dim) return;
    building._fogDim = dim;
    building.group.traverse((object) => {
      if (!object.isMesh || !object.material || !object.material.color) return;
      if (object.userData.fogBaseColor === undefined) {
        object.userData.fogBaseColor = object.material.color.getHex();
      }
      if (dim) {
        this._color.setHex(object.userData.fogBaseColor);
        const lum = this._color.r * 0.3 + this._color.g * 0.59 + this._color.b * 0.11;
        const grey = 0.16 + lum * 0.36;
        object.material.color.setRGB(grey * 0.96, grey * 0.99, grey * 1.03);
      } else {
        object.material.color.setHex(object.userData.fogBaseColor);
      }
    });
  }

  _applyGroups(town, unitSystem) {
    const revealAll = this.testReveal;
    this.mesh.visible = !revealAll;
    for (const unit of unitSystem.units) {
      let show;
      if (revealAll) show = true;
      else {
        const state = this.cellState(unit.x, unit.z);
        if (unit.team === 'roman') show = state === 2;
        else show = state >= 1 || unit.isScout || unit.isKing;
      }
      if (unit.group.visible !== show) unit.group.visible = show;
      unit.hiddenByFog = !show;
    }
    for (const b of town.buildings) {
      const state = this.cellState(b.x, b.z);
      const show = revealAll || state >= 1;
      if (b.group.visible !== show) b.group.visible = show;
      this._applyBuildingDim(b, !revealAll && state === 1);
    }
  }

  // Called after buildings or units change. Recomputes sight at most every refreshSeconds of game time.
  update(dt, time, phase, town, unitSystem, force = false) {
    this.night = phase === 'Night';
    this.timeSince += dt;
    if (!force && !this.dirty && this.timeSince < this.cfg.refreshSeconds) return;
    this.timeSince = 0;
    this.dirty = false;
    this._reveal(town, unitSystem, time);
    this._applyGroups(town, unitSystem);
  }
}
