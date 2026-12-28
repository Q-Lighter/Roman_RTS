import * as THREE from '../vendor/three.module.min.js';

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// Update 5: player scouts, Roman scouts, Roman knowledge and army reports.
export class ScoutingSystem {
  constructor({ scene, terrain, nav, settings, unitSystem, town, combat, fog, notify }) {
    this.scene = scene;
    this.terrain = terrain;
    this.nav = nav;
    this.settings = settings;
    this.unitSystem = unitSystem;
    this.town = town;
    this.combat = combat;
    this.fog = fog;
    this.notify = notify || (() => {});
    this.sc = settings.scouting;
    this.cfg = this.sc.scout;
    this.rs = this.sc.romanScout;
    this.soldierCfg = this.sc.romanSoldier;
    this.night = false;
    // Update 8: weather sight changes, set by main once the weather exists.
    this.weather = null;

    this.roman = {
      knownBuildings: new Map(),
      knownKing: null,
      lastReportAt: null,
    };
    this.playerReport = null;
    this.waveScoutsSent = 0;
    this._lastReportNotifyAt = -Infinity;
    this._lastReportNotifyKey = '';
    this._seenCamps = new Map();
    this.testReveal = false;

    this.markers = new THREE.Group();
    this.markers.name = 'roman-knowledge-markers';
    this.markers.visible = false;
    scene.add(this.markers);
    this._markerDirty = true;
    this._markerGeometry = new THREE.RingGeometry(
      this.sc.intel.markerRadius, this.sc.intel.markerRadius + 0.5, 28,
    );
    this._markerMaterials = {
      building: new THREE.MeshBasicMaterial({
        color: this.sc.intel.markerBuildingColor,
        transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
      }),
      king: new THREE.MeshBasicMaterial({
        color: this.sc.intel.markerKingColor,
        transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
      }),
    };
    this._markerRefreshAt = -Infinity;
  }

  // ---------- Save / load ----------

  reset() {
    this.roman.knownBuildings.clear();
    this.roman.knownKing = null;
    this.roman.lastReportAt = null;
    this.playerReport = null;
    this.waveScoutsSent = 0;
    this._lastReportNotifyAt = -Infinity;
    this._lastReportNotifyKey = '';
    this._seenCamps = new Map();
    this._markerDirty = true;
  }

  captureState() {
    const known = [];
    for (const rec of this.roman.knownBuildings.values()) {
      known.push({ uid: rec.uid, type: rec.type, x: rec.x, z: rec.z, seenAt: rec.seenAt });
    }
    return {
      waveScoutsSent: this.waveScoutsSent,
      roman: {
        knownBuildings: known,
        knownKing: this.roman.knownKing
          ? { x: this.roman.knownKing.x, z: this.roman.knownKing.z, seenAt: this.roman.knownKing.seenAt }
          : null,
        lastReportAt: this.roman.lastReportAt,
      },
      playerReport: this.playerReport ? { ...this.playerReport } : null,
    };
  }

  applyState(state) {
    this.reset();
    if (!state) return;
    this.waveScoutsSent = state.waveScoutsSent || 0;
    const roman = state.roman || {};
    for (const rec of roman.knownBuildings || []) {
      this.roman.knownBuildings.set(rec.uid, {
        uid: rec.uid, type: rec.type, x: rec.x, z: rec.z, seenAt: rec.seenAt,
      });
    }
    this.roman.knownKing = roman.knownKing
      ? { x: roman.knownKing.x, z: roman.knownKing.z, seenAt: roman.knownKing.seenAt }
      : null;
    this.roman.lastReportAt = roman.lastReportAt ?? null;
    this.playerReport = state.playerReport ? { ...state.playerReport } : null;
    this._markerDirty = true;
  }

  // Old Update 4 saves have no scouting state. An attack already under way keeps its
  // knowledge of the town; a quiet opening save starts with the Romans knowing nothing.
  restoreLegacy() {
    this.reset();
    const midAttack = this.combat.wave > 0 || this.unitSystem.units.some((u) => u.kind === 'roman' && !u.dead);
    if (!midAttack) return;
    const now = this.town.time;
    for (const b of this.town.buildings) {
      if (b.health <= 0) continue;
      this.roman.knownBuildings.set(b.uid, {
        uid: b.uid, type: b.type, x: b.x, z: b.z, seenAt: now,
      });
    }
    const king = this.unitSystem.units.find((u) => u.isKing && !u.dead);
    if (king) this.roman.knownKing = { x: king.x, z: king.z, seenAt: now };
    this.roman.lastReportAt = now;
    this.waveScoutsSent = this.combat.wave;
    this._markerDirty = true;
  }

  // ---------- Roman knowledge ----------

  knowsBuilding(uid) {
    return this.roman.knownBuildings.has(uid);
  }

  knowsKing() {
    return Boolean(this.roman.knownKing);
  }

  // Targets that Roman soldiers may use: only buildings and Kings they have seen or been told about.
  romanTargetOptions() {
    const options = [];
    const resourceTypes = this.settings.combat.resourceTypes;
    for (const rec of this.roman.knownBuildings.values()) {
      const b = this.town.buildings.find((entry) => entry.uid === rec.uid);
      if (!b || b.health <= 0) continue;
      let kind = 'building';
      if (b.type === 'townHall') kind = 'hall';
      else if (resourceTypes[b.type]) kind = 'resources';
      const weight = kind === 'hall' ? 0.4 : kind === 'resources' ? 0.4 : 0.1;
      options.push({ kind, uid: b.uid, ref: b, weight });
    }
    options.sort((a, b) => {
      const order = { hall: 0, resources: 2, building: 3 };
      return (order[a.kind] ?? 9) - (order[b.kind] ?? 9);
    });
    if (this.roman.knownKing) {
      const king = this.unitSystem.units.find((u) => u.isKing && !u.dead && !u.wounded);
      if (king) {
        const at = options[0] && options[0].kind === 'hall' ? 1 : 0;
        options.splice(at, 0, { kind: 'king', uid: 0, ref: king, weight: 0.2 });
      }
    }
    return options;
  }

  _sightBonus(base, building) {
    const rs = this.rs;
    let range = base;
    const lightRadius = this.sc.light[building.type] || 0;
    if (lightRadius > 0 && building.completed) {
      // Lit buildings glow in the dark and are easier for Romans to notice.
      range += lightRadius * rs.spotBonusLight * (this.night ? 1 : 0.25);
    }
    if (building.completed && this.sc.tallDefences[building.type]) {
      range += rs.spotBonusTall;
    }
    return range;
  }

  // A Roman soldier walking in town learns a building or the King by seeing it.
  _sightMult() {
    return this.weather ? this.weather.sightMult() : 1;
  }

  _detectMult() {
    return this.weather ? this.weather.detectMult() : 1;
  }

  soldierSight(unit, now) {
    let learned = false;
    const base = (this.night ? this.soldierCfg.sightNight : this.soldierCfg.sightDay) * this._sightMult();
    for (const b of this.town.buildings) {
      if (b.health <= 0) continue;
      const range = this._sightBonus(base, b);
      if (Math.hypot(b.x - unit.x, b.z - unit.z) > range + Math.max(b.width, b.depth) * 0.3) continue;
      if (!this.roman.knownBuildings.has(b.uid)) {
        this.roman.knownBuildings.set(b.uid, {
          uid: b.uid, type: b.type, x: b.x, z: b.z, seenAt: now,
        });
        learned = true;
        this._markerDirty = true;
      }
    }
    const king = this.unitSystem.units.find((u) => u.isKing && !u.dead);
    if (king && Math.hypot(king.x - unit.x, king.z - unit.z) <= base) {
      if (!this.roman.knownKing) {
        this.roman.knownKing = { x: king.x, z: king.z, seenAt: now };
        learned = true;
        this._markerDirty = true;
      }
    }
    return learned;
  }

  _recordPending(scout, b, now) {
    if (!scout.scoutPending.some((p) => p.uid === b.uid)) {
      scout.scoutPending.push({ uid: b.uid, type: b.type, x: b.x, z: b.z, seenAt: now });
      return true;
    }
    return false;
  }

  _romanScoutLooks(scout, now) {
    const base = (this.night ? this.rs.sightNight : this.rs.sightDay) * this._sightMult();
    let found = false;
    for (const b of this.town.buildings) {
      if (b.health <= 0) continue;
      const range = this._sightBonus(base, b);
      if (Math.hypot(b.x - scout.x, b.z - scout.z) > range + Math.max(b.width, b.depth) * 0.3) continue;
      if (this._recordPending(scout, b, now)) found = true;
    }
    const king = this.unitSystem.units.find((u) => u.isKing && !u.dead);
    if (king && Math.hypot(king.x - scout.x, king.z - scout.z) <= base) {
      if (!scout.scoutPendingKing) found = true;
      scout.scoutPendingKing = { x: king.x, z: king.z, seenAt: now };
    }
    return found;
  }

  _reportRomanScout(scout, now) {
    let added = 0;
    for (const p of scout.scoutPending) {
      const b = this.town.buildings.find((entry) => entry.uid === p.uid && entry.health > 0);
      if (!b) continue;
      if (!this.roman.knownBuildings.has(b.uid)) added++;
      this.roman.knownBuildings.set(b.uid, {
        uid: b.uid, type: b.type, x: b.x, z: b.z, seenAt: now,
      });
    }
    if (scout.scoutPendingKing) {
      const king = this.unitSystem.units.find((u) => u.isKing && !u.dead);
      if (king) this.roman.knownKing = { x: scout.scoutPendingKing.x, z: scout.scoutPendingKing.z, seenAt: now };
    }
    this.roman.lastReportAt = now;
    this._markerDirty = true;
    return added;
  }

  onBuildingRemoved(building) {
    if (!building) return;
    let changed = false;
    if (this.roman.knownBuildings.delete(building.uid)) changed = true;
    // Pending sightings of a building that no longer exists are dropped when reported.
    if (changed) this._markerDirty = true;
  }

  onUnitRemoved(unit) {
    if (!unit) return;
    if (unit.isScout || unit.isRomanScout) {
      for (const other of this.unitSystem.units) {
        if (other.chaseScoutId === unit.id) other.chaseScoutId = null;
      }
      if (unit.isRomanScout) {
        const hadInfo = (unit.scoutPending && unit.scoutPending.length > 0) || Boolean(unit.scoutPendingKing);
        if (hadInfo) this.notify('A Roman scout was killed before it could report.', 'info');
        this._markerDirty = true;
      }
    }
  }

  // ---------- Roman scout spawn and movement ----------

  _maybeSpawnRomanScouts(now) {
    const upcoming = this.combat.wave + 1;
    if (this.waveScoutsSent >= upcoming) return;
    const rs = this.rs;
    if (now < this.combat.nextWaveTime - rs.leadSeconds) return;
    if (now > this.combat.nextWaveTime + 2) return;
    const sides = ['east', 'south', 'west', 'north'];
    const side = sides[(upcoming + 1) % 4];
    let list = this.combat._spawnCandidates(side);
    if (list.length === 0) list = this.combat._spawnCandidates(null);
    if (list.length === 0) return;
    const count = Math.min(rs.count, list.length);
    const step = Math.max(1, Math.floor(list.length / count));
    for (let i = 0; i < count; i++) {
      const entry = list[(i * step + 3) % list.length];
      const scout = this.unitSystem.addRomanScout(entry.x, entry.z);
      scout.scoutState = 'explore';
      scout.scoutReturnPoint = { x: entry.x, z: entry.z };
      scout.scoutWaypointIndex = 0;
      scout.scoutPending = [];
      scout.scoutPendingKing = null;
      scout.scoutAttackTimer = 0;
      scout.chaseScoutId = null;
      this._setExploreGoal(scout);
    }
    this.waveScoutsSent = upcoming;
  }

  _explorePoints(scout) {
    const c = this.rs.exploreCenter;
    const r = this.rs.exploreRadius;
    const pts = [{ x: c.x, z: c.z }];
    const baseAngle = ((scout.id % 8) / 8) * Math.PI * 2;
    for (let k = 0; k < 8; k++) {
      const angle = baseAngle + (k / 8) * Math.PI * 2;
      pts.push({ x: c.x + Math.cos(angle) * r, z: c.z + Math.sin(angle) * r });
    }
    return pts;
  }

  _setExploreGoal(scout) {
    const pts = this._explorePoints(scout);
    if (scout.scoutWaypointIndex >= pts.length) {
      this._beginRomanScoutReturn(scout);
      return;
    }
    const target = pts[scout.scoutWaypointIndex];
    if (!this.unitSystem.moveToPoint(scout, target.x, target.z, this.nav)) {
      scout.scoutWaypointIndex += 1;
      if (scout.scoutWaypointIndex < pts.length) this._setExploreGoal(scout);
      else this._beginRomanScoutReturn(scout);
    }
  }

  _beginRomanScoutReturn(scout) {
    scout.scoutState = 'return';
    const p = scout.scoutReturnPoint;
    if (p) {
      if (!this.unitSystem.moveToPoint(scout, p.x, p.z, this.nav)) this.unitSystem.stopUnit(scout);
    }
  }

  _resumeRomanScout(scout) {
    this.unitSystem.stopUnit(scout);
    if (scout.scoutState === 'return') this._beginRomanScoutReturn(scout);
    else this._setExploreGoal(scout);
  }

  _findPlayerScout(id) {
    return this.unitSystem.units.find((u) => u.isScout && u.id === id && !u.dead && !u.wounded) || null;
  }

  _updateRomanScouts(dt, now) {
    for (const scout of this.unitSystem.units.slice()) {
      if (!scout.isRomanScout || scout.dead) continue;
      const rs = this.rs;

      if (scout.chaseScoutId !== null && scout.chaseScoutId !== undefined) {
        const target = this._findPlayerScout(scout.chaseScoutId);
        if (!target) {
          scout.chaseScoutId = null;
          this._resumeRomanScout(scout);
          continue;
        }
        scout.scoutAttackTimer = Math.max(0, (scout.scoutAttackTimer || 0) - dt);
        const d = Math.hypot(target.x - scout.x, target.z - scout.z);
        if (d > rs.attackRange) {
          scout.scoutRepath = (scout.scoutRepath || 0) - dt;
          if (scout.scoutRepath <= 0 || !scout.goal) {
            this.unitSystem.moveToPoint(scout, target.x, target.z, this.nav);
            scout.scoutRepath = 0.4;
          }
        } else {
          if (scout.goal || scout.path) this.unitSystem.stopUnit(scout);
          scout.facing = Math.atan2(target.x - scout.x, target.z - scout.z);
          if (scout.scoutAttackTimer <= 0) {
            scout.scoutAttackTimer = rs.attackInterval;
            this.combat.damageUnit(target, rs.attackDamage, scout);
          }
        }
        continue;
      }

      if (scout.scoutState === 'explore') {
        if (this._romanScoutLooks(scout, now)) {
          this._beginRomanScoutReturn(scout);
          continue;
        }
        const pts = this._explorePoints(scout);
        const current = pts[scout.scoutWaypointIndex];
        const arrived = !scout.goal || !scout.path;
        if (current && arrived && Math.hypot(scout.x - current.x, scout.z - current.z) <= rs.waypointReach + 0.5) {
          scout.scoutWaypointIndex += 1;
          this._setExploreGoal(scout);
        } else if (current && Math.hypot(scout.x - current.x, scout.z - current.z) <= rs.waypointReach) {
          scout.scoutWaypointIndex += 1;
          this._setExploreGoal(scout);
        } else if (!current) {
          this._beginRomanScoutReturn(scout);
        }
      } else if (scout.scoutState === 'return') {
        const p = scout.scoutReturnPoint;
        if (!p || Math.hypot(scout.x - p.x, scout.z - p.z) <= rs.returnReach || (!scout.goal && !scout.path)) {
          this._reportRomanScout(scout, now);
          const hadInfo = scout.scoutPending.length > 0 || Boolean(scout.scoutPendingKing);
          this.unitSystem.removeUnit(scout);
          this._markerDirty = true;
          if (hadInfo) {
            this.notify('A Roman scout got back and reported to the Romans.', 'error');
          }
        }
      }
    }
  }

  // ---------- Player scouts ----------

  _scoutHome(scout) {
    const lodges = this.town.buildings
      .filter((b) => b.type === 'scoutLodge' && b.completed && b.health > 0)
      .sort((a, b) => Math.hypot(a.x - scout.x, a.z - scout.z) - Math.hypot(b.x - scout.x, b.z - scout.z));
    const halls = this.town.buildings
      .filter((b) => b.type === 'townHall' && b.health > 0)
      .sort((a, b) => Math.hypot(a.x - scout.x, a.z - scout.z) - Math.hypot(b.x - scout.x, b.z - scout.z));
    const anchor = lodges[0] || halls[0] || null;
    if (!anchor) {
      return { x: this.settings.units.spawn.king.x, z: this.settings.units.spawn.king.z + 1.5 };
    }
    const base = Math.max(anchor.width, anchor.depth) / 2 + 1.9;
    for (let k = 0; k < 12; k++) {
      const angle = (k / 12) * Math.PI * 2 + 0.35;
      const x = anchor.x + Math.cos(angle) * base;
      const z = anchor.z + Math.sin(angle) * base;
      if (this.nav.blockReasonAt(x, z) === null) return { x, z };
    }
    return { x: anchor.x, z: anchor.z + base };
  }

  _startScoutReturn(scout) {
    const home = this._scoutHome(scout);
    scout.scoutState = 'return';
    scout.scoutTarget = { x: home.x, z: home.z };
    scout.scoutObserveUntil = null;
    if (!this.unitSystem.moveToPoint(scout, home.x, home.z, this.nav)) {
      // Try a nearby walkable spot.
      let moved = false;
      for (let k = 0; k < 10 && !moved; k++) {
        const angle = (k / 10) * Math.PI * 2;
        const x = home.x + Math.cos(angle) * 1.6;
        const z = home.z + Math.sin(angle) * 1.6;
        if (this.nav.blockReasonAt(x, z) !== null) continue;
        if (this.unitSystem.moveToPoint(scout, x, z, this.nav)) {
          scout.scoutTarget = { x, z };
          moved = true;
        }
      }
      if (!moved) this.unitSystem.stopUnit(scout);
    }
  }

  _updateArmyReport(scout, soldiers, scouts, now) {
    if (soldiers + scouts <= 0) return;
    this.playerReport = {
      soldiers, scouts, total: soldiers + scouts, at: now, wave: this.combat.wave, by: scout.id,
    };
    const key = `${soldiers}:${scouts}`;
    if (key !== this._lastReportNotifyKey && now - this._lastReportNotifyAt >= this.cfg.reportNotifyGapSeconds) {
      this._lastReportNotifyKey = key;
      this._lastReportNotifyAt = now;
      const soldierText = `${soldiers} ${soldiers === 1 ? 'soldier' : 'soldiers'}`;
      const scoutText = scouts > 0 ? ` and ${scouts} ${scouts === 1 ? 'scout' : 'scouts'}` : '';
      this.notify(`Scout report: the Roman army has ${soldierText}${scoutText}.`, 'info');
    }
  }

  // Update 7: scouts who see a camp report where it is and how big it is.
  _updateCampSighting(scout, sightRadius, now) {
    const camps = this.combat.camps;
    if (!camps) return;
    for (const camp of camps.living()) {
      if (this._seenCamps.get(camp.id) === camp.stage) continue;
      if (Math.hypot(camp.x - scout.x, camp.z - scout.z) > sightRadius + camps.stageOf(camp).radius * 0.5) continue;
      this._seenCamps.set(camp.id, camp.stage);
      this.notify(`Scout report: a Roman ${camps.stageOf(camp).label.toLowerCase()} at the ${camp.siteName} site.`, 'info');
    }
  }

  _updatePlayerScouts(dt, now) {
    const s = this.cfg;
    for (const scout of this.unitSystem.units) {
      if (!scout.isScout || scout.dead || scout.wounded) continue;
      const careful = scout.scoutMode !== 'quick';
      const baseSpeed = careful ? s.speedCareful : s.speedQuick;
      scout.speed = baseSpeed * (scout.scoutState === 'return' ? s.recallSpeedFactor : 1);

      if (scout.scoutState === 'travel') {
        if (!scout.goal && !scout.path) {
          scout.scoutState = 'observe';
          scout.scoutObserveUntil = now + s.observeSeconds;
          this.unitSystem.stopUnit(scout);
        }
      } else if (scout.scoutState === 'observe') {
        if (now >= (scout.scoutObserveUntil ?? 0)) this._startScoutReturn(scout);
      } else if (scout.scoutState === 'return') {
        if (!scout.goal && !scout.path) {
          scout.scoutState = 'idle';
          scout.scoutTarget = null;
          scout.scoutObserveUntil = null;
        }
      }

      // Report Roman army size when any Romans are in sight of the scout.
      const scoutSkillSight = this.town.hasResearch?.('scoutingSkills')
        ? (this.settings.research.effects.scoutingSightMultiplier || 1) : 1;
      const sightRadius = (this.night ? this.sc.sight.scoutNight : this.sc.sight.scoutDay) * this._sightMult() * scoutSkillSight;
      let soldiers = 0;
      let scouts = 0;
      for (const other of this.unitSystem.units) {
        if (other.dead || other.team !== 'roman') continue;
        if (Math.hypot(other.x - scout.x, other.z - scout.z) > sightRadius) continue;
        if (other.kind === 'roman' && !other.wounded) soldiers++;
        else if (other.isRomanScout) scouts++;
      }
      this._updateArmyReport(scout, soldiers, scouts, now);
      this._updateCampSighting(scout, sightRadius, now);
      // Update 7: a scout looking out while the Romans rest reports them regrouping.
      const restUntil = this.combat.restUntil || 0;
      if (restUntil > now && !this.combat.regroupReported && scout.scoutState === 'observe') {
        this.combat.regroupReported = true;
        const days = Math.max(1, Math.ceil((restUntil - now) / this.settings.town.dayLengthSeconds));
        this.playerReport = {
          soldiers: 0, scouts: 0, total: 0, at: now, wave: this.combat.wave, by: scout.id,
          regrouping: true, restDays: days,
        };
        this.notify(`Scout report: the Romans are regrouping after a heavy defeat. No attack for about ${days} ${days === 1 ? 'day' : 'days'}.`, 'info');
      }
    }
  }

  // Roman soldiers and scouts spot player scouts; careful scouts are harder to spot.
  _updateSpottings(dt, now) {
    const cfg = this.soldierCfg;
    const rs = this.rs;
    const scoutCfg = this.cfg;
    for (const scout of this.unitSystem.units) {
      if (!scout.isScout || scout.dead || scout.wounded) continue;
      const factor = scout.scoutMode === 'quick' ? scoutCfg.detectFactorQuick : scoutCfg.detectFactorCareful;
      const skillDetect = this.town.hasResearch?.('scoutingSkills')
        ? (this.settings.research.effects.scoutingDetectFactor || 1) : 1;
      let detectedBy = null;
      let bestDist = Infinity;
      for (const roman of this.unitSystem.units) {
        if (roman.dead || roman.team !== 'roman') continue;
        if (roman.kind === 'roman' && roman.wounded) continue;
        let base;
        if (roman.kind === 'roman') base = this.night ? cfg.spotScoutRangeNight : cfg.spotScoutRangeDay;
        else base = (this.night ? rs.sightNight : rs.sightDay) * 0.7;
        // Fog hides scouts: Roman eyes are shorter in fog.
        const range = base * factor * skillDetect * this._sightMult() * this._detectMult();
        const d = Math.hypot(roman.x - scout.x, roman.z - scout.z);
        if (d <= range && d < bestDist) {
          bestDist = d;
          detectedBy = roman;
        }
      }
      if (detectedBy) {
        scout.scoutSpotted = true;
        detectedBy.chaseScoutId = scout.id;
        // Alert nearby Roman soldiers so a quick scout is easier to catch.
        for (const roman of this.unitSystem.units) {
          if (roman.dead || roman.kind !== 'roman' || roman.wounded || roman.chaseScoutId === scout.id) continue;
          if (Math.hypot(roman.x - scout.x, roman.z - scout.z) > cfg.spotScoutAlertRadius) continue;
          if (Math.hypot(roman.x - detectedBy.x, roman.z - detectedBy.z) > cfg.spotScoutAlertRadius) continue;
          roman.chaseScoutId = scout.id;
        }
      } else {
        scout.scoutSpotted = false;
      }
      // Drop a chase when the scout has got far away.
      for (const roman of this.unitSystem.units) {
        if (roman.dead || roman.chaseScoutId !== scout.id) continue;
        if (Math.hypot(roman.x - scout.x, roman.z - scout.z) > rs.chaseLeash) roman.chaseScoutId = null;
      }
    }
  }

  _findScoutSpawnSpot(lodge) {
    const radius = Math.max(lodge.width, lodge.depth) / 2 + this.cfg.spawnRadius;
    for (let k = 0; k < 12; k++) {
      const angle = (k / 12) * Math.PI * 2 + lodge.uid * 0.7;
      const x = lodge.x + Math.cos(angle) * radius;
      const z = lodge.z + Math.sin(angle) * radius;
      if (this.nav.blockReasonAt(x, z) !== null) continue;
      let clear = true;
      for (const unit of this.unitSystem.units) {
        if (Math.hypot(unit.x - x, unit.z - z) < 1.1) { clear = false; break; }
      }
      if (clear) return { x, z };
    }
    return { x: lodge.x + radius, z: lodge.z + radius };
  }

  _updateLodges(dt) {
    for (const building of this.town.buildings) {
      if (building.type !== 'scoutLodge') continue;
      if (!finite(building.scoutTraining)) continue;
      if (!building.completed) {
        building.scoutTraining = null;
        continue;
      }
      building.scoutTraining -= dt;
      if (building.scoutTraining > 0) continue;
      building.scoutTraining = null;
      const alive = this.unitSystem.units.filter((u) => u.isScout && !u.dead).length;
      if (alive >= this.cfg.maxScouts) continue;
      const spot = this._findScoutSpawnSpot(building);
      const scout = this.unitSystem.addScout(spot.x, spot.z);
      scout.scoutMode = 'careful';
      scout.scoutState = 'idle';
      scout.speed = this.cfg.speedCareful;
      this.notify(`A scout is ready at the ${building.label.toLowerCase()}.`, 'info');
    }
  }

  // ---------- Player orders and UI info ----------

  orderLook(scouts, x, z) {
    const list = scouts.filter((u) => u.isScout && !u.dead && !u.wounded);
    if (list.length === 0) return { ok: false, moved: 0, reason: 'No scout selected.' };
    const blocked = this.nav.blockReasonAt(x, z);
    if (blocked) {
      const reason = blocked === 'outside' ? 'That spot is outside the map.'
        : blocked === 'building' ? 'A building is in the way.' : 'That ground is too steep to stand on.';
      return { ok: false, moved: 0, reason };
    }
    let moved = 0;
    for (const scout of list) {
      if (!this.unitSystem.moveToPoint(scout, x, z, this.nav)) continue;
      scout.scoutState = 'travel';
      scout.scoutTarget = { x, z };
      scout.scoutObserveUntil = null;
      moved++;
    }
    if (moved === 0) return { ok: false, moved: 0, reason: 'No way to reach that spot.' };
    return { ok: true, moved };
  }

  setMode(scouts, mode) {
    if (mode !== 'careful' && mode !== 'quick') return { ok: false, changed: 0 };
    let changed = 0;
    for (const scout of scouts) {
      if (!scout.isScout || scout.dead) continue;
      scout.scoutMode = mode;
      scout.speed = (mode === 'quick' ? this.cfg.speedQuick : this.cfg.speedCareful) *
        (scout.scoutState === 'return' ? this.cfg.recallSpeedFactor : 1);
      changed++;
    }
    return { ok: changed > 0, changed };
  }

  recall(scouts) {
    let count = 0;
    for (const scout of scouts) {
      if (!scout.isScout || scout.dead || scout.wounded) continue;
      this._startScoutReturn(scout);
      count++;
    }
    return { ok: count > 0, count };
  }

  trainScout(building) {
    if (!building || building.type !== 'scoutLodge') return { ok: false, reason: 'Not a scout\'s lodge.' };
    if (!building.completed) return { ok: false, reason: 'Finish the scout\'s lodge first.' };
    if (finite(building.scoutTraining)) return { ok: false, reason: 'A scout is already training here.' };
    const alive = this.unitSystem.units.filter((u) => u.isScout && !u.dead).length;
    if (alive >= this.cfg.maxScouts) return { ok: false, reason: `All ${this.cfg.maxScouts} scout places are full.` };
    const cost = this.cfg.cost.wood || 0;
    if (this.town.resources.wood + 1e-6 < cost) return { ok: false, reason: `Not enough wood (need ${cost}).` };
    this.town.resources.wood = Math.max(0, this.town.resources.wood - cost);
    building.scoutTraining = this.cfg.trainSeconds * (this.town.trainingSpeedMult?.(building) || 1);
    return { ok: true };
  }

  getLodgeInfo(building) {
    if (!building || building.type !== 'scoutLodge') return null;
    const alive = this.unitSystem.units.filter((u) => u.isScout && !u.dead).length;
    const remaining = finite(building.scoutTraining) ? Math.max(0, building.scoutTraining) : null;
    const cost = this.cfg.cost.wood || 0;
    let hint;
    let canTrain = false;
    if (!building.completed) hint = 'Finish the scout\'s lodge first.';
    else if (remaining !== null) hint = 'Training a scout.';
    else if (alive >= this.cfg.maxScouts) hint = `All ${this.cfg.maxScouts} scout places are full.`;
    else if (this.town.resources.wood + 1e-6 < cost) hint = `Need ${cost} wood.`;
    else {
      canTrain = true;
      hint = `Train a foot scout for ${cost} wood.`;
    }
    return {
      isLodge: true,
      scouts: alive,
      maxScouts: this.cfg.maxScouts,
      training: remaining !== null,
      trainRemaining: remaining,
      trainSeconds: this.cfg.trainSeconds,
      costWood: cost,
      canTrain,
      hint,
    };
  }

  getScoutInfo(units) {
    const scouts = units.filter((u) => u.isScout && !u.dead && !u.wounded);
    if (scouts.length === 0) return null;
    const first = scouts[0];
    const modes = new Set(scouts.map((s) => s.scoutMode));
    const states = new Set(scouts.map((s) => s.scoutState));
    return {
      count: scouts.length,
      mode: modes.size === 1 ? first.scoutMode : 'mixed',
      state: states.size === 1 ? first.scoutState : 'mixed',
      spotted: scouts.some((s) => s.scoutSpotted),
      observeRemaining: first.scoutState === 'observe' && first.scoutObserveUntil !== null
        ? Math.max(0, first.scoutObserveUntil - this.town.time) : null,
      armyReport: this.playerReport ? { ...this.playerReport } : null,
      canRecall: states.size > 0 && scouts.some((s) => s.scoutState !== 'idle' || s.scoutSpotted),
    };
  }

  // ---------- Test view: whole map and what the Romans know ----------

  setTestReveal(value) {
    this.testReveal = Boolean(value);
    this.markers.visible = this.testReveal;
    this._markerDirty = true;
    if (this.testReveal) this._refreshMarkers(true);
  }

  _refreshMarkers(force = false) {
    if (!this.testReveal) return;
    const now = this.town.time;
    if (!force && !this._markerDirty && now - this._markerRefreshAt < 0.5) return;
    this._markerRefreshAt = now;
    this._markerDirty = false;
    while (this.markers.children.length > 0) {
      this.markers.remove(this.markers.children[this.markers.children.length - 1]);
    }
    const lift = this.sc.intel.markerLift;
    for (const rec of this.roman.knownBuildings.values()) {
      const b = this.town.buildings.find((entry) => entry.uid === rec.uid);
      if (!b || b.health <= 0) continue;
      const ring = new THREE.Mesh(this._markerGeometry, this._markerMaterials.building);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(b.x, this.terrain.heightAt(b.x, b.z) + lift, b.z);
      ring.renderOrder = 55;
      this.markers.add(ring);
    }
    const kingMark = this.roman.knownKing;
    if (kingMark) {
      const king = this.unitSystem.units.find((u) => u.isKing && !u.dead);
      if (king) {
        const ring = new THREE.Mesh(this._markerGeometry, this._markerMaterials.king);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(kingMark.x, this.terrain.heightAt(kingMark.x, kingMark.z) + lift + 0.02, kingMark.z);
        ring.renderOrder = 56;
        this.markers.add(ring);
      }
    }
  }

  readoutText() {
    const known = [...this.roman.knownBuildings.values()];
    const names = known.map((rec) => this.settings.buildings.types[rec.type]?.menuLabel || rec.type);
    const kingText = this.roman.knownKing ? 'King seen' : 'King unknown';
    let text = `Romans know: ${known.length} ${known.length === 1 ? 'building' : 'buildings'}${names.length ? ` (${names.join(', ')})` : ''} · ${kingText}`;
    if (this.playerReport) {
      const r = this.playerReport;
      text += r.regrouping
        ? ` · Scout report: Romans regrouping, next attack in about ${r.restDays || 1} ${(r.restDays || 1) === 1 ? 'day' : 'days'}`
        : ` · Scout report: ${r.soldiers} soldiers, ${r.scouts} scouts`;
    }
    const mine = this.unitSystem.units.filter((u) => u.isScout && !u.dead).length;
    const theirs = this.unitSystem.units.filter((u) => u.isRomanScout && !u.dead).length;
    text += ` · Scouts: ${mine} yours, ${theirs} Roman`;
    const campsText = this.combat.camps?.readoutText?.();
    if (campsText) text += ` · ${campsText}`;
    return text;
  }

  debugState() {
    const units = this.unitSystem.units;
    return {
      testReveal: this.testReveal,
      night: this.night,
      exploredCells: this.fog.exploredCount(),
      visibleCells: this.fog.visibleCount(),
      romanKnown: [...this.roman.knownBuildings.values()].map((r) => ({
        uid: r.uid, type: r.type, x: r.x, z: r.z, seenAt: r.seenAt,
      })),
      knownKing: this.roman.knownKing ? { ...this.roman.knownKing } : null,
      lastReportAt: this.roman.lastReportAt,
      waveScoutsSent: this.waveScoutsSent,
      playerReport: this.playerReport ? { ...this.playerReport } : null,
      playerScouts: units.filter((u) => u.isScout && !u.dead).map((s) => ({
        id: s.id, x: s.x, z: s.z, mode: s.scoutMode, state: s.scoutState,
        target: s.scoutTarget ? { ...s.scoutTarget } : null,
        health: s.health, maxHealth: s.maxHealth, spotted: s.scoutSpotted,
        chased: units.some((r) => r.chaseScoutId === s.id),
      })),
      romanScouts: units.filter((u) => u.isRomanScout && !u.dead).map((s) => ({
        id: s.id, x: s.x, z: s.z, state: s.scoutState,
        pending: s.scoutPending.length, pendingKing: Boolean(s.scoutPendingKing),
        health: s.health, maxHealth: s.maxHealth,
        returnPoint: s.scoutReturnPoint ? { ...s.scoutReturnPoint } : null,
        chasing: s.chaseScoutId ?? null,
      })),
    };
  }

  update(dt, phase) {
    this.night = phase === 'Night';
    const now = this.town.time;
    this._maybeSpawnRomanScouts(now);
    this._updateLodges(dt);
    this._updatePlayerScouts(dt, now);
    this._updateRomanScouts(dt, now);
    this._updateSpottings(dt, now);
    if (this.testReveal) this._refreshMarkers();
  }
}
