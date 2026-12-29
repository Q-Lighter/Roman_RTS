import { createPlacedBuilding, updateConstructionVisual } from './buildings.js';
import { decodeExplored } from './fog.js';
import { validateLandState } from './land.js';
import { validateRecordsState } from './records.js';
import { validateFormationsRaw, validateFormationsState } from './formations.js';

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
    people: snapshot.units.filter((unit) => unit.kind !== 'roman' && unit.kind !== 'romanScout').length,
    buildings: snapshot.buildings.length,
    wave: snapshot.combat.wave,
  };
}

export function captureSnapshot({ town, combat, unitSystem, state, settings, fog, scouting, camps, weather, shortages, morale, land, records, formations, savedGroups, tutorial = null }) {
  const liveUnitIds = new Set(unitSystem.units.map((unit) => unit.id));
  const liveBuildingIds = new Set(state.buildings.map((building) => building.uid));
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
    militiaTargetId: finite(unit.militiaTargetId) && liveUnitIds.has(unit.militiaTargetId)
      ? unit.militiaTargetId : null,
    militiaChaseKey: unit.militiaChaseKey ?? null,
    chaseGoal: point(unit.chaseGoal),
    attackTimer: finite(unit.attackTimer) ? unit.attackTimer : 0,
    thinkTimer: finite(unit.thinkTimer) ? unit.thinkTimer : 0,
    flowDir: point(unit.flowDir),
    breachUid: finite(unit.breachUid) ? unit.breachUid : 0,
    targetKind: unit.targetKind ?? null,
    targetUid: finite(unit.targetUid) ? unit.targetUid : 0,
    // Update 5 scouting fields (absent in old saves).
    scoutMode: unit.kind === 'scout' ? unit.scoutMode : null,
    scoutState: (unit.isScout || unit.isRomanScout) ? unit.scoutState : null,
    scoutTarget: point(unit.scoutTarget),
    scoutObserveUntil: finite(unit.scoutObserveUntil) ? unit.scoutObserveUntil : null,
    scoutSpotted: Boolean(unit.scoutSpotted),
    scoutReturnPoint: point(unit.scoutReturnPoint),
    scoutWaypointIndex: integer(unit.scoutWaypointIndex) ? unit.scoutWaypointIndex : 0,
    scoutPending: Array.isArray(unit.scoutPending)
      ? unit.scoutPending.map((p) => ({ uid: p.uid, type: p.type, x: p.x, z: p.z, seenAt: p.seenAt }))
      : [],
    scoutPendingKing: unit.scoutPendingKing
      ? { x: unit.scoutPendingKing.x, z: unit.scoutPendingKing.z, seenAt: unit.scoutPendingKing.seenAt }
      : null,
    chaseScoutId: finite(unit.chaseScoutId) ? unit.chaseScoutId : null,
    scoutAttackTimer: finite(unit.scoutAttackTimer) ? unit.scoutAttackTimer : 0,
    // Update 6 finish: names, soldiers, training, returning to work and Roman ladders.
    name: unit.name || '',
    soldierType: unit.soldierType ?? null,
    xp: finite(unit.xp) ? unit.xp : 0,
    kills: finite(unit.kills) ? unit.kills : 0,
    battles: finite(unit.battles) ? unit.battles : 0,
    inTraining: Boolean(unit.inTraining),
    trainingCampUid: finite(unit.trainingCampUid) && liveBuildingIds.has(unit.trainingCampUid)
      ? unit.trainingCampUid : 0,
    trainingRemaining: finite(unit.trainingRemaining) ? unit.trainingRemaining : 0,
    trainingType: unit.trainingType ?? null,
    returningToWork: Boolean(unit.returningToWork),
    returnCampUid: finite(unit.returnCampUid) && liveBuildingIds.has(unit.returnCampUid)
      ? unit.returnCampUid : 0,
    returningAt: finite(unit.returningAt) ? unit.returningAt : null,
    soldierTargetId: finite(unit.soldierTargetId) && liveUnitIds.has(unit.soldierTargetId)
      ? unit.soldierTargetId : null,
    soldierChaseKey: unit.soldierChaseKey ?? null,
    soldierGoal: point(unit.soldierGoal),
    hasLadder: Boolean(unit.hasLadder),
    climbUid: finite(unit.climbUid) ? unit.climbUid : 0,
    climbRemaining: finite(unit.climbRemaining) ? unit.climbRemaining : -1,
    // Update 7: Roman troop types, camp guards and camp raid tasks.
    romanType: unit.romanType ?? null,
    armour: finite(unit.armour) ? unit.armour : 0,
    tacticBlock: finite(unit.tacticBlock) ? unit.tacticBlock : 0,
    attackRange: finite(unit.attackRange) ? unit.attackRange : 0,
    attackIntervalBase: finite(unit.attackIntervalBase) ? unit.attackIntervalBase : 0,
    buildingDamageMult: finite(unit.buildingDamageMult) ? unit.buildingDamageMult : 1,
    cavalry: Boolean(unit.cavalry),
    isGeneral: Boolean(unit.isGeneral),
    isCampGarrison: Boolean(unit.isCampGarrison),
    campId: finite(unit.campId) ? unit.campId : 0,
    waveId: finite(unit.waveId) ? unit.waveId : null,
    guardSpot: point(unit.guardSpot),
    guardFacing: finite(unit.guardFacing) ? unit.guardFacing : 0,
    campTask: unit.campTask
      ? {
        mode: unit.campTask.mode,
        campId: unit.campTask.campId,
        cartId: unit.campTask.cartId ?? 0,
        label: unit.campTask.label ?? '',
        siteName: unit.campTask.siteName ?? '',
      }
      : null,
    // Update 9: group membership, routing and Roman strength (for a new general).
    groupId: unit.groupId ?? null,
    routing: Boolean(unit.routing),
    strength: finite(unit.strength) ? unit.strength : 0,
    // Update 11A: gear picked up at an armoury or stable, horses and lasting injuries.
    hasGear: unit.hasGear !== false,
    gearQueue: Array.isArray(unit.gearQueue)
      ? unit.gearQueue.map((req) => ({ building: req.building, item: req.item, horse: Boolean(req.horse) })) : [],
    hasHorse: Boolean(unit.hasHorse),
    horseDismissed: Boolean(unit.horseDismissed),
    injury: unit.injury ?? null,
    // Update 11B: testudo, seen-shield block and seen-cavalry counter (optional).
    testudo: Boolean(unit.testudo),
    shieldBlock: finite(unit.shieldBlock) ? unit.shieldBlock : 0,
    cavalryCounter: finite(unit.cavalryCounter) ? unit.cavalryCounter : 0,
    // Update 12: growth, Champions and weapon history links (optional in older saves).
    champion: Boolean(unit.champion),
    leadersSlain: finite(unit.leadersSlain) ? unit.leadersSlain : 0,
    damageBlocked: finite(unit.damageBlocked) ? unit.damageBlocked : 0,
    growthHealth: finite(unit.growthHealth) ? unit.growthHealth : 0,
    weaponId: finite(unit.weaponId) ? unit.weaponId : null,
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
    scoutTraining: finite(b.scoutTraining) ? b.scoutTraining : null,
    // Update 6 town hall tier (absent on other buildings and in old saves).
    ...(b.type === 'townHall' ? { tier: b.tier || 1 } : {}),
    // Update 11A: upgrade level and rolling log trap cooldown (optional in older saves).
    upgradeLevel: integer(b.upgradeLevel) ? b.upgradeLevel : 0,
    trapCooldown: finite(b.trapCooldown) ? b.trapCooldown : 0,
    burning: Boolean(b.burning),
    burnRemaining: finite(b.burnRemaining) ? b.burnRemaining : 0,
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
      // Update 11A: horse hunger and thirst timers (optional).
      horseTimers: {
        food: finite(town.horseTimers?.food) ? town.horseTimers.food : 0,
        water: finite(town.horseTimers?.water) ? town.horseTimers.water : 0,
      },
      // Update 6 fields (optional for saves from earlier updates).
      maxTier: town.maxTier,
      research: {
        completed: { ...town.research.completed },
        activeId: town.research.activeId,
        remaining: finite(town.research.remaining) ? town.research.remaining : 0,
      },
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
      // Update 7: early attacks, heavy-defeat rests and prepared next waves.
      restUntil: finite(combat.restUntil) ? combat.restUntil : 0,
      restDays: finite(combat.restDays) ? combat.restDays : 0,
      preparedBonus: finite(combat.preparedBonus) ? combat.preparedBonus : 0,
      earlyPending: Boolean(combat.earlyPending),
      regroupReported: Boolean(combat.regroupReported),
      attackInProgress: Boolean(combat.attackInProgress),
      waveStats: combat.waveStats ? { ...combat.waveStats } : null,
      // Update 11B: what the Romans have seen (optional in older saves).
      romanSeen: {
        ranged: finite(combat.romanSeen?.ranged) ? combat.romanSeen.ranged : 0,
        cavalry: finite(combat.romanSeen?.cavalry) ? combat.romanSeen.cavalry : 0,
      },
    },
    sight: {
      explored: fog ? fog.exportExplored() : '',
    },
    scouting: scouting ? scouting.captureState() : null,
    camps: camps ? camps.captureState() : null,
    // Update 8: seasons, weather, fires, floods, tracks, shortage timers and spirit.
    weather: weather ? weather.captureState() : null,
    shortages: shortages ? shortages.captureState() : null,
    // Update 9: town spirit sources, group courage, leaders and elections.
    morale: morale ? morale.captureState() : null,
    // Update 10: dams, sluice releases, carts, Roman roads and the stone test flag.
    land: land ? land.captureState() : null,
    // Update 12: weapons, drops, soldier records, memorial, milestones and stats.
    records: records ? records.captureState() : null,
    // Update 14: battle orders, formations, custom formations and saved groups (optional in older saves).
    formations: formations ? formations.captureState(savedGroups || null) : null,
    // Update 13B: tutorial progress (optional in older saves; they load with no tutorial).
    tutorial: tutorial ? tutorial.captureState() : null,
    // Update 13A: which map this game uses. Old saves have no mapId and load the old test map.
    mapId: settings.map?.id || settings.newGameMap || 'test',
    settingsDayLength: settings.town.dayLengthSeconds,
  };
}

// The map a saved game belongs to. Saves from before Update 13A have no mapId: they use the test map.
export function recordMapId(settings, snapshot) {
  const id = snapshot && typeof snapshot.mapId === 'string' ? snapshot.mapId : null;
  if (id && settings.maps && settings.maps[id]) return id;
  return 'test';
}

export function applySnapshot(snapshot, { town, combat, unitSystem, nav, state, scene, settings, fog, scouting, camps, weather, shortages, morale, land, records, formations, savedGroups = null, tutorial = null }) {
  // Update 13A: a save is always applied on the map it was made for. main.js picks the map at start up.
  if (settings.map && settings.maps) {
    const wanted = recordMapId(settings, snapshot);
    if (settings.maps[wanted] && settings.map.id !== wanted) {
      throw new Error(`This save belongs to the ${wanted} map.`);
    }
  }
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
  town.research = { completed: {}, activeId: null, remaining: 0 };
  town.maxTier = 1;
  town.horseTimers = { food: 0, water: 0 };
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
    if (sb.type === 'townHall') building.tier = integer(sb.tier) ? sb.tier : 1;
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
    building.scoutTraining = finite(sb.scoutTraining) ? sb.scoutTraining : null;
    const maxUpgrade = settings.buildings.upgrade?.maxLevel || 3;
    building.upgradeLevel = integer(sb.upgradeLevel) ? Math.max(0, Math.min(maxUpgrade, sb.upgradeLevel)) : 0;
    building.trapCooldown = finite(sb.trapCooldown) ? Math.max(0, sb.trapCooldown) : 0;
    building.burning = Boolean(sb.burning);
    building.burnRemaining = finite(sb.burnRemaining) ? Math.max(0, sb.burnRemaining) : 0;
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
    unit.scoutMode = unit.kind === 'scout' ? (su.scoutMode ?? 'careful') : null;
    if (unit.isScout || unit.isRomanScout) {
      unit.scoutState = su.scoutState ?? (unit.isScout ? 'idle' : 'explore');
      unit.scoutTarget = copyPoint(su.scoutTarget);
      unit.scoutObserveUntil = finite(su.scoutObserveUntil) ? su.scoutObserveUntil : null;
      unit.scoutSpotted = Boolean(su.scoutSpotted);
      unit.scoutReturnPoint = copyPoint(su.scoutReturnPoint);
      unit.scoutWaypointIndex = integer(su.scoutWaypointIndex) ? su.scoutWaypointIndex : 0;
      unit.scoutPending = Array.isArray(su.scoutPending)
        ? su.scoutPending.map((p) => ({ ...p })) : [];
      unit.scoutPendingKing = su.scoutPendingKing
        ? { ...su.scoutPendingKing } : null;
    }
    unit.chaseScoutId = su.chaseScoutId ?? null;
    unit.scoutAttackTimer = finite(su.scoutAttackTimer) ? su.scoutAttackTimer : 0;
    if (typeof su.name === 'string' && su.name.length > 0) unit.name = su.name;
    unit.soldierType = (typeof su.soldierType === 'string' && settings.combat.soldiers.types[su.soldierType])
      ? su.soldierType : null;
    unit.xp = finite(su.xp) ? su.xp : 0;
    unit.kills = finite(su.kills) ? su.kills : 0;
    unit.battles = finite(su.battles) ? su.battles : 0;
    unit.inTraining = Boolean(su.inTraining);
    unit.trainingCampUid = finite(su.trainingCampUid) ? su.trainingCampUid : 0;
    unit.trainingRemaining = finite(su.trainingRemaining) ? Math.max(0, su.trainingRemaining) : 0;
    unit.trainingType = (typeof su.trainingType === 'string' && settings.combat.soldiers.types[su.trainingType])
      ? su.trainingType : null;
    unit.returningToWork = Boolean(su.returningToWork);
    unit.returnCampUid = finite(su.returnCampUid) ? su.returnCampUid : 0;
    unit.returningAt = finite(su.returningAt) ? su.returningAt : null;
    unit.soldierTargetId = finite(su.soldierTargetId) ? su.soldierTargetId : null;
    unit.soldierChaseKey = su.soldierChaseKey ?? null;
    unit.soldierGoal = copyPoint(su.soldierGoal);
    unit.hasLadder = Boolean(su.hasLadder);
    unit.climbUid = finite(su.climbUid) ? su.climbUid : 0;
    unit.climbRemaining = finite(su.climbRemaining) ? su.climbRemaining : -1;
    // Update 9 fields are optional so older saves still load.
    unit.groupId = typeof su.groupId === 'string' ? su.groupId : null;
    unit.routing = Boolean(su.routing);
    unit.strength = finite(su.strength) ? su.strength : 0;
    if (!unit.isRoman && unit.team === 'town' && (!finite(su.strength) || su.strength === 0)) {
      unit.strength = settings.records.startStrength;
    }
    // Update 12 fields are optional so older saves still load.
    unit.champion = Boolean(su.champion);
    unit.leadersSlain = finite(su.leadersSlain) ? Math.max(0, su.leadersSlain) : 0;
    unit.damageBlocked = finite(su.damageBlocked) ? Math.max(0, su.damageBlocked) : 0;
    unit.growthHealth = finite(su.growthHealth) ? Math.max(0, su.growthHealth) : 0;
    unit.weaponId = finite(su.weaponId) && su.weaponId >= 1 ? Math.floor(su.weaponId) : null;
    // Update 11A fields are optional so older saves still load. Old soldiers count as equipped.
    unit.hasGear = su.hasGear !== undefined ? Boolean(su.hasGear) : true;
    unit.gearQueue = Array.isArray(su.gearQueue)
      ? su.gearQueue
        .filter((req) => req && typeof req.building === 'string' && typeof req.item === 'string')
        .map((req) => ({ building: req.building, item: req.item, horse: Boolean(req.horse) }))
      : [];
    unit.hasHorse = Boolean(su.hasHorse);
    unit.horseDismissed = Boolean(su.horseDismissed);
    unit.injury = (typeof su.injury === 'string' && (settings.combat.injuries?.types || []).some((t) => t.id === su.injury))
      ? su.injury : null;
    unit.gearNote = null;
    if (unit.isRoman) {
      const romanType = (typeof su.romanType === 'string' && settings.combat.romans.types[su.romanType])
        ? su.romanType : 'legionary';
      combat.setRomanTypeFields(unit, romanType);
      if (finite(su.armour)) unit.armour = Math.max(0, Math.min(0.85, su.armour));
      if (finite(su.tacticBlock)) unit.tacticBlock = Math.max(0, Math.min(0.8, su.tacticBlock));
      if (finite(su.attackRange) && su.attackRange > 0) unit.attackRange = su.attackRange;
      if (finite(su.attackIntervalBase) && su.attackIntervalBase > 0) unit.attackIntervalBase = su.attackIntervalBase;
      if (finite(su.buildingDamageMult) && su.buildingDamageMult > 0) unit.buildingDamageMult = su.buildingDamageMult;
      unit.cavalry = Boolean(su.cavalry);
      unit.isGeneral = Boolean(su.isGeneral);
      unit.isCampGarrison = Boolean(su.isCampGarrison);
      unit.campId = finite(su.campId) ? su.campId : 0;
      unit.waveId = finite(su.waveId) ? su.waveId : null;
      unit.guardSpot = copyPoint(su.guardSpot);
      unit.guardFacing = finite(su.guardFacing) ? su.guardFacing : unit.facing;
      unit.testudo = Boolean(su.testudo);
      unit.shieldBlock = finite(su.shieldBlock) ? Math.max(0, Math.min(0.85, su.shieldBlock)) : 0;
      unit.cavalryCounter = finite(su.cavalryCounter) ? Math.max(0, Math.min(0.85, su.cavalryCounter)) : 0;
    }
    if (plainObject(su.campTask) && typeof su.campTask.mode === 'string' && integer(su.campTask.campId)) {
      unit.campTask = {
        mode: su.campTask.mode,
        campId: su.campTask.campId,
        cartId: finite(su.campTask.cartId) ? su.campTask.cartId : 0,
        label: typeof su.campTask.label === 'string' ? su.campTask.label : '',
        siteName: typeof su.campTask.siteName === 'string' ? su.campTask.siteName : '',
      };
      unit.campGoalKey = null;
    }
    if (unit.hasLadder && unit.isRoman) unitSystem.addRomanLadder(unit);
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
    unitSystem.setSoldier(unit, unit.soldierType);
    unit.warHorn = Boolean(unit.soldierType && settings.combat.soldiers.types[unit.soldierType]?.warHorn);
    unitSystem.setMounted(unit, Boolean(unit.hasHorse && unit.soldierType && settings.combat.soldiers.types[unit.soldierType]?.mounted));
    unitSystem.setSelected(unit, false);
    unitSystem._syncTransform(unit);
  }

  for (const sb of snapshot.buildings) {
    const building = buildingsByUid.get(sb.uid);
    building.workers = sb.workers.map((id) => unitsById.get(id)).filter(Boolean);
  }

  town.time = snapshot.town.time;
  // New resources default to zero so saves from earlier updates keep everything they had.
  town.resources = { ...town.t.starting, ...snapshot.town.resources };
  town.newcomerTimer = snapshot.town.newcomerTimer;
  town.uidCounter = snapshot.town.uidCounter;
  town.directControl = snapshot.town.directControl;
  town.raidActive = snapshot.town.raidActive;
  town.repairers = snapshot.town.repairers.map((id) => unitsById.get(id)).filter(Boolean);
  if (plainObject(snapshot.town.horseTimers)) {
    town.horseTimers = {
      food: finite(snapshot.town.horseTimers.food) ? Math.max(0, snapshot.town.horseTimers.food) : 0,
      water: finite(snapshot.town.horseTimers.water) ? Math.max(0, snapshot.town.horseTimers.water) : 0,
    };
  } else {
    town.horseTimers = { food: 0, water: 0 };
  }
  const savedResearch = snapshot.town.research;
  if (savedResearch && plainObject(savedResearch)) {
    town.research = {
      completed: plainObject(savedResearch.completed) ? { ...savedResearch.completed } : {},
      activeId: typeof savedResearch.activeId === 'string' ? savedResearch.activeId : null,
      remaining: finite(savedResearch.remaining) && savedResearch.remaining >= 0 ? savedResearch.remaining : 0,
    };
    if (!town.research.activeId) town.research.remaining = 0;
  } else {
    town.research = { completed: {}, activeId: null, remaining: 0 };
  }
  const hallTierMax = state.buildings.reduce(
    (max, b) => (b.type === 'townHall' ? Math.max(max, b.tier || 1) : max), 1,
  );
  const savedMax = integer(snapshot.town.maxTier)
    ? Math.min(settings.research.maxTier, Math.max(1, snapshot.town.maxTier))
    : 1;
  town.maxTier = Math.max(savedMax, hallTierMax);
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
  // Update 7 fields (absent in older saves).
  combat.restUntil = finite(sc.restUntil) ? sc.restUntil : 0;
  combat.restDays = finite(sc.restDays) ? sc.restDays : 0;
  combat.preparedBonus = finite(sc.preparedBonus) ? sc.preparedBonus : 0;
  combat.earlyPending = Boolean(sc.earlyPending);
  combat.regroupReported = Boolean(sc.regroupReported);
  combat.attackInProgress = Boolean(sc.attackInProgress);
  combat.waveStats = plainObject(sc.waveStats) ? { ...sc.waveStats } : null;
  combat.romanSeen = {
    ranged: finite(sc.romanSeen?.ranged) ? Math.max(0, Math.floor(sc.romanSeen.ranged)) : 0,
    cavalry: finite(sc.romanSeen?.cavalry) ? Math.max(0, Math.floor(sc.romanSeen.cavalry)) : 0,
  };
  combat.adaptScanTimer = 0;

  // Update 5: explored land, Roman knowledge and scout orders. Old saves have neither.
  if (scouting) {
    if (snapshot.scouting) scouting.applyState(snapshot.scouting);
    else scouting.restoreLegacy();
  }
  if (fog) {
    let bytes = null;
    if (snapshot.sight && typeof snapshot.sight.explored === 'string') {
      bytes = decodeExplored(snapshot.sight.explored);
    }
    fog.restoreExplored(bytes);
    fog.testReveal = false;
    fog.mesh.visible = true;
  }
  // Update 7: camps. Older saves have none, so a camp is founded for the wave already reached.
  if (camps) {
    if (snapshot.camps) camps.applyState(snapshot.camps);
    else camps.restoreLegacy();
    if (camps.testReveal) camps.setTestReveal(true);
  }
  // Update 8: weather and shortages. Older saves start clear in the season that matches their day.
  if (weather) {
    if (snapshot.weather) weather.applyState(snapshot.weather);
    else weather.restoreLegacy(town.time);
  }
  if (shortages) {
    if (snapshot.shortages) shortages.applyState(snapshot.shortages);
    else shortages.restoreLegacy();
  }
  // Update 9: group courage, leaders and elections. Older saves start with no groups.
  if (morale) {
    if (snapshot.morale) morale.applyState(snapshot.morale);
    else morale.restoreLegacy();
    morale.afterLoad();
  }
  // Update 14: battle orders, formations, custom formations and saved groups. Older saves start with defaults.
  if (formations) {
    const clean = snapshot.formations ? validateFormationsState(snapshot.formations, settings) : null;
    formations.applyState(clean, savedGroups);
  }
  // Update 10: land works, dams, water, carts and Roman roads. Land goes last because it
  // builds its water and work grids from the restored buildings and clears route history.
  if (land) {
    if (snapshot.land) land.applyState(snapshot.land);
    else land.restoreLegacy();
  }
  // Update 12: records, weapons, Champions, drops and the memorial. Older saves start fresh.
  if (records) {
    if (snapshot.records) records.applyState(snapshot.records);
    else records.restoreLegacy();
  }
  // Update 13B: tutorial progress. Older saves have none, so no tutorial is shown.
  if (tutorial) tutorial.restore(snapshot.tutorial || null);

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
  if (sb.tier !== undefined && sb.tier !== null) {
    if (sb.type !== 'townHall') return `${where}: tier on a non-hall`;
    if (!integer(sb.tier) || sb.tier < 1 || sb.tier > settings.research.maxTier) return `${where}: bad tier`;
  }
  if (typeof sb.completed !== 'boolean') return `${where}: bad completed`;
  if (!Array.isArray(sb.jobOrder) || sb.jobOrder.length !== def.jobs.length) return `${where}: bad jobOrder`;
  const seenJobs = new Set();
  for (const job of sb.jobOrder) {
    if (typeof job !== 'string' || !def.jobs.includes(job) || seenJobs.has(job)) return `${where}: bad jobOrder`;
    seenJobs.add(job);
  }
  if (!Array.isArray(sb.workers) || sb.workers.length > def.maxWorkers) return `${where}: bad workers`;
  if (sb.scoutTraining !== undefined && sb.scoutTraining !== null) {
    if (!finite(sb.scoutTraining) || sb.scoutTraining < 0) return `${where}: bad scoutTraining`;
    if (sb.type !== 'scoutLodge') return `${where}: scoutTraining on a non-lodge`;
  }
  if (sb.upgradeLevel !== undefined) {
    const maxUpgrade = settings.buildings.upgrade?.maxLevel || 3;
    if (!integer(sb.upgradeLevel) || sb.upgradeLevel < 0 || sb.upgradeLevel > maxUpgrade) {
      return `${where}: bad upgradeLevel`;
    }
    if (sb.type === 'townHall' && sb.upgradeLevel !== 0) return `${where}: upgrade on the hall`;
  }
  if (sb.trapCooldown !== undefined && (!finite(sb.trapCooldown) || sb.trapCooldown < 0)) {
    return `${where}: bad trapCooldown`;
  }
  if (sb.burning !== undefined && typeof sb.burning !== 'boolean') return `${where}: bad burning`;
  if (sb.burnRemaining !== undefined && (!finite(sb.burnRemaining) || sb.burnRemaining < 0)) {
    return `${where}: bad burnRemaining`;
  }
  return null;
}

function validateUnit(su, settings, index) {
  const where = `unit ${index}`;
  if (!plainObject(su)) return `${where}: not an object`;
  if (!['king', 'person', 'roman', 'scout', 'romanScout'].includes(su.kind)) return `${where}: unknown kind`;
  const isScoutKind = su.kind === 'scout' || su.kind === 'romanScout';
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
  // Update 6 finish fields are optional so older saves still load.
  if (su.name !== undefined && typeof su.name !== 'string') return `${where}: bad name`;
  if (su.soldierType !== undefined && su.soldierType !== null) {
    if (su.kind !== 'person' || !settings.combat.soldiers.types[su.soldierType]) {
      return `${where}: bad soldierType`;
    }
  }
  for (const key of ['xp', 'kills', 'battles']) {
    if (su[key] !== undefined && (!finite(su[key]) || su[key] < 0)) return `${where}: bad ${key}`;
  }
  for (const key of ['inTraining', 'returningToWork', 'hasLadder']) {
    if (su[key] !== undefined && typeof su[key] !== 'boolean') return `${where}: bad ${key}`;
  }
  if (su.trainingType !== undefined && su.trainingType !== null &&
    !settings.combat.soldiers.types[su.trainingType]) {
    return `${where}: bad trainingType`;
  }
  if (su.trainingRemaining !== undefined && (!finite(su.trainingRemaining) || su.trainingRemaining < 0)) {
    return `${where}: bad trainingRemaining`;
  }
  if (su.trainingCampUid !== undefined && (!integer(su.trainingCampUid) || su.trainingCampUid < 0)) {
    return `${where}: bad trainingCampUid`;
  }
  if (su.returnCampUid !== undefined && (!integer(su.returnCampUid) || su.returnCampUid < 0)) {
    return `${where}: bad returnCampUid`;
  }
  if (su.returningAt !== undefined && su.returningAt !== null &&
    (!finite(su.returningAt) || su.returningAt < 0)) {
    return `${where}: bad returningAt`;
  }
  if (su.soldierTargetId !== undefined && su.soldierTargetId !== null &&
    (!integer(su.soldierTargetId) || su.soldierTargetId < 0)) {
    return `${where}: bad soldierTargetId`;
  }
  if (su.soldierChaseKey !== undefined && su.soldierChaseKey !== null &&
    typeof su.soldierChaseKey !== 'string') {
    return `${where}: bad soldierChaseKey`;
  }
  if (su.soldierGoal !== undefined) {
    const errGoal = validatePoint(su.soldierGoal, true, `${where}.soldierGoal`);
    if (errGoal) return errGoal;
  }
  if (su.climbUid !== undefined && (!integer(su.climbUid) || su.climbUid < 0)) {
    return `${where}: bad climbUid`;
  }
  if (su.climbRemaining !== undefined && !finite(su.climbRemaining)) {
    return `${where}: bad climbRemaining`;
  }
  // Update 7 fields are optional so older saves still load.
  if (su.romanType !== undefined && su.romanType !== null &&
    (typeof su.romanType !== 'string' || !settings.combat.romans.types[su.romanType])) {
    return `${where}: bad romanType`;
  }
  if (su.armour !== undefined && (!finite(su.armour) || su.armour < 0 || su.armour > 1)) {
    return `${where}: bad armour`;
  }
  if (su.tacticBlock !== undefined && (!finite(su.tacticBlock) || su.tacticBlock < 0 || su.tacticBlock > 1)) {
    return `${where}: bad tacticBlock`;
  }
  if (su.testudo !== undefined && typeof su.testudo !== 'boolean') return `${where}: bad testudo`;
  // Update 12 fields are optional so older saves still load.
  if (su.champion !== undefined && typeof su.champion !== 'boolean') return `${where}: bad champion`;
  for (const key of ['leadersSlain', 'damageBlocked', 'growthHealth']) {
    if (su[key] !== undefined && (!finite(su[key]) || su[key] < 0)) return `${where}: bad ${key}`;
  }
  if (su.weaponId !== undefined && su.weaponId !== null && (!integer(su.weaponId) || su.weaponId < 1)) {
    return `${where}: bad weaponId`;
  }
  for (const key of ['shieldBlock', 'cavalryCounter']) {
    if (su[key] !== undefined && (!finite(su[key]) || su[key] < 0 || su[key] > 1)) return `${where}: bad ${key}`;
  }
  for (const key of ['attackRange', 'attackIntervalBase', 'buildingDamageMult']) {
    if (su[key] !== undefined && (!finite(su[key]) || su[key] < 0)) return `${where}: bad ${key}`;
  }
  // A guard facing is an angle in radians, so it may be negative.
  if (su.guardFacing !== undefined && (!finite(su.guardFacing) || Math.abs(su.guardFacing) > Math.PI * 4)) {
    return `${where}: bad guardFacing`;
  }
  for (const key of ['cavalry', 'isGeneral', 'isCampGarrison']) {
    if (su[key] !== undefined && typeof su[key] !== 'boolean') return `${where}: bad ${key}`;
  }
  if (su.campId !== undefined && (!integer(su.campId) || su.campId < 0)) return `${where}: bad campId`;
  if (su.waveId !== undefined && su.waveId !== null && (!integer(su.waveId) || su.waveId < 0)) {
    return `${where}: bad waveId`;
  }
  if (su.guardSpot !== undefined) {
    const errGuard = validatePoint(su.guardSpot, true, `${where}.guardSpot`);
    if (errGuard) return errGuard;
  }
  // Update 9 fields are optional so older saves still load.
  if (su.groupId !== undefined && su.groupId !== null && typeof su.groupId !== 'string') {
    return `${where}: bad groupId`;
  }
  if (su.routing !== undefined && typeof su.routing !== 'boolean') return `${where}: bad routing`;
  if (su.strength !== undefined && (!finite(su.strength) || su.strength < 0)) return `${where}: bad strength`;
  // Update 11A fields are optional so older saves still load.
  if (su.hasGear !== undefined && typeof su.hasGear !== 'boolean') return `${where}: bad hasGear`;
  if (su.hasHorse !== undefined && typeof su.hasHorse !== 'boolean') return `${where}: bad hasHorse`;
  if (su.horseDismissed !== undefined && typeof su.horseDismissed !== 'boolean') return `${where}: bad horseDismissed`;
  if (su.injury !== undefined && su.injury !== null) {
    if (typeof su.injury !== 'string' || !(settings.combat.injuries?.types || []).some((t) => t.id === su.injury)) {
      return `${where}: bad injury`;
    }
  }
  if (su.gearQueue !== undefined) {
    if (!Array.isArray(su.gearQueue) || su.gearQueue.length > 4) return `${where}: bad gearQueue`;
    for (const req of su.gearQueue) {
      if (!plainObject(req) || typeof req.building !== 'string' || !settings.buildings.types[req.building] ||
        !['bronze', 'bow', 'horse', 'iron'].includes(req.item)) {
        return `${where}: bad gearQueue`;
      }
      if (req.horse !== undefined && typeof req.horse !== 'boolean') return `${where}: bad gearQueue`;
    }
  }
  if (su.campTask !== undefined && su.campTask !== null) {
    if (!plainObject(su.campTask) || typeof su.campTask.mode !== 'string' ||
      !['attack', 'steal', 'burn', 'cart'].includes(su.campTask.mode) ||
      !integer(su.campTask.campId) || su.campTask.campId < 0) {
      return `${where}: bad campTask`;
    }
  }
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
  if (isScoutKind) {
    if (su.kind === 'scout') {
      if (su.scoutMode !== 'careful' && su.scoutMode !== 'quick') return `${where}: bad scoutMode`;
      if (!['idle', 'travel', 'observe', 'return'].includes(su.scoutState)) return `${where}: bad scoutState`;
    } else {
      if (su.scoutMode !== null) return `${where}: bad scoutMode`;
      if (!['explore', 'return'].includes(su.scoutState)) return `${where}: bad scoutState`;
    }
    if (su.targetKind !== null || su.wounded) return `${where}: bad scout state`;
    const errTarget = validatePoint(su.scoutTarget, true, `${where}.scoutTarget`);
    if (errTarget) return errTarget;
    const errReturn = validatePoint(su.scoutReturnPoint, true, `${where}.scoutReturnPoint`);
    if (errReturn) return errReturn;
    if (!(su.scoutObserveUntil === null || finite(su.scoutObserveUntil))) return `${where}: bad scoutObserveUntil`;
    if (typeof su.scoutSpotted !== 'boolean') return `${where}: bad scoutSpotted`;
    if (!integer(su.scoutWaypointIndex) || su.scoutWaypointIndex < 0) return `${where}: bad scoutWaypointIndex`;
    if (!Array.isArray(su.scoutPending) || su.scoutPending.length > 200) return `${where}: bad scoutPending`;
    const seenPending = new Set();
    for (const p of su.scoutPending) {
      if (!plainObject(p) || !integer(p.uid) || p.uid <= 0 || !settings.buildings.types[p.type]) {
        return `${where}: bad scoutPending entry`;
      }
      if (!finite(p.x) || !finite(p.z) || !finite(p.seenAt)) return `${where}: bad scoutPending entry`;
      if (seenPending.has(p.uid)) return `${where}: duplicate scoutPending entry`;
      seenPending.add(p.uid);
    }
    if (su.scoutPendingKing !== null) {
      if (!plainObject(su.scoutPendingKing) || !finite(su.scoutPendingKing.x) ||
        !finite(su.scoutPendingKing.z) || !finite(su.scoutPendingKing.seenAt)) {
        return `${where}: bad scoutPendingKing`;
      }
    }
    if (!(su.chaseScoutId === null || (integer(su.chaseScoutId) && su.chaseScoutId >= 0))) return `${where}: bad chaseScoutId`;
    if (!finite(su.scoutAttackTimer) || su.scoutAttackTimer < 0) return `${where}: bad scoutAttackTimer`;
  } else {
    if (su.chaseScoutId !== undefined && !(su.chaseScoutId === null || integer(su.chaseScoutId))) {
      return `${where}: bad chaseScoutId`;
    }
    if (su.scoutAttackTimer !== undefined && (!finite(su.scoutAttackTimer) || su.scoutAttackTimer < 0)) {
      return `${where}: bad scoutAttackTimer`;
    }
    if (su.scoutMode !== undefined && su.scoutMode !== null) return `${where}: bad scoutMode`;
    if (su.scoutPending !== undefined && !Array.isArray(su.scoutPending)) return `${where}: bad scoutPending`;
    if (su.scoutPendingKing !== undefined && su.scoutPendingKing !== null) {
      const errPending = validatePoint(su.scoutPendingKing, true, `${where}.scoutPendingKing`);
      if (errPending) return errPending;
    }
  }
  return null;
}

function validateScoutingState(sc, settings, buildingIds) {
  if (!plainObject(sc)) return 'scouting is not valid';
  if (!integer(sc.waveScoutsSent) || sc.waveScoutsSent < 0) return 'waveScoutsSent is not valid';
  if (!plainObject(sc.roman)) return 'Roman knowledge is not valid';
  const roman = sc.roman;
  if (!Array.isArray(roman.knownBuildings) || roman.knownBuildings.length > 1000) {
    return 'known buildings are not valid';
  }
  const seen = new Set();
  for (const rec of roman.knownBuildings) {
    if (!plainObject(rec) || !integer(rec.uid) || rec.uid <= 0 || !buildingIds.has(rec.uid)) {
      return 'known building is not valid';
    }
    if (!settings.buildings.types[rec.type]) return 'known building type is not valid';
    if (!finite(rec.x) || !finite(rec.z) || !finite(rec.seenAt)) return 'known building is not valid';
    if (seen.has(rec.uid)) return 'duplicate known building';
    seen.add(rec.uid);
  }
  if (roman.knownKing !== null) {
    if (!plainObject(roman.knownKing) || !finite(roman.knownKing.x) ||
      !finite(roman.knownKing.z) || !finite(roman.knownKing.seenAt)) {
      return 'known King is not valid';
    }
  }
  if (!(roman.lastReportAt === null || finite(roman.lastReportAt))) return 'Roman report time is not valid';
  if (sc.playerReport !== null) {
    const r = sc.playerReport;
    if (!plainObject(r) || !integer(r.soldiers) || r.soldiers < 0 || !integer(r.scouts) || r.scouts < 0) {
      return 'army report is not valid';
    }
    if (!integer(r.total) || r.total !== r.soldiers + r.scouts) return 'army report total is not valid';
    if (!finite(r.at) || !integer(r.wave) || r.wave < 0 || !integer(r.by) || r.by < 0) {
      return 'army report is not valid';
    }
  }
  return null;
}

function validateCampsState(camps, settings) {
  if (!plainObject(camps)) return 'camps are not valid';
  if (!Array.isArray(camps.sites) || camps.sites.length > 32) return 'camp sites are not valid';
  if (!Array.isArray(camps.camps) || camps.camps.length > 64) return 'camps are not valid';
  const stages = settings.camps.stages;
  const siteIds = new Set();
  for (const site of camps.sites) {
    if (!plainObject(site) || typeof site.id !== 'string' || typeof site.name !== 'string') {
      return 'camp site is not valid';
    }
    if (!finite(site.x) || !finite(site.z)) return 'camp site is not valid';
    if (site.foundAt !== null && site.foundAt !== undefined && !finite(site.foundAt)) {
      return 'camp site is not valid';
    }
    if (siteIds.has(site.id)) return 'duplicate camp site';
    siteIds.add(site.id);
  }
  for (const camp of camps.camps) {
    if (!plainObject(camp)) return 'camp is not valid';
    if (!integer(camp.id) || camp.id <= 0) return 'camp id is not valid';
    if (!siteIds.has(camp.siteId)) return 'camp site link is broken';
    if (!finite(camp.x) || !finite(camp.z)) return 'camp position is not valid';
    if (!integer(camp.stage) || camp.stage < 0 || camp.stage >= stages.length) return 'camp stage is not valid';
    for (const key of ['hp', 'maxHp', 'supplies', 'structures', 'roads']) {
      if (!finite(camp[key]) || camp[key] < 0) return 'camp state is not valid';
    }
    if (typeof camp.destroyed !== 'boolean') return 'camp flag is not valid';
    if (camp.carts !== undefined) {
      if (!Array.isArray(camp.carts) || camp.carts.length > 16) return 'camp carts are not valid';
      for (const cart of camp.carts) {
        if (!plainObject(cart) || !finite(cart.x) || !finite(cart.z) || !finite(cart.health)) {
          return 'camp cart is not valid';
        }
      }
    }
  }
  for (const key of ['anger', 'nextCampId', 'nextCartId']) {
    if (camps[key] !== undefined && (!finite(camps[key]) || camps[key] < 0)) return 'camp state is not valid';
  }
  if (camps.forceMarchAt !== undefined && camps.forceMarchAt !== null && !finite(camps.forceMarchAt)) {
    return 'camp state is not valid';
  }
  return null;
}

function validateWeatherState(w, settings) {
  if (!plainObject(w)) return 'weather state is not valid';
  const kinds = ['clear', 'rain', 'fog', 'snow', 'drought', 'flood', 'wildfire'];
  if (!finite(w.clock) || w.clock < 0) return 'season clock is not valid';
  if (!kinds.includes(w.current)) return 'weather is not valid';
  if (!finite(w.currentUntil) || w.currentUntil < 0) return 'weather timer is not valid';
  if (w.pending !== null && w.pending !== undefined) {
    if (!plainObject(w.pending) || !kinds.includes(w.pending.type) || !finite(w.pending.at) || w.pending.at < 0) {
      return 'weather warning is not valid';
    }
  }
  for (const key of ['nextRollAt', 'rainDays', 'morningFogNextAt']) {
    if (w[key] !== undefined && (!finite(w[key]) || w[key] < 0)) return 'weather timer is not valid';
  }
  if (w.windAngle !== undefined && !finite(w.windAngle)) return 'wind is not valid';
  if (w.snowEndedAt !== undefined && w.snowEndedAt !== null && !finite(w.snowEndedAt)) return 'weather timer is not valid';
  if (w.cells !== undefined) {
    if (!Array.isArray(w.cells) || w.cells.length > 200) return 'wildfire state is not valid';
    for (const c of w.cells) {
      if (!plainObject(c) || !finite(c.x) || !finite(c.z) || !finite(c.heat)) return 'wildfire state is not valid';
    }
  }
  if (w.burnedTrees !== undefined) {
    if (!Array.isArray(w.burnedTrees) || w.burnedTrees.length > 4000) return 'burnt trees are not valid';
    for (const i of w.burnedTrees) if (!integer(i) || i < 0) return 'burnt trees are not valid';
  }
  if (w.tracks !== undefined) {
    if (!Array.isArray(w.tracks) || w.tracks.length > settings.weather.looks.maxTracks + 10) return 'snow tracks are not valid';
    for (const t of w.tracks) {
      if (!plainObject(t) || !finite(t.x) || !finite(t.z)) return 'snow tracks are not valid';
    }
  }
  // Update 10: marked and felled trees and regrowth timers (optional for older saves).
  if (w.trees !== undefined) {
    if (!Array.isArray(w.trees) || w.trees.length > 4000) return 'tree state is not valid';
    for (const t of w.trees) {
      if (!plainObject(t) || !integer(t.i) || t.i < 0 || t.i > 5000) return 'tree state is not valid';
    }
  }
  return null;
}

function validateShortagesState(s, settings) {
  if (!plainObject(s)) return 'shortage state is not valid';
  const cfg = settings.shortages;
  if (!finite(s.spirit) || s.spirit < cfg.spiritMin || s.spirit > cfg.spiritMax) return 'spirit is not valid';
  for (const key of ['foodDays', 'waterDays', 'coldDays', 'foodDeathTimer', 'waterDeathTimer']) {
    if (s[key] !== undefined && (!finite(s[key]) || s[key] < 0)) return 'shortage timers are not valid';
  }
  for (const key of ['shortFood', 'shortWater', 'shortFirewood', 'crowded', 'foodSlowed', 'waterSlowed']) {
    if (s[key] !== undefined && typeof s[key] !== 'boolean') return 'shortage flags are not valid';
  }
  if (s.warned !== undefined) {
    if (!plainObject(s.warned)) return 'shortage warnings are not valid';
    for (const value of Object.values(s.warned)) if (typeof value !== 'boolean') return 'shortage warnings are not valid';
  }
  if (s.ill !== undefined) {
    if (!Array.isArray(s.ill) || s.ill.length > 2000) return 'illness list is not valid';
    for (const id of s.ill) if (!integer(id)) return 'illness list is not valid';
  }
  if (s.spiritLog !== undefined) {
    if (!Array.isArray(s.spiritLog) || s.spiritLog.length > cfg.logLimit) return 'spirit log is not valid';
    for (const e of s.spiritLog) {
      if (!plainObject(e) || typeof e.source !== 'string' || !finite(e.delta)) return 'spirit log is not valid';
    }
  }
  return null;
}

function validateMoraleState(m, settings) {
  if (!plainObject(m)) return 'morale state is not valid';
  if (m.kingElection !== undefined && m.kingElection !== null) {
    if (!plainObject(m.kingElection) || !finite(m.kingElection.endsAt) || !Array.isArray(m.kingElection.candidates)) {
      return 'king election is not valid';
    }
    if (m.kingElection.candidates.length > 32) return 'king election is not valid';
  }
  if (m.romanGeneralElection !== undefined && m.romanGeneralElection !== null) {
    if (!plainObject(m.romanGeneralElection) || !finite(m.romanGeneralElection.endsAt)) {
      return 'Roman general election is not valid';
    }
  }
  for (const key of ['romanChaosUntil', 'kingChaosUntil', 'lastGeneralStrength']) {
    if (m[key] !== undefined && (!finite(m[key]) || m[key] < 0)) return 'morale timers are not valid';
  }
  if (m.courage !== undefined) {
    if (!plainObject(m.courage) || !Array.isArray(m.courage.groups) || m.courage.groups.length > 200) {
      return 'group courage is not valid';
    }
    for (const g of m.courage.groups) {
      if (!plainObject(g) || typeof g.id !== 'string' || (g.side !== 'town' && g.side !== 'roman')) {
        return 'group courage is not valid';
      }
      if (!Array.isArray(g.memberIds) || g.memberIds.length > 600) return 'group courage is not valid';
      for (const id of g.memberIds) if (!integer(id)) return 'group courage is not valid';
      if (!finite(g.courage) || g.courage < 0 || g.courage > 100) return 'group courage is not valid';
    }
  }
  return null;
}

export function validateSnapshot(snapshot, settings) {
  const fail = (error) => ({ ok: false, error });
  if (!plainObject(snapshot)) return fail('save has no game state');
  // Update 13A: mapId is optional so older saves still load (they use the old test map).
  if (snapshot.mapId !== undefined) {
    if (typeof snapshot.mapId !== 'string' || !settings.maps || !settings.maps[snapshot.mapId]) {
      return fail('save uses an unknown map');
    }
  }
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
  if (t.horseTimers !== undefined && t.horseTimers !== null) {
    if (!plainObject(t.horseTimers) || !finite(t.horseTimers.food) || t.horseTimers.food < 0 ||
      !finite(t.horseTimers.water) || t.horseTimers.water < 0) {
      return fail('horse timers are not valid');
    }
  }
  // Update 6 town tier and research are optional so saves from earlier updates still load.
  if (t.maxTier !== undefined && (!integer(t.maxTier) || t.maxTier < 1 || t.maxTier > settings.research.maxTier)) {
    return fail('town tier is not valid');
  }
  if (t.research !== undefined) {
    const r = t.research;
    if (!plainObject(r) || !plainObject(r.completed)) return fail('research is not valid');
    const researchIds = new Set(settings.research.items.map((item) => item.id));
    for (const [id, value] of Object.entries(r.completed)) {
      if (!researchIds.has(id) || value !== true) return fail('research is not valid');
    }
    if (!(r.activeId === null || (typeof r.activeId === 'string' && researchIds.has(r.activeId)))) {
      return fail('active research is not valid');
    }
    if (!finite(r.remaining) || r.remaining < 0) return fail('research timer is not valid');
    if (r.activeId === null && r.remaining > 1e-6) return fail('research timer is not valid');
    if (r.activeId !== null && r.completed[r.activeId]) return fail('active research is already complete');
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
        if (unit.kind === 'roman' || unit.kind === 'romanScout') return fail('Roman has a building link');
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
      if (!target || (target.kind !== 'roman' && target.kind !== 'romanScout')) {
        return fail('militia target link is broken');
      }
    }
    if (unit.targetKind !== null && unit.kind !== 'roman') return fail('townsfolk has a Roman target');
    if ((unit.kind === 'roman' || unit.kind === 'romanScout') && unit.hiding) return fail('Roman is hiding');
    if (unit.chaseScoutId !== null && unit.chaseScoutId !== undefined) {
      const chased = unitById.get(unit.chaseScoutId);
      if (!chased || chased.kind !== 'scout') return fail('scout chase link is broken');
    }
    if (unit.trainingCampUid) {
      const camp = buildingsByUid.get(unit.trainingCampUid);
      if (!camp || camp.type !== 'trainingCamp') return fail('training camp link is broken');
    }
    if (unit.returnCampUid) {
      const camp = buildingsByUid.get(unit.returnCampUid);
      if (!camp || camp.type !== 'trainingCamp') return fail('training camp link is broken');
    }
    if (unit.soldierTargetId !== null && unit.soldierTargetId !== undefined) {
      const target = unitById.get(unit.soldierTargetId);
      if (!target || (target.kind !== 'roman' && target.kind !== 'romanScout')) {
        return fail('soldier target link is broken');
      }
    }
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
  for (const key of ['restUntil', 'restDays', 'preparedBonus']) {
    if (c[key] !== undefined && (!finite(c[key]) || c[key] < 0)) return fail('Roman rest state is not valid');
  }
  for (const key of ['earlyPending', 'regroupReported', 'attackInProgress']) {
    if (c[key] !== undefined && typeof c[key] !== 'boolean') return fail('Roman attack flag is not valid');
  }
  if (c.waveStats !== undefined && c.waveStats !== null && !plainObject(c.waveStats)) {
    return fail('wave stats are not valid');
  }
  if (c.romanSeen !== undefined && c.romanSeen !== null) {
    if (!plainObject(c.romanSeen)) return fail('Roman seen state is not valid');
    for (const key of ['ranged', 'cavalry']) {
      if (c.romanSeen[key] !== undefined && (!finite(c.romanSeen[key]) || c.romanSeen[key] < 0)) {
        return fail('Roman seen state is not valid');
      }
    }
  }
  if (snapshot.settingsDayLength !== undefined && snapshot.settingsDayLength !== settings.town.dayLengthSeconds) {
    return fail('save uses a different day length');
  }
  // Update 5 fields are optional so saves from earlier updates still load.
  if (snapshot.sight !== undefined) {
    if (!plainObject(snapshot.sight) || typeof snapshot.sight.explored !== 'string') {
      return fail('explored land is not valid');
    }
    const cell = settings.scouting.fog.cellSize;
    const cols = Math.floor(settings.map.size / cell);
    const bytes = decodeExplored(snapshot.sight.explored);
    if (!bytes) return fail('explored land is not valid');
    const oldCols = Math.round(Math.sqrt(bytes.length));
    const isNewGrid = bytes.length === cols * cols;
    const legacySizes = Array.isArray(settings.map.legacySizes) ? settings.map.legacySizes : [];
    const isOldGrid = oldCols * oldCols === bytes.length &&
      legacySizes.some((size) => Math.floor(size / cell) === oldCols);
    if (!isNewGrid && !isOldGrid) return fail('explored land is not valid');
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] > 1) return fail('explored land is not valid');
    }
  }
  if (snapshot.scouting !== undefined) {
    const err = validateScoutingState(snapshot.scouting, settings, buildingIds);
    if (err) return fail(err);
  }
  // Update 7 camps are optional so older saves still load (a camp is founded for them).
  if (snapshot.camps !== undefined && snapshot.camps !== null) {
    const err = validateCampsState(snapshot.camps, settings);
    if (err) return fail(err);
  }
  // Update 8 weather and shortages are optional so older saves still load.
  if (snapshot.weather !== undefined && snapshot.weather !== null) {
    const err = validateWeatherState(snapshot.weather, settings);
    if (err) return fail(err);
  }
  if (snapshot.shortages !== undefined && snapshot.shortages !== null) {
    const err = validateShortagesState(snapshot.shortages, settings);
    if (err) return fail(err);
  }
  // Update 9 morale is optional so older saves still load.
  if (snapshot.morale !== undefined && snapshot.morale !== null) {
    const err = validateMoraleState(snapshot.morale, settings);
    if (err) return fail(err);
  }
  // Update 10 land state is optional so older saves still load.
  if (snapshot.land !== undefined && snapshot.land !== null) {
    const err = validateLandState(snapshot.land, settings);
    if (err) return fail(err);
  }
  // Update 12 records are optional so older saves still load.
  const recordsErr = validateRecordsState(snapshot.records, settings);
  if (recordsErr) return fail(recordsErr);
  // Update 14 formations and orders are optional so older saves still load.
  if (snapshot.formations !== undefined && snapshot.formations !== null) {
    const formationsErr = validateFormationsRaw(snapshot.formations, settings);
    if (formationsErr) return fail(formationsErr);
  }
  // Update 13B tutorial state is optional so older saves still load.
  if (snapshot.tutorial !== undefined && snapshot.tutorial !== null) {
    if (!plainObject(snapshot.tutorial)) return fail('tutorial state is not valid');
    if (typeof snapshot.tutorial.active !== 'boolean') return fail('tutorial state is not valid');
    if (!integer(snapshot.tutorial.step) || snapshot.tutorial.step < 0) return fail('tutorial state is not valid');
  }
  return { ok: true, error: null };
}
