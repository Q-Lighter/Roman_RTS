import { createPlacedBuilding, updateConstructionVisual } from './buildings.js';

// Capture, restore and validate a complete game snapshot.
// Everything needed to carry on exactly is here: buildings and rotation, every person
// with health, jobs and followers, the shared stores, day and time, and Roman attacks
// including one in progress.

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function integer(value) {
  return finite(value) && Number.isInteger(value);
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function point(value) {
  return plainObject(value) && finite(value.x) && finite(value.z) ? { x: value.x, z: value.z } : null;
}

function uidOf(building) {
  return building && finite(building.uid) ? building.uid : null;
}

function copyPoint(value) {
  return value ? { x: value.x, z: value.z } : null;
}

export function summarizeSnapshot(snapshot, settings) {
  const dayLength = settings.town.dayLengthSeconds;
  const day = 1 + Math.floor(snapshot.town.time / dayLength);
  return {
    day,
    time: snapshot.town.time,
    people: snapshot.units.filter((unit) => unit.kind !== 'roman').length,
    buildings: snapshot.buildings.length,
    wave: snapshot.combat.wave,
  };
}

export function captureSnapshot({ town, combat, unitSystem, state, settings }) {
  const units = unitSystem.units.map((unit) => ({
    id: unit.id,
    personNumber: unit.personNumber,
    kind: unit.kind,
    x: unit.x,
    z: unit.z,
    facing: finite(unit.facing) ? unit.facing : 0,
    bobPhase: finite(unit.bobPhase) ? unit.bobPhase : 0,
    bobOffset: finite(unit.bobOffset) ? unit.bobOffset : 0,
    health: unit.health,
    maxHealth: unit.maxHealth,
    damage: finite(unit.damage) ? unit.damage : 0,
    speed: unit.speed,
    wounded: Boolean(unit.wounded),
    recoverAt: finite(unit.recoverAt) ? unit.recoverAt : 0,
    lastDamagedAt: finite(unit.lastDamagedAt) ? unit.lastDamagedAt : null,
    path: Array.isArray(unit.path) ? unit.path.map(copyPoint) : null,
    pathIndex: finite(unit.pathIndex) ? unit.pathIndex : 0,
    goal: point(unit.goal),
    moving: Boolean(unit.moving),
    employer: uidOf(unit.employer),
    workKey: unit.workKey ?? null,
    workSpot: point(unit.workSpot),
    home: uidOf(unit.home),
    wasHomeless: Boolean(unit.wasHomeless),
    following: Boolean(unit.following),
    followReturnEmployer: uidOf(unit.followReturnEmployer),
    followRetry: finite(unit.followRetry) ? unit.followRetry : 0,
    wanderPause: finite(unit.wanderPause) ? unit.wanderPause : null,
    hiding: Boolean(unit.hiding),
    hideGoal: point(unit.hideGoal),
    hideThinkAt: finite(unit.hideThinkAt) ? unit.hideThinkAt : 0,
    militia: Boolean(unit.militia),
    weapon: unit.weapon ?? null,
    repairer: Boolean(unit.repairer),
    repairTarget: uidOf(unit.repairTarget),
    repairPathFor: finite(unit.repairPathFor) ? unit.repairPathFor : 0,
    militiaReturnEmployer: uidOf(unit.militiaReturnEmployer),
    militiaTargetId: finite(unit.militiaTargetId) ? unit.militiaTargetId : null,
    militiaChaseKey: unit.militiaChaseKey ?? null,
    chaseGoal: point(unit.chaseGoal),
    attackTimer: finite(unit.attackTimer) ? unit.attackTimer : 0,
    thinkTimer: finite(unit.thinkTimer) ? unit.thinkTimer : 0,
    flowDir: point(unit.flowDir),
    breachUid: finite(unit.breachUid) ? unit.breachUid : 0,
    targetKind: unit.targetKind ?? null,
    targetUid: finite(unit.targetUid) ? unit.targetUid : 0,
  }));

  const buildings = state.buildings.map((b) => ({
    uid: b.uid,
    type: b.type,
    x: b.x,
    z: b.z,
    rotation: b.rotation ?? 0,
    gx: b.gx,
    gz: b.gz,
    footprint: { w: b.footprint.w, d: b.footprint.d },
    width: b.width,
    depth: b.depth,
    baseY: b.baseY,
    completed: Boolean(b.completed),
    buildProgress: finite(b.buildProgress) ? b.buildProgress : 0,
    builders: finite(b.builders) ? b.builders : 0,
    builderCount: finite(b.builderCount) ? b.builderCount : 0,
    finishedAt: finite(b.finishedAt) ? b.finishedAt : null,
    health: b.health,
    maxHealth: b.maxHealth,
    jobOrder: Array.isArray(b.jobOrder) ? b.jobOrder.slice() : [],
    workers: b.workers.map((unit) => unit.id),
  }));

  return {
    town: {
      time: town.time,
      resources: { ...town.resources },
      newcomerTimer: finite(town.newcomerTimer) ? town.newcomerTimer : 0,
      uidCounter: town.uidCounter,
      directControl: Boolean(town.directControl),
      repairers: town.repairers.map((unit) => unit.id),
      raidActive: Boolean(town.raidActive),
    },
    units,
    unitCounters: {
      nextId: unitSystem.nextId,
      personIndex: unitSystem.personIndex,
      romanIndex: unitSystem.romanIndex,
    },
    buildings,
    combat: {
      wave: combat.wave,
      nextWaveTime: combat.nextWaveTime,
      nextGapDays: finite(combat.nextGapDays) ? combat.nextGapDays : null,
      warningWasActive: Boolean(combat.warningWasActive),
      spawnSideIndex: combat.spawnSideIndex,
      spawnOffset: combat.spawnOffset,
      kingFallen: Boolean(combat.kingFallen),
      hadCompletedHall: Boolean(combat.hadCompletedHall),
      hallLostAt: finite(combat.hallLostAt) ? combat.hallLostAt : null,
      prevHallExists: Boolean(combat.prevHallExists),
    },
    settingsDayLength: settings.town.dayLengthSeconds,
  };
}

export function applySnapshot(snapshot, { town, combat, unitSystem, nav, state, scene, settings }) {
  // Empty the current world.
  for (const unit of unitSystem.units.slice()) unitSystem.removeUnit(unit);
  unitSystem.personIndex = 0;
  unitSystem.romanIndex = 0;
  unitSystem.nextId = 0;
  for (const b of state.buildings.slice()) {
    if (b.group && b.group.parent) b.group.parent.remove(b.group);
  }
  state.buildings.length = 0;
  for (const type of Object.keys(state.counts)) state.counts[type] = 0;
  town.allocations = new Map();
  town.repairers = [];
  town.raidActive = false;
  town.jobCaps = { ...town.t.baseStorage };
  state.gameOver = false;
  state.selection.clear();
  state.selectedBuilding = null;
  state.buildMode = null;
  state.previewResult = null;
  state.buildRotation = 0;

  // Buildings first, in their original order and rotation.
  for (const sb of snapshot.buildings) {
    const placement = {
      x: sb.x,
      z: sb.z,
      rot: sb.rotation,
      gx: sb.gx,
      gz: sb.gz,
      w: sb.footprint.w,
      d: sb.footprint.d,
      width: sb.width,
      depth: sb.depth,
      baseY: sb.baseY,
    };
    const building = createPlacedBuilding(sb.type, placement, settings);
    building.group.userData.building = building;
    town.registerBuilding(building);
    building.uid = sb.uid;
    building.completed = sb.completed;
    building.buildProgress = sb.buildProgress;
    building.builders = sb.builders;
    building.builderCount = sb.builderCount;
    building.finishedAt = sb.finishedAt;
    building.maxHealth = sb.maxHealth;
    building.health = sb.health;
    building.jobOrder = sb.jobOrder.slice();
    building.jobCounts = {};
    for (const job of building.jobOrder) building.jobCounts[job] = 0;
    building.workers = [];
    updateConstructionVisual(building, settings);
    scene.add(building.group);
    state.counts[sb.type] = (state.counts[sb.type] || 0) + 1;
  }
  nav.setBuildings(state.buildings);

  // People and Romans.
  const unitsById = new Map();
  for (const su of snapshot.units) {
    const index = su.kind === 'king' ? 0 : su.personNumber;
    const unit = unitSystem._addUnit(su.kind, su.x, su.z, index);
    unit.id = su.id;
    unit.personNumber = su.personNumber;
    unit.facing = su.facing;
    unit.bobPhase = su.bobPhase;
    unit.bobOffset = su.bobOffset;
    unit.health = su.health;
    unit.maxHealth = su.maxHealth;
    unit.damage = su.damage;
    unit.speed = su.speed;
    unit.wounded = su.wounded;
    unit.recoverAt = su.recoverAt;
    unit.lastDamagedAt = su.lastDamagedAt === null ? -Infinity : su.lastDamagedAt;
    unit.path = su.path ? su.path.map(copyPoint) : null;
    unit.pathIndex = su.pathIndex;
    unit.goal = copyPoint(su.goal);
    unit.moving = su.moving;
    unit.workKey = su.workKey;
    unit.workSpot = copyPoint(su.workSpot);
    unit.wasHomeless = su.wasHomeless;
    unit.followRetry = su.followRetry;
    unit.wanderPause = su.wanderPause;
    unit.hiding = su.hiding;
    unit.hideGoal = copyPoint(su.hideGoal);
    unit.hideThinkAt = su.hideThinkAt;
    unit.militia = su.militia;
    unit.repairer = su.repairer;
    unit.repairPathFor = su.repairPathFor;
    unit.militiaTargetId = su.militiaTargetId;
    unit.militiaChaseKey = su.militiaChaseKey;
    unit.chaseGoal = copyPoint(su.chaseGoal);
    unit.attackTimer = su.attackTimer;
    unit.thinkTimer = su.thinkTimer;
    unit.flowDir = copyPoint(su.flowDir);
    unit.breachUid = su.breachUid;
    unit.targetKind = su.targetKind;
    unit.targetUid = su.targetUid;
    unitsById.set(unit.id, unit);
    unit._savedRefs = su;
  }

  const buildingsByUid = new Map(state.buildings.map((b) => [b.uid, b]));
  for (const unit of unitsById.values()) {
    const su = unit._savedRefs;
    delete unit._savedRefs;
    unit.employer = su.employer !== null ? buildingsByUid.get(su.employer) || null : null;
    unit.home = su.home !== null ? buildingsByUid.get(su.home) || null : null;
    unit.followReturnEmployer = su.followReturnEmployer !== null
      ? buildingsByUid.get(su.followReturnEmployer) || null : null;
    unit.militiaReturnEmployer = su.militiaReturnEmployer !== null
      ? buildingsByUid.get(su.militiaReturnEmployer) || null : null;
    unit.repairTarget = su.repairTarget !== null ? buildingsByUid.get(su.repairTarget) || null : null;
    unitSystem.setFollowing(unit, su.following);
    unitSystem.setWeapon(unit, su.weapon);
    unitSystem.setSelected(unit, false);
    unitSystem._syncTransform(unit);
  }

  for (const sb of snapshot.buildings) {
    const building = buildingsByUid.get(sb.uid);
    building.workers = sb.workers.map((id) => unitsById.get(id)).filter(Boolean);
  }

  town.time = snapshot.town.time;
  town.resources = { ...snapshot.town.resources };
  town.newcomerTimer = snapshot.town.newcomerTimer;
  town.uidCounter = snapshot.town.uidCounter;
  town.directControl = snapshot.town.directControl;
  town.raidActive = snapshot.town.raidActive;
  town.repairers = snapshot.town.repairers.map((id) => unitsById.get(id)).filter(Boolean);
  town._updateCaps();

  unitSystem.nextId = snapshot.unitCounters.nextId;
  unitSystem.personIndex = snapshot.unitCounters.personIndex;
  unitSystem.romanIndex = snapshot.unitCounters.romanIndex;

  const sc = snapshot.combat;
  combat.wave = sc.wave;
  combat.nextWaveTime = sc.nextWaveTime;
  combat.nextGapDays = sc.nextGapDays;
  combat.warningWasActive = sc.warningWasActive;
  combat.spawnSideIndex = sc.spawnSideIndex;
  combat.spawnOffset = sc.spawnOffset;
  combat.kingFallen = sc.kingFallen;
  combat.hadCompletedHall = sc.hadCompletedHall;
  combat.hallLostAt = sc.hallLostAt;
  combat.prevHallExists = sc.prevHallExists;
  combat.gameOver = false;
  combat.gameOverReason = '';
  combat.firstAttackTime = (settings.combat.waves.firstAttackDay - 1) * settings.town.dayLengthSeconds;
  combat.flows.clear();
  combat.flowsSignature = '';
  combat._romanMap.clear();
  combat._resourceTargets = [];
  combat.raidWasActive = snapshot.town.raidActive;

  return { ok: true };
}

// ---------- Validation ----------

function validatePoint(value, path, label) {
  if (value === null) return null;
  if (!plainObject(value) || !finite(value.x) || !finite(value.z)) return `${label}: not a point`;
  return null;
}

function validateBuilding(sb, settings, index) {
  const where = `building ${index}`;
  if (!plainObject(sb)) return `${where}: not an object`;
  const def = settings.buildings.types[sb.type];
  if (!def) return `${where}: unknown type`;
  if (!integer(sb.uid) || sb.uid <= 0) return `${where}: bad uid`;
  for (const key of ['x', 'z', 'width', 'depth', 'baseY', 'health', 'maxHealth', 'buildProgress']) {
    if (!finite(sb[key])) return `${where}: bad ${key}`;
  }
  if (sb.maxHealth <= 0 || sb.health < 0 || sb.health > sb.maxHealth + 1e-6) return `${where}: bad health`;
  if (sb.width <= 0 || sb.depth <= 0) return `${where}: bad size`;
  if (!integer(sb.rotation) || sb.rotation < 0 || sb.rotation >= settings.buildings.rotationSteps) {
    return `${where}: bad rotation`;
  }
  if (!integer(sb.gx) || !integer(sb.gz)) return `${where}: bad grid cell`;
  if (!plainObject(sb.footprint) || !integer(sb.footprint.w) || !integer(sb.footprint.d) ||
    sb.footprint.w <= 0 || sb.footprint.d <= 0) return `${where}: bad footprint`;
  if (!finite(sb.buildProgress) || sb.buildProgress < 0) return `${where}: bad buildProgress`;
  if (!integer(sb.builders) || sb.builders < 0) return `${where}: bad builders`;
  if (!integer(sb.builderCount) || sb.builderCount < 0) return `${where}: bad builderCount`;
  if (!(sb.finishedAt === null || finite(sb.finishedAt))) return `${where}: bad finishedAt`;
  if (typeof sb.completed !== 'boolean') return `${where}: bad completed`;
  if (!Array.isArray(sb.jobOrder) || sb.jobOrder.length !== def.jobs.length) return `${where}: bad jobOrder`;
  const seenJobs = new Set();
  for (const job of sb.jobOrder) {
    if (typeof job !== 'string' || !def.jobs.includes(job) || seenJobs.has(job)) return `${where}: bad jobOrder`;
    seenJobs.add(job);
  }
  if (!Array.isArray(sb.workers) || sb.workers.length > def.maxWorkers) return `${where}: bad workers`;
  return null;
}

function validateUnit(su, settings, index) {
  const where = `unit ${index}`;
  if (!plainObject(su)) return `${where}: not an object`;
  if (!['king', 'person', 'roman'].includes(su.kind)) return `${where}: unknown kind`;
  if (!integer(su.id) || su.id < 0) return `${where}: bad id`;
  if (!integer(su.personNumber) || su.personNumber < 0) return `${where}: bad personNumber`;
  for (const key of ['x', 'z', 'facing', 'bobPhase', 'bobOffset', 'health', 'maxHealth', 'damage', 'speed',
    'recoverAt', 'followRetry', 'hideThinkAt', 'repairPathFor', 'attackTimer', 'thinkTimer']) {
    if (!finite(su[key])) return `${where}: bad ${key}`;
  }
  if (su.maxHealth <= 0 || su.health < 0 || su.health > su.maxHealth + 1e-6) return `${where}: bad health`;
  if (su.damage < 0 || su.speed <= 0) return `${where}: bad combat stats`;
  for (const key of ['wounded', 'moving', 'wasHomeless', 'following', 'hiding', 'militia', 'repairer']) {
    if (typeof su[key] !== 'boolean') return `${where}: bad ${key}`;
  }
  if (!(su.lastDamagedAt === null || finite(su.lastDamagedAt))) return `${where}: bad lastDamagedAt`;
  if (!(su.wanderPause === null || finite(su.wanderPause))) return `${where}: bad wanderPause`;
  if (!(su.weapon === null || su.weapon === 'tools' || su.weapon === 'spears')) return `${where}: bad weapon`;
  if ((su.weapon === null) === su.militia) return `${where}: weapon and militia mismatch`;
  if (!(su.militiaTargetId === null || integer(su.militiaTargetId))) return `${where}: bad militiaTargetId`;
  if (!(su.targetKind === null || ['king', 'hall', 'resources', 'building'].includes(su.targetKind))) {
    return `${where}: bad targetKind`;
  }
  if (!integer(su.targetUid) || su.targetUid < 0) return `${where}: bad targetUid`;
  if (!integer(su.breachUid) || su.breachUid < 0) return `${where}: bad breachUid`;
  if (!(su.workKey === null || typeof su.workKey === 'string')) return `${where}: bad workKey`;
  if (!(su.militiaChaseKey === null || typeof su.militiaChaseKey === 'string')) return `${where}: bad militiaChaseKey`;
  for (const key of ['employer', 'home', 'followReturnEmployer', 'militiaReturnEmployer', 'repairTarget']) {
    if (!(su[key] === null || (integer(su[key]) && su[key] > 0))) return `${where}: bad ${key}`;
  }
  if (su.path !== null) {
    if (!Array.isArray(su.path) || su.path.length > 4096) return `${where}: bad path`;
    for (const p of su.path) {
      const err = validatePoint(p, false, where);
      if (err || p === null) return `${where}: bad path`;
    }
  }
  if (!integer(su.pathIndex) || su.pathIndex < 0) return `${where}: bad pathIndex`;
  for (const key of ['goal', 'workSpot', 'hideGoal', 'chaseGoal', 'flowDir']) {
    const err = validatePoint(su[key], true, `${where}.${key}`);
    if (err) return err;
  }
  return null;
}

export function validateSnapshot(snapshot, settings) {
  const fail = (error) => ({ ok: false, error });
  if (!plainObject(snapshot)) return fail('save has no game state');
  if (!plainObject(snapshot.town)) return fail('save has no town');
  if (!Array.isArray(snapshot.units)) return fail('save has no people list');
  if (!Array.isArray(snapshot.buildings)) return fail('save has no building list');
  if (!plainObject(snapshot.unitCounters)) return fail('save has no unit counters');
  if (!plainObject(snapshot.combat)) return fail('save has no Roman state');
  if (snapshot.units.length > 2000 || snapshot.buildings.length > 500) return fail('save is too large');

  const t = snapshot.town;
  if (!finite(t.time) || t.time < 0) return fail('town time is not valid');
  if (!finite(t.newcomerTimer) || t.newcomerTimer < 0) return fail('newcomer timer is not valid');
  if (!integer(t.uidCounter) || t.uidCounter < 1) return fail('building counter is not valid');
  if (typeof t.directControl !== 'boolean' || typeof t.raidActive !== 'boolean') return fail('town flags are not valid');
  if (!plainObject(t.resources)) return fail('stores are not valid');
  for (const resource of ['wood', 'food', 'water']) {
    if (!finite(t.resources[resource]) || t.resources[resource] < 0) return fail('stores are not valid');
  }
  for (const [key, value] of Object.entries(t.resources)) {
    if (!finite(value) || value < 0) return fail(`store ${key} is not valid`);
  }
  if (!Array.isArray(t.repairers) || t.repairers.length > settings.combat.repair.maxRepairers) {
    return fail('repairers are not valid');
  }

  const buildingIds = new Set();
  let maxBuildingUid = 0;
  for (let i = 0; i < snapshot.buildings.length; i++) {
    const sb = snapshot.buildings[i];
    const err = validateBuilding(sb, settings, i);
    if (err) return fail(err);
    if (buildingIds.has(sb.uid)) return fail('duplicate building');
    buildingIds.add(sb.uid);
    maxBuildingUid = Math.max(maxBuildingUid, sb.uid);
  }
  if (t.uidCounter <= maxBuildingUid) return fail('building counter is behind');

  const unitById = new Map();
  let maxUnitId = -1;
  for (let i = 0; i < snapshot.units.length; i++) {
    const su = snapshot.units[i];
    const err = validateUnit(su, settings, i);
    if (err) return fail(err);
    if (unitById.has(su.id)) return fail('duplicate unit id');
    unitById.set(su.id, su);
    maxUnitId = Math.max(maxUnitId, su.id);
  }
  if (snapshot.units.filter((u) => u.kind === 'king').length > 1) return fail('too many kings');

  const u = snapshot.unitCounters;
  if (!integer(u.nextId) || u.nextId <= maxUnitId) return fail('unit counter is not valid');
  if (!integer(u.personIndex) || u.personIndex < 0) return fail('person counter is not valid');
  if (!integer(u.romanIndex) || u.romanIndex < 0) return fail('Roman counter is not valid');

  const buildingsByUid = new Map(snapshot.buildings.map((b) => [b.uid, b]));
  for (const b of snapshot.buildings) {
    if (!Array.isArray(b.workers)) return fail('building workers are not valid');
    const seen = new Set();
    for (const id of b.workers) {
      if (!integer(id) || seen.has(id)) return fail('building workers are not valid');
      seen.add(id);
      const unit = unitById.get(id);
      if (!unit || unit.kind !== 'person' || unit.employer !== b.uid) return fail('worker link is broken');
    }
  }
  const repairSeen = new Set();
  for (const id of t.repairers) {
    if (!integer(id) || repairSeen.has(id)) return fail('repairer link is broken');
    repairSeen.add(id);
    const unit = unitById.get(id);
    if (!unit || unit.kind !== 'person' || !unit.repairer) return fail('repairer link is broken');
  }
  for (const unit of snapshot.units) {
    for (const key of ['employer', 'followReturnEmployer', 'militiaReturnEmployer', 'repairTarget', 'home']) {
      const uid = unit[key];
      if (uid !== null) {
        if (!buildingsByUid.has(uid)) return fail(`${key} link is broken`);
        if (unit.kind === 'roman') return fail('Roman has a building link');
      }
    }
    if (unit.employer !== null) {
      const b = buildingsByUid.get(unit.employer);
      if (!b.workers.includes(unit.id)) return fail('worker link is broken');
      if (unit.kind !== 'person') return fail('worker is not a townsperson');
    }
    if (unit.repairTarget !== null && unit.kind !== 'person') return fail('repairer is not a townsperson');
    if (unit.militiaTargetId !== null) {
      const target = unitById.get(unit.militiaTargetId);
      if (!target || target.kind !== 'roman') return fail('militia target link is broken');
    }
    if (unit.targetKind !== null && unit.kind !== 'roman') return fail('townsfolk has a Roman target');
    if (unit.kind === 'roman' && unit.hiding) return fail('Roman is hiding');
  }

  const c = snapshot.combat;
  if (!integer(c.wave) || c.wave < 0) return fail('wave is not valid');
  if (!finite(c.nextWaveTime) || c.nextWaveTime < 0) return fail('next attack time is not valid');
  if (!(c.nextGapDays === null || (finite(c.nextGapDays) && c.nextGapDays >= 0))) return fail('wave gap is not valid');
  for (const key of ['warningWasActive', 'kingFallen', 'hadCompletedHall', 'prevHallExists']) {
    if (typeof c[key] !== 'boolean') return fail(`Roman flag ${key} is not valid`);
  }
  if (!integer(c.spawnSideIndex)) return fail('spawn side is not valid');
  if (!integer(c.spawnOffset) || c.spawnOffset < 0) return fail('spawn offset is not valid');
  if (!(c.hallLostAt === null || (finite(c.hallLostAt) && c.hallLostAt >= 0))) return fail('hall deadline is not valid');
  if (snapshot.settingsDayLength !== undefined && snapshot.settingsDayLength !== settings.town.dayLengthSeconds) {
    return fail('save uses a different day length');
  }
  return { ok: true, error: null };
}
