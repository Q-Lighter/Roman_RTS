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
    this.units = [];
    this.personIndex = 0;

    this._createSharedParts();
  }

  _createSharedParts() {
    const p = this.personLook;
    const k = this.kingLook;
    const ring = this.rings;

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

  _addUnit(kind, x, z, index) {
    const isKing = kind === 'king';
    const look = isKing ? this.kingLook : this.personLook;

    const group = new THREE.Group();
    group.name = isKing ? 'unit-king' : `unit-person-${index + 1}`;

    const visual = isKing ? this._createKingVisual(look) : this._createPersonVisual(look);
    group.add(visual);

    const selectionRing = new THREE.Mesh(
      isKing ? this.kingRingGeometry : this.personRingGeometry,
      this.selectionRingMaterial,
    );
    selectionRing.rotation.x = -Math.PI / 2;
    selectionRing.position.y = this.rings.y;
    selectionRing.renderOrder = 3;
    selectionRing.visible = false;
    group.add(selectionRing);

    let kingRing = null;
    if (isKing) {
      kingRing = new THREE.Mesh(this.kingRingGeometry, this.kingRingMaterial);
      kingRing.rotation.x = -Math.PI / 2;
      kingRing.position.y = this.rings.y;
      kingRing.renderOrder = 2;
      group.add(kingRing);
    }

    let followerRing = null;
    if (!isKing) {
      followerRing = new THREE.Mesh(this.personRingGeometry, this.followerRingMaterial);
      followerRing.rotation.x = -Math.PI / 2;
      followerRing.position.y = this.rings.y;
      followerRing.renderOrder = 2;
      followerRing.visible = false;
      group.add(followerRing);
    }

    const unit = {
      id: this.units.length,
      personNumber: index,
      kind,
      isKing,
      x,
      z,
      radius: look.radius,
      speed: isKing ? this.u.kingSpeed : this.u.moveSpeed,
      group,
      visual,
      selectionRing,
      kingRing,
      followerRing,
      selected: false,
      path: null,
      pathIndex: 0,
      goal: null,
      moving: false,
      facing: 0,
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
    };

    this._syncTransform(unit);
    this.scene.add(group);
    this.units.push(unit);
    return unit;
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

    visual.scale.setScalar(look.scale);
    return visual;
  }

  setSelected(unit, selected) {
    unit.selected = selected;
    unit.selectionRing.visible = selected;
  }

  setFollowing(unit, following) {
    unit.following = Boolean(following);
    if (unit.followerRing) unit.followerRing.visible = unit.following;
  }

  _syncTransform(unit) {
    unit.group.position.set(
      unit.x,
      this.terrain.heightAt(unit.x, unit.z) - this.u.groundSink,
      unit.z,
    );
    unit.visual.rotation.y = unit.facing;
    unit.visual.position.y = unit.bobOffset;
  }

  // Clamps to the map, pushes out of building rectangles and rejects very steep ground.
  _constrain(x, z, radius, buildings) {
    const limit = this.half - this.u.boundaryInset;
    x = Math.max(-limit, Math.min(limit, x));
    z = Math.max(-limit, Math.min(limit, z));

    for (let pass = 0; pass < 2; pass++) {
      for (const building of buildings) {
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

  _applyMove(unit, dx, dz, buildings) {
    if (dx === 0 && dz === 0) return;
    const startX = unit.x;
    const startZ = unit.z;

    const direct = this._constrain(startX + dx, startZ + dz, unit.radius, buildings);
    if (direct) {
      unit.x = direct.x;
      unit.z = direct.z;
      return;
    }

    // Slide along whatever blocked the full step.
    const onX = this._constrain(startX + dx, startZ, unit.radius, buildings);
    if (onX) {
      unit.x = onX.x;
      unit.z = onX.z;
    }
    const onZ = this._constrain(unit.x, unit.z + dz, unit.radius, buildings);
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

  _resolveOverlaps(buildings) {
    const units = this.units;
    for (let iteration = 0; iteration < this.u.separationIterations; iteration++) {
      let hadOverlap = false;
      for (let i = 0; i < units.length; i++) {
        const a = units[i];
        for (let j = i + 1; j < units.length; j++) {
          const b = units[j];
          let dx = b.x - a.x;
          let dz = b.z - a.z;
          let dist = Math.hypot(dx, dz);
          const minDist = a.radius + b.radius + this.u.separationGap;
          if (dist >= minDist) continue;

          hadOverlap = true;
          let nx;
          let nz;
          if (dist < 1e-6) {
            const angle = (i * 2.4 + j * 1.7) % TWO_PI;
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
              subject.x + sign * nx * overlap, subject.z + sign * nz * overlap, subject.radius, buildings,
            );
            if (moved) {
              subject.x = moved.x;
              subject.z = moved.z;
            }
            continue;
          }

          let needB = overlap;

          const aNew = this._constrain(
            a.x - nx * overlap * 0.5, a.z - nz * overlap * 0.5, a.radius, buildings,
          );
          if (aNew) {
            a.x = aNew.x;
            a.z = aNew.z;
            needB = overlap * 0.5;
          }

          const bNew = this._constrain(
            b.x + nx * needB, b.z + nz * needB, b.radius, buildings,
          );
          if (bNew) {
            b.x = bNew.x;
            b.z = bNew.z;
          } else if (aNew && needB < overlap) {
            const aMore = this._constrain(
              a.x - nx * (overlap - needB), a.z - nz * (overlap - needB), a.radius, buildings,
            );
            if (aMore) {
              a.x = aMore.x;
              a.z = aMore.z;
            }
          }
        }
      }
      if (!hadOverlap) break;
    }
  }

  update(dt, buildings) {
    const u = this.u;

    for (const unit of this.units) {
      unit.prevX = unit.x;
      unit.prevZ = unit.z;

      let pathDx = 0;
      let pathDz = 0;
      if (unit.path && unit.pathIndex < unit.path.length) {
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
          const step = Math.min(unit.speed * dt, dist);
          pathDx = (dx / dist) * step;
          pathDz = (dz / dist) * step;
        }
      }

      // Gentle steering away from neighbours lets moving groups flow around each other.
      // The King holds his ground and is never pushed by the crowd.
      let sepX = 0;
      let sepZ = 0;
      if (!unit.isKing) {
        for (const other of this.units) {
          if (other === unit) continue;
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
        }
      }

      if (pathDx !== 0 || pathDz !== 0) this._applyMove(unit, pathDx, pathDz, buildings);
      if (sepX !== 0 || sepZ !== 0) this._applyMove(unit, sepX, sepZ, buildings);
    }

    // Hard separation guarantees units never end a frame stacked together.
    this._resolveOverlaps(buildings);

    for (const unit of this.units) {
      const dx = unit.x - unit.prevX;
      const dz = unit.z - unit.prevZ;
      if (Math.hypot(dx, dz) > 0.002) {
        const targetFacing = Math.atan2(dx, dz);
        let diff = ((targetFacing - unit.facing + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
        unit.facing += diff * Math.min(1, u.turnSpeed * dt);
      }

      const walking = Boolean(unit.path) && unit.moving;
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
            startX + dx * step, startZ + dz * step, unit.radius, buildings,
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

  // Call after a building is placed: push units out and re-plan routes that it blocks.
  onBuildingsChanged(buildings, nav) {
    for (const unit of this.units) {
      const resolved = this._constrain(unit.x, unit.z, unit.radius, buildings);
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
      if (unit.goal) {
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
}
