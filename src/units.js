import * as THREE from '../vendor/three.module.min.js';

const TWO_PI = Math.PI * 2;

// The King and the townsfolk. All movement, separation and ground-following is here.
export class UnitSystem {
  constructor(scene, terrain, settings) {
    this.scene = scene;
    this.terrain = terrain;
    this.settings = settings;
    this.u = settings.units;
    this.half = terrain.half;
    this.rings = settings.units.look.rings;
    this.personLook = settings.units.look.person;
    this.kingLook = settings.units.look.king;
    this.romanLook = settings.units.look.roman;
    this.scoutLook = settings.units.look.scout;
    this.romanScoutLook = settings.units.look.romanScout;
    this.weaponLook = settings.units.look.weapons;
    this.gearLook = settings.units.look.soldierGear;
    this.ladderLook = settings.units.look.ladder;
    this.romanLeaderLook = settings.units.look.romanLeader;
    // Update 13A: per-type town soldier and Roman troop looks (shape and colour).
    this.townSoldierTypes = settings.units.look.townSoldierTypes || {};
    this.romanTypeLook = settings.units.look.romanTypeLook || {};
    this.names = settings.units.names || [];
    this.units = [];
    this.personIndex = 0;
    this.romanIndex = 0;
    this.nextId = 0;
    // Update 8: weather movement multiplier, set by main once the weather exists.
    this.speedMult = null;
    this._hashCell = Math.max(2,
      (Math.max(
        this.personLook.radius, this.kingLook.radius, this.romanLook.radius,
      ) * 2 + this.u.separationGap + this.u.separationReach) * 1.15);

    this._createSharedParts();
  }

  // Update 13A: one shared material per colour, so 300 units keep sharing a small set of materials.
  _lookMat(hex, opts = {}) {
    const key = `${hex}|${opts.roughness ?? 0.9}|${opts.metalness ?? 0}|${opts.flatShading ?? true}`;
    if (!this._matCache.has(key)) {
      this._matCache.set(key, new THREE.MeshStandardMaterial({
        color: hex,
        roughness: opts.roughness ?? 0.9,
        metalness: opts.metalness ?? 0,
        flatShading: opts.flatShading ?? true,
      }));
    }
    return this._matCache.get(key);
  }

  _createSharedParts() {
    const p = this.personLook;
    const k = this.kingLook;
    const ring = this.rings;
    this._matCache = new Map();

    const personBodyMaterial = new THREE.MeshStandardMaterial({
      color: p.bodyColor,
      roughness: 0.9,
      metalness: 0,
      flatShading: true,
    });
    const kingBodyMaterial = new THREE.MeshStandardMaterial({
      color: k.bodyColor,
      roughness: 0.9,
      metalness: 0,
      flatShading: true,
    });
    const headMaterial = new THREE.MeshStandardMaterial({
      color: p.headColor,
      roughness: 0.9,
      metalness: 0,
    });
    const kingHeadMaterial = new THREE.MeshStandardMaterial({
      color: k.headColor,
      roughness: 0.9,
      metalness: 0,
    });
    const goldMaterial = new THREE.MeshStandardMaterial({
      color: k.crownColor,
      roughness: 0.55,
      metalness: 0.15,
      flatShading: true,
    });
    const spikeMaterial = new THREE.MeshStandardMaterial({
      color: k.spikeColor,
      roughness: 0.55,
      metalness: 0.15,
      flatShading: true,
    });
    const beltMaterial = new THREE.MeshStandardMaterial({
      color: k.beltColor,
      roughness: 0.7,
      metalness: 0.1,
    });

    this.personParts = {
      bodyGeometry: new THREE.CylinderGeometry(
        p.bodyTopRadius, p.bodyBottomRadius, p.bodyHeight, p.bodySegments,
      ),
      bodyMaterial: personBodyMaterial,
      headGeometry: new THREE.SphereGeometry(p.headRadius, p.headSegments, p.headRings),
      headMaterial,
    };

    const scoutLook = this.scoutLook;
    const romanScoutLook = this.romanScoutLook;
    this.scoutParts = {
      bodyGeometry: new THREE.CylinderGeometry(
        scoutLook.bodyTopRadius, scoutLook.bodyBottomRadius, scoutLook.bodyHeight, scoutLook.bodySegments,
      ),
      bodyMaterial: new THREE.MeshStandardMaterial({
        color: scoutLook.bodyColor, roughness: 0.9, metalness: 0, flatShading: true,
      }),
      headGeometry: new THREE.SphereGeometry(scoutLook.headRadius, scoutLook.headSegments, scoutLook.headRings),
      headMaterial: new THREE.MeshStandardMaterial({
        color: scoutLook.headColor, roughness: 0.9, metalness: 0,
      }),
      hoodGeometry: new THREE.CylinderGeometry(
        scoutLook.hoodRadius * 0.82, scoutLook.hoodRadius, scoutLook.hoodHeight, 8,
      ),
      hoodMaterial: new THREE.MeshStandardMaterial({
        color: scoutLook.hoodColor, roughness: 0.9, metalness: 0, flatShading: true,
      }),
    };
    this.romanScoutParts = {
      bodyGeometry: new THREE.CylinderGeometry(
        romanScoutLook.bodyTopRadius, romanScoutLook.bodyBottomRadius, romanScoutLook.bodyHeight, romanScoutLook.bodySegments,
      ),
      bodyMaterial: new THREE.MeshStandardMaterial({
        color: romanScoutLook.bodyColor, roughness: 0.9, metalness: 0, flatShading: true,
      }),
      headGeometry: new THREE.SphereGeometry(romanScoutLook.headRadius, romanScoutLook.headSegments, romanScoutLook.headRings),
      headMaterial: new THREE.MeshStandardMaterial({
        color: romanScoutLook.headColor, roughness: 0.9, metalness: 0,
      }),
      hoodGeometry: new THREE.CylinderGeometry(
        romanScoutLook.hoodRadius * 0.82, romanScoutLook.hoodRadius, romanScoutLook.hoodHeight, 8,
      ),
      hoodMaterial: new THREE.MeshStandardMaterial({
        color: romanScoutLook.hoodColor, roughness: 0.9, metalness: 0, flatShading: true,
      }),
    };

    this.kingParts = {
      bodyGeometry: new THREE.CylinderGeometry(
        k.bodyTopRadius, k.bodyBottomRadius, k.bodyHeight, k.bodySegments,
      ),
      bodyMaterial: kingBodyMaterial,
      headGeometry: new THREE.SphereGeometry(k.headRadius, k.headSegments, k.headRings),
      headMaterial: kingHeadMaterial,
      beltGeometry: new THREE.CylinderGeometry(
        k.beltRadius, k.beltRadius, k.beltHeight, k.bodySegments,
      ),
      beltMaterial,
      crownGeometry: new THREE.CylinderGeometry(
        k.crownTopRadius, k.crownBottomRadius, k.crownHeight, k.crownSegments,
      ),
      crownMaterial: goldMaterial,
      spikeGeometry: new THREE.ConeGeometry(k.spikeRadius, k.spikeHeight, 5),
      spikeMaterial,
    };

    this.selectionRingMaterial = new THREE.MeshBasicMaterial({
      color: ring.selectionColor,
      transparent: true,
      opacity: ring.selectionOpacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.kingRingMaterial = new THREE.MeshBasicMaterial({
      color: ring.kingColor,
      transparent: true,
      opacity: ring.kingOpacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.followerRingMaterial = new THREE.MeshBasicMaterial({
      color: ring.followerColor,
      transparent: true,
      opacity: ring.followerOpacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.personRingGeometry = new THREE.RingGeometry(
      ring.personInnerRadius, ring.personOuterRadius, ring.segments,
    );
    this.kingRingGeometry = new THREE.RingGeometry(
      ring.kingInnerRadius, ring.kingOuterRadius, ring.segments,
    );

    const r = this.romanLook;
    this.romanParts = {
      bodyGeometry: new THREE.CylinderGeometry(
        r.bodyTopRadius, r.bodyBottomRadius, r.bodyHeight, r.bodySegments,
      ),
      bodyMaterial: new THREE.MeshStandardMaterial({
        color: r.bodyColor,
        roughness: 0.9,
        metalness: 0,
        flatShading: true,
      }),
      headGeometry: new THREE.SphereGeometry(r.headRadius, r.headSegments, r.headRings),
      headMaterial,
      helmetGeometry: new THREE.CylinderGeometry(
        r.helmetRadius * 0.82, r.helmetRadius, r.helmetHeight, 8,
      ),
      helmetMaterial: new THREE.MeshStandardMaterial({
        color: r.helmetColor,
        roughness: 0.6,
        metalness: 0.2,
        flatShading: true,
      }),
      shieldGeometry: new THREE.BoxGeometry(r.shieldWidth, r.shieldHeight, r.shieldDepth),
      shieldMaterial: new THREE.MeshStandardMaterial({
        color: r.shieldColor,
        roughness: 0.9,
        metalness: 0,
        flatShading: true,
      }),
      spearGeometry: new THREE.CylinderGeometry(0.035, 0.035, r.spearLength, 5),
      spearMaterial: new THREE.MeshStandardMaterial({
        color: r.spearColor,
        roughness: 0.9,
        metalness: 0,
      }),
      // Update 7 troop types: a crest for generals and a simple horse for cavalry.
      crestGeometry: new THREE.BoxGeometry(r.shieldWidth * 0.9, r.shieldWidth * 0.55, r.shieldDepth * 2.2),
      crestMaterial: new THREE.MeshStandardMaterial({
        color: 0xd8432f,
        roughness: 0.9,
        metalness: 0,
        flatShading: true,
      }),
      horseBodyGeometry: new THREE.BoxGeometry(0.55, 0.5, 1.35),
      horseNeckGeometry: new THREE.BoxGeometry(0.26, 0.6, 0.28),
      horseHeadGeometry: new THREE.BoxGeometry(0.28, 0.3, 0.55),
      horseLegGeometry: new THREE.BoxGeometry(0.14, 0.62, 0.14),
      horseMaterial: new THREE.MeshStandardMaterial({
        color: 0x6b4a2f,
        roughness: 0.95,
        metalness: 0,
        flatShading: true,
      }),
    };

    // Update 9: easy-to-spot Roman group leaders (red cross-crest and tall red banner).
    const rl = this.romanLeaderLook;
    this.romanLeaderParts = {
      crestGeometry: new THREE.BoxGeometry(rl.crestWidth, rl.crestHeight, rl.crestDepth),
      crestMaterial: new THREE.MeshStandardMaterial({
        color: rl.crestColor, roughness: 0.85, metalness: 0, flatShading: true,
      }),
      poleGeometry: new THREE.CylinderGeometry(rl.poleRadius, rl.poleRadius, rl.poleHeight, 6),
      poleMaterial: new THREE.MeshStandardMaterial({
        color: rl.poleColor, roughness: 0.9, metalness: 0,
      }),
      bannerGeometry: new THREE.BoxGeometry(rl.bannerWidth, rl.bannerHeight, rl.bannerDepth),
      bannerMaterial: new THREE.MeshStandardMaterial({
        color: rl.bannerColor, roughness: 0.85, metalness: 0, flatShading: true,
      }),
      trimGeometry: new THREE.BoxGeometry(rl.bannerWidth * 0.3, rl.bannerHeight * 1.08, rl.bannerDepth * 1.4),
      trimMaterial: new THREE.MeshStandardMaterial({
        color: rl.bannerTrimColor, roughness: 0.6, metalness: 0.15, flatShading: true,
      }),
    };

    const w = this.weaponLook;
    this.weaponParts = {
      toolGeometry: new THREE.BoxGeometry(w.toolThickness, w.toolLength, w.toolThickness),
      toolMaterial: new THREE.MeshStandardMaterial({
        color: w.toolColor,
        roughness: 0.9,
        metalness: 0,
        flatShading: true,
      }),
      spearShaftGeometry: new THREE.CylinderGeometry(w.spearRadius, w.spearRadius, w.spearLength, 5),
      spearShaftMaterial: new THREE.MeshStandardMaterial({
        color: w.spearColor,
        roughness: 0.9,
        metalness: 0,
      }),
      spearTipGeometry: new THREE.ConeGeometry(w.spearTipRadius, w.spearTipLength, 5),
      spearTipMaterial: new THREE.MeshStandardMaterial({
        color: w.spearTipColor,
        roughness: 0.45,
        metalness: 0.25,
        flatShading: true,
      }),
    };

    const g = this.gearLook;
    this.soldierParts = {
      helmetGeometry: new THREE.CylinderGeometry(
        g.helmetRadius * 0.82, g.helmetRadius, g.helmetHeight, 8,
      ),
      helmetMaterial: new THREE.MeshStandardMaterial({
        color: g.helmetColor,
        roughness: 0.55,
        metalness: 0.2,
        flatShading: true,
      }),
      shieldGeometry: new THREE.BoxGeometry(g.shieldWidth, g.shieldHeight, g.shieldDepth),
      shieldMaterial: new THREE.MeshStandardMaterial({
        color: g.shieldColor,
        roughness: 0.9,
        metalness: 0,
        flatShading: true,
      }),
      javelinShaftGeometry: new THREE.CylinderGeometry(
        g.javelinRadius, g.javelinRadius, g.javelinLength, 5,
      ),
      javelinShaftMaterial: new THREE.MeshStandardMaterial({
        color: g.javelinColor,
        roughness: 0.9,
        metalness: 0,
      }),
      javelinTipGeometry: new THREE.ConeGeometry(0.08, g.javelinTipLength, 5),
      javelinTipMaterial: new THREE.MeshStandardMaterial({
        color: g.javelinTipColor,
        roughness: 0.45,
        metalness: 0.25,
        flatShading: true,
      }),
    };

    const l = this.ladderLook;
    this.ladderParts = {
      railGeometry: new THREE.BoxGeometry(l.railThickness, l.length, l.railThickness),
      rungGeometry: new THREE.BoxGeometry(l.width, l.rungThickness, l.rungThickness),
      railMaterial: new THREE.MeshStandardMaterial({
        color: l.railColor,
        roughness: 0.95,
        metalness: 0,
      }),
      rungMaterial: new THREE.MeshStandardMaterial({
        color: l.rungColor,
        roughness: 0.95,
        metalness: 0,
      }),
    };

    // Update 13A: shared shapes for the readable unit silhouettes (hats, pennants, round shields,
    // bows, slings, swords, horns, cloaks, hoods, tools and a light bolt-thrower frame).
    this.extraParts = {
      hatGeometry: new THREE.ConeGeometry(p.hatRadius, p.hatHeight, 9),
      hatMaterial: this._lookMat(p.hatColor),
      roundShieldGeometry: new THREE.CylinderGeometry(0.3, 0.3, 0.08, 10),
      bowGeometry: new THREE.TorusGeometry(g.bowRadius, g.bowTube, 5, 9, g.bowArc),
      bowMaterial: this._lookMat(0x7d5a35, { roughness: 0.8 }),
      swordGeometry: new THREE.BoxGeometry(0.1, 0.82, 0.1),
      crossguardGeometry: new THREE.BoxGeometry(0.32, 0.08, 0.12),
      steelMaterial: this._lookMat(0xc9c3b6, { roughness: 0.45, metalness: 0.25 }),
      slingBallGeometry: new THREE.IcosahedronGeometry(0.11, 0),
      slingStrapGeometry: new THREE.BoxGeometry(0.045, 0.42, 0.045),
      slingMaterial: this._lookMat(0x9a8a6c, { roughness: 0.9 }),
      staffGeometry: new THREE.CylinderGeometry(0.055, 0.055, 1.45, 5),
      hammerGeometry: new THREE.BoxGeometry(0.44, 0.2, 0.2),
      hornGeometry: new THREE.ConeGeometry(0.17, 1, 6, 1, true),
      cloakGeometry: new THREE.BoxGeometry(1, 1, 1),
      hoodGeometry: new THREE.ConeGeometry(0.3, 0.36, 7),
      bannerPoleGeometry: new THREE.CylinderGeometry(0.04, 0.04, 2.6, 5),
      bannerGeometry: new THREE.BoxGeometry(0.6, 0.42, 0.05),
      bannerTrimGeometry: new THREE.BoxGeometry(0.17, 0.46, 0.07),
      siegeFrameGeometry: new THREE.BoxGeometry(0.9, 0.2, 1.3),
      siegeArmGeometry: new THREE.BoxGeometry(0.14, 0.14, 1.5),
      siegeBoltGeometry: new THREE.BoxGeometry(0.08, 0.08, 1.25),
      woodMaterial: this._lookMat(0x7a5a3a, { roughness: 0.9 }),
    };
    this.townTypeParts = {};
    for (const [typeId, t] of Object.entries(this.townSoldierTypes)) {
      this.townTypeParts[typeId] = {
        body: this._lookMat(t.bodyColor),
        helmet: this._lookMat(t.helmetColor ?? g.helmetColor, { roughness: 0.55, metalness: 0.2 }),
        shield: this._lookMat(t.shieldColor ?? g.shieldColor),
        horn: this._lookMat(t.hornColor ?? 0xe0c48a, { roughness: 0.6, metalness: 0.1 }),
        hood: t.hood ? this._lookMat(t.hoodColor ?? 0x36552f) : null,
        cloak: t.cloak ? this._lookMat(t.cloakColor ?? 0x4f6444) : null,
        banner: t.banner ? this._lookMat(t.bannerColor ?? 0x33437a) : null,
        bannerTrim: t.banner ? this._lookMat(t.bannerTrimColor ?? 0xe6b957, { roughness: 0.6, metalness: 0.15 }) : null,
      };
    }
    this.romanTypeMats = {};
    for (const [typeId, t] of Object.entries(this.romanTypeLook)) {
      this.romanTypeMats[typeId] = {
        body: this._lookMat(t.bodyColor),
        helmet: t.helmet ? this._lookMat(t.helmetColor ?? r.helmetColor, { roughness: 0.55, metalness: 0.2 }) : null,
        shield: this._lookMat(t.shieldColor ?? r.shieldColor),
        hood: t.hood ? this._lookMat(t.hoodColor ?? 0x36425c) : null,
      };
    }
    this.romanExtraParts = {
      roundShieldGeometry: this.extraParts.roundShieldGeometry,
      bowGeometry: this.extraParts.bowGeometry,
      slingBallGeometry: this.extraParts.slingBallGeometry,
      slingStrapGeometry: this.extraParts.slingStrapGeometry,
      staffGeometry: this.extraParts.staffGeometry,
      hammerGeometry: this.extraParts.hammerGeometry,
      siegeFrameGeometry: this.extraParts.siegeFrameGeometry,
      siegeArmGeometry: this.extraParts.siegeArmGeometry,
      siegeBoltGeometry: this.extraParts.siegeBoltGeometry,
    };
  }

  spawnInitial() {
    const spawn = this.u.spawn;
    this._addUnit('king', spawn.king.x, spawn.king.z, 0);
    const count = Math.min(this.u.peopleCount, spawn.people.length);
    for (let i = 0; i < count; i++) {
      this._addUnit('person', spawn.people[i].x, spawn.people[i].z, this.personIndex++);
    }
  }

  // Adds a new free civilian (a newcomer). Returns the unit.
  addPerson(x, z) {
    return this._addUnit('person', x, z, this.personIndex++);
  }

  // Adds a Roman soldier. Returns the unit.
  addRoman(x, z) {
    return this._addUnit('roman', x, z, this.romanIndex++);
  }

  // Update 9: adds a newly elected King where the winning candidate stood.
  addKing(x, z, facing = 0) {
    const unit = this._addUnit('king', x, z, 0);
    unit.facing = facing;
    this._syncTransform(unit);
    return unit;
  }

  // Adds a town foot scout. These are player-controlled for scouting only.
  addScout(x, z) {
    return this._addUnit('scout', x, z, this.personIndex++);
  }

  // Adds a Roman scout. They explore, report, and can be killed before they get back.
  addRomanScout(x, z) {
    return this._addUnit('romanScout', x, z, this.romanIndex++);
  }

  _addUnit(kind, x, z, index) {
    const isKing = kind === 'king';
    const isRoman = kind === 'roman';
    const isScout = kind === 'scout';
    const isRomanScout = kind === 'romanScout';
    const team = isRoman || isRomanScout ? 'roman' : 'town';
    const look = isKing
      ? this.kingLook
      : isRomanScout ? this.romanScoutLook
        : isRoman ? this.romanLook
          : isScout ? this.scoutLook : this.personLook;

    const group = new THREE.Group();
    group.name = isKing
      ? 'unit-king'
      : isRomanScout ? `unit-roman-scout-${index + 1}`
        : isRoman ? `unit-roman-${index + 1}`
          : isScout ? `unit-scout-${index + 1}` : `unit-person-${index + 1}`;

    const visual = isKing
      ? this._createKingVisual(look)
      : isRomanScout ? this._createScoutVisual(look, true)
        : isRoman ? this._createRomanVisual(look)
          : isScout ? this._createScoutVisual(look, false) : this._createPersonVisual(look);
    group.add(visual);

    let selectionRing = null;
    let kingRing = null;
    let followerRing = null;
    let toolMesh = null;
    let spearMesh = null;
    let weaponVisual = null;
    let soldierGear = null;

    if (!isRoman && !isRomanScout) {
      selectionRing = new THREE.Mesh(
        isKing ? this.kingRingGeometry : this.personRingGeometry,
        this.selectionRingMaterial,
      );
      selectionRing.rotation.x = -Math.PI / 2;
      selectionRing.position.y = this.rings.y;
      selectionRing.renderOrder = 3;
      selectionRing.visible = false;
      group.add(selectionRing);

      if (isKing) {
        kingRing = new THREE.Mesh(this.kingRingGeometry, this.kingRingMaterial);
        kingRing.rotation.x = -Math.PI / 2;
        kingRing.position.y = this.rings.y;
        kingRing.renderOrder = 2;
        group.add(kingRing);
      } else if (!isScout) {
        followerRing = new THREE.Mesh(this.personRingGeometry, this.followerRingMaterial);
        followerRing.rotation.x = -Math.PI / 2;
        followerRing.position.y = this.rings.y;
        followerRing.renderOrder = 2;
        followerRing.visible = false;
        group.add(followerRing);

        weaponVisual = this._createWeaponVisual();
        visual.add(weaponVisual);
        toolMesh = weaponVisual.userData.tool;
        spearMesh = weaponVisual.userData.spear;
        soldierGear = this._createSoldierGear();
        visual.add(soldierGear.group);
      }
    }

    const healthKey = isKing
      ? 'king'
      : isRomanScout ? 'romanScout'
        : isScout ? 'scout'
          : isRoman ? 'roman' : 'civilian';
    const maxHealth = this.settings.combat.health[healthKey];
    const scoutCfg = this.settings.scouting;
    const startSpeed = isKing
      ? this.u.kingSpeed
      : isRoman
        ? this.settings.combat.romans.speed
        : isRomanScout
          ? scoutCfg.romanScout.speed
          : isScout
            ? scoutCfg.scout.speedCareful
            : this.u.moveSpeed;

    const unit = {
      id: this.nextId++,
      personNumber: index,
      kind,
      team,
      isKing,
      isRoman,
      isScout,
      isRomanScout,
      scoutMode: isScout ? 'careful' : null,
      scoutState: isScout ? 'idle' : isRomanScout ? 'explore' : null,
      scoutTarget: null,
      scoutObserveUntil: null,
      scoutSpotted: false,
      scoutReturnPoint: null,
      scoutWaypointIndex: 0,
      scoutPending: [],
      scoutPendingKing: null,
      scoutAttackTimer: 0,
      chaseScoutId: null,
      hiddenByFog: false,
      x,
      z,
      radius: look.radius,
      speed: startSpeed,
      group,
      visual,
      selectionRing,
      kingRing,
      followerRing,
      weaponVisual,
      toolMesh,
      spearMesh,
      selected: false,
      path: null,
      pathIndex: 0,
      goal: null,
      moving: false,
      facing: isRoman ? Math.PI : 0,
      bobPhase: index * 1.73,
      bobOffset: 0,
      prevX: x,
      prevZ: z,
      employer: null,
      workKey: null,
      workSpot: null,
      townJob: null,
      home: null,
      wasHomeless: false,
      following: false,
      followReturnEmployer: null,
      followRetry: 0,
      wanderPause: null,
      health: maxHealth,
      maxHealth,
      wounded: false,
      recoverAt: 0,
      lastDamagedAt: -Infinity,
      dead: false,
      militia: false,
      weapon: null,
      repairer: false,
      repairTarget: null,
      repairPathFor: 0,
      militiaReturnEmployer: null,
      militiaTargetId: null,
      militiaChaseKey: null,
      chaseGoal: null,
      attackTimer: 0,
      thinkTimer: 0,
      flowDir: null,
      breachUid: 0,
      targetKind: null,
      targetUid: null,
      damage: 0,
      // Update 6 finish: names, soldiers and Roman ladders.
      name: '',
      soldierType: null,
      // Update 11A: gear picked up at an armoury or stable, horses and lasting injuries.
      gearQueue: [],
      hasGear: true,
      hasHorse: false,
      horseDismissed: false,
      gearNote: null,
      injury: null,
      xp: 0,
      kills: 0,
      battles: 0,
      inTraining: false,
      trainingCampUid: 0,
      trainingRemaining: 0,
      trainingType: null,
      returningToWork: false,
      returnCampUid: 0,
      returningAt: null,
      soldierTargetId: null,
      soldierChaseKey: null,
      soldierGoal: null,
      // Update 14: formations and battle orders.
      order: 'attackMove',
      fireMode: 'atWill',
      formationId: null,
      formActive: false,
      formX: 0,
      formZ: 0,
      formFacing: null,
      formHold: false,
      chasing: false,
      braced: false,
      orderSpeedMult: 1,
      formationSpeedMult: 1,
      chargeRun: 0,
      chargeImpact: false,
      formPath: null,
      formPathIndex: 0,
      formPathAge: 0,
      formStall: 0,
      formStallTimer: 0,
      formLastX: 0,
      formLastZ: 0,
      cavRun: 0,
      cavStaggerUntil: 0,
      hasLadder: false,
      climbUid: 0,
      climbRemaining: -1,
      ladderMesh: null,
      soldierGear,
      // Update 7: Roman troop types, camp guards and camp raid tasks.
      romanType: null,
      armour: 0,
      tacticBlock: 0,
      attackRange: 0,
      attackIntervalBase: 0,
      buildingDamageMult: 1,
      cavalry: false,
      isGeneral: false,
      isCampGarrison: false,
      campId: 0,
      waveId: null,
      guardSpot: null,
      guardFacing: 0,
      campTask: null,
      campGoalKey: null,
      repathTimer: 0,
      mount: null,
      mountOffset: 0,
      // Update 9: morale, group and leader fields.
      groupId: null,
      routing: false,
      strength: 0,
      isRomanLeader: false,
      warHorn: false,
      // Update 11B: siege weapons, testudo and what the Romans have seen.
      siege: false,
      isArtillery: false,
      rangedRoman: false,
      canTestudo: false,
      testudo: false,
      shieldBlock: 0,
      cavalryCounter: 0,
      // Update 12: records, soldier stats, Champions and weapons.
      strength: 0,
      // Fields below are shared with Roman strength where it already applies.
      champion: false,
      leadersSlain: 0,
      damageBlocked: 0,
      growthHealth: 0,
      weaponId: null,
    };
    if (team === 'town') {
      unit.strength = this.settings.records?.startStrength ?? 20;
      if (isKing) unit.name = 'The King';
      else unit.name = this.names.length
        ? this.names[index % this.names.length]
        : `Person ${index + 1}`;
    }

    this._syncTransform(unit);
    this.scene.add(group);
    this.units.push(unit);
    return unit;
  }

  // Update 13A: town soldier gear now holds every shape a type can use. refreshWeaponVisual()
  // shows the right ones (and colours) for each soldier type.
  _createSoldierGear() {
    const g = this.gearLook;
    const parts = this.soldierParts;
    const ex = this.extraParts;
    const group = new THREE.Group();
    group.name = 'soldier-gear';
    group.visible = false;

    const helmet = new THREE.Mesh(parts.helmetGeometry, parts.helmetMaterial);
    helmet.position.y = g.helmetY;
    helmet.castShadow = true;
    group.add(helmet);

    const shield = new THREE.Mesh(parts.shieldGeometry, parts.shieldMaterial);
    shield.position.set(g.shieldX, g.shieldY, g.shieldZ);
    shield.rotation.y = 0.2;
    shield.castShadow = true;
    group.add(shield);

    const roundShield = new THREE.Mesh(ex.roundShieldGeometry, parts.shieldMaterial);
    roundShield.position.set(g.shieldX, g.shieldY, g.shieldZ + 0.06);
    roundShield.rotation.x = Math.PI / 2;
    roundShield.castShadow = true;
    roundShield.visible = false;
    group.add(roundShield);

    const javelin = new THREE.Group();
    const shaft = new THREE.Mesh(parts.javelinShaftGeometry, parts.javelinShaftMaterial);
    shaft.castShadow = true;
    javelin.add(shaft);
    const tip = new THREE.Mesh(parts.javelinTipGeometry, parts.javelinTipMaterial);
    tip.position.y = g.javelinLength / 2 + g.javelinTipLength * 0.3;
    javelin.add(tip);
    javelin.position.set(g.javelinX, g.javelinY, 0.05);
    javelin.rotation.z = -0.25;
    javelin.visible = false;
    group.add(javelin);

    // Short sword: blade and crossguard.
    const sword = new THREE.Group();
    const blade = new THREE.Mesh(ex.swordGeometry, ex.steelMaterial);
    const guard = new THREE.Mesh(ex.crossguardGeometry, ex.woodMaterial);
    guard.position.y = -0.36;
    sword.add(blade, guard);
    sword.position.set(g.handX, g.spearY + 0.06, 0.06);
    sword.rotation.z = -0.34;
    sword.visible = false;
    group.add(sword);

    // Bow for archers, sling for slingers, war horn for the horn blower.
    const bow = new THREE.Mesh(ex.bowGeometry, ex.bowMaterial);
    bow.position.set(g.handX + 0.04, 0.98, 0.12);
    bow.rotation.set(0, 0.3, (Math.PI - g.bowArc) / 2 - 0.2);
    bow.visible = false;
    group.add(bow);

    const sling = new THREE.Group();
    const strap = new THREE.Mesh(ex.slingStrapGeometry, ex.slingMaterial);
    strap.rotation.z = 0.5;
    const stone = new THREE.Mesh(ex.slingBallGeometry, ex.slingMaterial);
    stone.position.set(0.2, -0.26, 0);
    sling.add(strap, stone);
    sling.position.set(g.handX, 0.88, 0.1);
    sling.visible = false;
    group.add(sling);

    const horn = new THREE.Mesh(ex.hornGeometry, ex.hornMaterial);
    horn.position.set(g.handX + 0.02, 1.24, 0.24);
    horn.rotation.set(0.45, 0, -1.05);
    horn.visible = false;
    group.add(horn);

    // Hood, cloak and banner (archers, scouts, nobles).
    const hood = new THREE.Mesh(ex.hoodGeometry, parts.helmetMaterial);
    hood.position.y = 1.5;
    hood.scale.set(0.95, 0.85, 0.95);
    hood.visible = false;
    group.add(hood);

    const cloak = new THREE.Mesh(ex.cloakGeometry, parts.shieldMaterial);
    cloak.position.set(0, 0.72, -0.3);
    cloak.scale.set(0.62, 0.96, 0.14);
    cloak.visible = false;
    group.add(cloak);

    const banner = new THREE.Group();
    const pole = new THREE.Mesh(ex.bannerPoleGeometry, ex.woodMaterial);
    pole.position.set(-0.34, 1.3, -0.24);
    const flag = new THREE.Mesh(ex.bannerGeometry, parts.shieldMaterial);
    flag.position.set(-0.34 + 0.33, 1.82, -0.24);
    const trim = new THREE.Mesh(ex.bannerTrimGeometry, ex.steelMaterial);
    trim.position.set(-0.34 + 0.03, 1.82, -0.24);
    banner.add(pole, flag, trim);
    banner.visible = false;
    group.add(banner);

    return { group, helmet, shield, roundShield, javelin, sword, bow, sling, horn, hood, cloak, banner, flag, trim };
  }

  _createWeaponVisual() {
    const w = this.weaponLook;
    const parts = this.weaponParts;
    const group = new THREE.Group();
    group.name = 'weapon';

    const tool = new THREE.Mesh(parts.toolGeometry, parts.toolMaterial);
    tool.position.set(w.handX, w.toolY, w.handZ);
    tool.rotation.z = w.toolTilt;
    tool.castShadow = true;
    tool.visible = false;
    group.add(tool);

    const spear = new THREE.Group();
    const shaft = new THREE.Mesh(parts.spearShaftGeometry, parts.spearShaftMaterial);
    shaft.castShadow = true;
    spear.add(shaft);
    const tip = new THREE.Mesh(parts.spearTipGeometry, parts.spearTipMaterial);
    tip.position.y = w.spearLength / 2 + w.spearTipLength * 0.35;
    spear.add(tip);
    spear.position.set(w.handX, w.spearY, w.handZ);
    spear.rotation.z = w.spearTilt;
    spear.visible = false;
    group.add(spear);

    group.userData.tool = tool;
    group.userData.spear = spear;
    return group;
  }

  // Romans are low-poly and skip shadows so 300 of them stay cheap to draw.
  _createRomanVisual(look) {
    const visual = new THREE.Group();
    const parts = this.romanParts;
    const ex = this.extraParts;

    const body = new THREE.Mesh(parts.bodyGeometry, parts.bodyMaterial);
    body.position.y = look.bodyBaseY + look.bodyHeight / 2;
    body.receiveShadow = true;
    visual.add(body);

    const head = new THREE.Mesh(parts.headGeometry, parts.headMaterial);
    head.position.y = look.headY;
    visual.add(head);

    const helmet = new THREE.Mesh(parts.helmetGeometry, parts.helmetMaterial);
    helmet.position.y = look.helmetY;
    visual.add(helmet);

    const shield = new THREE.Mesh(parts.shieldGeometry, parts.shieldMaterial);
    shield.position.set(look.shieldX, look.shieldY, look.shieldZ);
    shield.rotation.y = look.shieldTilt;
    visual.add(shield);

    // Update 13A: round shield, hood, bow, sling, engineer staff and siege frame, shown per type.
    const roundShield = new THREE.Mesh(ex.roundShieldGeometry, parts.shieldMaterial);
    roundShield.position.set(look.shieldX * 0.9, look.shieldY + 0.02, look.shieldZ + 0.06);
    roundShield.rotation.x = Math.PI / 2;
    roundShield.visible = false;
    visual.add(roundShield);

    const spear = new THREE.Mesh(parts.spearGeometry, parts.spearMaterial);
    spear.position.set(0.42, 0.98, 0.06);
    spear.rotation.z = -0.2;
    visual.add(spear);

    const crest = new THREE.Mesh(parts.crestGeometry, parts.crestMaterial);
    crest.position.y = look.helmetY + look.helmetRadius * 0.6;
    crest.visible = false;
    visual.add(crest);

    const hood = new THREE.Mesh(ex.hoodGeometry, parts.helmetMaterial);
    hood.position.y = look.headY + 0.1;
    hood.scale.setScalar(0.9);
    hood.visible = false;
    visual.add(hood);

    const bow = new THREE.Mesh(ex.bowGeometry, ex.bowMaterial);
    bow.position.set(0.42, 0.98, 0.12);
    bow.rotation.set(0, 0.35, (Math.PI - this.gearLook.bowArc) / 2 - 0.2);
    bow.visible = false;
    visual.add(bow);

    const sling = new THREE.Group();
    const strap = new THREE.Mesh(ex.slingStrapGeometry, ex.slingMaterial);
    strap.rotation.z = 0.5;
    const ball = new THREE.Mesh(ex.slingBallGeometry, ex.slingMaterial);
    ball.position.set(0.2, -0.26, 0);
    sling.add(strap, ball);
    sling.position.set(0.42, 0.86, 0.12);
    sling.visible = false;
    visual.add(sling);

    const staff = new THREE.Group();
    const staffShaft = new THREE.Mesh(ex.staffGeometry, ex.woodMaterial);
    staffShaft.position.y = 0.05;
    const staffHead = new THREE.Mesh(ex.hammerGeometry, ex.steelMaterial);
    staffHead.position.y = 0.74;
    staff.add(staffShaft, staffHead);
    staff.position.set(0.42, 0.82, 0.05);
    staff.rotation.z = -0.18;
    staff.visible = false;
    visual.add(staff);

    const frame = new THREE.Group();
    const frameBase = new THREE.Mesh(ex.siegeFrameGeometry, ex.woodMaterial);
    frameBase.position.set(0.16, 1.06, 0.08);
    const frameArm = new THREE.Mesh(ex.siegeArmGeometry, ex.woodMaterial);
    frameArm.position.set(0.16, 1.22, 0.46);
    const frameBolt = new THREE.Mesh(ex.siegeBoltGeometry, ex.steelMaterial);
    frameBolt.position.set(0.16, 1.22, 0.72);
    frame.add(frameBase, frameArm, frameBolt);
    frame.visible = false;
    visual.add(frame);

    visual.userData.romanRefs = { body, helmet, shield, roundShield, spear, crest, hood, bow, sling, staff, frame };
    visual.scale.setScalar(look.scale);
    return visual;
  }

  // Changes how a Roman looks and moves for its troop type (shield shape and colour, tunic colour,
  // weapon, hood, horse, crest, banner and size).
  setRomanType(unit, typeId) {
    if (!unit || !unit.isRoman) return;
    const types = this.settings.combat.romans.types || {};
    const type = types[typeId] || types.legionary || {};
    unit.romanType = types[typeId] ? typeId : 'legionary';
    const look = this.romanTypeLook[unit.romanType] || null;
    const mats = this.romanTypeMats[unit.romanType] || null;
    const r = this.romanLook;
    const refs = unit.visual?.userData?.romanRefs;
    if (refs) {
      if (look && mats) {
        const weapon = look.weapon || 'spear';
        if (refs.body) refs.body.material = mats.body;
        if (refs.helmet) {
          refs.helmet.visible = Boolean(look.helmet);
          if (mats.helmet) refs.helmet.material = mats.helmet;
        }
        if (refs.hood) {
          refs.hood.visible = Boolean(look.hood);
          if (mats.hood) refs.hood.material = mats.hood;
        }
        if (refs.shield) {
          refs.shield.visible = look.shield === 'rect';
          if (mats.shield) refs.shield.material = mats.shield;
          refs.shield.scale.set(
            (look.shieldWidth || 0.46) / r.shieldWidth,
            (look.shieldHeight || 0.8) / r.shieldHeight,
            1,
          );
        }
        if (refs.roundShield) {
          refs.roundShield.visible = look.shield === 'round';
          if (mats.shield) refs.roundShield.material = mats.shield;
          const k = (look.shieldSize || 0.54) / 0.6;
          refs.roundShield.scale.set(k, 1, k);
        }
        if (refs.spear) refs.spear.visible = weapon === 'spear';
        if (refs.bow) refs.bow.visible = weapon === 'bow';
        if (refs.sling) refs.sling.visible = weapon === 'sling';
        if (refs.staff) refs.staff.visible = weapon === 'staff';
        if (refs.frame) refs.frame.visible = Boolean(look.siegeFrame);
      } else {
        if (refs.shield) refs.shield.visible = !type.noShield;
        if (refs.spear) refs.spear.visible = !(type.ranged || (type.range || 0) > 3);
      }
      if (refs.crest) refs.crest.visible = Boolean(type.general);
    }
    if (unit.visual) unit.visual.scale.setScalar(r.scale * (type.scale || look?.scaleMult || 1));
    // Update 9: centurions show a red cross-crest; standard bearers carry a tall red banner.
    const marker = this._ensureLeaderVisual(unit);
    marker.crest.visible = unit.romanType === 'centurion';
    marker.bannerGroup.visible = unit.romanType === 'standardBearer';
    if (type.cavalry && !unit.mount && unit.group) {
      unit.mount = this._createHorse();
      unit.group.add(unit.mount);
    }
    unit.mountOffset = type.cavalry ? 0.82 : 0;
    if (unit.mount) unit.mount.visible = Boolean(type.cavalry) && !unit.wounded;
  }

  _ensureLeaderVisual(unit) {
    if (unit.leaderVisual) return unit.leaderVisual;
    const rl = this.romanLeaderLook;
    const parts = this.romanLeaderParts;
    const crest = new THREE.Mesh(parts.crestGeometry, parts.crestMaterial);
    crest.position.set(0, rl.crestY, 0);
    crest.visible = false;
    const bannerGroup = new THREE.Group();
    bannerGroup.name = 'standard-banner';
    const pole = new THREE.Mesh(parts.poleGeometry, parts.poleMaterial);
    pole.position.set(rl.poleX, rl.poleHeight / 2 + 0.05, rl.poleZ);
    bannerGroup.add(pole);
    const banner = new THREE.Mesh(parts.bannerGeometry, parts.bannerMaterial);
    banner.position.set(rl.poleX + rl.bannerWidth / 2 + 0.02, rl.bannerY, rl.poleZ);
    bannerGroup.add(banner);
    const trim = new THREE.Mesh(parts.trimGeometry, parts.trimMaterial);
    trim.position.set(rl.poleX + 0.02, rl.bannerY, rl.poleZ);
    bannerGroup.add(trim);
    bannerGroup.visible = false;
    if (unit.visual) unit.visual.add(crest);
    if (unit.group) unit.group.add(bannerGroup);
    unit.leaderVisual = { crest, bannerGroup };
    return unit.leaderVisual;
  }

  // Removes the ladder mesh when a unit becomes a leader who carries no ladder.
  removeRomanLadder(unit) {
    if (!unit || !unit.ladderMesh) return;
    if (unit.ladderMesh.parent) unit.ladderMesh.parent.remove(unit.ladderMesh);
    unit.ladderMesh = null;
    unit.hasLadder = false;
  }

  _createHorse() {
    const group = new THREE.Group();
    group.name = 'horse';
    const parts = this.romanParts;
    const body = new THREE.Mesh(parts.horseBodyGeometry, parts.horseMaterial);
    body.position.set(0, 0.78, 0);
    group.add(body);
    const neck = new THREE.Mesh(parts.horseNeckGeometry, parts.horseMaterial);
    neck.position.set(0, 1.08, 0.42);
    neck.rotation.x = 0.5;
    group.add(neck);
    const head = new THREE.Mesh(parts.horseHeadGeometry, parts.horseMaterial);
    head.position.set(0, 1.3, 0.68);
    group.add(head);
    for (const [x, z] of [[-0.2, 0.38], [0.2, 0.38], [-0.2, -0.38], [0.2, -0.38]]) {
      const leg = new THREE.Mesh(parts.horseLegGeometry, parts.horseMaterial);
      leg.position.set(x, 0.31, z);
      group.add(leg);
    }
    return group;
  }

  // Town scouts wear a green hood; Roman scouts wear a dull brown hood.
  _createScoutVisual(look, romanScout) {
    const visual = new THREE.Group();
    const parts = romanScout ? this.romanScoutParts : this.scoutParts;

    const body = new THREE.Mesh(parts.bodyGeometry, parts.bodyMaterial);
    body.position.y = look.bodyBaseY + look.bodyHeight / 2;
    body.castShadow = !romanScout;
    body.receiveShadow = true;
    visual.add(body);

    const head = new THREE.Mesh(parts.headGeometry, parts.headMaterial);
    head.position.y = look.headY;
    head.castShadow = !romanScout;
    visual.add(head);

    const hood = new THREE.Mesh(parts.hoodGeometry, parts.hoodMaterial);
    hood.position.y = look.hoodY;
    hood.castShadow = !romanScout;
    visual.add(hood);

    // Update 13A: pointed hood peak, and a long cloak for the town scout.
    if (look.hoodPeakHeight) {
      const peakGeo = new THREE.ConeGeometry(look.hoodPeakRadius, look.hoodPeakHeight, 7);
      const peak = new THREE.Mesh(peakGeo, parts.hoodMaterial);
      peak.position.y = look.hoodPeakY;
      peak.castShadow = !romanScout;
      visual.add(peak);
    }
    if (look.cloakColor !== undefined) {
      const cloakGeo = new THREE.BoxGeometry(look.cloakWidth, look.cloakHeight, look.cloakDepth);
      const cloak = new THREE.Mesh(cloakGeo, this._lookMat(look.cloakColor));
      cloak.position.set(0, look.cloakY, look.cloakZ);
      cloak.castShadow = true;
      visual.add(cloak);
    }

    visual.scale.setScalar(look.scale);
    return visual;
  }

  _createPersonVisual(look) {
    const visual = new THREE.Group();
    const parts = this.personParts;

    const body = new THREE.Mesh(parts.bodyGeometry, parts.bodyMaterial);
    body.position.y = look.bodyBaseY + look.bodyHeight / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    visual.add(body);

    const head = new THREE.Mesh(parts.headGeometry, parts.headMaterial);
    head.position.y = look.headY;
    head.castShadow = true;
    visual.add(head);

    // Update 13A: a wide straw hat. It is hidden while the person wears soldier gear.
    let hat = null;
    if (look.hatColor !== undefined) {
      hat = new THREE.Mesh(this.extraParts.hatGeometry, this.extraParts.hatMaterial);
      hat.position.y = look.hatY;
      hat.castShadow = true;
      visual.add(hat);
    }
    visual.userData.body = body;
    visual.userData.hat = hat;
    visual.userData.defaultBodyMaterial = parts.bodyMaterial;

    visual.scale.setScalar(look.scale);
    return visual;
  }

  _createKingVisual(look) {
    const visual = new THREE.Group();
    const parts = this.kingParts;

    const body = new THREE.Mesh(parts.bodyGeometry, parts.bodyMaterial);
    body.position.y = look.bodyBaseY + look.bodyHeight / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    visual.add(body);

    const belt = new THREE.Mesh(parts.beltGeometry, parts.beltMaterial);
    belt.position.y = look.beltY;
    belt.castShadow = true;
    visual.add(belt);

    const head = new THREE.Mesh(parts.headGeometry, parts.headMaterial);
    head.position.y = look.headY;
    head.castShadow = true;
    visual.add(head);

    const crown = new THREE.Mesh(parts.crownGeometry, parts.crownMaterial);
    crown.position.y = look.crownY;
    crown.castShadow = true;
    visual.add(crown);

    for (let i = 0; i < look.spikeCount; i++) {
      const angle = (i / look.spikeCount) * TWO_PI;
      const spike = new THREE.Mesh(parts.spikeGeometry, parts.spikeMaterial);
      spike.position.set(
        Math.cos(angle) * look.spikeRingRadius,
        look.spikeBaseY + look.spikeHeight / 2,
        Math.sin(angle) * look.spikeRingRadius,
      );
      spike.castShadow = true;
      visual.add(spike);
    }

    // Update 13A: a tall red and gold pennant behind the King, easy to see when zoomed out.
    if (look.bannerPoleHeight) {
      const ex = this.extraParts;
      const pole = new THREE.Mesh(ex.bannerPoleGeometry, this._lookMat(look.bannerPoleColor, { roughness: 0.9 }));
      pole.scale.set(look.bannerPoleRadius / 0.04, look.bannerPoleHeight / 2.6, look.bannerPoleRadius / 0.04);
      pole.position.set(look.bannerPoleX, look.bannerPoleHeight / 2 + 0.05, look.bannerPoleZ);
      pole.castShadow = true;
      visual.add(pole);
      const flag = new THREE.Mesh(ex.bannerGeometry, this._lookMat(look.bannerColor, { roughness: 0.85 }));
      flag.scale.set(look.bannerWidth / 0.6, look.bannerHeight / 0.42, 1);
      flag.position.set(look.bannerPoleX + look.bannerWidth / 2 + 0.03, look.bannerY, look.bannerPoleZ);
      flag.castShadow = true;
      visual.add(flag);
      const trim = new THREE.Mesh(ex.bannerTrimGeometry, this._lookMat(look.bannerTrimColor, { roughness: 0.6, metalness: 0.15 }));
      trim.scale.set(1, look.bannerHeight / 0.42, 1);
      trim.position.set(look.bannerPoleX + 0.03, look.bannerY, look.bannerPoleZ);
      visual.add(trim);
    }

    visual.scale.setScalar(look.scale);
    return visual;
  }

  setSelected(unit, selected) {
    unit.selected = selected;
    if (unit.selectionRing) unit.selectionRing.visible = selected;
  }

  setFollowing(unit, following) {
    unit.following = Boolean(following);
    if (unit.followerRing) unit.followerRing.visible = unit.following;
  }

  setWeapon(unit, weapon) {
    unit.weapon = weapon || null;
    this.refreshWeaponVisual(unit);
  }

  // Shows the right tool or weapon: militia tools/spears, or the gear of each soldier type.
  // Update 13A: every type gets its own tunic colour, shield shape, headgear and weapon shape.
  refreshWeaponVisual(unit) {
    const soldier = Boolean(unit.soldierType);
    const t = soldier ? this.townSoldierTypes[unit.soldierType] || null : null;
    const parts = soldier && t ? this.townTypeParts[unit.soldierType] || null : null;
    const weapon = soldier ? (t ? (t.weapon || 'none') : 'spear') : null;
    if (unit.toolMesh) {
      unit.toolMesh.visible = !soldier && unit.weapon === 'tools';
    }
    if (unit.spearMesh) {
      unit.spearMesh.visible = soldier ? weapon === 'spear' : unit.weapon === 'spears';
      if (unit.spearMesh.visible) {
        const k = soldier && t ? (t.spearLength || 1.55) / this.weaponLook.spearLength : 1;
        unit.spearMesh.scale.set(1, k, 1);
        unit.spearMesh.position.y = this.weaponLook.spearY + (k - 1) * this.weaponLook.spearLength * 0.36;
      }
    }
    if (unit.soldierGear) {
      const gear = unit.soldierGear;
      gear.group.visible = soldier;
      if (soldier && t && parts) {
        gear.helmet.visible = Boolean(t.helmet);
        gear.helmet.material = parts.helmet;
        const rect = t.shield === 'rect';
        const round = t.shield === 'round';
        gear.shield.visible = rect;
        gear.shield.material = parts.shield;
        gear.shield.scale.set((t.shieldWidth || 0.44) / this.gearLook.shieldWidth, (t.shieldHeight || 0.7) / this.gearLook.shieldHeight, 1);
        gear.roundShield.visible = round;
        gear.roundShield.material = parts.shield;
        const rk = (t.shieldSize || 0.6) / 0.6;
        gear.roundShield.scale.set(rk, 1, rk);
        gear.javelin.visible = weapon === 'javelin';
        gear.sword.visible = weapon === 'sword';
        gear.bow.visible = weapon === 'bow';
        gear.sling.visible = weapon === 'sling';
        gear.horn.visible = weapon === 'horn';
        gear.horn.material = parts.horn;
        gear.horn.scale.set(1, t.hornLength || 0.62, 1);
        gear.hood.visible = Boolean(t.hood);
        if (parts.hood) gear.hood.material = parts.hood;
        gear.cloak.visible = Boolean(t.cloak);
        if (parts.cloak) gear.cloak.material = parts.cloak;
        gear.banner.visible = Boolean(t.banner);
        if (parts.banner) {
          gear.flag.material = parts.banner;
          gear.trim.material = parts.bannerTrim;
        }
      } else {
        gear.helmet.visible = soldier;
        gear.helmet.material = this.soldierParts.helmetMaterial;
        gear.shield.visible = soldier;
        gear.shield.material = this.soldierParts.shieldMaterial;
        gear.shield.scale.set(1, 1, 1);
        gear.roundShield.visible = false;
        gear.javelin.visible = soldier && (weapon === 'javelin' || weapon === 'bow');
        gear.sword.visible = false;
        gear.bow.visible = false;
        gear.sling.visible = false;
        gear.horn.visible = false;
        gear.hood.visible = false;
        gear.cloak.visible = false;
        gear.banner.visible = false;
      }
    }
    // Tunic colour and the civilian straw hat.
    const body = unit.visual?.userData?.body;
    if (body) body.material = parts ? parts.body : unit.visual.userData.defaultBodyMaterial;
    const hat = unit.visual?.userData?.hat;
    if (hat) hat.visible = !soldier;
    if (unit.visual && !unit.isRoman && !unit.isRomanScout && !unit.isKing && !unit.isScout) {
      const scale = soldier && t ? (t.scale || 1) : 1;
      unit.visual.scale.setScalar(this.personLook.scale * scale);
    }
  }

  setSoldier(unit, type) {
    unit.soldierType = type || null;
    this.refreshWeaponVisual(unit);
  }

  // Update 11A: shows or removes the horse under a mounted town soldier.
  setMounted(unit, mounted) {
    if (!unit || unit.isRoman) return;
    if (mounted) {
      if (!unit.mount) {
        unit.mount = this._createHorse();
        unit.group.add(unit.mount);
      }
      unit.mountOffset = this.settings.combat.horses?.riderOffset ?? 0.82;
    } else {
      if (unit.mount && unit.mount.parent) unit.mount.parent.remove(unit.mount);
      unit.mount = null;
      unit.mountOffset = 0;
    }
    this._syncTransform(unit);
  }

  // Adds a ladder on the Roman's back. Called when a soldier spawns with one or a save loads.
  addRomanLadder(unit) {
    if (!unit || !unit.isRoman || unit.ladderMesh) return;
    const l = this.ladderLook;
    const parts = this.ladderParts;
    const group = new THREE.Group();
    group.name = 'ladder';
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(parts.railGeometry, parts.railMaterial);
      rail.position.x = side * (l.width / 2);
      group.add(rail);
    }
    for (let i = 0; i < l.rungs; i++) {
      const rung = new THREE.Mesh(parts.rungGeometry, parts.rungMaterial);
      rung.position.y = -l.length / 2 + ((i + 0.5) / l.rungs) * l.length;
      group.add(rung);
    }
    group.position.set(l.x, l.y, l.z);
    group.rotation.z = l.tilt;
    unit.visual.add(group);
    unit.ladderMesh = group;
  }

  _syncTransform(unit) {
    unit.group.position.set(
      unit.x,
      this.terrain.heightAt(unit.x, unit.z) - this.u.groundSink,
      unit.z,
    );
    unit.visual.rotation.y = unit.facing;
    unit.visual.rotation.z = unit.wounded ? Math.PI / 2 : 0;
    unit.visual.position.y = unit.bobOffset + (unit.mountOffset || 0) + (unit.wounded ? 0.18 : 0);
    if (unit.mount) {
      unit.mount.visible = unit.mountOffset > 0 && !unit.wounded;
      unit.mount.rotation.y = unit.facing;
      unit.mount.position.y = unit.bobOffset * 0.5;
    }
  }

  // Clamps to the map, pushes out of building rectangles and rejects very steep ground.
  // Townsfolk pass through open gates; Romans are stopped by every building and defense.
  _constrain(x, z, radius, buildings, team = 'town') {
    const limit = this.half - this.u.boundaryInset;
    x = Math.max(-limit, Math.min(limit, x));
    z = Math.max(-limit, Math.min(limit, z));
    const defs = this.settings.buildings.types;

    for (let pass = 0; pass < 2; pass++) {
      for (const building of buildings) {
        const def = defs[building.type];
        // Update 10: ditches, mounds, roads and bridges never block movement.
        if (def && def.unitsPass) continue;
        if (team === 'town' && def && def.opensForTownsfolk) continue;
        const minX = building.x - building.width / 2 - radius - this.u.buildingClearance;
        const maxX = building.x + building.width / 2 + radius + this.u.buildingClearance;
        const minZ = building.z - building.depth / 2 - radius - this.u.buildingClearance;
        const maxZ = building.z + building.depth / 2 + radius + this.u.buildingClearance;
        if (x > minX && x < maxX && z > minZ && z < maxZ) {
          const dLeft = x - minX;
          const dRight = maxX - x;
          const dTop = z - minZ;
          const dBottom = maxZ - z;
          const smallest = Math.min(dLeft, dRight, dTop, dBottom);
          if (smallest === dLeft) x = minX;
          else if (smallest === dRight) x = maxX;
          else if (smallest === dTop) z = minZ;
          else z = maxZ;
        }
      }
    }

    x = Math.max(-limit, Math.min(limit, x));
    z = Math.max(-limit, Math.min(limit, z));

    if (this.terrain.slopeAt(x, z) > this.u.maxWalkSlope + this.u.slopeTolerance) return null;
    return { x, z };
  }

  // Roman scouts path like townsfolk (through gates, around fences); soldiers use 'roman'.
  _moveTeam(unit) {
    return unit.isRomanScout ? 'town' : (unit.team || 'town');
  }

  _applyMove(unit, dx, dz, buildings) {
    if (dx === 0 && dz === 0) return;
    const startX = unit.x;
    const startZ = unit.z;
    const team = this._moveTeam(unit);

    const direct = this._constrain(startX + dx, startZ + dz, unit.radius, buildings, team);
    if (direct) {
      unit.x = direct.x;
      unit.z = direct.z;
      return;
    }

    // Slide along whatever blocked the full step.
    const onX = this._constrain(startX + dx, startZ, unit.radius, buildings, team);
    if (onX) {
      unit.x = onX.x;
      unit.z = onX.z;
    }
    const onZ = this._constrain(unit.x, unit.z + dz, unit.radius, buildings, team);
    if (onZ) {
      unit.x = onZ.x;
      unit.z = onZ.z;
    }
  }

  _findFreeFormationSpot(base, nav, reserved, spacing) {
    const minGap = spacing * this.u.formationMinGap;
    const isFree = (x, z) => {
      if (!nav.isWalkableWorld(x, z)) return false;
      for (const other of reserved) {
        if (Math.hypot(other.x - x, other.z - z) < minGap) return false;
      }
      return true;
    };

    if (isFree(base.x, base.z)) return { x: base.x, z: base.z };

    const step = this.u.formationSearchStep;
    for (let ring = 1; ring <= this.u.formationSearchRings; ring++) {
      let best = null;
      let bestDist = Infinity;
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          const x = base.x + dx * step;
          const z = base.z + dz * step;
          if (!isFree(x, z)) continue;
          const dist = dx * dx + dz * dz;
          if (dist < bestDist) {
            bestDist = dist;
            best = { x, z };
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  // Sends selected units to distinct spots around the target, each with its own path.
  commandMove(units, target, nav) {
    const selected = units.slice();
    if (selected.length === 0) return { ok: false, moved: 0, reason: 'No units selected.' };
    if (!nav.isWalkableWorld(target.x, target.z)) {
      return { ok: false, moved: 0, reason: 'No way to reach that spot.' };
    }

    const n = selected.length;
    const spacing = this.u.formationSpacing;
    let cx = 0;
    let cz = 0;
    for (const unit of selected) {
      cx += unit.x;
      cz += unit.z;
    }
    cx /= n;
    cz /= n;

    let fx = target.x - cx;
    let fz = target.z - cz;
    const fl = Math.hypot(fx, fz);
    if (fl < 0.05) {
      fx = 0;
      fz = -1;
    } else {
      fx /= fl;
      fz /= fl;
    }
    const rx = -fz;
    const rz = fx;

    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const slots = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        if (slots.length >= n) break;
        const colOffset = (col - (cols - 1) / 2) * spacing;
        const rowOffset = (row - (rows - 1) / 2) * spacing;
        const x = target.x + rx * colOffset - fx * rowOffset;
        const z = target.z + rz * colOffset - fz * rowOffset;
        slots.push({
          x,
          z,
          right: (x - target.x) * rx + (z - target.z) * rz,
          front: (x - target.x) * fx + (z - target.z) * fz,
        });
      }
    }
    slots.sort((a, b) => (a.right - b.right) || (b.front - a.front));

    selected.sort((a, b) => ((a.x - cx) * rx + (a.z - cz) * rz) - ((b.x - cx) * rx + (b.z - cz) * rz));

    const reserved = [];
    let moved = 0;

    for (let i = 0; i < selected.length; i++) {
      const unit = selected[i];
      const spot = this._findFreeFormationSpot(slots[i], nav, reserved, spacing);
      if (!spot) continue;
      reserved.push(spot);

      if (Math.hypot(unit.x - spot.x, unit.z - spot.z) <= this.u.arrivalRadius) {
        unit.path = null;
        unit.pathIndex = 0;
        unit.goal = null;
        unit.moving = false;
        moved++;
        continue;
      }

      const path = nav.findPath({ x: unit.x, z: unit.z }, spot);
      if (!path || path.length === 0) continue;

      unit.path = path;
      unit.pathIndex = 0;
      unit.goal = { x: spot.x, z: spot.z };
      unit.moving = true;
      moved++;
    }

    if (moved === 0) return { ok: false, moved: 0, reason: 'No way to reach that spot.' };
    return { ok: true, moved };
  }

  // Sends one unit to a single work point. Returns true when a path was set.
  moveToPoint(unit, x, z, nav) {
    if (!nav.isWalkableWorld(x, z)) return false;
    const path = nav.findPath({ x: unit.x, z: unit.z }, { x, z });
    if (!path || path.length === 0) return false;
    unit.path = path;
    unit.pathIndex = 0;
    unit.goal = { x, z };
    unit.moving = true;
    return true;
  }

  stopUnit(unit) {
    unit.path = null;
    unit.pathIndex = 0;
    unit.goal = null;
    unit.moving = false;
  }

  // Sends followers to free slots behind the leader's target point.
  commandFollow(units, target, dirX, dirZ, nav, follow = {}) {
    const followers = units.slice();
    if (followers.length === 0) return { ok: true, moved: 0 };
    const spacing = follow.spacing ?? this.u.formationSpacing;
    let fx = dirX;
    let fz = dirZ;
    const fl = Math.hypot(fx, fz);
    if (fl < 0.05) {
      fx = 0;
      fz = 1;
    } else {
      fx /= fl;
      fz /= fl;
    }
    const rx = -fz;
    const rz = fx;

    const cols = Math.ceil(Math.sqrt(followers.length));
    const rows = Math.ceil(followers.length / cols);
    const slots = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        if (slots.length >= followers.length) break;
        const colOffset = (col - (cols - 1) / 2) * spacing;
        const rowOffset = (row + 0.75) * spacing;
        const x = target.x + rx * colOffset - fx * rowOffset;
        const z = target.z + rz * colOffset - fz * rowOffset;
        slots.push({ x, z, right: (x - target.x) * rx + (z - target.z) * rz });
      }
    }
    slots.sort((a, b) => a.right - b.right);
    followers.sort((a, b) =>
      (((a.x - target.x) * rx + (a.z - target.z) * rz) - ((b.x - target.x) * rx + (b.z - target.z) * rz)));

    // Keep the leader's spot clear; followers stand behind and beside it.
    const reserved = [{ x: target.x, z: target.z }];
    let moved = 0;
    for (let i = 0; i < followers.length; i++) {
      const unit = followers[i];
      const spot = this._findFreeFormationSpot(slots[i], nav, reserved, spacing);
      if (!spot) continue;
      reserved.push(spot);

      if (Math.hypot(unit.x - spot.x, unit.z - spot.z) <= this.u.arrivalRadius) {
        this.stopUnit(unit);
        moved++;
        continue;
      }

      const path = nav.findPath({ x: unit.x, z: unit.z }, spot);
      if (!path || path.length === 0) continue;
      unit.path = path;
      unit.pathIndex = 0;
      unit.goal = { x: spot.x, z: spot.z };
      unit.moving = true;
      moved++;
    }
    return { ok: moved > 0, moved };
  }

  // Small spatial hash so steering, separation and combat stay fast with 300 units on screen.
  _hashKey(ix, iz) {
    return (ix + 512) * 1024 + (iz + 512);
  }

  _buildUnitHash(units) {
    const map = new Map();
    const cell = this._hashCell;
    for (const unit of units) {
      const key = this._hashKey(Math.floor(unit.x / cell), Math.floor(unit.z / cell));
      let bucket = map.get(key);
      if (!bucket) {
        bucket = [];
        map.set(key, bucket);
      }
      bucket.push(unit);
    }
    return map;
  }

  _forEachNeighbor(hash, x, z, fn) {
    const cell = this._hashCell;
    const ix = Math.floor(x / cell);
    const iz = Math.floor(z / cell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = hash.get(this._hashKey(ix + dx, iz + dz));
        if (!bucket) continue;
        for (const other of bucket) fn(other);
      }
    }
  }

  _resolveOverlaps(buildings) {
    const active = this.units.filter((unit) => !unit.dead && !unit.wounded);
    for (let iteration = 0; iteration < this.u.separationIterations; iteration++) {
      let hadOverlap = false;
      const hash = this._buildUnitHash(active);
      for (const a of active) {
        this._forEachNeighbor(hash, a.x, a.z, (b) => {
          if (b.id <= a.id) return;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const dist = Math.hypot(dx, dz);
          const minDist = a.radius + b.radius + this.u.separationGap;
          if (dist >= minDist) return;

          hadOverlap = true;
          let nx;
          let nz;
          if (dist < 1e-6) {
            const angle = ((a.id + 1) * 2.4 + (b.id + 1) * 1.7) % TWO_PI;
            nx = Math.cos(angle);
            nz = Math.sin(angle);
          } else {
            nx = dx / dist;
            nz = dz / dist;
          }

          const overlap = minDist - dist;

          // The King is not pushed by townsfolk; they step around him.
          if (a.isKing || b.isKing) {
            const subject = a.isKing ? b : a;
            const sign = a.isKing ? 1 : -1;
            const moved = this._constrain(
              subject.x + sign * nx * overlap, subject.z + sign * nz * overlap,
              subject.radius, buildings, this._moveTeam(subject),
            );
            if (moved) {
              subject.x = moved.x;
              subject.z = moved.z;
            }
            return;
          }

          let needB = overlap;

          const aNew = this._constrain(
            a.x - nx * overlap * 0.5, a.z - nz * overlap * 0.5, a.radius, buildings, this._moveTeam(a),
          );
          if (aNew) {
            a.x = aNew.x;
            a.z = aNew.z;
            needB = overlap * 0.5;
          }

          const bNew = this._constrain(
            b.x + nx * needB, b.z + nz * needB, b.radius, buildings, this._moveTeam(b),
          );
          if (bNew) {
            b.x = bNew.x;
            b.z = bNew.z;
          } else if (aNew && needB < overlap) {
            const aMore = this._constrain(
              a.x - nx * (overlap - needB), a.z - nz * (overlap - needB), a.radius, buildings, this._moveTeam(a),
            );
            if (aMore) {
              a.x = aMore.x;
              a.z = aMore.z;
            }
          }
        });
      }
      if (!hadOverlap) break;
    }
  }

  update(dt, buildings) {
    const u = this.u;
    const active = [];
    for (const unit of this.units) {
      unit.prevX = unit.x;
      unit.prevZ = unit.z;
      if (!unit.dead && !unit.wounded) active.push(unit);
    }
    const hash = this._buildUnitHash(active);

    for (const unit of active) {
      let pathDx = 0;
      let pathDz = 0;
      const injuryCfg = unit.injury
        ? (this.settings.combat.injuries?.types || []).find((t) => t.id === unit.injury)
        : null;
      const injuryMult = injuryCfg && injuryCfg.speedMult ? injuryCfg.speedMult : 1;
      const speed = unit.speed * (this.speedMult ? this.speedMult(unit) : 1) * injuryMult * (unit.orderSpeedMult || 1) * (unit.formationSpeedMult || 1);

      if (unit.isRoman) {
        if (unit.searchPath && unit.searchPathIndex < unit.searchPath.length) {
          const node = unit.searchPath[unit.searchPathIndex];
          const dx = node.x - unit.x;
          const dz = node.z - unit.z;
          const dist = Math.hypot(dx, dz);
          if (dist <= 0.75) {
            unit.searchPathIndex++;
          } else {
            const step = Math.min(speed * dt, dist);
            pathDx = (dx / dist) * step;
            pathDz = (dz / dist) * step;
          }
        } else if (unit.flowDir) {
          pathDx = unit.flowDir.x * speed * dt;
          pathDz = unit.flowDir.z * speed * dt;
        }
      } else if (unit.formActive && !unit.chasing && (!unit.formHold || unit.order === 'surround')) {
        // Update 14: a soldier in formation steers straight for his slot and slides around obstacles.
        // Troops surrounding a Roman keep drifting to their ring slot while they strike.
        const guard = unit.formPath && unit.formPathIndex < unit.formPath.length ? unit.formPath : null;
        if (guard) {
          const node = guard[unit.formPathIndex];
          const gdx = node.x - unit.x;
          const gdz = node.z - unit.z;
          const gdist = Math.hypot(gdx, gdz);
          if (gdist <= 0.42) {
            unit.formPathIndex++;
            if (unit.formPathIndex >= guard.length) {
              unit.formPath = null;
              unit.formPathIndex = 0;
            }
          } else {
            const gstep = Math.min(speed * dt, gdist);
            pathDx = (gdx / gdist) * gstep;
            pathDz = (gdz / gdist) * gstep;
          }
        } else {
          const fdx = unit.formX - unit.x;
          const fdz = unit.formZ - unit.z;
          const fdist = Math.hypot(fdx, fdz);
          if (fdist > 0.12) {
            const fstep = Math.min(speed * dt, fdist);
            pathDx = (fdx / fdist) * fstep;
            pathDz = (fdz / fdist) * fstep;
          }
        }
      } else if (unit.path && unit.pathIndex < unit.path.length) {
        const waypoint = unit.path[unit.pathIndex];
        const isLast = unit.pathIndex === unit.path.length - 1;
        const stopDistance = isLast ? u.arrivalRadius : u.waypointRadius;
        const dx = waypoint.x - unit.x;
        const dz = waypoint.z - unit.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= stopDistance) {
          unit.pathIndex++;
          if (unit.pathIndex >= unit.path.length) {
            unit.path = null;
            unit.pathIndex = 0;
            unit.goal = null;
            unit.moving = false;
          }
        } else {
          const step = Math.min(speed * dt, dist);
          pathDx = (dx / dist) * step;
          pathDz = (dz / dist) * step;
        }
      }

      // Gentle steering away from neighbours lets moving groups flow around each other.
      // The King holds his ground and is never pushed by the crowd.
      let sepX = 0;
      let sepZ = 0;
      if (!unit.isKing) {
        this._forEachNeighbor(hash, unit.x, unit.z, (other) => {
          if (other === unit) return;
          const dx = unit.x - other.x;
          const dz = unit.z - other.z;
          const d = Math.hypot(dx, dz);
          const minDist = unit.radius + other.radius + u.separationGap;
          const reach = minDist + u.separationReach;
          if (d > 1e-6 && d < reach) {
            const push = (reach - d) * u.separationStrength * dt;
            sepX += (dx / d) * push;
            sepZ += (dz / d) * push;
          }
        });
      }

      if (pathDx !== 0 || pathDz !== 0) this._applyMove(unit, pathDx, pathDz, buildings);
      if (sepX !== 0 || sepZ !== 0) this._applyMove(unit, sepX, sepZ, buildings);
    }

    // Hard separation guarantees units never end a frame stacked together.
    this._resolveOverlaps(buildings);

    for (const unit of this.units) {
      if (unit.dead) continue;
      if (unit.wounded) {
        this._syncTransform(unit);
        continue;
      }
      const dx = unit.x - unit.prevX;
      const dz = unit.z - unit.prevZ;
      if (unit.formFacing !== null && unit.formFacing !== undefined && !unit.formHold && !unit.chasing) {
        // Update 14: troops in formation face the way the formation faces.
        let diff = ((unit.formFacing - unit.facing + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
        unit.facing += diff * Math.min(1, u.turnSpeed * dt);
      } else if (Math.hypot(dx, dz) > 0.002) {
        const targetFacing = Math.atan2(dx, dz);
        let diff = ((targetFacing - unit.facing + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
        unit.facing += diff * Math.min(1, u.turnSpeed * dt);
      }

      let formWalking = false;
      if (unit.formActive && !unit.formHold && !unit.chasing && !unit.isRoman) {
        formWalking = Boolean(unit.formPath && unit.formPathIndex < unit.formPath.length) ||
          Math.hypot(unit.formX - unit.x, unit.formZ - unit.z) > 0.2;
        // A soldier who cannot reach his slot (a tree, a wall, a ditch) finds a short way around.
        unit.formStallTimer += dt;
        if (unit.formStallTimer >= 0.5) {
          const moved = Math.hypot(unit.x - unit.formLastX, unit.z - unit.formLastZ);
          const far = Math.hypot(unit.formX - unit.x, unit.formZ - unit.z) > 0.9;
          if (far && moved < 0.12) unit.formStall += unit.formStallTimer;
          else unit.formStall = 0;
          unit.formStallTimer = 0;
          unit.formLastX = unit.x;
          unit.formLastZ = unit.z;
          if (unit.formStall >= 0.9 && this.nav && !unit.formPath) {
            const p = this.nav.findPath({ x: unit.x, z: unit.z }, { x: unit.formX, z: unit.formZ });
            if (p && p.length > 0) {
              unit.formPath = p;
              unit.formPathIndex = 0;
              unit.formPathAge = 0;
            }
            unit.formStall = 0;
          }
        }
        if (unit.formPath) {
          unit.formPathAge += dt;
          if (unit.formPathAge > 3) {
            unit.formPath = null;
            unit.formPathIndex = 0;
          }
        }
      } else {
        unit.formPath = null;
        unit.formPathIndex = 0;
        unit.formStall = 0;
        unit.formStallTimer = 0;
        unit.formLastX = unit.x;
        unit.formLastZ = unit.z;
      }

      const walking = formWalking || (Boolean(unit.path) && unit.moving) || Boolean(unit.flowDir) ||
        Boolean(unit.searchPath && unit.searchPathIndex < unit.searchPath.length);
      if (walking) unit.bobPhase += dt * u.bobRate;
      const targetBob = walking ? Math.abs(Math.sin(unit.bobPhase)) * u.bobHeight : 0;
      unit.bobOffset += (targetBob - unit.bobOffset) * Math.min(1, dt * 14);
      if (!walking && unit.bobOffset < 0.0005) unit.bobOffset = 0;

      this._syncTransform(unit);
    }
  }

  _findSafePosition(unit, buildings) {
    const startX = unit.x;
    const startZ = unit.z;
    const step = 0.5;
    const maxRing = 28;
    for (let ring = 1; ring <= maxRing; ring++) {
      let best = null;
      let bestDist = Infinity;
      for (let dz = -ring; dz <= ring; dz++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          const candidate = this._constrain(
            startX + dx * step, startZ + dz * step, unit.radius, buildings, this._moveTeam(unit),
          );
          if (!candidate) continue;
          const dist = dx * dx + dz * dz;
          if (dist < bestDist) {
            bestDist = dist;
            best = candidate;
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  // Call after a building is placed or removed: push units out and re-plan routes that it blocks.
  onBuildingsChanged(buildings, nav) {
    for (const unit of this.units) {
      if (unit.dead) continue;
      const resolved = this._constrain(unit.x, unit.z, unit.radius, buildings, this._moveTeam(unit));
      if (resolved) {
        unit.x = resolved.x;
        unit.z = resolved.z;
      } else {
        const fallback = this._findSafePosition(unit, buildings);
        if (fallback) {
          unit.x = fallback.x;
          unit.z = fallback.z;
        }
      }
    }

    for (const unit of this.units) {
      if (unit.dead) continue;
      if ((unit.team !== 'roman' || unit.isRomanScout) && unit.goal) {
        const path = nav.findPath({ x: unit.x, z: unit.z }, unit.goal);
        if (path && path.length > 0) {
          unit.path = path;
          unit.pathIndex = 0;
          unit.moving = true;
        } else {
          unit.path = null;
          unit.pathIndex = 0;
          unit.goal = null;
          unit.moving = false;
        }
      }
      this._syncTransform(unit);
    }
  }

  // Update 10: called after ditches, mounds, roads, bridges, dams, floods, felled trees or river
  // water change the land. Townsfolk and scouts re-plan routes at once; Romans wake their AI
  // (they adopt the new routes only once they have seen the change or get blocked).
  onLandChanged(nav) {
    for (const unit of this.units) {
      if (unit.dead) continue;
      if ((unit.team !== 'roman' || unit.isRomanScout) && unit.goal) {
        const path = nav.findPath({ x: unit.x, z: unit.z }, unit.goal);
        if (path && path.length > 0) {
          unit.path = path;
          unit.pathIndex = 0;
          unit.moving = true;
        } else {
          unit.path = null;
          unit.pathIndex = 0;
          unit.goal = null;
          unit.moving = false;
        }
      }
      if (unit.isRoman) {
        unit.thinkTimer = 0;
        unit.chaseRepath = 0;
      }
      this._syncTransform(unit);
    }
  }

  // Removes a dead unit from the world and the active list.
  removeUnit(unit) {
    const index = this.units.indexOf(unit);
    if (index >= 0) this.units.splice(index, 1);
    if (unit.group && unit.group.parent) unit.group.parent.remove(unit.group);
    unit.path = null;
    unit.goal = null;
    unit.flowDir = null;
    unit.moving = false;
    unit.dead = true;
  }
}
