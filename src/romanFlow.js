// Shared Roman flow field. Romans follow it toward a target and breach the cheapest
// fence or gate in the way. Normal buildings stay blocked; defenses cost extra to cross.

const SQRT2 = Math.SQRT2;
const DIRS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
];
const STEP_COST = [1, 1, 1, 1, SQRT2, SQRT2, SQRT2, SQRT2];

class MinHeap {
  constructor() {
    this.indices = [];
    this.priorities = [];
  }

  get size() {
    return this.indices.length;
  }

  clear() {
    this.indices.length = 0;
    this.priorities.length = 0;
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

export class RomanFlowField {
  constructor(nav, defenseCost = 18, gateCost = 8) {
    this.nav = nav;
    this.defenseCost = defenseCost;
    this.gateCost = gateCost;
    this.cols = nav.cols;
    this.count = nav.cols * nav.cols;
    this.dist = new Float32Array(this.count);
    this.closed = new Uint8Array(this.count);
    this.heap = new MinHeap();
    this.builtAt = 0;
    this.kingCell = -1;
    this.goalX = 0;
    this.goalZ = 0;
    this.signature = '';
  }

  _allowed(index) {
    return this.nav.romanPassable(index);
  }

  // Cost of entering a cell: defenses are breached at extra cost, water is waded at high cost,
  // ditches and mounds slow the flow, and Roman roads speed it up.
  _enterCost(cell, nav) {
    if (nav.defenseGrid[cell]) return nav.defenseGate[cell] ? this.gateCost : this.defenseCost;
    const L = nav.landCfg || {};
    if (nav.waterPassable(cell)) return Math.max(1, L.flowWaterCost ?? 16);
    let mult = nav.landCost[cell] || 1;
    if (nav.landSlow[cell] < 0.99 && mult <= 1) mult = 1 / Math.max(0.1, nav.landSlow[cell]);
    if (nav.romanRoadMask[cell]) mult = Math.min(mult, L.romanRoad?.pathCost ?? 0.7);
    return Math.max(0.1, mult);
  }

  // Dijkstra from the target cells outward. Fence and gate cells are allowed at extra cost.
  build(seedCells) {
    const { cols, count, dist, closed, heap, nav } = this;
    dist.fill(Infinity);
    closed.fill(0);
    heap.clear();
    let seeded = false;
    for (const cell of seedCells) {
      if (cell < 0 || cell >= count || !this._allowed(cell)) continue;
      if (dist[cell] > 0) {
        dist[cell] = 0;
        heap.push(cell, 0);
        seeded = true;
      }
    }
    if (!seeded) return false;

    while (heap.size > 0) {
      const cur = heap.pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      const cx = cur % cols;
      const cz = (cur / cols) | 0;
      const base = dist[cur];
      // Costs are charged for the cell the Roman would step from (cur) into the target side,
      // so leaving a defense seed outward still pays the breach cost of that defense.
      const enterCur = this._enterCost(cur, nav);
      for (let d = 0; d < 8; d++) {
        const nx = cx + DIRS[d][0];
        const nz = cz + DIRS[d][1];
        if (nx < 0 || nz < 0 || nx >= cols || nz >= cols) continue;
        const next = nz * cols + nx;
        if (closed[next] || !this._allowed(next)) continue;
        if (d >= 4) {
          if (!this._allowed(cz * cols + nx) || !this._allowed(nz * cols + cx)) continue;
        }
        const cand = base + STEP_COST[d] * enterCur;
        if (cand < dist[next] - 1e-5) {
          dist[next] = cand;
          heap.push(next, cand);
        }
      }
    }
    return true;
  }

  // Returns the next step toward the target, or null if no route exists.
  query(x, z) {
    const nav = this.nav;
    const cell = nav.cellAt(x, z);
    if (cell < 0 || !Number.isFinite(this.dist[cell])) return null;
    // Seed cells all have distance 0. Head straight for the target instead of hopping
    // between equal-cost seed cells just outside attack range.
    if (this.dist[cell] <= 1e-6) {
      const gx = this.goalX - x;
      const gz = this.goalZ - z;
      const gl = Math.hypot(gx, gz);
      if (gl > 1e-6) {
        return { x: gx / gl, z: gz / gl, cell, defenseUid: nav.defenseUid[cell] || 0, dist: 0 };
      }
    }
    const cols = this.cols;
    const cx = cell % cols;
    const cz = (cell / cols) | 0;
    let best = -1;
    let bestDist = Infinity;
    let fallbackDx = 0;
    let fallbackDz = 0;
    for (let d = 0; d < 8; d++) {
      const dx = DIRS[d][0];
      const dz = DIRS[d][1];
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= cols || nz >= cols) continue;
      const next = nz * cols + nx;
      if (!this._allowed(next)) continue;
      if (d >= 4 && (!this._allowed(cz * cols + nx) || !this._allowed(nz * cols + cx))) continue;
      const nd = this.dist[next];
      if (nd < bestDist - 1e-6) {
        bestDist = nd;
        best = next;
        fallbackDx = dx;
        fallbackDz = dz;
      }
    }
    if (best < 0) return null;
    const tx = nav.cellCenterX(best % cols);
    const tz = nav.cellCenterZ((best / cols) | 0);
    const vx = tx - x;
    const vz = tz - z;
    const len = Math.hypot(vx, vz);
    return {
      x: len > 1e-6 ? vx / len : fallbackDx,
      z: len > 1e-6 ? vz / len : fallbackDz,
      cell: best,
      defenseUid: nav.defenseUid[best] || 0,
      dist: this.dist[cell],
    };
  }
}
