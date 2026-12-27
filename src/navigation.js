// Grid navigation: walkable cells, A* paths and line-of-sight smoothing.
// A cell is blocked by steep ground, the map edge, or a building (with unit clearance).

const SQRT2 = Math.SQRT2;
const DIRECTIONS = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, SQRT2],
  [1, -1, SQRT2],
  [-1, 1, SQRT2],
  [-1, -1, SQRT2],
];

class MinHeap {
  constructor() {
    this.indices = [];
    this.priorities = [];
  }

  get size() {
    return this.indices.length;
  }

  push(index, priority) {
    const a = this.indices;
    const b = this.priorities;
    let i = a.length;
    a.push(index);
    b.push(priority);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (b[parent] <= priority) break;
      a[i] = a[parent];
      b[i] = b[parent];
      i = parent;
    }
    a[i] = index;
    b[i] = priority;
  }

  pop() {
    const a = this.indices;
    const b = this.priorities;
    const top = a[0];
    const lastIndex = a.pop();
    const lastPriority = b.pop();
    const n = a.length;
    if (n > 0) {
      let i = 0;
      while (true) {
        const left = i * 2 + 1;
        if (left >= n) break;
        const right = left + 1;
        const child = right < n && b[right] < b[left] ? right : left;
        if (b[child] >= lastPriority) break;
        a[i] = a[child];
        b[i] = b[child];
        i = child;
      }
      a[i] = lastIndex;
      b[i] = lastPriority;
    }
    return top;
  }
}

export class Navigation {
  constructor(terrain, settings) {
    this.terrain = terrain;
    this.settings = settings;
    this.nav = settings.navigation;
    this.half = terrain.half;
    this.cell = this.nav.cellSize;
    this.cols = Math.floor(settings.map.size / this.cell);
    this.count = this.cols * this.cols;
    this.maxUnitRadius = Math.max(
      settings.units.look.king.radius,
      settings.units.look.person.radius,
    );

    this.baseWalkable = new Uint8Array(this.count);
    this.walkable = new Uint8Array(this.count);
    this.romanWalkable = new Uint8Array(this.count);
    // Update 8: low ground blocked by a flood, and a version number for cached Roman flow fields.
    this.floodMask = new Uint8Array(this.count);
    this.floodActive = false;
    this.floodZones = [];
    this.version = 0;
    // Defense cells are blocked for Romans, but can be crossed at extra cost so they pick a breach.
    this.defenseGrid = new Uint8Array(this.count);
    this.defenseGate = new Uint8Array(this.count);
    this.defenseClimbable = new Uint8Array(this.count);
    this.defenseUid = new Int32Array(this.count);
    this.buildings = [];
    this._buildBaseGrid();
    this.walkable.set(this.baseWalkable);
    this.romanWalkable.set(this.baseWalkable);
  }

  cellCenterX(ix) {
    return -this.half + (ix + 0.5) * this.cell;
  }

  cellCenterZ(iz) {
    return -this.half + (iz + 0.5) * this.cell;
  }

  cellAt(x, z) {
    const ix = Math.floor((x + this.half) / this.cell);
    const iz = Math.floor((z + this.half) / this.cell);
    if (ix < 0 || iz < 0 || ix >= this.cols || iz >= this.cols) return -1;
    return iz * this.cols + ix;
  }

  isWalkableWorld(x, z, team = 'town') {
    const index = this.cellAt(x, z);
    if (index < 0) return false;
    const grid = team === 'roman' ? this.romanWalkable : this.walkable;
    return grid[index] === 1;
  }

  // Flood water blocks low ground for both sides until it drains away.
  setFlood(zones, active) {
    this.floodZones = Array.isArray(zones) ? zones : [];
    this.floodActive = Boolean(active);
    this.floodMask.fill(0);
    if (this.floodActive) {
      for (let iz = 0; iz < this.cols; iz++) {
        const z = this.cellCenterZ(iz);
        for (let ix = 0; ix < this.cols; ix++) {
          const x = this.cellCenterX(ix);
          for (const zone of this.floodZones) {
            const dx = x - zone.x;
            const dz = z - zone.z;
            if (dx * dx + dz * dz <= zone.radius * zone.radius) {
              this.floodMask[iz * this.cols + ix] = 1;
              break;
            }
          }
        }
      }
    }
    this.setBuildings(this.buildings);
  }

  setBuildings(buildings) {
    this.buildings = buildings;
    this.walkable.set(this.baseWalkable);
    this.romanWalkable.set(this.baseWalkable);
    this.defenseGrid.fill(0);
    this.defenseGate.fill(0);
    this.defenseClimbable.fill(0);
    this.defenseUid.fill(0);

    const defs = this.settings.buildings.types;
    const padding = this.maxUnitRadius + this.nav.buildingPadding;
    for (const building of buildings) {
      const def = defs[building.type] || {};
      const opensForTownsfolk = Boolean(def.opensForTownsfolk);
      const isDefense = Boolean(def.defense);
      const climbable = Boolean(def.climbable);
      const rx = building.width / 2 + padding;
      const rz = building.depth / 2 + padding;
      const i0 = Math.max(0, Math.ceil((building.x - rx + this.half) / this.cell - 0.5));
      const i1 = Math.min(this.cols - 1, Math.floor((building.x + rx + this.half) / this.cell - 0.5));
      const j0 = Math.max(0, Math.ceil((building.z - rz + this.half) / this.cell - 0.5));
      const j1 = Math.min(this.cols - 1, Math.floor((building.z + rz + this.half) / this.cell - 0.5));
      for (let iz = j0; iz <= j1; iz++) {
        const row = iz * this.cols;
        for (let ix = i0; ix <= i1; ix++) {
          const index = row + ix;
          // Gates stay open for townsfolk. Fences and gates both block Romans.
          if (!opensForTownsfolk) this.walkable[index] = 0;
          this.romanWalkable[index] = 0;
          if (isDefense) {
            this.defenseGrid[index] = 1;
            this.defenseGate[index] = def.defense === 'gate' ? 1 : 0;
            this.defenseClimbable[index] = climbable ? 1 : 0;
            this.defenseUid[index] = building.uid || 0;
          }
        }
      }
    }
    if (this.floodActive) {
      for (let i = 0; i < this.count; i++) {
        if (!this.floodMask[i]) continue;
        this.walkable[i] = 0;
        this.romanWalkable[i] = 0;
      }
    }
    this.version += 1;
  }

  // A short, player-facing reason why a point cannot take a move order.
  blockReasonAt(x, z, team = 'town') {
    if (!this.terrain.inBounds(x, z, this.nav.boundaryInset)) return 'outside';

    const defs = this.settings.buildings.types;
    const padding = this.maxUnitRadius + this.nav.buildingPadding;
    for (const building of this.buildings) {
      const def = defs[building.type];
      if (team === 'town' && def && def.opensForTownsfolk) continue;
      if (
        Math.abs(x - building.x) <= building.width / 2 + padding &&
        Math.abs(z - building.z) <= building.depth / 2 + padding
      ) {
        return 'building';
      }
    }

    const index = this.cellAt(x, z);
    if (index < 0) return 'outside';
    if (this.floodActive && this.floodMask[index]) return 'flood';
    const grid = team === 'roman' ? this.romanWalkable : this.walkable;
    if (grid[index] === 0) return 'steep';
    return null;
  }

  _buildBaseGrid() {
    const inset = this.nav.boundaryInset;
    const maxSlope = this.nav.maxSlope;
    for (let iz = 0; iz < this.cols; iz++) {
      const z = this.cellCenterZ(iz);
      for (let ix = 0; ix < this.cols; ix++) {
        const x = this.cellCenterX(ix);
        const index = iz * this.cols + ix;
        if (!this.terrain.inBounds(x, z, inset)) continue;
        if (this.terrain.slopeAt(x, z) <= maxSlope) this.baseWalkable[index] = 1;
      }
    }
  }

  _findStartCell(x, z) {
    const direct = this.cellAt(x, z);
    if (direct >= 0 && this.walkable[direct] === 1) {
      return { cell: direct, walkable: true, center: null };
    }

    let baseIx = Math.floor((x + this.half) / this.cell);
    let baseIz = Math.floor((z + this.half) / this.cell);
    baseIx = Math.min(this.cols - 1, Math.max(0, baseIx));
    baseIz = Math.min(this.cols - 1, Math.max(0, baseIz));

    let best = -1;
    let bestDist = Infinity;
    let bestIx = 0;
    let bestIz = 0;
    const rings = this.nav.nearestSearchRings;

    for (let ring = 1; ring <= rings && best === -1; ring++) {
      for (let iz = baseIz - ring; iz <= baseIz + ring; iz++) {
        if (iz < 0 || iz >= this.cols) continue;
        for (let ix = baseIx - ring; ix <= baseIx + ring; ix++) {
          if (ix < 0 || ix >= this.cols) continue;
          if (Math.max(Math.abs(ix - baseIx), Math.abs(iz - baseIz)) !== ring) continue;
          const index = iz * this.cols + ix;
          if (this.walkable[index] === 0) continue;
          const dx = this.cellCenterX(ix) - x;
          const dz = this.cellCenterZ(iz) - z;
          const dist = dx * dx + dz * dz;
          if (dist < bestDist) {
            bestDist = dist;
            best = index;
            bestIx = ix;
            bestIz = iz;
          }
        }
      }
    }

    if (best === -1) return null;
    return {
      cell: best,
      walkable: false,
      center: { x: this.cellCenterX(bestIx), z: this.cellCenterZ(bestIz) },
    };
  }

  // True if a straight line only crosses walkable cells.
  lineWalkable(x1, z1, x2, z2) {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const length = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(length / this.nav.lineCheckStep));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (!this.isWalkableWorld(x1 + dx * t, z1 + dz * t)) return false;
    }
    return true;
  }

  // Returns a list of world-space waypoints ending at `goal`, or null.
  findPath(start, goal) {
    const startInfo = this._findStartCell(start.x, start.z);
    if (!startInfo) return null;

    const goalCell = this.cellAt(goal.x, goal.z);
    if (goalCell < 0 || this.walkable[goalCell] === 0) return null;

    if (startInfo.cell === goalCell) {
      return [{ x: goal.x, z: goal.z }];
    }

    const cols = this.cols;
    const gScore = new Float32Array(this.count).fill(Infinity);
    const cameFrom = new Int32Array(this.count).fill(-1);
    const closed = new Uint8Array(this.count);
    const heap = new MinHeap();

    const goalIx = goalCell % cols;
    const goalIz = (goalCell / cols) | 0;

    const heuristic = (index) => {
      const ix = index % cols;
      const iz = (index / cols) | 0;
      const dx = Math.abs(ix - goalIx);
      const dz = Math.abs(iz - goalIz);
      return dx + dz + (SQRT2 - 2) * Math.min(dx, dz);
    };

    gScore[startInfo.cell] = 0;
    heap.push(startInfo.cell, heuristic(startInfo.cell) * 1.0001);

    let found = false;
    while (heap.size > 0) {
      const current = heap.pop();
      if (closed[current]) continue;
      closed[current] = 1;

      if (current === goalCell) {
        found = true;
        break;
      }

      const cx = current % cols;
      const cz = (current / cols) | 0;
      const currentG = gScore[current];

      for (let dirIndex = 0; dirIndex < DIRECTIONS.length; dirIndex++) {
        const [dx, dz, stepCost] = DIRECTIONS[dirIndex];
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= cols || nz >= cols) continue;
        const next = nz * cols + nx;
        if (closed[next] || this.walkable[next] === 0) continue;
        if (dx !== 0 && dz !== 0) {
          // Do not cut the corner between two blocked cells.
          if (this.walkable[cz * cols + nx] === 0 || this.walkable[nz * cols + cx] === 0) continue;
        }
        const tentative = currentG + stepCost;
        if (tentative < gScore[next] - 1e-6) {
          cameFrom[next] = current;
          gScore[next] = tentative;
          heap.push(next, tentative + heuristic(next) * 1.0001);
        }
      }
    }

    if (!found) return null;

    const cells = [];
    let cursor = goalCell;
    while (cursor !== -1) {
      cells.push(cursor);
      if (cursor === startInfo.cell) break;
      cursor = cameFrom[cursor];
    }
    if (cells[cells.length - 1] !== startInfo.cell) return null;
    cells.reverse();

    const raw = [];
    for (let i = 1; i < cells.length; i++) {
      const index = cells[i];
      raw.push({
        x: this.cellCenterX(index % cols),
        z: this.cellCenterZ((index / cols) | 0),
      });
    }
    raw.push({ x: goal.x, z: goal.z });

    // Greedy line-of-sight smoothing keeps paths short and natural.
    let anchor = startInfo.walkable ? { x: start.x, z: start.z } : startInfo.center;
    const path = startInfo.walkable ? [] : [{ x: startInfo.center.x, z: startInfo.center.z }];
    let i = 0;
    while (i < raw.length) {
      let far = raw.length - 1;
      while (far > i && !this.lineWalkable(anchor.x, anchor.z, raw[far].x, raw[far].z)) {
        far--;
      }
      const next = raw[far];
      const last = path[path.length - 1];
      if (!last || Math.hypot(last.x - next.x, last.z - next.z) > 1e-4) path.push(next);
      anchor = next;
      i = far + 1;
    }

    return path.length > 0 ? path : [{ x: goal.x, z: goal.z }];
  }
}
