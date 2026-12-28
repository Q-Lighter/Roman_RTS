// Update 9: morale and leadership.
// MoraleSystem owns town spirit, leadership, elections and chaos timers.
// CourageSystem owns soldier groups on both sides: leaders, courage, breaking and rallying.

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

const STATE_LABELS = { steady: 'Steady', shaken: 'Shaken', broken: 'Broken' };

const SOURCE_LABELS = {
  wellFed: 'Plenty of food',
  watered: 'Plenty of water',
  housed: 'A house for everyone',
  kingNearby: 'The King is nearby',
  walls: 'Strong walls',
  meetingHall: 'Meeting hall',
  oralHistories: 'Oral histories',
  badWeather: 'Bad weather',
  longFight: 'Long fighting',
  burning: 'Burning buildings',
  noKing: 'No King',
  food: 'Hunger',
  water: 'Thirst',
  cold: 'No firewood',
  crowding: 'Crowding',
  recovery: 'Needs met',
  death: 'Deaths',
  kingDeath: 'Lost the King',
  wallsLost: 'Broken walls',
  buildingLost: 'Burning buildings',
  campDestroyed: 'Destroyed a camp',
  winBattle: 'Won a battle',
  winter: 'Survived a winter',
  test: 'Test',
};

export class MoraleSystem {
  constructor({ settings, notify, onMajorEvent, onKingElected, getSelected }) {
    this.settings = settings;
    this.cfg = settings.morale;
    this.shortages = null;
    this.town = null;
    this.combat = null;
    this.unitSystem = null;
    this.weather = null;
    this.camps = null;
    this.cb = {
      notify: notify || (() => {}),
      onMajorEvent: onMajorEvent || (() => {}),
      onKingElected: onKingElected || (() => {}),
      getSelected: getSelected || (() => []),
    };
    this.courage = new CourageSystem(this);
    this.resetState();
  }

  attach({ town, combat, unitSystem, weather, shortages, camps }) {
    this.town = town;
    this.combat = combat;
    this.unitSystem = unitSystem;
    this.weather = weather;
    this.shortages = shortages;
    this.camps = camps;
    this.courage.attachRefs();
    if (this.prevSeason === null) this.prevSeason = weather ? weather.seasonId() : null;
  }

  // ---------- State ----------

  resetState() {
    this.spiritRates = new Map();
    this.kingElection = null;
    this.romanGeneralElection = null;
    this.lastElection = null;
    this.romanChaosUntil = 0;
    this.kingChaosUntil = 0;
    this.lastWinWave = 0;
    this.prevSeason = null;
    this.kingCount = 0;
    this.romanElectionCount = 0;
    this.lastGeneralStrength = 1;
    this.longFightSeconds = 0;
    this.courage.reset();
  }

  resetNewGame() {
    this.resetState();
    this.prevSeason = this.weather ? this.weather.seasonId() : null;
  }

  restoreLegacy() {
    this.resetState();
    this.prevSeason = this.weather ? this.weather.seasonId() : null;
  }

  captureState() {
    return {
      courage: this.courage.captureState(),
      kingElection: this.kingElection
        ? { startedAt: this.kingElection.startedAt, endsAt: this.kingElection.endsAt, candidates: this.kingElection.candidates.map((c) => ({ ...c })) }
        : null,
      romanGeneralElection: this.romanGeneralElection ? { ...this.romanGeneralElection } : null,
      lastElection: this.lastElection
        ? { ...this.lastElection, runnerUps: this.lastElection.runnerUps.map((c) => ({ ...c })) }
        : null,
      romanChaosUntil: this.romanChaosUntil,
      kingChaosUntil: this.kingChaosUntil,
      lastWinWave: this.lastWinWave,
      prevSeason: this.prevSeason,
      kingCount: this.kingCount,
      romanElectionCount: this.romanElectionCount,
      lastGeneralStrength: this.lastGeneralStrength,
      longFightSeconds: this.longFightSeconds,
    };
  }

  applyState(state) {
    this.resetState();
    if (!state || typeof state !== 'object') return;
    const day = this._dayLength();
    const now = this._now();
    if (finite(state.romanChaosUntil) && state.romanChaosUntil >= 0) this.romanChaosUntil = state.romanChaosUntil;
    if (finite(state.kingChaosUntil) && state.kingChaosUntil >= 0) this.kingChaosUntil = state.kingChaosUntil;
    if (finite(state.lastWinWave) && state.lastWinWave >= 0) this.lastWinWave = state.lastWinWave;
    if (typeof state.prevSeason === 'string') this.prevSeason = state.prevSeason;
    if (finite(state.kingCount) && state.kingCount >= 0) this.kingCount = state.kingCount;
    if (finite(state.romanElectionCount) && state.romanElectionCount >= 0) this.romanElectionCount = state.romanElectionCount;
    if (finite(state.lastGeneralStrength) && state.lastGeneralStrength > 0) this.lastGeneralStrength = state.lastGeneralStrength;
    if (finite(state.longFightSeconds) && state.longFightSeconds > 0) this.longFightSeconds = state.longFightSeconds;
    if (state.kingElection && typeof state.kingElection === 'object' && finite(state.kingElection.endsAt)) {
      this.kingElection = {
        startedAt: finite(state.kingElection.startedAt) ? state.kingElection.startedAt : now,
        endsAt: state.kingElection.endsAt,
        candidates: Array.isArray(state.kingElection.candidates)
          ? state.kingElection.candidates
            .filter((c) => c && integerId(c.id) && typeof c.name === 'string')
            .map((c) => ({
              id: c.id, name: c.name, score: finite(c.score) ? c.score : 0,
              xp: finite(c.xp) ? c.xp : 0, kills: finite(c.kills) ? c.kills : 0,
              battles: finite(c.battles) ? c.battles : 0,
              role: typeof c.role === 'string' ? c.role : '',
              reason: typeof c.reason === 'string' ? c.reason : '',
            }))
          : [],
      };
    }
    if (state.romanGeneralElection && typeof state.romanGeneralElection === 'object' && finite(state.romanGeneralElection.endsAt)) {
      this.romanGeneralElection = {
        startedAt: finite(state.romanGeneralElection.startedAt) ? state.romanGeneralElection.startedAt : now,
        endsAt: state.romanGeneralElection.endsAt,
      };
    }
    if (state.lastElection && typeof state.lastElection === 'object' && typeof state.lastElection.winnerName === 'string') {
      const le = state.lastElection;
      this.lastElection = {
        winnerName: le.winnerName,
        winnerRole: typeof le.winnerRole === 'string' ? le.winnerRole : '',
        score: finite(le.score) ? le.score : 0,
        reason: typeof le.reason === 'string' ? le.reason : '',
        runnerUps: Array.isArray(le.runnerUps)
          ? le.runnerUps.filter((c) => c && typeof c.name === 'string').map((c) => ({
            name: c.name, score: finite(c.score) ? c.score : 0, reason: typeof c.reason === 'string' ? c.reason : '',
          }))
          : [],
        at: finite(le.at) ? le.at : 0,
        day: finite(le.day) ? le.day : 1,
      };
    }
    this.courage.applyState(state.courage);
    if (!this.prevSeason) this.prevSeason = this.weather ? this.weather.seasonId() : null;
    // Keep timers sane if the save stored a very old or future time.
    if (this.kingElection && this.kingElection.endsAt > now + day * 30) this.kingElection.endsAt = now + day;
    if (this.romanGeneralElection && this.romanGeneralElection.endsAt > now + day * 30) {
      this.romanGeneralElection.endsAt = now + day * this.cfg.romanGeneral.electionDays;
    }
  }

  // Called after a save loads (or an old save has no morale state).
  afterLoad() {
    const now = this._now();
    const king = this.combat ? this.combat._king() : null;
    const hall = this.combat ? this.combat._hall() : null;
    if (!king && hall && hall.completed && !this.kingElection) {
      this.startKingElection(now, true);
    }
    if (king && this.combat) this.combat.kingFallen = false;
    this.courage.reconcile();
  }

  // ---------- Helpers ----------

  _now() {
    return this.town && finite(this.town.time) ? this.town.time : 0;
  }

  _dayLength() {
    return this.town?.t?.dayLengthSeconds || this.settings.town.dayLengthSeconds || 300;
  }

  get spirit() {
    if (this.shortages) return this.shortages.spirit;
    return this.settings.shortages.spiritStart;
  }

  _spirit(source, delta) {
    if (!finite(delta) || delta === 0) return;
    if (this.shortages && this.shortages._spirit) {
      this.shortages._spirit(source, delta);
    }
  }

  _townUnit(id) {
    if (!this.unitSystem) return null;
    return this.unitSystem.units.find((u) => u.id === id) || null;
  }

  _romanGeneralUnit() {
    if (!this.unitSystem) return null;
    return this.unitSystem.units.find((u) =>
      u.isRoman && u.isGeneral && !u.dead && !u.wounded && !u.routing) || null;
  }

  _completedHall() {
    const hall = this.combat ? this.combat._hall() : null;
    return Boolean(hall && hall.completed && hall.health > 0);
  }

  // ---------- Town spirit (called from Town.update after shortages.update) ----------

  updateSpirit(dt) {
    const town = this.town;
    if (!town || !this.shortages || !(dt > 0)) return;
    const cfg = this.cfg.spirit;
    const day = this._dayLength();
    const perDay = dt / day;
    const now = this._now();
    const rates = new Map();
    const add = (key, label, perDayDelta) => {
      if (!finite(perDayDelta) || Math.abs(perDayDelta) < 1e-9) return;
      rates.set(key, { key, label, perDay: perDayDelta });
      this._spirit(key, perDayDelta * perDay);
    };

    const people = town._peopleCount();
    const housing = town._housing();
    const foodUse = town._foodUsePerDay();
    const waterUse = town._waterUsePerDay();
    const res = town.resources;
    const sh = this.shortages;
    // Raises only count while needs are met: a town in shortage, crowding or cold does not
    // recover spirit until those needs are seen to again.
    const needsMet = !sh.shortFood && !sh.shortWater && !sh.shortFirewood && !sh.crowding;

    // Raises: plenty, a home for everyone, the King, strong walls and the meeting hall.
    if (needsMet && foodUse > 0 && res.food >= foodUse * cfg.foodDays) add('wellFed', SOURCE_LABELS.wellFed, cfg.wellFedPerDay);
    if (needsMet && waterUse > 0 && res.water >= waterUse * cfg.waterDays) add('watered', SOURCE_LABELS.watered, cfg.wateredPerDay);
    if (needsMet && housing.beds > 0 && people > 0 && housing.homeless <= 0) {
      add('housed', SOURCE_LABELS.housed, cfg.housedPerDay);
    }
    const king = this.combat ? this.combat._king() : null;
    if (needsMet && king && !king.wounded) {
      const hall = this.combat._hall();
      const cx = hall ? hall.x : 0;
      const cz = hall ? hall.z : 4;
      if (Math.hypot(king.x - cx, king.z - cz) <= cfg.kingNearby.radius) {
        add('kingNearby', SOURCE_LABELS.kingNearby, cfg.kingNearby.perDay);
      }
    }
    let wallScore = 0;
    let hasHall = false;
    let burning = 0;
    for (const b of town.buildings) {
      if (!b.completed || b.health <= 0) continue;
      if (b.type === 'meetingHall') hasHall = true;
      const value = cfg.walls.values[b.type];
      if (value) wallScore += value;
      if (b.burning) burning += 1;
    }
    if (needsMet && wallScore >= cfg.walls.strongAt) add('walls', SOURCE_LABELS.walls, cfg.walls.perDay);
    if (needsMet && hasHall) add('meetingHall', SOURCE_LABELS.meetingHall, cfg.meetingHallPerDay);
    if (needsMet && town.hasResearch?.('oralHistories')) {
      add('oralHistories', SOURCE_LABELS.oralHistories, this.settings.research.effects.oralHistoriesSpiritPerDay || 0);
    }
    // Update 12: a Champion near the town hall raises town spirit.
    const championSpirit = this.settings.records?.champion?.spirit;
    if (needsMet && championSpirit && this.unitSystem) {
      const hall = this.combat?._hall?.();
      const cx = hall ? hall.x : 0;
      const cz = hall ? hall.z : 4;
      const near = this.unitSystem.units.some((u) =>
        u && u.champion && u.team === 'town' && !u.dead && !u.wounded &&
        Math.hypot(u.x - cx, u.z - cz) <= championSpirit.radius);
      if (near) add('champion', 'Champion nearby', championSpirit.perDay);
    }

    // Lowers: bad weather, long fighting, burning buildings and no King.
    const weatherNow = this.weather ? this.weather.current : 'clear';
    const weatherRate = cfg.badWeather[weatherNow];
    if (weatherRate) {
      const label = this.settings.weather?.labels?.[weatherNow] || weatherNow;
      add('badWeather', `${SOURCE_LABELS.badWeather} (${label})`, weatherRate);
    }
    const romansAttacking = Boolean(town.raidActive) || Boolean(this.combat && this.combat._attackingRomans && this.combat._attackingRomans().length > 0);
    // A long fight only drags spirit down after the town has faced the attack for a while.
    if (romansAttacking) this.longFightSeconds = (this.longFightSeconds || 0) + dt;
    else this.longFightSeconds = 0;
    if (this.longFightSeconds >= cfg.longFightAfterSeconds) add('longFight', SOURCE_LABELS.longFight, cfg.longFightPerDay);
    if (burning > 0) add('burning', SOURCE_LABELS.burning, cfg.burningPerDay * Math.min(cfg.maxBurningBuildings, burning));
    if (!king && !this.combat?.gameOver && cfg.noKingPerDay) {
      add('noKing', SOURCE_LABELS.noKing, cfg.noKingPerDay);
    }

    // Shortage effects from Update 8 (already applied by ShortageSystem): show them in the list.
    const s = this.settings.shortages;
    const displayOnly = (key, label, perDayDelta) => {
      if (!finite(perDayDelta) || Math.abs(perDayDelta) < 1e-9) return;
      rates.set(key, { key, label, perDay: perDayDelta });
    };
    if (sh.shortFood) displayOnly('food', SOURCE_LABELS.food, s.food.spiritPerDay);
    if (sh.shortWater) displayOnly('water', SOURCE_LABELS.water, s.water.spiritPerDay);
    if (sh.shortFirewood) displayOnly('cold', SOURCE_LABELS.cold, s.firewood.spiritPerDay);
    if (sh.crowding) displayOnly('crowding', SOURCE_LABELS.crowding, s.housing.spiritPerHomelessPerDay * Math.max(1, housing.homeless));
    if (needsMet) displayOnly('recovery', SOURCE_LABELS.recovery, s.spiritRecoverPerDay);
    this.spiritRates = rates;
    this.lastSpiritTick = now;
  }

  // ---------- Frame update for combat-driven timers (called from Combat.update) ----------

  updateCombat(now, dt) {
    // Surviving a winter raises spirit when winter ends.
    if (this.weather) {
      const season = this.weather.seasonId();
      if (this.prevSeason === 'winter' && season !== 'winter') {
        this._spirit('winter', this.cfg.spirit.surviveWinterBonus);
        this.cb.notify?.('The town survived the winter! Spirit rises.', 'info');
        this.cb.onMajorEvent?.('winterSurvived');
      }
      this.prevSeason = season;
    }
    if (this.kingElection && now >= this.kingElection.endsAt) this.finishKingElection(now);
    if (this.romanGeneralElection && now >= this.romanGeneralElection.endsAt) this.finishRomanGeneralElection(now);
    this.courage.update(now, dt);
  }

  // ---------- Events ----------

  onUnitKilled(unit) {
    if (!unit) return;
    const now = this._now();
    if (unit.isRoman) {
      if (unit.isGeneral) this.onRomanGeneralLost(unit, now);
      else this.courage.onRomanKilled(unit);
      return;
    }
    this.courage.onTownKilled(unit);
    if (unit.isKing) {
      this.onKingLost(unit, now);
      return;
    }
    const d = this.cfg.spirit.deaths;
    let loss = d.base;
    if (unit.soldierType) loss += d.soldierExtra;
    else if (unit.isScout) loss += d.scoutExtra;
    loss += (unit.xp || 0) * d.perXp + (unit.kills || 0) * d.perKill;
    loss = Math.max(d.maxLoss, loss);
    this._spirit('death', loss);
  }

  onBuildingLost(building, info = {}) {
    if (!building) return;
    const cfg = this.cfg.spirit;
    const def = this.settings.buildings.types[building.type];
    if (info.fire) this._spirit('buildingLost', cfg.buildingLost.fire);
    else this._spirit('buildingLost', cfg.buildingLost.destroyed);
    if ((def && def.defense) || cfg.walls.values[building.type]) this._spirit('wallsLost', cfg.wallLost);
  }

  onCampDestroyed() {
    this._spirit('campDestroyed', this.cfg.spirit.campDestroyedBonus);
  }

  onBattleWon(stats) {
    if (!stats || !stats.spawned) return;
    if (stats.wave && stats.wave === this.lastWinWave) return;
    if (stats.wave) this.lastWinWave = stats.wave;
    this._spirit('winBattle', this.cfg.spirit.winBattleBonus);
  }

  onKingLost(unit, now) {
    this._spirit('kingDeath', this.cfg.spirit.kingDeath);
    this.kingChaosUntil = now + this.cfg.courage.chaos.chaosSeconds;
    this.courage.onKingLost(now);
    if (this.combat) this.combat.kingFallen = true;
    // No election when no finished hall stands: the game over rule ends the game instead.
    if (this._completedHall()) this.startKingElection(now, false);
  }

  onRomanGeneralLost(unit, now) {
    this.lastGeneralStrength = finite(unit.strength) ? unit.strength : 1;
    this.cb.notify?.('The Roman general has fallen!', 'error');
    this.romanChaosUntil = now + this.cfg.courage.chaos.chaosSeconds;
    this.courage.onRomanGeneralLost(now, this.cfg.courage.chaos.generalDeathDip);
    this.startRomanGeneralElection(now);
  }

  // ---------- King election ----------

  kingCandidates() {
    if (!this.unitSystem) return [];
    const el = this.cfg.election;
    const w = el.weights;
    const all = this.unitSystem.units.filter((u) =>
      u.team === 'town' && !u.dead && !u.isKing && !u.inTraining);
    let pool = all.filter((u) => !u.isScout && !u.wounded);
    if (pool.length === 0) pool = all.filter((u) => !u.isScout);
    if (pool.length === 0) pool = all;
    const scored = pool.map((u) => {
      const soldierType = u.soldierType && this.settings.combat.soldiers.types[u.soldierType];
      const role = soldierType ? soldierType.label : u.isScout ? 'Scout' : 'Civilian';
      const xp = u.xp || 0;
      const kills = u.kills || 0;
      const battles = u.battles || 0;
      let score = w.base + xp * w.xp + kills * w.kills + battles * w.battles;
      if (soldierType) score += w.soldierBonus;
      else if (u.isScout) score += w.scoutBonus;
      score = round1(score);
      const parts = [];
      if (soldierType) parts.push(role);
      if (battles > 0) parts.push(`${battles} ${battles === 1 ? 'battle' : 'battles'}`);
      if (kills > 0) parts.push(`${kills} ${kills === 1 ? 'kill' : 'kills'}`);
      if (xp >= 1) parts.push(`${Math.round(xp)} xp`);
      if (parts.length === 0) parts.push('no battles yet');
      return {
        id: u.id, name: u.name || `Person ${u.personNumber + 1}`, role,
        score, xp, kills, battles, reason: parts.join(', '),
      };
    });
    scored.sort((a, b) => (b.score - a.score) || (b.kills - a.kills) || (b.xp - a.xp) || (a.id - b.id));
    return scored.slice(0, el.candidates);
  }

  startKingElection(now, quiet = false) {
    const day = this._dayLength();
    const el = this.cfg.election;
    const candidates = this.kingCandidates();
    this.kingElection = {
      startedAt: now,
      endsAt: now + el.delayDays * day,
      candidates,
    };
    if (!quiet) {
      const days = el.delayDays;
      const list = candidates.length
        ? candidates.map((c) => `${c.name} (${c.score})`).join(', ')
        : 'no one yet';
      this.cb.notify?.(
        `The people will elect a new King in ${days} ${days === 1 ? 'day' : 'days'}. Candidates: ${list}.`,
        'info',
      );
      this.cb.onMajorEvent?.('kingElection');
    }
    return this.kingElection;
  }

  finishKingElection(now) {
    const el = this.kingElection;
    if (!el) return false;
    const day = this._dayLength();
    const saved = Array.isArray(el.candidates) ? el.candidates : [];
    const alive = saved.filter((c) => {
      const u = this._townUnit(c.id);
      return u && !u.dead && !u.isKing;
    });
    let winner = alive[0] || null;
    let runnerUps = saved.filter((c) => !winner || c.id !== winner.id)
      .map((c) => ({ name: c.name, score: c.score, reason: c.reason }));
    if (!winner) {
      const fresh = this.kingCandidates();
      if (fresh.length === 0) {
        el.endsAt = now + this.cfg.election.retryDays * day;
        return false;
      }
      winner = fresh[0];
      runnerUps = fresh.slice(1).map((c) => ({ name: c.name, score: c.score, reason: c.reason }));
    }
    const unit = this._townUnit(winner.id);
    if (!unit || unit.dead || unit.isKing) {
      el.endsAt = now + this.cfg.election.retryDays * day;
      return false;
    }
    // The winner becomes the new King where they stand.
    const king = this.unitSystem.addKing(unit.x, unit.z, unit.facing || 0);
    king.kingName = winner.name;
    king.kingRole = winner.role || '';
    king.electionScore = winner.score;
    king.elected = true;
    this.courage.onUnitRemoved(unit);
    this.unitSystem.removeUnit(unit);
    this.cb.onKingElected?.(king, unit);
    if (this.combat) {
      this.combat.kingFallen = false;
      this.combat._romanMap?.delete(unit.id);
    }
    this.kingCount += 1;
    this.lastElection = {
      winnerName: winner.name,
      winnerRole: winner.role || '',
      score: winner.score,
      reason: winner.reason,
      runnerUps,
      at: now,
      day: 1 + Math.floor(now / day),
    };
    this.kingElection = null;
    const beat = runnerUps.length
      ? ` They beat ${runnerUps.map((c) => `${c.name} (${c.score})`).join(', ')}.`
      : '';
    this.cb.notify?.(
      `The people elected ${winner.name} as King! Renown ${winner.score}: ${winner.reason}.${beat}`,
      'info',
    );
    this.cb.onMajorEvent?.('kingElected');
    return true;
  }

  // ---------- Roman general election ----------

  startRomanGeneralElection(now) {
    const days = this.cfg.romanGeneral.electionDays;
    this.romanGeneralElection = {
      startedAt: now,
      endsAt: now + days * this._dayLength(),
    };
    this.cb.notify?.(
      `The Romans will take ${days} ${days === 1 ? 'day' : 'days'} to choose a new general.`,
      'error',
    );
    this.cb.onMajorEvent?.('romanGeneralElection');
    return this.romanGeneralElection;
  }

  finishRomanGeneralElection(now) {
    const el = this.romanGeneralElection;
    if (!el) return false;
    if (this._romanGeneralUnit()) {
      this.romanGeneralElection = null;
      return true;
    }
    const strength = Math.max(this.cfg.romanGeneral.strengthMin, this.lastGeneralStrength || 1);
    const spawned = this.combat?.spawnReplacementGeneral?.(strength) || 0;
    if (!spawned) {
      el.endsAt = now + this.cfg.romanGeneral.roughRetryDays * this._dayLength();
      return false;
    }
    this.romanGeneralElection = null;
    this.romanElectionCount += 1;
    this.cb.notify?.('The Romans have chosen a new general. He takes command.', 'error');
    this.cb.onMajorEvent?.('romanGeneralChosen');
    return true;
  }

  // ---------- Test hooks ----------

  testAdjustSpirit(delta) {
    if (!finite(delta) || delta === 0) return this.spirit;
    this._spirit('test', delta);
    this.cb.notify?.(`Test: spirit is now ${Math.round(this.spirit)}.`, 'info');
    return this.spirit;
  }

  testBreakGroup() {
    const selected = this.cb.getSelected?.() || [];
    let group = null;
    for (const u of selected) {
      const g = this.courage.groupOf(u);
      if (g && g.state !== 'broken') { group = g; break; }
    }
    const all = [...this.courage.groups.values()];
    if (!group) group = all.find((g) => g.side === 'town' && g.state !== 'broken') || null;
    if (!group) group = all.find((g) => g.state !== 'broken') || null;
    if (!group) group = all.find((g) => g.side === 'town') || all[0] || null;
    if (!group) return { ok: false, message: 'No soldier group to break yet.' };
    this.courage.forceBreak(group);
    return { ok: true, groupId: group.id, side: group.side, label: group.label };
  }

  testRemoveKing() {
    const king = this.combat ? this.combat._king() : null;
    if (!king) return { ok: false, message: 'No King is alive.' };
    this.combat._killUnit(king, 'Test: the King has been removed.');
    return { ok: true };
  }

  // ---------- Read-only summary for the HUD ----------

  getSummary() {
    const now = this._now();
    const day = this._dayLength();
    const spirit = this.spirit;
    const levels = this.cfg.spirit.levels;
    const level = spirit >= levels.highAt ? levels.labels.high
      : spirit >= levels.lowAt ? levels.labels.steady : levels.labels.low;
    const raises = [];
    const lowers = [];
    for (const r of this.spiritRates.values()) {
      const item = { key: r.key, label: r.label, delta: round1(r.perDay), perDay: true };
      if (r.perDay > 0) raises.push(item);
      else if (r.perDay < 0) lowers.push(item);
    }
    // Recent one-off changes from the shared spirit log (shortages, deaths, battles and so on).
    const sh = this.shortages;
    if (sh && Array.isArray(sh.spiritLog)) {
      const recent = sh.spiritLog.filter((e) => Math.abs(e.delta) >= 1).slice(-4);
      for (const e of recent) {
        const label = SOURCE_LABELS[e.source] || e.source;
        const item = { key: `log:${e.source}`, label, delta: round1(e.delta), perDay: false, recent: true };
        if (e.delta > 0) raises.push(item);
        else lowers.push(item);
      }
    }
    raises.sort((a, b) => b.delta - a.delta);
    lowers.sort((a, b) => a.delta - b.delta);
    let kingElection = null;
    if (this.kingElection) {
      kingElection = {
        daysLeft: Math.max(0, (this.kingElection.endsAt - now) / day),
        candidates: this.kingElection.candidates.map((c) => ({ ...c })),
      };
    }
    let romanGeneralElection = null;
    if (this.romanGeneralElection) {
      romanGeneralElection = { daysLeft: Math.max(0, (this.romanGeneralElection.endsAt - now) / day) };
    }
    const king = this.combat ? this.combat._king() : null;
    return {
      spirit: round1(spirit),
      spiritInt: Math.round(spirit),
      level,
      workMult: this.spiritWorkMult(),
      raises,
      lowers,
      kingElection,
      romanGeneralElection,
      lastElection: this.lastElection ? { ...this.lastElection } : null,
      noKing: !king,
      kingChaos: now < this.kingChaosUntil,
      romanChaos: now < this.romanChaosUntil,
      groups: this.courage.getSummary(now),
    };
  }

  // Spirit changes work speed: neutral in the middle band, slower at low spirit, faster at high.
  spiritWorkMult() {
    const w = this.cfg.spirit.work;
    const spirit = this.spirit;
    if (spirit <= w.lowAt) {
      return w.lowMult + (1 - w.lowMult) * Math.max(0, spirit / Math.max(1, w.lowAt));
    }
    if (spirit >= w.highAt) {
      const t = Math.min(1, (spirit - w.highAt) / Math.max(1, 100 - w.highAt));
      return 1 + (w.highMult - 1) * t;
    }
    return 1;
  }
}

function integerId(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export class CourageSystem {
  constructor(morale) {
    this.m = morale;
    this.settings = morale.settings;
    this.cfg = morale.settings.morale.courage;
    this.groups = new Map();
    this.nextGroupId = 1;
    this.romanGroupSeq = 0;
    this._unitMap = new Map();
    this._unitSystem = null;
    this._combat = null;
    this._town = null;
  }

  attachRefs() {
    this._unitSystem = this.m.unitSystem;
    this._combat = this.m.combat;
    this._town = this.m.town;
  }

  reset() {
    this.groups.clear();
    this.nextGroupId = 1;
    this.romanGroupSeq = 0;
    this._unitMap = new Map();
  }

  captureState() {
    return {
      nextGroupId: this.nextGroupId,
      romanGroupSeq: this.romanGroupSeq,
      groups: [...this.groups.values()].map((g) => ({
        id: g.id,
        side: g.side,
        homeGuard: Boolean(g.homeGuard),
        label: g.label,
        memberIds: g.memberIds.slice(),
        leaderId: g.leaderId || 0,
        leaderName: g.leaderName || '',
        leaderType: g.leaderType || null,
        leaderLabel: g.leaderLabel || '',
        leaderless: Boolean(g.leaderless),
        courage: g.courage,
        state: g.state,
        created: g.created || 0,
        flanked: Boolean(g.flanked),
        flankCooldownUntil: g.flankCooldownUntil || 0,
        brokenAt: g.brokenAt ?? null,
        rallyTimer: g.rallyTimer || 0,
        losses: g.losses || 0,
        counted: Boolean(g.counted),
      })),
    };
  }

  applyState(state) {
    this.reset();
    if (!state || typeof state !== 'object') return;
    if (finite(state.nextGroupId) && state.nextGroupId >= 1) this.nextGroupId = Math.floor(state.nextGroupId);
    if (finite(state.romanGroupSeq) && state.romanGroupSeq >= 0) this.romanGroupSeq = Math.floor(state.romanGroupSeq);
    const units = new Map();
    if (this._unitSystem) for (const u of this._unitSystem.units) units.set(u.id, u);
    if (!Array.isArray(state.groups)) return;
    for (const g of state.groups) {
      if (!g || typeof g.id !== 'string' || (g.side !== 'town' && g.side !== 'roman')) continue;
      if (!Array.isArray(g.memberIds)) continue;
      const members = g.memberIds.filter((id) => integerId(id));
      const group = {
        id: g.id,
        side: g.side,
        homeGuard: Boolean(g.homeGuard),
        label: typeof g.label === 'string' ? g.label : (g.side === 'town' ? 'Soldier group' : 'Roman group'),
        memberIds: members.slice(),
        leaderId: integerId(g.leaderId) ? g.leaderId : 0,
        leaderName: typeof g.leaderName === 'string' ? g.leaderName : '',
        leaderType: typeof g.leaderType === 'string' ? g.leaderType : null,
        leaderLabel: typeof g.leaderLabel === 'string' ? g.leaderLabel : '',
        leaderless: Boolean(g.leaderless),
        courage: finite(g.courage) ? this._clamp(g.courage) : (g.side === 'town' ? 60 : this.cfg.romanStart),
        state: 'steady',
        created: finite(g.created) ? g.created : 0,
        flanked: false,
        flankCooldownUntil: finite(g.flankCooldownUntil) ? g.flankCooldownUntil : 0,
        brokenAt: finite(g.brokenAt) ? g.brokenAt : null,
        rallyTimer: 0,
        losses: finite(g.losses) ? g.losses : 0,
        counted: Boolean(g.counted),
      };
      this.groups.set(group.id, group);
      for (const id of members) {
        const u = units.get(id);
        if (u && !u.dead) u.groupId = group.id;
        else group.memberIds = group.memberIds.filter((x) => x !== id);
      }
      if (g.side === 'roman') {
        // Keep the Roman group counter ahead of loaded labels.
        const num = Number(String(group.label).replace(/[^0-9]/g, ''));
        if (Number.isFinite(num)) this.romanGroupSeq = Math.max(this.romanGroupSeq, num);
      }
      if (group.memberIds.length === 0) {
        this.groups.delete(group.id);
        continue;
      }
      // Restore the saved state without sending messages for breaks that already happened.
      const next = group.courage >= this.cfg.steadyAt ? 'steady'
        : group.courage >= this.cfg.shakenAt ? 'shaken' : 'broken';
      group.state = next;
      if (next === 'broken') {
        const now = 0;
        const prev = this.m.cb.notify;
        this.m.cb.notify = () => {};
        this._enterBroken(group, now, 'load');
        this.m.cb.notify = prev;
        group.brokenAt = finite(g.brokenAt) ? g.brokenAt : null;
      }
    }
  }

  reconcile() {
    this._syncMap();
    for (const u of this._unitMap.values()) {
      if (u.groupId != null && !this.groups.has(u.groupId)) u.groupId = null;
    }
    for (const group of [...this.groups.values()]) {
      const now = this.m._now();
      group.memberIds = group.memberIds.filter((id) => {
        const u = this._unitMap.get(id);
        return Boolean(u && !u.dead && !u.wounded && !u.returningToWork && !u.inTraining && u.groupId === group.id);
      });
      if (group.memberIds.length === 0) {
        this.groups.delete(group.id);
        continue;
      }
      if (group.side === 'town' && !group.memberIds.includes(group.leaderId)) this._chooseLeader(group, true);
      if (group.side === 'roman' && group.leaderId && !group.memberIds.includes(group.leaderId)) {
        group.leaderId = 0;
        group.leaderless = true;
      }
    }
  }

  // ---------- Small helpers ----------

  _clamp(value) {
    return Math.max(this.cfg.min, Math.min(this.cfg.max, value));
  }

  _syncMap() {
    if (!this._unitSystem) this.attachRefs();
    const map = new Map();
    if (this._unitSystem) for (const u of this._unitSystem.units) map.set(u.id, u);
    this._unitMap = map;
    return map;
  }

  groupOf(unit) {
    if (!unit) return null;
    const id = unit.groupId;
    if (id === null || id === undefined) return null;
    return this.groups.get(id) || null;
  }

  stateOf(unit) {
    const g = this.groupOf(unit);
    return g ? g.state : 'steady';
  }

  isBroken(unit) {
    const g = this.groupOf(unit);
    return Boolean(g && g.state === 'broken');
  }

  _members(group) {
    const out = [];
    for (const id of group.memberIds) {
      const u = this._unitMap.get(id);
      if (!u || u.dead || u.wounded || u.returningToWork || u.inTraining || u.groupId !== group.id) continue;
      out.push(u);
    }
    return out;
  }

  _lossFactor(group, members) {
    if (!members || members.length === 0) return 1;
    const v = this.cfg.veteran;
    let sum = 0;
    for (const u of members) {
      let factor;
      if (group.side === 'town') {
        const xp = u.xp || 0;
        const kills = u.kills || 0;
        factor = 1 - Math.min(v.maxReduction, xp * v.perXp + kills * v.perKill);
      } else {
        const type = this.settings.combat.romans.types[u.romanType] || {};
        factor = finite(type.courageLossMult) ? type.courageLossMult : 1;
      }
      sum += Math.max(0.1, factor);
    }
    return sum / members.length;
  }

  // ---------- Combat modifiers ----------

  damageMult(unit) {
    if (!unit) return 1;
    let mult = 1;
    const g = this.groupOf(unit);
    if (g && g.state === 'shaken') mult *= this.cfg.shakenDamageMult;
    const now = this.m._now();
    if (unit.team === 'town') {
      if (now < this.m.kingChaosUntil) mult *= this.cfg.chaos.chaosDamageMult;
    } else if (unit.isRoman) {
      if (now < this.m.romanChaosUntil) mult *= this.cfg.chaos.chaosDamageMult;
    }
    return mult;
  }

  intervalMult(unit) {
    if (!unit) return 1;
    let mult = 1;
    const g = this.groupOf(unit);
    if (g && g.state === 'shaken') mult *= this.cfg.shakenAttackIntervalMult;
    const now = this.m._now();
    if (unit.team === 'town') {
      if (now < this.m.kingChaosUntil) mult *= this.cfg.chaos.chaosIntervalMult;
    } else if (unit.isRoman) {
      if (now < this.m.romanChaosUntil) mult *= this.cfg.chaos.chaosIntervalMult;
    }
    return mult;
  }

  // ---------- Forming groups ----------

  formTownGroup(units) {
    this._syncMap();
    const now = this.m._now();
    const list = (units || []).filter((u) =>
      u && u.team === 'town' && u.soldierType && !u.dead && !u.wounded && !u.returningToWork && !u.inTraining);
    if (list.length === 0) return null;
    const existing = this.groupOf(list[0]);
    if (existing && existing.side === 'town' && list.every((u) => this.groupOf(u) === existing)) return existing;
    for (const u of list) {
      const old = this.groupOf(u);
      if (!old) { u.groupId = null; continue; }
      old.memberIds = old.memberIds.filter((id) => id !== u.id);
      u.groupId = null;
      if (old.leaderId === u.id) {
        old.leaderId = 0;
        old.leaderName = '';
      }
      this._pruneOrRefresh(old, now);
    }
    let start = Math.max(this.cfg.townStartMin, this._clamp(this.m.spirit ?? 50));
    if (this.m.town?.hasResearch?.('oralHistories')) {
      start += this.settings.research.effects.oralHistoriesCourageBonus || 0;
    }
    const group = {
      id: `town-${this.nextGroupId++}`,
      side: 'town',
      homeGuard: false,
      label: 'Soldier group',
      memberIds: list.map((u) => u.id),
      leaderId: 0,
      leaderName: '',
      leaderType: null,
      leaderLabel: '',
      leaderless: false,
      courage: this._clamp(start + this.cfg.leaderAuraBonus),
      state: 'steady',
      created: now,
      flanked: false,
      flankCooldownUntil: 0,
      brokenAt: null,
      rallyTimer: 0,
      losses: 0,
      counted: false,
    };
    this.groups.set(group.id, group);
    for (const u of list) u.groupId = group.id;
    this._chooseLeader(group, true);
    this._refreshState(group, now);
    return group;
  }

  formRomanGroups(units, options = {}) {
    this._syncMap();
    const now = this.m._now();
    const cfg = this.cfg;
    const list = (units || []).filter((u) =>
      u && u.isRoman && !u.dead && !u.isGeneral && !u.groupId
      && !this.settings.combat.romans.types[u.romanType]?.siege);
    if (list.length === 0) return [];
    const size = Math.max(2, Math.floor(cfg.romanGroupSize));
    const created = [];
    for (let i = 0; i < list.length; i += size) {
      const chunk = list.slice(i, i + size);
      if (chunk.length === 0) continue;
      const leaderUnit = chunk[0];
      const leaderType = this.romanGroupSeq % 2 === 0 ? 'centurion' : 'standardBearer';
      const strength = finite(options.strength)
        ? options.strength : (finite(leaderUnit.strength) ? leaderUnit.strength : 1);
      if (this.m.combat && this.m.combat.applyRomanStats) {
        this.m.combat.applyRomanStats(leaderUnit, leaderType, strength, options.profile || null, {
          early: Boolean(options.early), waveNumber: options.waveNumber,
        });
        leaderUnit.hasLadder = false;
        this._unitSystem?.removeRomanLadder?.(leaderUnit);
        leaderUnit.thinkTimer = 0;
      }
      const typeDef = this.settings.combat.romans.types[leaderType] || {};
      this.romanGroupSeq += 1;
      const gen = this.m._romanGeneralUnit();
      const group = {
        id: `roman-${this.nextGroupId++}`,
        side: 'roman',
        homeGuard: false,
        label: `Roman group ${this.romanGroupSeq}`,
        memberIds: chunk.map((u) => u.id),
        leaderId: leaderUnit.id,
        leaderName: '',
        leaderType,
        leaderLabel: typeDef.label || leaderType,
        leaderless: false,
        courage: this._clamp(cfg.romanStart + (gen ? cfg.romanGeneralBonus : 0)),
        state: 'steady',
        created: now,
        flanked: false,
        flankCooldownUntil: 0,
        brokenAt: null,
        rallyTimer: 0,
        losses: 0,
        counted: false,
      };
      this.groups.set(group.id, group);
      for (const u of chunk) u.groupId = group.id;
      this._refreshState(group, now);
      created.push(group);
    }
    return created;
  }

  _chooseLeader(group, initial) {
    const alive = this._members(group);
    if (alive.length === 0) {
      group.leaderId = 0;
      group.leaderName = '';
      return null;
    }
    const sc = this.cfg.leaderScore;
    const score = (u) => (u.xp || 0) * sc.xp + (u.kills || 0) * sc.kills + (u.battles || 0) * sc.battles;
    alive.sort((a, b) => (score(b) - score(a)) || (a.id - b.id));
    const best = alive[0];
    group.leaderId = best.id;
    group.leaderName = best.name || '';
    if (group.side === 'town') group.label = `${best.name || 'Soldier'}'s group`;
    if (!initial) {
      group.courage = this._clamp(group.courage - this.cfg.newLeaderLoss);
      this.m.cb.notify?.(`${best.name || 'A soldier'} takes command of the group.`, 'info');
    }
    return best;
  }

  _pruneOrRefresh(group, now) {
    const alive = this._members(group);
    group.memberIds = alive.map((u) => u.id);
    if (alive.length === 0) {
      this.groups.delete(group.id);
      return;
    }
    if (group.side === 'town' && !alive.some((u) => u.id === group.leaderId)) this._chooseLeader(group, true);
    if (group.side === 'roman' && group.leaderId && !alive.some((u) => u.id === group.leaderId)) {
      group.leaderId = 0;
      group.leaderless = true;
    }
    this._refreshState(group, now);
  }

  // ---------- State changes ----------

  _setState(group, next, now) {
    if (group.state === next) return;
    const prev = group.state;
    group.prevState = prev;
    group.state = next;
    group.stateChangedAt = now;
    if (next === 'broken') this._enterBroken(group, now, 'courage');
    else if (next === 'shaken') {
      group.rallyTimer = 0;
      this.m.cb.notify?.(`${group.label} is shaken!`, 'error');
    }
  }

  _refreshState(group, now) {
    group.courage = this._clamp(group.courage);
    const next = group.courage >= this.cfg.steadyAt ? 'steady'
      : group.courage >= this.cfg.shakenAt ? 'shaken' : 'broken';
    if (next === group.state) return;
    this._setState(group, next, now);
  }

  _enterBroken(group, now, reason) {
    group.brokenAt = now;
    group.rallyTimer = 0;
    group.flanked = false;
    const members = this._members(group);
    if (group.side === 'town') {
      for (const u of members) {
        u.routing = false;
        u.soldierTargetId = null;
        u.soldierChaseKey = null;
        u.soldierGoal = null;
        u.campTask = null;
        u.campGoalKey = null;
        u.fleeRepath = 0;
        u.thinkTimer = 0;
        // Update 14: broken troops drop their formation and ignore orders until they rally.
        u.order = 'broken';
        u.formActive = false;
        u.formFacing = null;
        u.formHold = false;
        u.chasing = false;
        u.braced = false;
        u.orderSpeedMult = 1;
        u.formationSpeedMult = 1;
        u.chargeRun = 0;
        u.formPath = null;
        u.formPathIndex = 0;
        this._unitSystem?.stopUnit(u);
      }
      this.m.cb.notify?.(`${group.label} is broken and runs home!`, 'error');
      this.m.cb.onMajorEvent?.('groupBroken');
    } else {
      let defeated = 0;
      const stats = this.m.combat?.waveStats;
      for (const u of members) {
        u.routing = true;
        u.breachUid = 0;
        u.climbUid = 0;
        u.climbRemaining = -1;
        u.flowDir = null;
        u.searchPath = null;
        u.searchTarget = null;
        u.routTarget = null;
        u.routTimer = 0;
        u.routRepath = 0;
        u.thinkTimer = 0;
        u.attackTimer = 0;
        this._unitSystem?.stopUnit(u);
        if (stats && u.waveId !== null && u.waveId !== undefined && u.waveId === stats.wave && !u.isCampGarrison) {
          defeated += 1;
        }
      }
      if (!group.counted && defeated > 0 && stats) {
        stats.defeated = (stats.defeated || 0) + defeated;
        group.counted = true;
      }
      this.m.cb.notify?.(`${group.label} breaks and flees!`, 'error');
      this.m.cb.onMajorEvent?.('groupBroken');
    }
  }

  _rallyGroup(group, kind, now) {
    const prev = group.state;
    group.state = 'shaken';
    group.prevState = prev;
    group.stateChangedAt = now;
    group.courage = this._clamp(Math.max(group.courage, this.cfg.rallyCourage));
    group.rallyTimer = 0;
    group.flanked = false;
    group.ralliedAt = now;
    for (const u of this._members(group)) u.fleeRepath = 0;
    const where = kind === 'king' ? 'near the King'
      : kind === 'horn' ? 'near the warning horn post' : 'near the war horn';
    this.m.cb.notify?.(`${group.label} rallies ${where}!`, 'info');
    this.m.cb.onMajorEvent?.('groupRallied');
  }

  forceBreak(group) {
    if (!group || !this.groups.has(group.id)) return false;
    const now = this.m._now();
    group.courage = Math.min(group.courage, this.cfg.shakenAt - 1);
    const prev = group.state;
    group.prevState = prev;
    group.state = 'broken';
    group.stateChangedAt = now;
    this._enterBroken(group, now, 'test');
    return true;
  }

  // ---------- Losses, leaders and deaths ----------

  onTownKilled(unit) {
    this._syncMap();
    const group = this.groupOf(unit);
    if (!group) return;
    const now = this.m._now();
    const members = this._members(group);
    const factor = this._lossFactor(group, members);
    const wasLeader = group.leaderId === unit.id;
    let loss = (this.cfg.lossPerDeath + this.cfg.lossPerDeathShare / Math.max(1, group.memberIds.length)) * factor;
    if (wasLeader) loss += this.cfg.leaderDeathLoss;
    group.courage -= loss;
    group.losses = (group.losses || 0) + 1;
    group.memberIds = group.memberIds.filter((id) => id !== unit.id);
    unit.groupId = null;
    if (wasLeader) {
      group.leaderId = 0;
      group.leaderName = '';
      this.m.cb.notify?.(`Group leader ${unit.name || 'soldier'} has fallen!`, 'error');
      const alive = this._members(group);
      if (alive.length > 0) this._chooseLeader(group, false);
    }
    if (group.memberIds.length === 0) {
      this.groups.delete(group.id);
      return;
    }
    this._refreshState(group, now);
  }

  onRomanKilled(unit) {
    this._syncMap();
    const group = this.groupOf(unit);
    if (!group) return;
    const now = this.m._now();
    const members = this._members(group);
    const factor = this._lossFactor(group, members);
    const type = this.settings.combat.romans.types[unit.romanType] || {};
    const wasLeader = Boolean(type.leader) || group.leaderId === unit.id;
    if (wasLeader) {
      // Killing a centurion or standard bearer is a shock: it can break the whole group.
      group.courage -= this.cfg.romanLeaderDeathLoss;
    } else {
      group.courage -= (this.cfg.lossPerDeath + this.cfg.lossPerDeathShare / Math.max(1, group.memberIds.length)) * factor;
    }
    group.losses = (group.losses || 0) + 1;
    group.memberIds = group.memberIds.filter((id) => id !== unit.id);
    unit.groupId = null;
    if (wasLeader) {
      group.leaderId = 0;
      group.leaderless = true;
      const role = unit.romanType === 'standardBearer' ? 'standard bearer' : 'centurion';
      this.m.cb.notify?.(`The Roman ${role} has fallen!`, 'error');
    }
    if (group.memberIds.length === 0) {
      this.groups.delete(group.id);
      return;
    }
    this._refreshState(group, now);
  }

  onUnitWounded(unit) {
    this._syncMap();
    const group = this.groupOf(unit);
    if (!group) return;
    const now = this.m._now();
    const wasLeader = group.leaderId === unit.id;
    group.memberIds = group.memberIds.filter((id) => id !== unit.id);
    unit.groupId = null;
    if (group.memberIds.length === 0) {
      this.groups.delete(group.id);
      return;
    }
    if (wasLeader) {
      group.leaderId = 0;
      group.leaderName = '';
      if (group.side === 'town') {
        group.courage -= this.cfg.leaderDeathLoss * this.cfg.leaderWoundLossFactor;
        this.m.cb.notify?.(`Group leader ${unit.name || 'soldier'} is wounded!`, 'error');
        this._chooseLeader(group, false);
      } else {
        group.leaderless = true;
        group.courage -= this.cfg.romanLeaderDeathLoss * this.cfg.leaderWoundLossFactor;
        const role = unit.romanType === 'standardBearer' ? 'standard bearer' : 'centurion';
        this.m.cb.notify?.(`The Roman ${role} is wounded!`, 'error');
      }
    } else {
      group.courage -= this.cfg.lossPerDeath * this.cfg.leaderWoundLossFactor;
    }
    this._refreshState(group, now);
  }

  onUnitRemoved(unit) {
    this._syncMap();
    const group = this.groupOf(unit);
    if (!group) return;
    const now = this.m._now();
    group.memberIds = group.memberIds.filter((id) => id !== unit.id);
    unit.groupId = null;
    if (group.memberIds.length === 0) {
      this.groups.delete(group.id);
      return;
    }
    if (group.leaderId === unit.id) {
      group.leaderId = 0;
      if (group.side === 'town') this._chooseLeader(group, true);
      else group.leaderless = true;
    }
    this._refreshState(group, now);
  }

  onKingLost(now) {
    let affected = false;
    for (const group of [...this.groups.values()]) {
      if (group.side !== 'town') continue;
      group.courage = this._clamp(group.courage - this.cfg.chaos.kingDeathDip);
      affected = true;
      this._refreshState(group, now);
    }
    if (affected) this.m.cb.notify?.('The town is in shock: your soldier groups lose courage.', 'error');
  }

  onRomanGeneralLost(now, dip) {
    let affected = false;
    for (const group of [...this.groups.values()]) {
      if (group.side !== 'roman') continue;
      group.courage = this._clamp(group.courage - dip);
      affected = true;
      this._refreshState(group, now);
    }
    if (affected) this.m.cb.notify?.('The Roman groups waver without their general!', 'error');
  }

  // Update 11B: noble horsemen shock a Roman group and lower its courage.
  shockRoman(unit, amount) {
    if (!unit || !unit.isRoman || !(amount > 0)) return;
    this._syncMap();
    const group = this.groupOf(unit);
    if (!group || group.side !== 'roman') return;
    group.courage = this._clamp(group.courage - amount);
    this._refreshState(group, this.m._now());
  }

  // Update 14: battle orders nudge a group's courage through the existing courage system.
  adjust(group, delta) {
    if (!group || group.side !== 'town' || !this.groups.has(group.id) || !delta) return;
    group.courage = this._clamp(group.courage + delta);
    this._refreshState(group, this.m._now());
  }

  // A town group hit by a charge (or told to retreat) loses courage.
  shockTown(unit, amount) {
    if (!unit || unit.team !== 'town' || !(amount > 0)) return;
    this._syncMap();
    const group = this.groupOf(unit);
    if (!group || group.side !== 'town') return;
    group.courage = this._clamp(group.courage - amount);
    this._refreshState(group, this.m._now());
  }

  // ---------- Per-frame group update ----------

  update(now, dt) {
    this._syncMap();
    if (!this.m.town) return;
    this._ensureHomeGuard(now);
    const day = this.m._dayLength();
    const perDay = dt / day;
    // Cache the enemy, general, horn and war horn lists once per frame instead of rescanning
    // all units for every group (large waves have many groups).
    const frame = { romanAttackers: [], townFighters: [], general: null, hornPosts: [], warHorns: [], champions: [] };
    for (const u of this._unitMap.values()) {
      if (u.dead || u.wounded) continue;
      if (u.isRoman && !u.isCampGarrison && !u.isRomanScout && !u.routing) {
        frame.romanAttackers.push(u);
        if (u.isGeneral && !frame.general) frame.general = u;
      } else if (u.team === 'town') {
        if (!u.isKing && (u.soldierType || u.militia)) frame.townFighters.push(u);
        if (u.warHorn) frame.warHorns.push(u);
        if (u.champion) frame.champions.push(u);
      }
    }
    const town = this.m.town;
    if (town) {
      for (const b of town.buildings) {
        if (b.type === 'warningHornPost' && b.completed && b.health > 0) frame.hornPosts.push(b);
      }
    }
    this._frame = frame;
    for (const group of [...this.groups.values()]) {
      // Drop members that left the fight, and clear stale links.
      const members = [];
      for (const id of group.memberIds) {
        const u = this._unitMap.get(id);
        if (!u || u.dead || u.wounded || u.returningToWork || u.inTraining || u.groupId !== group.id) {
          if (u && u.groupId === group.id) u.groupId = null;
          continue;
        }
        members.push(u);
      }
      group.memberIds = members.map((u) => u.id);
      if (members.length === 0) {
        this.groups.delete(group.id);
        continue;
      }
      if (group.side === 'town' && !members.some((u) => u.id === group.leaderId)) this._chooseLeader(group, true);
      if (group.side === 'roman' && group.leaderId && !members.some((u) => u.id === group.leaderId)) {
        group.leaderId = 0;
        group.leaderless = true;
      }

      const veteran = this._lossFactor(group, members);
      const enemies = this._enemiesNear(group, members, this.cfg.enemyNearRadius);
      const inBattle = enemies.length > 0 || members.some((u) => u.soldierTargetId !== null && u.soldierTargetId !== undefined)
        || members.some((u) => u.campTask);

      if (inBattle) group.courage -= this.cfg.fightDrainPerDay * perDay * veteran;
      else if (group.state !== 'broken') group.courage += this.cfg.calmRecoverPerDay * perDay * veteran;

      // Side or rear attacks.
      const flanked = this._isFlanked(group, members, inBattle);
      if (flanked && !group.flanked && now >= (group.flankCooldownUntil || 0)) {
        group.courage -= this.cfg.flank.immediate * veteran;
        group.flankCooldownUntil = now + this.cfg.flank.cooldownSeconds;
        this.m.cb.notify?.(`${group.label} is attacked from the side!`, 'error');
      }
      group.flanked = flanked;
      if (flanked) group.courage -= this.cfg.flank.perDay * perDay * veteran;

      if (group.side === 'roman') {
        if (group.leaderless) group.courage -= this.cfg.leaderlessPerDay * perDay * veteran;
        if (this._romanGeneralNear(members)) group.courage += this.cfg.generalAura.perDay * perDay;
      } else {
        const k = this.cfg.kingAura;
        const h = this.cfg.hornAura;
        const w = this.cfg.warHornAura;
        const king = this.m.combat?._king?.();
        if (king && !king.dead && !king.wounded && this._nearAny(members, king.x, king.z, k.radius)) {
          group.courage += k.perDay * perDay;
        }
        if (this._nearCompletedHorn(members, h.radius)) group.courage += h.perDay * perDay;
        if (this._nearWarHorn(members, w.radius)) group.courage += w.perDay * perDay;
        // Update 12: a Champion nearby raises group courage.
        const ch = this.settings.records?.champion?.courage;
        if (ch && this._frame && this._frame.champions.some((c) => this._nearAny(members, c.x, c.z, ch.radius))) {
          group.courage += ch.perDay * perDay;
        }
        // Update 14: keeping a steady order (hold, shield wall, surround) steadies the group over the day.
        const orders = this.m.orders;
        if (orders && typeof orders.couragePerDay === 'function') {
          const bonus = orders.couragePerDay(group);
          if (bonus) group.courage += bonus * perDay;
        }
        if (group.state === 'broken') {
          const source = this._rallySourceNear(members);
          if (source) {
            group.rallyTimer = (group.rallyTimer || 0) + dt;
            if (group.rallyTimer >= this.cfg.rallySeconds) this._rallyGroup(group, source, now);
          } else {
            group.rallyTimer = 0;
          }
        }
      }

      group.courage = this._clamp(group.courage);
      this._refreshState(group, now);
    }
    this._frame = null;
  }

  _ensureHomeGuard(now) {
    const ungrouped = [];
    for (const u of this._unitMap.values()) {
      if (u.team !== 'town' || u.isKing || u.isScout || u.dead || u.wounded || !u.soldierType) continue;
      if (u.returningToWork || u.inTraining) continue;
      if (u.groupId != null) {
        if (this.groups.has(u.groupId)) continue;
        u.groupId = null;
      }
      if (!this._unitInBattle(u, now)) continue;
      ungrouped.push(u);
    }
    if (ungrouped.length === 0) return;
    let group = null;
    for (const g of this.groups.values()) {
      if (g.side === 'town' && g.homeGuard && g.state !== 'broken') { group = g; break; }
    }
    if (!group) {
      const start = Math.max(this.cfg.townStartMin, this._clamp(this.m.spirit ?? 50));
      group = {
        id: `town-${this.nextGroupId++}`,
        side: 'town',
        homeGuard: true,
        label: 'Home guard',
        memberIds: [],
        leaderId: 0,
        leaderName: '',
        leaderType: null,
        leaderLabel: '',
        leaderless: false,
        courage: this._clamp(start + this.cfg.leaderAuraBonus),
        state: 'steady',
        created: now,
        flanked: false,
        flankCooldownUntil: 0,
        brokenAt: null,
        rallyTimer: 0,
        losses: 0,
        counted: false,
      };
      this.groups.set(group.id, group);
    }
    for (const u of ungrouped) {
      u.groupId = group.id;
      group.memberIds.push(u.id);
    }
    if (!group.leaderId || !group.memberIds.includes(group.leaderId)) this._chooseLeader(group, true);
  }

  _unitInBattle(unit, now) {
    if (unit.soldierTargetId !== null && unit.soldierTargetId !== undefined) return true;
    if (unit.campTask) return true;
    if (finite(unit.lastDamagedAt) && now - unit.lastDamagedAt < 12) return true;
    for (const o of this._unitMap.values()) {
      if (!o.isRoman || o.dead || o.wounded || o.isCampGarrison || o.isRomanScout || o.routing) continue;
      if (Math.hypot(o.x - unit.x, o.z - unit.z) <= this.cfg.enemyNearRadius) return true;
    }
    return false;
  }

  // ---------- Enemy checks, flanking and auras ----------

  _isEnemy(group, u) {
    if (group.side === 'town') {
      return u.isRoman && !u.dead && !u.wounded && !u.isCampGarrison && !u.isRomanScout && !u.routing;
    }
    return u.team === 'town' && !u.dead && !u.wounded && !u.isKing &&
      Boolean(u.soldierType || u.militia);
  }

  _enemiesNear(group, members, radius) {
    const out = [];
    const list = this._frame ? (group.side === 'town' ? this._frame.romanAttackers : this._frame.townFighters) : this._unitMap.values();
    for (const u of list) {
      if (!this._isEnemy(group, u)) continue;
      for (const m of members) {
        if (Math.hypot(u.x - m.x, u.z - m.z) <= radius) { out.push(u); break; }
      }
    }
    return out;
  }

  _isFlanked(group, members, inBattle) {
    if (!inBattle || members.length === 0) return false;
    const f = this.cfg.flank;
    let cx = 0; let cz = 0;
    let fx = 0; let fz = 0;
    for (const m of members) {
      cx += m.x; cz += m.z;
      fx += Math.sin(m.facing || 0); fz += Math.cos(m.facing || 0);
    }
    cx /= members.length; cz /= members.length;
    if (Math.hypot(fx, fz) < 0.2) {
      const leader = members.find((m) => m.id === group.leaderId) || members[0];
      fx = Math.sin(leader.facing || 0); fz = Math.cos(leader.facing || 0);
    }
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl; fz /= fl;
    const cosLimit = Math.cos((f.angleDeg * Math.PI) / 180);
    const list = this._frame ? (group.side === 'town' ? this._frame.romanAttackers : this._frame.townFighters) : this._unitMap.values();
    for (const u of list) {
      if (!this._isEnemy(group, u)) continue;
      const dx = u.x - cx;
      const dz = u.z - cz;
      const d = Math.hypot(dx, dz);
      if (d > f.radius || d < 1e-6) continue;
      const dot = (dx * fx + dz * fz) / d;
      if (dot < cosLimit) return true;
    }
    return false;
  }

  _nearAny(members, x, z, radius) {
    for (const m of members) {
      if (Math.hypot(m.x - x, m.z - z) <= radius) return true;
    }
    return false;
  }

  _nearCompletedHorn(members, radius) {
    if (this._frame) {
      for (const b of this._frame.hornPosts) {
        if (this._nearAny(members, b.x, b.z, radius)) return true;
      }
      return false;
    }
    const town = this.m.town;
    if (!town) return false;
    for (const b of town.buildings) {
      if (b.type !== 'warningHornPost' || !b.completed || b.health <= 0) continue;
      if (this._nearAny(members, b.x, b.z, radius)) return true;
    }
    return false;
  }

  _nearWarHorn(members, radius) {
    // Update 11 war horn blowers set `unit.warHorn = true`; they give this aura and can rally groups.
    const list = this._frame ? this._frame.warHorns : this._unitMap.values();
    for (const u of list) {
      if (!u.warHorn || u.dead || u.wounded) continue;
      if (this._nearAny(members, u.x, u.z, radius)) return true;
    }
    return false;
  }

  _rallySourceNear(members) {
    const k = this.cfg.kingAura;
    const h = this.cfg.hornAura;
    const w = this.cfg.warHornAura;
    const king = this.m.combat?._king?.();
    if (king && !king.dead && !king.wounded && this._nearAny(members, king.x, king.z, k.rallyRadius)) return 'king';
    if (this._nearCompletedHorn(members, h.rallyRadius)) return 'horn';
    if (this._nearWarHorn(members, w.rallyRadius)) return 'warHorn';
    return null;
  }

  _romanGeneralNear(members) {
    const gen = this._frame ? this._frame.general : this.m._romanGeneralUnit();
    if (!gen) return false;
    return this._nearAny(members, gen.x, gen.z, this.cfg.generalAura.radius);
  }

  _nearestTownRallyPoint(unit) {
    let best = null;
    let bestD = Infinity;
    const consider = (x, z, kind) => {
      const d = Math.hypot(unit.x - x, unit.z - z);
      if (d < bestD) { bestD = d; best = { x, z, kind }; }
    };
    const king = this.m.combat?._king?.();
    if (king && !king.dead && !king.wounded) consider(king.x, king.z, 'king');
    for (const u of this._unitMap.values()) {
      if (u.warHorn && !u.dead && !u.wounded && u.team === 'town') consider(u.x, u.z, 'warHorn');
    }
    const town = this.m.town;
    if (town) {
      for (const b of town.buildings) {
        if (b.type === 'warningHornPost' && b.completed && b.health > 0) consider(b.x, b.z, 'horn');
      }
    }
    if (best) return best;
    const hall = this.m.combat?._hall?.();
    if (hall) return { x: hall.x, z: hall.z, kind: 'hall' };
    return null;
  }

  // ---------- Broken groups on the field ----------

  updateBrokenTown(unit, now, dt) {
    unit.soldierTargetId = null;
    unit.soldierChaseKey = null;
    unit.soldierGoal = null;
    if (unit.fleeRepath > 0) unit.fleeRepath -= dt;
    if ((unit.goal || unit.path) && unit.fleeRepath > 0) return;
    const target = this._nearestTownRallyPoint(unit);
    if (!target) return;
    unit.fleeRepath = this.cfg.rout.repathSeconds;
    const moved = this._unitSystem.moveToPoint(unit, target.x, target.z, this.m.combat.nav);
    if (!moved) {
      this._unitSystem.stopUnit(unit);
      unit.fleeRepath = 0.5;
    } else {
      unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
    }
  }

  updateRoutRoman(unit, now, dt) {
    const r = this.cfg.rout;
    unit.breachUid = 0;
    unit.flowDir = null;
    if (!unit.routTarget) {
      const hall = this.m.combat?._hall?.() || { x: 0, z: 4 };
      let dx = unit.x - hall.x;
      let dz = unit.z - hall.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
      const limit = (this._unitSystem.half || 100) - 4;
      const tx = Math.max(-limit, Math.min(limit, unit.x + dx * r.distance));
      const tz = Math.max(-limit, Math.min(limit, unit.z + dz * r.distance));
      unit.routTarget = { x: tx, z: tz };
    }
    unit.routTimer = (unit.routTimer || 0) + dt;
    const dTarget = Math.hypot(unit.x - unit.routTarget.x, unit.z - unit.routTarget.z);
    if (unit.routTimer >= r.maxSeconds || dTarget <= r.removeRadius) {
      this._removeRouter(unit);
      return;
    }
    unit.routRepath = (unit.routRepath || 0) - dt;
    if ((!unit.goal && !unit.path) || unit.routRepath <= 0) {
      unit.routRepath = r.repathSeconds;
      const moved = this._unitSystem.moveToPoint(unit, unit.routTarget.x, unit.routTarget.z, this.m.combat.nav);
      if (!moved) {
        this._unitSystem.stopUnit(unit);
        unit.routTarget = null;
        unit.routTimer += r.repathSeconds;
      } else {
        unit.facing = Math.atan2(unit.routTarget.x - unit.x, unit.routTarget.z - unit.z);
      }
    }
  }

  _removeRouter(unit) {
    unit.routing = false;
    const group = this.groupOf(unit);
    if (group) {
      group.memberIds = group.memberIds.filter((id) => id !== unit.id);
      unit.groupId = null;
    }
    const combat = this.m.combat;
    this._unitSystem.removeUnit(unit);
    combat?.scouting?.onUnitRemoved?.(unit);
    combat?.cb?.onUnitRemoved?.(unit);
  }

  // ---------- Read-only summary for the HUD ----------

  getSummary(now) {
    this._syncMap();
    const out = [];
    const all = [...this.groups.values()].sort((a, b) => {
      if (a.side !== b.side) return a.side === 'town' ? -1 : 1;
      return (b.created || 0) - (a.created || 0);
    });
    for (const g of all) {
      const members = this._members(g);
      if (members.length === 0) continue;
      let ax = 0; let az = 0;
      for (const m of members) { ax += m.x; az += m.z; }
      ax /= members.length; az /= members.length;
      const leader = members.find((u) => u.id === g.leaderId) || null;
      const leaderLabel = g.side === 'roman'
        ? (g.leaderless ? 'No leader' : (g.leaderLabel || 'Leader'))
        : (leader ? (leader.name || 'Leader') : 'No leader');
      out.push({
        id: g.id,
        side: g.side,
        label: g.label,
        state: g.state,
        stateLabel: STATE_LABELS[g.state] || g.state,
        courage: Math.round(g.courage),
        max: this.cfg.max,
        count: members.length,
        leaderName: leader ? (leader.name || '') : '',
        leaderLabel,
        leaderId: g.leaderId || null,
        anchor: { x: leader ? leader.x : ax, z: leader ? leader.z : az, lift: 2.05 },
        orderLabel: (this.m.orders && this.m.orders.groupLabels) ? this.m.orders.groupLabels(g).orderLabel : null,
        formationLabel: (this.m.orders && this.m.orders.groupLabels) ? this.m.orders.groupLabels(g).formationLabel : null,
        braced: Boolean(this.m.orders && this.m.orders.groupLabels && this.m.orders.groupLabels(g).braced),
      });
      if (out.length >= 16) break;
    }
    return out;
  }
}
