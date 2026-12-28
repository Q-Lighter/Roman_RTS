function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// Update 8: shortages, their timers, firewood use, repair materials and the spirit record.
// Full morale comes in Update 9, so spirit is recorded here with a log of what changed it.
export class ShortageSystem {
  constructor({ settings, notify, onMajorEvent }) {
    this.settings = settings;
    this.s = settings.shortages;
    this.cb = {
      notify: notify || (() => {}),
      onMajorEvent: onMajorEvent || (() => {}),
    };
    this.town = null;
    this.combat = null;
    this.unitSystem = null;
    this.weather = null;
    this.resetState();
  }

  attach({ town, combat, unitSystem, weather }) {
    this.town = town;
    this.combat = combat;
    this.unitSystem = unitSystem;
    this.weather = weather;
  }

  // ---------- State ----------

  resetState() {
    const s = this.s;
    this.spirit = s.spiritStart;
    this.spiritLog = [];
    this.spiritAccum = new Map();
    this.foodDays = 0;
    this.waterDays = 0;
    this.coldDays = 0;
    this.foodDeathTimer = 0;
    this.waterDeathTimer = 0;
    this.shortFood = false;
    this.shortWater = false;
    this.shortFirewood = false;
    this.shortWood = false;
    this.shortStone = false;
    this.shortMetal = false;
    this.shortJobs = false;
    this.crowding = false;
    this.foodSlowed = false;
    this.waterSlowed = false;
    this.illnessActive = false;
    this.warned = {};
    this.firewoodPerDay = 0;
    if (this.unitSystem) {
      for (const unit of this.unitSystem.units) {
        unit.ill = false;
        unit.illDays = 0;
      }
    }
  }

  restoreLegacy() {
    this.resetState();
  }

  captureState() {
    return {
      spirit: this.spirit,
      spiritLog: this.spiritLog.slice(-40).map((e) => ({ ...e })),
      foodDays: this.foodDays,
      waterDays: this.waterDays,
      coldDays: this.coldDays,
      foodDeathTimer: this.foodDeathTimer,
      waterDeathTimer: this.waterDeathTimer,
      shortFood: this.shortFood,
      shortWater: this.shortWater,
      shortFirewood: this.shortFirewood,
      crowded: this.crowding,
      foodSlowed: this.foodSlowed,
      waterSlowed: this.waterSlowed,
      warned: { ...this.warned },
      ill: this._townUnits().filter((u) => u.ill).map((u) => u.id),
    };
  }

  applyState(state) {
    this.resetState();
    if (!state || typeof state !== 'object') return;
    const s = this.s;
    this.spirit = finite(state.spirit) ? Math.max(s.spiritMin, Math.min(s.spiritMax, state.spirit)) : s.spiritStart;
    if (Array.isArray(state.spiritLog)) {
      this.spiritLog = state.spiritLog
        .filter((e) => e && typeof e.source === 'string' && finite(e.delta))
        .slice(-s.logLimit)
        .map((e) => ({ source: e.source, delta: e.delta, at: finite(e.at) ? e.at : 0 }));
    }
    for (const key of ['foodDays', 'waterDays', 'coldDays', 'foodDeathTimer', 'waterDeathTimer']) {
      if (finite(state[key]) && state[key] >= 0) this[key] = state[key];
    }
    for (const key of ['shortFood', 'shortWater', 'shortFirewood', 'crowded', 'foodSlowed', 'waterSlowed']) {
      if (typeof state[key] === 'boolean') this[key] = state[key];
    }
    this.crowding = Boolean(state.crowded);
    this.illnessActive = this.shortFirewood;
    if (state.warned && typeof state.warned === 'object') {
      for (const [key, value] of Object.entries(state.warned)) {
        if (value === true) this.warned[key] = true;
      }
    }
    const ill = new Set(Array.isArray(state.ill) ? state.ill.filter((id) => Number.isInteger(id)) : []);
    if (this.unitSystem) {
      for (const unit of this.unitSystem.units) {
        unit.ill = ill.has(unit.id);
        unit.illDays = 0;
      }
    }
  }

  // ---------- Work speed and repair materials (used by Town) ----------

  workMult(jobId = null) {
    const s = this.s;
    let mult = 1;
    if (this.foodSlowed) mult *= s.food.workMult;
    if (this.waterSlowed) mult *= s.water.workMult;
    // Food and water work never drops below the minimum speed, so the town can recover.
    if (jobId && s.foodJobIds.includes(jobId)) mult = Math.max(s.minFoodWaterSpeed, mult);
    return mult;
  }

  repairMaterial(type) {
    return this.s.materials.stoneTypes.includes(type) ? 'stone' : 'wood';
  }

  canRepair(type) {
    if (!this.town) return true;
    const mat = this.repairMaterial(type);
    return (this.town.resources[mat] || 0) > 1e-6;
  }

  // Pays for repairing up to `hp` health. Returns the share (0 to 1) the store can pay for.
  consumeRepair(type, hp) {
    if (!this.town || hp <= 0) return 1;
    const mat = this.repairMaterial(type);
    const cost = (this.s.materials.repairCostPerHp[mat] || 0) * hp;
    if (cost <= 0) return 1;
    const have = this.town.resources[mat] || 0;
    if (have <= 1e-6) return 0;
    const pay = Math.min(have, cost);
    this.town.resources[mat] = have - pay;
    return pay / cost;
  }

  // ---------- Helpers ----------

  _townUnits() {
    if (!this.unitSystem) return [];
    return this.unitSystem.units.filter((u) => u.team === 'town' && !u.dead);
  }

  _warn(key, message, tone = 'info') {
    if (this.warned[key]) return;
    this.warned[key] = true;
    this.cb.notify?.(message, tone);
  }

  _spirit(source, delta) {
    if (!finite(delta) || delta === 0) return;
    this.spirit = Math.max(this.s.spiritMin, Math.min(this.s.spiritMax, this.spirit + delta));
    const acc = (this.spiritAccum.get(source) || 0) + delta;
    if (Math.abs(acc) >= 1) {
      this.spiritAccum.set(source, 0);
      this.spiritLog.push({
        source,
        delta: Math.round(acc * 10) / 10,
        at: this.town ? this.town.time : 0,
      });
      if (this.spiritLog.length > this.s.logLimit) {
        this.spiritLog.splice(0, this.spiritLog.length - this.s.logLimit);
      }
    } else {
      this.spiritAccum.set(source, acc);
    }
  }

  _kill(unit, causeText) {
    if (!unit || unit.dead) return;
    const name = unit.name || 'A townsperson';
    const message = `${name} ${causeText}`;
    if (this.combat && this.combat._killUnit) {
      this.combat._killUnit(unit, message);
    } else {
      this.cb.notify?.(message, 'error');
    }
    this.cb.onMajorEvent?.('shortageDeath');
  }

  _killOne(causeText) {
    const pool = this._townUnits().filter((u) => !u.isKing);
    if (pool.length === 0) return;
    const free = pool.filter((u) => u.employer === null && !u.soldierType);
    const pick = free.length > 0 ? free : pool;
    const unit = pick[Math.floor(Math.random() * pick.length)];
    this._kill(unit, causeText);
  }

  _drainHealth(amount, causeText) {
    if (!(amount > 0)) return;
    for (const unit of this._townUnits()) {
      if (unit.isKing || unit.health <= 1) continue;
      unit.health -= amount;
      if (unit.health <= 1) this._kill(unit, causeText);
    }
  }

  _daysText(seconds, dayLength) {
    const days = seconds / dayLength;
    if (days < 1) return `${Math.max(0, Math.round(days * 24))}h`;
    return `${days.toFixed(1)} days`;
  }

  _illness(dt, perDay, cold, people) {
    const f = this.s.firewood;
    const day = this.town.t.dayLengthSeconds;
    this.illnessActive = cold;
    for (const unit of this._townUnits()) {
      if (unit.isKing) continue;
      if (unit.ill) {
        if (cold) {
          unit.illDays = 0;
          unit.health -= f.illnessHealthPerDay * perDay;
          if (unit.health <= 1) this._kill(unit, f.death);
        } else {
          unit.illDays = (unit.illDays || 0) + dt;
          if (unit.illDays >= f.illRecoverDays * day) {
            unit.ill = false;
            unit.illDays = 0;
          }
        }
      } else if (cold && people > 0) {
        const chance = 1 - Math.exp(-f.illnessChancePerDay * perDay);
        if (Math.random() < chance) {
          unit.ill = true;
          unit.illDays = 0;
          this.cb.notify?.(`${unit.name || 'A townsperson'} ${f.illness}`, 'error');
        }
      }
    }
  }

  // ---------- Frame update (called from Town.update) ----------

  update(dt) {
    const town = this.town;
    if (!town || dt <= 0) return;
    const s = this.s;
    const day = town.t.dayLengthSeconds;
    const perDay = dt / day;
    const now = town.time;
    const wea = this.weather;
    const season = wea ? wea.seasonId() : 'spring';
    const people = town._peopleCount();
    const housing = town._housing();
    const foodUse = town._foodUsePerDay();
    const waterUse = town._waterUsePerDay();

    // --- Firewood: wood burned for warmth in winter ---
    let fuelPerDay = 0;
    if (season === 'winter' && people > 0) {
      fuelPerDay = people * s.firewood.woodPerPersonPerDay * (wea ? wea.firewoodUseMult() : 1) * (town.houseFirewoodMult?.() ?? 1);
    }
    this.firewoodPerDay = fuelPerDay;
    let fuelShort = false;
    if (fuelPerDay > 0) {
      const need = fuelPerDay * perDay;
      const wood = town.resources.wood;
      if (wood >= need) {
        town.resources.wood = wood - need;
      } else {
        town.resources.wood = 0;
        fuelShort = true;
      }
      if (!fuelShort) {
        if (town.resources.wood < fuelPerDay * s.firewood.warnDays) this._warn('firewood', s.firewood.warning);
        else if (town.resources.wood >= fuelPerDay * s.firewood.warnDays * 1.3) this.warned.firewood = false;
      }
    } else if (this.warned.firewood) {
      this.warned.firewood = false;
    }

    // --- Food ---
    const foodShort = town.resources.food <= 1e-6;
    if (foodShort) {
      if (!this.shortFood) {
        this.shortFood = true;
        this._spirit('food', s.food.spiritOnStart);
        this.cb.notify?.(s.food.start, 'error');
        this.cb.onMajorEvent?.('shortage:food');
      }
      this.foodDays += dt;
      this._spirit('food', s.food.spiritPerDay * perDay);
      if (!this.foodSlowed && this.foodDays >= s.food.workSlowAfterDays * day) {
        this.foodSlowed = true;
        this.cb.notify?.(s.food.slow, 'error');
      }
      if (this.foodDays >= s.food.deathsAfterDays * day) {
        this.foodDeathTimer += dt;
        const every = s.food.deathEveryDays * day;
        if (this.foodDeathTimer >= every) {
          this.foodDeathTimer -= every;
          this._killOne(s.food.death);
        }
      }
    } else {
      if (this.shortFood) {
        this.shortFood = false;
        this.cb.notify?.(s.food.recovered, 'info');
        this.warned.food = false;
      }
      this.foodDays = 0;
      this.foodSlowed = false;
      this.foodDeathTimer = 0;
      if (town.resources.food < foodUse * s.food.warnDays) this._warn('food', s.food.warning);
      else if (town.resources.food >= foodUse * s.food.warnDays * 1.3) this.warned.food = false;
    }

    // --- Water ---
    const waterShort = town.resources.water <= 1e-6;
    if (waterShort) {
      if (!this.shortWater) {
        this.shortWater = true;
        this._spirit('water', s.water.spiritOnStart);
        this.cb.notify?.(s.water.start, 'error');
        this.cb.onMajorEvent?.('shortage:water');
      }
      this.waterDays += dt;
      this._spirit('water', s.water.spiritPerDay * perDay);
      if (!this.waterSlowed && this.waterDays >= s.water.workSlowAfterDays * day) {
        this.waterSlowed = true;
        this.cb.notify?.(s.water.slow, 'error');
      }
      if (this.waterDays >= s.water.healthDropAfterDays * day) {
        this._drainHealth(s.water.healthPerDay * perDay, s.water.death);
      }
      if (this.waterDays >= s.water.deathsAfterDays * day) {
        this.waterDeathTimer += dt;
        const every = s.water.deathEveryDays * day;
        if (this.waterDeathTimer >= every) {
          this.waterDeathTimer -= every;
          this._killOne(s.water.death);
        }
      }
    } else {
      if (this.shortWater) {
        this.shortWater = false;
        this.cb.notify?.(s.water.recovered, 'info');
        this.warned.water = false;
      }
      this.waterDays = 0;
      this.waterSlowed = false;
      this.waterDeathTimer = 0;
      if (town.resources.water < waterUse * s.water.warnDays) this._warn('water', s.water.warning);
      else if (town.resources.water >= waterUse * s.water.warnDays * 1.3) this.warned.water = false;
    }

    // --- Winter firewood shortage: cold, illness and slower healing ---
    const coldShort = fuelPerDay > 0 && fuelShort;
    if (coldShort) {
      if (!this.shortFirewood) {
        this.shortFirewood = true;
        this._spirit('cold', s.firewood.spiritOnStart);
        this.cb.notify?.(s.firewood.start, 'error');
        this.cb.onMajorEvent?.('shortage:firewood');
      }
      this.coldDays += dt;
      this._spirit('cold', s.firewood.spiritPerDay * perDay);
      // Wounded people heal slower in the cold.
      for (const unit of this._townUnits()) {
        if (unit.wounded && unit.recoverAt > now) {
          unit.recoverAt += dt * (1 / s.firewood.healSlowMult - 1);
        }
      }
      if (this.coldDays >= s.firewood.illnessAfterDays * day) {
        this._illness(dt, perDay, true, people);
      }
    } else {
      if (this.shortFirewood) {
        this.shortFirewood = false;
        this.cb.notify?.(s.firewood.recovered, 'info');
        this.warned.firewood = false;
      }
      this.coldDays = 0;
      // Warm again: people who fell ill in the cold recover after a while.
      this._illness(dt, perDay, false, people);
    }

    // --- Wood, stone and metal: jobs, repairs and new gear stop when they run out ---
    const mat = s.materials;
    const woodNow = town.resources.wood;
    const stoneNow = town.resources.stone;
    const stoneReveal = town.t.resources?.stone?.revealTier ?? 2;
    const metalReveal = town.t.resources?.copper?.revealTier ?? 3;
    const stoneRelevant = town.maxTier >= stoneReveal || stoneNow > 1e-6;
    const metalRelevant = town.maxTier >= metalReveal;
    this.shortWood = woodNow <= 1e-6;
    this.shortStone = stoneRelevant && stoneNow <= 1e-6;
    this.shortMetal = metalRelevant &&
      (town.resources.copper || 0) + (town.resources.tin || 0) + (town.resources.bronze || 0) <= 1e-6;
    if (this.shortWood) this._warn('hardWood', mat.shortages.wood, 'error');
    else {
      this.warned.hardWood = false;
      if (woodNow < mat.woodWarnLevel) this._warn('wood', mat.warnings.wood, 'error');
      else if (woodNow >= mat.woodWarnLevel * 1.3) this.warned.wood = false;
    }
    if (!stoneRelevant) {
      this.warned.hardStone = false;
      this.warned.stone = false;
    } else if (this.shortStone) this._warn('hardStone', mat.shortages.stone, 'error');
    else {
      this.warned.hardStone = false;
      if (stoneNow < mat.stoneWarnLevel) this._warn('stone', mat.warnings.stone, 'error');
      else if (stoneNow >= mat.stoneWarnLevel * 1.3) this.warned.stone = false;
    }
    if (this.shortMetal) this._warn('metal', mat.shortages.metal, 'info');
    else this.warned.metal = false;

    // --- Housing: no newcomers when full, crowding lowers spirit ---
    // Both start once the first house stands; a new tribe has no homes yet.
    const hasHomes = housing.beds > 0;
    if (hasHomes && people > 0 && housing.spare <= 0) this._warn('housing', s.housing.warning);
    else if (housing.spare > 0 || !hasHomes) this.warned.housing = false;
    if (hasHomes && housing.homeless > 0) {
      if (!this.crowding) {
        this.crowding = true;
        this._spirit('crowding', s.housing.spiritOnCrowding);
        this.cb.notify?.(s.housing.start, 'error');
        this.cb.onMajorEvent?.('shortage:housing');
      }
      this._spirit('crowding', s.housing.spiritPerHomelessPerDay * housing.homeless * perDay);
    } else {
      this.crowding = false;
    }

    // --- People: jobs go unfilled when nobody is free ---
    let openJobs = false;
    for (const b of town.buildings) {
      const def = town.types[b.type];
      if (!def || def.maxWorkers <= 0) continue;
      if (!(b.completed || (def.selfBuild && b.type === 'townHall'))) continue;
      if (b.workers.length < def.maxWorkers) {
        openJobs = true;
        break;
      }
    }
    this.shortJobs = openJobs && town.freeCivilians() === 0 && people > 1;
    if (this.shortJobs) this._warn('jobs', s.jobs.warning);
    else if (!openJobs || town.freeCivilians() > 0) this.warned.jobs = false;

    // --- Spirit: slowly recovers when food, water, warmth and space are fine (no crowding) ---
    const calm = !foodShort && !waterShort && !coldShort && !this.crowding;
    if (calm) this._spirit('recovery', s.spiritRecoverPerDay * perDay);
  }

  // ---------- Read-only summary for the HUD ----------

  getSummary() {
    const day = this.town ? this.town.t.dayLengthSeconds : 300;
    const items = [];
    const add = (key, level, text) => items.push({ key, level, text });
    if (this.shortFood) add('food', 'shortage', `Food shortage ${this._daysText(this.foodDays, day)}`);
    else if (this.warned.food) add('food', 'warning', 'Food low');
    if (this.shortWater) add('water', 'shortage', `Water shortage ${this._daysText(this.waterDays, day)}`);
    else if (this.warned.water) add('water', 'warning', 'Water low');
    if (this.shortFirewood) add('firewood', 'shortage', `No firewood (cold ${this._daysText(this.coldDays, day)})`);
    else if (this.warned.firewood) add('firewood', 'warning', 'Firewood low');
    if (this.shortWood) add('wood', 'shortage', 'No wood');
    else if (this.warned.wood) add('wood', 'warning', 'Wood low');
    if (this.shortStone) add('stone', 'shortage', 'No stone');
    else if (this.warned.stone) add('stone', 'warning', 'Stone low');
    if (this.shortMetal) add('metal', 'shortage', 'No bronze or ore');
    if (this.crowding) add('housing', 'shortage', 'Crowding');
    else if (this.warned.housing) add('housing', 'warning', 'Housing full');
    if (this.shortJobs) add('jobs', 'warning', 'Jobs unfilled');
    if (this.illnessActive) add('illness', 'shortage', 'Illness');
    const level = items.some((i) => i.level === 'shortage') ? 'shortage' : items.length > 0 ? 'warning' : 'ok';
    return {
      spirit: Math.round(this.spirit),
      spiritLog: this.spiritLog.length,
      items,
      text: items.length > 0 ? items.map((i) => i.text).join(' · ') : 'No shortages',
      level,
      firewoodPerDay: this.firewoodPerDay,
      workMult: this.workMult(null),
    };
  }

  getSpiritEffects() {
    return this.spiritLog.map((e) => ({ ...e }));
  }

  debugState() {
    return {
      spirit: this.spirit,
      spiritLog: this.spiritLog.slice(-12).map((e) => ({ ...e })),
      foodDays: this.foodDays,
      waterDays: this.waterDays,
      coldDays: this.coldDays,
      shortFood: this.shortFood,
      shortWater: this.shortWater,
      shortFirewood: this.shortFirewood,
      shortWood: this.shortWood,
      shortStone: this.shortStone,
      shortMetal: this.shortMetal,
      shortJobs: this.shortJobs,
      crowding: this.crowding,
      foodSlowed: this.foodSlowed,
      waterSlowed: this.waterSlowed,
      illnessActive: this.illnessActive,
      illCount: this._townUnits().filter((u) => u.ill).length,
      warned: { ...this.warned },
      firewoodPerDay: this.firewoodPerDay,
      workMult: this.workMult(null),
      workFoodWaterMult: this.workMult('farm'),
    };
  }
}
