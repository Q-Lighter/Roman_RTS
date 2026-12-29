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
    this.orders = null; // Update 14: formation and battle order system.
    this._resourceTargets = [];
    this.raidWasActive = false;
    this.scouting = null;
    this.camps = null;
    // Update 8: weather changes for rain, fog, drought and the seasons, set by main.
    this.weather = null;
    // Update 9: morale (town spirit, group courage, leaders and elections), set by main.
    this.morale = null;
    // Update 10: shaping the land - routes, carts to ambush and high ground.
    this.land = null;
    // Update 7: early attacks, heavy-defeat rests and prepared next waves.
    this.earlyPending = false;
    this.restUntil = 0;
    this.restDays = 0;
    this.preparedBonus = 0;
    this.regroupReported = false;
    this.waveStats = null;
    this.attackInProgress = false;
    // Update 11B: what the Romans have seen, and the testudo scan timer.
    this.romanSeen = { ranged: 0, cavalry: 0 };
    this.adaptScanTimer = 0;

    this.healthBars = new HealthBars(scene, settings);
  }

  attachScouting(scouting) {
    this.scouting = scouting;
  }

  attachCamps(camps) {
    this.camps = camps;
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
    return this.unitSystem.units.filter((unit) => unit.isRoman && !unit.dead && !unit.wounded && !unit.routing);
  }

  // Romans attacking the town, not the guards who stay at the camps or broken groups that flee.
  _attackingRomans() {
    return this.unitSystem.units.filter((unit) =>
      unit.isRoman && !unit.isCampGarrison && !unit.dead && !unit.wounded && !unit.routing);
  }

  careAvailable() {
    return this.town.buildings.some((building) =>
      (building.type === 'healer' || building.type === 'hospital') &&
      building.completed && building.health > 0);
  }

  // A wounded townsperson dies 50% of the time without care, 30% with a healer's hut,
  // 20% with a healer's hut and Herbal care research, or 10% with a hospital.
  deathChanceFor(unitOrTeam) {
    const team = typeof unitOrTeam === 'string' ? unitOrTeam : unitOrTeam.team;
    if (team === 'town') {
      if (this.town.hasCompletedHospital?.()) return this.c.wounds.deathChanceWithHospital;
      if (this.careAvailable()) {
        if (this.town.hasResearch?.('herbalCare')) return this.settings.research.effects.herbalDeathChance;
        return this.c.wounds.deathChanceWithHealer;
      }
    }
    return this.c.wounds.deathChanceNoCare;
  }

  // Update 11A: rare lasting injury chance. Better care lowers it; hospital upgrades lower it further.
  injuryChanceFor(unit) {
    const cfg = this.settings.combat.injuries;
    if (!cfg || !unit || unit.team !== 'town' || unit.isScout || unit.isRomanScout) return 0;
    let chance = cfg.baseChance;
    if (this.town.hasCompletedHospital?.()) {
      const level = this.town.hospitalUpgradeLevel?.() || 0;
      const reduction = Math.min(cfg.maxHospitalReduction, cfg.hospitalReductionPerLevel * level);
      chance *= cfg.hospitalChanceMult * (1 - reduction);
    } else if (this.town.hasCompletedHealer?.()) {
      chance *= cfg.healerChanceMult;
      if (this.town.hasResearch?.('herbalCare')) chance *= cfg.herbalChanceMult;
    }
    return Math.max(cfg.minChance, chance);
  }

  rollInjury(unit) {
    const cfg = this.settings.combat.injuries;
    if (!cfg || !unit || unit.injury || unit.team !== 'town' || unit.isScout || unit.isRomanScout) return null;
    if (Math.random() >= this.injuryChanceFor(unit)) return null;
    const types = cfg.types || [];
    if (types.length === 0) return null;
    const pick = types[Math.floor(Math.random() * types.length) % types.length];
    unit.injury = pick.id;
    const who = unit.isKing ? 'The King' : (unit.name || (unit.soldierType ? 'A soldier' : 'A civilian'));
    this.cb.notify?.(`${who} now has a lasting ${pick.label.toLowerCase()}.`, 'error');
    return pick;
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

  // Wave number at which the count reaches the unit limit. After that, waves gain armour,
  // tactics and stronger troop types instead of more soldiers.
  _capWaveNumber() {
    const w = this.c.waves;
    if (w.countGrowth <= 0) return 1;
    return Math.max(1, Math.ceil((w.countCap - w.baseCount) / w.countGrowth) + 1);
  }

  _waveProfile(number) {
    const w = this.c.waves;
    const r = this.c.romans;
    const pc = r.postCap || {};
    const capWave = this._capWaveNumber();
    const overCap = Math.max(0, number - capWave + 1);
    const tacticLevel = Math.min(pc.maxTacticLevel || 0, Math.floor(overCap / Math.max(1, pc.tacticEveryWaves || 1)));
    const rawCount = w.baseCount + w.countGrowth * (number - 1);
    // Update 11B: Romans adapt only to what they have seen: shields against ranged
    // troops and counters against cavalry.
    const adapt = r.adapt || {};
    const seenRanged = (this.romanSeen?.ranged || 0) > 0;
    const seenCavalry = (this.romanSeen?.cavalry || 0) > 0;
    return {
      overCap,
      capWave,
      atCap: rawCount >= w.countCap,
      armour: Math.min(pc.maxArmour || 0, overCap * (pc.armourPerWave || 0)),
      tacticLevel,
      tacticBlock: Math.min(pc.tacticBlockMax || 0, tacticLevel * (pc.tacticBlockPerLevel || 0)),
      buildingDamageMult: 1 + Math.max(0, tacticLevel - 1) * (pc.tacticBuildingDamagePerLevel || 0),
      seenRanged,
      seenCavalry,
      seenRangedBlock: seenRanged ? (adapt.rangedShieldBlock || 0) : 0,
      seenCavalryCounter: seenCavalry ? (adapt.cavalryCounter || 0) : 0,
      extraWeights: {
        veteran: pc.extraVeteran || 0,
        cavalry: pc.extraCavalry || 0,
        slinger: pc.extraSlinger || 0,
        archer: pc.extraArcher || 0,
        engineer: pc.extraEngineer || 0,
        artillery: pc.extraArtillery || 0,
      },
    };
  }

  _nextGapDays() {
    const w = this.c.waves;
    const gap = w.gapDaysMin + Math.random() * (w.gapDaysMax - w.gapDaysMin);
    // Update 8: Romans are quieter in winter and more aggressive in summer.
    return gap * (this.weather ? this.weather.romanGapMult() : 1);
  }

  // Starts a wave from the Roman camps. Camps limit the count to what they can house.
  // When every camp is gone, the new force marches in from the map edge instead.
  _startWave(now, options = {}) {
    const siege = Boolean(options.siege);
    this.wave += 1;
    const number = this.wave;
    const w = this.c.waves;
    const r = this.c.romans;
    const wanted = this._waveCount(number);
    const profile = this._waveProfile(number);
    const early = Boolean(options.early);
    let strength = this._waveStrength(number);
    if (this.weather) strength = Math.min(r.maxStrength, strength * this.weather.romanStrengthMult());
    if (this.preparedBonus > 0) {
      strength = Math.min(r.maxStrength, strength * (1 + this.preparedBonus));
      this.preparedBonus = 0;
    }
    // Update 12: Romans who looted weapons are stronger in their next wave.
    const lootBonus = this.records?.romanLootBonus || 0;
    if (lootBonus > 0) {
      strength = Math.min(r.maxStrength, strength * (1 + lootBonus));
      this.records.romanLootBonus = 0;
    }
    if (early) {
      strength *= this.settings.camps.earlyAttack.strengthFactor;
    }
    // Camp guards do not take up room in an attacking wave: the cap is the wave size limit.
    const alive = this.unitSystem.units.filter((unit) =>
      unit.isRoman && !unit.isCampGarrison && !unit.isRomanScout && !unit.dead).length;
    const room = Math.max(0, w.countCap - alive);
    const targetCount = early
      ? Math.max(1, Math.floor(wanted * this.settings.camps.earlyAttack.countFactor))
      : wanted;
    let spawned = 0;
    let capacity = null;
    let fromCamps = false;
    const camps = this.camps;
    if (camps && camps.livingCount() > 0 && !options.fromEdge) {
      capacity = camps.waveCapacity();
      if (capacity > 0) {
        const count = Math.min(targetCount, room, capacity);
        const result = camps.spawnWave(count, { waveNumber: number, strength, profile, early, siege });
        spawned = result.spawned;
        fromCamps = true;
        if (wanted > capacity) camps.noteShortfall(wanted, capacity, now);
      } else if (early) {
        // A scout-only camp or a survivor warning: the small force marches in from the edge.
        spawned = this._spawnRomans(Math.min(targetCount, room), strength, { spreadAll: false, profile, waveId: number });
      } else {
        camps.noteShortfall(wanted, 0, now);
      }
    } else {
      // Every camp is destroyed: new forces march in from the map edge.
      spawned = this._spawnRomans(Math.min(targetCount, room), strength, { spreadAll: false, profile, waveId: number });
    }
    const gapDays = this._nextGapDays();
    this.nextWaveTime = now + gapDays * this.dayLength;
    this.nextGapDays = gapDays;
    this.warningWasActive = false;
    this.earlyPending = false;
    this.waveStats = { wave: number, spawned, defeated: 0, early, wanted, capacity };
    if (spawned > 0) {
      this.attackInProgress = true;
      this.cb.onWaveStarted?.({ wave: number, count: spawned, early, fromCamps });
    }
    return {
      wave: number, count: spawned, strength, gapDays, nextWaveTime: this.nextWaveTime,
      early, wanted, capacity, fromCamps,
    };
  }

  _warningWindow() {
    const horn = this.town.hornExtraWarningSeconds?.() || 0;
    return this.c.waves.warningSeconds + horn;
  }

  _updateWaves(now) {
    // Update 13B: while the tutorial is running, the first Roman attack waits until the player
    // has built a defence (or skipped the tutorial). The horn then sounds before the wave.
    if (this.wave === 0 && this.cb.holdFirstWave?.()) {
      const holdLead = this.c.waves.tutorialHoldLeadSeconds ?? 40;
      if (this.nextWaveTime - now <= holdLead) this.nextWaveTime = now + holdLead;
      if (this.warningWasActive) {
        this.warningWasActive = false;
      }
      return;
    }
    const lead = this.nextWaveTime - now;
    const window = this._warningWindow();
    const warning = lead > 0 && lead <= window;
    if (warning && !this.warningWasActive) {
      this.warningWasActive = true;
      const horn = this.town.hornExtraWarningSeconds?.() || 0;
      const earlyText = this.earlyPending ? 'Early Roman attack! ' : '';
      this.cb.notify?.(horn > 0
        ? `${earlyText}The warning horn sounds! Romans are coming!`
        : `${earlyText}Romans are coming!`, 'error');
      // Update 13B: the war horn warns of the attack.
      this.cb.onWaveWarning?.(this.earlyPending);
    } else if (!warning && lead > window) {
      this.warningWasActive = false;
    }
    if (now >= this.nextWaveTime) {
      const early = this.earlyPending;
      const result = this._startWave(now, early ? { early: true } : {});
      if (result.count > 0) {
        this.cb.notify?.(`${early ? 'Early Roman attack!' : 'Roman attack!'} ${result.count} soldiers are coming.`, 'error');
      } else if (this.camps && this.camps.livingCount() > 0) {
        this.cb.notify?.('The Roman camps are too small to send their army.', 'error');
      } else {
        this.cb.notify?.('Roman attack! More soldiers are gathering.', 'error');
      }
    }
  }

  startAttackNow() {
    if (this.gameOver) return { ok: false, reason: 'The game is over.' };
    const now = this._now();
    if (this.camps) this.camps.ensureTestCapacity(now);
    const result = this._startWave(now, {});
    if (result.count > 0) {
      this.cb.notify?.(`Test attack: ${result.count} Romans are attacking.`, 'error');
    } else {
      this.cb.notify?.('Test attack: the Roman camps cannot send soldiers yet.', 'error');
    }
    return { ok: true, ...result };
  }

  // Update 11B: test button starts a wave with engineers and artillery.
  startSiegeAttackNow() {
    if (this.gameOver) return { ok: false, reason: 'The game is over.' };
    const now = this._now();
    if (this.camps) this.camps.ensureTestSiegeCapacity(now);
    const result = this._startWave(now, { siege: true });
    if (result.count > 0) {
      this.attackInProgress = true;
      this.cb.notify?.(`Test siege attack: ${result.count} Romans are attacking with siege weapons.`, 'error');
    } else {
      this.cb.notify?.('Test siege attack: the Roman camps cannot send soldiers yet.', 'error');
    }
    return { ok: true, ...result };
  }

  // Called when every camp is destroyed: new forces march in from the map edge.
  forceMarchWave(now) {
    if (this.gameOver) return { ok: false };
    const result = this._startWave(now, { fromEdge: true });
    if (result.count > 0) {
      this.cb.notify?.(`New Roman forces! ${result.count} soldiers march in from the map edge.`, 'error');
    }
    return { ok: true, ...result };
  }

  // Survivors, cart guards, camp messengers or full anger can stir an early, under-strength attack.
  provokeEarlyAttack(reason = 'warning') {
    if (this.gameOver || this.earlyPending) return false;
    const now = this._now();
    const cfg = this.settings.camps.earlyAttack;
    this.earlyPending = true;
    if (this.restUntil > now) {
      this.restUntil = 0;
      this.regroupReported = false;
    }
    const at = now + cfg.delaySeconds;
    if (this.nextWaveTime > at) {
      this.nextWaveTime = at;
      this.nextGapDays = cfg.delaySeconds / this.dayLength;
    }
    this.warningWasActive = false;
    const lead = reason === 'anger' ? 'Roman anger boils over!'
      : reason === 'survivors' ? 'Roman survivors warned the army!'
        : reason === 'cart' ? 'A cart guard warned the army!'
          : 'A Roman messenger warned the army!';
    this.cb.notify?.(`${lead} An early, under-strength attack is coming.`, 'error');
    return true;
  }

  spawnStressTest() {
    if (this.gameOver) return { ok: false, reason: 'The game is over.' };
    const count = this._spawnRomans(this.c.stressTest.count, 1, {
      spreadAll: true, ladders: false, waveId: null, typeId: 'legionary', groups: false,
    });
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
    const rc = this.c.romans;
    const types = rc.types || {};
    const every = Math.max(1, rc.ladderEvery || 3);
    const profile = options.profile || null;
    const waveId = 'waveId' in options ? options.waveId : (this.wave > 0 ? this.wave : null);
    const order = ['legionary', 'auxiliary', 'slinger', 'cavalry', 'veteran', 'archer', 'engineer', 'artillery'];
    let spawned = 0;
    const batch = [];
    for (let i = 0; i < positions.length && spawned < count; i++) {
      const pos = positions[i];
      let typeId = options.typeId || 'legionary';
      if (!options.typeId && profile) {
        // Edge-marching waves after every camp is gone still use the living camp troop mix.
        const weights = this.camps?.waveTroopMix(profile) || { legionary: 1 };
        let total = 0;
        for (const value of Object.values(weights)) total += Math.max(0, value || 0);
        let left = Math.random() * total;
        for (const id of order) {
          left -= Math.max(0, weights[id] || 0);
          if (left <= 0 && types[id]) { typeId = id; break; }
        }
      }
      const unit = this.unitSystem.addRoman(pos.x, pos.z);
      this.applyRomanStats(unit, typeId, strength, profile);
      unit.waveId = waveId;
      unit.facing = Math.atan2(center.x - pos.x, center.z - pos.z);
      unit.attackTimer = Math.random() * (unit.attackIntervalBase || rc.attackInterval);
      unit.thinkTimer = Math.random() * rc.thinkInterval;
      this._assignInitialTarget(unit, i);
      batch.push(unit);
      spawned += 1;
    }
    // Update 9: form Roman groups with centurions and standard bearers as leaders.
    if (batch.length > 0) {
      if (options.groups !== false && this.morale?.courage) {
        this.morale.courage.formRomanGroups(batch, {
          strength, profile, waveNumber: waveId, early: Boolean(options.early),
        });
      }
      for (let j = 0; j < batch.length; j++) {
        const u = batch[j];
        const t = types[u.romanType] || {};
        const hasLadder = options.ladders !== false && t.ladder !== false && j % every === 0;
        u.hasLadder = hasLadder;
        if (hasLadder) this.unitSystem.addRomanLadder(u);
      }
    }
    if (spawned > 0) {
      // Resource targets may have changed after this batch started.
      this._resourceTargets = this.town.buildings.filter(
        (b) => b.completed && b.health > 0 && this.c.resourceTypes[b.type],
      );
    }
    return spawned;
  }

  // Sets the type-driven fields of a Roman. Stats can be kept (save load) or set from strength.
  setRomanTypeFields(unit, typeId) {
    const types = this.c.romans.types || {};
    const type = types[typeId] || types.legionary || {};
    unit.romanType = types[typeId] ? typeId : 'legionary';
    unit.attackRange = Math.max(this.c.romans.attackRange, type.range || 0);
    unit.attackIntervalBase = this.c.romans.attackInterval * (type.attackIntervalMult || 1);
    unit.buildingDamageMult = type.buildingDamageMult || 1;
    unit.cavalry = Boolean(type.cavalry);
    unit.isGeneral = Boolean(type.general);
    unit.isRomanLeader = Boolean(type.leader);
    unit.siege = Boolean(type.siege);
    unit.isArtillery = Boolean(type.artillery);
    unit.rangedRoman = Boolean(type.ranged || (type.range || 0) > 3);
    unit.canTestudo = Boolean(type.canTestudo);
    this.unitSystem.setRomanType?.(unit, unit.romanType);
    return type;
  }

  applyRomanStats(unit, typeId, strength, profile = null, options = {}) {
    const type = this.setRomanTypeFields(unit, typeId);
    unit.strength = strength;
    unit.maxHealth = this.c.health.roman * strength * (type.healthMult || 1);
    unit.health = unit.maxHealth;
    unit.damage = this.c.romans.damage * strength * (type.damageMult || 1);
    unit.speed = this.c.romans.speed * (type.speedMult || 1);
    unit.armour = Math.min(0.85, (type.armour || 0) + (profile?.armour || 0));
    unit.tacticBlock = profile?.tacticBlock || 0;
    // Update 11B: adaptation from what Romans have seen, and testudo starts off.
    unit.shieldBlock = profile?.seenRangedBlock || 0;
    unit.cavalryCounter = profile?.seenCavalryCounter || 0;
    unit.testudo = false;
    if (profile && profile.buildingDamageMult) unit.buildingDamageMult *= profile.buildingDamageMult;
    unit.isCampGarrison = Boolean(options.garrison);
    return unit;
  }

  // Update 9: a new Roman general arrives from a camp or the map edge after an election.
  spawnReplacementGeneral(strength = 1) {
    if (this.gameOver) return 0;
    const s = Math.min(this.c.romans.maxStrength, Math.max(0.1, strength || 1));
    const count = this._spawnRomans(1, s, {
      spreadAll: false, ladders: false, typeId: 'general',
      waveId: this.wave > 0 ? this.wave : null, groups: false,
    });
    if (count > 0) this.attackInProgress = true;
    return count;
  }

  // ---------- Targets and flow fields ----------

  _refreshFlowSignature() {
    // The nav version changes when buildings or flood water change the walkable grid.
    const sig = `${this.nav.version || 0}|${this.town.buildings.map((b) => `${b.uid}:${b.type}`).join(',')}`;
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
    const allowed = (index) => nav.romanPassable(index);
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
    const allowed = (index) => nav.romanPassable(index);
    if (cell >= 0 && allowed(cell)) return [cell];
    return this._nearbyAllowedCells(cell, 6);
  }

  _getFlow(target, now, unit = null) {
    let flow = null;
    const flowKey = target.kind === 'king' ? 'king' : `b:${target.ref.uid}`;
    const navV = this.nav.version || 0;
    // A Roman who has not seen the latest land change keeps following the route it knew.
    this._refreshFlowSignature();
    if (unit && unit.flowRef && unit.flowKey === flowKey && unit.knownNavVersion !== navV) {
      const old = unit.flowRef;
      if (target.kind === 'king') {
        old.goalX = target.ref.x;
        old.goalZ = target.ref.z;
      }
      return old;
    }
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
      if (unit) {
        unit.flowRef = flow;
        unit.flowKey = flowKey;
        unit.knownNavVersion = navV;
      }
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
    if (unit) {
      unit.flowRef = flow;
      unit.flowKey = flowKey;
      unit.knownNavVersion = navV;
    }
    return flow;
  }

  // Update 10: a Roman adopts a new land map only when it is within sight of a change (or
  // when no unseen change exists). Otherwise it keeps its old flow route for now.
  _updateRomanKnowledge(unit) {
    const navV = this.nav.version || 0;
    if (unit.knownNavVersion === undefined || unit.knownNavVersion === null) {
      unit.knownNavVersion = navV;
      unit.flowRef = null;
      unit.flowKey = null;
      return;
    }
    if (unit.knownNavVersion === navV) return;
    const sight = this.settings.land.romanSightRadius;
    const changes = this.nav.changes || [];
    let unseen = 0;
    let seen = false;
    for (const c of changes) {
      if (c.version <= unit.knownNavVersion) continue;
      unseen += 1;
      if (Math.hypot(unit.x - c.x, unit.z - c.z) <= Math.max(sight, c.radius || 0)) {
        seen = true;
        break;
      }
    }
    if (unseen === 0 || seen) {
      unit.knownNavVersion = navV;
      unit.flowRef = null;
      unit.flowKey = null;
    }
  }

  // Update 10: Roman soldiers near a town cart break off to attack it.
  _romanCartThink(unit) {
    if (!this.land) return false;
    const cfg = this.settings.land.carts;
    let cart = unit.ambushCartId ? this.land.cartById(unit.ambushCartId) : null;
    if (!cart) cart = this.land.nearestCart(unit.x, unit.z, cfg.ambushRadius);
    if (!cart) {
      unit.ambushCartId = 0;
      return false;
    }
    unit.ambushCartId = cart.id;
    const d = Math.hypot(cart.x - unit.x, cart.z - unit.z);
    if (d <= this._romanRange(unit) + cfg.hitRadius) {
      unit.flowDir = null;
      unit.breachUid = 0;
      unit.facing = Math.atan2(cart.x - unit.x, cart.z - unit.z);
    } else {
      const dx = cart.x - unit.x;
      const dz = cart.z - unit.z;
      const len = Math.hypot(dx, dz) || 1;
      unit.breachUid = 0;
      unit.searchPath = null;
      unit.searchTarget = null;
      unit.flowDir = { x: dx / len, z: dz / len };
    }
    return true;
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

  _romanRange(unit) {
    return unit.attackRange || this.c.romans.attackRange;
  }

  // Ranged Romans keep their distance; melee Romans use the close breach reach.
  _romanBreachRange(unit) {
    const base = this.c.romans.attackRange;
    const range = this._romanRange(unit);
    return range > base ? range : range + this.c.romans.breachReach;
  }

  _romanInRange(unit, target) {
    const range = this._romanRange(unit);
    if (target.kind === 'king') {
      return Math.hypot(target.ref.x - unit.x, target.ref.z - unit.z) <= range + 0.35;
    }
    return this._buildingEdgeDistance(unit, target.ref) <= range;
  }

  _targetPosition(target) {
    return target.ref;
  }

  _romanThink(unit, now) {
    const r = this.c.romans;
    if (this.scouting) this.scouting.soldierSight(unit, now);
    this._updateRomanKnowledge(unit);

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
      } else if (this._buildingEdgeDistance(unit, wall) <= this._romanBreachRange(unit)) {
        unit.climbRemaining = r.ladderSeconds * (wallDef?.ladderSecondsMult || 1);
        unit.flowDir = null;
        unit.breachUid = 0;
        return;
      } else {
        unit.flowDir = this._dirTowardRect(unit, wall);
        unit.breachUid = 0;
        return;
      }
    }

    // Update 10: attack a town cart in reach first.
    if (!unit.isCampGarrison && this._romanCartThink(unit)) return;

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

    const flow = this._getFlow(target, now, unit);
    let step = flow.query(unit.x, unit.z);
    if (!step && unit.knownNavVersion !== (this.nav.version || 0)) {
      // The route it knew no longer works, so it sees the block right in front of it.
      unit.knownNavVersion = this.nav.version || 0;
      unit.flowRef = null;
      unit.flowKey = null;
      const fresh = this._getFlow(target, now, unit);
      step = fresh.query(unit.x, unit.z);
    }
    if (step && step.defenseUid) {
      const defense = this._buildingByUid(step.defenseUid);
      const defenseDef = defense ? this.settings.buildings.types[defense.type] : null;
      if (defense && defense.health > 0 && defenseDef?.defense) {
        if (defenseDef.climbable && !unit.siege) {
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
        if (this._buildingEdgeDistance(unit, defense) <= this._romanBreachRange(unit)) {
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
    const defense = this._nearestDefense(unit, Boolean(unit.siege));
    if (defense) {
      unit.breachUid = defense.uid;
      if (this._buildingEdgeDistance(unit, defense) <= this._romanBreachRange(unit)) {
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
    // Update 10: keep hitting a town cart in reach.
    if (unit.ambushCartId && this.land) {
      const cart = this.land.cartById(unit.ambushCartId);
      if (!cart) {
        unit.ambushCartId = 0;
      } else {
        const cfg = this.settings.land.carts;
        const d = Math.hypot(cart.x - unit.x, cart.z - unit.z);
        if (d <= this._romanRange(unit) + cfg.hitRadius) {
          unit.flowDir = null;
          unit.facing = Math.atan2(cart.x - unit.x, cart.z - unit.z);
          if (unit.attackTimer <= 0) {
            const cm = this.morale?.courage;
            unit.attackTimer = (unit.attackIntervalBase || r.attackInterval) * (0.9 + Math.random() * 0.2) * (cm ? cm.intervalMult(unit) : 1);
            const dmg = Math.max(5, unit.damage) * (cm ? cm.damageMult(unit) : 1);
            this.land._damageCart(cart, dmg);
          }
          return;
        }
        unit.ambushCartId = 0;
      }
    }
    // Update 14: Roman cavalry ride down town troops in reach. Stakes, spikes and braced shield walls stop them.
    if (unit.cavalry && this.orders && !unit.breachUid && this.orders.romanCavalryTryAttack(unit, this._now())) {
      return;
    }
    if (unit.breachUid) {
      const breach = this._buildingByUid(unit.breachUid);
      if (breach && breach.health > 0) {
        if (this._buildingEdgeDistance(unit, breach) <= this._romanBreachRange(unit)) {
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
      const cm = this.morale?.courage;
      unit.attackTimer = (unit.attackIntervalBase || r.attackInterval) * (0.85 + Math.random() * 0.3) * (cm ? cm.intervalMult(unit) : 1);
      let dmg = unit.damage * (cm ? cm.damageMult(unit) : 1);
      // Update 8: rain weakens slings and bows on both sides.
      if ((unit.attackRange || 0) > r.attackRange + 0.01 && this.weather) dmg *= this.weather.rangedMult();
      // Update 10: high ground gives an advantage.
      if (this.land?.highGroundAt(unit.x, unit.z)) dmg *= 1 + this.settings.land.mound.highGroundDamageBonus;
      this.damageUnit(target.ref, dmg, unit);
    } else {
      this._attackBuilding(unit, target.ref);
    }
  }

  _attackBuilding(unit, building) {
    if (unit.attackTimer > 0) return;
    const r = this.c.romans;
    const cm = this.morale?.courage;
    unit.attackTimer = (unit.attackIntervalBase || r.attackInterval) * (0.85 + Math.random() * 0.3) * (cm ? cm.intervalMult(unit) : 1);
    const def = this.settings.buildings.types[building.type];
    // Update 11B: stone defences can only be broken by siege weapons. Other Romans
    // still climb climbable stone walls with ladders (handled in _romanThink).
    const stoneDefence = Boolean(def?.defense && def?.material === 'stone');
    if (def?.climbable && !unit.siege) return;
    if (stoneDefence && !unit.siege) return;
    let dmg = unit.damage * (unit.buildingDamageMult || 1) * (cm ? cm.damageMult(unit) : 1);
    if (stoneDefence && unit.siege) dmg *= r.siege?.stoneDamageMult ?? 1;
    if (def?.romanDamageTakenMult !== undefined) dmg *= def.romanDamageTakenMult;
    if ((unit.attackRange || 0) > r.attackRange + 0.01 && this.weather) dmg *= this.weather.rangedMult();
    if (this.land?.highGroundAt(unit.x, unit.z)) dmg *= 1 + this.settings.land.mound.highGroundDamageBonus;
    this.damageBuilding(building, dmg, unit);
    if (building.destroyed || building.health <= 0) return;
    // Sharpened stakes and spike pits hurt the Romans who strike them.
    if (def?.thorns) {
      const cfg = this.town._byTypeCfg?.(building.type) || {};
      const level = this.town.buildingLevel?.(building) || 0;
      const thorns = (def.thorns || 0) + (cfg.thornsPerLevel || 0) * level;
      this.damageUnit(unit, thorns, building);
      if (unit.dead || unit.wounded) return;
    }
    // Wooden defences and wooden bridges can catch fire when Romans attack them.
    if (def?.material === 'wood' && (def.defense || def.landWork === 'bridge') && !building.burning) {
      const chance = r.fire.igniteChance * (this.weather ? this.weather.fireIgniteMult() : 1);
      if (Math.random() < chance) {
        building.burning = true;
        building.burnRemaining = def.landWork === 'bridge'
          ? this.settings.land.bridge.burnSeconds : r.fire.burnSeconds;
        building.fireCause = 'romans';
        this.cb.notify?.(`The Romans set fire to the ${building.label.toLowerCase()}!`, 'error');
        this.cb.onMajorEvent?.('fire', building);
      }
    }
  }

  // Burning wooden defences lose health until the fire dies down or the defence falls.
  // Burning wooden defences, fences, wooden buildings and crops lose health until the fire
  // dies down, is put out, or the building falls. Rain makes fires struggle; drought feeds them.
  _updateFires(now, dt) {
    const r = this.c.romans;
    const weather = this.weather;
    const wf = this.settings.weather?.wildfire;
    for (const building of this.town.buildings.slice()) {
      if (!building.burning || building.health <= 0) continue;
      const def = this.settings.buildings.types[building.type];
      const flammable = def?.material === 'wood' || Boolean(weather && weather.isFlammable(building.type));
      if (!flammable) {
        building.burning = false;
        building.burnRemaining = 0;
        building.fireCause = null;
        continue;
      }
      const drain = weather ? weather.fireBurnDrainMult() : 1;
      building.burnRemaining = Math.max(0, building.burnRemaining - dt * drain);
      let dps = r.fire.damagePerSecond * (weather ? weather.fireBurnDpsMult() : 1);
      if (building.fireCause === 'wildfire' && wf) dps *= wf.buildingDamageMult || 1;
      this.damageBuilding(building, dps * dt, building.fireCause === 'wildfire' ? { wildfire: true } : null);
      if (building.destroyed || building.health <= 0) continue;
      if (building.burnRemaining <= 0) {
        building.burning = false;
        building.fireCause = null;
        this.cb.notify?.(`The fire on the ${building.label.toLowerCase()} dies down.`, 'info');
      }
    }
  }

  // Update 11A: rolling log traps hit nearby Romans, and upgrades make them stronger.
  _updateDefenceEffects(now, dt) {
    for (const building of this.town.buildings) {
      const def = this.settings.buildings.types[building.type];
      if (!def || !def.trapDamage || !building.completed || building.health <= 0) continue;
      building.trapCooldown = Math.max(0, (building.trapCooldown || 0) - dt);
      if (building.trapCooldown > 0) continue;
      const cfg = this.town._byTypeCfg?.(building.type) || {};
      const level = this.town.buildingLevel?.(building) || 0;
      const range = def.trapRange || 3;
      const targets = [];
      for (const roman of this.unitSystem.units) {
        if (!roman.isRoman || roman.dead || roman.wounded || roman.isCampGarrison) continue;
        if (this._buildingEdgeDistance(roman, building) <= range) targets.push(roman);
      }
      if (targets.length === 0) continue;
      building.trapCooldown = def.trapInterval || 3;
      const damage = (def.trapDamage || 0) + (cfg.trapDamagePerLevel || 0) * level;
      for (const roman of targets) this.damageUnit(roman, damage, building);
      this.cb.notify?.(building.type === 'rollingLogTrap'
        ? 'The rolling log trap hits the Romans.'
        : `The ${def.label.toLowerCase()} hits the Romans.`, 'info');
    }
  }

  // Update 11B: Romans notice town ranged troops and cavalry only when they are in sight.
  _refreshRomanAdaptation() {
    const r = this.c.romans;
    const adapt = r.adapt || {};
    const testudoCfg = r.testudo || {};
    const sight = adapt.sightRadius || 26;
    const town = this.town._soldiers ? this.town._soldiers() : [];
    const fighters = town.filter((u) => u && !u.dead && !u.wounded && !u.returningToWork && !u.inTraining);
    const attackers = this.unitSystem.units.filter((u) =>
      u.isRoman && !u.dead && !u.wounded && !u.isCampGarrison && !u.isRomanScout && !u.routing);
    let sawRanged = false;
    let sawCavalry = false;
    for (const roman of attackers) {
      for (const soldier of fighters) {
        const st = this.soldierCfg.types[soldier.soldierType];
        if (!st) continue;
        if (Math.hypot(soldier.x - roman.x, soldier.z - roman.z) > sight) continue;
        if (st.range > 3) sawRanged = true;
        if (st.mounted || soldier.hasHorse) sawCavalry = true;
        if (sawRanged && sawCavalry) break;
      }
      if (sawRanged && sawCavalry) break;
    }
    if (sawRanged && !(this.romanSeen.ranged > 0)) {
      this.romanSeen.ranged = 1;
      this.cb.notify?.('The Romans have seen your ranged troops and raise their shields.', 'error');
    }
    if (sawCavalry && !(this.romanSeen.cavalry > 0)) {
      this.romanSeen.cavalry = 1;
      this.cb.notify?.('The Romans have seen your cavalry and prepare counters.', 'error');
    }
    if (!testudoCfg.enabled) return;
    const allowed = new Set(testudoCfg.types || []);
    const radius = testudoCfg.allyRadius || 2.4;
    const minAllies = Math.max(1, testudoCfg.minAllies || 2);
    const eligible = attackers.filter((u) => allowed.has(u.romanType));
    for (const u of eligible) {
      let near = 1;
      for (const o of eligible) {
        if (o !== u && Math.hypot(o.x - u.x, o.z - u.z) <= radius) near += 1;
      }
      const form = (this.romanSeen.ranged > 0) && near >= minAllies;
      const type = r.types[u.romanType] || {};
      const baseSpeed = r.speed * (type.speedMult || 1);
      if (u.testudo !== form) u.testudo = form;
      const wantSpeed = baseSpeed * (form ? (testudoCfg.speedMult || 1) : 1);
      if (Math.abs((u.speed || 0) - wantSpeed) > 1e-6) u.speed = wantSpeed;
    }
  }

  _updateRomans(now, dt) {
    const r = this.c.romans;
    this.adaptScanTimer = Math.max(0, (this.adaptScanTimer || 0) - dt);
    if (this.adaptScanTimer <= 0) {
      this.adaptScanTimer = r.adapt?.scanIntervalSeconds || 1;
      this._refreshRomanAdaptation();
    }
    for (const unit of this.unitSystem.units) {
      if (!unit.isRoman || unit.dead || unit.wounded) continue;
      if (unit.attackTimer > 0) unit.attackTimer = Math.max(0, unit.attackTimer - dt);
      unit.thinkTimer -= dt;

      // Camp guards stay near their camp and fight town soldiers who come close.
      if (unit.isCampGarrison) {
        this._updateGarrison(unit, dt);
        continue;
      }

      // Update 9: a broken Roman group routs away from the town and leaves the field.
      if (unit.routing) {
        this.morale?.courage.updateRoutRoman(unit, now, dt);
        continue;
      }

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

      // Update 10: a Roman that cannot move for a while has seen the new obstacle (or
      // squads across the map have not moved at all, so this only fires when blocked).
      if (unit._lastX !== undefined && (unit.flowDir || unit.searchPath)) {
        const moved = Math.hypot(unit.x - unit._lastX, unit.z - unit._lastZ);
        const stalled = moved < this.settings.land.romanStuckDistance * dt * 0.5;
        unit._stuckTime = stalled ? (unit._stuckTime || 0) + dt : 0;
        if (unit._stuckTime >= this.settings.land.romanStuckSeconds) {
          unit._stuckTime = 0;
          unit.knownNavVersion = this.nav.version || 0;
          unit.flowRef = null;
          unit.flowKey = null;
          unit.breachUid = 0;
          unit.searchPath = null;
          unit.searchTarget = null;
          unit.thinkTimer = 0;
          this._romanThink(unit, now);
        }
      }
      unit._lastX = unit.x;
      unit._lastZ = unit.z;

      if (unit.thinkTimer <= 0) {
        unit.thinkTimer = this.c.romans.thinkInterval * (0.75 + Math.random() * 0.5);
        this._romanThink(unit, now);
      }
      // Update 14: mounted Romans build up a charge over open ground.
      if (unit.cavalry) {
        if (unit._cavLastX !== undefined) {
          const cd = Math.hypot(unit.x - unit._cavLastX, unit.z - unit._cavLastZ);
          if (cd > 1e-4 && cd < 1.5) unit.cavRun = (unit.cavRun || 0) + cd;
        }
        unit._cavLastX = unit.x;
        unit._cavLastZ = unit.z;
      } else {
        unit._cavLastX = undefined;
      }
      this._romanTryAttack(unit);
    }
  }

  _updateGarrison(unit, dt) {
    const r = this.c.romans;
    const camp = this.camps ? this.camps.getCamp(unit.campId) : null;
    unit.flowDir = null;
    unit.breachUid = 0;
    unit.searchPath = null;
    unit.searchTarget = null;
    unit.chaseScoutId = null;
    if (!camp || camp.destroyed) {
      this.unitSystem.stopUnit(unit);
      return;
    }
    const radius = this.camps.stageOf(camp).radius;
    const aggro = Math.max(8, radius + 6);
    let target = null;
    let best = Infinity;
    for (const other of this.unitSystem.units) {
      if (other.dead || other.wounded || other.team !== 'town' || other.hiding || other.inTraining) continue;
      if (Math.hypot(other.x - camp.x, other.z - camp.z) > radius + aggro) continue;
      const d = Math.hypot(other.x - unit.x, other.z - unit.z);
      if (d < best) {
        best = d;
        target = other;
      }
    }
    if (target) {
      const range = this._romanRange(unit);
      if (best <= range + 0.35) {
        if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
        if (unit.attackTimer <= 0) {
          unit.attackTimer = (unit.attackIntervalBase || r.attackInterval) * (0.85 + Math.random() * 0.3);
          this.damageUnit(target, unit.damage, unit);
        }
      } else {
        unit.repathTimer = (unit.repathTimer || 0) - dt;
        if (unit.repathTimer <= 0 || !unit.goal) {
          unit.repathTimer = 0.5;
          if (!this.unitSystem.moveToPoint(unit, target.x, target.z, this.nav)) {
            unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
          }
        }
      }
      return;
    }
    const post = unit.guardSpot;
    if (post && Math.hypot(post.x - unit.x, post.z - unit.z) > 1.4) {
      unit.repathTimer = (unit.repathTimer || 0) - dt;
      if (unit.repathTimer <= 0 || (!unit.goal && !unit.path)) {
        unit.repathTimer = 1.2;
        this.unitSystem.moveToPoint(unit, post.x, post.z, this.nav);
      }
    } else if (unit.goal || unit.path) {
      this.unitSystem.stopUnit(unit);
    }
    if (unit.mount && unit.attackTimer <= 0) unit.facing = unit.guardFacing ?? unit.facing;
  }

  // ---------- Militia AI ----------

  _nearestMilitiaTarget(unit) {
    const m = this.c.militia;
    const king = unit.following ? this._king() : null;
    const hall = unit.following ? null : this._hall();
    let best = null;
    let bestDist = Infinity;
    for (const roman of this._romanMap.values()) {
      if (roman.dead || roman.wounded || roman.routing) continue;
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
      // Update 13B: a Roman who stands against a wall is inside the blocked padding. Look for
      // the nearest free spot around the Roman, starting on the side facing this fighter, so
      // militia on the far side of a building walk around it instead of standing still.
      const dx = target.x - unit.x;
      const dz = target.z - unit.z;
      const len = Math.hypot(dx, dz) || 1;
      const base = Math.atan2(dz, dx);
      let found = false;
      for (const radius of [1.4, 2.0, 2.6, 3.2]) {
        for (const turn of [0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2.0, -2.0, 2.5, -2.5, Math.PI]) {
          const px = target.x + Math.cos(base + turn) * radius;
          const pz = target.z + Math.sin(base + turn) * radius;
          if (this.nav.isWalkableWorld(px, pz, 'town')) {
            gx = px;
            gz = pz;
            found = true;
            break;
          }
        }
        if (found) break;
      }
      if (!found) {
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
      if (!target || target.dead || target.wounded || target.routing) {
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
      // Update 11A: a staffed workshop improves tools and simple weapons.
      damage *= this.town.militiaDamageMultiplier?.() || 1;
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
      if (roman.dead || roman.wounded || roman.routing) continue;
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
    // Update 11A: gear quality pays while the soldier holds the gear picked up at the armoury or stable.
    const gearBonus = this.town.soldierGearBonus ? this.town.soldierGearBonus(unit) : (this.town.soldierDamageBonus?.() || 0);
    damage *= 1 + (gearBonus || 0);
    damage *= 1 + (this.town.rangedGearBonus?.(unit) || 0);
    // Update 8: rain weakens slings and any bows.
    if (type.range > 3 && this.weather) damage *= this.weather.rangedMult();
    // Update 11A: archers near a finished wall walkway shoot harder.
    if (type.range > 3) damage *= 1 + (this.town.wallWalkwayBonusAt?.(unit.x, unit.z) || 0);
    // Update 9: shaken groups fight worse; chaos after the King falls weakens attacks.
    if (this.morale?.courage) damage *= this.morale.courage.damageMult(unit);
    // Update 12: Champions are elite and hit harder.
    if (unit.champion) damage *= this.settings.records.champion.damageMult;
    return damage;
  }

  // Update 14: target choice follows the group's battle order, preferred target and fire mode.
  _soldierThink(unit, type) {
    const cfg = this.soldierCfg;
    const st = this.orders ? this.orders.stateOf(unit) : null;
    const o = this.orders ? this.orders.settings.orders : null;
    const active = Boolean(st && st.active);
    const order = active ? st.order : null;
    const ranged = type.range > 3;
    let target = unit.soldierTargetId !== null && unit.soldierTargetId !== undefined
      ? this._romanMap.get(unit.soldierTargetId) : null;
    if (target && (target.dead || target.wounded || target.routing)) target = null;
    if (!target && unit.soldierTargetId !== null && unit.soldierTargetId !== undefined) {
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
    }
    // Preferred target from an Attack, Charge or Surround order.
    if (active) {
      let prefId = null;
      if (order === 'charge' || order === 'cavalryCharge') prefId = st.charge ? st.charge.targetId : null;
      else if (order === 'surround') prefId = st.surround ? st.surround.targetId : null;
      else prefId = st.engageTargetId;
      if (prefId !== null && prefId !== undefined) {
        const pref = this._romanMap.get(prefId);
        if (pref && !pref.dead && !pref.wounded && !pref.routing) target = pref;
      }
    }
    // Surround: everyone runs to their own place on the ring first and only fights once they stand there,
    // so troops do not pile up on the side they came from.
    if (active && order === 'surround' && st.surround) {
      const toSlot = Math.hypot(unit.x - unit.formX, unit.z - unit.formZ);
      if (toSlot > ((o && o.surround && o.surround.slotRadius) ?? 0.4)) {
        if (unit.soldierChaseKey || unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        unit.soldierTargetId = null;
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
        unit.chasing = false;
        return;
      }
    }
    // A cavalry charge first rides to its staging point in formation; nobody chases yet.
    if (active && order === 'cavalryCharge' && st.charge && st.charge.stage === 'stage') {
      if (unit.soldierChaseKey || unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.chasing = false;
      return;
    }
    // Hold fire: ranged troops neither shoot nor chase while the order stands.
    if (ranged && unit.fireMode === 'hold') {
      if (unit.soldierChaseKey || unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.chasing = false;
      return;
    }
    if (!target) {
      if (!active) {
        // Old behaviour: a move order keeps them walking; when standing they defend themselves.
        if (unit.goal || unit.path) {
          unit.soldierChaseKey = null;
          unit.soldierGoal = null;
          unit.chasing = false;
          return;
        }
        target = this._nearestSoldierTarget(unit, cfg.defendRadius);
      } else {
        let radius = 0;
        if (order === 'hold') radius = type.range + ((o && o.hold && o.hold.reachSlack) ?? 0.05);
        else if (order === 'attackMove') radius = (st.moving || st.engaged) ? ((o && o.attackMove && o.attackMove.aggroRadius) ?? 9) : cfg.defendRadius;
        else if (order === 'charge' || order === 'cavalryCharge') radius = (o && o.charge && o.charge.seekRadius) ?? 30;
        else if (order === 'surround') radius = (o && o.surround && o.surround.retargetRadius) ?? 14;
        if (radius > 0) target = this._nearestSoldierTarget(unit, radius);
      }
      if (target) unit.soldierTargetId = target.id;
    }
    if (!target) {
      if (unit.soldierChaseKey || unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.chasing = false;
      return;
    }
    unit.soldierTargetId = target.id;
    const d = Math.hypot(target.x - unit.x, target.z - unit.z);
    if (d <= type.range) {
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.chasing = false;
      return;
    }
    // These orders never leave their place to chase: the formation or the surround ring moves them.
    if (active && (order === 'hold' || order === 'move' || order === 'retreat' || order === 'surround')) {
      if (unit.soldierChaseKey || unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.chasing = false;
      if (order === 'hold' || order === 'move' || order === 'retreat') unit.soldierTargetId = null;
      return;
    }
    const goalKey = `${target.id}:${Math.floor(target.x * 2)}:${Math.floor(target.z * 2)}`;
    if (unit.soldierChaseKey === goalKey && unit.goal && unit.soldierGoal &&
      Math.hypot(unit.soldierGoal.x - target.x, unit.soldierGoal.z - target.z) <= 1) {
      unit.chasing = true;
      return;
    }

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
        unit.chasing = false;
        return;
      }
    }
    if (this.unitSystem.moveToPoint(unit, gx, gz, this.nav)) {
      unit.soldierChaseKey = goalKey;
      unit.soldierGoal = { x: target.x, z: target.z };
      unit.chasing = true;
    } else {
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.chasing = false;
    }
  }

  _updateSoldiers(now, dt) {
    const cfg = this.soldierCfg;
    for (const unit of this.town._soldiers()) {
      if (unit.dead || unit.wounded || unit.inTraining || unit.returningToWork || unit.campTask) continue;
      const type = this._soldierType(unit);
      if (!type) continue;
      const courage = this.morale?.courage;
      // A broken group drops its orders and runs home to the King or a warning horn post.
      if (courage && courage.isBroken(unit)) {
        if (unit.attackTimer > 0) unit.attackTimer = Math.max(0, unit.attackTimer - dt);
        // Broken troops ignore orders: no formation, no bracing, no chase.
        unit.order = 'broken';
        unit.formActive = false;
        unit.formFacing = null;
        unit.formHold = false;
        unit.chasing = false;
        unit.braced = false;
        courage.updateBrokenTown(unit, now, dt);
        continue;
      }
      if (unit.attackTimer > 0) unit.attackTimer = Math.max(0, unit.attackTimer - dt);
      unit.thinkTimer -= dt;
      if (unit.thinkTimer <= 0) {
        unit.thinkTimer = 0.25 * (0.8 + Math.random() * 0.4);
        this._soldierThink(unit, type);
      }
      let target = unit.soldierTargetId !== null && unit.soldierTargetId !== undefined
        ? this._romanMap.get(unit.soldierTargetId) : null;
      if (target && (target.dead || target.wounded || target.routing)) {
        target = null;
        unit.soldierTargetId = null;
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
      } else if (!target && unit.soldierTargetId !== null && unit.soldierTargetId !== undefined) {
        unit.soldierTargetId = null;
        unit.soldierChaseKey = null;
        unit.soldierGoal = null;
      }
      // Update 14: ranged troops told to hold fire never shoot, even at a target in reach.
      if (target && type.range > 3 && unit.fireMode === 'hold') {
        target = null;
        unit.soldierTargetId = null;
      }
      if (!target) {
        unit.formHold = false;
        continue;
      }
      const d = Math.hypot(target.x - unit.x, target.z - unit.z);
      if (d > type.range) {
        unit.formHold = false;
        continue;
      }
      if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.chasing = false;
      unit.formHold = true;
      unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
      if (unit.attackTimer > 0) continue;
      unit.attackTimer = type.attackInterval * (0.85 + Math.random() * 0.3) * (courage ? courage.intervalMult(unit) : 1);
      let damage = this._soldierAttackDamage(unit, type);
      if (type.cavalryBonus && target.cavalry) damage *= type.cavalryBonus;
      // Update 11B: noble horsemen break Roman lines and shock their group.
      if (type.lineBreak && target && !target.cavalry) {
        const lb = cfg.lineBreak || {};
        damage *= lb.damageMult || 1;
        courage?.shockRoman?.(target, lb.courageDamage || 0);
      }
      // Update 14: a charge that built up enough run-up hits harder once.
      if (this.orders && (unit.order === 'charge' || unit.order === 'cavalryCharge')) {
        damage *= this.orders.impactDamageMult(unit, target);
      }
      unit.xp = (unit.xp || 0) + cfg.xpPerAttack;
      this.damageUnit(target, damage, unit);
      if (target.dead || target.wounded) {
        unit.xp += cfg.xpPerKill;
        unit.battles = (unit.battles || 0) + 1;
        if (target.dead) unit.kills = (unit.kills || 0) + 1;
        if (target.dead && (target.isRomanLeader || target.isGeneral || target.romanType === 'general')) {
          unit.leadersSlain = (unit.leadersSlain || 0) + 1;
        }
        this.records?.recordWeaponAction(unit, target, target.dead);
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
    let dmg = amount;
    // Update 10: high ground gives an advantage to whoever stands on a mound.
    if (this.land) {
      if (source && (source.isRoman || source.team === 'town') && this.land.highGroundAt(source.x, source.z)) {
        dmg *= 1 + this.settings.land.mound.highGroundDamageBonus;
      }
      if (this.land.highGroundAt(unit.x, unit.z)) dmg *= this.settings.land.mound.highGroundTakenMult;
    }
    // Update 11A: a lasting weak arm weakens the blows of the injured fighter.
    if (source && source.injury === 'weakArm') {
      const inj = (this.settings.combat.injuries?.types || []).find((t) => t.id === 'weakArm');
      if (inj && inj.damageMult) dmg *= inj.damageMult;
    }
    if (unit.isRoman) {
      // Armour of the Roman troop type and post-cap waves, and tactics/seen shields
      // against town ranged fire. Seen cavalry counters reduce mounted attacks.
      if (unit.armour > 0) dmg *= 1 - Math.min(0.85, unit.armour);
      if (source && source.soldierType) {
        const st = this.soldierCfg.types[source.soldierType];
        if (st && st.range > 3) {
          const block = Math.min(0.85, (unit.tacticBlock || 0) + (unit.shieldBlock || 0));
          if (block > 0) dmg *= 1 - block;
          if (unit.testudo) dmg *= this.c.romans.testudo?.damageTakenMult ?? 1;
        } else if (st && (st.mounted || source.hasHorse) && unit.cavalryCounter > 0) {
          dmg *= 1 - Math.min(0.8, unit.cavalryCounter);
        }
      }
    }
    unit.health = Math.max(0, unit.health - dmg);
    // Update 13B: one fight sound per blow. The audio system limits how often it plays.
    if (source && (source.isRoman || source.team === 'town' || source.team === 'roman')
      && (unit.isRoman || unit.team === 'town')) {
      this.cb.onCombatSound?.('fight');
    }
    // Update 12: record the damage that soldiers block and survive in battle.
    if (unit.team === 'town' && unit.soldierType && source && source.isRoman) {
      unit.damageBlocked = (unit.damageBlocked || 0) + dmg;
    }
    unit.lastDamagedAt = this._now();
    if (unit.health <= 0) this._defeatUnit(unit);
  }

  _defeatUnit(unit) {
    if (!unit || unit.dead) return;
    // Count wave soldiers (not camp guards) who fall, for the heavy-defeat check.
    if (unit.isRoman && !unit.isCampGarrison && !unit.isRomanScout) {
      if (this.waveStats && unit.waveId !== null && unit.waveId !== undefined && unit.waveId === this.waveStats.wave) {
        this.waveStats.defeated = (this.waveStats.defeated || 0) + 1;
      }
    }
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
    // Update 12: driving a Roman general from the field counts as defeating him.
    if (unit.isGeneral || unit.romanType === 'general' || unit.isRomanLeader) {
      if (unit.isGeneral || unit.romanType === 'general') this.records?.onRomanGeneralDefeated?.();
    }
    unit.wounded = true;
    unit.climbUid = 0;
    unit.climbRemaining = -1;
    unit.searchPath = null;
    unit.searchTarget = null;
    unit.soldierTargetId = null;
    unit.soldierChaseKey = null;
    unit.soldierGoal = null;
    unit.campTask = null;
    unit.campGoalKey = null;
    unit.campId = unit.campId || 0;
    unit.repathTimer = 0;
    unit.health = Math.max(1, Math.round(unit.maxHealth * w.woundedHealthFraction));
    const care = unit.team === 'town' && this.careAvailable();
    const hospital = unit.team === 'town' && this.town.hasCompletedHospital?.();
    unit.recoverAt = this._now() + (hospital ? w.hospitalRecoverSeconds : care ? w.healerRecoverSeconds : w.recoverSeconds);
    // Update 11A: a wounded rider's horse bolts back to the stable.
    if (unit.team === 'town' && unit.hasHorse) {
      this.town.sendHorseHome([unit], { silent: true });
    }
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
    this.morale?.courage.onUnitWounded(unit);
    this.unitSystem.setSelected(unit, false);
    if (unit.isKing) this.cb.notify?.('The King is wounded!', 'error');
    else if (unit.team === 'town') {
      if (unit.soldierType) this.cb.notify?.(`${unit.name || 'A soldier'} was wounded.`, 'info');
      else this.cb.notify?.(unit.militia ? 'A militia fighter was wounded.' : 'A civilian was wounded.', 'info');
    }
    // Update 11A: rare lasting injury. Care lowers the chance.
    if (unit.team === 'town') this.rollInjury(unit);
  }

  // `causeMessage` lets a shortage, illness or fire name the cause of death.
  _killUnit(unit, causeMessage = null) {
    if (unit.dead) return;
    unit.dead = true;
    // Update 12: record deaths, the memorial, dropped weapons, Romans killed and milestones.
    if (unit.team === 'town') this.records?.onTownUnitKilled(unit, causeMessage);
    else if (unit.isRoman || unit.isRomanScout || unit.team === 'roman') this.records?.onRomanKilled(unit);
    if (unit.team === 'town') {
      this.town.onUnitDied(unit);
      if (unit.isKing) {
        this.kingFallen = true;
        this.cb.notify?.(causeMessage || 'The King has fallen!', 'error');
      } else if (causeMessage) {
        this.cb.notify?.(causeMessage, 'error');
      } else if (unit.isScout) {
        this.cb.notify?.('A scout has been killed.', 'error');
      } else if (unit.soldierType) {
        this.cb.notify?.(`${unit.name || 'A soldier'} has died.`, 'error');
      } else {
        this.cb.notify?.(unit.militia ? 'A militia fighter has died.' : 'A civilian has died.', 'error');
      }
    }
    // Update 9: leader losses, spirit from deaths, King and general chaos and elections.
    this.morale?.onUnitKilled(unit);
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
    // Update 11B: stone defences need siege weapons; Roman foot soldiers cannot pull
    // them down by hand. Ladder-climbing is separate and still works.
    const stoneDefence = Boolean(def?.defense && def?.material === 'stone');
    if ((def?.climbable || stoneDefence) && source && source.isRoman && !source.siege) return;
    if (stoneDefence && source && source.isRoman && source.siege) {
      amount *= this.c.romans.siege?.stoneDamageMult ?? 1;
    }
    building.health = Math.max(0, building.health - amount);
    building.lastDamagedAt = this._now();
    // Update 13B: a hit on a building by Romans gives a clash sound (rate limited in audio).
    if (source && source.isRoman) this.cb.onCombatSound?.('clash');
    this._lootBuilding(building);
    if (building.health > 0) {
      if (source && source.isRoman) this.cb.onBuildingAttacked?.(building, source);
      return;
    }

    const wasBurning = Boolean(building.burning) || Boolean(source && source.wildfire);
    building.destroyed = true;
    building.burning = false;
    building.burnRemaining = 0;
    building.fireCause = null;
    const wasCompletedHall = building.type === 'townHall' && building.completed;
    const label = building.label.toLowerCase();
    this.scouting?.onBuildingRemoved(building);
    this.cb.removeBuilding?.(building);
    // Update 9: burning buildings and broken walls lower town spirit.
    this.morale?.onBuildingLost(building, { fire: wasBurning });
    // A wildfire names itself as the cause; Roman attacks and other fires use the Roman line.
    const wildfire = Boolean(source && source.wildfire);
    this.cb.notify?.(wildfire ? `The wildfire burned down the ${label}.` : `The Romans destroyed the ${label}.`, 'error');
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
    this._updateDefenceEffects(now, dt);
    // Update 9: group courage, flanking, breaking, rallying and election timers.
    this.morale?.updateCombat(now, dt);
    this._updateMilitia(now, dt);
    this._updateSoldiers(now, dt);
    this._updateRomans(now, dt);
    this.camps?.update(dt);
    const raidNow = this._attackingRomans().length > 0;
    this.town.setRaidActive?.(raidNow);
    // Wounded wave soldiers count as defeated, so an attack ends when nobody is left standing.
    const anyAttacker = this._attackingRomans().length > 0;
    if (this.attackInProgress && !anyAttacker) this._evaluateAttackEnd(now);
    else if (anyAttacker) this.attackInProgress = true;
    if (this.raidWasActive && !raidNow) this.cb.onMajorEvent?.('attackOver');
    this.raidWasActive = raidNow;
    this._updateGameState(now);
  }

  // A wave that is almost wiped out gives the Romans a longer rest and makes the next wave stronger.
  _evaluateAttackEnd(now) {
    this.attackInProgress = false;
    const stats = this.waveStats;
    // A wave that ends while the town still stands is a win: town spirit rises.
    if (stats && stats.spawned > 0 && !this.gameOver) {
      const king = this._king();
      if (king && !king.dead) this.morale?.onBattleWon(stats);
      this.records?.onWaveSurvived?.(stats);
    }
    const hd = this.settings.camps.heavyDefeat;
    if (!stats || stats.spawned < hd.minSoldiers) return;
    if (stats.defeated < Math.ceil(stats.spawned * hd.killFraction)) return;
    const restDays = Math.min(hd.restDaysMax, hd.restDaysBase + stats.spawned * hd.restDaysPerSoldier);
    this.restDays = restDays;
    this.restUntil = now + restDays * this.dayLength;
    this.regroupReported = false;
    this.nextWaveTime = Math.max(this.nextWaveTime, this.restUntil);
    this.nextGapDays = Math.max(this.nextGapDays || 0, restDays);
    this.preparedBonus = Math.min(hd.maxPreparedBonus, this.preparedBonus + hd.preparedStrengthBonus);
    this.cb.notify?.('The Romans are badly beaten! They will regroup before they attack again.', 'info');
    this.cb.onMajorEvent?.('heavyDefeat');
  }

  updateHealthBars(camera) {
    this.healthBars.update(camera, this.unitSystem.units, this.town.buildings, this.terrain);
  }

  getStatus() {
    const now = this._now();
    const lead = this.nextWaveTime - now;
    const warning = !this.gameOver && lead > 0 && lead <= this._warningWindow();
    const romansAlive = this._attackingRomans().length;
    const resting = !this.gameOver && this.restUntil > now;
    const restDaysLeft = resting ? Math.max(0, (this.restUntil - now) / this.dayLength) : 0;
    const hallDeadline = this.hallLostAt !== null
      ? Math.max(0, Math.ceil(this.hallLostAt + this.c.gameOver.hallRebuildDays * this.dayLength - now))
      : null;

    let warningText = null;
    let warningTone = 'warning';
    if (!this.gameOver) {
      if (warning) {
        warningText = this.earlyPending ? 'Early Roman attack! Romans are coming.' : 'Romans are coming!';
        warningTone = 'warning';
      } else if (romansAlive > 0) {
        warningText = `Romans attack! ${romansAlive} in town.`;
        warningTone = 'attack';
      } else if (resting) {
        warningText = 'Romans regroup after a heavy defeat.';
        warningTone = 'warning';
      } else if (hallDeadline !== null) {
        warningText = 'Town hall lost! Start a new hall.';
        warningTone = 'warning';
      }
    }

    return {
      wave: this.wave,
      firstAttackDay: this.c.waves.firstAttackDay,
      nextWaveDay: 1 + Math.floor(this.nextWaveTime / this.dayLength),
      secondsToNext: Math.max(0, Math.ceil(lead)),
      romansAlive,
      resting,
      restDays: restDaysLeft,
      earlyPending: this.earlyPending,
      preparedBonus: this.preparedBonus,
      capWave: this._capWaveNumber(),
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
