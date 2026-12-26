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
    this.callbacks = callbacks;

    this.time = 0;
    this.resources = { ...this.t.starting };
    this.jobCaps = { ...this.t.baseStorage };
    this.allocations = new Map();
    this.newcomerTimer = 0;
    this.uidCounter = 1;
  }

  // ---------- Placement and costs ----------

  registerBuilding(building) {
    building.uid = this.uidCounter++;
    building.completed = false;
    building.buildProgress = 0;
    building.builders = 0;
    building.builderCount = 0;
    building.finishedAt = null;
    building.workers = [];
    building.jobOrder = this.types[building.type].jobs.slice();
    building.jobCounts = {};
    for (const job of building.jobOrder) building.jobCounts[job] = 0;
    updateConstructionVisual(building, this.settings);
    this.buildings.push(building);
    return building;
  }

  // Town rules checked with the grid check: one hall, hall first, and cost.
  checkBuild(typeId) {
    const def = this.types[typeId];
    if (!def) return { ok: false, reason: 'Unknown building.' };

    if (def.unique && this.buildings.some((b) => b.type === typeId)) {
      return { ok: false, reason: `Only one ${def.label.toLowerCase()} is allowed.` };
    }
    if (typeId !== 'townHall' && !this.buildings.some((b) => b.type === 'townHall')) {
      return { ok: false, reason: 'Place the town hall first.' };
    }
    for (const [resource, amount] of Object.entries(def.cost)) {
      if (this.resources[resource] + 1e-6 < amount) {
        return { ok: false, reason: `Not enough ${resource} (need ${amount}).` };
      }
    }
    return { ok: true, reason: null };
  }

  payCost(typeId) {
    const cost = this.types[typeId].cost;
    for (const [resource, amount] of Object.entries(cost)) {
      this.resources[resource] = Math.max(0, this.resources[resource] - amount);
    }
  }

  // ---------- People and housing ----------

  civilians() {
    return this.unitSystem.units.filter((unit) => !unit.isKing);
  }

  freeCivilians() {
    return this.civilians().filter((unit) => unit.employer === null).length;
  }

  _peopleCount() {
    return this.unitSystem.units.length;
  }

  _housing() {
    let beds = 0;
    for (const b of this.buildings) {
      if (b.type === 'house' && b.completed) beds += this.types.house.homes;
    }
    const people = this._peopleCount();
    return { beds, people, homeless: Math.max(0, people - beds), spare: Math.max(0, beds - people) };
  }

  _foodUsePerDay() {
    return this._peopleCount() * this.t.foodPerPersonPerDay;
  }

  _waterUsePerDay() {
    return this._peopleCount() * this.t.waterPerPersonPerDay;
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
      if (b.type !== 'storehouse' || !b.completed || b.workers.length === 0) continue;
      const bonus = this.types.storehouse.storageBonus;
      for (const [resource, amount] of Object.entries(bonus)) caps[resource] += amount;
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
          } else {
            const jobDef = this.t.jobs[jobId];
            if (
              jobDef &&
              jobDef.produces &&
              this.resources[jobDef.produces] < caps[jobDef.produces] - 1e-6
            ) {
              chosen = { jobId, produces: jobDef.produces, perDay: jobDef.perWorkerPerDay };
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
  }

  _applyWork(dt) {
    const perDay = dt / this.t.dayLengthSeconds;

    for (const alloc of this.allocations.values()) {
      if (alloc.produces) {
        this.resources[alloc.produces] += alloc.perDay * perDay;
      }
    }
    for (const resource of Object.keys(this.resources)) {
      if (this.resources[resource] > this.jobCaps[resource]) {
        this.resources[resource] = this.jobCaps[resource];
      }
    }

    const workPerBuilder = this.t.builders.speed * dt;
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
      this.callbacks.notify?.(`${def.label} finished.`, 'info');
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
    const unit = this.civilians().find((candidate) => candidate.employer === null);
    if (!unit) return { ok: false, reason: 'No free civilians.' };

    unit.employer = building;
    unit.workKey = null;
    unit.townJob = null;
    building.workers.push(unit);
    return { ok: true, unit };
  }

  unassignWorker(building) {
    if (!building || building.workers.length === 0) return { ok: false, reason: 'No workers here.' };
    const unit = building.workers.pop();
    unit.employer = null;
    unit.workKey = null;
    unit.townJob = null;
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
    if (unit.workKey === key) return;

    const w = this.t.worker;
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
    this._consume(dt);
    this._assignJobs();
    this._applyWork(dt);
    this._updateNewcomers(dt);
    this._updateWorkerTargets();
  }

  // ---------- Read-only summaries for the HUD ----------

  getSummary() {
    const housing = this._housing();
    const totalCivilians = this.civilians().length;
    let assigned = 0;
    for (const b of this.buildings) assigned += b.workers.length;
    return {
      time: this.time,
      day: 1 + Math.floor(this.time / this.t.dayLengthSeconds),
      dayProgress: (this.time % this.t.dayLengthSeconds) / this.t.dayLengthSeconds,
      resources: { ...this.resources },
      caps: { ...this.jobCaps },
      foodUsePerDay: this._foodUsePerDay(),
      waterUsePerDay: this._waterUsePerDay(),
      civilians: { total: totalCivilians, free: totalCivilians - assigned },
      housing,
      lodgeReady: this._lodgeReady(),
    };
  }

  getBuildingInfo(building) {
    const def = this.types[building.type];
    const lodgeReady = this._lodgeReady();
    const maxWorkers = def.maxWorkers;
    const workersEnabled = maxWorkers > 0 && (building.completed || (def.selfBuild && building.type === 'townHall'));
    const canAdd = workersEnabled && building.workers.length < maxWorkers && this.freeCivilians() > 0;
    const canRemove = workersEnabled && building.workers.length > 0;

    let assignHint = '';
    if (maxWorkers > 0 && !workersEnabled) assignHint = 'Finish building it first.';
    else if (workersEnabled && building.workers.length >= maxWorkers) assignHint = 'All worker slots are full.';
    else if (workersEnabled && this.freeCivilians() === 0) assignHint = 'No free civilians.';

    let hint;
    let note;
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
      hint = `Homes for ${def.homes} people.`;
      note = 'Homeless people get beds here first.';
    } else {
      hint = `${building.workers.length} / ${maxWorkers} workers`;
      if (building.type === 'storehouse' && building.workers.length > 0) {
        const bonus = def.storageBonus;
        note = `Adds storage: +${bonus.wood} wood, +${bonus.food} food, +${bonus.water} water.`;
      } else {
        note = 'Workers take the top job that needs doing.';
      }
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
    };
  }
}
