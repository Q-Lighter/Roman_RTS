// Update 12: stories and records.
// Owns soldier growth, the seven stats, the Top 20, Champions, weapons and their
// histories, dropped weapons, the memorial, milestones and Chronicles storage.
// All tuning numbers live in SETTINGS.records.

const STAT_KEYS = ['kills', 'battles', 'xp', 'strength', 'health', 'leadersSlain', 'damageBlocked'];

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonNegative(value, fallback = 0) {
  return finite(value) && value >= 0 ? value : fallback;
}

function copyHistory(entry) {
  return {
    day: finite(entry?.day) ? Math.max(1, Math.floor(entry.day)) : 1,
    text: typeof entry?.text === 'string' ? entry.text : '',
  };
}

function copyWeapon(weapon) {
  return {
    id: weapon.id,
    name: typeof weapon.name === 'string' ? weapon.name : 'Weapon',
    kind: typeof weapon.kind === 'string' ? weapon.kind : 'Weapon',
    typeId: typeof weapon.typeId === 'string' ? weapon.typeId : null,
    kills: nonNegative(weapon.kills),
    battles: nonNegative(weapon.battles),
    leadersSlain: nonNegative(weapon.leadersSlain),
    holders: Array.isArray(weapon.holders)
      ? weapon.holders.map((h) => ({
        id: finite(h?.id) ? h.id : null,
        name: typeof h?.name === 'string' ? h.name : '',
      })) : [],
    heldBy: finite(weapon.heldBy) ? weapon.heldBy : null,
    side: weapon.side === 'roman' ? 'roman' : 'town',
    stored: Boolean(weapon.stored),
    history: Array.isArray(weapon.history) ? weapon.history.map(copyHistory) : [],
  };
}

function copyEntry(entry) {
  return {
    id: finite(entry?.id) ? entry.id : 0,
    name: typeof entry?.name === 'string' ? entry.name : '',
    typeId: typeof entry?.typeId === 'string' ? entry.typeId : null,
    typeLabel: typeof entry?.typeLabel === 'string' ? entry.typeLabel : '',
    day: finite(entry?.day) ? Math.max(1, Math.floor(entry.day)) : 1,
    kills: nonNegative(entry?.kills),
    battles: nonNegative(entry?.battles),
    xp: nonNegative(entry?.xp),
    strength: nonNegative(entry?.strength),
    leadersSlain: nonNegative(entry?.leadersSlain),
    damageBlocked: nonNegative(entry?.damageBlocked),
    champion: Boolean(entry?.champion),
    weaponName: typeof entry?.weaponName === 'string' ? entry.weaponName : '',
    cause: typeof entry?.cause === 'string' ? entry.cause : '',
  };
}

export class RecordsSystem {
  constructor(settings, callbacks = {}) {
    this.settings = settings;
    this.cfg = settings.records;
    this.cb = callbacks;
    this.town = null;
    this.unitSystem = null;
    this.combat = null;
    this.camps = null;
    this.weather = null;
    this.morale = null;
    this._memoryChronicles = [];
    this.resetNewGame();
  }

  attach({ town, unitSystem, combat, camps, weather, morale }) {
    this.town = town;
    this.unitSystem = unitSystem;
    this.combat = combat;
    this.camps = camps;
    this.weather = weather;
    this.morale = morale;
    if (town) town.records = this;
    if (combat) combat.records = this;
    if (camps) camps.records = this;
    if (morale) morale.records = this;
    this.prevSeason = weather?.seasonId ? weather.seasonId() : null;
  }

  _emptyStats() {
    return {
      romansKilled: 0,
      romanLeadersKilled: 0,
      romanGeneralsKilled: 0,
      romansLooted: 0,
      soldiersLost: 0,
      civiliansLost: 0,
      battlesWon: 0,
      campsDestroyed: 0,
      wavesSurvived: 0,
      championsPicked: 0,
      weaponsForged: 0,
      weaponsCollectedByTown: 0,
      townWeaponsStored: 0,
      soldiersReturned: 0,
    };
  }

  resetNewGame() {
    this.weapons = [];
    this.drops = [];
    this.nextWeaponId = 1;
    this.nextDropId = 1;
    this.memorial = [];
    this.milestones = [];
    this.gameStats = this._emptyStats();
    this.romanLootBonus = 0;
    this.gameId = `g-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
    this.archived = false;
    this.lastArchived = null;
    this.prevSeason = this.weather?.seasonId ? this.weather.seasonId() : null;
  }

  _day() {
    if (!this.town) return 1;
    const len = this.settings.town.dayLengthSeconds;
    return 1 + Math.floor(this.town.time / Math.max(1, len));
  }

  _dayLength() {
    return this.settings.town.dayLengthSeconds;
  }

  // ---------- Names ----------

  _cleanName(raw, maxLength) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned.slice(0, maxLength);
  }

  renameUnit(unit, raw) {
    if (!unit || unit.dead || unit.team !== 'town') return { ok: false, reason: 'Only a living townsperson can be renamed.' };
    const name = this._cleanName(raw, this.cfg.names.maxLength);
    if (name.length < this.cfg.names.minLength) return { ok: false, reason: 'Enter a name first.' };
    unit.name = name;
    const weapon = this.weaponFor(unit);
    if (weapon) this._history(weapon, `${name} is now the holder's name.`);
    return { ok: true, name };
  }

  getPeople() {
    if (!this.unitSystem) return [];
    const types = this.town?.soldiersCfg?.types || {};
    return this.unitSystem.units
      .filter((u) => u && u.team === 'town' && !u.dead)
      .map((u) => {
        let label = 'Civilian';
        if (u.isKing) label = 'King';
        else if (u.isScout) label = 'Scout';
        else if (u.soldierType) {
          const type = types[u.soldierType];
          label = type ? type.label : u.soldierType;
          if (u.inTraining) label = `in training (${label})`;
          else if (u.returningToWork) label = `returning to work (${label})`;
        } else if (u.inTraining) label = 'in training';
        return {
          unit: u,
          id: u.id,
          name: u.name || `Person ${u.personNumber || u.id}`,
          label,
          isSoldier: Boolean(u.soldierType) && !u.inTraining,
          champion: Boolean(u.champion),
          soldierType: u.soldierType,
        };
      });
  }

  // ---------- Soldier growth and season/hall observation ----------

  observe(dt) {
    if (!(dt > 0)) return;
    this._growSoldiers(dt);
    const season = this.weather?.seasonId ? this.weather.seasonId() : null;
    if (this.prevSeason === 'winter' && season && season !== 'winter') {
      this.addMilestone('winterSurvived');
    }
    if (season) this.prevSeason = season;
    this._checkHallMilestones();
    this._ensureWeapons();
    this._updateDrops();
  }

  _growSoldiers(dt) {
    if (!this.unitSystem) return;
    const g = this.cfg.growth;
    const perDay = dt / this._dayLength();
    const types = this.town?.soldiersCfg?.types || {};
    for (const unit of this.unitSystem.units) {
      if (!unit || unit.team !== 'town' || !unit.soldierType || unit.dead || unit.wounded) continue;
      if (unit.inTraining || unit.returningToWork) continue;
      unit.xp = nonNegative(unit.xp) + g.xpPerDay * perDay;
      unit.strength = Math.min(g.maxStrength, nonNegative(unit.strength) + g.strengthPerDay * perDay);
      const type = types[unit.soldierType];
      if (!type) continue;
      const mult = unit.champion ? this.cfg.champion.healthMult : 1;
      const base = type.health * mult;
      const extraCap = base * g.healthBonusFraction;
      const cur = nonNegative(unit.growthHealth);
      const add = Math.min(g.healthPerDay * perDay, Math.max(0, extraCap - cur));
      if (add > 0) {
        unit.growthHealth = cur + add;
        unit.maxHealth = Math.round(base + unit.growthHealth);
        unit.health = Math.min(unit.maxHealth, nonNegative(unit.health) + add);
      }
    }
  }

  _ensureWeapons() {
    if (!this.unitSystem) return;
    for (const unit of this.unitSystem.units) {
      if (!unit || unit.team !== 'town' || !unit.soldierType || unit.dead || unit.inTraining) continue;
      if (unit.weaponId !== null && unit.weaponId !== undefined) {
        const existing = this.weapons.find((w) => w.id === unit.weaponId);
        if (existing) {
          existing.heldBy = unit.id;
          existing.side = 'town';
          existing.stored = false;
          if (!existing.holders.some((h) => h.id === unit.id)) existing.holders.push({ id: unit.id, name: unit.name });
          continue;
        }
      }
      this.equipWeapon(unit, unit.soldierType);
    }
  }

  // ---------- Milestones ----------

  addMilestone(id) {
    const def = (this.cfg.milestones || []).find((m) => m.id === id);
    if (!def) return false;
    if (this.milestones.some((m) => m.id === id)) return false;
    this.milestones.push({ id, label: def.label, day: this._day(), at: this.town?.time || 0 });
    this.cb.notify?.(`Milestone reached: ${def.label}.`, 'info');
    return true;
  }

  _checkHallMilestones() {
    if (!this.town) return;
    const tier = Math.max(1, this.town.maxTier || 1);
    for (const def of this.cfg.milestones || []) {
      if (def.kind === 'hall' && def.tier <= tier) this.addMilestone(def.id);
    }
  }

  syncMilestones() {
    this._checkHallMilestones();
  }

  // ---------- Weapons ----------

  weaponFor(unit) {
    if (!unit || unit.weaponId === null || unit.weaponId === undefined) return null;
    return this.weapons.find((w) => w.id === unit.weaponId) || null;
  }

  _history(weapon, text) {
    if (!weapon || !text) return;
    weapon.history.push({ day: this._day(), text });
    const limit = Math.max(1, this.cfg.weapons.historyLimit);
    if (weapon.history.length > limit) weapon.history.splice(0, weapon.history.length - limit);
  }

  equipWeapon(unit, typeId) {
    if (!unit) return null;
    const existing = this.weaponFor(unit);
    if (existing && existing.heldBy === unit.id) return existing;
    const type = this.town?.soldiersCfg?.types?.[typeId] || {};
    const kind = this.cfg.weaponKinds?.[typeId] || type.label || typeId || 'Weapon';
    const weapon = {
      id: this.nextWeaponId++,
      name: `${kind} of ${unit.name || 'the holder'}`,
      kind,
      typeId: typeId || null,
      kills: 0,
      battles: 0,
      leadersSlain: 0,
      holders: [{ id: unit.id, name: unit.name || '' }],
      heldBy: unit.id,
      side: 'town',
      stored: false,
      history: [],
    };
    this.weapons.push(weapon);
    unit.weaponId = weapon.id;
    this.gameStats.weaponsForged += 1;
    this._history(weapon, `${unit.name || 'A soldier'} took up this ${kind}.`);
    return weapon;
  }

  renameWeapon(weaponId, raw) {
    const weapon = this.weapons.find((w) => w.id === weaponId);
    if (!weapon) return { ok: false, reason: 'Weapon not found.' };
    const name = this._cleanName(raw, this.cfg.names.weaponMaxLength);
    if (!name) return { ok: false, reason: 'Enter a weapon name first.' };
    weapon.name = name;
    this._history(weapon, `Named "${name}".`);
    return { ok: true, name };
  }

  getWeapons() {
    return this.weapons;
  }

  getDrops() {
    return this.drops;
  }

  dropWeapon(unit, x, z, reason) {
    const weapon = this.weaponFor(unit);
    if (!weapon || !unit) return null;
    const px = finite(x) ? x : (finite(unit.x) ? unit.x : 0);
    const pz = finite(z) ? z : (finite(unit.z) ? unit.z : 0);
    const holderName = unit.name || 'Its holder';
    weapon.heldBy = null;
    weapon.stored = false;
    unit.weaponId = null;
    this._history(weapon, `${holderName} dropped this weapon (${reason}).`);
    const drop = {
      id: this.nextDropId++,
      weaponId: weapon.id,
      x: px,
      z: pz,
      droppedBy: holderName,
      droppedBySide: 'town',
      reason,
      day: this._day(),
    };
    this.drops.push(drop);
    return drop;
  }

  onSoldierReturnedToWork(unit) {
    if (!unit || !unit.soldierType) return;
    this.gameStats.soldiersReturned += 1;
    this.dropWeapon(unit, unit.x, unit.z, 'returned to civilian work');
  }

  recordWeaponAction(unit, target, killed) {
    if (!unit || !unit.soldierType) return;
    const weapon = this.weaponFor(unit) || this.equipWeapon(unit, unit.soldierType);
    if (!weapon) return;
    weapon.battles += 1;
    const label = target?.name || target?.romanType || 'a Roman';
    const leader = Boolean(target && (target.isRomanLeader || target.isGeneral || target.romanType === 'general'));
    if (killed) {
      weapon.kills += 1;
      if (leader) {
        weapon.leadersSlain += 1;
        this._history(weapon, `${unit.name || 'Its holder'} killed a Roman leader (${label}).`);
      } else {
        this._history(weapon, `${unit.name || 'Its holder'} killed ${label}.`);
      }
    } else {
      this._history(weapon, `${unit.name || 'Its holder'} struck down ${label}.`);
    }
  }

  _updateDrops() {
    if (!this.unitSystem || this.drops.length === 0) return;
    const radius = this.cfg.weapons.pickupRadius;
    for (const drop of this.drops.slice()) {
      let townBest = null;
      let townDist = Infinity;
      let romanBest = null;
      let romanDist = Infinity;
      for (const unit of this.unitSystem.units) {
        if (!unit || unit.dead) continue;
        const dist = Math.hypot((unit.x || 0) - drop.x, (unit.z || 0) - drop.z);
        if (dist > radius) continue;
        if (unit.team === 'town') {
          if (dist < townDist) { townDist = dist; townBest = unit; }
        } else if (unit.isRoman || unit.team === 'roman') {
          if (dist < romanDist) { romanDist = dist; romanBest = unit; }
        }
      }
      if (!townBest && !romanBest) continue;
      const weapon = this.weapons.find((w) => w.id === drop.weaponId);
      if (!weapon) {
        this.drops = this.drops.filter((d) => d.id !== drop.id);
        continue;
      }
      if (townBest && townDist <= romanDist) this._collectByTown(drop, weapon, townBest);
      else if (romanBest) this._collectByRoman(drop, weapon, romanBest);
    }
  }

  _collectByTown(drop, weapon, collector) {
    this.drops = this.drops.filter((d) => d.id !== drop.id);
    this.gameStats.weaponsCollectedByTown += 1;
    weapon.side = 'town';
    const canCarry = Boolean(collector.soldierType) && !collector.inTraining &&
      (collector.weaponId === null || collector.weaponId === undefined) && !this.weaponFor(collector);
    if (canCarry) {
      collector.weaponId = weapon.id;
      weapon.heldBy = collector.id;
      weapon.stored = false;
      weapon.holders.push({ id: collector.id, name: collector.name || '' });
      this._history(weapon, `${collector.name || 'A soldier'} collected this weapon and now carries it.`);
    } else {
      weapon.heldBy = null;
      weapon.stored = true;
      this.gameStats.townWeaponsStored += 1;
      this._history(weapon, `${collector.name || 'A townsperson'} collected this weapon for the town store.`);
    }
    this.cb.notify?.(`${collector.name || 'A townsperson'} collected a dropped weapon.`, 'info');
  }

  _collectByRoman(drop, weapon, collector) {
    this.drops = this.drops.filter((d) => d.id !== drop.id);
    this.gameStats.romansLooted += 1;
    weapon.side = 'roman';
    weapon.stored = false;
    weapon.heldBy = collector.id;
    const lootCfg = this.cfg.weapons;
    this.romanLootBonus = Math.min(lootCfg.maxLootStrengthBonus, this.romanLootBonus + lootCfg.lootStrengthPerWeapon);
    const advanceSeconds = lootCfg.lootWaveAdvanceDays * this._dayLength();
    if (this.combat && finite(this.combat.nextWaveTime)) {
      const now = this.combat._now ? this.combat._now() : (this.town?.time || 0);
      this.combat.nextWaveTime = Math.max(now, this.combat.nextWaveTime - advanceSeconds);
    }
    this._history(weapon, `${collector.name || 'A Roman soldier'} looted this weapon. The Romans grow stronger and their next wave comes sooner.`);
    this.cb.notify?.('Romans looted a dropped weapon! They grow stronger and their next wave comes sooner.', 'error');
  }

  // ---------- Kills, deaths and the memorial ----------

  onRomanKilled(unit) {
    if (!unit) return;
    this.gameStats.romansKilled += 1;
    const general = Boolean(unit.isGeneral || unit.romanType === 'general');
    if (general) {
      this.gameStats.romanGeneralsKilled += 1;
      this.addMilestone('generalDefeated');
    }
    if (unit.isRomanLeader || general) this.gameStats.romanLeadersKilled += 1;
  }

  onRomanGeneralDefeated() {
    this.addMilestone('generalDefeated');
  }

  onCampDestroyed(camp) {
    if (!camp) return;
    this.gameStats.campsDestroyed += 1;
    this.addMilestone('firstCampDestroyed');
  }

  onWaveSurvived(stats) {
    if (!stats || !(stats.spawned > 0)) return;
    this.gameStats.wavesSurvived += 1;
    if ((stats.defeated || 0) > 0) this.gameStats.battlesWon += 1;
  }

  onTownUnitKilled(unit, causeMessage = null) {
    if (!unit) return;
    if (unit.soldierType) {
      const weapon = this.weaponFor(unit);
      const type = this.town?.soldiersCfg?.types?.[unit.soldierType];
      this.gameStats.soldiersLost += 1;
      this.memorial.push({
        id: unit.id,
        name: unit.name || 'A soldier',
        typeId: unit.soldierType,
        typeLabel: type ? type.label : unit.soldierType,
        day: this._day(),
        kills: nonNegative(unit.kills),
        battles: nonNegative(unit.battles),
        xp: nonNegative(unit.xp),
        strength: nonNegative(unit.strength),
        leadersSlain: nonNegative(unit.leadersSlain),
        damageBlocked: nonNegative(unit.damageBlocked),
        champion: Boolean(unit.champion),
        weaponName: weapon ? weapon.name : '',
        cause: typeof causeMessage === 'string' ? causeMessage : '',
      });
      const limit = Math.max(1, this.cfg.chronicles.peakMemorial);
      if (this.memorial.length > limit) this.memorial.splice(0, this.memorial.length - limit);
      this.dropWeapon(unit, unit.x, unit.z, 'fell in battle');
    } else {
      this.gameStats.civiliansLost += 1;
    }
  }

  // ---------- Scores, Top 20 and Champions ----------

  _activeSoldiers() {
    if (!this.unitSystem) return [];
    return this.unitSystem.units.filter((u) =>
      u && u.team === 'town' && u.soldierType && !u.dead && !u.inTraining);
  }

  _rawStats(unit) {
    return {
      kills: nonNegative(unit.kills),
      battles: nonNegative(unit.battles),
      xp: nonNegative(unit.xp),
      strength: nonNegative(unit.strength),
      health: nonNegative(unit.maxHealth),
      leadersSlain: nonNegative(unit.leadersSlain),
      damageBlocked: nonNegative(unit.damageBlocked),
    };
  }

  _entryFor(unit, best) {
    const raw = this._rawStats(unit);
    const scores = {};
    let sum = 0;
    for (const key of STAT_KEYS) {
      const bestValue = best[key] || 0;
      const score = bestValue > 0 ? Math.round((raw[key] / bestValue) * 100) : 0;
      scores[key] = Math.max(0, Math.min(100, score));
      sum += scores[key];
    }
    const type = this.town?.soldiersCfg?.types?.[unit.soldierType];
    const weapon = this.weaponFor(unit);
    return {
      unit,
      id: unit.id,
      name: unit.name || 'A soldier',
      typeId: unit.soldierType,
      typeLabel: type ? type.label : unit.soldierType,
      role: type ? type.role : '',
      champion: Boolean(unit.champion),
      weaponName: weapon ? weapon.name : '',
      raw,
      scores,
      average: Math.round(sum / STAT_KEYS.length),
    };
  }

  _entries() {
    const soldiers = this._activeSoldiers();
    const best = {};
    for (const key of STAT_KEYS) best[key] = 0;
    for (const unit of soldiers) {
      const raw = this._rawStats(unit);
      for (const key of STAT_KEYS) best[key] = Math.max(best[key], raw[key]);
    }
    const entries = soldiers.map((unit) => this._entryFor(unit, best));
    entries.sort((a, b) => (b.average - a.average) || (b.raw.xp - a.raw.xp) || (b.raw.kills - a.raw.kills) || (a.id - b.id));
    return entries;
  }

  getTop20() {
    return this._entries()
      .filter((entry) => !entry.champion)
      .slice(0, Math.max(0, this.cfg.topLimit))
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
  }

  getChampions() {
    return this._entries()
      .filter((entry) => entry.champion)
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
  }

  getSoldierStats(unit) {
    if (!unit) return null;
    const entries = this._entries();
    const found = entries.find((entry) => entry.unit === unit || entry.id === unit.id);
    if (found) return found;
    const best = {};
    for (const key of STAT_KEYS) best[key] = 0;
    return this._entryFor(unit, best);
  }

  makeChampion(unit) {
    if (!unit || unit.team !== 'town' || !unit.soldierType || unit.dead) {
      return { ok: false, reason: 'Choose a living soldier to make a Champion.' };
    }
    if (unit.champion) return { ok: true, already: true, entry: this.getSoldierStats(unit) };
    const ch = this.cfg.champion;
    unit.champion = true;
    unit.growthHealth = nonNegative(unit.growthHealth) + Math.max(0, unit.maxHealth) * (ch.healthMult - 1);
    unit.maxHealth = Math.round(Math.max(1, unit.maxHealth) * ch.healthMult);
    unit.health = unit.maxHealth;
    this.gameStats.championsPicked += 1;
    const weapon = this.weaponFor(unit);
    if (weapon) this._history(weapon, `${unit.name || 'Its holder'} was made a Champion.`);
    this.cb.notify?.(`${unit.name || 'The soldier'} is now a Champion!`, 'info');
    return { ok: true, entry: this.getSoldierStats(unit) };
  }

  grantExperience(unit) {
    if (!unit || unit.team !== 'town' || !unit.soldierType || unit.dead) {
      return { ok: false, reason: 'Select a soldier first, or train one.' };
    }
    const t = this.cfg.test;
    unit.xp = nonNegative(unit.xp) + t.grantXp;
    unit.strength = Math.min(this.cfg.growth.maxStrength, nonNegative(unit.strength) + t.grantStrength);
    const type = this.town?.soldiersCfg?.types?.[unit.soldierType];
    if (type) {
      const mult = unit.champion ? this.cfg.champion.healthMult : 1;
      const base = type.health * mult;
      const extraCap = base * this.cfg.growth.healthBonusFraction;
      const add = Math.min(t.grantHealth, Math.max(0, extraCap - nonNegative(unit.growthHealth)));
      if (add > 0) {
        unit.growthHealth = nonNegative(unit.growthHealth) + add;
        unit.maxHealth = Math.round(base + unit.growthHealth);
        unit.health = Math.min(unit.maxHealth, nonNegative(unit.health) + add);
      }
    }
    const weapon = this.weaponFor(unit) || this.equipWeapon(unit, unit.soldierType);
    if (weapon) this._history(weapon, `${unit.name || 'The soldier'} gained test experience.`);
    return { ok: true, unit, xp: unit.xp, strength: unit.strength, maxHealth: unit.maxHealth };
  }

  // ---------- Reports and Chronicles ----------

  buildReport() {
    const entries = this._entries();
    const weapons = this.weapons
      .slice()
      .sort((a, b) => (b.kills - a.kills) || (b.battles - a.battles) || (a.id - b.id))
      .slice(0, Math.max(0, this.cfg.chronicles.weaponsListed))
      .map((w) => ({
        id: w.id, name: w.name, kind: w.kind, kills: w.kills, battles: w.battles,
        leadersSlain: w.leadersSlain, side: w.side, holder: w.heldBy,
      }));
    return {
      gameId: this.gameId,
      day: this._day(),
      time: this.town?.time || 0,
      hallTier: this.town?.maxTier || 1,
      wave: this.combat?.wave || 0,
      stats: { ...this.gameStats },
      milestones: this.milestones.map((m) => ({ ...m })),
      memorial: this.memorial.map((m) => ({ ...m })),
      topSoldiers: entries.slice(0, Math.max(0, this.cfg.chronicles.topSoldiers)).map((e) => ({
        name: e.name, typeLabel: e.typeLabel, average: e.average, champion: e.champion,
        kills: e.raw.kills, battles: e.raw.battles, xp: Math.floor(e.raw.xp),
        leadersSlain: e.raw.leadersSlain, damageBlocked: Math.round(e.raw.damageBlocked),
        weaponName: e.weaponName,
      })),
      champions: entries.filter((e) => e.champion).map((e) => ({
        name: e.name, typeLabel: e.typeLabel, average: e.average, kills: e.raw.kills,
        weaponName: e.weaponName,
      })),
      weapons,
      romanLootBonus: this.romanLootBonus,
    };
  }

  chroniclesKey() {
    return this.cfg.chronicles.key;
  }

  readChronicles() {
    try {
      if (typeof localStorage === 'undefined') return this._memoryChronicles.slice();
      const raw = localStorage.getItem(this.chroniclesKey());
      if (!raw) return this._memoryChronicles.slice();
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return this._memoryChronicles.slice();
      return list.filter((entry) => plainObject(entry));
    } catch {
      return this._memoryChronicles.slice();
    }
  }

  writeChronicles(list) {
    const trimmed = list.slice(0, Math.max(1, this.cfg.chronicles.maxEntries));
    this._memoryChronicles = trimmed.slice();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.chroniclesKey(), JSON.stringify(trimmed));
      }
    } catch {
      // The in-memory copy still keeps the record for this session.
    }
  }

  getChronicles() {
    return this.readChronicles();
  }

  archiveGame(reason) {
    if (this.archived && this.lastArchived) return this.lastArchived;
    const report = this.buildReport();
    const entry = {
      id: `${this.gameId}-${Date.now()}`,
      gameId: this.gameId,
      endedAt: Date.now(),
      day: report.day,
      endedDay: report.day,
      hallTier: report.hallTier,
      wave: report.wave,
      reason: typeof reason === 'string' ? reason : 'The town has fallen.',
      stats: report.stats,
      milestones: report.milestones,
      memorial: report.memorial,
      topSoldiers: report.topSoldiers,
      champions: report.champions,
      weapons: report.weapons,
    };
    const list = this.readChronicles();
    if (!list.some((item) => item.id === entry.id)) list.unshift(entry);
    this.writeChronicles(list);
    this.archived = true;
    this.lastArchived = entry;
    return entry;
  }

  // ---------- Save, load and validation ----------

  captureState() {
    return {
      weapons: this.weapons.map(copyWeapon),
      drops: this.drops.map((d) => ({ ...d })),
      nextWeaponId: this.nextWeaponId,
      nextDropId: this.nextDropId,
      gameId: this.gameId,
      gameStats: { ...this.gameStats },
      milestones: this.milestones.map((m) => ({ ...m })),
      memorial: this.memorial.map(copyEntry),
      romanLootBonus: this.romanLootBonus,
      prevSeason: this.prevSeason,
      archived: this.archived,
    };
  }

  restoreLegacy() {
    this.resetNewGame();
  }

  applyState(state) {
    if (!plainObject(state)) {
      this.restoreLegacy();
      return;
    }
    const defaults = this._emptyStats();
    this.gameStats = { ...defaults };
    if (plainObject(state.gameStats)) {
      for (const key of Object.keys(defaults)) {
        this.gameStats[key] = nonNegative(state.gameStats[key], 0);
      }
    }
    this.weapons = Array.isArray(state.weapons)
      ? state.weapons.filter(plainObject).filter((w) => finite(w.id) && w.id > 0).map((w) => {
        const weapon = copyWeapon(w);
        weapon.history = weapon.history.slice(-Math.max(1, this.cfg.weapons.historyLimit));
        return weapon;
      })
      : [];
    const weaponIds = new Set(this.weapons.map((w) => w.id));
    this.nextWeaponId = Math.max(
      finite(state.nextWeaponId) ? Math.ceil(state.nextWeaponId) : 1,
      this.weapons.reduce((max, w) => Math.max(max, w.id + 1), 1),
    );
    this.drops = Array.isArray(state.drops)
      ? state.drops.filter((d) => plainObject(d) && finite(d.x) && finite(d.z) && weaponIds.has(d.weaponId)).map((d) => ({
        id: finite(d.id) ? d.id : 0,
        weaponId: d.weaponId,
        x: d.x,
        z: d.z,
        droppedBy: typeof d.droppedBy === 'string' ? d.droppedBy : '',
        droppedBySide: d.droppedBySide === 'roman' ? 'roman' : 'town',
        reason: typeof d.reason === 'string' ? d.reason : '',
        day: finite(d.day) ? Math.max(1, Math.floor(d.day)) : 1,
      }))
      : [];
    this.nextDropId = Math.max(
      finite(state.nextDropId) ? Math.ceil(state.nextDropId) : 1,
      this.drops.reduce((max, d) => Math.max(max, d.id + 1), 1),
    );
    this.milestones = Array.isArray(state.milestones)
      ? state.milestones.filter(plainObject).filter((m) => typeof m.id === 'string' && (this.cfg.milestones || []).some((d) => d.id === m.id)).map((m) => ({
        id: m.id,
        label: (this.cfg.milestones.find((d) => d.id === m.id) || {}).label || m.id,
        day: finite(m.day) ? Math.max(1, Math.floor(m.day)) : 1,
        at: finite(m.at) ? m.at : 0,
      }))
      : [];
    this.memorial = Array.isArray(state.memorial)
      ? state.memorial.filter(plainObject).map(copyEntry).slice(-Math.max(1, this.cfg.chronicles.peakMemorial))
      : [];
    this.romanLootBonus = Math.min(this.cfg.weapons.maxLootStrengthBonus, nonNegative(state.romanLootBonus));
    this.gameId = typeof state.gameId === 'string' && state.gameId ? state.gameId : (this.gameId || `g-${Date.now().toString(36)}`);
    this.prevSeason = typeof state.prevSeason === 'string'
      ? state.prevSeason
      : (this.weather?.seasonId ? this.weather.seasonId() : null);
    this.archived = Boolean(state.archived);
    this.lastArchived = null;
  }
}

export function validateRecordsState(state, settings) {
  if (state === undefined || state === null) return null;
  if (!plainObject(state)) return 'records are not valid';
  const cfg = settings.records;
  for (const key of ['weapons', 'drops', 'milestones', 'memorial']) {
    if (state[key] !== undefined && !Array.isArray(state[key])) return `records ${key} are not valid`;
  }
  if (state.nextWeaponId !== undefined && (!finite(state.nextWeaponId) || state.nextWeaponId < 1)) return 'weapon counter is not valid';
  if (state.nextDropId !== undefined && (!finite(state.nextDropId) || state.nextDropId < 1)) return 'drop counter is not valid';
  if (state.romanLootBonus !== undefined && (!finite(state.romanLootBonus) || state.romanLootBonus < 0)) return 'Roman loot bonus is not valid';
  if (state.gameId !== undefined && (typeof state.gameId !== 'string' || state.gameId.length > 80)) return 'record game id is not valid';
  if (plainObject(state.gameStats)) {
    for (const value of Object.values(state.gameStats)) {
      if (!finite(value) || value < 0) return 'record stats are not valid';
    }
  } else if (state.gameStats !== undefined) {
    return 'record stats are not valid';
  }
  if (Array.isArray(state.weapons)) {
    for (const w of state.weapons) {
      if (!plainObject(w) || !finite(w.id) || w.id < 1 || typeof w.name !== 'string') return 'weapon record is not valid';
      if (w.history !== undefined && !Array.isArray(w.history)) return 'weapon history is not valid';
    }
  }
  if (Array.isArray(state.drops)) {
    for (const d of state.drops) {
      if (!plainObject(d) || !finite(d.x) || !finite(d.z) || !finite(d.weaponId)) return 'dropped weapon is not valid';
    }
  }
  if (Array.isArray(state.memorial)) {
    for (const m of state.memorial) {
      if (!plainObject(m) || typeof m.name !== 'string') return 'memorial record is not valid';
    }
  }
  if (Array.isArray(state.milestones)) {
    const ids = new Set((cfg.milestones || []).map((m) => m.id));
    for (const m of state.milestones) {
      if (!plainObject(m) || typeof m.id !== 'string' || !ids.has(m.id)) return 'milestone record is not valid';
    }
  }
  return null;
}
