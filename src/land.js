import * as THREE from '../vendor/three.module.min.js';
import { RomanFlowField } from './romanFlow.js';

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function integer(value) {
  return finite(value) && Number.isInteger(value);
}

// Validates the saved land state. Exported so save files are checked before they are applied.
export function validateLandState(state, settings) {
  if (state === null || state === undefined) return null;
  if (typeof state !== 'object' || Array.isArray(state)) return 'land state is not valid';
  if (state.stoneUnlocked !== undefined && typeof state.stoneUnlocked !== 'boolean') {
    return 'land stone flag is not valid';
  }
  const L = settings.land;
  const dayLength = settings.town.dayLengthSeconds;
  const cols = Math.floor(settings.map.size / settings.navigation.cellSize);
  const count = cols * cols;
  if (state.dams !== undefined) {
    if (!Array.isArray(state.dams) || state.dams.length > 32) return 'land dams are not valid';
    for (const d of state.dams) {
      if (!d || typeof d !== 'object' || !integer(d.uid) || d.uid <= 0) return 'land dam is not valid';
      if (d.open !== undefined && typeof d.open !== 'boolean') return 'land dam is not valid';
      for (const key of ['level', 'refillRemaining']) {
        if (d[key] !== undefined && (!finite(d[key]) || d[key] < 0 || d[key] > L.dam.refillDays * dayLength + 10)) {
          return 'land dam timer is not valid';
        }
      }
    }
  }
  if (state.releases !== undefined) {
    if (!Array.isArray(state.releases) || state.releases.length > 32) return 'land releases are not valid';
    for (const r of state.releases) {
      if (!r || typeof r !== 'object' || !finite(r.x) || !finite(r.z) || !finite(r.until)) {
        return 'land release is not valid';
      }
      if (r.radius !== undefined && (!finite(r.radius) || r.radius <= 0)) return 'land release is not valid';
    }
  }
  if (state.carts !== undefined) {
    if (!Array.isArray(state.carts) || state.carts.length > 64) return 'land carts are not valid';
    for (const c of state.carts) {
      if (!c || typeof c !== 'object' || !integer(c.id) || c.id <= 0) return 'land cart is not valid';
      if (!finite(c.x) || !finite(c.z) || !finite(c.health) || c.health < 0) return 'land cart is not valid';
      if (!finite(c.maxHealth) || c.maxHealth <= 0) return 'land cart is not valid';
      if (typeof c.cargoType !== 'string' || !finite(c.amount) || c.amount < 0) return 'land cart is not valid';
      for (const key of ['homeUid', 'storeUid']) {
        if (c[key] !== undefined && (!integer(c[key]) || c[key] < 0)) return 'land cart is not valid';
      }
    }
  }
  if (state.nextCartId !== undefined && (!integer(state.nextCartId) || state.nextCartId < 1)) {
    return 'land cart counter is not valid';
  }
  if (state.cartTimers !== undefined) {
    if (!Array.isArray(state.cartTimers) || state.cartTimers.length > 500) return 'land cart timers are not valid';
    for (const t of state.cartTimers) {
      if (!t || typeof t !== 'object' || !integer(t.uid) || !finite(t.seconds)) return 'land cart timers are not valid';
    }
  }
  if (state.romanRoadCells !== undefined) {
    if (!Array.isArray(state.romanRoadCells) || state.romanRoadCells.length > L.romanRoad.maxCells + 10) {
      return 'Roman road is not valid';
    }
    for (const cellIndex of state.romanRoadCells) {
      if (!integer(cellIndex) || cellIndex < 0 || cellIndex >= count) return 'Roman road is not valid';
    }
  }
  if (state.romanRoads !== undefined) {
    if (!Array.isArray(state.romanRoads) || state.romanRoads.length > 64) return 'Roman road plan is not valid';
    for (const r of state.romanRoads) {
      if (!r || typeof r !== 'object' || !integer(r.campId) || !finite(r.hold) || r.hold < 0) {
        return 'Roman road plan is not valid';
      }
      if (r.done !== undefined && typeof r.done !== 'boolean') return 'Roman road plan is not valid';
    }
  }
  return null;
}

// Update 10: shaping the land.
// The river and dam lakes, tree felling and regrowth, ditches, mounds, roads, town carts
// and Roman roads. All numbers live in SETTINGS.land and the land-work building definitions.
export class LandSystem {
  constructor({ scene, terrain, nav, settings, town, combat, unitSystem, camps, weather, callbacks = {} }) {
    this.scene = scene;
    this.terrain = terrain;
    this.nav = nav;
    this.settings = settings;
    this.L = settings.land;
    this.dayLength = settings.town.dayLengthSeconds;
    this.town = town;
    this.combat = combat;
    this.unitSystem = unitSystem;
    this.camps = camps;
    this.weather = weather;
    this.cb = {
      notify: callbacks.notify || (() => {}),
      removeBuilding: callbacks.removeBuilding || (() => {}),
      onMajorEvent: callbacks.onMajorEvent || (() => {}),
    };
    this.cols = nav.cols;
    this.count = nav.count;

    this.riverMask = this._buildRiverMask();
    this.waterMask = new Uint8Array(this.count);
    this.dams = new Map();
    this.releases = [];
    this.carts = [];
    this.nextCartId = 1;
    this.cartTimers = new Map();
    this.romanRoadMask = new Uint8Array(this.count);
    this.romanRoadCells = new Set();
    this.romanRoads = new Map();
    this.stoneUnlocked = false;

    this._landSnapshot = new Map();
    this._buildingSig = '';
    this._syncing = false;
    this._syncAgain = false;
    this._treeClaims = new Map();
    this._treeRetryAt = new Map();
    this._handTimer = 0;
    this._taskTimer = 0;
    this._markerTimer = 0;

    this._dummy = new THREE.Object3D();
    this._buildVisuals();
  }

  // ---------- River and lake masks ----------

  // Update 13A: every river of the active map (map.rivers) marks water cells.
  _buildRiverMask() {
    const mask = new Uint8Array(this.count);
    const rivers = this.settings.map.rivers || [];
    for (const r of rivers) {
      const pts = r.points || [];
      if (pts.length < 2 || !(r.halfWidth > 0)) continue;
      const hw2 = r.halfWidth * r.halfWidth;
      // Only check the cells near this river's span.
      let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
      const half = this.nav.half;
      const cell = this.nav.cell;
      const pad = r.halfWidth + cell;
      const i0 = Math.max(0, Math.floor((minX - pad + half) / cell));
      const i1 = Math.min(this.cols - 1, Math.floor((maxX + pad + half) / cell));
      const j0 = Math.max(0, Math.floor((minZ - pad + half) / cell));
      const j1 = Math.min(this.cols - 1, Math.floor((maxZ + pad + half) / cell));
      for (let iz = j0; iz <= j1; iz++) {
        const z = this.nav.cellCenterZ(iz);
        for (let ix = i0; ix <= i1; ix++) {
          const x = this.nav.cellCenterX(ix);
          let wet = false;
          for (let i = 0; i < pts.length - 1 && !wet; i++) {
            const a = pts[i];
            const b = pts[i + 1];
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const len2 = dx * dx + dz * dz || 1;
            let t = ((x - a.x) * dx + (z - a.z) * dz) / len2;
            t = Math.max(0, Math.min(1, t));
            const px = a.x + dx * t;
            const pz = a.z + dz * t;
            const ddx = x - px;
            const ddz = z - pz;
            if (ddx * ddx + ddz * ddz <= hw2) wet = true;
          }
          if (wet) mask[iz * this.cols + ix] = 1;
        }
      }
    }
    return mask;
  }

  _lakeCenter(dam) {
    return { x: dam.x, z: dam.z - this.L.dam.lakeOffset };
  }

  _rebuildWaterMask() {
    this.waterMask.set(this.riverMask);
    const radius = this.L.lake.radius;
    for (const dam of this.dams.values()) {
      if (dam.open || dam.level < this.L.dam.minLevel) continue;
      const c = this._lakeCenter(dam);
      this._stampDisc(this.waterMask, c.x, c.z, radius, 1);
    }
  }

  _stampDisc(mask, cx, cz, radius, value) {
    const r2 = radius * radius;
    const half = this.nav.half;
    const cell = this.nav.cell;
    const i0 = Math.max(0, Math.floor((cx - radius + half) / cell));
    const i1 = Math.min(this.cols - 1, Math.floor((cx + radius + half) / cell));
    const j0 = Math.max(0, Math.floor((cz - radius + half) / cell));
    const j1 = Math.min(this.cols - 1, Math.floor((cz + radius + half) / cell));
    for (let iz = j0; iz <= j1; iz++) {
      const z = this.nav.cellCenterZ(iz);
      for (let ix = i0; ix <= i1; ix++) {
        const x = this.nav.cellCenterX(ix);
        const dx = x - cx;
        const dz = z - cz;
        if (dx * dx + dz * dz <= r2) mask[iz * this.cols + ix] = value;
      }
    }
  }

  // Rebuilds the navigation grids and re-plans everyone's route after a land change.
  refreshNav(changes = [], note = true) {
    this._rebuildWaterMask();
    this.nav.setWater(this.waterMask);
    this.nav.setBuildings(this.town.buildings);
    if (note) {
      for (const change of changes) {
        if (!change) continue;
        this.nav.noteChange(change.x, change.z, change.radius || 0);
      }
    }
    this.unitSystem?.onLandChanged?.(this.nav);
    for (const cart of this.carts) {
      cart.path = null;
      cart.repathAt = 0;
    }
    this._updateLakeVisual();
    this._syncTreeMarkers();
  }

  // ---------- New game and legacy saves ----------

  resetNewGame() {
    this.stoneUnlocked = false;
    this.dams.clear();
    this.releases = [];
    for (const cart of this.carts.slice()) this._removeCart(cart);
    this.carts = [];
    this.nextCartId = 1;
    this.cartTimers.clear();
    this.romanRoadMask.fill(0);
    this.romanRoadCells.clear();
    this.romanRoads.clear();
    this._updateRomanRoadVisual();
    this._treeClaims.clear();
    this._treeRetryAt.clear();
    this._landSnapshot = new Map();
    this._buildingSig = '';
    this._handTimer = 0;
    this._taskTimer = 0;
    for (const unit of this.unitSystem?.units || []) {
      unit.treeTask = null;
      unit.treeFellRemaining = 0;
    }
    this.nav.setRomanRoad(this.romanRoadMask);
    this.refreshNav([], false);
    // Drop any flood water that belonged to the previous game or save.
    this.weather?.syncFlood?.();
    this.nav.changes.length = 0;
  }

  restoreLegacy() {
    this.resetNewGame();
  }

  // ---------- Save and load ----------

  captureState() {
    const cartTimers = [];
    for (const [uid, seconds] of this.cartTimers) cartTimers.push({ uid, seconds });
    return {
      stoneUnlocked: Boolean(this.stoneUnlocked),
      dams: [...this.dams.values()].map((d) => ({
        uid: d.uid, open: Boolean(d.open), level: d.level, refillRemaining: d.refillRemaining,
      })),
      releases: this.releases.map((r) => ({ x: r.x, z: r.z, radius: r.radius, until: r.until })),
      carts: this.carts.map((c) => ({
        id: c.id, x: c.x, z: c.z, homeUid: c.homeUid, storeUid: c.storeUid,
        cargoType: c.cargoType, amount: c.amount, health: c.health, maxHealth: c.maxHealth,
      })),
      nextCartId: this.nextCartId,
      cartTimers,
      romanRoadCells: [...this.romanRoadCells],
      romanRoads: [...this.romanRoads.values()].map((r) => ({
        campId: r.campId, hold: r.hold, done: Boolean(r.done),
      })),
    };
  }

  validateState(state) {
    return validateLandState(state, this.settings);
  }

  applyState(state) {
    // Clear everything first.
    for (const cart of this.carts.slice()) this._removeCart(cart);
    this.carts = [];
    this.nextCartId = 1;
    this.cartTimers.clear();
    this.dams.clear();
    this.releases = [];
    this.stoneUnlocked = false;
    this.romanRoadMask.fill(0);
    this.romanRoadCells.clear();
    this.romanRoads.clear();
    this._treeClaims.clear();
    this._treeRetryAt.clear();
    this._handTimer = 3;
    this._taskTimer = 0;
    for (const unit of this.unitSystem?.units || []) {
      unit.treeTask = null;
      unit.treeFellRemaining = 0;
    }

    const s = state && typeof state === 'object' ? state : {};
    this.stoneUnlocked = Boolean(s.stoneUnlocked);
    // Dams are matched to the completed dam buildings that were just restored.
    const damBuildings = new Map();
    for (const b of this.town.buildings) {
      const def = this.settings.buildings.types[b.type];
      if (def?.landWork === 'dam' && b.completed) damBuildings.set(b.uid, b);
    }
    if (Array.isArray(s.dams)) {
      for (const d of s.dams) {
        const b = damBuildings.get(d.uid);
        if (!b) continue;
        this.dams.set(d.uid, {
          uid: d.uid,
          x: b.x,
          z: b.z,
          stone: Boolean(this.settings.buildings.types[b.type].stone),
          open: Boolean(d.open),
          level: finite(d.level) ? Math.max(0, Math.min(1, d.level)) : 1,
          refillRemaining: finite(d.refillRemaining) ? Math.max(0, d.refillRemaining) : 0,
        });
      }
    }
    for (const [uid, b] of damBuildings) {
      if (this.dams.has(uid)) continue;
      this.dams.set(uid, {
        uid, x: b.x, z: b.z, stone: Boolean(this.settings.buildings.types[b.type].stone),
        open: false, level: 1, refillRemaining: 0,
      });
    }
    if (Array.isArray(s.releases)) {
      for (const r of s.releases) {
        if (!finite(r.x) || !finite(r.z) || !finite(r.until)) continue;
        this.releases.push({
          x: r.x, z: r.z, radius: finite(r.radius) ? r.radius : this.L.dam.floodRadius, until: r.until,
        });
      }
    }
    if (Array.isArray(s.romanRoadCells)) {
      for (const idx of s.romanRoadCells) {
        if (!integer(idx) || idx < 0 || idx >= this.count) continue;
        if (this.romanRoadCells.has(idx)) continue;
        this.romanRoadCells.add(idx);
        this.romanRoadMask[idx] = 1;
      }
    }
    if (Array.isArray(s.romanRoads)) {
      for (const r of s.romanRoads) {
        if (!integer(r.campId)) continue;
        this.romanRoads.set(r.campId, {
          campId: r.campId,
          hold: finite(r.hold) ? r.hold : 0,
          path: null,
          pathIndex: 0,
          timer: 0,
          done: Boolean(r.done),
          siteName: '',
        });
      }
    }
    this.nextCartId = integer(s.nextCartId) && s.nextCartId > 0 ? s.nextCartId : 1;
    if (Array.isArray(s.carts)) {
      for (const c of s.carts) {
        const cargoType = this.settings.town.resources[c.cargoType] ? c.cargoType : 'wood';
        const cart = {
          id: integer(c.id) && c.id > 0 ? c.id : this.nextCartId++,
          x: finite(c.x) ? c.x : 0,
          z: finite(c.z) ? c.z : 12,
          homeUid: integer(c.homeUid) ? c.homeUid : 0,
          storeUid: integer(c.storeUid) ? c.storeUid : 0,
          cargoType,
          amount: finite(c.amount) ? Math.max(0, c.amount) : 0,
          health: finite(c.health) ? Math.max(0, c.health) : this.L.carts.health,
          maxHealth: finite(c.maxHealth) && c.maxHealth > 0 ? c.maxHealth : this.L.carts.health,
          path: null,
          pathIndex: 0,
          repathAt: 0,
          facing: 0,
          group: null,
        };
        if (cart.health <= 0) { this.nextCartId = Math.max(this.nextCartId, cart.id + 1); continue; }
        this.nextCartId = Math.max(this.nextCartId, cart.id + 1);
        this._createCartMesh(cart);
        this.carts.push(cart);
      }
    }
    if (Array.isArray(s.cartTimers)) {
      for (const t of s.cartTimers) {
        if (integer(t.uid) && finite(t.seconds)) this.cartTimers.set(t.uid, Math.max(0.2, t.seconds));
      }
    }
    // Pick up building completions and the saved land state together.
    this._landSnapshot = new Map();
    this._buildingSig = '';
    this._syncing = false;
    this._landSnapshot = this._landWorkSnapshot();
    this._buildingSig = [...this._landSnapshot.values()]
      .map((b) => `${b.uid}:${b.type}:${b.completed ? 1 : 0}`).join(',');
    this.nav.setRomanRoad(this.romanRoadMask);
    this.refreshNav([], false);
    // Restore any sluice or dam-breach flood water that was active when the game was saved.
    this.weather?.syncFlood?.();
    this._updateRomanRoadVisual();
    this.nav.changes.length = 0;
  }

  // ---------- Land-work buildings: completions, removals and placement ----------

  _landWorkSnapshot() {
    const snap = new Map();
    for (const b of this.town.buildings) {
      const def = this.settings.buildings.types[b.type];
      if (!def?.landWork || b.health <= 0) continue;
      snap.set(b.uid, {
        uid: b.uid, type: b.type, label: b.label, completed: Boolean(b.completed),
        x: b.x, z: b.z, width: b.width, depth: b.depth, landWork: def.landWork, stone: Boolean(def.stone),
      });
    }
    return snap;
  }

  _changeRadius(b) {
    if (b.landWork === 'dam') return this.L.dam.changeRadius;
    if (b.landWork === 'bridge') return this.L.bridge.changeRadius;
    return Math.max(b.width, b.depth) + 1.5;
  }

  _syncFromBuildings(force = false) {
    if (this._syncing) {
      this._syncAgain = true;
      return;
    }
    this._syncing = true;
    try {
      do {
        this._syncAgain = false;
        const snap = this._landWorkSnapshot();
        const sig = [...snap.values()].map((b) => `${b.uid}:${b.type}:${b.completed ? 1 : 0}`).join(',');
        if (!force && sig === this._buildingSig) break;
        this._buildingSig = sig;
        const changes = [];
        // Newly completed dams create their lake.
        for (const [uid, b] of snap) {
          if (!b.completed || b.landWork !== 'dam' || this.dams.has(uid)) continue;
          this.dams.set(uid, {
            uid, x: b.x, z: b.z, stone: b.stone, open: false, level: 1, refillRemaining: 0,
          });
          changes.push({ x: b.x, z: b.z, radius: this.L.dam.changeRadius });
          this.cb.notify?.(`${b.label} finished. A lake has formed above it.`, 'info');
        }
        // Dams that are gone (broken or removed) lose their lake. A full lake floods the land below.
        for (const [uid, d] of [...this.dams]) {
          const b = snap.get(uid);
          if (b && b.completed) continue;
          this.dams.delete(uid);
          changes.push({ x: d.x, z: d.z, radius: this.L.dam.changeRadius });
          if (d.level >= this.L.dam.breachMinLevel) {
            this._startRelease(d.x, d.z + this.L.dam.releaseOffset, true);
          }
        }
        // Bridges, ditches, mounds and roads: note the position when they complete or vanish.
        for (const [uid, old] of this._landSnapshot) {
          const now = snap.get(uid);
          if (!now) {
            if (old.completed) changes.push({ x: old.x, z: old.z, radius: this._changeRadius(old) });
          } else if (now.completed !== old.completed && now.completed && now.landWork !== 'dam') {
            changes.push({ x: now.x, z: now.z, radius: this._changeRadius(now) });
            if (now.landWork === 'bridge') this.cb.notify?.(`${now.label} finished. The river can be crossed here.`, 'info');
          }
        }
        for (const [uid, now] of snap) {
          const old = this._landSnapshot.get(uid);
          if (old) continue;
          // A new site does not change the land yet, but its outline may block a path.
          if (now.completed && now.landWork !== 'dam') {
            changes.push({ x: now.x, z: now.z, radius: this._changeRadius(now) });
          }
        }
        this._landSnapshot = snap;
        this.refreshNav(changes);
      } while (this._syncAgain);
    } finally {
      this._syncing = false;
    }
  }

  onBuildingFinished(building) {
    const def = this.settings.buildings.types[building?.type];
    if (!def?.landWork) return;
    this._syncFromBuildings();
  }

  onBuildingRemoved(building) {
    const def = this.settings.buildings.types[building?.type];
    if (!def?.landWork) return;
    this._syncFromBuildings();
  }

  onBuildingPlaced(building) {
    const def = this.settings.buildings.types[building?.type];
    if (!def?.landWork) return;
    this._syncFromBuildings();
    this.nav.noteChange(building.x, building.z, this._changeRadius({ ...building, landWork: def.landWork }));
  }

  // ---------- Placement rules ----------

  // Returns a reason string when the land forbids this placement, or null when it is fine.
  checkPlacement(typeId, block) {
    const def = this.settings.buildings.types[typeId];
    if (!def) return null;
    const L = this.L;
    const n = L.dam.splitSample;
    let water = 0;
    let total = 0;
    for (let j = 0; j < n; j++) {
      const z = block.z + ((j + 0.5) / n - 0.5) * block.depth;
      for (let i = 0; i < n; i++) {
        const x = block.x + ((i + 0.5) / n - 0.5) * block.width;
        const cell = this.nav.cellAt(x, z);
        total += 1;
        if (cell >= 0 && this.riverMask[cell] === 1) water += 1;
      }
    }
    const share = total > 0 ? water / total : 0;
    if (def.landWork === 'bridge' || def.landWork === 'dam') {
      const minWater = def.landWork === 'bridge' ? L.bridge.placeWaterMin : L.dam.placeWaterMin;
      const minDry = def.landWork === 'bridge' ? L.bridge.placeDryMin : L.dam.placeDryMin;
      if (share < minWater) {
        return def.landWork === 'bridge'
          ? 'A bridge must cross the river.'
          : 'A dam must be built across the river.';
      }
      if (1 - share < minDry) {
        return def.landWork === 'bridge'
          ? 'The bridge needs firm ground at both ends.'
          : 'The dam needs firm ground at both ends.';
      }
      return null;
    }
    if (water > 0) return 'Cannot build in the river.';
    return null;
  }

  // ---------- Helpers for other systems ----------

  isDam(building) {
    const def = this.settings.buildings.types[building?.type];
    return Boolean(def && def.landWork === 'dam');
  }

  roadAt(x, z) {
    const cell = this.nav.cellAt(x, z);
    return cell >= 0 && this.nav.roadMask[cell] === 1;
  }

  highGroundAt(x, z) {
    const pad = this.L.mound.highGroundPad;
    for (const b of this.town.buildings) {
      const def = this.settings.buildings.types[b.type];
      if (def?.landWork !== 'mound' || !b.completed || b.health <= 0) continue;
      if (Math.abs(x - b.x) <= b.width / 2 + pad && Math.abs(z - b.z) <= b.depth / 2 + pad) return true;
    }
    return false;
  }

  firebreakAt(x, z, pad = this.L.ditch.firebreakPad) {
    for (const b of this.town.buildings) {
      const def = this.settings.buildings.types[b.type];
      if (def?.landWork !== 'ditch' || !b.completed || b.health <= 0) continue;
      if (Math.abs(x - b.x) <= b.width / 2 + pad && Math.abs(z - b.z) <= b.depth / 2 + pad) return true;
    }
    return false;
  }

  fireBreakBetween(x1, z1, x2, z2) {
    const pad = this.L.ditch.firebreakPad;
    const dist = Math.hypot(x2 - x1, z2 - z1);
    const steps = Math.max(1, Math.ceil(dist / (this.L.ditch.firebreakSampleStep || 0.8)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (this.firebreakAt(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t, pad)) return true;
    }
    return false;
  }

  // Movement speed multiplier from roads, Roman roads, ditches, mounds, bridges and water.
  speedMult(unit) {
    if (!unit) return 1;
    const nav = this.nav;
    const cell = nav.cellAt(unit.x, unit.z);
    if (cell < 0) return 1;
    const L = this.L;
    let m = nav.landSlow[cell] ?? 1;
    if (nav.roadMask[cell] === 1 && nav.bridgeMask[cell] !== 1) m *= L.road.speedMult;
    if (unit.isRoman && nav.romanRoadMask[cell] === 1) m *= L.romanRoad.speedMult;
    if (nav.waterPassable(cell)) m *= L.river.slowMult;
    return m;
  }

  // Why a move order to this water cell is blocked, for the main UI message.

  // ---------- Dams: lake, sluice and releases ----------

  containsFlood() {
    for (const d of this.dams.values()) {
      if (!d.open && d.level >= this.L.dam.minLevel) return true;
    }
    return false;
  }

  hasLake() {
    return this.containsFlood();
  }

  // Flood zones created by open sluices or broken dams.
  releaseZones() {
    return this.releases;
  }

  _startRelease(x, z, breach = false) {
    const L = this.L.dam;
    const zone = {
      x, z, radius: L.floodRadius, until: this.town.time + L.floodSeconds, name: breach ? 'Dam breach' : 'Dam release',
    };
    this.releases.push(zone);
    this._applyReleaseDamage(zone);
    // Block the flooded ground for both sides and clear orders that run into it.
    this.weather?.syncFlood?.();
    this.weather?.cancelFloodedOrders?.();
    this.unitSystem?.onLandChanged?.(this.nav);
    this.cb.notify?.(
      breach ? 'The dam has broken! Water floods the land below.' : 'The sluice opens! Water floods the land below the dam.',
      'error',
    );
    this.cb.onMajorEvent?.(breach ? 'damBreach' : 'sluice');
    return zone;
  }

  _applyReleaseDamage(zone) {
    const L = this.L.dam;
    const reach2 = zone.radius * zone.radius;
    const inside = (x, z) => {
      const dx = x - zone.x;
      const dz = z - zone.z;
      return dx * dx + dz * dz <= reach2;
    };
    for (const b of this.town.buildings.slice()) {
      if (!b.completed || b.health <= 0) continue;
      const def = this.settings.buildings.types[b.type];
      if (def?.landWork === 'dam') continue;
      if (!inside(b.x, b.z)) continue;
      this.combat?.damageBuilding?.(b, L.releaseBuildingDamage, null);
    }
    for (const unit of this.unitSystem.units.slice()) {
      if (unit.dead || unit.wounded) continue;
      if (!inside(unit.x, unit.z)) continue;
      this.combat?.damageUnit?.(unit, L.releaseUnitDamage, null);
    }
    for (const cart of this.carts.slice()) {
      if (!inside(cart.x, cart.z)) continue;
      this._damageCart(cart, cart.health + 1);
    }
  }

  getDamInfo(building) {
    const L = this.L.dam;
    const d = this.dams.get(building.uid);
    const health = Math.max(0, Math.ceil(building.health ?? 0));
    const maxHealth = Math.max(1, Math.ceil(building.maxHealth ?? 1));
    if (!building.completed || !d) {
      return { open: false, canOpen: false, status: 'Not finished.', hint: '', note: '', level: 0 };
    }
    const daysLeft = d.refillRemaining / this.dayLength;
    if (d.open) {
      const status = `Sluice open · lake refilling (${Math.max(0, Math.ceil(daysLeft))}d)`;
      return {
        open: true, canOpen: false, status, level: 0,
        hint: `${health} / ${maxHealth} health · ${status}`,
        note: `${this.settings.buildings.types[building.type].note} Lake refills in ${Math.max(0, Math.ceil(daysLeft))} days.`,
      };
    }
    return {
      open: false, canOpen: true, status: 'Lake full · sluice closed', level: 1,
      hint: `${health} / ${maxHealth} health · Lake full · sluice closed`,
      note: this.settings.buildings.types[building.type].note,
    };
  }

  openSluice(damOrUid) {
    const uid = typeof damOrUid === 'number' ? damOrUid : damOrUid?.uid;
    const d = this.dams.get(uid);
    if (!d) return { ok: false, reason: 'The dam is not finished.' };
    if (d.open) return { ok: false, reason: 'The sluice is already open. The lake is refilling.' };
    const L = this.L.dam;
    if (d.level < L.minLevel) return { ok: false, reason: 'The lake is still refilling.' };
    d.open = true;
    d.level = 0;
    d.refillRemaining = (d.stone ? L.stoneRefillDays : L.refillDays) * this.dayLength;
    this._startRelease(d.x, d.z + L.releaseOffset, false);
    this.refreshNav([{ x: d.x, z: d.z, radius: L.changeRadius }]);
    this.weather?.syncFlood?.();
    this.weather?.cancelFloodedOrders?.();
    this.unitSystem?.onLandChanged?.(this.nav);
    return { ok: true };
  }

  openSluiceForTest() {
    const d = this.dams.values().next().value;
    if (!d) return { ok: false, reason: 'No finished dam yet. Build an earth dam across the river first.' };
    return this.openSluice(d.uid);
  }

  _updateDams(dt) {
    for (const d of this.dams.values()) {
      if (!d.open || d.refillRemaining <= 0) continue;
      d.refillRemaining = Math.max(0, d.refillRemaining - dt);
      if (d.refillRemaining > 0) continue;
      d.open = false;
      d.level = 1;
      this.refreshNav([{ x: d.x, z: d.z, radius: this.L.dam.changeRadius }]);
      this.cb.notify?.('The lake behind the dam has refilled.', 'info');
      this.cb.onMajorEvent?.('lakeRefilled');
    }
  }

  _updateReleases() {
    if (this.releases.length === 0) return false;
    const now = this.town.time;
    const keep = this.releases.filter((r) => r.until > now);
    if (keep.length === this.releases.length) return false;
    this.releases = keep;
    return true;
  }

  // ---------- Bridges: flood wash-away and the test button ----------

  onFloodStart() {
    if (!this.weather?.w?.flood?.washAwayBridges) return;
    const chance = this.L.bridge.washChance;
    for (const b of this.town.buildings.slice()) {
      const def = this.settings.buildings.types[b.type];
      if (def?.landWork !== 'bridge' || def.stone || !b.completed || b.health <= 0) continue;
      if (Math.random() < chance) this._washBridge(b);
    }
  }

  _washBridge(building) {
    this.cb.removeBuilding?.(building);
    this.cb.notify?.('The flood washes away the wooden bridge!', 'error');
    this.cb.onMajorEvent?.('bridgeWashed');
  }

  washBridgeForTest() {
    let target = this.town.buildings.find((b) => b.type === 'woodenBridge' && b.completed && b.health > 0);
    if (!target) target = this.town.buildings.find((b) => b.type === 'woodenBridge' && b.health > 0);
    if (!target) return { ok: false, reason: 'No wooden bridge to wash away.' };
    this._washBridge(target);
    return { ok: true };
  }

  // ---------- Test helpers ----------

  toggleStoneTest() {
    this.stoneUnlocked = !this.stoneUnlocked;
    return this.stoneUnlocked;
  }

  giveTestDirt() {
    const cap = this.town.jobCaps?.dirt ?? this.settings.town.baseStorage.dirt;
    const before = this.town.resources.dirt || 0;
    const next = Math.min(cap, before + this.L.test.dirt);
    this.town.resources.dirt = next;
    return next - before;
  }

  // ---------- Trees: marking, felling and hand gathering ----------

  nearestTree(x, z, radius = this.L.trees.markRadius) {
    const trees = this.weather?.trees;
    if (!trees) return null;
    let best = -1;
    let bestDist = radius;
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      if (!t.alive) continue;
      const d = Math.hypot(t.x - x, t.z - z);
      if (d <= bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best >= 0 ? { index: best, tree: trees[best], dist: bestDist } : null;
  }

  toggleTreeMarkAt(x, z) {
    const hit = this.nearestTree(x, z);
    if (!hit) return { ok: false, reason: 'No tree close enough to mark.' };
    const tree = hit.tree;
    tree.marked = tree.marked ? 0 : 1;
    if (!tree.marked) this._releaseClaim(hit.index);
    this._syncTreeMarkers();
    return { ok: true, marked: Boolean(tree.marked), index: hit.index };
  }

  markedTreeCount() {
    const trees = this.weather?.trees || [];
    let n = 0;
    for (const t of trees) if (t.alive && t.marked) n += 1;
    return n;
  }

  _syncTreeMarkers() {
    const mesh = this.treeMarkers;
    if (!mesh) return;
    const trees = this.weather?.trees || [];
    let count = 0;
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      if (!t.alive || !t.marked) continue;
      if (count >= mesh.instanceMatrix.count) break;
      this._dummy.position.set(t.x, t.y + this.L.trees.markLift, t.z);
      this._dummy.rotation.set(0, 0, 0);
      this._dummy.scale.set(1, 1, 1);
      this._dummy.updateMatrix();
      mesh.setMatrixAt(count, this._dummy.matrix);
      count += 1;
    }
    mesh.count = count;
    mesh.visible = count > 0;
    if (count > 0) mesh.instanceMatrix.needsUpdate = true;
  }

  _isFreeFeller(unit) {
    if (!unit || unit.dead || unit.wounded) return false;
    if (unit.team !== 'town' || unit.isKing || unit.isScout || unit.soldierType) return false;
    if (unit.inTraining || unit.returningToWork || unit.following || unit.repairer || unit.militia ||
      unit.hiding || unit.campTask || unit.firefighting || unit.treeTask != null) return false;
    return unit.employer === null;
  }

  _treeStandSpot(tree) {
    const L = this.L.trees;
    const radius = Math.max(0.5, L.fellReach - L.standRadiusPad);
    const tries = L.standTries;
    for (let k = 0; k < tries; k++) {
      const angle = (k / tries) * Math.PI * 2;
      const x = tree.x + Math.cos(angle) * radius;
      const z = tree.z + Math.sin(angle) * radius;
      if (this.nav.blockReasonAt(x, z) !== null) continue;
      if (!this.nav.isWalkableWorld(x, z, 'town')) continue;
      return { x, z };
    }
    return null;
  }

  _releaseClaim(index) {
    const unitId = this._treeClaims.get(index);
    if (unitId === undefined) return;
    this._treeClaims.delete(index);
    const unit = this.unitSystem.units.find((u) => u.id === unitId);
    if (unit && unit.treeTask === index) {
      unit.treeTask = null;
      unit.treeFellRemaining = 0;
      unit.wanderPause = null;
    }
  }

  _grantWood(amount) {
    const cap = this.town.jobCaps?.wood ?? this.settings.town.baseStorage.wood;
    const next = Math.min(cap, (this.town.resources.wood || 0) + amount);
    this.town.resources.wood = next;
    return next;
  }

  _updateTrees(dt) {
    const L = this.L.trees;
    const town = this.town;
    // A little wood can always be gathered by hand, even when every other source is gone.
    if ((town.resources.wood || 0) < L.handGatherBelow) {
      this._handTimer += dt;
      if (this._handTimer >= L.handGatherSeconds) {
        this._handTimer -= L.handGatherSeconds;
        this._grantWood(L.handGatherWood);
      }
    } else {
      this._handTimer = 0;
    }
    const trees = this.weather?.trees;
    if (!trees) return;
    const now = town.time;

    // Drop claims on trees or workers that are gone.
    for (const [index, unitId] of [...this._treeClaims]) {
      const tree = trees[index];
      const unit = this.unitSystem.units.find((u) => u.id === unitId);
      if (!tree || !tree.alive || !tree.marked || !unit || unit.dead || unit.soldierType || unit.wounded) {
        this._releaseClaim(index);
      }
    }
    for (const unit of this.unitSystem.units) {
      if (unit.treeTask == null) continue;
      const tree = trees[unit.treeTask];
      if (!tree || !tree.alive || !tree.marked) {
        if (unit.treeTask != null) {
          const old = unit.treeTask;
          unit.treeTask = null;
          unit.treeFellRemaining = 0;
          if (this._treeClaims.get(old) === unit.id) this._treeClaims.delete(old);
        }
      }
    }

    // Felling in progress and walking to the tree.
    for (const unit of this.unitSystem.units) {
      if (unit.treeTask == null) continue;
      const index = unit.treeTask;
      const tree = trees[index];
      if (!tree) continue;
      const dist = Math.hypot(tree.x - unit.x, tree.z - unit.z);
      if (dist <= L.fellReach) {
        if (unit.path || unit.goal) this.unitSystem.stopUnit(unit);
        unit.wanderPause = L.fellSeconds + L.workerRetrySeconds;
        if (!(unit.treeFellRemaining > 0)) unit.treeFellRemaining = L.fellSeconds;
        unit.treeFellRemaining -= dt;
        if (unit.treeFellRemaining <= 0) {
          this.weather.fellTree(index, now);
          this._grantWood(L.woodPerTree);
          this.unitSystem.stopUnit(unit);
          unit.treeTask = null;
          unit.treeFellRemaining = 0;
          unit.wanderPause = null;
          this._treeClaims.delete(index);
          this._syncTreeMarkers();
          this.cb.notify?.(`A tree is felled. +${L.woodPerTree} wood.`, 'info');
          this.cb.onMajorEvent?.('treeFelled');
        }
      } else if (!unit.goal && !unit.path) {
        if ((this._treeRetryAt.get(index) ?? 0) <= now) {
          const spot = this._treeStandSpot(tree);
          const ok = spot && this.unitSystem.moveToPoint(unit, spot.x, spot.z, this.nav);
          if (!ok) {
            this._treeRetryAt.set(index, now + L.workerRetrySeconds);
            this._releaseClaim(index);
          }
        }
      }
    }

    // Give marked trees to nearby free civilians now and then.
    this._taskTimer -= dt;
    if (this._taskTimer > 0) return;
    this._taskTimer = L.workerRetrySeconds;
    if (this._treeClaims.size >= L.maxFellers) return;
    const pending = [];
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      if (!t.alive || !t.marked || this._treeClaims.has(i)) continue;
      if ((this._treeRetryAt.get(i) ?? 0) > now) continue;
      pending.push(i);
    }
    if (pending.length === 0) return;
    const busy = new Set(this._treeClaims.values());
    const candidates = this.unitSystem.units.filter((u) => !busy.has(u.id) && this._isFreeFeller(u));
    for (const index of pending) {
      if (this._treeClaims.size >= L.maxFellers || candidates.length === 0) break;
      const tree = trees[index];
      let best = null;
      let bestDist = Infinity;
      for (const unit of candidates) {
        if (unit.treeTask != null) continue;
        const d = Math.hypot(unit.x - tree.x, unit.z - tree.z);
        if (d < bestDist) {
          bestDist = d;
          best = unit;
        }
      }
      if (!best) break;
      const spot = this._treeStandSpot(tree);
      if (!spot) {
        this._treeRetryAt.set(index, now + L.workerRetrySeconds);
        continue;
      }
      if (this.unitSystem.moveToPoint(best, spot.x, spot.z, this.nav)) {
        best.treeTask = index;
        best.treeFellRemaining = 0;
        best.wanderPause = null;
        this._treeClaims.set(index, best.id);
      } else {
        this._treeRetryAt.set(index, now + L.workerRetrySeconds);
      }
    }
  }

  // ---------- Town carts ----------

  _nearestWalkable(cx, cz, startRadius, maxRadius) {
    const spot = this.L.spot;
    for (let r = Math.max(0.5, startRadius); r <= maxRadius; r += spot.step) {
      for (let k = 0; k < spot.angles; k++) {
        const a = (k / spot.angles) * Math.PI * 2 + r * 0.7;
        const x = cx + Math.cos(a) * r;
        const z = cz + Math.sin(a) * r;
        if (this.nav.blockReasonAt(x, z) !== null) continue;
        if (this.nav.waterMask[this.nav.cellAt(x, z)] === 1) continue;
        if (!this.nav.isWalkableWorld(x, z, 'town')) continue;
        return { x, z };
      }
    }
    return null;
  }

  _nearestStore(x, z) {
    let best = null;
    let bestDist = Infinity;
    for (const b of this.town.buildings) {
      if (!b.completed || b.health <= 0) continue;
      if (b.type !== 'storehouse' && b.type !== 'townHall') continue;
      const d = Math.hypot(b.x - x, b.z - z);
      if (b.type === 'storehouse') {
        if (d < bestDist) {
          bestDist = d;
          best = b;
        }
      } else if (!best && d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    // Prefer a storehouse over the hall even when the hall is closer.
    const stores = this.town.buildings.filter((b) =>
      b.completed && b.health > 0 && b.type === 'storehouse');
    if (stores.length > 0) {
      stores.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
      return stores[0];
    }
    return best;
  }

  _storeSpot(store) {
    if (!store) return null;
    const pad = Math.max(store.width, store.depth) / 2 + this.L.carts.spawnPad;
    return this._nearestWalkable(store.x, store.z, pad, this.L.carts.storeSearchRadius);
  }

  _spawnCartFromProducer(building, store, cargoType) {
    const L = this.L.carts;
    const pad = Math.max(building.width, building.depth) / 2 + L.spawnPad;
    const start = this._nearestWalkable(building.x, building.z, pad, L.spawnSearchRadius);
    if (!start) return null;
    const drop = this._storeSpot(store);
    if (!drop) return null;
    const path = this.nav.findPath({ x: start.x, z: start.z }, drop);
    if (!path || path.length === 0) return null;
    const cart = {
      id: this.nextCartId++,
      x: start.x,
      z: start.z,
      homeUid: building.uid,
      storeUid: store.uid,
      cargoType,
      amount: L.cargoAmount,
      health: L.health,
      maxHealth: L.health,
      path,
      pathIndex: 0,
      repathAt: 0,
      facing: 0,
      group: null,
    };
    this._createCartMesh(cart);
    this.carts.push(cart);
    return cart;
  }

  _cartPath(cart) {
    let store = this.town.buildings.find((b) => b.uid === cart.storeUid && b.completed && b.health > 0);
    if (!store) {
      store = this._nearestStore(cart.x, cart.z);
      if (!store) return null;
      cart.storeUid = store.uid;
    }
    const drop = this._storeSpot(store);
    if (!drop) return null;
    const path = this.nav.findPath({ x: cart.x, z: cart.z }, drop);
    return path && path.length > 0 ? path : null;
  }

  _cartSpeed(cart) {
    const L = this.L;
    const cell = this.nav.cellAt(cart.x, cart.z);
    const wm = this.weather?.cartMoveMult?.() ?? 1;
    const onRoad = cell >= 0 && this.nav.roadMask[cell] === 1 && this.nav.bridgeMask[cell] !== 1;
    let mult = onRoad ? Math.max(wm, L.road.weatherFloor) : wm;
    if (onRoad) mult *= L.road.cartSpeedMult;
    else if (cell >= 0) mult *= this.nav.landSlow[cell] ?? 1;
    return L.carts.speed * mult;
  }

  _deliverCart(cart) {
    const store = this.town.buildings.find((b) => b.uid === cart.storeUid && b.completed && b.health > 0);
    const cargoType = cart.cargoType;
    const cap = this.town.jobCaps?.[cargoType] ?? this.settings.town.baseStorage[cargoType] ?? 9999;
    const before = this.town.resources[cargoType] || 0;
    const after = Math.min(cap, before + cart.amount);
    this.town.resources[cargoType] = after;
    const delivered = Math.round(after - before);
    if (delivered > 0) {
      this.cb.notify?.(`A cart brought ${delivered} ${cargoType} to the ${store ? store.label.toLowerCase() : 'store'}.`, 'info');
    }
    this._removeCart(cart);
    this.cb.onMajorEvent?.('cartDelivered');
  }

  _updateCarts(dt) {
    const L = this.L;
    const now = this.town.time;
    // Producer timers: a far site sends a cart now and then.
    const cartsAtHome = new Map();
    for (const cart of this.carts) cartsAtHome.set(cart.homeUid, (cartsAtHome.get(cart.homeUid) || 0) + 1);
    const activeHomes = new Set();
    for (const b of this.town.buildings) {
      if (!b.completed || b.health <= 0 || b.destroyed) continue;
      const cargoType = L.carts.cargoByBuilding[b.type];
      if (!cargoType) continue;
      const store = this._nearestStore(b.x, b.z);
      if (!store || store.uid === b.uid) continue;
      const dist = Math.hypot(b.x - store.x, b.z - store.z);
      if (dist < L.carts.minDistance) continue;
      activeHomes.add(b.uid);
      let timer = this.cartTimers.has(b.uid) ? this.cartTimers.get(b.uid) : L.carts.startDelaySeconds;
      timer -= dt;
      if (timer <= 0) {
        const tooMany = this.carts.length >= L.carts.maxCarts;
        const already = (cartsAtHome.get(b.uid) || 0) >= 1;
        if (tooMany || already) {
          timer = L.carts.pathRetrySeconds;
        } else {
          const cart = this._spawnCartFromProducer(b, store, cargoType);
          if (cart) {
            cartsAtHome.set(b.uid, (cartsAtHome.get(b.uid) || 0) + 1);
            timer = L.carts.everySeconds;
          } else {
            timer = L.carts.pathRetrySeconds;
          }
        }
      }
      this.cartTimers.set(b.uid, timer);
    }
    for (const uid of [...this.cartTimers.keys()]) {
      if (!activeHomes.has(uid)) this.cartTimers.delete(uid);
    }

    // Move carts along their paths.
    for (const cart of this.carts.slice()) {
      if (!cart.path || cart.pathIndex >= cart.path.length) {
        if (now < cart.repathAt) continue;
        cart.path = this._cartPath(cart);
        cart.pathIndex = 0;
        cart.repathAt = now + L.carts.pathRetrySeconds;
        if (!cart.path) continue;
      }
      const waypoint = cart.path[cart.pathIndex];
      const isLast = cart.pathIndex === cart.path.length - 1;
      const dx = waypoint.x - cart.x;
      const dz = waypoint.z - cart.z;
      const dist = Math.hypot(dx, dz);
      const stop = isLast ? L.carts.arriveRadius : L.carts.waypointRadius;
      if (dist <= stop) {
        if (isLast) {
          this._deliverCart(cart);
          continue;
        }
        cart.pathIndex += 1;
      } else {
        const step = Math.min(this._cartSpeed(cart) * dt, dist);
        cart.x += (dx / dist) * step;
        cart.z += (dz / dist) * step;
        cart.facing = Math.atan2(dx, dz);
      }
      this._syncCartMesh(cart);
    }
  }

  cartById(id) {
    return this.carts.find((c) => c.id === id) || null;
  }

  nearestCart(x, z, radius) {
    let best = null;
    let bestDist = radius;
    for (const cart of this.carts) {
      const d = Math.hypot(cart.x - x, cart.z - z);
      if (d <= bestDist) {
        bestDist = d;
        best = cart;
      }
    }
    return best;
  }

  _damageCart(cart, amount) {
    if (!cart) return false;
    cart.health = Math.max(0, cart.health - Math.max(0, amount));
    if (cart.health > 0) return false;
    this._removeCart(cart);
    this.cb.notify?.('Roman soldiers destroyed a town cart! Its cargo is lost.', 'error');
    this.cb.onMajorEvent?.('cartLost');
    return true;
  }

  _createCartMesh(cart) {
    const L = this.L.carts;
    if (!this._cartGeo) {
      this._cartGeo = {
        body: new THREE.BoxGeometry(L.bodySize[0], L.bodySize[1], L.bodySize[2]),
        wheel: new THREE.BoxGeometry(L.wheelSize[0], L.wheelSize[1], L.wheelSize[2]),
        cargo: new THREE.BoxGeometry(L.cargoSize[0], L.cargoSize[1], L.cargoSize[2]),
      };
      this._cartMat = {
        body: new THREE.MeshStandardMaterial({ color: L.bodyColor, roughness: 0.95, metalness: 0 }),
        wheel: new THREE.MeshStandardMaterial({ color: L.wheelColor, roughness: 0.95, metalness: 0 }),
        cargo: {},
      };
    }
    const group = new THREE.Group();
    group.name = 'town-cart';
    const body = new THREE.Mesh(this._cartGeo.body, this._cartMat.body);
    body.position.y = L.bodyY;
    body.castShadow = true;
    group.add(body);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const wheel = new THREE.Mesh(this._cartGeo.wheel, this._cartMat.wheel);
        wheel.position.set(sx * L.wheelX, L.wheelY, sz * L.wheelZ);
        wheel.castShadow = true;
        group.add(wheel);
      }
    }
    let mat = this._cartMat.cargo[cart.cargoType];
    if (!mat) {
      const color = L.cargoColors[cart.cargoType] ?? L.bodyColor;
      mat = new THREE.MeshStandardMaterial({ color, roughness: 0.95, metalness: 0 });
      this._cartMat.cargo[cart.cargoType] = mat;
    }
    const cargo = new THREE.Mesh(this._cartGeo.cargo, mat);
    cargo.position.y = L.cargoY;
    cargo.castShadow = true;
    group.add(cargo);
    cart.group = group;
    this.scene.add(group);
    this._syncCartMesh(cart);
  }

  _syncCartMesh(cart) {
    if (!cart.group) return;
    cart.group.position.set(cart.x, this.terrain.heightAt(cart.x, cart.z) + this.L.carts.groundLift, cart.z);
    cart.group.rotation.y = cart.facing || 0;
  }

  _removeCart(cart) {
    const i = this.carts.indexOf(cart);
    if (i >= 0) this.carts.splice(i, 1);
    if (cart.group && cart.group.parent) cart.group.parent.remove(cart.group);
    cart.group = null;
  }

  // ---------- Roman roads ----------

  _updateRomanRoads(dt) {
    if (!this.camps) return;
    const R = this.L.romanRoad;
    const dayFrac = dt / this.dayLength;
    const townHall = this.town.buildings.find((b) => b.type === 'townHall' && b.completed) ||
      this.town.buildings.find((b) => b.type === 'townHall');
    for (const camp of this.camps.camps) {
      const eligible = !camp.destroyed && !camp.burning && camp.alarmAt === null &&
        camp.stage >= R.fromStage && camp.roads >= R.minCampRoads;
      if (!eligible) {
        this.romanRoads.delete(camp.id);
        continue;
      }
      let entry = this.romanRoads.get(camp.id);
      if (!entry) {
        entry = {
          campId: camp.id, hold: 0, path: null, pathIndex: 0, timer: 0, done: false, siteName: camp.siteName,
        };
        this.romanRoads.set(camp.id, entry);
      }
      if (entry.done) continue;
      entry.hold += dayFrac;
      if (entry.hold < R.holdDays) continue;
      if (!entry.path) {
        const target = townHall ? { x: townHall.x, z: townHall.z } : { x: 0, z: 12 };
        const goal = this._nearestWalkable(target.x, target.z, R.reachRadius, R.searchRadius);
        const start = this._nearestWalkable(camp.x, camp.z, R.startRadius, R.searchRadius);
        if (!goal || !start) continue;
        let path = this.nav.findPath(start, goal);
        if ((!path || path.length === 0) && townHall) {
          // No town-style route (for example a camp across the river with no bridge):
          // follow the Roman flow field toward the hall instead and lay the road along it.
          const c = this.combat?.c?.romans;
          const flow = new RomanFlowField(this.nav, c?.flowDefenseCost ?? 18, c?.flowGateCost ?? 8);
          flow.goalX = townHall.x;
          flow.goalZ = townHall.z;
          const seeds = this.combat?._buildingSeeds ? this.combat._buildingSeeds(townHall) : [];
          flow.build(seeds);
          if (flow.query(start.x, start.z)) {
            const trace = [{ x: start.x, z: start.z }];
            let px = start.x;
            let pz = start.z;
            for (let k = 0; k < R.maxLength && k < 600; k++) {
              const q = flow.query(px, pz);
              if (!q) break;
              px += q.x * R.traceStep;
              pz += q.z * R.traceStep;
              trace.push({ x: px, z: pz });
              if (Math.hypot(px - target.x, pz - target.z) <= R.reachRadius) break;
            }
            if (trace.length > 2) path = trace;
          }
        }
        if (!path || path.length === 0) continue;
        entry.path = path;
        entry.pathIndex = 0;
        entry.timer = 0;
        while (entry.pathIndex < entry.path.length - 1) {
          const p = entry.path[entry.pathIndex];
          const cell = this.nav.cellAt(p.x, p.z);
          if (cell < 0 || !this.romanRoadCells.has(cell)) break;
          entry.pathIndex += 1;
        }
      }
      entry.timer -= dt;
      if (entry.timer > 0) continue;
      entry.timer = R.cellEverySeconds;
      let added = false;
      let last = null;
      for (let k = 0; k < R.cellsPerStep && entry.pathIndex < entry.path.length && this.romanRoadCells.size < R.maxCells; k++) {
        const p = entry.path[entry.pathIndex++];
        last = p;
        const half = R.width * 0.5;
        const px0 = Math.floor((p.x - half + this.nav.half) / this.nav.cell);
        const px1 = Math.floor((p.x + half + this.nav.half) / this.nav.cell);
        const pz0 = Math.floor((p.z - half + this.nav.half) / this.nav.cell);
        const pz1 = Math.floor((p.z + half + this.nav.half) / this.nav.cell);
        for (let iz = pz0; iz <= pz1; iz++) {
          for (let ix = px0; ix <= px1; ix++) {
            if (ix < 0 || iz < 0 || ix >= this.cols || iz >= this.cols) continue;
            const idx = iz * this.cols + ix;
            if (this.romanRoadCells.has(idx)) continue;
            this.romanRoadCells.add(idx);
            this.romanRoadMask[idx] = 1;
            added = true;
          }
        }
      }
      if (added) {
        this.nav.setRomanRoad(this.romanRoadMask);
        if (last) this.nav.noteChange(last.x, last.z, R.width + 2);
        this._updateRomanRoadVisual();
      }
      if (entry.pathIndex >= entry.path.length) {
        entry.done = true;
        this.cb.notify?.(`The Romans have built a road from the ${camp.siteName} camp toward the town.`, 'error');
        this.cb.onMajorEvent?.('romanRoad');
      }
    }
  }

  // ---------- Visuals ----------

  // One river ribbon draped over the terrain (Update 13A: one per river of the active map).
  // Update 13A: rounds the river corners (Chaikin) so the ribbon never folds over itself.
  _smoothRiver(raw, iterations = 3) {
    // Drop repeated points first so Chaikin corners do not collapse.
    const pts = [];
    for (const p of raw) {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.z - last.z) > 0.05) pts.push(p);
    }
    if (pts.length < 3) return pts;
    let cur = pts;
    for (let it = 0; it < iterations; it++) {
      const next = [cur[0]];
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i];
        const b = cur[i + 1];
        next.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 });
        next.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
      }
      next.push(cur[cur.length - 1]);
      cur = next;
    }
    return cur;
  }

  _buildRiverRibbon(r, mat) {
    const raw = r.points || [];
    if (raw.length < 2) return null;
    const pts = this._smoothRiver(raw, 3);
    const segs = this.L.river.ribbonSegmentsPerSpan;
    const lift = this.L.river.lift;
    const hw = r.halfWidth;
    // Resample the smoothed curve at even spacing (about a third of the river width). Even spacing
    // keeps the swept ribbon from twisting or leaving gaps at bends.
    const step = Math.max(0.35, hw * 0.35);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    }
    const total = cum[cum.length - 1];
    if (total < 0.01) return null;
    const count = Math.max(segs, Math.ceil(total / step));
    const samples = [];
    let seg = 0;
    for (let k = 0; k <= count; k++) {
      const d = (k / count) * total;
      while (seg < pts.length - 2 && cum[seg + 1] < d) seg++;
      const span = Math.max(1e-6, cum[seg + 1] - cum[seg]);
      const t = Math.max(0, Math.min(1, (d - cum[seg]) / span));
      const a = pts[seg];
      const b = pts[seg + 1];
      samples.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
    const positions = [];
    const indices = [];
    for (let i = 0; i < samples.length; i++) {
      const prev = samples[Math.max(0, i - 1)];
      const next = samples[Math.min(samples.length - 1, i + 1)];
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const nx = -tz;
      const nz = tx;
      const a = samples[i];
      const lx = a.x - nx * hw;
      const lz = a.z - nz * hw;
      const rx = a.x + nx * hw;
      const rz = a.z + nz * hw;
      positions.push(lx, this.terrain.heightAt(lx, lz) + lift, lz);
      positions.push(rx, this.terrain.heightAt(rx, rz) + lift, rz);
      if (i < samples.length - 1) {
        const o = i * 2;
        indices.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
      }
    }
    const riverGeo = new THREE.BufferGeometry();
    riverGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    riverGeo.setIndex(indices);
    riverGeo.computeVertexNormals();
    const mesh = new THREE.Mesh(riverGeo, mat);
    mesh.name = 'river';
    mesh.renderOrder = 2;
    return mesh;
  }

  _buildVisuals() {
    const r = this.L.river;
    const riverMat = new THREE.MeshStandardMaterial({
      color: r.color, roughness: 0.35, metalness: 0, transparent: true, opacity: r.opacity,
      side: THREE.DoubleSide, depthWrite: false,
    });
    this.riverMeshes = [];
    for (const river of this.settings.map.rivers || []) {
      const mesh = this._buildRiverRibbon(river, riverMat);
      if (mesh) {
        this.riverMeshes.push(mesh);
        this.scene.add(mesh);
      }
    }
    this.riverMesh = this.riverMeshes[0] || null;

    // Lake disc, draped over the terrain when a dam holds water.
    const lake = this.L.lake;
    const lakeGeo = new THREE.CircleGeometry(lake.radius, lake.segments);
    lakeGeo.rotateX(-Math.PI / 2);
    this._lakeBase = new Float32Array(lakeGeo.attributes.position.array);
    const lakeMat = new THREE.MeshStandardMaterial({
      color: lake.color, roughness: 0.3, metalness: 0, transparent: true, opacity: lake.opacity,
      side: THREE.DoubleSide, depthWrite: false,
    });
    this.lakeMesh = new THREE.Mesh(lakeGeo, lakeMat);
    this.lakeMesh.name = 'dam-lake';
    this.lakeMesh.renderOrder = 2;
    this.lakeMesh.visible = false;
    this.scene.add(this.lakeMesh);

    // Marked-tree rings.
    const t = this.L.trees;
    const ringGeo = new THREE.RingGeometry(t.markRingInner, t.markRingOuter, 16);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: t.markColor, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false,
    });
    const maxTrees = Math.max(1, this.weather?.trees?.length || this.settings.trees.count);
    this.treeMarkers = new THREE.InstancedMesh(ringGeo, ringMat, maxTrees);
    this.treeMarkers.name = 'tree-marks';
    this.treeMarkers.count = 0;
    this.treeMarkers.visible = false;
    this.treeMarkers.frustumCulled = false;
    this.treeMarkers.renderOrder = 3;
    this.scene.add(this.treeMarkers);

    // Roman road strips.
    const R = this.L.romanRoad;
    const roadGeo = new THREE.BoxGeometry(R.width, R.height, R.depth);
    const roadMat = new THREE.MeshStandardMaterial({ color: R.color, roughness: 0.95, metalness: 0 });
    this.romanRoadMesh = new THREE.InstancedMesh(roadGeo, roadMat, R.maxCells);
    this.romanRoadMesh.name = 'roman-roads';
    this.romanRoadMesh.count = 0;
    this.romanRoadMesh.frustumCulled = false;
    this.romanRoadMesh.receiveShadow = true;
    this.scene.add(this.romanRoadMesh);
  }

  _updateLakeVisual() {
    let dam = null;
    const minLevel = this.L.dam.minLevel;
    for (const d of this.dams.values()) {
      if (!d.open && d.level >= minLevel) {
        dam = d;
        break;
      }
    }
    if (!dam) {
      this.lakeMesh.visible = false;
      return;
    }
    const c = this._lakeCenter(dam);
    const pos = this.lakeMesh.geometry.attributes.position;
    const base = this._lakeBase;
    for (let i = 0; i < pos.count; i++) {
      const bx = base[i * 3];
      const bz = base[i * 3 + 2];
      pos.setY(i, this.terrain.heightAt(c.x + bx, c.z + bz) + this.L.lake.lift);
    }
    pos.needsUpdate = true;
    this.lakeMesh.geometry.computeVertexNormals();
    this.lakeMesh.position.set(c.x, 0, c.z);
    this.lakeMesh.visible = true;
  }

  _updateRomanRoadVisual() {
    const mesh = this.romanRoadMesh;
    if (!mesh) return;
    const R = this.L.romanRoad;
    let n = 0;
    for (const idx of this.romanRoadCells) {
      if (n >= R.maxCells) break;
      const ix = idx % this.cols;
      const iz = (idx / this.cols) | 0;
      const x = this.nav.cellCenterX(ix);
      const z = this.nav.cellCenterZ(iz);
      this._dummy.position.set(x, this.terrain.heightAt(x, z) + R.lift, z);
      this._dummy.rotation.set(0, 0, 0);
      this._dummy.scale.set(1, 1, 1);
      this._dummy.updateMatrix();
      mesh.setMatrixAt(n, this._dummy.matrix);
      n += 1;
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n > 0) mesh.instanceMatrix.needsUpdate = true;
  }

  // ---------- Frame update ----------

  update(dt) {
    if (!this.town || !this.weather) return;
    this._syncFromBuildings();
    if (this._updateReleases()) {
      this.weather.syncFlood?.();
      this.weather.cancelFloodedOrders?.();
      this.unitSystem?.onLandChanged?.(this.nav);
    }
    this._updateDams(dt);
    this._updateCarts(dt);
    this._updateTrees(dt);
    this._updateRomanRoads(dt);
    this._markerTimer -= dt;
    if (this._markerTimer <= 0) {
      this._markerTimer = this.L.markerRefreshSeconds;
      this._syncTreeMarkers();
    }
  }
}
