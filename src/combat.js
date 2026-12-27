import { RomanFlowField } from './romanFlow.js';
import { HealthBars } from './healthBars.js';

const TWO_PI = Math.PI * 2;

// Health, wounds, militia, Roman waves, defenses, repairers and game over.
export class CombatSystem {
  constructor(scene, terrain, settings, unitSystem, town, nav, callbacks = {}) {
    this.scene = scene;
    this.terrain = terrain;
    this.settings = settings;
    this.unitSystem = unitSystem;
    this.town = town;
    this.nav = nav;
    this.cb = callbacks;
    this.c = settings.combat;
    this.soldierCfg = settings.combat.soldiers;
    this.dayLength = settings.town.dayLengthSeconds;

    this.wave = 0;
    this.firstAttackTime = (this.c.waves.firstAttackDay - 1) * this.dayLength;
    this.nextWaveTime = this.firstAttackTime;
    this.nextGapDays = null;
    this.warningWasActive = false;
    this.spawnSideIndex = -1;
    this.spawnOffset = 0;

    this.flows = new Map();
    this.flowsSignature = '';
    this.kingFallen = false;
    this.hadCompletedHall = false;
    this.hallLostAt = null;
    this.prevHallExists = Boolean(this._hall());
    this.gameOver = false;
    this.gameOverReason = '';
    this._romanMap = new Map();
    this._resourceTargets = [];
    this.raidWasActive = false;
    this.scouting = null;

    this.healthBars = new HealthBars(scene, settings);
  }

  attachScouting(scouting) {
    this.scouting = scouting;
  }

  _buildingKnown(building) {
    if (!building) return false;
    return !this.scouting || this.scouting.knowsBuilding(building.uid);
  }

  _kingKnown() {
    return !this.scouting || this.scouting.knowsKing();
  }

  // All targets the Romans currently know about, or every town target when no scouting is attached.
  _knownTargetOptions() {
    if (this.scouting) return this.scouting.romanTargetOptions();
    const options = [];
    const hall = this._hall();
    if (hall && hall.health > 0) options.push({ kind: 'hall', uid: hall.uid, ref: hall, weight: 0.4 });
    const king = this._king();
    if (king && !king.wounded) options.push({ kind: 'king', uid: 0, ref: king, weight: 0.2 });
    for (const b of this._resourceTargets) {
      options.push({ kind: 'resources', uid: b.uid, ref: b, weight: 0.4 });
    }
    for (const b of this.town.buildings) {
      if (b.health <= 0 || b.type === 'townHall' || this.c.resourceTypes[b.type]) continue;
      options.push({ kind: 'building', uid: b.uid, ref: b, weight: 0.1 });
    }
    return options;
  }

  // ---------- Helpers ----------

  _now() {
    return this.town.time;
  }

  _king() {
    return this.unitSystem.units.find((unit) => unit.isKing && !unit.dead) || null;
  }

  _hall() {
    return this.town.buildings.find((building) => building.type === 'townHall') || null;
  }

  _buildingByUid(uid) {
    if (!uid) return null;
    return this.town.buildings.find((building) => building.uid === uid) || null;
  }

  _aliveRomans() {
    return this.unitSystem.units.filter((unit) => unit.isRoman && !unit.dead && !unit.wounded);
  }

  careAvailable() {
    return this.town.buildings.some((building) => building.type === 'healer' && building.completed);
  }

  // A wounded townsperson dies 50% of the time without care, 30% with a healer's hut,
  // or 20% with a healer's hut and Herbal care research.
  deathChanceFor(unitOrTeam) {
    const team = typeof unitOrTeam === 'string' ? unitOrTeam : unitOrTeam.team;
    if (team === 'town' && this.careAvailable()) {
      if (this.town.hasResearch?.('herbalCare')) return this.settings.research.effects.herbalDeathChance;
      return this.c.wounds.deathChanceWithHealer;
    }
    return this.c.wounds.deathChanceNoCare;
  }

  rollWoundDeath(unitOrTeam) {
    return Math.random() < this.deathChanceFor(unitOrTeam);
  }

  _buildingEdgeDistance(unit, building) {
    const dx = Math.max(0, Math.abs(unit.x - building.x) - building.width / 2);
    const dz = Math.max(0, Math.abs(unit.z - building.z) - building.depth / 2);
    return Math.hypot(dx, dz);
  }

  // ---------- Waves and test spawns ----------

  _waveCount(number) {
    const w = this.c.waves;
    return Math.min(w.countCap, w.baseCount + w.countGrowth * (number - 1));
  }

  _waveStrength(number) {
    const r = this.c.romans;
    return Math.min(r.maxStrength, 1 + (number - 1) * r.strengthPerWave);
  }

  _nextGapDays() {
    const w = this.c.waves;
    return w.gapDaysMin + Math.random() * (w.gapDaysMax - w.gapDaysMin);
  }

  _startWave(now) {
    this.wave += 1;
    const number = this.wave;
    const strength = this._waveStrength(number);
    const wanted = this._waveCount(number);
    const alive = this._aliveRomans().length;
    const count = Math.max(0, Math.min(wanted, this.c.waves.countCap - alive));
    const spawned = this._spawnRomans(count, strength, { spreadAll: false });
    const gapDays = this._nextGapDays();
    this.nextWaveTime = now + gapDays * this.dayLength;
    this.nextGapDays = gapDays;
    this.warningWasActive = false;
    return { wave: number, count: spawned, strength, gapDays, nextWaveTime: this.nextWaveTime };
  }

  _warningWindow() {
    const horn = this.town.hornExtraWarningSeconds?.() || 0;
    return this.c.waves.warningSeconds + horn;
  }

  _updateWaves(now) {
    const lead = this.nextWaveTime - now;
    const window = this._warningWindow();
    const warning = lead > 0 && lead <= window;
    if (warning && !this.warningWasActive) {
      this.warningWasActive = true;
      const horn = this.town.hornExtraWarningSeconds?.() || 0;
      this.cb.notify?.(horn > 0
        ? `The warning horn sounds! Romans are coming! Attack in ${Math.ceil(lead)} seconds.`
        : `Romans are coming! Attack in ${Math.ceil(lead)} seconds.`, 'error');
    } else if (!warning && lead > window) {
      this.warningWasActive = false;
    }
    if (now >= this.nextWaveTime) {
      const result = this._startWave(now);
      if (result.count > 0) {
        this.cb.notify?.(`Roman attack! ${result.count} soldiers are coming.`, 'error');
      } else {
        this.cb.notify?.('Roman attack! More soldiers are gathering.', 'error');
      }
    }
  }

  startAttackNow() {
    if (this.gameOver) return { ok: false, reason: 'The game is over.' };
    const now = this._now();
    const result = this._startWave(now);
    this.cb.notify?.(`Test attack: ${result.count} Romans are attacking.`, 'error');
    return { ok: true, ...result };
  }

  spawnStressTest() {
    if (this.gameOver) return { ok: false, reason: 'The game is over.' };
    const count = this._spawnRomans(this.c.stressTest.count, 1, { spreadAll: true, ladders: false });
    this.cb.notify?.(`Test: ${count} Roman units spawned.`, 'info');
    return { ok: true, count };
  }

  _spawnSideOf(ix, iz, cols) {
    const dl = ix;
    const dr = cols - 1 - ix;
    const dt = iz;
    const db = cols - 1 - iz;
    const m = Math.min(dl, dr, dt, db);
    if (m === dr) return 'east';
    if (m === db) return 'south';
    if (m === dl) return 'west';
    return 'north';
  }

  _spawnCandidates(sideFilter) {
    const nav = this.nav;
    const cols = nav.cols;
    const margin = this.c.romans.spawnMargin;
    const band = this.c.romans.spawnBandWidth;
    const minDist = this.c.romans.minSpawnDistance;
    const center = this._hall() || { x: 0, z: 4 };
    const list = [];
    for (let iz = 0; iz < cols; iz++) {
      for (let ix = 0; ix < cols; ix++) {
        const edgeDist = Math.min(ix, cols - 1 - ix, iz, cols - 1 - iz);
        if (edgeDist < margin || edgeDist > margin + band) continue;
        const index = iz * cols + ix;
        if (nav.romanWalkable[index] !== 1) continue;
        const x = nav.cellCenterX(ix);
        const z = nav.cellCenterZ(iz);
        if (Math.hypot(x - center.x, z - center.z) < minDist) continue;
        const side = this._spawnSideOf(ix, iz, cols);
        if (sideFilter && side !== sideFilter) continue;
        list.push({ x, z, ix, iz, side });
      }
    }
    return list;
  }

  _spawnPositions(count, spreadAll) {
    let list;
    if (!spreadAll) {
      this.spawnSideIndex = (this.spawnSideIndex + 1) % 4;
      const side = ['east', 'south', 'west', 'north'][this.spawnSideIndex];
      list = this._spawnCandidates(side);
      if (list.length < count) list = this._spawnCandidates(null);
    } else {
      list = this._spawnCandidates(null);
    }
    if (list.length < count) {
      const nav = this.nav;
      const center = this._hall() || { x: 0, z: 4 };
      const seen = new Set(list.map((c) => `${c.ix},${c.iz}`));
      for (let iz = 0; iz < nav.cols; iz++) {
        for (let ix = 0; ix < nav.cols; ix++) {
          const key = `${ix},${iz}`;
          if (seen.has(key)) continue;
          const index = iz * nav.cols + ix;
          if (nav.romanWalkable[index] !== 1) continue;
          const x = nav.cellCenterX(ix);
          const z = nav.cellCenterZ(iz);
          if (Math.hypot(x - center.x, z - center.z) < this.c.romans.minSpawnDistance * 0.7) continue;
          list.push({ x, z, ix, iz });
        }
      }
      list.sort((a, b) => Math.hypot(b.x - center.x, b.z - center.z) - Math.hypot(a.x - center.x, a.z - center.z));
    }
    if (list.length === 0) return [];
    list.sort((a, b) => Math.atan2(a.z - 4, a.x) - Math.atan2(b.z - 4, b.x));
    const n = list.length;
    const start = spreadAll ? 0 : ((this.spawnOffset += 17) % n);
    const positions = [];
    for (let i = 0; i < count; i++) {
      const entry = list[(start + Math.floor((i * n) / Math.max(1, count))) % n];
      positions.push({ x: entry.x, z: entry.z });
    }
    return positions;
  }

  _assignInitialTarget(unit, index) {
    const options = this._knownTargetOptions();
    if (options.length === 0) {
      // Nothing is known yet: the soldier will join the search for the town.
      unit.targetKind = null;
      unit.targetUid = 0;
      return;
    }
    // Keep the old order: town hall, King, resource buildings, other buildings.
    const order = { hall: 0, king: 1, resources: 2, building: 3 };
    options.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
    let choice;
    if (index < options.length) {
      choice = options[index];
    } else {
      const weightOf = (o) => o.weight ?? 0.2;
      let total = 0;
      for (const o of options) total += weightOf(o);
      let roll = Math.random() * total;
      choice = options[options.length - 1];
      for (const o of options) {
        roll -= weightOf(o);
        if (roll <= 0) {
          choice = o;
          break;
        }
      }
    }
    unit.targetKind = choice.kind;
    unit.targetUid = choice.uid;
  }

  _spawnRomans(count, strength, options = {}) {
    if (count <= 0) return 0;
    const positions = this._spawnPositions(count, Boolean(options.spreadAll));
    const center = this._hall() || { x: 0, z: 4 };
    let spawned = 0;
    for (let i = 0; i < positions.length && spawned < count; i++) {
      const pos = positions[i];
      const unit = this.unitSystem.addRoman(pos.x, pos.z);
      unit.maxHealth = this.c.health.roman * strength;
      unit.health = unit.maxHealth;
      unit.damage = this.c.romans.damage * strength;
      unit.speed = this.c.romans.speed;
      unit.facing = Math.atan2(center.x - pos.x, center.z - pos.z);
      unit.attackTimer = Math.random() * this.c.romans.attackInterval;
      unit.thinkTimer = Math.random() * this.c.romans.thinkInterval;
      const every = Math.max(1, this.c.romans.ladderEvery || 3);
      const hasLadder = options.ladders !== false && i % every === 0;
      unit.hasLadder = hasLadder;
      if (hasLadder) this.unitSystem.addRomanLadder(unit);
      this._assignInitialTarget(unit, i);
      spawned += 1;
    }
    if (spawned > 0) {
      // Resource targets may have changed after this batch started.
      this._resourceTargets = this.town.buildings.filter(
        (b) => b.completed && b.health > 0 && this.c.resourceTypes[b.type],
      );
    }
    return spawned;
  }

  // ---------- Targets and flow fields ----------

  _refreshFlowSignature() {
    const sig = this.town.buildings.map((b) => `${b.uid}:${b.type}`).join(',');
    if (sig !== this.flowsSignature) {
      this.flows.clear();
      this.flowsSignature = sig;
    }
  }

  _resolveTarget(unit, allowRetarget) {
    if (unit.targetKind === 'king') {
      const king = this._king();
      if (king && !king.wounded && this._kingKnown()) return { kind: 'king', ref: king };
      if (!allowRetarget) return null;
      unit.targetKind = null;
      unit.targetUid = 0;
    } else if (unit.targetKind === 'hall') {
      const hall = this._hall();
      if (hall && hall.health > 0 && this._buildingKnown(hall)) return { kind: 'building', ref: hall };
      if (!allowRetarget) return null;
      unit.targetKind = null;
      unit.targetUid = 0;
    } else if (unit.targetKind === 'resources') {
      let b = this._buildingByUid(unit.targetUid);
      if (b && b.health > 0 && this._buildingKnown(b)) return { kind: 'building', ref: b };
      const resources = this._resourceTargets.filter((entry) => this._buildingKnown(entry));
      if (allowRetarget && resources.length > 0) {
        b = resources[(unit.id + this.wave) % resources.length];
        unit.targetUid = b.uid;
        return { kind: 'building', ref: b };
      }
      if (!allowRetarget) return null;
      unit.targetKind = null;
      unit.targetUid = 0;
    } else if (unit.targetKind === 'building') {
      const b = this._buildingByUid(unit.targetUid);
      if (b && b.health > 0 && this._buildingKnown(b)) return { kind: 'building', ref: b };
      if (!allowRetarget) return null;
      unit.targetKind = null;
      unit.targetUid = 0;
    } else if (!allowRetarget) {
      return null;
    }
    return allowRetarget ? this._pickNewTarget(unit) : null;
  }

  _pickNewTarget(unit) {
    const options = this._knownTargetOptions();
    if (options.length === 0) {
      unit.targetKind = null;
      unit.targetUid = 0;
      return null;
    }
    let choice = options.find((o) => o.kind === 'hall');
    if (!choice) choice = options.find((o) => o.kind === 'king');
    if (!choice) {
      const resources = options.filter((o) => o.kind === 'resources');
      if (resources.length > 0) choice = resources[(unit.id + this.wave) % resources.length];
    }
    if (!choice) {
      const others = options.filter((o) => o.kind === 'building');
      if (others.length > 0) choice = others[unit.id % others.length];
    }
    if (!choice) choice = options[unit.id % options.length];
    unit.targetKind = choice.kind;
    unit.targetUid = choice.uid;
    return { kind: choice.kind === 'king' ? 'king' : 'building', ref: choice.ref };
  }

  // No known targets: soldiers walk search waypoints until they see the town.
  _romanSearchThink(unit, now) {
    const search = this.settings.scouting?.romanSearch;
    if (!search || !search.points || search.points.length === 0) return;
    const points = search.points;
    if (unit.searchWaypoint === null || unit.searchWaypoint === undefined) {
      unit.searchWaypoint = unit.id % points.length;
    }
    const pt = points[unit.searchWaypoint % points.length];
    const dist = Math.hypot(unit.x - pt.x, unit.z - pt.z);
    const sameTarget = unit.searchTarget &&
      Math.hypot(unit.searchTarget.x - pt.x, unit.searchTarget.z - pt.z) < 0.5;
    const pathFinished = !unit.searchPath || unit.searchPathIndex >= unit.searchPath.length;
    if (!sameTarget || pathFinished) {
      if (dist <= search.reach) {
        unit.searchWaypoint = (unit.searchWaypoint + 1) % points.length;
        unit.searchPath = null;
        unit.searchTarget = null;
        unit.searchWaypointStartedAt = now;
        return;
      }
      if (unit.searchWaypointStartedAt && now - unit.searchWaypointStartedAt > 14) {
        unit.searchWaypoint = (unit.searchWaypoint + 1) % points.length;
        unit.searchWaypointStartedAt = now;
      }
      const path = this.nav.findPath({ x: unit.x, z: unit.z }, pt, 'roman') ||
        this.nav.findPath({ x: unit.x, z: unit.z }, pt);
      unit.searchTarget = { x: pt.x, z: pt.z };
      unit.searchWaypointStartedAt = now;
      unit.searchPath = (path && path.length > 0) ? path : [{ x: pt.x, z: pt.z }];
      unit.searchPathIndex = 0;
    }
    unit.flowDir = null;
    unit.breachUid = 0;
  }

  _buildingSeeds(building) {
    const nav = this.nav;
    const cols = nav.cols;
    const half = this.terrain.half;
    const cell = nav.cell;
    const radius = this.c.romans.flowSeedRadius;
    const left = building.x - building.width / 2 - radius;
    const right = building.x + building.width / 2 + radius;
    const top = building.z - building.depth / 2 - radius;
    const bottom = building.z + building.depth / 2 + radius;
    const i0 = Math.max(0, Math.floor((left + half) / cell));
    const i1 = Math.min(cols - 1, Math.floor((right + half) / cell));
    const j0 = Math.max(0, Math.floor((top + half) / cell));
    const j1 = Math.min(cols - 1, Math.floor((bottom + half) / cell));
    const openSeeds = [];
    const defenseSeeds = [];
    for (let iz = j0; iz <= j1; iz++) {
      for (let ix = i0; ix <= i1; ix++) {
        const x = nav.cellCenterX(ix);
        const z = nav.cellCenterZ(iz);
        const dx = Math.max(0, Math.abs(x - building.x) - building.width / 2);
        const dz = Math.max(0, Math.abs(z - building.z) - building.depth / 2);
        if (Math.hypot(dx, dz) > radius) continue;
        const index = iz * cols + ix;
        if (nav.romanWalkable[index] === 1) openSeeds.push(index);
        else if (nav.defenseGrid[index] === 1) defenseSeeds.push(index);
      }
    }
    // Prefer open ground near the target. Only when walls leave no open cell in reach
    // (a tight ring around the target) do the wall cells around it become the seeds.
    const seeds = openSeeds.length > 0 ? openSeeds : defenseSeeds;
    if (seeds.length === 0) {
      const centerCell = nav.cellAt(building.x, building.z);
      if (centerCell >= 0) {
        for (const cell of this._nearbyAllowedCells(centerCell, 8)) seeds.push(cell);
      }
    }
    return seeds;
  }

  _nearbyAllowedCells(cell, rings) {
    const nav = this.nav;
    const cols = nav.cols;
    if (cell < 0 || cell >= nav.cols * nav.cols) return [];
    const cx = cell % cols;
    const cz = (cell / cols) | 0;
    const allowed = (index) => nav.romanWalkable[index] === 1 || nav.defenseGrid[index] === 1;
    for (let ring = 0; ring <= rings; ring++) {
      const found = [];
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          const ix = cx + dx;
          const iz = cz + dz;
          if (ix < 0 || iz < 0 || ix >= cols || iz >= cols) continue;
          const index = iz * cols + ix;
          if (allowed(index)) found.push(index);
        }
      }
      if (found.length > 0) return found;
    }
    return [];
  }

  _kingSeeds(king) {
    const nav = this.nav;
    const cell = nav.cellAt(king.x, king.z);
    const allowed = (index) => nav.romanWalkable[index] === 1 || nav.defenseGrid[index] === 1;
    if (cell >= 0 && allowed(cell)) return [cell];
    return this._nearbyAllowedCells(cell, 6);
  }

  _getFlow(target, now) {
    let flow = null;
    if (target.kind === 'king') {
      const king = target.ref;
      const cell = this.nav.cellAt(king.x, king.z);
      flow = this.flows.get('king');
      if (!flow) {
        flow = new RomanFlowField(this.nav, this.c.romans.flowDefenseCost, this.c.romans.flowGateCost);
        flow.kingCell = cell;
        flow.build(this._kingSeeds(king));
        flow.builtAt = now;
        this.flows.set('king', flow);
      } else if (flow.kingCell !== cell && now - flow.builtAt >= 0.6) {
        flow.kingCell = cell;
        flow.build(this._kingSeeds(king));
        flow.builtAt = now;
      }
      flow.goalX = king.x;
      flow.goalZ = king.z;
      return flow;
    }

    const building = target.ref;
    const key = `b:${building.uid}`;
    flow = this.flows.get(key);
    if (!flow) {
      flow = new RomanFlowField(this.nav, this.c.romans.flowDefenseCost, this.c.romans.flowGateCost);
      flow.goalX = building.x;
      flow.goalZ = building.z;
      flow.build(this._buildingSeeds(building));
      flow.builtAt = now;
      this.flows.set(key, flow);
    }
    return flow;
  }

  _dirTowardRect(unit, building) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const cx = clamp(unit.x, building.x - building.width / 2, building.x + building.width / 2);
    const cz = clamp(unit.z, building.z - building.depth / 2, building.z + building.depth / 2);
    let dx = cx - unit.x;
    let dz = cz - unit.z;
    let len = Math.hypot(dx, dz);
    if (len > 1e-6) return { x: dx / len, z: dz / len };
    dx = building.x - unit.x;
    dz = building.z - unit.z;
    len = Math.hypot(dx, dz) || 1;
    return { x: dx / len, z: dz / len };
  }

  _nearestDefense(unit, allowClimbable = false) {
    let best = null;
    let bestDist = 40;
    for (const b of this.town.buildings) {
      const def = this.settings.buildings.types[b.type];
      if (!def || !def.defense || b.health <= 0) continue;
      if (def.climbable && !allowClimbable) continue;
      const d = this._buildingEdgeDistance(unit, b);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  }

  // ---------- Roman AI ----------

  _romanInRange(unit, target) {
    const r = this.c.romans;
    if (target.kind === 'king') {
      return Math.hypot(target.ref.x - unit.x, target.ref.z - unit.z) <= r.attackRange + 0.35;
    }
    return this._buildingEdgeDistance(unit, target.ref) <= r.attackRange;
  }

  _targetPosition(target) {
    return target.ref;
  }

  _romanThink(unit, now) {
    const r = this.c.romans;
    if (this.scouting) this.scouting.soldierSight(unit, now);

    // Stone walls: a Roman with a ladder walks to the wall, climbs it, and drops down the far side.
    if (unit.climbUid) {
      const wall = this._buildingByUid(unit.climbUid);
      const wallDef = wall ? this.settings.buildings.types[wall.type] : null;
      if (!wall || wall.health <= 0 || !wallDef?.climbable) {
        unit.climbUid = 0;
        unit.climbRemaining = -1;
      } else if (unit.climbRemaining >= 0) {
        unit.flowDir = null;
        unit.breachUid = 0;
        unit.facing = Math.atan2(wall.x - unit.x, wall.z - unit.z);
        return;
      } else if (!unit.hasLadder) {
        unit.climbUid = 0;
        unit.climbRemaining = -1;
      } else if (this._buildingEdgeDistance(unit, wall) <= r.attackRange + r.breachReach) {
        unit.climbRemaining = r.ladderSeconds;
        unit.flowDir = null;
        unit.breachUid = 0;
        return;
      } else {
        unit.flowDir = this._dirTowardRect(unit, wall);
        unit.breachUid = 0;
        return;
      }
    }

    const target = this._resolveTarget(unit, true);
    if (!target) {
      unit.flowDir = null;
      unit.breachUid = 0;
      this._romanSearchThink(unit, now);
      return;
    }
    unit.searchPath = null;
    unit.searchTarget = null;
    unit.searchWaypoint = null;
    unit.searchWaypointStartedAt = 0;

    if (this._romanInRange(unit, target)) {
      unit.flowDir = null;
      unit.breachUid = 0;
      return;
    }

    const flow = this._getFlow(target, now);
    const step = flow.query(unit.x, unit.z);
    if (step && step.defenseUid) {
      const defense = this._buildingByUid(step.defenseUid);
      const defenseDef = defense ? this.settings.buildings.types[defense.type] : null;
      if (defense && defense.health > 0 && defenseDef?.defense) {
        if (defenseDef.climbable) {
          if (unit.hasLadder) {
            unit.climbUid = defense.uid;
            unit.climbRemaining = -1;
            unit.breachUid = 0;
            unit.flowDir = this._dirTowardRect(unit, defense);
          } else {
            // No ladder: stone cannot be broken by hand, so wait at the wall.
            unit.breachUid = 0;
            const pos = this._targetPosition(target);
            const dx = pos.x - unit.x;
            const dz = pos.z - unit.z;
            const len = Math.hypot(dx, dz) || 1;
            unit.flowDir = { x: dx / len, z: dz / len };
          }
          return;
        }
        unit.breachUid = defense.uid;
        if (this._buildingEdgeDistance(unit, defense) <= r.attackRange + r.breachReach) {
          unit.flowDir = null;
        } else {
          unit.flowDir = this._dirTowardRect(unit, defense);
        }
        return;
      }
    }

    unit.breachUid = 0;
    if (step) {
      unit.flowDir = { x: step.x, z: step.z };
      return;
    }

    // No full route: break a nearby defense, or walk straight at the target.
    const defense = this._nearestDefense(unit);
    if (defense) {
      unit.breachUid = defense.uid;
      if (this._buildingEdgeDistance(unit, defense) <= r.attackRange + r.breachReach) {
        unit.flowDir = null;
      } else {
        unit.flowDir = this._dirTowardRect(unit, defense);
      }
      return;
    }
    const pos = this._targetPosition(target);
    const dx = pos.x - unit.x;
    const dz = pos.z - unit.z;
    const len = Math.hypot(dx, dz) || 1;
    unit.flowDir = { x: dx / len, z: dz / len };
  }

  // Drops the Roman down the far side of a climbed stone wall.
  _finishClimb(unit, wall) {
    const r = this.c.romans;
    let dx = unit.x - wall.x;
    let dz = unit.z - wall.z;
    let len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      const target = this._resolveTarget(unit, false);
      const tx = target ? target.ref.x : wall.x;
      const tz = target ? target.ref.z : wall.z + 1;
      dx = wall.x - tx;
      dz = wall.z - tz;
      len = Math.hypot(dx, dz) || 1;
    }
    dx /= len;
    dz /= len;
    const hx = wall.width / 2;
    const hz = wall.depth / 2;
    const limit = this.terrain.half - 1.4;
    // Prefer dropping down on the side that faces the target, so a climb always
    // takes the Roman past the wall instead of back along the same wall line.
    let gx = dx;
    let gz = dz;
    const target = this._resolveTarget(unit, false);
    if (target) {
      const pos = this._targetPosition(target);
      const fx = pos.x - wall.x;
      const fz = pos.z - wall.z;
      const fl = Math.hypot(fx, fz);
      if (fl > 1e-6) {
        gx = fx / fl;
        gz = fz / fl;
      }
    }
    const tries = [[gx, gz], [dx, dz], [-dz, dx], [dz, -dx], [-gx, -gz], [-dx, -dz]];
    let ex = wall.x;
    let ez = wall.z;
    for (const [tx, tz] of tries) {
      const l = Math.hypot(tx, tz);
      if (l < 1e-6) continue;
      const ndx = tx / l;
      const ndz = tz / l;
      const sx = Math.abs(ndx) > 1e-6 ? hx / Math.abs(ndx) : Infinity;
      const sz = Math.abs(ndz) > 1e-6 ? hz / Math.abs(ndz) : Infinity;
      const reach = Math.min(sx, sz) + unit.radius + r.ladderCrossMargin;
      const cx = wall.x - ndx * reach;
      const cz = wall.z - ndz * reach;
      if (cx < -limit || cx > limit || cz < -limit || cz > limit) continue;
      ex = cx;
      ez = cz;
      const cell = this.nav.cellAt(cx, cz);
      if (cell >= 0 && this.nav.romanWalkable[cell] === 1) break;
    }
    unit.x = Math.max(-limit, Math.min(limit, ex));
    unit.z = Math.max(-limit, Math.min(limit, ez));
    unit.climbUid = 0;
    unit.climbRemaining = -1;
    unit.flowDir = null;
    unit.breachUid = 0;
    unit.searchPath = null;
    unit.searchTarget = null;
    unit.thinkTimer = 0;
    this.cb.notify?.(`A Roman soldier climbed the ${wall.label.toLowerCase()} with a ladder.`, 'info');
  }

  _romanTryAttack(unit) {
    const r = this.c.romans;
    if (unit.breachUid) {
      const breach = this._buildingByUid(unit.breachUid);
      if (breach && breach.health > 0) {
        if (this._buildingEdgeDistance(unit, breach) <= r.attackRange + r.breachReach) {
          unit.flowDir = null;
          unit.facing = Math.atan2(breach.x - unit.x, breach.z - unit.z);
          this._attackBuilding(unit, breach);
        }
        return;
      }
      unit.breachUid = 0;
    }

    const target = this._resolveTarget(unit, false);
    if (!target) return;
    if (!this._romanInRange(unit, target)) return;

    unit.flowDir = null;
    const pos = target.ref;
    unit.facing = Math.atan2(pos.x - unit.x, pos.z - unit.z);
    if (target.kind === 'king') {
      if (unit.attackTimer > 0) return;
      unit.attackTimer = r.attackInterval * (0.85 + Math.random() * 0.3);
      this.damageUnit(target.ref, unit.damage, unit);
    } else {
      this._attackBuilding(unit, target.ref);
    }
  }

  _attackBuilding(unit, building) {
    if (unit.attackTimer > 0) return;
    const r = this.c.romans;
    unit.attackTimer = r.attackInterval * (0.85 + Math.random() * 0.3);
    const def = this.settings.buildings.types[building.type];
    // Stone walls cannot be pulled down by hand; soldiers must climb them with ladders.
    if (def?.climbable) return;
    this.damageBuilding(building, unit.damage, unit);
    if (building.destroyed || building.health <= 0) return;
    // Sharpened stakes and spike pits hurt the Romans who strike them.
    if (def?.thorns) {
      this.damageUnit(unit, def.thorns, building);
      if (unit.dead || unit.wounded) return;
    }
    // Wooden defences can catch fire when Romans attack them.
    if (def?.material === 'wood' && def.defense && !building.burning) {
      if (Math.random() < r.fire.igniteChance) {
        building.burning = true;
        building.burnRemaining = r.fire.burnSeconds;
        this.cb.notify?.(`The Romans set fire to the ${building.label.toLowerCase()}!`, 'error');
        this.cb.onMajorEvent?.('fire', building);
      }
    }
  }

  // Burning wooden defences lose health until the fire dies down or the defence falls.
  _updateFires(now, dt) {
    const r = this.c.romans;
    for (const building of this.town.buildings.slice()) {
      if (!building.burning || building.health <= 0) continue;
      const def = this.settings.buildings.types[building.type];
      if (def?.material !== 'wood') {
        building.burning = false;
        building.burnRemaining = 0;
        continue;
      }
      building.burnRemaining = Math.max(0, building.burnRemaining - dt);
      this.damageBuilding(building, r.fire.damagePerSecond * dt, null);
      if (building.destroyed || building.health <= 0) continue;
      if (building.burnRemaining <= 0) {
        building.burning = false;
        this.cb.notify?.(`The fire on the ${building.label.toLowerCase()} dies down.`, 'info');
      }
    }
  }

  _updateRomans(now, dt) {
    const r = this.c.romans;
    for (const unit of this.unitSystem.units) {
      if (!unit.isRoman || unit.dead || unit.wounded) continue;
      if (unit.attackTimer > 0) unit.attackTimer = Math.max(0, unit.attackTimer - dt);
      unit.thinkTimer -= dt;

      // While climbing a stone wall the soldier holds still until the ladder timer ends.
      if (unit.climbUid) {
        const wall = this._buildingByUid(unit.climbUid);
        if (!wall || wall.health <= 0) {
          unit.climbUid = 0;
          unit.climbRemaining = -1;
        } else if (unit.climbRemaining >= 0) {
          unit.flowDir = null;
          unit.breachUid = 0;
          unit.facing = Math.atan2(wall.x - unit.x, wall.z - unit.z);
          unit.climbRemaining -= dt;
          if (unit.climbRemaining <= 0) this._finishClimb(unit, wall);
          continue;
        }
      }

      // A soldier who spots a player scout breaks off to chase and catch the scout.
      if (unit.chaseScoutId !== null && unit.chaseScoutId !== undefined) {
        const scout = this.unitSystem.units.find((u) =>
          u.isScout && u.id === unit.chaseScoutId && !u.dead && !u.wounded);
        if (!scout) {
          unit.chaseScoutId = null;
          unit.searchPath = null;
          unit.searchTarget = null;
          unit.thinkTimer = 0;
        } else {
          unit.flowDir = null;
          unit.breachUid = 0;
          const d = Math.hypot(scout.x - unit.x, scout.z - unit.z);
          if (d > r.attackRange + 0.35) {
            unit.chaseRepath = (unit.chaseRepath || 0) - dt;
            if (unit.chaseRepath <= 0 || !unit.searchPath || unit.searchPathIndex >= unit.searchPath.length) {
              const path = this.nav.findPath({ x: unit.x, z: unit.z }, { x: scout.x, z: scout.z }, 'roman') ||
                this.nav.findPath({ x: unit.x, z: unit.z }, { x: scout.x, z: scout.z });
              unit.searchPath = (path && path.length > 0) ? path : [{ x: scout.x, z: scout.z }];
              unit.searchPathIndex = 0;
              unit.chaseRepath = 0.4;
            }
          } else {
            unit.searchPath = null;
            unit.searchTarget = null;
            unit.facing = Math.atan2(scout.x - unit.x, scout.z - unit.z);
            if (unit.attackTimer <= 0) {
              unit.attackTimer = r.attackInterval * (0.85 + Math.random() * 0.3);
              const factor = scout.scoutMode === 'quick' ? 1 : 0.8;
              const damage = unit.damage > 0 ? unit.damage : r.damage;
              this.damageUnit(scout, damage * factor, unit);
            }
          }
          continue;
        }
      }

      if (unit.thinkTimer <= 0) {
        unit.thinkTimer = this.c.romans.thinkInterval * (0.75 + Math.random() * 0.5);
        this._romanThink(unit, now);
      }
      this._romanTryAttack(unit);
    }
  }

  // ---------- Militia AI ----------

  _nearestMilitiaTarget(unit) {
    const m = this.c.militia;
    const king = unit.following ? this._king() : null;
    const hall = unit.following ? null : this._hall();
    let best = null;
    let bestDist = Infinity;
    for (const roman of this._romanMap.values()) {
      if (roman.dead || roman.wounded) continue;
      const d = Math.hypot(roman.x - unit.x, roman.z - unit.z);
      let relevant;
      if (unit.following) {
        if (!king) continue;
        relevant = Math.hypot(roman.x - king.x, roman.z - king.z) <= m.followEngageRadius;
      } else {
        relevant = d <= m.defendRadius || (
          hall && Math.hypot(roman.x - hall.x, roman.z - hall.z) <= m.hallDefendRadius
        );
      }
      if (!relevant) continue;
      if (d < bestDist) {
        bestDist = d;
        best = roman;
      }
    }
    return best;
  }

  _militiaThink(unit) {
    const m = this.c.militia;
    const target = this._nearestMilitiaTarget(unit);
    if (!target) {
      if (unit.militiaChaseKey) this.unitSystem.stopUnit(unit);
      unit.militiaTargetId = null;
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
      return;
    }
    unit.militiaTargetId = target.id;
    const d = Math.hypot(target.x - unit.x, target.z - unit.z);
    if (d <= m.attackRange) {
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
      return;
    }

    // Followers stay under the player's move order until they arrive near the King.
    if (unit.following) {
      const king = this._king();
      if (!king || unit.goal) return;
      if (Math.hypot(target.x - king.x, target.z - king.z) > m.followEngageRadius) return;
    }

    const goalKey = `${target.id}:${Math.floor(target.x * 2)}:${Math.floor(target.z * 2)}`;
    const moved = !unit.chaseGoal ||
      Math.hypot(unit.chaseGoal.x - target.x, unit.chaseGoal.z - target.z) > m.chaseRepathDistance;
    if (unit.militiaChaseKey === goalKey && unit.goal && !moved) return;

    let gx = target.x;
    let gz = target.z;
    if (!this.nav.isWalkableWorld(gx, gz, 'town')) {
      const dx = target.x - unit.x;
      const dz = target.z - unit.z;
      const len = Math.hypot(dx, dz) || 1;
      const back = Math.max(0.1, len - 1.1);
      gx = unit.x + (dx / len) * back;
      gz = unit.z + (dz / len) * back;
      if (!this.nav.isWalkableWorld(gx, gz, 'town')) {
        unit.militiaChaseKey = null;
        unit.chaseGoal = null;
        return;
      }
    }
    if (this.unitSystem.moveToPoint(unit, gx, gz, this.nav)) {
      unit.militiaChaseKey = goalKey;
      unit.chaseGoal = { x: target.x, z: target.z };
    } else {
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
    }
  }

  _updateMilitia(now, dt) {
    const m = this.c.militia;
    for (const unit of this.town.civilians()) {
      if (!unit.militia || unit.wounded) continue;
      if (unit.attackTimer > 0) unit.attackTimer = Math.max(0, unit.attackTimer - dt);
      unit.thinkTimer -= dt;
      if (unit.thinkTimer <= 0) {
        unit.thinkTimer = m.thinkInterval * (0.8 + Math.random() * 0.4);
        this._militiaThink(unit);
      }
      const target = unit.militiaTargetId !== null ? this._romanMap.get(unit.militiaTargetId) : null;
      if (!target || target.dead || target.wounded) {
        if (unit.militiaTargetId !== null) {
          unit.militiaTargetId = null;
          unit.militiaChaseKey = null;
          unit.chaseGoal = null;
        }
        continue;
      }
      const d = Math.hypot(target.x - unit.x, target.z - unit.z);
      if (d > m.attackRange) continue;
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
      unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
      if (unit.attackTimer > 0) continue;
      unit.attackTimer = m.attackInterval * (0.85 + Math.random() * 0.3);
      let damage = unit.weapon === 'spears' ? m.spearDamage : m.toolDamage;
      if (unit.weapon === 'spears' && this.town.hasResearch?.('sharpenedSpears')) {
        damage *= this.settings.research.effects.sharpenedSpearDamageMultiplier;
      }
      this.damageUnit(target, damage, unit);
      if (target.dead || target.wounded) {
        unit.militiaTargetId = null;
      }
    }
  }

  // ---------- Town soldiers ----------

  _soldierType(unit) {
    return this.soldierCfg.types[unit.soldierType] || null;
  }

  _nearestSoldierTarget(unit, radius) {
    let best = null;
    let bestDist = radius;
    for (const roman of this._romanMap.values()) {
      if (roman.dead || roman.wounded) continue;
      const d = Math.hypot(roman.x - unit.x, roman.z - unit.z);
      if (d < bestDist) {
        bestDist = d;
        best = roman;
      }
    }
    return best;
  }

  _soldierAttackDamage(unit, type) {
    let damage = type.damage * (1 + (unit.xp || 0) * this.soldierCfg.xpDamagePerPoint);
    damage *= 1 + (this.town.soldierDamageBonus?.() || 0);
    return damage;
  }

  _soldierThink(unit, type) {
    const cfg = this.soldierCfg;
    let target = unit.soldierTargetId !== null && unit.soldierTargetId !== undefined
      ? this._romanMap.get(unit.soldierTargetId) : null;
    if (target && (target.dead || target.wounded)) target = null;
    if (!target && unit.soldierTargetId !== null && unit.soldierTargetId !== undefined) {
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
    }

    // A player move order keeps them walking; they fight once they arrive.
    if (!target && (unit.goal || unit.path)) {
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      return;
    }
    if (!target) {
      target = this._nearestSoldierTarget(unit, cfg.defendRadius);
      if (target) unit.soldierTargetId = target.id;
    }
    if (!target) {
      if (unit.soldierChaseKey) this.unitSystem.stopUnit(unit);
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      return;
    }
    unit.soldierTargetId = target.id;
    const d = Math.hypot(target.x - unit.x, target.z - unit.z);
    if (d <= type.range) {
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      return;
    }
    const goalKey = `${target.id}:${Math.floor(target.x * 2)}:${Math.floor(target.z * 2)}`;
    if (unit.soldierChaseKey === goalKey && unit.goal && unit.soldierGoal &&
      Math.hypot(unit.soldierGoal.x - target.x, unit.soldierGoal.z - target.z) <= 1) return;

    let gx = target.x;
    let gz = target.z;
    if (!this.nav.isWalkableWorld(gx, gz, 'town')) {
      const dx = target.x - unit.x;
      const dz = target.z - unit.z;
      const len = Math.hypot(dx, dz) || 1;
      const back = Math.max(0.2, len - 1.0);
      gx = unit.x + (dx / len) * back;
      gz = unit.z + (dz / len) * back;
      if (!this.nav.isWalkableWorld(gx, gz, 'town')) {
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
        return;
      }
    }
    if (this.unitSystem.moveToPoint(unit, gx, gz, this.nav)) {
      unit.soldierChaseKey = goalKey;
      unit.soldierGoal = { x: target.x, z: target.z };
    } else {
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
    }
  }

  _updateSoldiers(now, dt) {
    const cfg = this.soldierCfg;
    for (const unit of this.town._soldiers()) {
      if (unit.dead || unit.wounded || unit.inTraining || unit.returningToWork) continue;
      const type = this._soldierType(unit);
      if (!type) continue;
      if (unit.attackTimer > 0) unit.attackTimer = Math.max(0, unit.attackTimer - dt);
      unit.thinkTimer -= dt;
      if (unit.thinkTimer <= 0) {
        unit.thinkTimer = 0.25 * (0.8 + Math.random() * 0.4);
        this._soldierThink(unit, type);
      }
      let target = unit.soldierTargetId !== null && unit.soldierTargetId !== undefined
        ? this._romanMap.get(unit.soldierTargetId) : null;
      if (target && (target.dead || target.wounded)) {
        target = null;
        unit.soldierTargetId = null;
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
      } else if (!target && unit.soldierTargetId !== null && unit.soldierTargetId !== undefined) {
        unit.soldierTargetId = null;
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
      }
      if (!target) continue;
      const d = Math.hypot(target.x - unit.x, target.z - unit.z);
      if (d > type.range) continue;
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
      if (unit.attackTimer > 0) continue;
      unit.attackTimer = type.attackInterval * (0.85 + Math.random() * 0.3);
      let damage = this._soldierAttackDamage(unit, type);
      if (type.cavalryBonus && target.cavalry) damage *= type.cavalryBonus;
      unit.xp = (unit.xp || 0) + cfg.xpPerAttack;
      this.damageUnit(target, damage, unit);
      if (target.dead || target.wounded) {
        unit.xp += cfg.xpPerKill;
        unit.battles = (unit.battles || 0) + 1;
        if (target.dead) unit.kills = (unit.kills || 0) + 1;
        const outcome = target.dead ? 'killed' : 'wounded';
        this.cb.notify?.(`${unit.name || 'A soldier'} ${outcome} a Roman.`, 'info');
        unit.soldierTargetId = null;
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
      }
    }
  }

  // ---------- Damage, wounds and death ----------

  damageUnit(unit, amount, source = null) {
    if (!unit || unit.dead || unit.wounded || amount <= 0) return;
    unit.health = Math.max(0, unit.health - amount);
    unit.lastDamagedAt = this._now();
    if (unit.health <= 0) this._defeatUnit(unit);
  }

  _defeatUnit(unit) {
    if (!unit || unit.dead) return;
    // Scouts are killed outright when caught, on either side.
    if (unit.isScout || unit.isRomanScout) {
      this._killUnit(unit);
      return;
    }
    if (this.rollWoundDeath(unit)) this._killUnit(unit);
    else this._woundUnit(unit);
  }

  _woundUnit(unit) {
    const w = this.c.wounds;
    unit.wounded = true;
    unit.climbUid = 0;
    unit.climbRemaining = -1;
    unit.searchPath = null;
    unit.searchTarget = null;
    unit.soldierTargetId = null;
    unit.soldierChaseKey = null;
    unit.soldierGoal = null;
    unit.health = Math.max(1, Math.round(unit.maxHealth * w.woundedHealthFraction));
    const care = unit.team === 'town' && this.careAvailable();
    unit.recoverAt = this._now() + (care ? w.healerRecoverSeconds : w.recoverSeconds);
    unit.path = null;
    unit.pathIndex = 0;
    unit.goal = null;
    unit.moving = false;
    unit.flowDir = null;
    unit.breachUid = 0;
    unit.attackTimer = 0;
    unit.militiaTargetId = null;
    unit.militiaChaseKey = null;
    unit.chaseGoal = null;
    unit.thinkTimer = 0;
    this.unitSystem.setSelected(unit, false);
    if (unit.isKing) this.cb.notify?.('The King is wounded!', 'error');
    else if (unit.team === 'town') {
      if (unit.soldierType) this.cb.notify?.(`${unit.name || 'A soldier'} was wounded.`, 'info');
      else this.cb.notify?.(unit.militia ? 'A militia fighter was wounded.' : 'A civilian was wounded.', 'info');
    }
  }

  _killUnit(unit) {
    if (unit.dead) return;
    unit.dead = true;
    if (unit.team === 'town') {
      this.town.onUnitDied(unit);
      if (unit.isKing) {
        this.kingFallen = true;
        this.cb.notify?.('The King has fallen!', 'error');
      } else if (unit.isScout) {
        this.cb.notify?.('A scout has been killed.', 'error');
      } else if (unit.soldierType) {
        this.cb.notify?.(`${unit.name || 'A soldier'} has died.`, 'error');
      } else {
        this.cb.notify?.(unit.militia ? 'A militia fighter has died.' : 'A civilian has died.', 'error');
      }
    }
    this.scouting?.onUnitRemoved(unit);
    this.cb.onUnitRemoved?.(unit);
    this.unitSystem.removeUnit(unit);
    this.cb.onMajorEvent?.('death', unit);
  }

  _updateWounded(now) {
    for (const unit of this.unitSystem.units) {
      if (!unit.wounded || unit.dead) continue;
      if (now < unit.recoverAt) continue;
      const w = this.c.wounds;
      unit.wounded = false;
      unit.health = Math.max(1, Math.round(unit.maxHealth * w.recoveredHealthFraction));
      unit.recoverAt = 0;
      unit.flowDir = null;
      unit.breachUid = 0;
      unit.thinkTimer = 0;
      if (unit.isRoman) {
        unit.targetKind = null;
        unit.targetUid = 0;
      } else {
        unit.militiaTargetId = null;
        unit.militiaChaseKey = null;
        unit.chaseGoal = null;
        unit.wanderPause = null;
        unit.soldierTargetId = null;
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
      }
      if (unit.isKing) this.cb.notify?.('The King has recovered.', 'info');
      else if (unit.team === 'town') {
        this.cb.notify?.(unit.soldierType
          ? `${unit.name || 'A soldier'} has recovered.`
          : 'A wounded civilian has recovered.', 'info');
      }
    }
  }

  _lootBuilding(building) {
    const loot = this.c.resourceTypes[building.type];
    if (!loot) return;
    for (const [resource, amount] of Object.entries(loot)) {
      this.town.resources[resource] = Math.max(0, this.town.resources[resource] - amount);
    }
  }

  damageBuilding(building, amount, source = null) {
    if (!building || building.destroyed || building.health <= 0 || amount <= 0) return;
    const def = this.settings.buildings.types[building.type];
    // Stone walls need siege weapons; Roman foot soldiers cannot pull them down by hand.
    if (def?.climbable && source && source.isRoman) return;
    building.health = Math.max(0, building.health - amount);
    building.lastDamagedAt = this._now();
    this._lootBuilding(building);
    if (building.health > 0) return;

    building.destroyed = true;
    building.burning = false;
    building.burnRemaining = 0;
    const wasCompletedHall = building.type === 'townHall' && building.completed;
    const label = building.label.toLowerCase();
    this.scouting?.onBuildingRemoved(building);
    this.cb.removeBuilding?.(building);
    this.cb.notify?.(`The Romans destroyed the ${label}.`, 'error');
    if (wasCompletedHall) {
      this.hadCompletedHall = true;
      if (this.hallLostAt === null) this.hallLostAt = this._now();
    }
    this._refreshFlowSignature();
  }

  // ---------- Game over ----------

  _endGame(reason) {
    if (this.gameOver) return;
    this.gameOver = true;
    this.gameOverReason = reason;
    for (const unit of this.unitSystem.units) {
      unit.flowDir = null;
      if (unit.isRoman) {
        unit.breachUid = 0;
        unit.searchPath = null;
        unit.searchTarget = null;
        unit.climbUid = 0;
        unit.climbRemaining = -1;
      }
      unit.militiaTargetId = null;
      unit.militiaChaseKey = null;
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
    }
    this.cb.onGameOver?.(reason);
  }

  _updateGameState(now) {
    if (this.gameOver) return;
    const hall = this._hall();
    const hallExists = Boolean(hall);
    if (hall && hall.completed) this.hadCompletedHall = true;

    if (this.prevHallExists && !hallExists) {
      if (this.hadCompletedHall && this.hallLostAt === null) {
        this.hallLostAt = now;
        this.cb.notify?.('The town hall has fallen! Start a new hall within 5 days.', 'error');
      } else if (this.hallLostAt !== null) {
        // A new hall site was lost before it finished: the 5-day count starts again.
        this.hallLostAt = now;
      }
    }
    if (hallExists && this.hallLostAt !== null) this.hallLostAt = null;

    const king = this._king();
    const kingFallen = this.kingFallen || !king || king.dead;
    const completedHall = Boolean(hall && hall.completed);
    if (kingFallen && !completedHall) {
      let reason;
      if (hall) reason = 'The King has fallen. No finished town hall stands.';
      else if (this.hadCompletedHall) reason = 'The King and the town hall have both fallen.';
      else reason = 'The King has fallen and no town hall stands.';
      this.prevHallExists = hallExists;
      this._endGame(reason);
      return;
    }

    if (!hallExists && this.hallLostAt !== null) {
      const limit = this.c.gameOver.hallRebuildDays * this.dayLength;
      if (now - this.hallLostAt >= limit) {
        this.prevHallExists = hallExists;
        this._endGame('No new town hall was started within 5 days of losing it.');
        return;
      }
    }
    this.prevHallExists = hallExists;
  }

  // ---------- Frame update and HUD ----------

  update(dt) {
    if (this.gameOver) return;
    const now = this._now();

    this._romanMap.clear();
    for (const unit of this.unitSystem.units) {
      if (unit.team === 'roman' && !unit.dead) this._romanMap.set(unit.id, unit);
    }
    this._resourceTargets = this.town.buildings.filter(
      (b) => b.completed && b.health > 0 && this.c.resourceTypes[b.type],
    );
    this._refreshFlowSignature();

    this._updateWaves(now);
    this._updateWounded(now);
    this._updateFires(now, dt);
    this._updateMilitia(now, dt);
    this._updateSoldiers(now, dt);
    this._updateRomans(now, dt);
    const raidNow = this._aliveRomans().length > 0;
    this.town.setRaidActive?.(raidNow);
    if (this.raidWasActive && !raidNow) this.cb.onMajorEvent?.('attackOver');
    this.raidWasActive = raidNow;
    this._updateGameState(now);
  }

  updateHealthBars(camera) {
    this.healthBars.update(camera, this.unitSystem.units, this.town.buildings, this.terrain);
  }

  getStatus() {
    const now = this._now();
    const lead = this.nextWaveTime - now;
    const warning = !this.gameOver && lead > 0 && lead <= this._warningWindow();
    const romansAlive = this._aliveRomans().length;
    const hallDeadline = this.hallLostAt !== null
      ? Math.max(0, Math.ceil(this.hallLostAt + this.c.gameOver.hallRebuildDays * this.dayLength - now))
      : null;

    let warningText = null;
    let warningTone = 'warning';
    if (!this.gameOver) {
      if (warning) {
        warningText = `Romans are coming! Attack in ${Math.max(1, Math.ceil(lead))}s.`;
        warningTone = 'warning';
      } else if (romansAlive > 0) {
        warningText = `Romans attack! ${romansAlive} in town.`;
        warningTone = 'attack';
      } else if (hallDeadline !== null) {
        const days = Math.max(1, Math.ceil(hallDeadline / this.dayLength));
        warningText = `Town hall lost! Start a new hall within ${days} ${days === 1 ? 'day' : 'days'}.`;
        warningTone = 'warning';
      }
    }

    return {
      wave: this.wave,
      firstAttackDay: this.c.waves.firstAttackDay,
      nextWaveDay: 1 + Math.floor(this.nextWaveTime / this.dayLength),
      secondsToNext: Math.max(0, Math.ceil(lead)),
      romansAlive,
      warningActive: Boolean(warningText),
      warningText,
      warningTone,
      hallDeadlineSeconds: hallDeadline,
      gameOver: this.gameOver,
      gameOverReason: this.gameOverReason,
      totalUnits: this.unitSystem.units.length,
    };
  }
}
