import * as THREE from '../vendor/three.module.min.js';

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

const KINDS = ['clear', 'rain', 'fog', 'snow', 'drought', 'flood', 'wildfire'];

// Update 8: seasons, weather, floods, wildfire, snow tracks, trees and the simple weather looks.
// Every number lives in SETTINGS.seasons, SETTINGS.weather and SETTINGS.trees.
export class WeatherSystem {
  constructor({ scene, terrain, nav, settings, notify, onMajorEvent }) {
    this.scene = scene;
    this.terrain = terrain;
    this.nav = nav;
    this.settings = settings;
    this.cb = {
      notify: notify || (() => {}),
      onMajorEvent: onMajorEvent || (() => {}),
    };
    this.se = settings.seasons;
    this.w = settings.weather;
    this.looks = settings.weather.looks;
    this.dayLength = settings.town.dayLengthSeconds;
    this.seasonSeconds = this.se.daysEach * this.dayLength;

    // Other systems, set by attach() once they exist.
    this.town = null;
    this.combat = null;
    this.camps = null;
    this.scouting = null;
    this.unitSystem = null;
    this.lights = null;
    this.camera = null;
    // Update 10: the land system handles firebreaks, flood wash-away and dam lakes.
    this.land = null;

    this._tmpA = new THREE.Color();
    this._tmpB = new THREE.Color();
    this._dummy = new THREE.Object3D();
    this._groundColor = new THREE.Color(this.se.groundColors.spring);
    this._treeColor = new THREE.Color(this.se.treeColors.spring);
    this._visualInit = false;

    this._buildTrees();
    this._buildVisuals();
    this.resetState();
    this.nav.setFlood?.(this.w.flood.zones, false);
  }

  attach({ town, combat, camps, scouting, unitSystem, lights, camera, fog }) {
    this.town = town;
    this.combat = combat;
    this.camps = camps;
    this.scouting = scouting;
    this.unitSystem = unitSystem;
    this.lights = lights;
    this.camera = camera;
    this.fogLayer = fog;
  }

  // ---------- Seasons ----------

  seasonIndex() {
    const n = this.se.order.length;
    return ((Math.floor(this.clock / this.seasonSeconds) % n) + n) % n;
  }

  seasonId() {
    return this.se.order[this.seasonIndex()];
  }

  seasonLabel() {
    return this.se.labels[this.seasonId()] || this.seasonId();
  }

  year() {
    return Math.floor(this.clock / (this.seasonSeconds * this.se.order.length)) + 1;
  }

  seasonDay() {
    return 1 + Math.floor((this.clock % this.seasonSeconds) / this.dayLength);
  }

  // ---------- Effects for the other systems ----------

  sightMult() {
    return this.current === 'fog' ? this.w.fog.sightMult : 1;
  }

  detectMult() {
    return this.current === 'fog' ? this.w.fog.detectMult : 1;
  }

  moveMult(unit) {
    if (this.current === 'rain') {
      return unit && unit.cavalry ? this.w.rain.cavalryMoveMult : this.w.rain.moveMult;
    }
    if (this.current === 'snow') return this.w.snow.moveMult;
    if (this.current === 'flood') return this.w.rain.moveMult;
    return 1;
  }

  cartMoveMult() {
    if (this.current === 'rain') return this.w.rain.cartMoveMult;
    if (this.current === 'snow') return this.w.snow.moveMult;
    if (this.current === 'flood') return this.w.rain.moveMult;
    return 1;
  }

  rangedMult() {
    return this.current === 'rain' ? this.w.rain.rangedMult : 1;
  }

  fireIgniteMult() {
    if (this.current === 'rain') return this.w.rain.fireIgniteMult;
    if (this.current === 'flood') return this.w.rain.fireIgniteMult * 1.5;
    if (this.current === 'drought' || this.current === 'wildfire') return this.w.drought.fireRiskMult;
    return 1;
  }

  fireBurnDpsMult() {
    if (this.current === 'rain' || this.current === 'flood') return this.w.rain.fireBurnDpsMult;
    if (this.current === 'drought' || this.current === 'wildfire') return 1.25;
    return 1;
  }

  fireBurnDrainMult() {
    return this.current === 'rain' || this.current === 'flood' ? this.w.rain.fireBurnDrainMult : 1;
  }

  cropMult() {
    const base = this.se.cropMult[this.seasonId()] ?? 1;
    let weatherMult = 1;
    if (this.current === 'rain') weatherMult = this.w.rain.cropMult;
    else if (this.current === 'drought') weatherMult = this.w.drought.cropMult;
    else if (this.current === 'flood') weatherMult = this.w.flood.cropMult;
    return base * weatherMult;
  }

  herdMult() {
    const base = this.se.herdMult?.[this.seasonId()] ?? 1;
    return this.current === 'drought' ? base * 0.8 : base;
  }

  forageMult() {
    return this.seasonId() === 'winter' ? this.se.winterForageMult : 1;
  }

  waterMult() {
    if (this.current === 'rain') return this.w.rain.waterMult;
    if (this.current === 'flood') return this.w.flood.waterMult;
    if (this.current === 'drought') {
      // Update 10: a lake behind a dam keeps wells and crops going through a drought.
      if (this.land?.hasLake?.()) return this.w.drought.lakeWaterMult ?? this.w.drought.waterMult;
      return this.w.drought.waterMult;
    }
    return 1;
  }

  romanGapMult() {
    return this.se.roman[this.seasonId()].gapMult;
  }

  romanGrowthMult() {
    return this.se.roman[this.seasonId()].growthMult;
  }

  angerCoolMult() {
    return this.se.roman[this.seasonId()].angerCoolMult;
  }

  romanStrengthMult() {
    return this.se.roman[this.seasonId()].strengthMult;
  }

  firewoodUseMult() {
    return this.current === 'snow' ? this.w.snow.firewoodMult : 1;
  }

  isFlammable(type) {
    return Boolean(this.w.wildfire.flammable[type]);
  }

  inFloodZone(x, z) {
    if (this.floodActive) {
      for (const zone of this.w.flood.zones) {
        const dx = x - zone.x;
        const dz = z - zone.z;
        if (dx * dx + dz * dz <= zone.radius * zone.radius) return true;
      }
    }
    const releases = this.land?.releaseZones?.() || [];
    for (const zone of releases) {
      const dx = x - zone.x;
      const dz = z - zone.z;
      if (dx * dx + dz * dz <= zone.radius * zone.radius) return true;
    }
    return false;
  }

  floodBlocksAt(x, z) {
    return (this.floodActive || (this.land?.releaseZones?.().length || 0) > 0) && this.inFloodZone(x, z);
  }

  // ---------- State reset, save and load ----------

  resetState() {
    this.clock = 0;
    this.current = 'clear';
    this.currentUntil = 0;
    this.pending = null;
    this.nextRollAt = this.w.firstChangeDays * this.dayLength;
    this.rainDays = 0;
    this.windAngle = 0.7;
    this.cells = [];
    this.nextCellId = 1;
    this.tracks = [];
    this.trackTimer = 0;
    this._tracksDirty = true;
    this.snowEndedAt = null;
    // First possible morning mist is on day 2, so a new game always opens clear.
    this.morningFogNextAt = this.dayLength;
    this._lastMorningRollDay = -1;
    this._ffThink = 0;
    this.spreadTimer = 0;
    this._lastIgniteNotifyAt = -Infinity;
    this.floodActive = false;
    this.burnedTrees = new Set();
    if (this.trees) {
      for (let i = 0; i < this.trees.length; i++) {
        const tree = this.trees[i];
        tree.alive = 1;
        tree.marked = 0;
        tree.felled = 0;
        tree.regrowAt = null;
        tree.growth = 1;
        this._refreshTree(i);
      }
    }
    if (this.unitSystem) {
      for (const unit of this.unitSystem.units) {
        unit.firefighting = false;
        unit.fireTarget = null;
        unit.fireMoveAt = 0;
      }
    }
  }

  resetNewGame() {
    this.resetState();
    this._syncFloodNav();
    if (this.camps) for (const camp of this.camps.camps) for (const cart of camp.carts || []) {
      cart._trackX = cart.x;
      cart._trackZ = cart.z;
    }
  }

  // Old saves have no weather. The season follows the town clock and the weather starts clear.
  restoreLegacy(townTime) {
    this.resetState();
    this.clock = finite(townTime) && townTime >= 0 ? townTime : 0;
    this.nextRollAt = this.clock + this.w.firstChangeDays * this.dayLength;
    this._syncFloodNav();
  }

  captureState() {
    return {
      clock: this.clock,
      current: this.current,
      currentUntil: this.currentUntil,
      pending: this.pending ? { type: this.pending.type, at: this.pending.at } : null,
      nextRollAt: this.nextRollAt,
      rainDays: this.rainDays,
      windAngle: this.windAngle,
      snowEndedAt: this.snowEndedAt,
      morningFogNextAt: this.morningFogNextAt,
      cells: this.cells.map((c) => ({ x: c.x, z: c.z, heat: c.heat, age: c.age })),
      burnedTrees: [...this.burnedTrees].slice(0, 4000),
      tracks: this.tracks.map((t) => ({ x: t.x, z: t.z, a: t.a, at: t.at })),
      // Update 10: marked and felled trees and regrowth timers (optional for older saves).
      trees: this.trees.map((t, i) => ((t.alive && !t.marked && !t.felled)
        ? null
        : {
          i,
          alive: t.alive ? 1 : 0,
          marked: t.marked ? 1 : 0,
          felled: t.felled ? 1 : 0,
          regrowAt: finite(t.regrowAt) ? t.regrowAt : null,
          growth: finite(t.growth) ? t.growth : 1,
        })).filter(Boolean),
    };
  }

  applyState(state) {
    this.resetState();
    if (!state || typeof state !== 'object') {
      this._syncFloodNav();
      return;
    }
    this.clock = finite(state.clock) && state.clock >= 0 ? state.clock : 0;
    this.current = KINDS.includes(state.current) ? state.current : 'clear';
    this.currentUntil = finite(state.currentUntil) && state.currentUntil >= 0 ? state.currentUntil : 0;
    this.pending = state.pending && KINDS.includes(state.pending.type) && state.pending.type !== 'clear' &&
      finite(state.pending.at)
      ? { type: state.pending.type, at: state.pending.at }
      : null;
    this.nextRollAt = finite(state.nextRollAt) && state.nextRollAt >= 0
      ? state.nextRollAt
      : this.clock + this.w.firstChangeDays * this.dayLength;
    this.rainDays = finite(state.rainDays) && state.rainDays >= 0 ? state.rainDays : 0;
    this.windAngle = finite(state.windAngle) ? state.windAngle : 0.7;
    this.snowEndedAt = finite(state.snowEndedAt) ? state.snowEndedAt : null;
    this.morningFogNextAt = finite(state.morningFogNextAt) ? state.morningFogNextAt : this.dayLength;
    this.cells = [];
    if (Array.isArray(state.cells)) {
      for (const c of state.cells.slice(0, 200)) {
        if (!finite(c?.x) || !finite(c?.z) || !finite(c?.heat) || c.heat <= 0) continue;
        this.cells.push({
          id: this.nextCellId++,
          x: c.x,
          z: c.z,
          heat: Math.min(c.heat, 120),
          age: finite(c.age) ? Math.max(0, c.age) : 0,
          damageTimer: 0,
        });
      }
    }
    const burnt = Array.isArray(state.burnedTrees) ? state.burnedTrees : [];
    this.burnedTrees = new Set(burnt.filter((i) => Number.isInteger(i) && i >= 0 && i < this.trees.length));
    const treeCfg = this.settings.land.trees;
    const burntRegrow = (treeCfg.burntRegrowDays || 8) * this.dayLength;
    const savedTrees = new Map();
    if (Array.isArray(state.trees)) {
      for (const entry of state.trees) {
        if (!entry || typeof entry !== 'object') continue;
        if (!Number.isInteger(entry.i) || entry.i < 0 || entry.i >= this.trees.length) continue;
        savedTrees.set(entry.i, entry);
      }
    }
    for (let i = 0; i < this.trees.length; i++) {
      const t = this.trees[i];
      const saved = savedTrees.get(i);
      if (saved) {
        t.alive = saved.alive ? 1 : 0;
        t.marked = saved.marked ? 1 : 0;
        t.felled = saved.felled ? 1 : 0;
        t.growth = finite(saved.growth) ? Math.max(0.1, Math.min(1, saved.growth)) : (t.alive ? 1 : 0);
        t.regrowAt = finite(saved.regrowAt)
          ? saved.regrowAt
          : (t.alive ? null : this.clock + burntRegrow);
        if (t.alive) {
          t.felled = 0;
          t.regrowAt = null;
        }
      } else {
        t.alive = this.burnedTrees.has(i) ? 0 : 1;
        t.marked = 0;
        t.felled = 0;
        t.growth = t.alive ? 1 : 0;
        t.regrowAt = t.alive ? null : this.clock + burntRegrow;
      }
      this._refreshTree(i);
    }
    this.tracks = [];
    if (Array.isArray(state.tracks)) {
      for (const t of state.tracks.slice(-this.looks.maxTracks)) {
        if (!finite(t?.x) || !finite(t?.z)) continue;
        this.tracks.push({ x: t.x, z: t.z, a: finite(t.a) ? t.a : 0, at: finite(t.at) ? t.at : this.clock });
      }
    }
    this._tracksDirty = true;
    this.spreadTimer = this.w.wildfire.spreadDelaySeconds;
    this._syncFloodNav();
  }

  // ---------- Test buttons ----------

  // Moves straight on to the next season, day 1.
  nextSeason() {
    const next = (Math.floor(this.clock / this.seasonSeconds) + 1) * this.seasonSeconds;
    this.clock = next;
    this._lastMorningRollDay = -1;
    this.morningFogNextAt = 0;
    // Leave behind any weather that belongs to the old season.
    this.pending = null;
    if (this.current !== 'clear') {
      const prev = this.current;
      if (prev === 'flood') this._setFlood(false);
      if (prev === 'snow') this.snowEndedAt = this.clock;
      for (const c of this.cells) c.heat = Math.min(c.heat, 0.8);
      this.current = 'clear';
      this.currentUntil = 0;
      this.rainDays = 0;
    }
    this.nextRollAt = this.clock + 0.5 * this.dayLength;
    this.cb.onMajorEvent?.('season');
    return this.seasonId();
  }

  // Test buttons: starts a weather type now, or clears the weather.
  setWeather(type) {
    if (!KINDS.includes(type)) return false;
    this.pending = null;
    if (type === 'clear') {
      if (this.current !== 'clear') this._endWeather();
      this.pending = null;
      this.rainDays = 0;
      for (const c of this.cells) c.heat = Math.min(c.heat, 0.6);
      this.nextRollAt = this.clock + this.w.clearMinDays * this.dayLength;
      return true;
    }
    this._beginWeather(type);
    return true;
  }

  // ---------- Weather state machine ----------

  _durationDays(type) {
    const cfg = this.w[type];
    if (type === 'clear' || !cfg) {
      return this.w.clearMinDays + Math.random() * (this.w.clearMaxDays - this.w.clearMinDays);
    }
    return cfg.minDays + Math.random() * (cfg.maxDays - cfg.minDays);
  }

  _weighted(table) {
    let total = 0;
    for (const value of Object.values(table)) total += Math.max(0, value);
    if (total <= 0) return 'clear';
    let roll = Math.random() * total;
    for (const [key, value] of Object.entries(table)) {
      roll -= Math.max(0, value);
      if (roll <= 0) return key;
    }
    return 'clear';
  }

  _schedule(type) {
    this.pending = { type, at: this.clock + this.w.warningSeconds };
    const cfg = this.w[type];
    this.cb.notify?.(cfg?.warningText || `${this.w.labels[type] || type} is coming.`, 'info');
  }

  _rollWeather() {
    const season = this.seasonId();
    const w = this.w;
    // No scheduled major wildfire in year one.
    if (this.year() >= w.wildfire.minYear && (season === 'summer' || season === 'autumn')) {
      if (Math.random() < w.wildfireChance) {
        this._schedule('wildfire');
        return;
      }
    }
    const table = { ...(w.chances[season] || { clear: 1 }) };
    const type = this._weighted(table);
    if (type === 'clear') {
      this.nextRollAt = this.clock + this._durationDays('clear') * this.dayLength;
      return;
    }
    this._schedule(type);
  }

  _beginWeather(type) {
    const prev = this.current;
    if (prev === 'flood' && type !== 'flood') this._setFlood(false);
    if (prev === 'snow' && type !== 'snow') this.snowEndedAt = this.clock;
    if (prev === 'wildfire' && type !== 'wildfire') {
      for (const c of this.cells) c.heat = Math.min(c.heat, 1.0);
    }
    this.pending = null;
    this.current = type;
    this.rainDays = 0;
    this.currentUntil = this.clock + this._durationDays(type) * this.dayLength;
    if (type === 'flood') this._setFlood(true);
    if (type === 'wildfire') this._igniteWildfire();
    const cfg = this.w[type];
    if (cfg) {
      const tone = type === 'flood' || type === 'wildfire' || type === 'drought' ? 'error' : 'info';
      this.cb.notify?.(cfg.startText || `${cfg.label} begins.`, tone);
    }
    this.cb.onMajorEvent?.(`weather:${type}`);
  }

  _endWeather() {
    const prev = this.current;
    if (prev === 'clear') return;
    if (prev === 'snow') this.snowEndedAt = this.clock;
    if (prev === 'flood') {
      this._setFlood(false);
      this.cb.notify?.(this.w.flood.endText, 'info');
    }
    if (prev === 'wildfire') {
      this.cb.notify?.(this.w.wildfire.endText, 'info');
      for (const c of this.cells) c.heat = Math.min(c.heat, 0.5);
    }
    if (prev === 'rain') this.cb.notify?.('The rain stops.', 'info');
    this.rainDays = 0;
    this.current = 'clear';
    this.currentUntil = 0;
    this.pending = null;
    this.nextRollAt = this.clock + this._durationDays('clear') * this.dayLength;
    this.cb.onMajorEvent?.('weather:clear');
  }

  _tryMorningFog() {
    const mf = this.w.morningFog;
    if (!mf.seasons.includes(this.seasonId())) return false;
    if (this.clock < this.dayLength) return false;
    if (this.clock < this.morningFogNextAt) return false;
    const frac = this.town ? (this.town.time % this.dayLength) / this.dayLength : 0;
    if (frac > mf.untilFraction) return false;
    const dayIndex = Math.floor(this.clock / this.dayLength);
    if (this._lastMorningRollDay === dayIndex) return false;
    this._lastMorningRollDay = dayIndex;
    this.morningFogNextAt = this.clock + mf.gapDays * this.dayLength;
    if (Math.random() > mf.chance) return false;
    const remainDays = Math.max(0.1, mf.untilFraction - frac);
    this.current = 'fog';
    this.currentUntil = this.clock + remainDays * this.dayLength;
    this.cb.notify?.('Morning mist settles over the land. Sight is short.', 'info');
    return true;
  }

  _updateWeatherState(dt) {
    if (this.pending && this.clock >= this.pending.at) {
      const type = this.pending.type;
      this.pending = null;
      this._beginWeather(type);
    }
    if (this.current === 'clear') {
      if (this.pending) return;
      if (this._tryMorningFog()) return;
      if (this.clock >= this.nextRollAt) this._rollWeather();
      return;
    }
    if (this.current === 'wildfire') return; // burns until the last fire spot is out
    if (this.current === 'rain') {
      this.rainDays += dt / this.dayLength;
      const rf = this.w.rain;
      if (!this.pending && this.rainDays >= rf.floodAfterDays) {
        this._schedule('flood');
        this.currentUntil = Math.max(this.currentUntil, this.clock + this.w.warningSeconds + 0.25 * this.dayLength);
      }
    }
    if (this.clock >= this.currentUntil && !this.pending) this._endWeather();
  }

  // ---------- Wildfire ----------

  _hasFuel(x, z) {
    // Update 10: a ditch firebreak has no fuel, and felled trees leave clear ground.
    if (this.land?.firebreakAt?.(x, z)) return false;
    const reach = this.w.wildfire.cellSize * 1.2;
    for (const tree of this.trees) {
      if (tree.alive && Math.hypot(tree.x - x, tree.z - z) <= reach) return true;
    }
    if (!this.town) return false;
    for (const b of this.town.buildings) {
      if (b.health <= 0 || !this.isFlammable(b.type)) continue;
      if (Math.hypot(b.x - x, b.z - z) <= this.w.wildfire.burnRadius + Math.max(b.width, b.depth) * 0.5) return true;
    }
    return false;
  }

  _pickWildfireSeed() {
    const wf = this.w.wildfire;
    const outer = this.trees.filter((t) => {
      if (!t.alive) return false;
      const d = Math.hypot(t.x, t.z);
      return d >= wf.startRadiusMin && d <= wf.startRadiusMax;
    });
    // Start in a clump of trees with fuel downwind, so the fire can catch and spread with the wind.
    const all = outer.length > 0 ? outer : this.trees.filter((t) => t.alive);
    let pool = all;
    if (all.length > 2) {
      const reach = wf.cellSize * 2.4;
      const wx = Math.cos(this.windAngle);
      const wz = Math.sin(this.windAngle);
      const scored = all.map((t) => {
        let n = 0;
        for (const o of all) {
          if (o === t) continue;
          const dx = o.x - t.x, dz = o.z - t.z;
          const d = Math.hypot(dx, dz);
          if (d > reach || d < 0.1) continue;
          n += 0.15 + Math.max(0, (dx * wx + dz * wz) / d);
        }
        return { t, n };
      }).sort((a, b) => b.n - a.n);
      const good = scored.filter((s) => s.n >= 0.8);
      const best = good.length > 0 ? good.slice(0, Math.max(1, Math.ceil(good.length * 0.4))) : scored.slice(0, Math.max(1, Math.ceil(scored.length * 0.3)));
      pool = best.map((s) => s.t);
    }
    if (pool.length > 0) {
      const pick = pool[Math.floor(Math.random() * pool.length)];
      return { x: pick.x, z: pick.z };
    }
    const angle = Math.random() * Math.PI * 2;
    const radius = wf.startRadiusMin + Math.random() * (wf.startRadiusMax - wf.startRadiusMin);
    return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
  }

  _igniteWildfire() {
    const wf = this.w.wildfire;
    this.cells = [];
    this.windAngle = Math.random() * Math.PI * 2;
    this.spreadTimer = wf.spreadDelaySeconds;
    this._lastIgniteNotifyAt = -Infinity;
    this._treeBurnNotified = false;
    const seed = this._pickWildfireSeed();
    this._addFireCell(seed.x, seed.z, wf.burnSeconds);
  }

  _addFireCell(x, z, heat) {
    this.cells.push({
      id: this.nextCellId++, x, z, heat, age: 0, damageTimer: 0,
    });
  }

  _spreadFire() {
    const wf = this.w.wildfire;
    if (this.cells.length >= wf.maxCells) return;
    // A fire spot can catch trees close to it (about 2 cells away). The wind strongly favours
    // spread downwind; trees upwind rarely catch. Cleared ground and burnt trees give no fuel.
    const hop = wf.cellSize * 2.4;
    const cosA = Math.cos((wf.spreadAngleDeg * Math.PI) / 180);
    const fresh = [];
    const tooClose = (x, z) =>
      this.cells.some((c) => Math.hypot(c.x - x, c.z - z) < wf.cellSize * 0.6) ||
      fresh.some((s) => Math.hypot(s.x - x, s.z - z) < wf.cellSize * 0.6);
    const full = () => this.cells.length + fresh.length >= wf.maxCells;
    const wx = Math.cos(this.windAngle);
    const wz = Math.sin(this.windAngle);
    for (const cell of this.cells.slice()) {
      if (cell.age < wf.spreadDelaySeconds) continue;
      for (const tree of this.trees) {
        if (!tree.alive) continue;
        const dx = tree.x - cell.x;
        const dz = tree.z - cell.z;
        const d = Math.hypot(dx, dz);
        if (d < wf.cellSize * 0.7 || d > hop) continue;
        const down = (dx * wx + dz * wz) / d;
        const weight = Math.max(0.04, (down + 0.25) / (cosA + 0.25));
        if (Math.random() > wf.spreadChance * weight) continue;
        if (!this.terrain.inBounds(tree.x, tree.z, 3) || tooClose(tree.x, tree.z)) continue;
        // Update 10: fire cannot cross a ditch firebreak.
        if (this.land?.firebreakAt?.(tree.x, tree.z)) continue;
        if (this.land?.fireBreakBetween?.(cell.x, cell.z, tree.x, tree.z)) continue;
        fresh.push({ x: tree.x, z: tree.z });
        if (full()) break;
      }
      if (full()) break;
    }
    for (const spot of fresh) this._addFireCell(spot.x, spot.z, wf.burnSeconds);
  }

  _burnAround(cell) {
    const wf = this.w.wildfire;
    const now = this.town ? this.town.time : 0;
    // Trees burn down.
    let burntTree = false;
    for (let i = 0; i < this.trees.length; i++) {
      const tree = this.trees[i];
      if (!tree.alive) continue;
      if (Math.hypot(tree.x - cell.x, tree.z - cell.z) > wf.burnRadius + 0.6) continue;
      tree.alive = 0;
      tree.felled = 0;
      tree.marked = 0;
      tree.growth = 0;
      tree.regrowAt = this.clock + this.settings.land.trees.burntRegrowDays * this.dayLength;
      this.burnedTrees.add(i);
      this._refreshTree(i);
      burntTree = true;
    }
    if (burntTree && !this._treeBurnNotified) {
      this._treeBurnNotified = true;
      this.cb.notify?.('The wildfire is burning the trees!', 'error');
    }
    if (!this.town) return;
    // Wooden buildings, fences and crops catch fire.
    for (const b of this.town.buildings.slice()) {
      if (b.health <= 0 || b.destroyed || !this.isFlammable(b.type)) continue;
      const reach = wf.burnRadius + Math.max(b.width, b.depth) * 0.5;
      if (Math.hypot(b.x - cell.x, b.z - cell.z) > reach) continue;
      if (this.land?.fireBreakBetween?.(cell.x, cell.z, b.x, b.z)) continue;
      if (b.burning && b.fireCause === 'wildfire') {
        b.burnRemaining = Math.max(b.burnRemaining, wf.igniteSeconds);
        continue;
      }
      if (b.burning) continue;
      b.burning = true;
      b.burnRemaining = wf.igniteSeconds;
      b.fireCause = 'wildfire';
      if (now - this._lastIgniteNotifyAt > 5) {
        this._lastIgniteNotifyAt = now;
        this.cb.notify?.(`The wildfire sets the ${b.label.toLowerCase()} on fire!`, 'error');
        this.cb.onMajorEvent?.('wildfireIgnite');
      }
    }
  }

  _updateWildfire(dt) {
    const wf = this.w.wildfire;
    if (this.cells.length > 0) {
      for (const cell of this.cells) {
        cell.age += dt;
        cell.heat -= dt;
        cell.damageTimer -= dt;
        if (cell.damageTimer <= 0 && cell.heat > 0) {
          cell.damageTimer = wf.damageInterval;
          this._burnAround(cell);
        }
      }
      this.cells = this.cells.filter((c) => c.heat > 0);
      if (this.current === 'wildfire') {
        this.spreadTimer -= dt;
        if (this.spreadTimer <= 0) {
          this.spreadTimer = wf.spreadSeconds;
          this._spreadFire();
        }
      }
    }
    if (this.current === 'wildfire' && this.cells.length === 0) this._endWeather();
  }

  // ---------- Firefighters: free civilians and water carriers ----------

  _canFirefight(unit) {
    if (!unit || unit.dead || unit.wounded) return false;
    if (unit.team !== 'town' || unit.isKing || unit.isScout || unit.soldierType) return false;
    if (unit.inTraining || unit.returningToWork || unit.following || unit.repairer || unit.militia || unit.hiding) return false;
    if (unit.campTask) return false;
    if (unit.firefighting) return true;
    if (unit.employer === null) return true;
    // Water carriers: people drawing water at a well.
    return Boolean(
      unit.employer && unit.employer.type === 'well' && unit.townJob && unit.townJob.jobId === 'drawWater',
    );
  }

  _fireTargets() {
    const list = [];
    for (const cell of this.cells) {
      if (cell.heat > 0) list.push({ kind: 'cell', id: cell.id, cell, x: cell.x, z: cell.z });
    }
    if (this.town) {
      for (const b of this.town.buildings) {
        if (b.burning && !b.destroyed && b.health > 0) {
          list.push({ kind: 'building', id: b.uid, building: b, x: b.x, z: b.z });
        }
      }
    }
    return list;
  }

  _targetKey(t) {
    return t.kind === 'cell' ? `c:${t.id}` : `b:${t.id}`;
  }

  _douseSpot(unit, t, reach) {
    const tryPoint = (x, z) => {
      if (this.inFloodZone(x, z)) return null;
      if (this.nav.blockReasonAt(x, z) !== null) return null;
      if (!this.nav.isWalkableWorld(x, z, 'town')) return null;
      return { x, z };
    };
    if (t.kind === 'cell') {
      const base = Math.atan2(unit.z - t.z, unit.x - t.x);
      const dist = Math.max(0.9, reach - 0.55);
      for (let k = 0; k < 12; k++) {
        const a = base + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 6);
        const point = tryPoint(t.x + Math.cos(a) * dist, t.z + Math.sin(a) * dist);
        if (point) return point;
      }
      return null;
    }
    const b = t.building;
    const pad = Math.max(0.9, reach - 0.5);
    const base = Math.atan2(unit.z - b.z, unit.x - b.x);
    for (let k = 0; k < 12; k++) {
      const a = base + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 6);
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      const sx = Math.abs(dx) > 1e-6 ? (b.width / 2 + pad) / Math.abs(dx) : Infinity;
      const sz = Math.abs(dz) > 1e-6 ? (b.depth / 2 + pad) / Math.abs(dz) : Infinity;
      const reachOut = Math.min(sx, sz);
      const point = tryPoint(b.x + dx * reachOut, b.z + dz * reachOut);
      if (point) return point;
    }
    return null;
  }

  _releaseFirefighters(units) {
    for (const u of units) {
      if (!u.firefighting) continue;
      u.firefighting = false;
      u.fireTarget = null;
      u.fireMoveAt = 0;
    }
  }

  _updateFirefighters(dt) {
    if (!this.unitSystem) return;
    const units = this.unitSystem.units;
    const wf = this.w.wildfire;
    const targets = this._fireTargets();
    const raid = Boolean(this.town && this.town.raidActive);
    if (targets.length === 0 || raid) {
      this._releaseFirefighters(units);
      return;
    }
    this._ffThink -= dt;
    const think = this._ffThink <= 0;
    if (think) this._ffThink = wf.thinkInterval;

    const counts = new Map();
    for (const t of targets) counts.set(this._targetKey(t), 0);
    for (const u of units) {
      if (!u.firefighting) continue;
      const task = u.fireTarget;
      const found = task ? targets.find((t) => this._targetKey(t) === task.key) : null;
      if (!found || !this._canFirefight(u)) {
        u.firefighting = false;
        u.fireTarget = null;
        continue;
      }
      task.ref = found;
      counts.set(task.key, (counts.get(task.key) || 0) + 1);
    }

    if (think) {
      // Put out fires close to the town first.
      targets.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
      let total = 0;
      for (const n of counts.values()) total += n;
      if (total < wf.maxFirefighters) {
        const candidates = units
          .filter((u) => !u.firefighting && this._canFirefight(u))
          .map((u) => {
            let bestD = wf.callRadius;
            for (const t of targets) {
              const key = this._targetKey(t);
              if ((counts.get(key) || 0) >= wf.maxPerFire) continue;
              const d = Math.hypot(t.x - u.x, t.z - u.z);
              if (d < bestD) bestD = d;
            }
            return { u, d: bestD };
          })
          .filter((c) => c.d < wf.callRadius)
          .sort((a, b) => a.d - b.d);
        for (const { u } of candidates) {
          if (total >= wf.maxFirefighters) break;
          let best = null;
          let bestD = Infinity;
          for (const t of targets) {
            const key = this._targetKey(t);
            if ((counts.get(key) || 0) >= wf.maxPerFire) continue;
            const d = Math.hypot(t.x - u.x, t.z - u.z);
            if (d < bestD) {
              bestD = d;
              best = t;
            }
          }
          if (!best) continue;
          u.firefighting = true;
          u.fireTarget = { key: this._targetKey(best), ref: best, x: best.x, z: best.z };
          u.fireMoveAt = 0;
          counts.set(u.fireTarget.key, (counts.get(u.fireTarget.key) || 0) + 1);
          total += 1;
          this.unitSystem.stopUnit(u);
        }
      }
    }

    for (const u of units) {
      if (!u.firefighting || !u.fireTarget) continue;
      const t = u.fireTarget.ref;
      if (!t) continue;
      u.fireTarget.x = t.x;
      u.fireTarget.z = t.z;
      let edge;
      if (t.kind === 'building') {
        const b = t.building;
        const dx = Math.max(0, Math.abs(u.x - b.x) - b.width / 2);
        const dz = Math.max(0, Math.abs(u.z - b.z) - b.depth / 2);
        edge = Math.hypot(dx, dz);
      } else {
        edge = Math.hypot(u.x - t.x, u.z - t.z);
      }
      if (edge <= wf.douseReach) {
        if (u.goal || u.path) this.unitSystem.stopUnit(u);
        u.facing = Math.atan2(t.x - u.x, t.z - u.z);
        if (t.kind === 'cell') {
          t.cell.heat -= wf.dousePerSecond * dt;
        } else {
          const b = t.building;
          b.burnRemaining = Math.max(0, b.burnRemaining - wf.buildingDousePerSecond * dt);
          if (b.burnRemaining <= 0) {
            b.burning = false;
            b.fireCause = null;
            this.cb.notify?.(`The fire on the ${b.label.toLowerCase()} is put out.`, 'info');
          }
        }
        continue;
      }
      u.fireMoveAt = (u.fireMoveAt || 0) - dt;
      if ((!u.goal && !u.path) || u.fireMoveAt <= 0) {
        u.fireMoveAt = wf.moveRetrySeconds;
        const spot = this._douseSpot(u, t, wf.douseReach);
        if (spot) this.unitSystem.moveToPoint(u, spot.x, spot.z, this.nav);
      }
    }
  }

  // ---------- Flood ----------

  // Every flood zone in force: weather floods plus any water released by a sluice or a broken dam.
  _allFloodZones() {
    const zones = [];
    if (this.floodActive) zones.push(...this.w.flood.zones);
    const releases = this.land?.releaseZones?.() || [];
    for (const zone of releases) zones.push(zone);
    return zones;
  }

  _syncFloodNav() {
    const zones = this._allFloodZones();
    this.nav.setFlood?.(zones, zones.length > 0);
  }

  // Called by the land system when a sluice or dam release starts or ends.
  syncFlood() {
    this._syncFloodNav();
  }

  cancelFloodedOrders() {
    this._cancelFloodedOrders();
  }

  _nearestDrySpot(x, z, maxRadius) {
    for (let ring = 1; ring <= maxRadius; ring++) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const px = x + Math.cos(a) * ring;
        const pz = z + Math.sin(a) * ring;
        if (this.inFloodZone(px, pz)) continue;
        if (this.nav.blockReasonAt(px, pz) !== null) continue;
        if (!this.nav.isWalkableWorld(px, pz, 'town')) continue;
        return { x: px, z: pz };
      }
    }
    return null;
  }

  _evacuateFlood() {
    if (!this.unitSystem) return;
    for (const u of this.unitSystem.units) {
      if (u.dead) continue;
      if (!this.inFloodZone(u.x, u.z)) continue;
      const spot = this._nearestDrySpot(u.x, u.z, 28);
      if (!spot) continue;
      u.x = spot.x;
      u.z = spot.z;
      this.unitSystem.stopUnit(u);
      u.goal = null;
      u.path = null;
      u.pathIndex = 0;
      u.moving = false;
      u.flowDir = null;
      u.searchPath = null;
      u.searchTarget = null;
      this.unitSystem._syncTransform?.(u);
    }
    if (this.camps) {
      for (const camp of this.camps.camps) {
        for (const cart of camp.carts || []) {
          if (!this.inFloodZone(cart.x, cart.z)) continue;
          const spot = this._nearestDrySpot(cart.x, cart.z, 28);
          if (spot) {
            cart.x = spot.x;
            cart.z = spot.z;
          }
        }
      }
    }
  }

  _cancelFloodedOrders() {
    if (!this.unitSystem) return;
    for (const u of this.unitSystem.units) {
      if (u.dead) continue;
      if (u.path && u.pathIndex < u.path.length) {
        let wet = false;
        for (let i = u.pathIndex; i < u.path.length; i++) {
          if (this.inFloodZone(u.path[i].x, u.path[i].z)) {
            wet = true;
            break;
          }
        }
        if (wet) {
          this.unitSystem.stopUnit(u);
          u.goal = null;
          u.path = null;
          u.pathIndex = 0;
          u.moving = false;
        }
      }
      if (u.goal && this.inFloodZone(u.goal.x, u.goal.z)) {
        this.unitSystem.stopUnit(u);
        u.goal = null;
      }
      // Update 10: only Romans standing in the new water lose their route here; the rest
      // keep their old route until they have seen the change or get blocked.
      if (u.flowDir && this.inFloodZone(u.x, u.z)) u.flowDir = null;
      if (u.searchPath) {
        u.searchPath = null;
        u.searchTarget = null;
        u.searchPathIndex = 0;
      }
      if (u.scoutTarget && this.inFloodZone(u.scoutTarget.x, u.scoutTarget.z)) {
        u.scoutTarget = null;
        if (u.scoutState === 'travel') u.scoutState = 'idle';
      }
      if (u.guardSpot && this.inFloodZone(u.guardSpot.x, u.guardSpot.z)) {
        const spot = this._nearestDrySpot(u.guardSpot.x, u.guardSpot.z, 28);
        if (spot) u.guardSpot = spot;
      }
      if (u.workSpot && this.inFloodZone(u.workSpot.x, u.workSpot.z)) {
        u.workKey = null;
        u.workSpot = null;
      }
    }
  }

  _setFlood(active) {
    const next = Boolean(active);
    if (next) {
      // Update 10: a full lake behind a dam holds a natural flood back.
      if (this.land?.containsFlood?.()) {
        const wasFlooded = this.floodActive;
        this.floodActive = false;
        if (wasFlooded) this._cancelFloodedOrders();
        this._syncFloodNav();
        this.cb.notify?.('The dam holds the flood back. The low ground stays dry.', 'info');
        this.cb.onMajorEvent?.('floodHeld');
        return;
      }
      if (this.floodActive) {
        this._syncFloodNav();
        return;
      }
      this.floodActive = true;
      // Wooden bridges in the flood may wash away before the water settles.
      this.land?.onFloodStart?.();
      this._syncFloodNav();
      this._evacuateFlood();
      this._cancelFloodedOrders();
      this.cb.onMajorEvent?.('flood');
      return;
    }
    if (!this.floodActive) {
      this._syncFloodNav();
      return;
    }
    this.floodActive = false;
    this._syncFloodNav();
    this.cb.onMajorEvent?.('floodEnd');
  }

  // ---------- Snow tracks ----------

  _dropTrack(entity) {
    // Remember where tracks last started from the first time this unit is seen.
    if (entity._trackX === undefined || entity._trackZ === undefined) {
      entity._trackX = entity.x;
      entity._trackZ = entity.z;
      return;
    }
    const lx = entity._trackX;
    const lz = entity._trackZ;
    if (Math.hypot(entity.x - lx, entity.z - lz) < this.looks.trackMinMove) return;
    entity._trackX = entity.x;
    entity._trackZ = entity.z;
    this.tracks.push({
      x: entity.x, z: entity.z, a: entity.facing || 0, at: this.clock,
    });
    if (this.tracks.length > this.looks.maxTracks) {
      this.tracks.splice(0, this.tracks.length - this.looks.maxTracks);
    }
    this._tracksDirty = true;
  }

  _updateTracks(dt) {
    if (this.current === 'snow' && this.unitSystem) {
      this.trackTimer -= dt;
      if (this.trackTimer <= 0) {
        this.trackTimer = this.looks.trackInterval;
        for (const unit of this.unitSystem.units) {
          if (unit.team !== 'roman' || unit.dead || unit.wounded) continue;
          if (!unit.isRoman && !unit.isRomanScout) continue;
          this._dropTrack(unit);
        }
        if (this.camps) {
          for (const camp of this.camps.camps) {
            if (camp.destroyed) continue;
            for (const cart of camp.carts || []) this._dropTrack(cart);
          }
        }
      }
    }
    if (this.tracks.length > 0 && this.current !== 'snow') {
      const cutoff = (this.snowEndedAt ?? this.clock) + this.looks.trackFadeDays * this.dayLength;
      if (this.clock >= cutoff) {
        this.tracks = [];
        this._tracksDirty = true;
      }
    }
  }

  // ---------- Frame update ----------

  update(dt) {
    if (!this.town) return;
    this.clock += dt;
    this.windAngle += (this.w.wildfire.windTurnDegPerSecond * Math.PI / 180) * dt * 0.4;
    this._updateWeatherState(dt);
    this._updateWildfire(dt);
    this._updateFirefighters(dt);
    this._updateTracks(dt);
    this._updateTrees(dt);
  }

  // ---------- Read-only summaries ----------

  getSummary() {
    const pending = this.pending
      ? {
        type: this.pending.type,
        label: this.w.labels[this.pending.type] || this.pending.type,
        seconds: Math.max(0, Math.ceil(this.pending.at - this.clock)),
      }
      : null;
    let warningText = null;
    if (pending) {
      const cfg = this.w[pending.type];
      warningText = `${pending.label} in ${pending.seconds}s. ${cfg?.warningText || ''}`.trim();
    }
    let alertText = null;
    if (!pending) {
      if (this.current === 'flood') {
        alertText = this.floodActive
          ? 'Flood: low ground is under water and blocked.'
          : 'Flood: the dam holds the water back, so the low ground stays dry.';
      }
      else if (this.current === 'wildfire') {
        const n = this.cells.length;
        alertText = `Wildfire! ${n} fire ${n === 1 ? 'spot' : 'spots'} burning. Free civilians and water carriers are fighting it.`;
      } else if (this.current === 'drought') alertText = 'Drought: crops shrink, wells run low and fire risk is high.';
      else if (this.current === 'fog') alertText = 'Fog: sight is much shorter, even from watchtowers.';
      else if (this.current === 'rain') alertText = 'Rain: crops and water do well. Mud slows troops, slings weaken and fires struggle.';
      else if (this.current === 'snow') alertText = 'Snow: troops move slower, more firewood burns and Roman tracks show in the snow.';
    }
    const weatherLabel = this.w.labels[this.current] || 'Clear';
    return {
      seasonId: this.seasonId(),
      season: this.seasonLabel(),
      seasonDay: this.seasonDay(),
      daysEach: this.se.daysEach,
      year: this.year(),
      current: this.current,
      weatherLabel,
      pending,
      warningText,
      alertText,
      floodActive: this.floodActive,
      fireCells: this.cells.length,
      rainDays: this.rainDays,
      tracks: this.tracks.length,
      farmsGrow: this.cropMult() > 0,
    };
  }

  debugState() {
    return {
      clock: this.clock,
      season: this.seasonId(),
      seasonDay: this.seasonDay(),
      year: this.year(),
      current: this.current,
      currentUntil: this.currentUntil,
      pending: this.pending ? { ...this.pending } : null,
      nextRollAt: this.nextRollAt,
      floodActive: this.floodActive,
      cells: this.cells.map((c) => ({ id: c.id, x: c.x, z: c.z, heat: c.heat })),
      tracks: this.tracks.length,
      treesAlive: this.trees.filter((t) => t.alive).length,
      burnedTrees: this.burnedTrees.size,
      rainDays: this.rainDays,
      speeds: {
        sight: this.sightMult(),
        crops: this.cropMult(),
        water: this.waterMult(),
        move: this.moveMult(null),
        ranged: this.rangedMult(),
      },
    };
  }

  // ---------- Trees and simple visuals ----------

  // Update 13A: trees stand mostly in the real woods of the map (map.woodMask), with a few
  // scattered field trees. The old test map keeps the random spread (mode: 'random').
  _buildTrees() {
    const cfg = { ...this.settings.trees, ...(this.settings.map.trees || {}) };
    this.treeCfg = cfg;
    const half = Math.max(20, this.terrain.half - cfg.margin);
    const map = this.settings.map;
    const sites = map.campCandidates || this.settings.camps.candidates || [];
    const zones = this.w.flood.zones;
    const rivers = map.rivers || [];
    const startFlatten = map.startFlatten || null;
    let seed = (cfg.seed >>> 0) || 1;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const spacing = cfg.minSpacing || 2.2;
    const nearRiver = (x, z) => {
      const pad = cfg.riverPad ?? 1.2;
      for (const river of rivers) {
        const pts = river.points || [];
        const hw = river.halfWidth + pad;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const len2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
          const px = a.x + dx * t;
          const pz = a.z + dz * t;
          if ((x - px) * (x - px) + (z - pz) * (z - pz) <= hw * hw) return true;
        }
      }
      return false;
    };
    const allowed = (x, z) => {
      if (x < -half || x > half || z < -half || z > half) return false;
      if (startFlatten) {
        if (Math.hypot(x - startFlatten.x, z - startFlatten.z) < cfg.townClearRadius) return false;
      } else if (Math.hypot(x, z) < cfg.townClearRadius) return false;
      if (sites.some((s) => Math.hypot(x - s.x, z - s.z) < cfg.campClearRadius)) return false;
      if (zones.some((q) => Math.hypot(x - q.x, z - q.z) < q.radius + 1.5)) return false;
      if (nearRiver(x, z)) return false;
      if (this.terrain.slopeAt(x, z) > cfg.maxSlope) return false;
      return true;
    };
    const trees = [];
    const plant = (x, z) => {
      if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < spacing)) return false;
      trees.push({
        x,
        z,
        y: this.terrain.heightAt(x, z),
        scale: 0.8 + rand() * 0.55,
        rot: rand() * Math.PI * 2,
        shade: 0.86 + rand() * 0.26,
        alive: 1,
        marked: 0,
        felled: 0,
        regrowAt: null,
        growth: 1,
      });
      return true;
    };
    if (cfg.mode === 'woods' && typeof this.terrain.woodDensityAt === 'function' && map.woodMask) {
      // Weighted cells: dense woods get more trees.
      const cells = [];
      let total = 0;
      for (let iz = 0; iz < 50; iz++) {
        const row = map.woodMask[iz] || '';
        for (let ix = 0; ix < 50; ix++) {
          const d = (row.charCodeAt(ix) - 48) || 0;
          if (d >= (cfg.woodMin ?? 1)) {
            total += d;
            cells.push({ ix, iz, w: total });
          }
        }
      }
      const cellSize = this.terrain.map.size / 50;
      const woodTarget = Math.round(cfg.count * (1 - (cfg.fieldChance || 0)));
      let tries = 0;
      let planted = 0;
      while (planted < woodTarget && cells.length > 0 && tries < cfg.spreadTries) {
        tries += 1;
        const pick = rand() * total;
        let lo = 0; let hi = cells.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cells[mid].w < pick) lo = mid + 1; else hi = mid;
        }
        const cell = cells[lo];
        const x = -this.terrain.half + (cell.ix + rand()) * cellSize;
        const z = -this.terrain.half + (cell.iz + rand()) * cellSize;
        if (!allowed(x, z)) continue;
        if (plant(x, z)) planted += 1;
      }
      // A few field trees outside the woods, thinning out the open land.
      const fieldTarget = cfg.count - planted;
      tries = 0;
      let fieldPlanted = 0;
      while (fieldPlanted < fieldTarget && tries < cfg.spreadTries) {
        tries += 1;
        const x = (rand() * 2 - 1) * half;
        const z = (rand() * 2 - 1) * half;
        if (this.terrain.woodDensityAt(x, z) > 0) continue;
        if (!allowed(x, z)) continue;
        if (plant(x, z)) fieldPlanted += 1;
      }
    } else {
      let tries = 0;
      while (trees.length < cfg.count && tries < cfg.spreadTries) {
        tries += 1;
        const x = (rand() * 2 - 1) * half;
        const z = (rand() * 2 - 1) * half;
        if (!allowed(x, z)) continue;
        const h = this.terrain.heightAt(x, z);
        if (h < 0.6 && Math.hypot(x, z) < 34) continue;
        plant(x, z);
      }
    }
    this.trees = trees;
    const capacity = Math.max(1, trees.length, cfg.count + 4);

    const foliageGeo = new THREE.ConeGeometry(cfg.foliageRadius, cfg.foliageHeight, cfg.foliageSegments);
    foliageGeo.translate(0, cfg.trunkHeight + cfg.foliageHeight / 2, 0);
    const foliageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 1, metalness: 0, flatShading: true,
    });
    this.foliage = new THREE.InstancedMesh(foliageGeo, foliageMat, capacity);
    this.foliage.name = 'season-trees';
    this.foliage.castShadow = true;
    this.foliage.frustumCulled = false;
    this.foliage.setColorAt(0, this._tmpA.setHex(this.se.treeColors.spring));
    this.foliage.count = trees.length;
    this.scene.add(this.foliage);

    const trunkGeo = new THREE.CylinderGeometry(cfg.trunkRadius * 0.7, cfg.trunkRadius, cfg.trunkHeight, 5);
    trunkGeo.translate(0, cfg.trunkHeight / 2, 0);
    const trunkMat = new THREE.MeshStandardMaterial({
      color: cfg.trunkColor, roughness: 1, metalness: 0, flatShading: true,
    });
    this.trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, capacity);
    this.trunks.name = 'tree-trunks';
    this.trunks.castShadow = true;
    this.trunks.frustumCulled = false;
    this.trunks.count = trees.length;
    this.scene.add(this.trunks);

    for (let i = 0; i < trees.length; i++) this._refreshTree(i);
  }

  _refreshTree(i) {
    const t = this.trees[i];
    if (!t || !this.foliage || !this.trunks) return;
    const dummy = this._dummy;
    const alive = t.alive === 1;
    const grow = alive ? Math.max(0.2, Math.min(1, t.growth ?? 1)) : 1;
    dummy.position.set(t.x, t.y - 0.02, t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(t.scale * grow, alive ? t.scale * grow : t.scale * 0.3, t.scale * grow);
    dummy.updateMatrix();
    this.trunks.setMatrixAt(i, dummy.matrix);
    const fs = alive ? t.scale * grow : 0.001;
    dummy.scale.set(fs, fs, fs);
    dummy.updateMatrix();
    this.foliage.setMatrixAt(i, dummy.matrix);
    this.trunks.instanceMatrix.needsUpdate = true;
    this.foliage.instanceMatrix.needsUpdate = true;
    if (alive) {
      this._tmpB.copy(this._treeColor).multiplyScalar(t.shade);
    } else {
      this._tmpB.setHex(0x2b2622);
    }
    this.foliage.setColorAt(i, this._tmpB);
    if (this.foliage.instanceColor) this.foliage.instanceColor.needsUpdate = true;
  }

  // Update 10: marked trees are felled by free civilians (through the land system).
  toggleTreeMark(index) {
    const tree = this.trees[index];
    if (!tree || !tree.alive) return false;
    tree.marked = tree.marked ? 0 : 1;
    return Boolean(tree.marked);
  }

  fellTree(index) {
    const tree = this.trees[index];
    if (!tree || !tree.alive) return false;
    const T = this.settings.land.trees;
    tree.alive = 0;
    tree.felled = 1;
    tree.marked = 0;
    tree.growth = 0;
    tree.regrowAt = this.clock + T.regrowDays * this.dayLength;
    this._refreshTree(index);
    return true;
  }

  // Felled and burnt trees slowly regrow.
  _updateTrees(dt) {
    if (!this.trees) return;
    const T = this.settings.land.trees;
    const growSeconds = Math.max(0.001, T.regrowDays * this.dayLength);
    let changed = false;
    for (let i = 0; i < this.trees.length; i++) {
      const tree = this.trees[i];
      if (!tree.alive) {
        if (tree.regrowAt !== null && tree.regrowAt !== undefined && this.clock >= tree.regrowAt) {
          tree.alive = 1;
          tree.felled = 0;
          tree.marked = 0;
          tree.growth = T.regrowMinScale;
          tree.regrowAt = null;
          this.burnedTrees.delete(i);
          this._refreshTree(i);
          changed = true;
        }
        continue;
      }
      if (tree.growth < 1) {
        tree.growth = Math.min(1, tree.growth + dt / growSeconds);
        this._refreshTree(i);
        changed = true;
      }
    }
    return changed;
  }

  // ---------- Weather visuals (Update 13A: fuller rain, snow, fog, drought, flood and wildfire) ----------

  _fxFactor() {
    const g = this.settings.graphics;
    return g && g.lowGraphics ? g.low.particleFactor : 1;
  }

  _softTexture(alpha = 1) {
    if (this._softTex) return this._softTex;
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      g.addColorStop(0, `rgba(255,255,255,${alpha})`);
      g.addColorStop(0.5, `rgba(255,255,255,${0.5 * alpha})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    const tex = new THREE.CanvasTexture(canvas);
    this._softTex = tex;
    return tex;
  }

  _makePoints(name, count, { color, size, opacity, soft = true, renderOrder = 9 }) {
    const positions = new Float32Array(Math.max(1, count) * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({
      color,
      size,
      transparent: true,
      opacity,
      depthWrite: false,
      sizeAttenuation: true,
      map: soft ? this._softTexture() : null,
    });
    const points = new THREE.Points(geo, mat);
    points.name = name;
    points.frustumCulled = false;
    points.visible = false;
    points.renderOrder = renderOrder;
    this.scene.add(points);
    return points;
  }

  _buildVisuals() {
    const looks = this.looks;
    const g = this.settings.graphics;

    // Rain falls as slanted streaks (fast to draw, and reads clearly as rain).
    const rainMax = Math.max(1, looks.rainCount);
    this.rainGeo = new THREE.BufferGeometry();
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(rainMax * 6), 3));
    this.rainMat = new THREE.LineBasicMaterial({
      color: looks.rainColor, transparent: true, opacity: looks.particleOpacityRain, depthWrite: false,
    });
    this.rain = new THREE.LineSegments(this.rainGeo, this.rainMat);
    this.rain.name = 'weather-rain';
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.rain.renderOrder = 9;
    this.scene.add(this.rain);
    this._rainInit = false;

    // Snow flakes: soft round sprites that drift and swirl.
    this.snow = this._makePoints('weather-snow', Math.max(1, looks.snowCount), {
      color: looks.particleColorSnow, size: looks.particleSizeSnow, opacity: looks.particleOpacitySnow,
    });
    this._snowInit = false;

    // Fog weather: slow drifting mist sheets around the camera.
    this.mist = this._makePoints('weather-mist', Math.max(1, looks.fogMistCount), {
      color: 0xd6dde2, size: looks.fogMistSize, opacity: looks.fogMistOpacity, renderOrder: 8,
    });
    this._mistData = [];
    this._mistInit = false;

    // Drought: warm dust motes drifting in dry air.
    this.dust = this._makePoints('weather-dust', Math.max(1, looks.droughtDustCount), {
      color: looks.droughtDustColor, size: looks.droughtDustSize, opacity: looks.droughtDustOpacity, renderOrder: 9,
    });
    this._dustInit = false;

    // Wildfire: dark smoke plumes and bright rising embers above the burning cells.
    this.smoke = this._makePoints('wildfire-smoke', Math.max(1, looks.smokeCount), {
      color: looks.smokeColor, size: looks.smokeSize, opacity: looks.smokeOpacity, renderOrder: 7,
    });
    this.embers = this._makePoints('wildfire-embers', Math.max(1, looks.emberCount), {
      color: looks.emberColor, size: looks.emberSize, opacity: looks.emberOpacity, renderOrder: 10,
    });
    this._smokeData = [];
    this._emberData = [];

    // Flood water: draped discs on the low meadows, with expanding ripple rings.
    this.waterGroup = new THREE.Group();
    this.waterGroup.name = 'flood-water';
    this.waterGroup.visible = false;
    for (const zone of this.w.flood.zones) {
      const mesh = new THREE.Mesh(this._drapedDisc(zone.x, zone.z, zone.radius, looks.waterLift), new THREE.MeshStandardMaterial({
        color: looks.waterColor,
        roughness: 0.25,
        metalness: 0,
        transparent: true,
        opacity: looks.waterOpacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        flatShading: true,
      }));
      mesh.renderOrder = 6;
      this.waterGroup.add(mesh);
    }
    this.waterRings = [];
    for (let k = 0; k < looks.waterRings; k++) {
      const ringGeo = new THREE.RingGeometry(0.82, 1, 28);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xcfe0ea, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.renderOrder = 7;
      ring.visible = false;
      this.waterGroup.add(ring);
      this.waterRings.push(ring);
    }
    this.scene.add(this.waterGroup);

    // Wildfire flames.
    const flameGeo = new THREE.ConeGeometry(looks.flameRadius, looks.flameHeight, 5, 1, true);
    flameGeo.translate(0, looks.flameHeight / 2, 0);
    this.flameMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide,
    });
    this.flames = new THREE.InstancedMesh(flameGeo, this.flameMat, Math.max(1, looks.flameMax));
    this.flames.name = 'wildfire-flames';
    this.flames.count = 0;
    this.flames.frustumCulled = false;
    this.flames.visible = false;
    this.flames.setColorAt(0, this._tmpA.setHex(looks.flameColor));
    this.scene.add(this.flames);

    // Track marks in snow.
    const trackGeo = new THREE.BoxGeometry(looks.trackWidth, 0.03, looks.trackLength);
    this.trackMat = new THREE.MeshBasicMaterial({
      color: looks.trackColor, transparent: true, opacity: 0.78,
    });
    this.tracksMesh = new THREE.InstancedMesh(trackGeo, this.trackMat, Math.max(1, looks.maxTracks));
    this.tracksMesh.name = 'snow-tracks';
    this.tracksMesh.count = 0;
    this.tracksMesh.frustumCulled = false;
    this.tracksMesh.visible = false;
    this.scene.add(this.tracksMesh);
    this._tracksDirty = true;
    if (g) g.shadowsOn = g.lowGraphics ? g.low.shadows : true;
  }

  // A flat disc that follows the real ground, so flood water sits on the meadow instead of cutting through it.
  _drapedDisc(cx, cz, radius, lift) {
    const rings = 4;
    const segs = 20;
    const positions = [cx, this.terrain.heightAt(cx, cz) + lift, cz];
    for (let r = 1; r <= rings; r++) {
      const rr = (r / rings) * radius;
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const x = cx + Math.cos(a) * rr;
        const z = cz + Math.sin(a) * rr;
        positions.push(x, this.terrain.heightAt(x, z) + lift, z);
      }
    }
    const indices = [];
    for (let s = 0; s < segs; s++) {
      indices.push(0, 1 + (s + 1) % segs, 1 + s);
    }
    for (let r = 1; r < rings; r++) {
      const inner = 1 + (r - 1) * segs;
      const outer = 1 + r * segs;
      for (let s = 0; s < segs; s++) {
        const s2 = (s + 1) % segs;
        indices.push(inner + s, inner + s2, outer + s, inner + s2, outer + s2, outer + s);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  _spawnRain(camX, camZ, factor) {
    const looks = this.looks;
    const count = Math.max(1, Math.round(looks.rainCount * factor));
    const arr = this.rainGeo.attributes.position.array;
    const radius = looks.rainRadius;
    const height = looks.rainHeight;
    for (let i = 0; i < looks.rainCount; i++) {
      const ix = i * 6;
      if (i >= count) {
        arr.fill(0, ix, ix + 6);
        continue;
      }
      const x = camX + (Math.random() * 2 - 1) * radius;
      const y = Math.random() * height;
      const z = camZ + (Math.random() * 2 - 1) * radius;
      arr[ix] = x; arr[ix + 1] = y; arr[ix + 2] = z;
      arr[ix + 3] = x; arr[ix + 4] = y - looks.rainStreakLength; arr[ix + 5] = z;
    }
    this.rainGeo.attributes.position.needsUpdate = true;
    this.rainGeo.setDrawRange(0, count * 2);
  }

  _spawnSnow(camX, camZ, factor) {
    const looks = this.looks;
    const count = Math.max(1, Math.round(looks.snowCount * factor));
    const arr = this.snow.geometry.attributes.position.array;
    const radius = looks.rainRadius;
    const height = looks.rainHeight;
    for (let i = 0; i < count; i++) {
      const ix = i * 3;
      arr[ix] = camX + (Math.random() * 2 - 1) * radius;
      arr[ix + 1] = Math.random() * height;
      arr[ix + 2] = camZ + (Math.random() * 2 - 1) * radius;
    }
    this.snow.geometry.attributes.position.needsUpdate = true;
    this.snow.geometry.setDrawRange(0, count);
  }

  _spawnAround(points, count, camX, camZ, radius, height, minY = 0.2) {
    const arr = points.geometry.attributes.position.array;
    for (let i = 0; i < count; i++) {
      const ix = i * 3;
      const x = camX + (Math.random() * 2 - 1) * radius;
      const z = camZ + (Math.random() * 2 - 1) * radius;
      arr[ix] = x;
      arr[ix + 1] = this.terrain.heightAt(x, z) + minY + Math.random() * height;
      arr[ix + 2] = z;
    }
  }

  _tintFor(current) {
    const l = this.looks;
    switch (current) {
      case 'rain': return { hex: l.rainTint, amount: l.rainTintAmount };
      case 'fog': return { hex: l.fogTint, amount: l.fogTintAmount };
      case 'snow': return { hex: l.snowTint, amount: l.snowTintAmount };
      case 'drought': return { hex: l.droughtTint, amount: l.droughtTintAmount };
      case 'flood': return { hex: l.floodTint, amount: l.floodTintAmount };
      case 'wildfire': return { hex: l.wildfireTint, amount: l.wildfireTintAmount };
      default: return null;
    }
  }

  _lightLook() {
    const l = this.looks;
    switch (this.current) {
      case 'rain': return { sun: l.rainSunMult, hemi: l.rainHemiMult, bg: l.rainBackground, blend: l.weatherBackgroundBlend };
      case 'fog': return { sun: l.fogSunMult, hemi: l.fogHemiMult, bg: l.fogBackground, blend: 0.85 };
      case 'snow': return { sun: l.snowSunMult, hemi: l.snowHemiMult, bg: l.snowBackground, blend: 0.5 };
      case 'drought': return { sun: l.droughtSunMult, hemi: l.droughtHemiMult, bg: l.droughtBackground, blend: 0.35 };
      case 'flood': return { sun: l.floodSunMult, hemi: l.floodHemiMult, bg: l.floodBackground, blend: l.weatherBackgroundBlend };
      case 'wildfire': return { sun: l.wildfireSunMult, hemi: l.wildfireHemiMult, bg: l.wildfireBackground, blend: 0.45 };
      default: return { sun: 1, hemi: 1, bg: l.droughtBackground, blend: 0 };
    }
  }

  // Called every frame after the day and night lighting has been applied.
  applyVisuals(dt, { lights, camera } = {}) {
    const l = this.looks;
    const season = this.seasonId();
    const blend = clamp01(dt * l.seasonBlendPerSecond);
    const factor = this._fxFactor();
    const low = factor < 1;

    // Ground colour: season colour, tinted by the map and then by the weather.
    const targetGround = this._tmpA.setHex(this.se.groundColors[season]);
    const mapTint = this.terrain?.map?.groundTint;
    if (mapTint) targetGround.multiply(this._tmpB.setRGB(mapTint[0], mapTint[1], mapTint[2]));
    const tint = this._tintFor(this.current);
    if (tint) {
      this._tmpB.setHex(tint.hex);
      targetGround.lerp(this._tmpB, tint.amount);
    }
    const treeTarget = this._tmpA.setHex(this.se.treeColors[season]);
    if (!this._visualInit) {
      this._groundColor.copy(targetGround);
      this._treeColor.copy(treeTarget);
      this._visualInit = true;
    } else {
      this._groundColor.lerp(targetGround, blend);
      this._treeColor.lerp(treeTarget, blend);
    }
    if (this.terrain?.mesh?.material?.color) {
      this.terrain.mesh.material.color.copy(this._groundColor);
    }

    // Tree colours follow the season. Burnt trees stay dark.
    if (this.foliage && this.trees.length > 0) {
      for (let i = 0; i < this.trees.length; i++) {
        const t = this.trees[i];
        if (!t.alive) continue;
        this._tmpB.copy(this._treeColor).multiplyScalar(t.shade);
        this.foliage.setColorAt(i, this._tmpB);
      }
      if (this.foliage.instanceColor) this.foliage.instanceColor.needsUpdate = true;
    }

    // Sky, sun, background and real fog.
    const look = this._lightLook();
    let sunMult = look.sun;
    let hemiMult = look.hemi;
    let bgBlend = look.blend;
    if (this.pending) {
      const progress = clamp01(1 - Math.max(0, this.pending.at - this.clock) / this.w.warningSeconds);
      const dark = 1 - l.warningDarken * progress;
      sunMult *= dark;
      hemiMult *= dark;
      bgBlend = Math.max(bgBlend, 0.5 * progress);
    }
    if (lights) {
      if (lights.sun) lights.sun.intensity *= sunMult;
      if (lights.hemisphere) lights.hemisphere.intensity *= hemiMult;
      const scene = lights.scene || this.scene;
      if (scene && scene.background && scene.background.isColor && bgBlend > 0) {
        this._tmpA.setHex(look.bg);
        scene.background.lerp(this._tmpA, bgBlend);
      }
    }
    // Fog weather is thick. Snow gets a white haze, and every other time a light haze adds depth.
    const haze = l.baseHaze;
    if (this.current === 'fog') {
      if (!this.scene.fog) this.scene.fog = new THREE.Fog(l.fogBackground, l.fogNear, l.fogFar);
      this.scene.fog.color.setHex(l.fogBackground);
      this.scene.fog.near = l.fogNear;
      this.scene.fog.far = l.fogFar;
    } else if (this.current === 'snow' && l.snowFogFar) {
      if (!this.scene.fog) this.scene.fog = new THREE.Fog(l.snowFogColor, l.snowFogNear, l.snowFogFar);
      this.scene.fog.color.setHex(l.snowFogColor);
      this.scene.fog.near = l.snowFogNear;
      this.scene.fog.far = l.snowFogFar;
    } else if (haze && haze.enabled && !low) {
      if (!this.scene.fog) this.scene.fog = new THREE.Fog(haze.color, haze.near, haze.far);
      this.scene.fog.color.setHex(haze.color);
      this.scene.fog.near = haze.near;
      this.scene.fog.far = haze.far;
    } else if (this.scene.fog) {
      this.scene.fog = null;
    }

    // Track the middle of the view so weather always surrounds what the player is looking at.
    const camX = camera?.target?.x ?? camera?.camera?.position?.x ?? camera?.position?.x ?? 0;
    const camZ = camera?.target?.z ?? camera?.camera?.position?.z ?? camera?.position?.z ?? 0;
    const radius = l.rainRadius;
    const height = l.rainHeight;

    // Rain streaks (also during a flood).
    const rainLook = this.current === 'rain' || this.current === 'flood';
    const snowLook = this.current === 'snow';
    const rainCount = Math.max(1, Math.round(l.rainCount * factor));
    const snowCount = Math.max(1, Math.round(l.snowCount * factor));
    if (!rainLook) {
      if (this.rain.visible) this.rain.visible = false;
      this._rainInit = false;
    } else {
      if (!this._rainInit) {
        this._rainInit = true;
        this._spawnRain(camX, camZ, factor);
      }
      const arr = this.rainGeo.attributes.position.array;
      const len = l.rainStreakLength;
      const wind = l.rainWind;
      const slant = l.rainSlant;
      for (let i = 0; i < rainCount; i++) {
        const ix = i * 6;
        arr[ix] += wind * l.rainSpeed * dt;
        arr[ix + 1] -= l.rainSpeed * dt;
        arr[ix + 2] += slant * l.rainSpeed * dt;
        if (arr[ix + 1] < -1.5 || Math.abs(arr[ix] - camX) > radius * 1.4 || Math.abs(arr[ix + 2] - camZ) > radius * 1.4) {
          arr[ix] = camX + (Math.random() * 2 - 1) * radius;
          arr[ix + 1] = height * (0.6 + Math.random() * 0.4);
          arr[ix + 2] = camZ + (Math.random() * 2 - 1) * radius;
        }
        arr[ix + 3] = arr[ix] - wind * len * 2.2;
        arr[ix + 4] = arr[ix + 1] - len;
        arr[ix + 5] = arr[ix + 2] - slant * len * 2.2;
      }
      this.rainGeo.attributes.position.needsUpdate = true;
      this.rainGeo.setDrawRange(0, rainCount * 2);
      this.rainMat.opacity = l.particleOpacityRain;
      this.rain.visible = true;
    }

    // Snow flakes.
    if (!snowLook) {
      if (this.snow.visible) this.snow.visible = false;
      this._snowInit = false;
    } else {
      if (!this._snowInit) {
        this._snowInit = true;
        this._spawnSnow(camX, camZ, factor);
      }
      const arr = this.snow.geometry.attributes.position.array;
      for (let i = 0; i < snowCount; i++) {
        const ix = i * 3;
        arr[ix + 1] -= l.snowSpeed * dt;
        arr[ix] += Math.sin(this.clock * 0.8 + i * 1.7) * l.snowDrift * dt;
        arr[ix + 2] += Math.cos(this.clock * 0.6 + i * 0.9) * l.snowDrift * dt;
        const out = arr[ix + 1] < -1.5 ||
          Math.abs(arr[ix] - camX) > radius * 1.35 || Math.abs(arr[ix + 2] - camZ) > radius * 1.35;
        if (out) {
          arr[ix] = camX + (Math.random() * 2 - 1) * radius;
          arr[ix + 1] = height * (0.55 + Math.random() * 0.45);
          arr[ix + 2] = camZ + (Math.random() * 2 - 1) * radius;
        }
      }
      this.snow.geometry.attributes.position.needsUpdate = true;
      this.snow.geometry.setDrawRange(0, snowCount);
      this.snow.visible = true;
    }

    // Fog weather mist sheets.
    const mistCount = Math.max(1, Math.round(l.fogMistCount * factor));
    if (this.current !== 'fog') {
      if (this.mist.visible) this.mist.visible = false;
      this._mistInit = false;
    } else {
      const arr = this.mist.geometry.attributes.position.array;
      if (!this._mistInit) {
        this._mistInit = true;
        this._mistData = [];
        this._spawnAround(this.mist, mistCount, camX, camZ, radius * 0.9, height * 0.55, l.fogMistLift);
        for (let i = 0; i < mistCount; i++) {
          this._mistData.push({
            vx: (Math.random() * 2 - 1) * l.fogMistDrift,
            vz: (Math.random() * 2 - 1) * l.fogMistDrift,
            base: arr[i * 3 + 1],
            phase: Math.random() * Math.PI * 2,
          });
        }
      }
      const px = Math.max(0.2, dt);
      for (let i = 0; i < mistCount; i++) {
        const ix = i * 3;
        const d = this._mistData[i];
        if (!d) continue;
        arr[ix] += d.vx * Math.min(px, 0.1);
        arr[ix + 2] += d.vz * Math.min(px, 0.1);
        arr[ix + 1] = d.base + Math.sin(this.clock * 0.25 + d.phase) * 0.35;
        if (Math.abs(arr[ix] - camX) > radius * 1.2 || Math.abs(arr[ix + 2] - camZ) > radius * 1.2) {
          arr[ix] = camX + (Math.random() * 2 - 1) * radius * 0.85;
          arr[ix + 2] = camZ + (Math.random() * 2 - 1) * radius * 0.85;
          arr[ix + 1] = this.terrain.heightAt(arr[ix], arr[ix + 2]) + l.fogMistLift + Math.random() * height * 0.5;
          d.base = arr[ix + 1];
        }
      }
      this.mist.geometry.attributes.position.needsUpdate = true;
      this.mist.geometry.setDrawRange(0, mistCount);
      this.mist.visible = true;
    }

    // Drought dust motes.
    const dustCount = Math.max(1, Math.round(l.droughtDustCount * factor));
    if (this.current !== 'drought') {
      if (this.dust.visible) this.dust.visible = false;
      this._dustInit = false;
    } else {
      if (!this._dustInit) {
        this._dustInit = true;
        this._spawnAround(this.dust, dustCount, camX, camZ, radius * 0.8, 7, 0.4);
      }
      const arr = this.dust.geometry.attributes.position.array;
      const step = Math.min(0.1, dt);
      for (let i = 0; i < dustCount; i++) {
        const ix = i * 3;
        arr[ix] += l.droughtDustDrift * step * (0.6 + 0.4 * Math.sin(this.clock * 0.5 + i));
        arr[ix + 1] += l.droughtDustRise * step * Math.sin(this.clock * 0.7 + i * 1.3);
        arr[ix + 2] += l.droughtDustDrift * 0.4 * step * Math.cos(this.clock * 0.4 + i);
        if (Math.abs(arr[ix] - camX) > radius * 1.1) {
          arr[ix] = camX - radius * 1.05 * Math.sign(l.droughtDustDrift || 1);
          arr[ix + 2] = camZ + (Math.random() * 2 - 1) * radius * 0.8;
          arr[ix + 1] = this.terrain.heightAt(arr[ix], arr[ix + 2]) + 0.4 + Math.random() * 7;
        }
      }
      this.dust.geometry.attributes.position.needsUpdate = true;
      this.dust.geometry.setDrawRange(0, dustCount);
      this.dust.visible = true;
    }

    // Flood water: draped discs and ripple rings.
    this.waterGroup.visible = this.current === 'flood';
    if (this.waterGroup.visible) {
      const pulse = l.waterOpacity * (0.9 + 0.1 * Math.sin(this.clock * 1.6));
      for (const mesh of this.waterGroup.children) {
        if (mesh.material && mesh.geometry && mesh.geometry.type === 'RingGeometry') continue;
        mesh.material.opacity = pulse;
      }
      const rings = this.waterRings || [];
      const zoneCount = this.w.flood.zones.length;
      for (let k = 0; k < rings.length; k++) {
        const ring = rings[k];
        if (zoneCount === 0) { ring.visible = false; continue; }
        const zone = this.w.flood.zones[(k + Math.floor(this.clock * 0.2)) % zoneCount];
        const phase = (this.clock * 0.45 + k / rings.length) % 1;
        const rr = 1.2 + phase * (zone.radius * 0.78);
        ring.visible = true;
        ring.position.set(zone.x, this.terrain.heightAt(zone.x, zone.z) + l.waterLift + 0.03, zone.z);
        ring.scale.set(rr, 1, rr);
        ring.material.opacity = (1 - phase) * 0.4;
      }
    }

    // Wildfire flames, smoke and embers.
    if (this.cells.length > 0) {
      const n = Math.min(this.cells.length, l.flameMax);
      for (let i = 0; i < n; i++) {
        const c = this.cells[i];
        const flick = 0.75 + 0.25 * Math.sin(this.clock * 9 + c.x * 3.1 + c.z);
        const sway = 0.8 + 0.3 * Math.sin(this.clock * 7 + i * 1.3);
        this._dummy.position.set(c.x, this.terrain.heightAt(c.x, c.z) + l.flameLift, c.z);
        this._dummy.rotation.set(0, (c.x + c.z) * 0.7, 0);
        this._dummy.scale.set(sway, flick, sway);
        this._dummy.updateMatrix();
        this.flames.setMatrixAt(i, this._dummy.matrix);
        this.flames.setColorAt(i, this._tmpA.setHex(i % 2 === 0 ? l.flameColor : 0xffd35a));
      }
      this.flames.count = n;
      this.flames.visible = true;
      this.flames.instanceMatrix.needsUpdate = true;
      if (this.flames.instanceColor) this.flames.instanceColor.needsUpdate = true;

      // Smoke plumes.
      const smokeCount = Math.max(1, Math.round(l.smokeCount * factor));
      const sArr = this.smoke.geometry.attributes.position.array;
      while (this._smokeData.length < smokeCount) {
        this._smokeData.push({ life: 0, maxLife: l.smokeLife * (0.7 + Math.random() * 0.6), vx: 0, vz: 0 });
      }
      const step = Math.min(0.1, dt);
      for (let i = 0; i < smokeCount; i++) {
        const d = this._smokeData[i];
        const ix = i * 3;
        d.life -= step;
        if (d.life <= 0) {
          const c = this.cells[Math.floor(Math.random() * this.cells.length)];
          const jx = (Math.random() * 2 - 1) * 1.1;
          const jz = (Math.random() * 2 - 1) * 1.1;
          sArr[ix] = c.x + jx;
          sArr[ix + 1] = this.terrain.heightAt(c.x, c.z) + 1.0 + Math.random() * 0.6;
          sArr[ix + 2] = c.z + jz;
          d.life = d.maxLife;
          d.maxLife = l.smokeLife * (0.7 + Math.random() * 0.6);
          d.vx = (Math.random() * 2 - 1) * l.smokeDrift;
          d.vz = (Math.random() * 2 - 1) * l.smokeDrift;
        } else {
          sArr[ix] += d.vx * step;
          sArr[ix + 1] += l.smokeRise * step * (0.7 + 0.3 * Math.sin(this.clock * 2 + i));
          sArr[ix + 2] += d.vz * step;
        }
      }
      this.smoke.geometry.attributes.position.needsUpdate = true;
      this.smoke.geometry.setDrawRange(0, smokeCount);
      this.smoke.visible = true;

      // Embers.
      const emberCount = Math.max(1, Math.round(l.emberCount * factor));
      const eArr = this.embers.geometry.attributes.position.array;
      while (this._emberData.length < emberCount) {
        this._emberData.push({ life: 0, maxLife: l.emberLife, vx: 0, vy: 0, vz: 0 });
      }
      for (let i = 0; i < emberCount; i++) {
        const d = this._emberData[i];
        const ix = i * 3;
        d.life -= step;
        if (d.life <= 0) {
          const c = this.cells[Math.floor(Math.random() * this.cells.length)];
          eArr[ix] = c.x + (Math.random() * 2 - 1) * 0.9;
          eArr[ix + 1] = this.terrain.heightAt(c.x, c.z) + 0.4 + Math.random() * 0.8;
          eArr[ix + 2] = c.z + (Math.random() * 2 - 1) * 0.9;
          d.life = l.emberLife * (0.6 + Math.random() * 0.7);
          d.maxLife = d.life;
          d.vx = (Math.random() * 2 - 1) * 0.8;
          d.vy = l.emberRise * (0.6 + Math.random() * 0.6);
          d.vz = (Math.random() * 2 - 1) * 0.8;
        } else {
          eArr[ix] += (d.vx + Math.sin(this.clock * 6 + i) * 0.5) * step;
          eArr[ix + 1] += d.vy * step;
          eArr[ix + 2] += (d.vz + Math.cos(this.clock * 5 + i) * 0.5) * step;
        }
      }
      this.embers.geometry.attributes.position.needsUpdate = true;
      this.embers.geometry.setDrawRange(0, emberCount);
      this.embers.visible = true;
    } else {
      if (this.flames.visible) {
        this.flames.count = 0;
        this.flames.visible = false;
      }
      if (this.smoke.visible) this.smoke.visible = false;
      if (this.embers.visible) this.embers.visible = false;
      this._smokeData = [];
      this._emberData = [];
    }

    // Snow tracks.
    if (this._tracksDirty) {
      this._tracksDirty = false;
      const n = Math.min(this.tracks.length, l.maxTracks);
      for (let i = 0; i < n; i++) {
        const t = this.tracks[i];
        this._dummy.position.set(t.x, this.terrain.heightAt(t.x, t.z) + l.trackLift, t.z);
        this._dummy.rotation.set(0, t.a, 0);
        this._dummy.scale.set(1, 1, 1);
        this._dummy.updateMatrix();
        this.tracksMesh.setMatrixAt(i, this._dummy.matrix);
      }
      this.tracksMesh.count = n;
      this.tracksMesh.visible = n > 0;
      this.tracksMesh.instanceMatrix.needsUpdate = true;
    }
  }
}
