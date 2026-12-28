import { updateConstructionVisual } from './buildings.js';

const TWO_PI = Math.PI * 2;

// The working town: shared stores, jobs, builders, housing, day time and newcomers.
// The King is never a worker. Civilians assigned to a building are not directly controlled.
export class Town {
  constructor(settings, terrain, unitSystem, nav, buildings, callbacks = {}) {
    this.settings = settings;
    this.terrain = terrain;
    this.unitSystem = unitSystem;
    this.nav = nav;
    this.buildings = buildings;
    this.t = settings.town;
    this.types = settings.buildings.types;
    this.researchCfg = settings.research;
    this.soldiersCfg = settings.combat.soldiers;
    this.upgradeCfg = settings.buildings.upgrade || {};
    this.housingCfg = settings.town.housing || { homesByLevel: [4, 5, 6, 8], warmthPerLevel: 0.05, warmthMinMult: 0.65 };
    this.gearCfg = settings.combat.gear || {};
    this.injuryCfg = settings.combat.injuries || {};
    this.horseCfg = settings.combat.horses || {};
    this.horseTimers = { food: 0, water: 0 };
    this.callbacks = callbacks;

    this.time = 0;
    this.resources = { ...this.t.starting };
    this.jobCaps = { ...this.t.baseStorage };
    this.allocations = new Map();
    this.newcomerTimer = 0;
    this.uidCounter = 1;
    this.repairers = [];
    this.raidActive = false;
    // Update 7: Roman camps, set by main once they exist.
    this.camps = null;
    // Update 8: weather and shortages, set by main once they exist.
    this.weather = null;
    this.shortages = null;
    // Update 10: shaping the land - set by main once it exists.
    this.land = null;
    // Update 6: completed research, one active project, and the highest hall tier reached.
    this.research = { completed: {}, activeId: null, remaining: 0 };
    this.maxTier = 1;
    // Direct unit control starts on. A finished town hall turns it off for good.
    this.directControl = true;
  }

  // ---------- Placement and costs ----------

  registerBuilding(building) {
    building.uid = this.uidCounter++;
    building.completed = false;
    building.buildProgress = 0;
    building.builders = 0;
    building.builderCount = 0;
    building.finishedAt = null;
    building.upgradeLevel = 0;
    building.trapCooldown = 0;
    if (building.type === 'townHall') {
      const tier = Number.isInteger(building.tier) ? building.tier : 1;
      building.tier = Math.max(1, Math.min(this.researchCfg.maxTier, tier));
      this.maxTier = Math.max(this.maxTier, building.tier);
    }
    building.maxHealth = this._maxHealthFor(building.type);
    building.health = building.maxHealth;
    building.scoutTraining = null;
    building.burning = false;
    building.burnRemaining = 0;
    building.workers = [];
    building.jobOrder = this.types[building.type].jobs.slice();
    building.jobCounts = {};
    for (const job of building.jobOrder) building.jobCounts[job] = 0;
    updateConstructionVisual(building, this.settings);
    this.buildings.push(building);
    return building;
  }

  _maxHealthFor(type, level = 0) {
    const def = this.types[type];
    const base = def?.health ?? 100;
    let mult = 1;
    if ((type === 'fence' || type === 'gate') && this.hasResearch('fencesGates')) {
      mult *= this.researchCfg.effects.fenceGateHealthMultiplier;
    }
    mult *= 1 + (this.upgradeCfg.healthPerLevel || 0) * level;
    return base * mult;
  }

  _canAfford(cost) {
    for (const [resource, amount] of Object.entries(cost || {})) {
      if ((this.resources[resource] || 0) + 1e-6 < amount) return false;
    }
    return true;
  }

  _spend(cost) {
    for (const [resource, amount] of Object.entries(cost || {})) {
      this.resources[resource] = Math.max(0, this.resources[resource] - amount);
    }
  }

  _costFor(typeId, tier = 1) {
    if (typeId === 'townHall') {
      return this.researchCfg.hallBuildCosts[tier] || this.types.townHall.cost;
    }
    return this.types[typeId].cost;
  }

  // Highest tier up to the old tier that the stores can pay for. Falls back to tier 1.
  hallBuildTier() {
    const max = this.researchCfg.maxTier;
    for (let tier = Math.min(this.maxTier, max); tier >= 1; tier--) {
      if (this._canAfford(this._costFor('townHall', tier))) return tier;
    }
    return 1;
  }

  _researchItem(id) {
    return this.researchCfg.items.find((item) => item.id === id) || null;
  }

  hasResearch(id) {
    return Boolean(this.research.completed[id]);
  }

  _completedHall() {
    return this.buildings.find((b) => b.type === 'townHall' && b.completed) || null;
  }

  _hall() {
    return this.buildings.find((b) => b.type === 'townHall') || null;
  }

  hallTier() {
    const hall = this._completedHall();
    return hall ? (hall.tier || 1) : 0;
  }

  // Why a building type is still locked, or null when it can be built.
  getBuildLock(typeId) {
    const def = this.types[typeId];
    if (!def || typeId === 'townHall') return null;
    const needs = [];
    const testTier = Boolean(def.testTier && this.land?.stoneUnlocked);
    if (this.maxTier < (def.tier || 1) && !testTier) needs.push(`tier ${def.tier}`);
    if (def.research && !testTier && !this.hasResearch(def.research)) {
      const item = this._researchItem(def.research);
      needs.push(item ? item.name : def.research);
    }
    return needs.length ? `Needs ${needs.join(' · ')}` : null;
  }

  // Town rules checked with the grid check: one hall, hall first, unlocks and cost.
  checkBuild(typeId, hallTierOverride = null) {
    const def = this.types[typeId];
    if (!def) return { ok: false, reason: 'Unknown building.' };

    if (def.unique && this.buildings.some((b) => b.type === typeId)) {
      return { ok: false, reason: `Only one ${def.label.toLowerCase()} is allowed.` };
    }
    if (typeId !== 'townHall' && !this.buildings.some((b) => b.type === 'townHall')) {
      return { ok: false, reason: 'Place the town hall first.' };
    }
    const lock = this.getBuildLock(typeId);
    if (lock) return { ok: false, reason: lock };
    const tier = typeId === 'townHall'
      ? (Number.isInteger(hallTierOverride) ? hallTierOverride : this.hallBuildTier())
      : 1;
    const cost = this._costFor(typeId, tier);
    for (const [resource, amount] of Object.entries(cost)) {
      if ((this.resources[resource] || 0) + 1e-6 < amount) {
        return { ok: false, reason: `Not enough ${resource} (need ${amount}).` };
      }
    }
    return {
      ok: true,
      reason: null,
      tier,
      campBlock: (x, z) => this.camps?.blocksBuildAt(x, z) ?? false,
      campBlockReason: 'A Roman camp is in the way.',
      // Update 10: the river and dam/bridge rules checked on the snapped footprint.
      landCheck: (block) => (this.land ? this.land.checkPlacement(typeId, block) : null),
    };
  }

  payCost(typeId, hallTier = null) {
    const tier = typeId === 'townHall'
      ? (Number.isInteger(hallTier) ? hallTier : this.hallBuildTier())
      : 1;
    this._spend(this._costFor(typeId, tier));
  }

  // ---------- Building upgrades (Update 11A): 3 levels for every building but the town hall ----------

  buildingLevel(building) {
    if (!building) return 0;
    const max = this.upgradeCfg.maxLevel || 3;
    return Math.max(0, Math.min(max, Number.isInteger(building.upgradeLevel) ? building.upgradeLevel : 0));
  }

  upgradeCostFor(building) {
    if (!building) return null;
    const def = this.types[building.type];
    if (!def) return null;
    const max = this.upgradeCfg.maxLevel || 3;
    const level = this.buildingLevel(building);
    if (level >= max) return null;
    const mult = (this.upgradeCfg.costMult || [0.6, 0.9, 1.25])[level] ?? 1;
    const cost = {};
    for (const [resource, amount] of Object.entries(def.cost || {})) {
      const value = Math.ceil(amount * mult);
      if (value > 0) cost[resource] = value;
    }
    if (Object.keys(cost).length === 0) {
      cost.wood = (this.upgradeCfg.fallbackWoodCost || [6, 10, 14])[level] ?? 6;
    }
    return cost;
  }

  _refreshBuildingLevelStats(building, oldMax, healDelta = true) {
    const level = this.buildingLevel(building);
    const newMax = this._maxHealthFor(building.type, level);
    if (Math.abs(newMax - (oldMax ?? newMax)) < 1e-6) {
      building.maxHealth = newMax;
      return;
    }
    building.maxHealth = newMax;
    if (building.completed && healDelta) {
      building.health = Math.min(newMax, (building.health || 0) + Math.max(0, newMax - (oldMax || 0)));
    } else if (!building.completed) {
      building.health = newMax;
    } else {
      building.health = Math.min(newMax, building.health || newMax);
    }
  }

  getBuildingUpgradeInfo(building) {
    if (!building || building.type === 'townHall') return null;
    const def = this.types[building.type];
    if (!def) return null;
    const maxLevel = this.upgradeCfg.maxLevel || 3;
    const level = this.buildingLevel(building);
    const cost = this.upgradeCostFor(building);
    const affordable = cost ? this._canAfford(cost) : false;
    let reason = '';
    if (!building.completed) reason = 'Finish building it first.';
    else if (level >= maxLevel) reason = 'Fully upgraded.';
    else if (!affordable) reason = 'Not enough resources.';
    const costText = cost ? Object.entries(cost).map(([r, a]) => `${a} ${r}`).join(' + ') : '';
    return { level, maxLevel, cost, costText, affordable, canUpgrade: reason === '', reason };
  }

  upgradeBuilding(building) {
    if (!building || !this.buildings.includes(building)) {
      return { ok: false, reason: 'No building selected.' };
    }
    if (building.type === 'townHall') {
      return { ok: false, reason: 'Upgrade the town hall by tier in the research screen.' };
    }
    const info = this.getBuildingUpgradeInfo(building);
    if (!info) return { ok: false, reason: 'This building cannot be upgraded.' };
    if (!info.canUpgrade) return { ok: false, reason: info.reason };
    const oldMax = building.maxHealth;
    this._spend(info.cost);
    building.upgradeLevel = info.level + 1;
    this._refreshBuildingLevelStats(building, oldMax, true);
    building.trapCooldown = 0;
    this._updateCaps();
    if (building.type === 'house') this._syncHomes();
    const def = this.types[building.type];
    this.callbacks.notify?.(`${def.label} upgraded to level ${building.upgradeLevel}.`, 'info');
    this.callbacks.onMajorEvent?.('buildingUpgraded', building);
    return { ok: true, level: building.upgradeLevel, cost: info.cost };
  }

  _byTypeCfg(type) {
    return this.upgradeCfg.byType?.[type] || {};
  }

  productionMult(building) {
    return 1 + (this.upgradeCfg.productionPerLevel || 0) * this.buildingLevel(building);
  }

  houseHomes(building) {
    const list = this.housingCfg.homesByLevel || [4, 5, 6, 8];
    const level = this.buildingLevel(building);
    return list[Math.min(level, list.length - 1)] ?? this.types.house.homes;
  }

  houseFirewoodMult() {
    let reduction = 0;
    for (const b of this.buildings) {
      if (b.type === 'house' && b.completed) {
        reduction += (this.housingCfg.warmthPerLevel || 0) * this.buildingLevel(b);
      }
    }
    return Math.max(this.housingCfg.warmthMinMult ?? 0.65, 1 - reduction);
  }

  workshopBuildBonus() {
    const cfg = this._byTypeCfg('workshop');
    let best = 0;
    for (const b of this.buildings) {
      if (b.type !== 'workshop' || !b.completed || b.workers.length === 0) continue;
      best = Math.max(best, (cfg.buildSpeedBonus || 0) + (cfg.buildSpeedPerLevel || 0) * this.buildingLevel(b));
    }
    return best;
  }

  militiaDamageMultiplier() {
    const cfg = this._byTypeCfg('workshop');
    let best = 1;
    for (const b of this.buildings) {
      if (b.type !== 'workshop' || !b.completed || b.workers.length === 0) continue;
      best = Math.max(best, 1 + (cfg.militiaDamageBonus || 0) + (cfg.militiaDamagePerLevel || 0) * this.buildingLevel(b));
    }
    return best;
  }

  wallWalkwayBonusAt(x, z) {
    const cfg = this._byTypeCfg('wallWalkway');
    let best = 0;
    for (const b of this.buildings) {
      if (b.type !== 'wallWalkway' || !b.completed || b.health <= 0) continue;
      const pad = Math.max(b.width, b.depth) / 2 + (cfg.range || 6);
      if (Math.abs(x - b.x) <= pad && Math.abs(z - b.z) <= pad) {
        best = Math.max(best, (cfg.archerBonus || 0) + (cfg.archerBonusPerLevel || 0) * this.buildingLevel(b));
      }
    }
    return best;
  }

  trainingSpeedMult(building) {
    const cfg = this._byTypeCfg(building.type);
    return 1 - Math.min(cfg.maxTrainSpeedBonus || 0.3, (cfg.trainSpeedPerLevel || 0) * this.buildingLevel(building));
  }

  testJumpTier(tier) {
    const target = tier >= 7 ? 7 : tier >= 6 ? 6 : tier >= 5 ? 5 : 4;
    const hall = this._hall();
    if (!hall) return { ok: false, reason: 'Place a town hall first.' };
    if (!hall.completed) {
      hall.buildProgress = this.types.townHall.buildWork;
      hall.completed = true;
      hall.finishedAt = this.time;
      hall.builderCount = 0;
      hall.builders = 0;
      updateConstructionVisual(hall, this.settings);
      if (hall.type === 'townHall') this._lockDirectControl();
    }
    for (const item of this.researchCfg.items) {
      if (item.tier < target && !item.later) this.research.completed[item.id] = true;
    }
    this._applyResearchEffects('fencesGates');
    hall.tier = Math.max(hall.tier || 1, target);
    this.maxTier = Math.max(this.maxTier, target);
    this._updateCaps();
    this.giveTestResources();
    this.callbacks.notify?.(`Test jump: town hall tier ${hall.tier} and resources granted.`, 'info');
    this.callbacks.onMajorEvent?.('hallUpgrade', hall);
    return { ok: true, tier: hall.tier, maxTier: this.maxTier };
  }

  // ---------- Research and town hall upgrades ----------

  _applyResearchEffects(id) {
    if (id !== 'fencesGates') return;
    for (const b of this.buildings) {
      if (b.type !== 'fence' && b.type !== 'gate') continue;
      const oldMax = b.maxHealth;
      const newMax = this._maxHealthFor(b.type);
      if (Math.abs(newMax - oldMax) < 1e-6) continue;
      b.maxHealth = newMax;
      if (b.completed) b.health = Math.min(newMax, b.health + (newMax - oldMax));
      else b.health = newMax;
    }
  }

  _updateResearch(dt) {
    if (!this.research.activeId) return;
    this.research.remaining = Math.max(0, this.research.remaining - dt);
    if (this.research.remaining > 1e-9) return;
    const id = this.research.activeId;
    this.research.activeId = null;
    this.research.remaining = 0;
    this.research.completed[id] = true;
    this._applyResearchEffects(id);
    const item = this._researchItem(id);
    this.callbacks.notify?.(`Research complete: ${item ? item.name : id}.`, 'info');
    this.callbacks.onMajorEvent?.('researchDone', id);
    this.callbacks.onResearchDone?.(id);
  }

  startResearch(id) {
    const item = this._researchItem(id);
    if (!item) return { ok: false, reason: 'Unknown research.' };
    if (this.hasResearch(id)) return { ok: false, reason: 'Already researched.' };
    if (item.later) return { ok: false, reason: `${item.name} is coming later.` };
    if (this.research.activeId) {
      return { ok: false, reason: 'One research at a time. Finish the current research first.' };
    }
    const hall = this._completedHall();
    if (!hall) return { ok: false, reason: 'Finish the town hall first.' };
    if ((hall.tier || 1) < item.tier) {
      return { ok: false, reason: `Needs town hall tier ${item.tier}.` };
    }
    if (!this._canAfford(item.cost)) {
      return { ok: false, reason: `Not enough resources for ${item.name}.` };
    }
    this._spend(item.cost);
    this.research.activeId = id;
    this.research.remaining = item.seconds;
    this.callbacks.notify?.(`Research started: ${item.name}.`, 'info');
    return { ok: true, item };
  }

  researchCountForTier(tier) {
    return this.researchCfg.items.filter(
      (item) => item.tier === tier && this.hasResearch(item.id),
    ).length;
  }

  upgradeHall() {
    const hall = this._completedHall();
    if (!hall) return { ok: false, reason: 'Finish the town hall first.' };
    if (hall.tier >= this.researchCfg.maxTier) {
      return { ok: false, reason: 'The town hall is at the highest tier.' };
    }
    const done = this.researchCountForTier(hall.tier);
    const needed = this.researchCfg.upgradeResearchNeeded;
    if (done < needed) {
      return { ok: false, reason: `Needs ${needed} tier ${hall.tier} research items (${done} done).` };
    }
    const next = hall.tier + 1;
    const cost = this.researchCfg.hallUpgradeCosts[next] || {};
    if (!this._canAfford(cost)) {
      return { ok: false, reason: `Not enough resources to upgrade to tier ${next}.` };
    }
    this._spend(cost);
    hall.tier = next;
    if (hall.tier > this.maxTier) this.maxTier = hall.tier;
    this.callbacks.notify?.(`Town hall upgraded to tier ${hall.tier}.`, 'info');
    this.callbacks.onMajorEvent?.('hallUpgrade', hall);
    return { ok: true, tier: hall.tier };
  }

  giveTestResources() {
    for (const [resource, amount] of Object.entries(this.t.testGrant)) {
      const cap = this.jobCaps[resource] ?? Infinity;
      this.resources[resource] = Math.min(cap, (this.resources[resource] || 0) + amount);
    }
  }

  getResearchInfo() {
    const hall = this._completedHall();
    const hallTier = hall ? (hall.tier || 1) : 0;
    const activeId = this.research.activeId;
    const items = this.researchCfg.items.map((item) => {
      const completed = this.hasResearch(item.id);
      const active = activeId === item.id;
      const later = Boolean(item.later);
      const locked = !completed && !later && hallTier < item.tier;
      const affordable = !item.cost || this._canAfford(item.cost);
      const canStart = !completed && !active && !later && !locked && !activeId && affordable;
      return { ...item, completed, active, later, locked, affordable, canStart };
    });
    const needed = this.researchCfg.upgradeResearchNeeded;
    const done = hall ? this.researchCountForTier(hall.tier || 1) : 0;
    const atMax = Boolean(hall) && hall.tier >= this.researchCfg.maxTier;
    const nextTier = hall ? hall.tier + 1 : null;
    const cost = hall && !atMax ? (this.researchCfg.hallUpgradeCosts[nextTier] || {}) : null;
    const affordable = Boolean(cost) && this._canAfford(cost);
    let reason = '';
    if (!hall) reason = 'Finish the town hall first.';
    else if (atMax) reason = 'Highest tier reached.';
    else if (done < needed) reason = `Needs ${needed} tier ${hall.tier} research items (${done} done).`;
    else if (!affordable) reason = `Not enough resources for tier ${nextTier}.`;
    const canUpgrade = Boolean(hall) && !atMax && done >= needed && affordable;
    return {
      hallTier,
      maxTier: this.maxTier,
      activeId,
      remaining: Math.max(0, this.research.remaining),
      items,
      upgrade: { needed, done, atMax, nextTier, cost, affordable, canUpgrade, reason },
    };
  }

  // ---------- Soldiers: training camp, direct command support and returning to work ----------

  hasCompletedBronzeSmith() {
    return this.buildings.some((b) => b.type === 'bronzeSmith' && b.completed && b.health > 0);
  }

  hasCompletedHealer() {
    return this.buildings.some((b) => b.type === 'healer' && b.completed && b.health > 0);
  }

  hasCompletedHospital() {
    return this.buildings.some((b) => b.type === 'hospital' && b.completed && b.health > 0);
  }

  hospitalUpgradeLevel() {
    let level = 0;
    for (const b of this.buildings) {
      if (b.type === 'hospital' && b.completed && b.health > 0) level = Math.max(level, this.buildingLevel(b));
    }
    return level;
  }

  hasCompletedBuilding(type) {
    return this.buildings.some((b) => b.type === type && b.completed && b.health > 0);
  }

  soldierDamageBonus() {
    let bonus = 0;
    for (const b of this.buildings) {
      if (b.type === 'bronzeSmith' && b.completed && b.health > 0) {
        bonus = Math.max(bonus, this.types.bronzeSmith.soldierGearBonus || 0);
      }
      if (b.type === 'ironMineForge' && b.completed && b.health > 0) {
        const cfg = this._byTypeCfg('ironMineForge');
        bonus = Math.max(bonus, (cfg.soldierGearBonus || 0) + (cfg.gearPerLevel || 0) * this.buildingLevel(b));
      }
    }
    return bonus;
  }

  // Gear quality counts only while the soldier holds the gear it picked up.
  soldierGearBonus(unit) {
    const type = unit && unit.soldierType ? this.soldiersCfg.types[unit.soldierType] : null;
    if (!type || !Array.isArray(type.gear) || type.gear.length === 0) return 0;
    if (unit.hasGear === false) return 0;
    let bonus = 0;
    for (const req of type.gear) {
      if (req.item === 'bronze') {
        const cfg = this._byTypeCfg('bronzeSmith');
        for (const b of this.buildings) {
          if (b.type !== 'bronzeSmith' || !b.completed || b.health <= 0) continue;
          bonus = Math.max(bonus, (this.types.bronzeSmith.soldierGearBonus || 0) + (cfg.gearPerLevel || 0) * this.buildingLevel(b));
        }
      } else if (req.item === 'iron') {
        const cfg = this._byTypeCfg('ironMineForge');
        for (const b of this.buildings) {
          if (b.type !== 'ironMineForge' || !b.completed || b.health <= 0) continue;
          bonus = Math.max(bonus, (cfg.soldierGearBonus || 0) + (cfg.gearPerLevel || 0) * this.buildingLevel(b));
        }
      }
    }
    return bonus;
  }

  rangedGearBonus(unit) {
    const type = unit && unit.soldierType ? this.soldiersCfg.types[unit.soldierType] : null;
    if (!type || !(type.range > 3) || unit.hasGear === false) return 0;
    const cfg = this._byTypeCfg('stable');
    let bonus = 0;
    if (type.id !== 'archer') return 0;
    for (const b of this.buildings) {
      if (b.type !== 'stable' || !b.completed || b.health <= 0) continue;
      bonus = Math.max(bonus, (cfg.archerDamagePerLevel || 0) * this.buildingLevel(b));
    }
    return bonus;
  }

  hornExtraWarningSeconds() {
    let extra = 0;
    for (const b of this.buildings) {
      const def = this.types[b.type];
      if (!def || !(def.hornExtraWarningSeconds > 0) || !b.completed || b.health <= 0) continue;
      const cfg = this._byTypeCfg(b.type);
      extra = Math.max(extra, (def.hornExtraWarningSeconds || 0) + (cfg.hornExtraWarningPerLevel || 0) * this.buildingLevel(b));
    }
    return extra;
  }

  _missingGearBuilding(type) {
    for (const req of (type?.gear || [])) {
      if (!this.hasCompletedBuilding(req.building)) return req.building;
    }
    return null;
  }

  _trainingCandidate() {
    return this.civilians().find((candidate) =>
      candidate.employer === null && !candidate.following && !candidate.repairer &&
      !candidate.militia && !candidate.wounded && !candidate.hiding && !candidate.inTraining,
    ) || null;
  }

  _trainingCampFor(unit) {
    return this.buildings.find((b) => b.uid === unit.trainingCampUid) || null;
  }

  _goToCampSpot(unit, camp, mode) {
    const w = this.t.worker;
    const key = `camp:${mode}:${camp.uid}:${unit.id}`;
    if (unit.workKey === key && unit.workSpot) {
      const d = Math.hypot(unit.x - unit.workSpot.x, unit.z - unit.workSpot.z);
      if (d <= 0.6 || (d <= w.returnThreshold && !unit.goal && !unit.path)) {
        if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        return true;
      }
      if (!unit.goal && !unit.path) {
        this.unitSystem.moveToPoint(unit, unit.workSpot.x, unit.workSpot.z, this.nav);
      }
      return false;
    }

    const baseRadius = Math.max(camp.width, camp.depth) / 2 + w.perimeterOffset;
    const start = (unit.id * 2.399 + (mode === 'return' ? 1.3 : 0)) % TWO_PI;
    for (let ring = 0; ring < w.maxRings; ring++) {
      const radius = baseRadius + ring * w.ringStep;
      for (let k = 0; k < w.angles; k++) {
        const angle = (start + (k / w.angles) * TWO_PI + ring * 0.37) % TWO_PI;
        const x = camp.x + Math.cos(angle) * radius;
        const z = camp.z + Math.sin(angle) * radius;
        if (this.nav.blockReasonAt(x, z) !== null) continue;
        if (this.unitSystem.moveToPoint(unit, x, z, this.nav)) {
          unit.workKey = key;
          unit.workSpot = { x, z };
          return false;
        }
      }
    }
    return false;
  }

  _promoteToSoldier(unit, typeId) {
    const type = this.soldiersCfg.types[typeId];
    if (!type) return false;
    unit.soldierType = typeId;
    unit.warHorn = Boolean(type.warHorn);
    unit.testudo = false;
    unit.shieldBlock = 0;
    unit.cavalryCounter = 0;
    unit.siege = false;
    unit.gearQueue = Array.isArray(type.gear) ? type.gear.map((req) => ({ ...req })) : [];
    unit.hasGear = unit.gearQueue.length === 0;
    unit.hasHorse = false;
    unit.horseDismissed = false;
    unit.gearNote = null;
    unit.weapon = null;
    unit.militia = false;
    unit.militiaReturnEmployer = null;
    unit.militiaTargetId = null;
    unit.militiaChaseKey = null;
    unit.chaseGoal = null;
    unit.hiding = false;
    unit.hideGoal = null;
    unit.repairer = false;
    unit.repairTarget = null;
    unit.repairPathFor = 0;
    unit.following = false;
    unit.followReturnEmployer = null;
    unit.employer = null;
    if (!Number.isFinite(unit.growthHealth) || unit.growthHealth < 0) unit.growthHealth = 0;
    const growthMult = unit.champion ? this.settings.records.champion.healthMult : 1;
    unit.maxHealth = Math.round(type.health * growthMult + unit.growthHealth);
    unit.health = unit.maxHealth;
    unit.speed = type.speed;
    unit.damage = type.damage;
    unit.soldierTargetId = null;
    unit.soldierChaseKey = null;
    unit.soldierGoal = null;
    unit.returningToWork = false;
    unit.returningAt = null;
    unit.returnCampUid = 0;
    unit.inTraining = false;
    unit.trainingCampUid = 0;
    unit.trainingRemaining = 0;
    unit.trainingType = null;
    unit.campTask = null;
    unit.campGoalKey = null;
    unit.groupId = null;
    unit.routing = false;
    unit.workKey = null;
    unit.workSpot = null;
    unit.wanderPause = null;
    this.unitSystem.stopUnit(unit);
    this.unitSystem.setFollowing(unit, false);
    this.unitSystem.setWeapon(unit, null);
    this.unitSystem.setSoldier(unit, typeId);
    this.unitSystem.setMounted(unit, false);
    this._syncUnitGear(unit);
    this.records?.equipWeapon(unit, typeId);
    return true;
  }

  _returnToCivilian(unit) {
    const civilianHealth = this.settings.combat.health.civilian;
    // Update 12: keep name, stats and experience. The weapon is dropped on the ground.
    this.records?.onSoldierReturnedToWork(unit);
    unit.weaponId = null;
    this._returnHorseToStore(unit);
    unit.hasHorse = false;
    unit.horseDismissed = false;
    unit.gearQueue = [];
    unit.hasGear = true;
    unit.gearNote = null;
    unit.soldierType = null;
    unit.warHorn = false;
    unit.testudo = false;
    unit.shieldBlock = 0;
    unit.cavalryCounter = 0;
    unit.siege = false;
    unit.returningToWork = false;
    unit.returningAt = null;
    unit.returnCampUid = 0;
    unit.soldierTargetId = null;
    unit.soldierChaseKey = null;
    unit.soldierGoal = null;
    unit.campTask = null;
    unit.campGoalKey = null;
    unit.groupId = null;
    unit.routing = false;
    unit.workKey = null;
    unit.workSpot = null;
    unit.speed = this.settings.units.moveSpeed;
    unit.maxHealth = civilianHealth;
    unit.health = Math.min(unit.health > 0 ? unit.health : civilianHealth, civilianHealth);
    unit.damage = 0;
    unit.wanderPause = null;
    this.unitSystem.stopUnit(unit);
    this.unitSystem.setSoldier(unit, null);
    this.unitSystem.setMounted(unit, false);
    this.callbacks.notify?.(`${unit.name} has returned to civilian work.`, 'info');
  }

  trainSoldier(building, typeId) {
    const type = this.soldiersCfg.types[typeId];
    if (!type) return { ok: false, reason: 'Unknown soldier type.' };
    if (!building || building.type !== 'trainingCamp') {
      return { ok: false, reason: 'Not a training camp.' };
    }
    if (!building.completed) return { ok: false, reason: 'Finish the training camp first.' };
    if (this.maxTier < type.tier) return { ok: false, reason: `Needs town hall tier ${type.tier}.` };
    if (!this.hasResearch(type.research)) {
      const item = this._researchItem(type.research);
      return { ok: false, reason: `Needs research: ${item ? item.name : type.research}.` };
    }
    const missingGear = this._missingGearBuilding(type);
    if (missingGear) {
      const label = this.types[missingGear]?.label || missingGear;
      return { ok: false, reason: `Needs a finished ${label.toLowerCase()}.` };
    }
    if (this.unitSystem.units.some((u) =>
      u.inTraining && u.trainingCampUid === building.uid && !u.dead)) {
      return { ok: false, reason: 'A soldier is already training here.' };
    }
    if (!this._canAfford(type.cost)) {
      return { ok: false, reason: `Not enough resources to train a ${type.label.toLowerCase()}.` };
    }
    const unit = this._trainingCandidate();
    if (!unit) return { ok: false, reason: 'No free civilian to train.' };
    this._spend(type.cost);
    unit.hiding = false;
    unit.hideGoal = null;
    unit.inTraining = true;
    unit.trainingCampUid = building.uid;
    unit.trainingType = typeId;
    unit.trainingRemaining = type.trainSeconds * this.trainingSpeedMult(building);
    unit.workKey = null;
    unit.workSpot = null;
    unit.wanderPause = null;
    this.unitSystem.stopUnit(unit);
    this.callbacks.notify?.(`${unit.name} starts training as a ${type.label.toLowerCase()}.`, 'info');
    return { ok: true, unit, type };
  }

  cancelReturning(units) {
    for (const unit of units || []) {
      if (!unit) continue;
      unit.returningToWork = false;
      unit.returningAt = null;
      unit.returnCampUid = 0;
      unit.workKey = null;
      unit.workSpot = null;
    }
  }

  // Sends selected soldiers back to a finished training camp. After a day there they become civilians again.
  orderReturnToWork(units) {
    const list = (units || []).filter((unit) => unit && unit.soldierType && !unit.dead);
    if (list.length === 0) return { ok: false, reason: 'Select a soldier first.', count: 0 };
    const camps = this.buildings.filter((b) =>
      b.type === 'trainingCamp' && b.completed && b.health > 0);
    if (camps.length === 0) {
      return { ok: false, reason: 'Build a finished training camp first.', count: 0 };
    }
    let changed = 0;
    for (const unit of list) {
      let camp = camps[0];
      let best = Infinity;
      for (const candidate of camps) {
        const d = Math.hypot(candidate.x - unit.x, candidate.z - unit.z);
        if (d < best) {
          best = d;
          camp = candidate;
        }
      }
      if (unit.returningToWork && unit.returnCampUid === camp.uid) continue;
      unit.returningToWork = true;
      unit.returnCampUid = camp.uid;
      unit.returningAt = null;
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.campTask = null;
      unit.campGoalKey = null;
      unit.workKey = null;
      unit.workSpot = null;
      this.unitSystem.stopUnit(unit);
      changed++;
    }
    return { ok: true, count: list.length, changed, daySeconds: this.t.dayLengthSeconds };
  }

  _returnHorseToStore(unit) {
    if (!unit || !unit.hasHorse) return;
    unit.hasHorse = false;
    const cap = this.jobCaps.horses ?? (this.t.baseStorage.horses || 40);
    this.resources.horses = Math.min(cap, (this.resources.horses || 0) + 1);
  }

  _syncUnitGear(unit) {
    if (!unit || !unit.soldierType) return;
    const type = this.soldiersCfg.types[unit.soldierType];
    if (!type) return;
    const mounted = Boolean(type.mounted && unit.hasHorse && !unit.wounded);
    this.unitSystem.setMounted(unit, mounted);
    const footMult = type.mounted && !unit.hasHorse ? (this.horseCfg.footSpeedMult || 0.72) : 1;
    unit.speed = type.speed * footMult;
    this.unitSystem.refreshWeaponVisual(unit);
  }

  // Horses can bolt back to the stable or be sent home by the player.
  sendHorseHome(units, opts = {}) {
    let count = 0;
    for (const unit of units || []) {
      if (!unit || !unit.hasHorse) continue;
      this._returnHorseToStore(unit);
      unit.horseDismissed = true;
      if (Array.isArray(unit.gearQueue)) unit.gearQueue = unit.gearQueue.filter((req) => !req.horse);
      unit.workKey = null;
      unit.workSpot = null;
      this._syncUnitGear(unit);
      this.unitSystem.stopUnit(unit);
      if (!opts.silent) {
        const type = unit.soldierType ? this.soldiersCfg.types[unit.soldierType] : null;
        if (type) unit.speed = type.speed * (this.horseCfg.footSpeedMult || 0.72);
      }
      count++;
    }
    if (count > 0 && !opts.silent) {
      this.callbacks.notify?.(`${count} ${count === 1 ? 'horse goes' : 'horses go'} back to the stable.`, 'info');
    }
    return { ok: count > 0, count };
  }

  _nearestCompletedBuilding(type, x, z) {
    let best = null;
    let bestDist = Infinity;
    for (const b of this.buildings) {
      if (b.type !== type || !b.completed || b.health <= 0) continue;
      const d = Math.hypot(b.x - x, b.z - z);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  }

  // After training, a soldier walks to the armoury or stable to pick up gear.
  // The gear is not owned for life: returning to work gives it back.
  _updateSoldierGear(unit) {
    const type = this.soldiersCfg.types[unit.soldierType];
    if (!type) return;
    if (!Array.isArray(unit.gearQueue)) {
      unit.gearQueue = Array.isArray(type.gear) ? type.gear.map((req) => ({ ...req })) : [];
      if (!Array.isArray(type.gear) || type.gear.length === 0) unit.hasGear = true;
    }
    while (unit.gearQueue.length > 0 && unit.gearQueue[0].horse && unit.horseDismissed) {
      unit.gearQueue.shift();
    }
    if (unit.gearQueue.length === 0) {
      if (typeof unit.workKey === 'string' && unit.workKey.startsWith('camp:gear:')) {
        unit.workKey = null;
        unit.workSpot = null;
      }
      if (!unit.hasGear) {
        unit.hasGear = true;
        this._syncUnitGear(unit);
      }
      return;
    }
    const req = unit.gearQueue[0];
    const label = this.types[req.building]?.label || req.building;
    const building = this._nearestCompletedBuilding(req.building, unit.x, unit.z);
    if (!building) {
      if (unit.gearNote !== `missing:${req.building}`) {
        unit.gearNote = `missing:${req.building}`;
        this.callbacks.notify?.(`${unit.name} waits for a finished ${label.toLowerCase()} to collect gear.`, 'info');
      }
      return;
    }
    const arrived = this._goToCampSpot(unit, building, `gear:${req.item}`);
    if (!arrived) return;
    if (req.horse) {
      if ((this.resources.horses || 0) < 1) {
        if (unit.gearNote !== 'wait:horse') {
          unit.gearNote = 'wait:horse';
          this.callbacks.notify?.(`${unit.name} waits for a horse at the ${label.toLowerCase()}.`, 'info');
        }
        return;
      }
      this.resources.horses = Math.max(0, (this.resources.horses || 0) - 1);
      unit.hasHorse = true;
      this.unitSystem.setMounted(unit, true);
    }
    unit.gearQueue.shift();
    unit.gearNote = null;
    if (unit.gearQueue.length === 0) {
      unit.hasGear = true;
      unit.workKey = null;
      unit.workSpot = null;
      const what = req.item === 'horse' ? 'a horse' : req.item === 'bow' ? 'a bow' : req.item === 'bronze' ? 'bronze gear' : 'iron gear';
      this.callbacks.notify?.(`${unit.name} picked up ${what} at the ${label.toLowerCase()}.`, 'info');
    }
    this._syncUnitGear(unit);
  }

  _updateSoldiers(dt) {
    for (const unit of this._townUnits()) {
      if (!unit.soldierType && !unit.inTraining) continue;
      if (unit.wounded) continue;

      if (unit.inTraining) {
        const camp = this._trainingCampFor(unit);
        if (!camp || camp.type !== 'trainingCamp' || !camp.completed || camp.health <= 0) {
          const name = unit.name;
          unit.inTraining = false;
          unit.trainingCampUid = 0;
          unit.trainingRemaining = 0;
          unit.trainingType = null;
          unit.workKey = null;
          unit.workSpot = null;
          this.unitSystem.stopUnit(unit);
          this.callbacks.notify?.(`Training for ${name} was interrupted.`, 'info');
          continue;
        }
        this._goToCampSpot(unit, camp, 'train');
        unit.trainingRemaining = Math.max(0, unit.trainingRemaining - dt);
        if (unit.trainingRemaining > 0) continue;
        const type = this.soldiersCfg.types[unit.trainingType];
        if (!type) {
          unit.inTraining = false;
          unit.trainingCampUid = 0;
          unit.trainingType = null;
          unit.workKey = null;
          unit.workSpot = null;
          continue;
        }
        this._promoteToSoldier(unit, type.id);
        this.callbacks.notify?.(`${unit.name} is now a ${type.label.toLowerCase()}.`, 'info');
        continue;
      }

      if (!unit.returningToWork) {
        this._updateSoldierGear(unit);
        continue;
      }
      const camp = this.buildings.find((b) => b.uid === unit.returnCampUid);
      if (!camp || camp.type !== 'trainingCamp' || !camp.completed || camp.health <= 0) {
        this.cancelReturning([unit]);
        this.callbacks.notify?.(`${unit.name} could not return to work: no training camp.`, 'info');
        continue;
      }
      if (unit.returningAt !== null) {
        if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        if (this.time >= unit.returningAt) this._returnToCivilian(unit);
        continue;
      }
      const arrived = this._goToCampSpot(unit, camp, 'return');
      if (arrived) {
        unit.returningAt = this.time + this.t.dayLengthSeconds;
        this.callbacks.notify?.(`${unit.name} will return to civilian work in a day.`, 'info');
      }
    }
  }

  getTrainingCampInfo(building) {
    if (!building || building.type !== 'trainingCamp') return null;
    const trainee = this.unitSystem.units.find((u) =>
      u.inTraining && u.trainingCampUid === building.uid && !u.dead) || null;
    const free = this._trainingCandidate();
    const options = Object.values(this.soldiersCfg.types).map((type) => {
      const research = this._researchItem(type.research);
      const unlocked = this.hasResearch(type.research);
      const tierOk = this.maxTier >= (type.tier || 1);
      const missingGear = this._missingGearBuilding(type);
      const needsSmith = Boolean(missingGear);
      const gearLabel = missingGear ? (this.types[missingGear]?.label || missingGear) : '';
      const affordable = this._canAfford(type.cost);
      let reason = '';
      if (!building.completed) reason = 'Finish the training camp first.';
      else if (!tierOk) reason = `Needs town hall tier ${type.tier}.`;
      else if (!unlocked) reason = `Needs research: ${research ? research.name : type.research}.`;
      else if (needsSmith) reason = `Needs a finished ${gearLabel.toLowerCase()}.`;
      else if (trainee) reason = `Already training ${trainee.name}.`;
      else if (!affordable) reason = 'Not enough resources.';
      else if (!free) reason = 'No free civilian.';
      return {
        id: type.id,
        label: type.label,
        role: type.role,
        tier: type.tier,
        cost: { ...type.cost },
        costText: Object.entries(type.cost).map(([resource, amount]) => `${amount} ${resource}`).join(' + '),
        unlocked,
        needsSmith,
        affordable,
        canTrain: reason === '',
        reason,
      };
    });
    let hint;
    if (!building.completed) hint = 'Finish the training camp first.';
    else if (trainee) {
      const type = this.soldiersCfg.types[trainee.trainingType];
      hint = `Training ${trainee.name} as a ${type ? type.label.toLowerCase() : 'soldier'} · ${Math.ceil(trainee.trainingRemaining)}s`;
    } else if (options.some((o) => o.canTrain)) {
      hint = 'Choose a soldier type to train a free civilian.';
    } else if (!options.some((o) => o.unlocked)) {
      hint = 'Research Slings and basic soldiers at the town hall first.';
    } else {
      hint = options.find((o) => o.unlocked)?.reason || 'Cannot train a soldier now.';
    }
    return {
      isTrainingCamp: true,
      training: trainee ? {
        name: trainee.name,
        typeId: trainee.trainingType,
        label: this.soldiersCfg.types[trainee.trainingType]?.label || 'Soldier',
        remaining: Math.max(0, trainee.trainingRemaining),
      } : null,
      options,
      hasFreeCivilian: Boolean(free),
      hint,
    };
  }

  getSoldierSelectionInfo(units) {
    const list = (units || []).filter((unit) => unit && unit.soldierType && !unit.dead);
    if (list.length === 0) return null;
    const camps = this.buildings.filter((b) =>
      b.type === 'trainingCamp' && b.completed && b.health > 0);
    const lines = list.slice(0, 5).map((unit) => {
      const type = this.soldiersCfg.types[unit.soldierType];
      let status = '';
      if (unit.wounded) status = 'wounded';
      else if (unit.gearQueue && unit.gearQueue.length > 0) status = 'picking up gear';
      else if (unit.campTask) {
        const task = unit.campTask;
        const verb = task.mode === 'attack' ? 'attacking'
          : task.mode === 'steal' ? 'stealing supplies from'
            : task.mode === 'burn' ? 'burning'
              : 'ambushing a cart from';
        status = `${verb} ${task.siteName || 'the Romans'}`;
      } else if (unit.returningToWork) {
        status = unit.returningAt !== null
          ? `returning to work · ${Math.max(1, Math.ceil(unit.returningAt - this.time))}s`
          : 'walking to camp';
      }
      const injuryCfg = (this.injuryCfg.types || []).find((t) => t.id === unit.injury);
      const notes = [];
      if (injuryCfg) notes.push(injuryCfg.label.toLowerCase());
      if (unit.hasHorse) notes.push('mounted');
      const lineStatus = [status, ...notes].filter(Boolean).join(' · ');
      return {
        name: unit.name,
        label: type ? type.label : unit.soldierType,
        role: type ? type.role : '',
        id: unit.id,
        xp: unit.xp || 0,
        kills: unit.kills || 0,
        battles: unit.battles || 0,
        strength: unit.strength || 0,
        maxHealth: unit.maxHealth || 0,
        leadersSlain: unit.leadersSlain || 0,
        damageBlocked: unit.damageBlocked || 0,
        champion: Boolean(unit.champion),
        weaponName: this.records?.weaponFor(unit)?.name || '',
        average: this.records?.getSoldierStats(unit)?.average ?? 0,
        status: lineStatus,
      };
    });
    const anyReturning = list.some((u) => u.returningToWork);
    const canReturn = camps.length > 0 && list.some((u) => !u.returningToWork);
    const raidCount = list.filter((u) => u.campTask).length;
    const canSendHorses = list.some((u) => u.hasHorse);
    return {
      count: list.length,
      lines,
      hasCamp: camps.length > 0,
      anyReturning,
      canReturn,
      anyRaid: raidCount > 0,
      raidCount,
      canSendHorses,
      sendHorsesReason: canSendHorses
        ? 'Send the selected mounted soldiers back on foot. The horses return to the stable.'
        : 'No selected soldiers have horses.',
      daySeconds: this.t.dayLengthSeconds,
      returnReason: camps.length === 0
        ? 'Build a finished training camp to send soldiers back to civilian work.'
        : 'Sends the selected soldiers to the training camp. After a day there they return to civilian work with their name, stats and experience.',
    };
  }

  // ---------- People and housing ----------

  _townUnits() {
    return this.unitSystem.units.filter((unit) => unit.team === 'town' && !unit.dead);
  }

  civilians() {
    return this.unitSystem.units.filter((unit) =>
      unit.team === 'town' && !unit.isKing && !unit.isScout && !unit.dead &&
      !unit.soldierType && !unit.inTraining,
    );
  }

  _soldiers() {
    return this.unitSystem.units.filter((unit) =>
      unit.team === 'town' && unit.soldierType && !unit.dead,
    );
  }

  freeCivilians() {
    return this.civilians().filter((unit) =>
      unit.employer === null && !unit.following && !unit.repairer && !unit.militia &&
      !unit.wounded && !unit.hiding && !unit.firefighting,
    ).length;
  }

  followers() {
    return this.civilians().filter((unit) => unit.following);
  }

  _canWork(unit) {
    return !unit.wounded && !unit.militia && !unit.repairer && !unit.dead && !unit.hiding &&
      !unit.soldierType && !unit.inTraining && !unit.returningToWork && !unit.firefighting;
  }

  // Short label for who is following, based on their old job before they followed.
  followerLabel(unit) {
    if (unit.militia) return unit.weapon === 'spears' ? 'Spear militia' : 'Tool militia';
    const b = unit.followReturnEmployer || unit.militiaReturnEmployer;
    if (b && this.types[b.type]) return `${this.types[b.type].label} worker`;
    return 'Free civilian';
  }

  _peopleCount() {
    return this._townUnits().length;
  }

  _housing() {
    let beds = 0;
    for (const b of this.buildings) {
      if (b.type === 'house' && b.completed) beds += this.houseHomes(b);
    }
    const people = this._peopleCount();
    return { beds, people, homeless: Math.max(0, people - beds), spare: Math.max(0, beds - people) };
  }

  _horseCount() {
    let count = this.resources.horses || 0;
    for (const unit of this._townUnits()) {
      if (unit.hasHorse) count += 1;
    }
    return count;
  }

  _foodUsePerDay() {
    const base = this._peopleCount() * this.t.foodPerPersonPerDay;
    let people = this.hasResearch('foodPreserving')
      ? base * this.researchCfg.effects.foodPreservingUseMultiplier
      : base;
    if (this.hasResearch('winterStores') && this.weather?.seasonId?.() === 'winter') {
      people *= this.researchCfg.effects.winterStoresFoodUseMultiplier;
    }
    const horses = this._horseCount() * (this.horseCfg.foodPerDay || 0);
    return people + horses;
  }

  _waterUsePerDay() {
    const people = this._peopleCount() * this.t.waterPerPersonPerDay;
    const horses = this._horseCount() * (this.horseCfg.waterPerDay || 0);
    return people + horses;
  }

  // Gives everyone a bed where one is free. Homeless people go before newcomers.
  _syncHomes() {
    const completed = new Set();
    for (const b of this.buildings) {
      if (b.type === 'house' && b.completed) completed.add(b);
    }
    const townsfolk = this._townUnits();
    for (const unit of townsfolk) {
      if (unit.home && !completed.has(unit.home)) {
        unit.home = null;
        unit.wasHomeless = true;
        unit.wanderPause = null;
      }
    }
    const homes = this.buildings
      .filter((b) => completed.has(b))
      .sort((a, b) => a.uid - b.uid);
    if (homes.length === 0) return;

    const used = new Map(homes.map((home) => [home, 0]));
    for (const unit of townsfolk) {
      if (unit.home && used.has(unit.home)) used.set(unit.home, used.get(unit.home) + 1);
    }
    const waiting = townsfolk
      .filter((unit) => !unit.home)
      .sort((a, b) => (Number(Boolean(b.wasHomeless)) - Number(Boolean(a.wasHomeless))) || a.id - b.id);

    let next = 0;
    for (const home of homes) {
      const cap = this.houseHomes(home);
      let filled = used.get(home);
      while (filled < cap && next < waiting.length) {
        const unit = waiting[next++];
        unit.home = home;
        unit.wasHomeless = false;
        unit.wanderPause = null;
        filled++;
      }
    }
  }

  // ---------- Job assignment ----------

  _lodgeReady() {
    return this.buildings.some((b) => b.type === 'buildersLodge' && b.completed);
  }

  _canUseBuildJob(building, lodgeReady) {
    if (building.type === 'townHall') return true;
    if (building.type === 'buildersLodge') return building.completed;
    return lodgeReady && building.completed;
  }

  _updateCaps() {
    const caps = { ...this.t.baseStorage };
    for (const b of this.buildings) {
      if (!b.completed) continue;
      const def = this.types[b.type];
      const bonus = def?.storageBonus;
      if (!bonus) continue;
      // A storehouse only adds room while staffed; a finished armoury adds room on its own.
      if (b.type === 'storehouse' && b.workers.length === 0) continue;
      const mult = 1 + (this.upgradeCfg.storagePerLevel || 0) * this.buildingLevel(b);
      for (const [resource, amount] of Object.entries(bonus)) caps[resource] += amount * mult;
    }
    this.jobCaps = caps;
    for (const resource of Object.keys(this.resources)) {
      if (this.resources[resource] > caps[resource]) this.resources[resource] = caps[resource];
    }
  }

  _assignJobs() {
    const caps = this.jobCaps;
    const lodgeReady = this._lodgeReady();

    const sites = this.buildings
      .filter((b) => !b.completed)
      .sort((a, b) => (a.type === 'townHall' ? 0 : 1) - (b.type === 'townHall' ? 0 : 1) || a.uid - b.uid);
    const siteSlots = new Map(sites.map((site) => [site, this.t.builders.maxPerSite]));

    for (const b of this.buildings) {
      b.builders = 0;
      b.builderCount = 0;
      for (const jobId of b.jobOrder) b.jobCounts[jobId] = 0;
      for (const unit of b.workers) unit.townJob = null;
    }

    const workplaces = this.buildings
      .filter((b) => b.workers.length > 0)
      .sort((a, b) => {
        const rank = (x) => (x.type === 'townHall' ? 0 : x.type === 'buildersLodge' ? 1 : 2);
        return rank(a) - rank(b) || a.uid - b.uid;
      });

    this.allocations = new Map();

    for (const b of workplaces) {
      for (const unit of b.workers) {
        if (!this._canWork(unit)) continue;
        let chosen = null;
        for (const jobId of b.jobOrder) {
          if (jobId === 'build') {
            if (!this._canUseBuildJob(b, lodgeReady)) continue;
            const site = sites.find((s) => siteSlots.get(s) > 0);
            if (site) {
              siteSlots.set(site, siteSlots.get(site) - 1);
              chosen = { jobId: 'build', site };
              break;
            }
          } else if (jobId === 'store') {
            if (b.completed && b.type === 'storehouse') {
              chosen = { jobId: 'store' };
              break;
            }
          } else if (jobId === 'craftTools') {
            if (b.completed && b.type === 'workshop') {
              chosen = { jobId: 'craftTools' };
              break;
            }
          } else {
            const jobDef = this.t.jobs[jobId];
            if (
              jobDef &&
              jobDef.produces &&
              this.resources[jobDef.produces] < caps[jobDef.produces] - 1e-6
            ) {
              let suppliesOk = true;
              for (const [resource, amount] of Object.entries(jobDef.consumesPerUnit || {})) {
                if ((this.resources[resource] || 0) < amount * 0.001) {
                  suppliesOk = false;
                  break;
                }
              }
              if (!suppliesOk) continue;
              chosen = {
                jobId,
                produces: jobDef.produces,
                consumes: jobDef.consumesPerUnit || null,
                perDay: jobDef.perWorkerPerDay,
              };
              break;
            }
          }
        }
        if (!chosen) continue;

        this.allocations.set(unit, { ...chosen, building: b });
        unit.townJob = chosen;
        b.jobCounts[chosen.jobId] += 1;
        if (chosen.jobId === 'build') {
          b.builders += 1;
          chosen.site.builderCount += 1;
        }
      }
    }
  }

  // ---------- Work, resources and construction ----------

  _consume(dt) {
    const perDay = dt / this.t.dayLengthSeconds;
    this.resources.food = Math.max(0, this.resources.food - this._foodUsePerDay() * perDay);
    this.resources.water = Math.max(0, this.resources.water - this._waterUsePerDay() * perDay);
    this._updateHorses(dt);
  }

  _updateHorses(dt) {
    const cfg = this.horseCfg;
    const total = this._horseCount();
    if (total <= 0) {
      this.horseTimers.food = 0;
      this.horseTimers.water = 0;
      return;
    }
    if (this.resources.food <= 1e-6) this.horseTimers.food += dt;
    else this.horseTimers.food = 0;
    if (this.resources.water <= 1e-6) this.horseTimers.water += dt;
    else this.horseTimers.water = 0;
    if (this.horseTimers.food >= (cfg.boltSecondsWithoutFood || 10)) {
      this.horseTimers.food = 0;
      this._boltHorses('food');
    }
    if (this.horseTimers.water >= (cfg.boltSecondsWithoutWater || 8)) {
      this.horseTimers.water = 0;
      this._boltHorses('water');
    }
  }

  _boltHorses(cause) {
    const riders = this._townUnits().filter((unit) => unit.hasHorse);
    if (riders.length === 0) return;
    this.sendHorseHome(riders, { silent: true });
    this.callbacks.notify?.(cause === 'water'
      ? 'No water: the horses bolt back to the stable.'
      : 'No food: the horses bolt back to the stable.', 'error');
  }

  // `jobId` lets food and water work keep its minimum speed during shortages.
  _workSpeedMultiplier(jobId = null) {
    let bonus = 0;
    const hallCfg = this._byTypeCfg('meetingHall');
    for (const b of this.buildings) {
      if (b.type === 'meetingHall' && b.completed) {
        bonus = Math.max(bonus, (this.types.meetingHall.workSpeedBonus || 0) + (hallCfg.workSpeedBonusPerLevel || 0) * this.buildingLevel(b));
      }
    }
    const shortageMult = this.shortages ? this.shortages.workMult(jobId) : 1;
    let mult = (1 + bonus) * shortageMult;
    // Update 9: town spirit affects work speed. Food and water work keeps its minimum speed.
    if (this.morale) mult *= this.morale.spiritWorkMult();
    const sh = this.settings.shortages;
    if (jobId && sh && Array.isArray(sh.foodJobIds) && sh.foodJobIds.includes(jobId)) {
      mult = Math.max(sh.minFoodWaterSpeed, mult);
    }
    return mult;
  }

  _applyWork(dt) {
    const perDay = dt / this.t.dayLengthSeconds;
    const weather = this.weather;

    for (const alloc of this.allocations.values()) {
      if (alloc.produces) {
        let rate = alloc.perDay * this._workSpeedMultiplier(alloc.jobId) * this.productionMult(alloc.building);
        if (alloc.jobId === 'farm') {
          if (this.hasResearch('cropPlots')) rate *= this.researchCfg.effects.cropPlotFarmMultiplier;
          if (this.hasResearch('betterPloughs')) rate *= this.researchCfg.effects.betterPloughsFarmMultiplier;
          if (this.hasResearch('greatHarvest')) rate *= this.researchCfg.effects.greatHarvestFarmMultiplier;
          // Update 8: crops grow from spring to autumn, not in winter, and follow rain and drought.
          if (weather) rate *= weather.cropMult();
        } else if (alloc.jobId === 'herd' && weather) {
          rate *= weather.herdMult();
        } else if (alloc.jobId === 'forage' && weather) {
          // Hunting and foraging keep the town fed in winter.
          rate *= weather.forageMult();
        } else if (alloc.jobId === 'drawWater' && weather) {
          rate *= weather.waterMult();
        }
        let amount = rate * perDay;
        if (alloc.consumes) {
          let factor = 1;
          for (const [resource, need] of Object.entries(alloc.consumes)) {
            if (need * amount > 0) {
              factor = Math.min(factor, (this.resources[resource] || 0) / (need * amount));
            }
          }
          factor = Math.max(0, Math.min(1, factor));
          amount *= factor;
          for (const [resource, need] of Object.entries(alloc.consumes)) {
            this.resources[resource] = Math.max(0, (this.resources[resource] || 0) - need * amount);
          }
        }
        this.resources[alloc.produces] += amount;
      }
    }
    for (const resource of Object.keys(this.resources)) {
      const cap = this.jobCaps[resource];
      if (cap !== undefined && this.resources[resource] > cap) {
        this.resources[resource] = cap;
      }
    }

    const workPerBuilder = this.t.builders.speed * dt * this._workSpeedMultiplier() * (1 + this.workshopBuildBonus());
    for (const site of this.buildings) {
      if (site.completed || site.builderCount <= 0) continue;
      site.buildProgress += site.builderCount * workPerBuilder;
    }

    for (const site of this.buildings) {
      if (site.completed) continue;
      if (site.builderCount > 0) updateConstructionVisual(site, this.settings);
      const def = this.types[site.type];
      if (site.buildProgress < def.buildWork) continue;
      site.buildProgress = def.buildWork;
      site.completed = true;
      site.finishedAt = this.time;
      site.builderCount = 0;
      updateConstructionVisual(site, this.settings);
      if (site.type === 'townHall') this._lockDirectControl();
      if (def.dirtYield) {
        const cap = this.jobCaps.dirt ?? (this.t.baseStorage.dirt || 150);
        this.resources.dirt = Math.min(cap, (this.resources.dirt || 0) + def.dirtYield);
        this.callbacks.notify?.(`${def.label} dug. Gained ${def.dirtYield} dirt.`, 'info');
      } else {
        this.callbacks.notify?.(`${def.label} finished.`, 'info');
      }
      this.callbacks.onMajorEvent?.('buildingFinished', site);
      this.callbacks.onBuildingFinished?.(site);
    }
  }

  // ---------- Newcomers ----------

  _morningTime(day) {
    return (day - 1) * this.t.dayLengthSeconds;
  }

  _hasHouseFinishedBefore(morningTime) {
    return this.buildings.some(
      (b) => b.type === 'house' && b.completed && b.finishedAt !== null && b.finishedAt < morningTime,
    );
  }

  _freeSpotNear(centerX, centerZ, baseRadius, seed) {
    const n = this.t.newcomer.spawnTries;
    const personRadius = this.settings.units.look.person.radius;
    const gap = this.settings.units.separationGap + 0.3;
    for (let i = 0; i < n; i++) {
      const angle = (seed * 0.7 + i * 2.399) % TWO_PI;
      const radius = baseRadius + 0.85 * Math.floor(i / 12);
      const x = centerX + Math.cos(angle) * radius;
      const z = centerZ + Math.sin(angle) * radius;
      if (this.nav.blockReasonAt(x, z) !== null) continue;
      let clear = true;
      for (const unit of this.unitSystem.units) {
        if (Math.hypot(unit.x - x, unit.z - z) < unit.radius + personRadius + gap) {
          clear = false;
          break;
        }
      }
      if (clear) return { x, z };
    }
    return null;
  }

  _findNewcomerSpot() {
    const homes = this.buildings
      .filter((b) => b.type === 'house' && b.completed)
      .sort((a, b) => a.uid - b.uid);
    const hall = this.buildings.find((b) => b.type === 'townHall');
    const anchors = hall ? [...homes, hall] : homes;
    for (const b of anchors) {
      const baseRadius = Math.max(b.width, b.depth) / 2 + 1.4;
      const spot = this._freeSpotNear(b.x, b.z, baseRadius, b.uid + this.unitSystem.units.length);
      if (spot) return spot;
    }
    return this._freeSpotNear(0, 12, 6, this.unitSystem.units.length);
  }

  _updateNewcomers(dt) {
    this.newcomerTimer = Math.max(0, this.newcomerTimer - dt);

    const day = 1 + Math.floor(this.time / this.t.dayLengthSeconds);
    const morning = this._morningTime(day);
    if (!this._hasHouseFinishedBefore(morning)) return;

    const housing = this._housing();
    if (housing.spare <= 0) return;
    const foodNeeded = this._foodUsePerDay() * this.t.newcomer.foodReserveDays;
    if (this.resources.food < foodNeeded - 1e-6) return;
    if (this.newcomerTimer > 0) return;

    const spot = this._findNewcomerSpot();
    if (!spot) return;
    this.unitSystem.addPerson(spot.x, spot.z);
    this.newcomerTimer = this.t.newcomer.intervalSeconds;
    this.callbacks.notify?.('A newcomer has arrived.', 'info');
  }

  // ---------- King followers and direct control ----------

  _king() {
    return this.unitSystem.units.find((unit) => unit.isKing) || null;
  }

  _detachWorker(unit) {
    const b = unit.employer;
    if (!b) return null;
    const index = b.workers.indexOf(unit);
    if (index >= 0) b.workers.splice(index, 1);
    unit.employer = null;
    unit.workKey = null;
    unit.workSpot = null;
    unit.townJob = null;
    return b;
  }

  nearbyCandidates(king = this._king()) {
    if (!king) return [];
    const radius = this.t.follow.radius;
    return this.civilians().filter((unit) =>
      !unit.following && !unit.repairer && !unit.wounded &&
      Math.hypot(unit.x - king.x, unit.z - king.z) <= radius);
  }

  // Takes nearby civilians under the King's command, before or after the town hall.
  // Workers leave their post until dismissed.
  askNearbyToFollow() {
    const king = this._king();
    if (!king) return { ok: false, added: 0, units: [], reason: 'The King is gone.' };
    const candidates = this.nearbyCandidates(king);
    if (candidates.length === 0) {
      return { ok: false, added: 0, units: [], reason: 'No civilians are nearby.' };
    }

    for (const unit of candidates) {
      unit.hiding = false;
      unit.hideGoal = null;
      if (unit.employer) unit.followReturnEmployer = this._detachWorker(unit);
      else if (!unit.followReturnEmployer && unit.militia && unit.militiaReturnEmployer) {
        unit.followReturnEmployer = unit.militiaReturnEmployer;
      }
      this.unitSystem.setFollowing(unit, true);
      unit.wanderPause = null;
      unit.followRetry = 0;
      unit.militiaTargetId = null;
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
      this.unitSystem.stopUnit(unit);
    }

    const fx = Math.sin(king.facing);
    const fz = Math.cos(king.facing);
    this.unitSystem.commandFollow(
      candidates, { x: king.x, z: king.z }, fx, fz, this.nav, this.t.follow,
    );
    return { ok: true, added: candidates.length, units: candidates };
  }

  // Sends followers back to their old workplace when it still has room. Others become idle.
  // Followers who are militia stay called up and defend on their own.
  dismissFollowers() {
    const followers = this.followers();
    if (followers.length === 0) return { ok: false, dismissed: 0, returned: 0, units: [] };
    let returned = 0;
    for (const unit of followers) {
      this.unitSystem.setFollowing(unit, false);
      unit.wanderPause = null;
      unit.followRetry = 0;
      unit.militiaTargetId = null;
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
      this.unitSystem.stopUnit(unit);
      if (unit.militia) {
        if (!unit.militiaReturnEmployer && unit.followReturnEmployer) {
          unit.militiaReturnEmployer = unit.followReturnEmployer;
        }
        unit.followReturnEmployer = null;
        continue;
      }
      const b = unit.followReturnEmployer;
      unit.followReturnEmployer = null;
      const def = b ? this.types[b.type] : null;
      if (b && this.buildings.includes(b) && def && def.maxWorkers > 0 && b.workers.length < def.maxWorkers) {
        unit.employer = b;
        unit.workKey = null;
        unit.workSpot = null;
        unit.townJob = null;
        b.workers.push(unit);
        returned++;
      }
    }
    return { ok: true, dismissed: followers.length, returned, units: followers };
  }

  // Followers walk with the King and take new places behind his target.
  orderFollowers(target) {
    const king = this._king();
    const followers = this.followers().filter((unit) => !unit.wounded);
    if (!king || followers.length === 0) return 0;
    let fx = target.x - king.x;
    let fz = target.z - king.z;
    if (Math.hypot(fx, fz) < 0.05) {
      fx = Math.sin(king.facing);
      fz = Math.cos(king.facing);
    }
    for (const unit of followers) {
      unit.militiaTargetId = null;
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
    }
    return this.unitSystem.commandFollow(followers, target, fx, fz, this.nav, this.t.follow).moved;
  }

  _updateFollowers(dt) {
    const king = this._king();
    if (!king) return;
    const followers = this.followers();
    if (followers.length === 0) return;
    const follow = this.t.follow;
    for (const unit of followers) {
      if (unit.wounded) continue;
      if (unit.followRetry > 0) unit.followRetry = Math.max(0, unit.followRetry - dt);
      if (unit.goal || unit.militiaChaseKey) continue;
      if (Math.hypot(unit.x - king.x, unit.z - king.z) <= follow.regroupDistance) continue;
      if (unit.followRetry > 0) continue;
      const fx = Math.sin(king.facing);
      const fz = Math.cos(king.facing);
      this.unitSystem.commandFollow(
        [unit], { x: king.x, z: king.z }, fx, fz, this.nav, follow,
      );
      unit.followRetry = follow.regroupRetrySeconds;
    }
  }

  _lockDirectControl() {
    if (!this.directControl) return;
    this.directControl = false;
    for (const unit of this.civilians()) {
      if (unit.employer || unit.following) continue;
      this.unitSystem.stopUnit(unit);
      unit.wanderPause = null;
    }
  }

  // ---------- Idle wandering ----------

  _wanderAnchor(unit) {
    if (unit.home && unit.home.completed && this.buildings.includes(unit.home)) return unit.home;
    return this.buildings.find((b) => b.type === 'townHall' && b.completed) || null;
  }

  _wanderPause() {
    const w = this.t.wander;
    return w.minPauseSeconds + Math.random() * (w.maxPauseSeconds - w.minPauseSeconds);
  }

  _pickWanderTarget(unit, anchor) {
    const w = this.t.wander;
    const base = Math.max(anchor.width, anchor.depth) / 2;
    for (let i = 0; i < w.pickTries; i++) {
      const angle = Math.random() * TWO_PI;
      const radius = base + w.minDistance + Math.random() * (w.maxDistance - w.minDistance);
      const x = anchor.x + Math.cos(angle) * radius;
      const z = anchor.z + Math.sin(angle) * radius;
      if (this.nav.blockReasonAt(x, z) !== null) continue;
      if (this.unitSystem.moveToPoint(unit, x, z, this.nav)) return true;
    }
    return false;
  }

  // Only truly idle civilians stroll near their home, or near the town hall if they have no home yet.
  // The King, workers and followers never wander.
  _updateIdleWander(dt) {
    for (const unit of this._townUnits()) {
      if (
        unit.isKing || unit.employer || unit.following || unit.repairer || unit.militia ||
        unit.wounded || unit.hiding || unit.soldierType || unit.inTraining || unit.returningToWork ||
        unit.treeTask != null
      ) {
        unit.wanderPause = null;
        continue;
      }
      const anchor = this._wanderAnchor(unit);
      if (!anchor) {
        unit.wanderPause = null;
        continue;
      }
      if (unit.goal || unit.path) continue;
      if (unit.wanderPause === null || unit.wanderPause === undefined) {
        unit.wanderPause = this._wanderPause();
      }
      unit.wanderPause -= dt;
      if (unit.wanderPause > 0) continue;
      if (this._pickWanderTarget(unit, anchor)) unit.wanderPause = null;
      else unit.wanderPause = this.t.wander.retryPauseSeconds;
    }
  }

  // ---------- Civilians hide or flee during a raid ----------

  setRaidActive(active) {
    if (Boolean(active) === this.raidActive) return;
    this.raidActive = Boolean(active);
    for (const unit of this.civilians()) {
      if (this.raidActive) {
        if (unit.militia || unit.following || unit.wounded) continue;
        unit.hiding = true;
        unit.hideGoal = null;
        unit.hideThinkAt = 0;
        unit.workKey = null;
        unit.workSpot = null;
        unit.repairTarget = null;
        unit.repairPathFor = 0;
        unit.wanderPause = null;
        this.unitSystem.stopUnit(unit);
      } else if (unit.hiding) {
        unit.hiding = false;
        unit.hideGoal = null;
        unit.hideThinkAt = 0;
        unit.workKey = null;
        unit.workSpot = null;
        unit.repairTarget = null;
        unit.repairPathFor = 0;
        unit.wanderPause = null;
        this.unitSystem.stopUnit(unit);
      }
    }
  }

  _nearestRomanThreat(unit) {
    let best = null;
    let bestDist = Infinity;
    for (const other of this.unitSystem.units) {
      if (!other.isRoman || other.dead || other.wounded) continue;
      const d = Math.hypot(other.x - unit.x, other.z - unit.z);
      if (d < bestDist) {
        bestDist = d;
        best = other;
      }
    }
    return best ? { x: best.x, z: best.z } : null;
  }

  _hideSpotFor(unit, threat) {
    const cfg = this.settings.combat.civilians;
    let anchor = this.buildings.find((b) => b.type === 'townHall' && b.completed && b.health > 0);
    if (!anchor) {
      const home = unit.home;
      if (home && home.completed && this.buildings.includes(home) && home.health > 0) anchor = home;
    }
    if (anchor) {
      const half = Math.max(anchor.width, anchor.depth) / 2;
      let baseAngle;
      if (threat && Math.hypot(threat.x - anchor.x, threat.z - anchor.z) > 1e-3) {
        baseAngle = Math.atan2(anchor.z - threat.z, anchor.x - threat.x);
      } else {
        baseAngle = Math.atan2(unit.z - anchor.z, unit.x - anchor.x);
      }
      const frac = (((unit.id * 0.61803398875) % 1) * 2) - 1;
      const ring = unit.id % 3;
      for (let attempt = 0; attempt < 6; attempt++) {
        const flip = frac >= 0 ? 1 : -1;
        const angle = baseAngle + frac * cfg.hideSpreadRadians + flip * attempt * 0.35;
        const radius = half + cfg.hideRingOffset + ring * cfg.hideRingSpacing + Math.floor(attempt / 2) * 0.8;
        const x = anchor.x + Math.cos(angle) * radius;
        const z = anchor.z + Math.sin(angle) * radius;
        if (this.nav.blockReasonAt(x, z) === null) return { x, z };
      }
      return null;
    }
    // No hall or home: run away from the nearest Roman.
    if (!threat) return null;
    const base = Math.atan2(unit.z - threat.z, unit.x - threat.x);
    const limit = this.terrain.half - 2;
    for (const distance of [cfg.fleeDistance, cfg.fleeDistance * 0.7, cfg.fleeDistance * 0.45]) {
      for (let k = 0; k < cfg.fleeTries; k++) {
        const angle = base + ((k % 2 ? 1 : -1) * Math.ceil(k / 2)) * 0.3;
        const x = Math.max(-limit, Math.min(limit, unit.x + Math.cos(angle) * distance));
        const z = Math.max(-limit, Math.min(limit, unit.z + Math.sin(angle) * distance));
        if (this.nav.blockReasonAt(x, z) !== null) continue;
        if (Math.hypot(x - threat.x, z - threat.z) < cfg.fleeMinDistance) continue;
        return { x, z };
      }
    }
    return null;
  }

  _updateRaidBehavior(dt) {
    if (!this.raidActive) return;
    const cfg = this.settings.combat.civilians;
    for (const unit of this.civilians()) {
      if (!unit.hiding) continue;
      if (unit.militia || unit.following || unit.wounded || unit.dead) {
        unit.hiding = false;
        unit.hideGoal = null;
        continue;
      }
      unit.hideThinkAt = (unit.hideThinkAt || 0) - dt;
      const busy = Boolean(unit.goal || unit.path);
      const resting = Boolean(unit.hideGoal) && !busy;
      if (unit.hideThinkAt > 0 && (busy || resting || !unit.hideGoal)) continue;
      unit.hideThinkAt = cfg.hideRethinkSeconds;
      const threat = this._nearestRomanThreat(unit);
      const spot = this._hideSpotFor(unit, threat);
      if (!spot) {
        unit.hideGoal = null;
        unit.hideThinkAt = 0.8;
        continue;
      }
      if (Math.hypot(unit.x - spot.x, unit.z - spot.z) <= 0.45) {
        if (busy) this.unitSystem.stopUnit(unit);
        unit.hideGoal = { x: spot.x, z: spot.z };
        continue;
      }
      if (busy && unit.hideGoal && Math.hypot(unit.hideGoal.x - spot.x, unit.hideGoal.z - spot.z) < 1.2) continue;
      if (this.unitSystem.moveToPoint(unit, spot.x, spot.z, this.nav)) {
        unit.hideGoal = { x: spot.x, z: spot.z };
      } else {
        unit.hideGoal = null;
        unit.hideThinkAt = 0.8;
      }
    }
  }

  // ---------- Call to arms ----------

  _militia() {
    return this.civilians().filter((unit) => unit.militia);
  }

  _ableForMilitia() {
    return this.civilians().filter((unit) => !unit.wounded && !unit.repairer);
  }

  militiaWeapon() {
    const list = this._militia();
    if (list.length === 0) return null;
    return list.every((unit) => unit.weapon === 'spears') ? 'spears' : 'tools';
  }

  // Calls every able civilian to arms, with work tools or sharpened spears.
  // Existing followers stay with the King. Workers remember their old workplace.
  callToArms(weapon) {
    if (weapon !== 'tools' && weapon !== 'spears') {
      return { ok: false, added: 0, switched: 0, cost: 0, reason: 'Unknown weapon.' };
    }
    const able = this._ableForMilitia();
    if (able.length === 0) {
      return { ok: false, added: 0, switched: 0, cost: 0, reason: 'No civilians can take up arms.' };
    }
    const m = this.settings.combat.militia;
    let cost = 0;
    if (weapon === 'spears') {
      const paying = able.filter((unit) => !unit.militia || unit.weapon !== 'spears').length;
      cost = paying * m.spearWoodCost;
      if (this.resources.wood + 1e-6 < cost) {
        return { ok: false, added: 0, switched: 0, cost, reason: `Not enough wood for spears (need ${cost}).` };
      }
      this.resources.wood -= cost;
    }

    let added = 0;
    let switched = 0;
    for (const unit of able) {
      unit.hiding = false;
      unit.hideGoal = null;
      if (!unit.militia) {
        unit.militia = true;
        unit.militiaReturnEmployer = unit.following ? null : (unit.employer ? this._detachWorker(unit) : null);
        unit.militiaTargetId = null;
        unit.militiaChaseKey = null;
        unit.chaseGoal = null;
        unit.wanderPause = null;
        unit.followRetry = 0;
        if (!unit.following) this.unitSystem.stopUnit(unit);
        added++;
      } else if (unit.weapon !== weapon) {
        switched++;
      }
      unit.weapon = weapon;
      this.unitSystem.setWeapon(unit, weapon);
    }
    return { ok: true, added, switched, cost };
  }

  // Sends militia back to civilian life and to their old workplaces when there is room.
  standDown() {
    const list = this._militia();
    if (list.length === 0) return { ok: false, dismissed: 0, returned: 0, reason: 'No one is called to arms.' };
    let returned = 0;
    for (const unit of list) {
      unit.militia = false;
      unit.weapon = null;
      unit.militiaTargetId = null;
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
      this.unitSystem.setWeapon(unit, null);
      const b = unit.militiaReturnEmployer;
      unit.militiaReturnEmployer = null;
      unit.wanderPause = null;
      unit.followRetry = 0;
      if (unit.following) {
        if (!unit.followReturnEmployer && b) unit.followReturnEmployer = b;
        continue;
      }
      this.unitSystem.stopUnit(unit);
      const def = b ? this.types[b.type] : null;
      if (b && this.buildings.includes(b) && def && def.maxWorkers > 0 && b.workers.length < def.maxWorkers) {
        unit.employer = b;
        unit.workKey = null;
        unit.workSpot = null;
        unit.townJob = null;
        b.workers.push(unit);
        returned++;
      }
    }
    return { ok: true, dismissed: list.length, returned };
  }

  // ---------- Town hall repairers ----------

  assignRepairer(hall) {
    if (!hall || hall.type !== 'townHall' || !hall.completed) {
      return { ok: false, reason: 'Finish the town hall first.' };
    }
    const max = this.settings.combat.repair.maxRepairers;
    if (this.repairers.length >= max) {
      return { ok: false, reason: 'All repairer slots are full.' };
    }
    const unit = this.civilians().find((candidate) =>
      candidate.employer === null && !candidate.following && !candidate.repairer &&
      !candidate.militia && !candidate.wounded && !candidate.hiding,
    );
    if (!unit) return { ok: false, reason: 'No free civilians.' };
    unit.repairer = true;
    unit.repairTarget = null;
    unit.repairPathFor = 0;
    unit.wanderPause = null;
    unit.followRetry = 0;
    this.unitSystem.stopUnit(unit);
    this.repairers.push(unit);
    return { ok: true, unit };
  }

  unassignRepairer() {
    const unit = this.repairers.pop();
    if (!unit) return { ok: false, reason: 'No repairers assigned.' };
    unit.repairer = false;
    unit.repairTarget = null;
    unit.repairPathFor = 0;
    unit.wanderPause = null;
    this.unitSystem.stopUnit(unit);
    return { ok: true, unit };
  }

  _releaseRepairers() {
    for (const unit of this.repairers) {
      unit.repairer = false;
      unit.repairTarget = null;
      unit.repairPathFor = 0;
      unit.wanderPause = null;
      this.unitSystem.stopUnit(unit);
    }
    this.repairers = [];
  }

  _repairEdgeDistance(unit, building) {
    const dx = Math.max(0, Math.abs(unit.x - building.x) - building.width / 2);
    const dz = Math.max(0, Math.abs(unit.z - building.z) - building.depth / 2);
    return Math.hypot(dx, dz);
  }

  _repairSpot(unit, building) {
    const r = this.settings.combat.repair;
    const basePad = r.range * r.spotPadFactor;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const nearX = clamp(unit.x, building.x - building.width / 2, building.x + building.width / 2);
    const nearZ = clamp(unit.z, building.z - building.depth / 2, building.z + building.depth / 2);
    const spots = [];
    // Thin fences block whole nav cells, so step a little further out until a spot is clear.
    for (let step = 0; step < r.spotPadTries; step++) {
      const pad = basePad + step * r.spotPadStep;
      spots.push(
        { x: nearX, z: building.z - building.depth / 2 - pad },
        { x: nearX, z: building.z + building.depth / 2 + pad },
        { x: building.x - building.width / 2 - pad, z: nearZ },
        { x: building.x + building.width / 2 + pad, z: nearZ },
      );
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          spots.push({
            x: building.x + sx * (building.width / 2 + pad),
            z: building.z + sz * (building.depth / 2 + pad),
          });
        }
      }
    }
    // Leave room for the arrival radius and a little jostling, so a repairer who stops at
    // the spot is still inside repair range instead of hovering a few centimetres too far.
    const strict = spots.filter((spot) => this._repairEdgeDistance(spot, building) <= r.range - r.spotMargin);
    const inRange = strict.length > 0
      ? strict
      : spots.filter((spot) => this._repairEdgeDistance(spot, building) <= r.range - 0.01);
    inRange.sort((a, b) =>
      Math.hypot(a.x - unit.x, a.z - unit.z) - Math.hypot(b.x - unit.x, b.z - unit.z));
    for (const spot of inRange) {
      if (this.nav.blockReasonAt(spot.x, spot.z) === null) return spot;
    }
    return null;
  }

  _repairTargetFor(unit) {
    let best = null;
    let bestDist = Infinity;
    for (const b of this.buildings) {
      if (!b.completed || b.health >= b.maxHealth - 1e-6) continue;
      const d = this._repairEdgeDistance(unit, b);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  }

  _updateRepairers(dt) {
    if (this.repairers.length === 0) return;
    this.repairers = this.repairers.filter((unit) => unit.repairer && !unit.dead);
    const r = this.settings.combat.repair;
    for (const unit of this.repairers) {
      if (unit.wounded || unit.militia || unit.hiding) continue;
      let target = unit.repairTarget;
      if (target && (!this.buildings.includes(target) || !target.completed || target.health >= target.maxHealth - 1e-6)) {
        target = null;
        unit.repairTarget = null;
        unit.repairPathFor = 0;
      }
      if (!target) {
        target = this._repairTargetFor(unit);
        if (!target) continue;
        unit.repairTarget = target;
        unit.repairPathFor = 0;
      }
      const edge = this._repairEdgeDistance(unit, target);
      if (edge <= r.range) {
        if (unit.goal || unit.path) this.unitSystem.stopUnit(unit);
        // Update 8: repairs need wood or stone. When the store is empty, repairs stop.
        const wanted = r.ratePerSecond * dt * this._workSpeedMultiplier();
        let healed = wanted;
        if (this.shortages) {
          const paid = this.shortages.consumeRepair(target.type, wanted);
          if (paid <= 0) continue;
          healed = wanted * paid;
        }
        target.health = Math.min(target.maxHealth, target.health + healed);
        if (target.health >= target.maxHealth - 1e-6) {
          target.health = target.maxHealth;
          unit.repairTarget = null;
          unit.repairPathFor = 0;
        }
        const dx = target.x - unit.x;
        const dz = target.z - unit.z;
        if (Math.hypot(dx, dz) > 0.01) unit.facing = Math.atan2(dx, dz);
        continue;
      }
      if (unit.repairPathFor !== target.uid || (!unit.goal && !unit.path)) {
        const spot = this._repairSpot(unit, target);
        if (spot && this.unitSystem.moveToPoint(unit, spot.x, spot.z, this.nav)) {
          unit.repairPathFor = target.uid;
        }
      }
    }
  }

  // ---------- Worker assignment and job order ----------

  canAssign(building) {
    const def = this.types[building.type];
    if (!def || def.maxWorkers <= 0) return false;
    if (building.workers.length >= def.maxWorkers) return false;
    if (!building.completed) return Boolean(def.selfBuild && building.type === 'townHall');
    return true;
  }

  assignWorker(building) {
    if (!building) return { ok: false, reason: 'No building selected.' };
    const def = this.types[building.type];
    if (!def || def.maxWorkers <= 0) return { ok: false, reason: 'This building has no jobs.' };
    if (building.workers.length >= def.maxWorkers) {
      return { ok: false, reason: 'All worker slots are full.' };
    }
    if (!building.completed && !(def.selfBuild && building.type === 'townHall')) {
      return { ok: false, reason: 'Finish building it first.' };
    }
    const unit = this.civilians().find((candidate) =>
      candidate.employer === null && !candidate.following && !candidate.repairer &&
      !candidate.militia && !candidate.wounded && !candidate.hiding,
    );
    if (!unit) return { ok: false, reason: 'No free civilians.' };

    unit.employer = building;
    unit.workKey = null;
    unit.workSpot = null;
    unit.townJob = null;
    unit.wanderPause = null;
    unit.followRetry = 0;
    building.workers.push(unit);
    return { ok: true, unit };
  }

  unassignWorker(building) {
    if (!building || building.workers.length === 0) return { ok: false, reason: 'No workers here.' };
    const unit = building.workers.pop();
    unit.employer = null;
    unit.workKey = null;
    unit.workSpot = null;
    unit.townJob = null;
    unit.wanderPause = null;
    unit.followRetry = 0;
    this.unitSystem.stopUnit(unit);
    return { ok: true, unit };
  }

  moveJob(building, jobId, direction) {
    if (!building) return false;
    const index = building.jobOrder.indexOf(jobId);
    const next = index + (direction < 0 ? -1 : 1);
    if (index < 0 || next < 0 || next >= building.jobOrder.length) return false;
    const tmp = building.jobOrder[next];
    building.jobOrder[next] = building.jobOrder[index];
    building.jobOrder[index] = tmp;
    return true;
  }

  // ---------- Worker movement ----------

  _goToWorkSpot(unit, targetBuilding) {
    const key = `${targetBuilding.uid}:${unit.id}`;
    const w = this.t.worker;
    if (unit.workKey === key) {
      // If a passer-by nudged this worker off the spot, walk back and carry on.
      if (
        !unit.goal && !unit.path && unit.workSpot &&
        Math.hypot(unit.x - unit.workSpot.x, unit.z - unit.workSpot.z) > w.returnThreshold
      ) {
        this.unitSystem.moveToPoint(unit, unit.workSpot.x, unit.workSpot.z, this.nav);
      }
      return;
    }

    const baseRadius = Math.max(targetBuilding.width, targetBuilding.depth) / 2 + w.perimeterOffset;
    const start = (unit.id * 2.399) % TWO_PI;
    for (let ring = 0; ring < w.maxRings; ring++) {
      const radius = baseRadius + ring * w.ringStep;
      for (let k = 0; k < w.angles; k++) {
        const angle = (start + (k / w.angles) * TWO_PI + ring * 0.37) % TWO_PI;
        const x = targetBuilding.x + Math.cos(angle) * radius;
        const z = targetBuilding.z + Math.sin(angle) * radius;
        if (this.nav.blockReasonAt(x, z) !== null) continue;
        if (this.unitSystem.moveToPoint(unit, x, z, this.nav)) {
          unit.workKey = key;
          unit.workSpot = { x, z };
          return;
        }
      }
    }
  }

  _updateWorkerTargets() {
    for (const b of this.buildings) {
      for (let i = b.workers.length - 1; i >= 0; i--) {
        if (b.workers[i].employer !== b) b.workers.splice(i, 1);
      }
      for (const unit of b.workers) {
        if (!this._canWork(unit)) continue;
        const alloc = this.allocations.get(unit);
        const target = alloc && alloc.jobId === 'build' && alloc.site ? alloc.site : b;
        this._goToWorkSpot(unit, target);
      }
    }
  }

  // ---------- Frame update ----------

  update(dt) {
    this.time += dt;

    this._updateCaps();
    this._updateResearch(dt);
    this._updateSoldiers(dt);
    // Update 12: soldier growth, dropped weapons, season and hall milestones.
    this.records?.observe(dt);
    this._consume(dt);
    // Update 8: shortages, firewood use, spirit and work speed for this frame.
    this.shortages?.update(dt);
    // Update 9: town spirit from needs, buildings, weather and events.
    this.morale?.updateSpirit(dt);
    this._syncHomes();
    this._updateRaidBehavior(dt);
    this._assignJobs();
    this._applyWork(dt);
    this._updateNewcomers(dt);
    this._syncHomes();
    this._updateWorkerTargets();
    this._updateRepairers(dt);
    this._updateFollowers(dt);
    this._updateIdleWander(dt);
  }

  // Removes a building at once, such as a town hall lost later in the game.
  destroyBuilding(building) {
    if (!building) return false;
    const index = this.buildings.indexOf(building);
    if (index < 0) return false;

    for (const unit of building.workers.slice()) {
      if (unit.employer === building) {
        unit.employer = null;
        unit.workKey = null;
        unit.workSpot = null;
        unit.townJob = null;
        unit.wanderPause = null;
        if (!unit.following) this.unitSystem.stopUnit(unit);
      }
    }
    building.workers = [];
    this.allocations.clear();

    for (const unit of this._townUnits()) {
      if (unit.home === building) {
        unit.home = null;
        unit.wasHomeless = true;
        unit.wanderPause = null;
      }
      if (unit.followReturnEmployer === building) unit.followReturnEmployer = null;
      if (unit.militiaReturnEmployer === building) unit.militiaReturnEmployer = null;
      if (unit.repairTarget === building) {
        unit.repairTarget = null;
        unit.repairPathFor = 0;
      }
    }
    if (building.type === 'townHall') this._releaseRepairers();

    if (building.type === 'trainingCamp') {
      for (const unit of this._townUnits()) {
        if (unit.inTraining && unit.trainingCampUid === building.uid) {
          unit.inTraining = false;
          unit.trainingCampUid = 0;
          unit.trainingRemaining = 0;
          unit.trainingType = null;
          unit.workKey = null;
          unit.workSpot = null;
          this.unitSystem.stopUnit(unit);
        }
        if (unit.returningToWork && unit.returnCampUid === building.uid) {
          this.cancelReturning([unit]);
        }
      }
    }

    this.buildings.splice(index, 1);
    if (building.group && building.group.parent) building.group.parent.remove(building.group);
    this._syncHomes();
    return true;
  }

  // Handles a townsperson who died of wounds in battle.
  onUnitDied(unit) {
    if (!unit) return;
    if (unit.isKing) {
      this.handleKingLost();
      return;
    }
    const b = unit.employer;
    if (b) {
      const i = b.workers.indexOf(unit);
      if (i >= 0) b.workers.splice(i, 1);
      unit.employer = null;
    }
    const ri = this.repairers.indexOf(unit);
    if (ri >= 0) this.repairers.splice(ri, 1);
    this.allocations.delete(unit);
    unit.repairer = false;
    unit.repairTarget = null;
    unit.hiding = false;
    unit.hideGoal = null;
    unit.militia = false;
    unit.weapon = null;
    unit.inTraining = false;
    unit.trainingCampUid = 0;
    unit.trainingType = null;
    unit.returningToWork = false;
    unit.returningAt = null;
    unit.returnCampUid = 0;
    unit.soldierTargetId = null;
    unit.soldierChaseKey = null;
    unit.soldierGoal = null;
    this.unitSystem.setFollowing(unit, false);
    unit.followReturnEmployer = null;
    unit.militiaReturnEmployer = null;
    unit.townJob = null;
    unit.home = null;
  }

  // With no King, followers go back to work and no one can be asked to follow.
  handleKingLost() {
    const followers = this.followers();
    for (const unit of followers) {
      this.unitSystem.setFollowing(unit, false);
      unit.followRetry = 0;
      unit.wanderPause = null;
      unit.militiaTargetId = null;
      unit.militiaChaseKey = null;
      unit.chaseGoal = null;
      this.unitSystem.stopUnit(unit);
      if (unit.militia) {
        if (!unit.militiaReturnEmployer && unit.followReturnEmployer) {
          unit.militiaReturnEmployer = unit.followReturnEmployer;
        }
        unit.followReturnEmployer = null;
        continue;
      }
      const b = unit.followReturnEmployer;
      unit.followReturnEmployer = null;
      const def = b ? this.types[b.type] : null;
      if (b && this.buildings.includes(b) && def && def.maxWorkers > 0 && b.workers.length < def.maxWorkers) {
        unit.employer = b;
        unit.workKey = null;
        unit.workSpot = null;
        unit.townJob = null;
        b.workers.push(unit);
      }
    }
  }

  // ---------- Read-only summaries for the HUD ----------

  getSummary() {
    const housing = this._housing();
    const totalCivilians = this.civilians().length;
    const free = this.freeCivilians();
    const wounded = this.civilians().filter((unit) => unit.wounded).length;
    const militia = this._militia();
    const revealedResources = {};
    for (const key of Object.keys(this.resources)) {
      const revealTier = this.t.resources?.[key]?.revealTier ?? 1;
      revealedResources[key] = revealTier <= this.maxTier;
    }
    return {
      time: this.time,
      day: 1 + Math.floor(this.time / this.t.dayLengthSeconds),
      dayProgress: (this.time % this.t.dayLengthSeconds) / this.t.dayLengthSeconds,
      resources: { ...this.resources },
      caps: { ...this.jobCaps },
      revealedResources,
      maxTier: this.maxTier,
      hallTier: this.hallTier(),
      research: { activeId: this.research.activeId, remaining: Math.max(0, this.research.remaining) },
      foodUsePerDay: this._foodUsePerDay(),
      waterUsePerDay: this._waterUsePerDay(),
      civilians: { total: totalCivilians, free, followers: this.followers().length },
      housing,
      directControl: this.directControl,
      lodgeReady: this._lodgeReady(),
      soldiers: {
        total: this._soldiers().length,
        training: this.unitSystem.units.filter((u) => u.inTraining && !u.dead).length,
        returning: this.unitSystem.units.filter((u) => u.returningToWork && !u.dead).length,
      },
      militia: { count: militia.length, weapon: this.militiaWeapon(), wounded },
      hiding: this.civilians().filter((unit) => unit.hiding).length,
      repairers: this.repairers.length,
    };
  }

  getBuildingInfo(building) {
    const def = this.types[building.type];
    const lodgeReady = this._lodgeReady();
    const maxWorkers = def.maxWorkers;
    const workersEnabled = maxWorkers > 0 && (building.completed || (def.selfBuild && building.type === 'townHall'));
    const canAdd = workersEnabled && building.workers.length < maxWorkers && this.freeCivilians() > 0;
    const canRemove = workersEnabled && building.workers.length > 0;
    const health = building.health ?? def.health ?? 100;
    const maxHealth = building.maxHealth ?? def.health ?? 100;
    const healthNote = health < maxHealth - 1e-6 ? `${Math.ceil(health)} / ${maxHealth} health · ` : '';

    let assignHint = '';
    if (maxWorkers > 0 && !workersEnabled) assignHint = 'Finish building it first.';
    else if (workersEnabled && building.workers.length >= maxWorkers) assignHint = 'All worker slots are full.';
    else if (workersEnabled && this.freeCivilians() === 0) assignHint = 'No free civilians.';

    let hint;
    let note;
    let damInfo = null;
    if (!building.completed) {
      const percent = Math.min(100, Math.floor((building.buildProgress / def.buildWork) * 100));
      const count = building.type === 'townHall' ? building.workers.length : building.builderCount;
      const word = building.type === 'townHall'
        ? (count === 1 ? 'worker' : 'workers')
        : (count === 1 ? 'builder' : 'builders');
      if (building.type === 'townHall') {
        hint = `Building · ${percent}% · ${count} ${word}`;
        note = 'Add workers here to build the hall.';
      } else {
        hint = count > 0
          ? `Building · ${percent}% · ${count} ${word}`
          : `Building · ${percent}% · waiting for builders`;
        note = this.t.siteNeedsHallNote;
      }
    } else if (def.homes > 0) {
      hint = `${healthNote}Homes for ${this.houseHomes(building)} people.`;
      note = 'Homeless people get beds here first. Each upgrade adds beds and warmth, so less firewood is needed.';
    } else if (building.type === 'trainingCamp') {
      hint = `${healthNote}Training camp`;
      note = def.note || '';
    } else if (building.completed && this.land?.isDam?.(building)) {
      // Update 10: dam panel with lake and sluice status.
      damInfo = this.land.getDamInfo(building);
      hint = damInfo.hint;
      note = damInfo.note;
    } else if (def.defense || building.type === 'healer' || building.type === 'hospital') {
      const prefix = building.type === 'healer' ? 'Basic doctor · ' : building.type === 'hospital' ? 'Best care · ' : '';
      const burningText = building.burning ? 'Burning · ' : '';
      hint = `${burningText}${prefix}${Math.ceil(health)} / ${maxHealth} health`;
      if (building.type === 'healer') {
        const death = this.hasResearch('herbalCare')
          ? this.researchCfg.effects.herbalDeathChance
          : this.settings.combat.wounds.deathChanceWithHealer;
        const noCare = this.settings.combat.wounds.deathChanceNoCare;
        note = `Basic doctor: wounded people have a ${Math.round(death * 100)}% chance of dying instead of ${Math.round(noCare * 100)}%. Upgrades lower the chance of lasting injuries.`;
      } else if (building.type === 'hospital') {
        const death = this.settings.combat.wounds.deathChanceWithHospital;
        const noCare = this.settings.combat.wounds.deathChanceNoCare;
        note = `Best care: wounded people have a ${Math.round(death * 100)}% chance of dying instead of ${Math.round(noCare * 100)}%. Upgrades speed recovery and lower the chance of lasting injuries.`;
      } else {
        note = def.note || '';
      }
    } else if (building.type === 'meetingHall') {
      hint = `${healthNote}Work speed +${Math.round((def.workSpeedBonus || 0) * 100)}%.`;
      note = def.note || '';
    } else {
      hint = `${healthNote}${building.workers.length} / ${maxWorkers} workers`;
      if (building.type === 'storehouse' && building.workers.length > 0) {
        const bonus = def.storageBonus;
        note = `Adds storage: +${bonus.wood} wood, +${bonus.food} food, +${bonus.water} water.`;
      } else if (building.type === 'townHall') {
        note = `Tier ${building.tier || 1} of ${this.researchCfg.maxTier}. Open Research for upgrades. Assign workers or repairers. Call civilians to arms or stand them down.`;
      } else if (def.note) {
        note = def.note;
      } else {
        note = 'Workers take the top job that needs doing.';
      }
    }

    let hall = null;
    if (building.type === 'townHall') {
      const able = this._ableForMilitia();
      const militiaUnits = able.filter((unit) => unit.militia);
      const nonSpear = able.filter((unit) => !unit.militia || unit.weapon !== 'spears').length;
      const spearCost = nonSpear * this.settings.combat.militia.spearWoodCost;
      const maxRepairers = this.settings.combat.repair.maxRepairers;
      const free = this.freeCivilians();
      hall = {
        isHall: true,
        tier: building.tier || 1,
        maxTier: this.researchCfg.maxTier,
        repairers: this.repairers.length,
        maxRepairers,
        canAddRepairer: building.completed && this.repairers.length < maxRepairers && free > 0,
        canRemoveRepairer: this.repairers.length > 0,
        addRepairerHint: !building.completed
          ? 'Finish the town hall first.'
          : this.repairers.length >= maxRepairers
            ? 'All repairer slots are full.'
            : free === 0 ? 'No free civilians.' : 'Assign a free civilian to repair damaged buildings',
        militia: militiaUnits.length,
        militiaWeapon: this.militiaWeapon(),
        wounded: this.civilians().filter((unit) => unit.wounded).length,
        canCallTools: able.some((unit) => !unit.militia || unit.weapon !== 'tools'),
        canCallSpears: nonSpear > 0 && this.resources.wood + 1e-6 >= spearCost,
        spearCost,
        canStandDown: militiaUnits.length > 0,
      };
    }

    const jobs = (building.completed || building.type === 'townHall') ? building.jobOrder.map((id) => {
      const locked = id === 'build' && !this._canUseBuildJob(building, lodgeReady);
      return {
        id,
        label: this.t.jobs[id]?.label || id,
        count: building.jobCounts[id] || 0,
        locked,
        lockedNote: locked ? this.t.buildJobLockedNote : '',
      };
    }) : [];

    return {
      uid: building.uid,
      type: building.type,
      label: def.label,
      completed: building.completed,
      hint,
      note,
      workersEnabled,
      workers: building.workers.length,
      maxWorkers,
      canAdd,
      canRemove,
      assignHint,
      jobs,
      homes: def.homes,
      health: Math.max(0, Math.ceil(building.health ?? maxHealth)),
      maxHealth,
      hall,
      sluice: damInfo,
      upgrade: this.getBuildingUpgradeInfo(building),
    };
  }
}
