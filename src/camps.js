import * as THREE from '../vendor/three.module.min.js';

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function integer(value) {
  return finite(value) && Number.isInteger(value);
}

// Update 7: Roman camps, their growth, supplies, roads, carts, raids, anger and alarms.
// Camps sit on steep edge hills that the town cannot build on. Attacking forces come from
// camps, and each camp can only house and send as many soldiers as its stage allows.
export class CampSystem {
  constructor({ scene, terrain, nav, settings, unitSystem, town, combat, notify, onMajorEvent }) {
    this.scene = scene;
    this.terrain = terrain;
    this.nav = nav;
    this.settings = settings;
    this.unitSystem = unitSystem;
    this.town = town;
    this.combat = combat;
    this.cb = { notify: notify || (() => {}), onMajorEvent: onMajorEvent || (() => {}) };
    this.c = settings.camps;
    this.stages = this.c.stages;
    this.dayLength = settings.town.dayLengthSeconds;

    this.sites = [];
    this.camps = [];
    this.nextCampId = 1;
    this.nextCartId = 1;
    this.anger = 0;
    this.forceMarchAt = null;
    this.testReveal = false;
    // Update 8: weather changes for rain, snow and the seasons, set by main.
    this.weather = null;

    this.world = new THREE.Group();
    this.world.name = 'roman-camps';
    scene.add(this.world);

    this._materials = new Map();
    this.geos = {
      box: new THREE.BoxGeometry(1, 1, 1),
      pyramid: this._pyramidGeometry(),
      cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 8),
    };

    this.markers = new THREE.Group();
    this.markers.name = 'camp-markers';
    this.markers.visible = false;
    scene.add(this.markers);
    this._markerRefreshAt = -Infinity;
  }

  // ---------- Small helpers ----------

  _pyramidGeometry() {
    const w = 0.5;
    const d = 0.5;
    const a = [-w, 0, -d];
    const b = [w, 0, -d];
    const c = [w, 0, d];
    const e = [-w, 0, d];
    const apex = [0, 1, 0];
    const vertices = [...a, ...apex, ...b, ...b, ...apex, ...c, ...c, ...apex, ...e, ...e, ...apex, ...a];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.computeVertexNormals();
    return geometry;
  }

  _material(color) {
    let material = this._materials.get(color);
    if (!material) {
      material = new THREE.MeshStandardMaterial({ color, roughness: 0.95, metalness: 0, flatShading: true });
      this._materials.set(color, material);
    }
    return material;
  }

  _groundMin(x, z, hw, hd) {
    const t = this.terrain;
    return Math.min(
      t.heightAt(x, z),
      t.heightAt(x - hw, z - hd), t.heightAt(x + hw, z - hd),
      t.heightAt(x - hw, z + hd), t.heightAt(x + hw, z + hd),
    );
  }

  _part(group, kind, color, x, y, z, sx, sy, sz, rotY = 0) {
    const mesh = new THREE.Mesh(this.geos[kind], this._material(color));
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    if (rotY) mesh.rotation.y = rotY;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }

  _dirToTown(camp) {
    const center = this.combat._hall() || { x: 0, z: 4 };
    const dx = center.x - camp.x;
    const dz = center.z - camp.z;
    const len = Math.hypot(dx, dz) || 1;
    return { x: dx / len, z: dz / len, len };
  }

  stageOf(camp) {
    return this.stages[Math.max(0, Math.min(this.stages.length - 1, camp.stage || 0))];
  }

  _siteMaxStage(camp) {
    const site = this.sites.find((s) => s.id === camp.siteId);
    const max = site && integer(site.maxStage) ? site.maxStage : this.c.siteMaxStage;
    return Math.max(0, Math.min(this.stages.length - 1, max));
  }

  getCamp(id) {
    if (id === null || id === undefined) return null;
    return this.camps.find((camp) => camp.id === id) || null;
  }

  living() {
    return this.camps.filter((camp) => !camp.destroyed);
  }

  livingCount() {
    return this.living().length;
  }

  // ---------- New game, legacy and save/load ----------

  _chooseSites() {
    const pool = this.c.candidates.map((candidate) => ({
      id: candidate.id, name: candidate.name, x: candidate.x, z: candidate.z,
      maxStage: this.c.siteMaxStage, foundAt: null,
    }));
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const count = Math.min(this.c.sitesPerGame, pool.length);
    const chosen = pool.slice(0, count);
    chosen.sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
    return chosen;
  }

  // Removes the camps of the old world. On a save load the Romans come from the save, so
  // keepRomans is set and only the old camp meshes, sites and carts are cleared.
  _clearWorld(keepRomans = false) {
    if (!keepRomans) {
      for (const unit of this.unitSystem.units.slice()) {
        if (unit.isRoman && unit.campId) this.unitSystem.removeUnit(unit);
      }
    }
    for (const camp of this.camps) {
      if (camp.group && camp.group.parent) camp.group.parent.remove(camp.group);
    }
    this.camps = [];
    this.sites = [];
    this.anger = 0;
    this.forceMarchAt = null;
    this.nextCartId = 1;
    this._clearMarkers();
  }

  resetNewGame() {
    this._clearWorld();
    this.nextCampId = 1;
    this.sites = this._chooseSites();
    if (this.sites.length > 0) {
      this._makeCamp(this.sites[0], 0, 0, { supplies: this.c.growth.startSupplies });
    }
  }

  captureState() {
    return {
      sites: this.sites.map((site) => ({
        id: site.id, name: site.name, x: site.x, z: site.z,
        maxStage: site.maxStage, foundAt: finite(site.foundAt) ? site.foundAt : null,
      })),
      camps: this.camps.map((camp) => ({
        id: camp.id, siteId: camp.siteId, siteName: camp.siteName, x: camp.x, z: camp.z,
        stage: camp.stage, hp: camp.hp, maxHp: camp.maxHp, supplies: camp.supplies,
        structures: camp.structures, roads: camp.roads,
        structureProgress: camp.structureProgress, roadProgress: camp.roadProgress,
        upgradeProgress: camp.upgradeProgress,
        destroyed: camp.destroyed, destroyedAt: camp.destroyedAt, returnAt: camp.returnAt,
        burning: camp.burning, burnRemaining: camp.burnRemaining,
        alarmAt: camp.alarmAt, alarmCause: camp.alarmCause, alarmFired: Boolean(camp.alarmFired),
        cartTimer: finite(camp.cartTimer) ? camp.cartTimer : 0,
        heldNotified: Boolean(camp.heldNotified),
        carts: camp.carts.map((cart) => ({
          id: cart.id, x: cart.x, z: cart.z, returning: Boolean(cart.returning),
          health: cart.health, maxHealth: cart.maxHealth, cargo: cart.cargo,
        })),
      })),
      nextCampId: this.nextCampId,
      nextCartId: this.nextCartId,
      anger: this.anger,
      forceMarchAt: this.forceMarchAt,
    };
  }

  applyState(state) {
    this._clearWorld(true);
    if (!state || !Array.isArray(state.sites) || !Array.isArray(state.camps) || state.sites.length === 0) {
      this.restoreLegacy();
      return;
    }
    this.sites = state.sites.map((site) => ({
      id: String(site.id), name: String(site.name), x: site.x, z: site.z,
      maxStage: integer(site.maxStage) ? Math.max(0, Math.min(this.stages.length - 1, site.maxStage)) : this.c.siteMaxStage,
      foundAt: finite(site.foundAt) ? site.foundAt : null,
    }));
    this.anger = finite(state.anger) ? Math.max(0, Math.min(this.c.anger.max, state.anger)) : 0;
    this.forceMarchAt = finite(state.forceMarchAt) ? state.forceMarchAt : null;
    this.nextCartId = integer(state.nextCartId) && state.nextCartId > 0 ? state.nextCartId : 1;
    let maxId = 0;
    for (const sc of state.camps) {
      const site = this.sites.find((entry) => entry.id === sc.siteId) || this.sites[0];
      const stageIndex = Math.max(0, Math.min(this.stages.length - 1, integer(sc.stage) ? sc.stage : 0));
      const stage = this.stages[stageIndex];
      const camp = {
        id: integer(sc.id) && sc.id > 0 ? sc.id : ++maxId,
        siteId: site.id, siteName: site.name,
        x: finite(sc.x) ? sc.x : site.x, z: finite(sc.z) ? sc.z : site.z,
        stage: stageIndex,
        maxHp: finite(sc.maxHp) && sc.maxHp > 0 ? sc.maxHp : stage.health,
        hp: finite(sc.hp) ? Math.max(0, Math.min(finite(sc.maxHp) && sc.maxHp > 0 ? sc.maxHp : stage.health, sc.hp)) : stage.health,
        supplies: finite(sc.supplies) ? Math.max(0, Math.min(this.c.growth.maxSupplies, sc.supplies)) : this.c.growth.startSupplies,
        structures: integer(sc.structures) ? Math.max(0, Math.min(stage.maxStructures, sc.structures)) : this.c.growth.seedStructuresByStage[stageIndex],
        roads: integer(sc.roads) ? Math.max(0, Math.min(stage.maxRoads, sc.roads)) : this.c.growth.seedRoadsByStage[stageIndex],
        structureProgress: finite(sc.structureProgress) ? sc.structureProgress : 0,
        roadProgress: finite(sc.roadProgress) ? sc.roadProgress : 0,
        upgradeProgress: finite(sc.upgradeProgress) ? sc.upgradeProgress : 0,
        destroyed: Boolean(sc.destroyed), destroyedAt: finite(sc.destroyedAt) ? sc.destroyedAt : null,
        returnAt: finite(sc.returnAt) ? sc.returnAt : null,
        burning: Boolean(sc.burning) && !sc.destroyed,
        burnRemaining: finite(sc.burnRemaining) ? Math.max(0, sc.burnRemaining) : 0,
        alarmAt: finite(sc.alarmAt) ? sc.alarmAt : null,
        alarmCause: typeof sc.alarmCause === 'string' ? sc.alarmCause : 'camp',
        alarmFired: Boolean(sc.alarmFired),
        cartTimer: finite(sc.cartTimer) ? Math.max(0, sc.cartTimer) : 0,
        heldNotified: Boolean(sc.heldNotified),
        carts: [], guardSpots: [], raidSpot: null, reinforceTimer: 0, burnStructureTimer: 2.5,
      };
      if (camp.destroyed) {
        camp.hp = 0; camp.burning = false; camp.burnRemaining = 0; camp.alarmAt = null;
        if (camp.returnAt === null) camp.returnAt = this.town.time + this.c.campReturn.delayDays * this.dayLength;
      }
      this.nextCampId = Math.max(this.nextCampId, camp.id + 1);
      this.camps.push(camp);
      if (!camp.destroyed) {
        this._ensureGuardSpots(camp);
        // Bind garrison units that were loaded with this camp id.
        const loaded = this.unitSystem.units.filter((u) => u.isRoman && u.campId === camp.id && !u.dead);
        loaded.forEach((unit, index) => {
          unit.isCampGarrison = true;
          if (!unit.guardSpot) {
            const spot = camp.guardSpots[index % Math.max(1, camp.guardSpots.length)] || { x: camp.x, z: camp.z };
            unit.guardSpot = { x: spot.x, z: spot.z };
          }
        });
        if (Array.isArray(sc.carts)) {
          for (const cartData of sc.carts) {
            if (!finite(cartData.x) || !finite(cartData.z)) continue;
            this._spawnCartFromData(camp, cartData);
          }
        }
      }
      this._rebuildMesh(camp);
    }
    if (this.camps.length === 0) this.restoreLegacy();
  }

  // Old saves (Update 6 and earlier) have no camps. Start with one camp sized to the wave reached.
  restoreLegacy() {
    this._clearWorld(true);
    this.nextCampId = 1;
    if (this.sites.length === 0) this.sites = this._chooseSites();
    if (this.sites.length === 0) return;
    const wave = this.combat.wave || 0;
    const stageIndex = wave <= 0 ? 0 : wave <= 2 ? 1 : wave <= 5 ? 2 : 3;
    const camp = this._makeCamp(this.sites[0], stageIndex, this.town.time, {
      supplies: Math.max(this.c.growth.startSupplies, 50),
      noNotify: true,
    });
    this.nextCampId = Math.max(this.nextCampId, camp.id + 1);
  }

  // ---------- Camps ----------

  _makeCamp(site, stageIndex, now, options = {}) {
    const stage = this.stages[Math.max(0, Math.min(this.stages.length - 1, stageIndex))];
    const index = this.stages.indexOf(stage);
    const camp = {
      id: this.nextCampId++,
      siteId: site.id, siteName: site.name, x: site.x, z: site.z,
      stage: index,
      hp: stage.health, maxHp: stage.health,
      supplies: options.supplies ?? this.c.growth.startSupplies,
      structures: options.structures ?? Math.min(stage.maxStructures, this.c.growth.seedStructuresByStage[index]),
      roads: options.roads ?? Math.min(stage.maxRoads, this.c.growth.seedRoadsByStage[index]),
      structureProgress: 0, roadProgress: 0, upgradeProgress: 0,
      destroyed: false, destroyedAt: null, returnAt: null,
      burning: false, burnRemaining: 0, burnStructureTimer: 2.5,
      alarmAt: null, alarmCause: 'camp', alarmFired: false,
      cartTimer: stage.carts ? (stage.cartEveryDays || 0.7) * this.dayLength * 0.5 : 0,
      carts: [], guardSpots: [], raidSpot: null, reinforceTimer: 0, heldNotified: false,
      group: null,
    };
    site.foundAt = null;
    this.camps.push(camp);
    if (!options.noGarrison) this._syncGarrison(camp);
    this._rebuildMesh(camp);
    return camp;
  }

  _foundCamp(site, stageIndex, now, options = {}) {
    const camp = this._makeCamp(site, stageIndex, now, options);
    if (!options.quiet) {
      this.cb.notify?.(`A new Roman ${this.stageOf(camp).label.toLowerCase()} has formed at the ${camp.siteName} site.`, 'error');
      this.cb.onMajorEvent?.('campFounded', camp);
    }
    return camp;
  }

  _reviveCamp(camp, stageIndex, now, options = {}) {
    const index = Math.max(0, Math.min(this.stages.length - 1, stageIndex));
    const stage = this.stages[index];
    camp.stage = index;
    camp.maxHp = stage.health;
    camp.hp = stage.health;
    camp.supplies = options.supplies ?? this.c.growth.startSupplies;
    camp.structures = Math.min(stage.maxStructures, this.c.growth.seedStructuresByStage[index]);
    camp.roads = Math.min(stage.maxRoads, this.c.growth.seedRoadsByStage[index]);
    camp.structureProgress = 0; camp.roadProgress = 0; camp.upgradeProgress = 0;
    camp.destroyed = false; camp.destroyedAt = null; camp.returnAt = null;
    camp.burning = false; camp.burnRemaining = 0;
    camp.alarmAt = null; camp.alarmCause = 'camp'; camp.alarmFired = false;
    camp.heldNotified = false; camp.reinforceTimer = 0; camp.raidSpot = null; camp.guardSpots = [];
    camp.cartTimer = stage.carts ? (stage.cartEveryDays || 0.7) * this.dayLength * 0.5 : 0;
    const site = this.sites.find((entry) => entry.id === camp.siteId);
    if (site) site.foundAt = null;
    this._syncGarrison(camp);
    this._rebuildMesh(camp);
    return camp;
  }

  _growCamp(camp, nextStage, now, quiet = false) {
    const stage = this.stages[Math.max(0, Math.min(this.stages.length - 1, nextStage))];
    camp.stage = this.stages.indexOf(stage);
    camp.maxHp = stage.health;
    camp.hp = stage.health;
    camp.upgradeProgress = 0;
    camp.structures = Math.min(stage.maxStructures, Math.max(camp.structures, this.c.growth.seedStructuresByStage[camp.stage]));
    camp.roads = Math.min(stage.maxRoads, Math.max(camp.roads, this.c.growth.seedRoadsByStage[camp.stage]));
    camp.guardSpots = [];
    camp.raidSpot = null;
    this._ensureGuardSpots(camp);
    this._syncGarrison(camp);
    this._rebuildMesh(camp);
    if (!quiet) {
      this.cb.notify?.(`The Roman camp at the ${camp.siteName} site has grown into a ${stage.label.toLowerCase()}.`, 'error');
      this.cb.onMajorEvent?.('campGrew', camp);
    }
  }

  _destroyCamp(camp, cause, source = null) {
    if (!camp || camp.destroyed) return;
    const now = this.town.time;
    const label = this.stageOf(camp).label.toLowerCase();
    camp.destroyed = true;
    camp.destroyedAt = now;
    camp.hp = 0;
    camp.burning = false;
    camp.burnRemaining = 0;
    camp.alarmAt = null;
    camp.alarmFired = false;
    camp.heldNotified = false;
    camp.returnAt = now + this.c.campReturn.delayDays * this.dayLength;
    for (const cart of camp.carts.slice()) this._removeCart(camp, cart);
    for (const unit of this.unitSystem.units.slice()) {
      if (unit.campId === camp.id) {
        this.unitSystem.removeUnit(unit);
        this.combat.scouting?.onUnitRemoved?.(unit);
      }
    }
    for (const unit of this.unitSystem.units) {
      if (unit.campTask && unit.campTask.campId === camp.id) unit.campTask = null;
    }
    this._rebuildMesh(camp);
    const verb = cause === 'burn' ? 'burned down' : 'destroyed';
    this.cb.notify?.(`The Roman ${label} at the ${camp.siteName} site was ${verb}!`, 'info');
    this._addAnger(this.c.anger.destroyCamp);
    // Update 9: destroying a camp raises town spirit.
    this.combat.morale?.onCampDestroyed?.(camp, cause);
    // Update 12: camp records and the first-camp milestone.
    this.records?.onCampDestroyed?.(camp);
    this.cb.onMajorEvent?.('campDestroyed', camp);
    if (this.livingCount() === 0) {
      this.forceMarchAt = now + this.c.campReturn.forceMarchDelayDays * this.dayLength;
      this.cb.notify?.('Every Roman camp is destroyed! New Roman forces march in from the map edge.', 'error');
    }
  }

  // Something the town put on a camp site: a building on it, or soldiers holding it.
  _blockedAt(x, z, radius) {
    const buildingPad = this.c.campReturn.buildingPad;
    for (const b of this.town.buildings) {
      if (b.health <= 0) continue;
      const dx = Math.max(0, Math.abs(b.x - x) - b.width / 2);
      const dz = Math.max(0, Math.abs(b.z - z) - b.depth / 2);
      if (Math.hypot(dx, dz) <= radius + buildingPad) return { by: 'building', ref: b };
    }
    const garrisonRadius = radius + this.c.campReturn.garrisonPad;
    for (const unit of this.unitSystem.units) {
      if (unit.dead || unit.wounded || unit.team !== 'town' || !unit.soldierType) continue;
      if (unit.returningToWork || unit.inTraining) continue;
      if (Math.hypot(unit.x - x, unit.z - z) <= garrisonRadius) return { by: 'soldiers', ref: unit };
    }
    return null;
  }

  _siteBlocked(camp) {
    return this._blockedAt(camp.x, camp.z, this.stageOf(camp).radius);
  }

  // The town cannot place buildings on a living camp.
  blocksBuildAt(x, z) {
    for (const camp of this.camps) {
      if (camp.destroyed) continue;
      if (Math.hypot(x - camp.x, z - camp.z) <= this.stageOf(camp).radius + 1.5) return true;
    }
    return false;
  }

  // ---------- Supplies, capacity and wave recruiting ----------

  supplyFactor(camp) {
    const min = this.c.growth.minSupplies;
    if (camp.supplies >= min) return 1;
    const low = this.c.growth.starvingCapacityFactor;
    return Math.max(low, low + (1 - low) * (camp.supplies / Math.max(0.001, min)));
  }

  effectiveCapacity(camp) {
    const stage = this.stageOf(camp);
    if (!stage.sendsWaves) return 0;
    return Math.max(0, Math.round(stage.capacity * this.supplyFactor(camp)));
  }

  waveCapacity() {
    let total = 0;
    for (const camp of this.camps) {
      if (!camp.destroyed) total += this.effectiveCapacity(camp);
    }
    return total;
  }

  _freeSite() {
    const marchRadius = this.stages[Math.min(1, this.stages.length - 1)].radius;
    return this.sites.find((site) => !this.camps.some((camp) => camp.siteId === site.id)
      && !this._blockedAt(site.x, site.z, marchRadius));
  }

  noteShortfall(wanted, capacity, now) {
    if (this.sites.length === 0) return;
    const empty = this._freeSite();
    if (!empty || empty.foundAt !== null) return;
    empty.foundAt = now + this.c.growth.foundingDelayDays * this.dayLength;
    this.cb.notify?.(`The Roman camps are too small for their army. A new camp is being founded at the ${empty.name} site.`, 'error');
  }

  // Used by the "Attack now" test button so a first attack is possible before the first camp grows.
  ensureTestCapacity(now) {
    const living = this.living();
    if (living.length === 0) return false;
    if (this.waveCapacity() > 0) return true;
    living.sort((a, b) => b.stage - a.stage);
    const camp = living[0];
    const next = Math.min(this.stages.length - 1, this._siteMaxStage(camp));
    if (next <= camp.stage) return false;
    this._growCamp(camp, camp.stage + 1, now, true);
    this.cb.notify?.(`Test: the ${camp.siteName} camp grew into a ${this.stageOf(camp).label.toLowerCase()}.`, 'info');
    return this.waveCapacity() > 0;
  }

  // Update 11B: "Start siege attack" test button. Grow the best camp into a military
  // encampment so the coming wave includes engineers and artillery.
  ensureTestSiegeCapacity(now) {
    const living = this.living();
    if (living.length === 0) return false;
    living.sort((a, b) => (this._siteMaxStage(b) - this._siteMaxStage(a)) || (b.stage - a.stage));
    const camp = living[0];
    const top = this.stages.length - 1;
    if (camp.stage < top) this._growCamp(camp, top, now, true);
    this.cb.notify?.(`Test: the ${camp.siteName} camp is a ${this.stageOf(camp).label.toLowerCase()} and sends a siege attack.`, 'info');
    return true;
  }

  _pickWaveType(camp, stage, profile) {
    const weights = { ...(stage.troops || { legionary: 1 }) };
    if (profile && profile.overCap > 0) {
      const pc = this.settings.combat.romans.postCap;
      const ramp = Math.min(1, profile.overCap / pc.rampWaves);
      for (const [typeId, extra] of Object.entries(profile.extraWeights || {})) {
        weights[typeId] = (weights[typeId] || 0) + extra * ramp;
      }
      if (weights.auxiliary) {
        weights.auxiliary *= 1 - (1 - pc.auxiliarySuppress) * ramp;
      }
    }
    let total = 0;
    for (const value of Object.values(weights)) total += Math.max(0, value);
    if (total <= 0) return 'legionary';
    let roll = Math.random() * total;
    for (const [typeId, value] of Object.entries(weights)) {
      roll -= Math.max(0, value);
      if (roll <= 0) return this.settings.combat.romans.types[typeId] ? typeId : 'legionary';
    }
    return 'legionary';
  }

  spawnWave(count, { waveNumber, strength, profile, early, siege = false }) {
    const camps = this.camps.filter((camp) =>
      !camp.destroyed && this.stageOf(camp).sendsWaves && this.effectiveCapacity(camp) > 0);
    if (camps.length === 0 || count <= 0) return { spawned: 0, capacity: 0, camps: 0, general: false };
    const capOf = new Map(camps.map((camp) => [camp.id, this.effectiveCapacity(camp)]));
    const total = camps.reduce((sum, camp) => sum + capOf.get(camp.id), 0);
    const target = Math.min(count, total);
    const allocations = camps.map((camp) => {
      const exact = (target * capOf.get(camp.id)) / total;
      return { camp, n: Math.floor(exact), rem: exact - Math.floor(exact) };
    });
    let assigned = allocations.reduce((sum, a) => sum + a.n, 0);
    allocations.sort((a, b) => b.rem - a.rem);
    let cursor = 0;
    while (assigned < target && allocations.length > 0) {
      allocations[cursor % allocations.length].n += 1;
      assigned += 1;
      cursor += 1;
    }
    const center = this.combat._hall() || { x: 0, z: 4 };
    const rc = this.settings.combat.romans;
    const every = Math.max(1, rc.ladderEvery || 3);
    const types = rc.types;
    let spawned = 0;
    let generalSpawned = false;
    let index = 0;
    const batch = [];
    for (const { camp, n } of allocations) {
      if (n <= 0) continue;
      const stage = this.stageOf(camp);
      const spots = this._spawnSpots(camp, n);
      const siegePool = (stage.minSiegeTypes || []).filter((id) => types[id]);
      const siegeWant = siegePool.length === 0 ? 0
        : Math.min(n, Math.max(stage.minSiege || 0, siege ? (rc.siege?.testMinSiege || 0) : 0));
      let siegeCount = 0;
      for (let i = 0; i < n; i++) {
        const spot = spots[i % Math.max(1, spots.length)];
        let typeId;
        if (stage.hasGeneral && i === 0 && !generalSpawned && profile?.allowGeneral !== false) {
          typeId = 'general';
          generalSpawned = true;
        } else if (siegeCount < siegeWant) {
          typeId = siegePool[siegeCount % siegePool.length];
          siegeCount += 1;
        } else {
          typeId = this._pickWaveType(camp, stage, profile);
        }
        const type = types[typeId] || types.legionary;
        const unit = this.unitSystem.addRoman(spot.x, spot.z);
        this.combat.applyRomanStats(unit, typeId, strength, profile, { early, waveNumber });
        unit.waveId = waveNumber;
        unit.campId = 0;
        unit.isCampGarrison = false;
        unit.facing = Math.atan2(center.x - spot.x, center.z - spot.z);
        unit.attackTimer = Math.random() * (unit.attackIntervalBase || rc.attackInterval);
        unit.thinkTimer = Math.random() * rc.thinkInterval;
        batch.push(unit);
        this.combat._assignInitialTarget(unit, index);
        index += 1;
        spawned += 1;
      }
    }
    // Update 9: each group gets a centurion or standard bearer as its leader.
    if (batch.length > 0) {
      if (this.combat.morale?.courage) {
        this.combat.morale.courage.formRomanGroups(batch, { strength, profile, waveNumber, early });
      }
      for (let j = 0; j < batch.length; j++) {
        const u = batch[j];
        const t = types[u.romanType] || {};
        const hasLadder = t.ladder !== false && j % every === 0;
        u.hasLadder = hasLadder;
        if (hasLadder) this.unitSystem.addRomanLadder(u);
      }
    }
    return { spawned, capacity: total, camps: camps.length, general: generalSpawned };
  }

  // Troop-type weights of the living camps, used when a force marches in from the map edge.
  waveTroopMix(profile = null) {
    const camps = this.camps.filter((camp) => !camp.destroyed && this.stageOf(camp).sendsWaves);
    if (camps.length === 0) return { legionary: 1 };
    const weights = {};
    let sum = 0;
    const caps = camps.map((camp) => Math.max(1, this.effectiveCapacity(camp)));
    for (const cap of caps) sum += cap;
    camps.forEach((camp, i) => {
      const stage = this.stageOf(camp);
      const share = caps[i] / sum;
      for (const [typeId, value] of Object.entries(stage.troops || { legionary: 1 })) {
        weights[typeId] = (weights[typeId] || 0) + value * share;
      }
    });
    if (profile && profile.overCap > 0) {
      const pc = this.settings.combat.romans.postCap;
      const ramp = Math.min(1, profile.overCap / pc.rampWaves);
      for (const [typeId, extra] of Object.entries(profile.extraWeights || {})) {
        weights[typeId] = (weights[typeId] || 0) + extra * ramp;
      }
      if (weights.auxiliary) weights.auxiliary *= 1 - (1 - pc.auxiliarySuppress) * ramp;
    }
    return weights;
  }

  // ---------- Guards and spawn spots ----------

  _cellSpots(x, z, minR, maxR) {
    const nav = this.nav;
    const cols = nav.cols;
    const half = this.terrain.half;
    const cell = nav.cell;
    const cx0 = Math.max(0, Math.floor((x - maxR + half) / cell));
    const cx1 = Math.min(cols - 1, Math.floor((x + maxR + half) / cell));
    const cz0 = Math.max(0, Math.floor((z - maxR + half) / cell));
    const cz1 = Math.min(cols - 1, Math.floor((z + maxR + half) / cell));
    const out = [];
    for (let iz = cz0; iz <= cz1; iz++) {
      for (let ix = cx0; ix <= cx1; ix++) {
        const index = iz * cols + ix;
        if (nav.romanWalkable[index] !== 1) continue;
        const wx = nav.cellCenterX(ix);
        const wz = nav.cellCenterZ(iz);
        const d = Math.hypot(wx - x, wz - z);
        if (d < minR || d > maxR) continue;
        out.push({ x: wx, z: wz, angle: Math.atan2(wz - z, wx - x), dist: d });
      }
    }
    return out;
  }

  _pickSpots(camp, count, minR, maxR, towardTown) {
    if (count <= 0) return [];
    const dir = this._dirToTown(camp);
    const baseAngle = Math.atan2(dir.z, dir.x);
    let list = this._cellSpots(camp.x, camp.z, minR, maxR);
    if (towardTown) {
      const facing = list.filter((spot) => {
        let delta = spot.angle - baseAngle;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        return Math.abs(delta) <= 2.0;
      });
      if (facing.length >= Math.min(count, 3)) list = facing;
    }
    if (list.length === 0) return [{ x: camp.x + dir.x * (minR + 1), z: camp.z + dir.z * (minR + 1) }];
    list.sort((a, b) => a.angle - b.angle);
    const out = [];
    const n = list.length;
    for (let k = 0; k < count; k++) {
      out.push(list[Math.floor(((k + 0.5) * n) / count) % n]);
    }
    return out;
  }

  _ensureGuardSpots(camp) {
    const stage = this.stageOf(camp);
    const need = Math.max(stage.garrison, 12);
    if (camp.guardSpots.length >= stage.garrison) return;
    camp.guardSpots = this._pickSpots(camp, need, stage.radius + 1.4, stage.radius + 5.5, true);
  }

  _spawnSpots(camp, count) {
    const stage = this.stageOf(camp);
    const maxR = stage.radius + (count > 16 ? 24 : 12);
    const spots = this._cellSpots(camp.x, camp.z, stage.radius + 1.4, maxR);
    if (spots.length === 0) {
      const dir = this._dirToTown(camp);
      const base = stage.radius + 2;
      return [{ x: camp.x + dir.x * base, z: camp.z + dir.z * base }];
    }
    spots.sort((a, b) => a.angle - b.angle);
    const out = [];
    for (let k = 0; k < count; k++) {
      out.push(spots[Math.floor((k * spots.length) / count) % spots.length]);
    }
    return out;
  }

  _raidSpot(camp) {
    if (camp.raidSpot) return camp.raidSpot;
    const stage = this.stageOf(camp);
    const dir = this._dirToTown(camp);
    const base = Math.atan2(dir.z, dir.x);
    const radius = stage.radius + this.c.raid.reach + 0.5;
    for (const offset of [0, 0.25, -0.25, 0.5, -0.5, 0.8, -0.8, 1.1, -1.1, 1.4, -1.4, 1.8, -1.8, 2.4, -2.4]) {
      const x = camp.x + Math.cos(base + offset) * radius;
      const z = camp.z + Math.sin(base + offset) * radius;
      if (this.nav.blockReasonAt(x, z) !== null) continue;
      camp.raidSpot = { x, z };
      return camp.raidSpot;
    }
    const spots = this._pickSpots(camp, 1, radius, radius + 5, true);
    camp.raidSpot = { x: spots[0].x, z: spots[0].z };
    return camp.raidSpot;
  }

  _nearWalkable(x, z) {
    if (this.nav.blockReasonAt(x, z) === null) return { x, z };
    for (let ring = 1; ring <= 8; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          const px = x + dx * 0.9;
          const pz = z + dz * 0.9;
          if (this.nav.blockReasonAt(px, pz) === null) return { x: px, z: pz };
        }
      }
    }
    return null;
  }

  _rallyPoint() {
    const anchor = this.combat._hall() || { x: 0, z: 4 };
    for (const radius of [6, 8, 10, 12, 14]) {
      for (let k = 0; k < 12; k++) {
        const angle = (k / 12) * Math.PI * 2;
        const x = anchor.x + Math.cos(angle) * radius;
        const z = anchor.z + Math.sin(angle) * radius;
        if (this.nav.blockReasonAt(x, z) === null) return { x, z };
      }
    }
    return { x: anchor.x, z: anchor.z + 6 };
  }

  // ---------- Garrison ----------

  _syncGarrison(camp) {
    const stage = this.stageOf(camp);
    this._ensureGuardSpots(camp);
    const units = this.unitSystem.units.filter((u) => u.isRoman && u.campId === camp.id && !u.dead);
    if (units.length < stage.garrison) {
      this._spawnGarrison(camp, stage.garrison - units.length);
    } else if (units.length > stage.garrison) {
      for (let i = stage.garrison; i < units.length; i++) this.unitSystem.removeUnit(units[i]);
    }
  }

  _spawnGarrison(camp, count) {
    const stage = this.stageOf(camp);
    const existing = this.unitSystem.units.filter((u) => u.isRoman && u.campId === camp.id && !u.dead).length;
    const dir = this._dirToTown(camp);
    for (let i = 0; i < count; i++) {
      const spot = camp.guardSpots[(existing + i) % Math.max(1, camp.guardSpots.length)] || { x: camp.x, z: camp.z };
      const unit = this.unitSystem.addRoman(spot.x, spot.z);
      unit.campId = camp.id;
      unit.isCampGarrison = true;
      unit.waveId = null;
      const typeId = i % 4 === 3 ? 'auxiliary' : 'legionary';
      this.combat.applyRomanStats(unit, typeId, 1, null, { garrison: true });
      unit.hasLadder = false;
      unit.guardSpot = { x: spot.x, z: spot.z };
      unit.facing = Math.atan2(dir.x, dir.z);
      unit.attackTimer = Math.random() * (unit.attackIntervalBase || 1);
      unit.thinkTimer = Math.random() * 0.4;
    }
  }

  _updateGarrisonReinforce(camp, dt, now) {
    const stage = this.stageOf(camp);
    const alive = this.unitSystem.units.filter((u) => u.isRoman && u.campId === camp.id && !u.dead).length;
    if (alive >= stage.garrison) {
      camp.reinforceTimer = 9;
      return;
    }
    if (camp.supplies < this.c.growth.minSupplies * 0.5) return;
    if (this.unitSystem.units.length > 420) return;
    camp.reinforceTimer -= dt;
    if (camp.reinforceTimer <= 0) {
      camp.reinforceTimer = 9;
      this._ensureGuardSpots(camp);
      this._spawnGarrison(camp, 1);
    }
  }

  // ---------- Raid orders and raiders ----------

  _eligibleRaiders(units) {
    return (units || []).filter((unit) =>
      unit && unit.soldierType && !unit.dead && !unit.wounded && !unit.returningToWork && !unit.inTraining);
  }

  _verb(mode) {
    if (mode === 'steal') return 'steal supplies from';
    if (mode === 'burn') return 'burn';
    return 'attack';
  }

  orderRaid(units, mode, campId = null) {
    if (!['attack', 'steal', 'burn'].includes(mode)) return { ok: false, message: 'Unknown raid order.' };
    const list = this._eligibleRaiders(units);
    if (list.length === 0) return { ok: false, message: 'Select soldiers first.' };
    const living = this.living();
    if (living.length === 0) return { ok: false, message: 'There is no Roman camp to raid.' };
    const now = this.town.time;
    let target = campId !== null && campId !== undefined ? this.getCamp(campId) : null;
    if (!target || target.destroyed) {
      let cx = 0; let cz = 0;
      for (const unit of list) { cx += unit.x; cz += unit.z; }
      cx /= list.length; cz /= list.length;
      let best = Infinity;
      for (const camp of living) {
        const d = Math.hypot(camp.x - cx, camp.z - cz);
        if (d < best) { best = d; target = camp; }
      }
    }
    if (!target || target.destroyed) return { ok: false, message: 'There is no Roman camp to raid.' };
    for (const unit of list) {
      this.town.cancelReturning([unit]);
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.campGoalKey = null;
      unit.campTask = {
        mode, campId: target.id, cartId: null,
        label: this.stageOf(target).label, siteName: target.siteName,
      };
      unit.thinkTimer = 0;
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
    }
    target.alarmFired = false;
    target.alarmCause = mode === 'burn' ? 'fire' : 'camp';
    target.alarmAt = now + this.c.alarm.seconds;
    this._addAnger(this.c.anger.raidStart);
    const verb = this._verb(mode);
    const message = `${list.length} ${list.length === 1 ? 'soldier marches' : 'soldiers march'} to ${verb} the ${this.stageOf(target).label.toLowerCase()} at the ${target.siteName} site.`;
    this.cb.notify?.(message, 'info');
    return { ok: true, campId: target.id, count: list.length, message };
  }

  orderCartRaid(units, cartId) {
    const found = this._findCart(cartId);
    if (!found) return { ok: false, message: 'That supply cart is gone.' };
    const list = this._eligibleRaiders(units);
    if (list.length === 0) return { ok: false, message: 'Select soldiers first.' };
    for (const unit of list) {
      this.town.cancelReturning([unit]);
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.campGoalKey = null;
      unit.campTask = {
        mode: 'cart', campId: found.camp.id, cartId, label: 'supply cart', siteName: found.camp.siteName,
      };
      unit.thinkTimer = 0;
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
    }
    const message = `${list.length} ${list.length === 1 ? 'soldier marches' : 'soldiers march'} to ambush a Roman supply cart.`;
    this.cb.notify?.(message, 'info');
    return { ok: true, cartId, campId: found.camp.id, count: list.length, message };
  }

  orderRetreat(units) {
    const list = (units || []).filter((unit) =>
      unit && unit.soldierType && !unit.dead && !unit.wounded && unit.campTask);
    if (list.length === 0) return { ok: false, message: 'No selected soldiers are raiding a camp.' };
    const now = this.town.time;
    for (const unit of list) {
      const task = unit.campTask;
      let camp = null;
      if (task.mode === 'cart' && task.cartId) {
        const found = this._findCart(task.cartId);
        camp = found ? found.camp : null;
      } else {
        camp = this.getCamp(task.campId);
      }
      if (camp && !camp.destroyed && !camp.alarmFired) {
        this._alarm(camp, now, 'survivors', this.c.alarm.retreatSeconds);
      }
      unit.campTask = null;
      unit.campGoalKey = null;
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
    }
    const rally = this._rallyPoint();
    const result = this.unitSystem.commandMove(list, rally, this.nav);
    if (!result.ok) {
      for (const unit of list) this.unitSystem.stopUnit(unit);
    }
    const message = `${list.length} ${list.length === 1 ? 'soldier retreats' : 'soldiers retreat'} to the town.`;
    this.cb.notify?.(message, 'info');
    return { ok: true, count: list.length, message };
  }

  _moveRaider(unit, tx, tz, key) {
    if (unit.campGoalKey === key && (unit.goal || unit.path)) return;
    const spot = this._nearWalkable(tx, tz);
    if (!spot) return;
    const moved = this.unitSystem.moveToPoint(unit, spot.x, spot.z, this.nav);
    unit.campGoalKey = key;
    if (!moved) this.unitSystem.stopUnit(unit);
  }

  _updateRaiders(dt, now) {
    for (const unit of this.town._soldiers()) {
      if (unit.dead || unit.wounded || unit.returningToWork || unit.inTraining) {
        unit.campTask = null;
        continue;
      }
      const task = unit.campTask;
      if (!task) continue;
      const type = this.combat._soldierType(unit);
      if (!type) { unit.campTask = null; continue; }
      if (unit.attackTimer > 0) unit.attackTimer = Math.max(0, unit.attackTimer - dt);

      if (task.mode === 'cart') {
        const found = this._findCart(task.cartId);
        if (!found) { unit.campTask = null; continue; }
        const { cart, camp } = found;
        const d = Math.hypot(cart.x - unit.x, cart.z - unit.z);
        if (d <= type.range + 0.6) {
          if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
          unit.facing = Math.atan2(cart.x - unit.x, cart.z - unit.z);
          if (unit.attackTimer <= 0) {
            unit.attackTimer = type.attackInterval * (0.85 + Math.random() * 0.3);
            const dmg = this.combat._soldierAttackDamage(unit, type);
            unit.xp = (unit.xp || 0) + this.combat.soldierCfg.xpPerAttack;
            this._damageCart(cart, camp, dmg, unit);
          }
        } else {
          const key = `cart:${cart.id}:${Math.round(cart.x / 3)}:${Math.round(cart.z / 3)}`;
          this._moveRaider(unit, cart.x, cart.z, key);
        }
        continue;
      }

      const camp = this.getCamp(task.campId);
      if (!camp || camp.destroyed) { unit.campTask = null; continue; }
      if (camp.alarmAt === null && !camp.alarmFired) {
        this._alarm(camp, now, task.mode === 'burn' ? 'fire' : 'camp', this.c.alarm.seconds);
      }
      const stage = this.stageOf(camp);
      const reach = stage.radius + this.c.raid.reach + (type.range > 3 ? type.range * 0.6 : 0);
      const dist = Math.hypot(unit.x - camp.x, unit.z - camp.z);
      if (dist > reach) {
        const spot = this._raidSpot(camp);
        this._moveRaider(unit, spot.x, spot.z, `camp:${camp.id}:${task.mode}`);
        continue;
      }

      if (task.mode === 'attack') {
        let defender = null;
        let bestDist = type.range + 0.8;
        for (const other of this.unitSystem.units) {
          if (other.campId !== camp.id || other.dead || other.wounded || !other.isRoman) continue;
          const d = Math.hypot(other.x - unit.x, other.z - unit.z);
          if (d < bestDist) { bestDist = d; defender = other; }
        }
        if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        if (defender) {
          unit.facing = Math.atan2(defender.x - unit.x, defender.z - unit.z);
          if (unit.attackTimer <= 0) {
            unit.attackTimer = type.attackInterval * (0.85 + Math.random() * 0.3);
            unit.xp = (unit.xp || 0) + this.combat.soldierCfg.xpPerAttack;
            const dmg = this.combat._soldierAttackDamage(unit, type);
            this.combat.damageUnit(defender, dmg, unit);
          }
        } else {
          unit.facing = Math.atan2(camp.x - unit.x, camp.z - unit.z);
          if (unit.attackTimer <= 0) {
            unit.attackTimer = type.attackInterval * (0.85 + Math.random() * 0.3);
            unit.xp = (unit.xp || 0) + this.combat.soldierCfg.xpPerAttack;
            const dmg = this.combat._soldierAttackDamage(unit, type);
            camp.hp = Math.max(0, camp.hp - dmg);
            this._addAnger(dmg * 0.05);
            if (camp.hp <= 0) {
              unit.campTask = null;
              this._destroyCamp(camp, 'assault');
            }
          }
        }
      } else if (task.mode === 'steal') {
        if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        unit.facing = Math.atan2(camp.x - unit.x, camp.z - unit.z);
        if (task.stealTimer === undefined) task.stealTimer = this.c.raid.stealIntervalSeconds;
        task.stealTimer -= dt;
        if (task.stealTimer <= 0) {
          task.stealTimer = this.c.raid.stealIntervalSeconds;
          const amount = Math.min(camp.supplies, this.c.raid.stealPerSecond * this.c.raid.stealIntervalSeconds);
          if (amount <= 0.01) {
            unit.campTask = null;
            this.cb.notify?.(`The ${stage.label.toLowerCase()} at the ${camp.siteName} site has no supplies left to steal.`, 'info');
          } else {
            camp.supplies = Math.max(0, camp.supplies - amount);
            const food = amount * this.c.raid.lootFoodPerSupply;
            const wood = amount * this.c.raid.lootWoodPerSupply;
            this.town.resources.food = Math.min(this.town.jobCaps.food, (this.town.resources.food || 0) + food);
            this.town.resources.wood = Math.min(this.town.jobCaps.wood, (this.town.resources.wood || 0) + wood);
            this._addAnger(amount * this.c.anger.stealPerSupply);
            task.stolen = (task.stolen || 0) + amount;
            if (!task.notified) {
              task.notified = true;
              this.cb.notify?.('Your soldiers are stealing Roman supplies.', 'info');
            }
            if (camp.supplies <= 0.01) {
              unit.campTask = null;
              this.cb.onMajorEvent?.('suppliesStolen');
            }
          }
        }
      } else if (task.mode === 'burn') {
        if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        unit.facing = Math.atan2(camp.x - unit.x, camp.z - unit.z);
        if (!camp.burning) {
          camp.burning = true;
          camp.burnRemaining = this.c.raid.burnSeconds;
          camp.burnStructureTimer = 2.5;
          this._addAnger(this.c.anger.burnStart);
          this.cb.notify?.(`Your soldiers set fire to the ${stage.label.toLowerCase()} at the ${camp.siteName} site!`, 'info');
          this._rebuildMesh(camp);
          this.cb.onMajorEvent?.('campBurning', camp);
        }
        unit.campTask = null;
      }
    }
  }

  // ---------- Supply carts ----------

  _allCarts() {
    const list = [];
    for (const camp of this.camps) {
      if (camp.destroyed) continue;
      for (const cart of camp.carts) list.push({ cart, camp });
    }
    return list;
  }

  _findCart(id) {
    for (const entry of this._allCarts()) {
      if (entry.cart.id === id) return entry;
    }
    return null;
  }

  _spawnCartFromData(camp, data) {
    const cart = {
      id: integer(data.id) && data.id > 0 ? data.id : this.nextCartId++,
      campId: camp.id,
      x: data.x, z: data.z,
      returning: Boolean(data.returning),
      health: finite(data.health) ? Math.max(0, data.health) : this.c.cart.health,
      maxHealth: finite(data.maxHealth) && data.maxHealth > 0 ? data.maxHealth : this.c.cart.health,
      cargo: finite(data.cargo) ? Math.max(0, data.cargo) : this.c.cart.cargo,
      mesh: null,
    };
    this.nextCartId = Math.max(this.nextCartId, cart.id + 1);
    cart.mesh = this._buildCartMesh();
    if (camp.group) camp.group.add(cart.mesh);
    camp.carts.push(cart);
    this._syncCartMesh(cart, camp);
    return cart;
  }

  _buildCartMesh() {
    const group = new THREE.Group();
    group.name = 'roman-supply-cart';
    const wood = 0x8a6c4a;
    const dark = 0x5a4634;
    this._part(group, 'box', wood, 0, 0.62, 0, 1.4, 0.5, 0.9);
    this._part(group, 'box', dark, 0, 0.9, -0.1, 1.0, 0.34, 0.7);
    this._part(group, 'cylinder', dark, -0.55, 0.38, 0, 0.78, 0.12, 0.78, Math.PI / 2);
    this._part(group, 'cylinder', dark, 0.55, 0.38, 0, 0.78, 0.12, 0.78, Math.PI / 2);
    this._part(group, 'box', 0xa07a52, 0, 0.98, 0.28, 0.36, 0.42, 0.36);
    this._part(group, 'box', 0x4b3f33, 0, 0.72, -0.85, 0.5, 0.26, 0.3);
    this._part(group, 'box', 0x4b3f33, 0, 0.72, -1.15, 0.86, 0.5, 0.42);
    this._part(group, 'box', 0x3f352b, 0, 0.72, -1.5, 0.44, 0.42, 0.3);
    return group;
  }

  _spawnCart(camp) {
    const dir = this._dirToTown(camp);
    const stage = this.stageOf(camp);
    const startR = stage.radius + 1.0;
    const cart = this._spawnCartFromData(camp, {
      x: camp.x + dir.x * startR, z: camp.z + dir.z * startR,
      returning: false, health: this.c.cart.health, maxHealth: this.c.cart.health, cargo: this.c.cart.cargo,
    });
    return cart;
  }

  _removeCart(camp, cart) {
    const index = camp.carts.indexOf(cart);
    if (index >= 0) camp.carts.splice(index, 1);
    if (cart.mesh && cart.mesh.parent) cart.mesh.parent.remove(cart.mesh);
    cart.mesh = null;
  }

  _syncCartMesh(cart, camp) {
    if (!cart.mesh) return;
    const y = this.terrain.heightAt(cart.x, cart.z);
    cart.mesh.position.set(cart.x, y, cart.z);
    const dir = this._dirToTown(camp);
    cart.mesh.rotation.y = Math.atan2(dir.x, dir.z) + (cart.returning ? Math.PI : 0);
  }

  _damageCart(cart, camp, amount, unit = null) {
    if (!cart || cart.health <= 0) return;
    const now = this.town.time;
    cart.health = Math.max(0, cart.health - amount);
    if (!camp.destroyed) this._alarm(camp, now, 'cart', this.c.alarm.cartSeconds);
    if (cart.health > 0) return;
    const cargo = cart.cargo;
    this.town.resources.food = Math.min(this.town.jobCaps.food, (this.town.resources.food || 0) + cargo * this.c.raid.lootFoodPerSupply);
    this.town.resources.wood = Math.min(this.town.jobCaps.wood, (this.town.resources.wood || 0) + cargo * this.c.raid.lootWoodPerSupply);
    if (camp) camp.supplies = Math.max(0, camp.supplies - cargo);
    this._removeCart(camp, cart);
    for (const other of this.unitSystem.units) {
      if (other.campTask && other.campTask.cartId === cart.id) other.campTask = null;
    }
    this._addAnger(this.c.anger.ambushCart);
    this.cb.notify?.('Your soldiers ambushed a Roman supply cart and seized food and wood!', 'info');
    this.cb.onMajorEvent?.('cartAmbushed');
  }

  _updateCarts(camp, dt, now) {
    const stage = this.stageOf(camp);
    const dir = this._dirToTown(camp);
    const cartSpeed = this.c.cart.speed * (this.weather ? this.weather.cartMoveMult() : 1);
    for (const cart of camp.carts.slice()) {
      const step = cartSpeed * dt;
      if (!cart.returning) {
        cart.x += dir.x * step;
        cart.z += dir.z * step;
        const limit = this.terrain.half - 2;
        cart.x = Math.max(-limit, Math.min(limit, cart.x));
        cart.z = Math.max(-limit, Math.min(limit, cart.z));
        if (Math.hypot(cart.x - camp.x, cart.z - camp.z) >= this.c.cart.travelDistance) {
          cart.returning = true;
          camp.supplies = Math.min(this.c.growth.maxSupplies, camp.supplies + this.c.cart.deliveredSupplies);
        }
      } else {
        const dx = camp.x - cart.x;
        const dz = camp.z - cart.z;
        const d = Math.hypot(dx, dz);
        const homeR = stage.radius * this.c.cart.spawnOffsetFactor + 0.8;
        if (d <= Math.max(step, homeR)) {
          this._removeCart(camp, cart);
          continue;
        }
        cart.x += (dx / d) * step;
        cart.z += (dz / d) * step;
      }
      this._syncCartMesh(cart, camp);
    }
    if (stage.carts && camp.carts.length < this.c.cart.maxCarts && camp.supplies < this.c.growth.maxSupplies - 1) {
      camp.cartTimer -= dt;
      if (camp.cartTimer <= 0) {
        camp.cartTimer = (stage.cartEveryDays || 0.7) * this.dayLength;
        this._spawnCart(camp);
      }
    }
    // Idle soldiers near a cart ambush it.
    for (const cart of camp.carts.slice()) {
      if (cart.health <= 0) continue;
      for (const unit of this.unitSystem.units) {
        if (unit.dead || unit.wounded || unit.team !== 'town' || !unit.soldierType) continue;
        if (unit.inTraining || unit.returningToWork || unit.campTask) continue;
        const type = this.combat._soldierType(unit);
        if (!type) continue;
        if (Math.hypot(cart.x - unit.x, cart.z - unit.z) > type.range + 0.5) continue;
        if (unit.attackTimer > 0) continue;
        unit.attackTimer = type.attackInterval * (0.85 + Math.random() * 0.3);
        unit.facing = Math.atan2(cart.x - unit.x, cart.z - unit.z);
        const dmg = this.combat._soldierAttackDamage(unit, type);
        unit.xp = (unit.xp || 0) + this.combat.soldierCfg.xpPerAttack;
        this._damageCart(cart, camp, dmg, unit);
        if (cart.health <= 0) break;
      }
    }
  }

  // ---------- Anger, alarms, returns ----------

  _addAnger(amount) {
    if (!finite(amount) || amount === 0) return;
    this.anger = Math.max(0, Math.min(this.c.anger.max, this.anger + amount));
    if (this.anger >= this.c.anger.earlyAttackAt && this.combat && !this.combat.earlyPending) {
      this.anger = Math.max(0, this.anger - this.c.anger.dropAfterEarly);
      this.combat.provokeEarlyAttack?.('anger');
      this.cb.onMajorEvent?.('angerOverflow');
    }
  }

  _alarm(camp, now, cause, seconds) {
    if (!camp || camp.destroyed) return;
    const at = now + seconds;
    if (camp.alarmAt === null || at < camp.alarmAt) {
      camp.alarmAt = at;
      camp.alarmCause = cause;
    }
  }

  _updateAlarm(camp, now) {
    if (camp.destroyed || camp.alarmAt === null || now < camp.alarmAt) return;
    const cause = camp.alarmCause;
    camp.alarmAt = null;
    if (camp.alarmFired) return;
    camp.alarmFired = true;
    const text = cause === 'survivors'
      ? 'Roman survivors from the raid warned the camp!'
      : cause === 'cart' ? 'A cart guard escaped and warned the camp!'
        : 'A Roman messenger warned the army!';
    this.cb.notify?.(text, 'error');
    this._addAnger(this.c.anger.warning);
    this.combat.provokeEarlyAttack?.(cause);
  }

  _updateDestroyed(camp, now) {
    if (!camp.destroyed || camp.returnAt === null || now < camp.returnAt) return;
    const blocked = this._siteBlocked(camp);
    if (blocked) {
      if (!camp.heldNotified) {
        camp.heldNotified = true;
        this.cb.notify?.(blocked.by === 'soldiers'
          ? `Your soldiers hold the ${camp.siteName} site, so the Roman camp cannot return.`
          : `A building stands on the ${camp.siteName} site, so the Roman camp cannot return.`, 'info');
      }
      return;
    }
    camp.heldNotified = false;
    this._reviveCamp(camp, 0, now);
    this.cb.notify?.(`A new Roman scout camp has returned to the ${camp.siteName} site.`, 'error');
  }

  _updateFounding(now) {
    for (const site of this.sites) {
      if (site.foundAt === null || site.foundAt === undefined || now < site.foundAt) continue;
      site.foundAt = null;
      if (this.camps.some((camp) => camp.siteId === site.id)) continue;
      if (this._blockedAt(site.x, site.z, this.stages[0].radius)) continue;
      this._foundCamp(site, 0, now);
    }
  }

  _updateForceMarch(now) {
    if (this.forceMarchAt === null || now < this.forceMarchAt) return;
    this.forceMarchAt = null;
    if (this.livingCount() > 0) return;
    let founded = null;
    const empty = this._freeSite();
    if (empty) {
      founded = this._foundCamp(empty, 1, now, { quiet: true });
    } else {
      const candidate = this.camps.find((camp) => camp.destroyed && !this._siteBlocked(camp));
      if (candidate) founded = this._reviveCamp(candidate, 1, now);
    }
    if (founded) {
      this.cb.notify?.(`New Roman forces march in from the map edge and make a marching camp at the ${founded.siteName} site!`, 'error');
    } else {
      this.cb.notify?.('New Roman forces march in from the map edge!', 'error');
    }
    this.cb.onMajorEvent?.('forceMarch');
    this.combat.forceMarchWave?.(now);
  }

  // ---------- Growth, supplies and fire ----------

  _updateCampGrowth(camp, dt, now) {
    const stage = this.stageOf(camp);
    const g = this.c.growth;
    if (camp.burning || camp.alarmAt !== null) return;
    // Update 8: camps grow more slowly in winter and faster in summer.
    const dayFrac = (dt / this.dayLength) * (this.weather ? this.weather.romanGrowthMult() : 1);
    camp.supplies = Math.min(g.maxSupplies, camp.supplies + stage.supplyPerDay * dayFrac);
    if (camp.supplies < g.minSupplies) return;

    camp.structureProgress += dayFrac;
    if (camp.structures < stage.maxStructures) {
      if (camp.structureProgress >= g.structureEveryDays) {
        camp.structureProgress = 0;
        camp.structures += 1;
        this._rebuildMesh(camp);
      }
    } else {
      camp.structureProgress = 0;
    }
    camp.roadProgress += dayFrac;
    if (camp.roads < stage.maxRoads) {
      if (camp.roadProgress >= g.roadEveryDays) {
        camp.roadProgress = 0;
        camp.roads += 1;
        this._rebuildMesh(camp);
      }
    } else {
      camp.roadProgress = 0;
    }

    const next = camp.stage + 1;
    const maxStage = Math.min(this.stages.length - 1, this._siteMaxStage(camp));
    if (next <= maxStage && stage.upgradeDays > 0 && camp.supplies >= stage.upgradeSupplies) {
      camp.upgradeProgress += dayFrac;
      if (camp.upgradeProgress >= stage.upgradeDays) {
        this._growCamp(camp, next, now);
      }
    }
  }

  _updateBurning(camp, dt, now) {
    if (!camp.burning) return;
    camp.burnRemaining = Math.max(0, camp.burnRemaining - dt);
    camp.supplies = Math.max(0, camp.supplies - this.c.raid.burnSupplyPerSecond * dt);
    camp.hp = Math.max(0, camp.hp - this.c.raid.burnDamagePerSecond * dt);
    camp.burnStructureTimer = (camp.burnStructureTimer ?? 2.5) - dt;
    if (camp.burnStructureTimer <= 0 && camp.structures > 0) {
      camp.burnStructureTimer = 2.5;
      camp.structures -= 1;
      this._rebuildMesh(camp);
    }
    if (camp.hp <= 0) {
      this._destroyCamp(camp, 'burn');
      return;
    }
    if (camp.burnRemaining <= 0) {
      camp.burning = false;
      this.cb.notify?.(`The fire at the ${camp.siteName} camp dies down.`, 'info');
      this._rebuildMesh(camp);
    }
  }

  // ---------- Camp meshes ----------

  _clearCampGroup(camp) {
    if (camp.group && camp.group.parent) camp.group.parent.remove(camp.group);
    camp.group = null;
    camp.carts = [];
  }

  _rebuildMesh(camp) {
    // Keep cart data and meshes when rebuilding the camp itself.
    const carts = camp.carts.slice();
    if (camp.group && camp.group.parent) camp.group.parent.remove(camp.group);
    const group = new THREE.Group();
    group.name = `roman-camp-${camp.id}`;
    camp.group = group;
    this.world.add(group);
    camp.carts = [];
    for (const cart of carts) {
      if (cart.mesh) cart.mesh.parent?.remove(cart.mesh);
      cart.mesh = this._buildCartMesh();
      group.add(cart.mesh);
      this._syncCartMesh(cart, camp);
      camp.carts.push(cart);
    }

    const stage = this.stageOf(camp);
    const r = stage.radius;
    const dir = this._dirToTown(camp);
    const baseAngle = Math.atan2(dir.z, dir.x);
    const colors = {
      tent: 0x9a8463, tentDark: 0x7d6a4d, wood: 0x7d6448, woodDark: 0x5f4d3d,
      earth: 0x6b5a44, earthDark: 0x54463a, flame: 0xffa23d, stone: 0x8f8b82,
      roof: 0x8f4a3a, red: 0xa84338, gold: 0xd4a24c,
    };

    if (camp.destroyed) {
      // Charred rubble where the camp stood.
      for (let i = 0; i < 5; i++) {
        const angle = i * 1.3 + camp.id;
        const dist = r * (0.25 + 0.12 * (i % 3));
        const x = camp.x + Math.cos(angle) * dist;
        const z = camp.z + Math.sin(angle) * dist;
        const y = this._groundMin(x, z, 0.6, 0.6) + 0.45;
        this._part(group, 'box', 0x332d28, x, y, z, 1.1 + (i % 2) * 0.5, 0.5, 0.8, angle);
      }
      return;
    }

    const place = (kind, color, x, z, w, h, d, yOff = 0, rotY = 0) => {
      const y = this._groundMin(x, z, w * 0.4, d * 0.4) + yOff;
      return this._part(group, kind, color, x, y, z, w, h, d, rotY);
    };

    // Central standard and campfire.
    const flagColor = camp.stage === 0 ? 0xa08a66 : camp.stage === 1 ? 0xb0623a
      : camp.stage === 2 ? 0xb03a2a : colors.red;
    place('cylinder', colors.woodDark, camp.x, camp.z, 0.16, 4.2 + camp.stage * 0.6, 0.16, 1.4);
    place('box', flagColor, camp.x + 0.45, camp.z, 0.95, 0.5, 0.06, 4.6 + camp.stage * 0.6);
    place('cylinder', colors.stone, camp.x, camp.z, 1.1, 0.2, 1.1, 0.02);
    place('pyramid', colors.flame, camp.x, camp.z, 0.7, 0.8, 0.7, 0.15);

    // Tents and huts built up by the camp's growth.
    const structures = Math.max(1, Math.min(stage.maxStructures, camp.structures));
    for (let i = 0; i < structures; i++) {
      const angle = camp.id * 0.9 + i * 2.15;
      const ring = (0.36 + 0.2 * (i % 3)) * r;
      const x = camp.x + Math.cos(angle) * ring;
      const z = camp.z + Math.sin(angle) * ring;
      const size = 1.6 + (i % 2) * 0.5;
      if (i % 3 === 2) {
        place('box', colors.tentDark, x, z, size, 1.0, size * 0.85, 0, angle);
        place('pyramid', colors.roof, x, z, size * 1.25, 0.9, size * 1.05, 1.0, angle);
      } else {
        place('pyramid', i % 2 ? colors.tent : colors.tentDark, x, z, size, 1.5 + (i % 2) * 0.4, size, 0, angle);
      }
    }

    // Earth bank or wooden palisade ring from marching camp onward.
    if (camp.stage >= 1) {
      const segments = camp.stage === 1 ? 10 : 16;
      const woodWall = camp.stage >= 2;
      const gapAngle = baseAngle;
      for (let i = 0; i < segments; i++) {
        const angle = (i / segments) * Math.PI * 2 + 0.2;
        let delta = Math.abs(Math.atan2(Math.sin(angle - gapAngle), Math.cos(angle - gapAngle)));
        if (delta < 0.32) continue; // gate opening faces the town
        const sx = camp.x + Math.cos(angle) * r;
        const sz = camp.z + Math.sin(angle) * r;
        const segLen = (2 * Math.PI * r) / segments * 0.95;
        if (woodWall) {
          place('box', i % 2 ? colors.wood : colors.woodDark, sx, sz, 0.55, 1.9, segLen, 0, -angle + Math.PI / 2);
          place('pyramid', colors.wood, sx, sz, 0.55, 0.55, 0.55, 1.9, 0);
        } else {
          place('box', i % 2 ? colors.earth : colors.earthDark, sx, sz, 1.0, 0.9, segLen, 0, -angle + Math.PI / 2);
        }
      }
    }

    // Headquarters, supplies and towers.
    if (camp.stage >= 2) {
      const hx = camp.x - dir.x * r * 0.34;
      const hz = camp.z - dir.z * r * 0.34;
      place('box', colors.tentDark, hx, hz, 3.0, 1.6, 2.4, 0, baseAngle);
      place('pyramid', camp.stage >= 3 ? colors.red : colors.roof, hx, hz, 3.5, 1.3, 2.9, 1.6, baseAngle);
      for (let i = 0; i < 3; i++) {
        const sx = camp.x + dir.x * r * 0.25 + Math.cos(baseAngle + Math.PI / 2) * (i - 1) * 0.9;
        const sz = camp.z + dir.z * r * 0.25 + Math.sin(baseAngle + Math.PI / 2) * (i - 1) * 0.9;
        place('box', i % 2 ? colors.wood : colors.gold, sx, sz, 0.6, 0.45, 0.6, 0.05);
      }
      const towers = camp.stage >= 3 ? 2 : 1;
      for (let i = 0; i < towers; i++) {
        const angle = baseAngle + (i === 0 ? 0.85 : -0.85);
        const tx = camp.x + Math.cos(angle) * (r - 0.4);
        const tz = camp.z + Math.sin(angle) * (r - 0.4);
        place('box', colors.woodDark, tx, tz, 1.5, 2.8, 1.5, 0.6);
        place('box', colors.wood, tx, tz, 1.9, 0.3, 1.9, 3.4);
        place('pyramid', colors.roof, tx, tz, 2.0, 0.9, 2.0, 3.7, angle);
      }
      if (camp.stage >= 3) {
        // General's tent with a red roof and gold trim.
        const gx = camp.x - dir.x * r * 0.1 + Math.cos(baseAngle + Math.PI / 2) * r * 0.45;
        const gz = camp.z - dir.z * r * 0.1 + Math.sin(baseAngle + Math.PI / 2) * r * 0.45;
        place('pyramid', colors.red, gx, gz, 3.0, 2.1, 3.0, 0, baseAngle);
        place('cylinder', colors.gold, gx, gz, 0.14, 3.0, 0.14, 2.1);
      }
    }

    // Burning flames.
    if (camp.burning) {
      for (let i = 0; i < 6; i++) {
        const angle = i * 1.7 + 0.4;
        const dist = r * (0.15 + 0.12 * (i % 4));
        const x = camp.x + Math.cos(angle) * dist;
        const z = camp.z + Math.sin(angle) * dist;
        place('pyramid', colors.flame, x, z, 1.0 + (i % 2) * 0.5, 1.8 + (i % 3) * 0.5, 1.0, 0.4);
      }
    }

    // Roads from the camp toward the town: one strip per road segment built.
    const roadColor = 0x6b5b4a;
    const startR = r + 2.0;
    for (let i = 0; i < camp.roads; i++) {
      const dist = startR + i * 3.0;
      const x = camp.x + dir.x * dist;
      const z = camp.z + dir.z * dist;
      if (!this.terrain.inBounds(x, z, 1)) break;
      const y = this.terrain.heightAt(x, z) + 0.11;
      this._part(group, 'box', roadColor, x, y, z, 1.25, 0.08, 2.6, baseAngle);
    }
  }

  // ---------- Test view and stage stepping ----------

  setTestReveal(value) {
    this.testReveal = Boolean(value);
    this.markers.visible = this.testReveal;
    if (this.testReveal) this._refreshMarkers(true);
  }

  _clearMarkers() {
    while (this.markers.children.length > 0) {
      const child = this.markers.children.pop();
      child.geometry?.dispose?.();
      child.material?.dispose?.();
    }
  }

  _refreshMarkers(force = false) {
    if (!this.testReveal) return;
    const now = this.town.time;
    if (!force && now - this._markerRefreshAt < 0.5) return;
    this._markerRefreshAt = now;
    this._clearMarkers();
    const t = this.c.test;
    const addLoop = (camp, radius, color, opacity, withBeacon) => {
      const points = [];
      const segments = t.ringSegments;
      for (let i = 0; i <= segments; i++) {
        const angle = (i / segments) * Math.PI * 2;
        const x = camp.x + Math.cos(angle) * radius;
        const z = camp.z + Math.sin(angle) * radius;
        points.push(new THREE.Vector3(x, this.terrain.heightAt(x, z) + t.markerLift, z));
      }
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false });
      const line = new THREE.Line(geometry, material);
      line.renderOrder = 60;
      this.markers.add(line);
      if (withBeacon) {
        const base = this.terrain.heightAt(camp.x, camp.z);
        const beaconGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(camp.x, base + 1, camp.z),
          new THREE.Vector3(camp.x, base + 12, camp.z),
        ]);
        const beacon = new THREE.Line(beaconGeo, material);
        beacon.renderOrder = 60;
        this.markers.add(beacon);
      }
    };
    for (const camp of this.camps) {
      if (camp.destroyed) {
        addLoop(camp, this.stageOf(camp).radius * 0.6, 0x8a8078, 0.6, false);
      } else {
        const stage = this.stageOf(camp);
        const color = camp.stage >= 3 ? 0xffd75e : t.markerColor;
        addLoop(camp, stage.radius + 1.2, color, t.markerOpacity, true);
      }
    }
  }

  // Test button: move every living camp on to its next stage.
  advanceAllStage() {
    const now = this.town.time;
    const names = [];
    for (const camp of this.camps) {
      if (camp.destroyed) continue;
      const maxStage = Math.min(this.stages.length - 1, this._siteMaxStage(camp));
      if (camp.stage >= maxStage) continue;
      this._growCamp(camp, camp.stage + 1, now, true);
      names.push(`${camp.siteName} → ${this.stageOf(camp).label}`);
    }
    if (names.length === 0) {
      this.cb.notify?.('Every Roman camp is already at its largest stage.', 'info');
      return { ok: false, changed: 0 };
    }
    this.cb.notify?.(`Camps moved on: ${names.join(', ')}.`, 'info');
    this.cb.onMajorEvent?.('campStageTest');
    return { ok: true, changed: names.length };
  }

  // ---------- HUD, readout and debug ----------

  getSummary() {
    const living = this.living();
    const labels = living.map((camp) => this.stageOf(camp).label);
    return {
      count: living.length,
      total: this.camps.length,
      anger: Math.round(this.anger),
      angerMax: this.c.anger.max,
      capacity: this.waveCapacity(),
      stages: labels,
    };
  }

  readoutText() {
    const now = this.town.time;
    const parts = [];
    parts.push(`Roman anger ${Math.round(this.anger)} / ${this.c.anger.max}`);
    const rest = this.combat?.restUntil > now;
    if (rest) {
      const days = Math.max(0.1, (this.combat.restUntil - now) / this.dayLength);
      parts.push(`regrouping, next attack in about ${days.toFixed(1)} days`);
    }
    if (this.livingCount() === 0) {
      parts.push('no camps stand; new forces march in from the map edge');
    }
    for (const camp of this.camps) {
      const stage = this.stageOf(camp);
      if (camp.destroyed) {
        if (camp.returnAt !== null) {
          const days = Math.max(0, camp.returnAt - now) / this.dayLength;
          const blocked = this._siteBlocked(camp) ? 'site held' : `returns in ${days.toFixed(1)} days`;
          parts.push(`${camp.siteName}: destroyed (${blocked})`);
        }
        continue;
      }
      let text = `${camp.siteName}: ${stage.label}, ${Math.ceil(camp.hp)}/${Math.round(camp.maxHp)} hp, `
        + `supplies ${Math.floor(camp.supplies)}/${this.c.growth.maxSupplies}, `
        + `army room ${this.effectiveCapacity(camp)}/${stage.capacity}`;
      if (camp.burning) text += ', burning';
      if (camp.carts.length > 0) text += ', cart out';
      parts.push(text);
    }
    return parts.join(' · ');
  }

  debugState() {
    const now = this.town.time;
    return {
      anger: this.anger,
      nextCampId: this.nextCampId,
      nextCartId: this.nextCartId,
      forceMarchAt: this.forceMarchAt,
      testReveal: this.testReveal,
      sites: this.sites.map((site) => ({ ...site })),
      capacity: this.waveCapacity(),
      camps: this.camps.map((camp) => {
        const stage = this.stageOf(camp);
        const garrison = this.unitSystem.units.filter((u) => u.isRoman && u.campId === camp.id && !u.dead).length;
        return {
          id: camp.id, siteId: camp.siteId, siteName: camp.siteName, x: camp.x, z: camp.z,
          stage: camp.stage, stageId: stage.id, label: stage.label,
          hp: camp.hp, maxHp: camp.maxHp, supplies: camp.supplies,
          structures: camp.structures, roads: camp.roads,
          capacity: this.effectiveCapacity(camp), maxCapacity: stage.capacity,
          garrison, destroyed: camp.destroyed, destroyedAt: camp.destroyedAt, returnAt: camp.returnAt,
          burning: camp.burning, burnRemaining: camp.burnRemaining,
          alarmAt: camp.alarmAt, alarmFired: camp.alarmFired,
          carts: camp.carts.length, upgradeProgress: camp.upgradeProgress,
          blocked: camp.destroyed ? Boolean(this._siteBlocked(camp)) : false,
          returnInDays: camp.returnAt !== null ? Math.max(0, camp.returnAt - now) / this.dayLength : null,
        };
      }),
    };
  }

  // ---------- Frame update ----------

  update(dt) {
    const now = this.town.time;
    // Update 8: anger cools faster in winter (quiet Romans) and slower in summer (aggressive Romans).
    const cool = this.c.anger.coolPerDay * (this.weather ? this.weather.angerCoolMult() : 1);
    this.anger = Math.max(0, this.anger - cool * dt / this.dayLength);
    for (const camp of this.camps) {
      if (camp.destroyed) {
        this._updateDestroyed(camp, now);
        continue;
      }
      this._updateAlarm(camp, now);
      if (camp.destroyed) continue;
      this._updateBurning(camp, dt, now);
      if (camp.destroyed) continue;
      this._updateCampGrowth(camp, dt, now);
      this._updateGarrisonReinforce(camp, dt, now);
      this._updateCarts(camp, dt, now);
    }
    this._updateFounding(now);
    this._updateForceMarch(now);
    this._updateRaiders(dt, now);
    if (this.testReveal) this._refreshMarkers();
  }
}
