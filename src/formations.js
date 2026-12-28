// Update 14: formations and battle orders.
// Owns preset and custom formations, per-group order state, the placement ghost and the
// top-down custom formation editor. Every number comes from settings.formations / settings.orders.
import * as THREE from '../vendor/three.module.min.js';

const TWO_PI = Math.PI * 2;
const ORDER_IDS = ['move', 'attackMove', 'hold', 'charge', 'cavalryCharge', 'retreat', 'surround'];
const FIRE_MODES = ['atWill', 'hold'];

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function wrapAngle(a) {
  return ((a + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
}

// A rectangular block of up to `files` soldiers per rank.
function gridOffsets(count, files, spacingX, spacingZ, stagger) {
  const out = [];
  const ranks = Math.max(1, Math.ceil(count / files));
  for (let r = 0; r < ranks; r++) {
    const inRow = Math.min(files, count - r * files);
    if (inRow <= 0) break;
    const shift = stagger && r % 2 === 1 ? spacingX * 0.5 : 0;
    for (let c = 0; c < inRow; c++) {
      out.push({
        x: (c - (inRow - 1) / 2) * spacingX + shift,
        z: ((ranks - 1) / 2 - r) * spacingZ,
      });
    }
  }
  return out;
}

// Local slot offsets (x right, z forward) for a preset formation. `width` is the widen/narrow factor.
export function presetOffsets(settings, id, count, width = 1) {
  const f = settings.formations;
  const cfg = f.presets[id] || f.presets[f.default];
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];
  const scaleW = clamp(width, f.width.min, f.width.max);
  const spacingX = cfg.spacing * (1 + (scaleW - 1) * f.width.spacingGain);
  if (id === 'wedge') {
    // A wedge pointing forward: rank r holds r + 1 soldiers.
    const out = [];
    let placed = 0;
    let r = 0;
    while (placed < n) {
      const inRow = r + 1;
      for (let k = 0; k < inRow && placed < n; k++) {
        out.push({ x: (k - r / 2) * spacingX, z: -r * cfg.rowSpacing });
        placed++;
      }
      r++;
    }
    const front = Math.max(...out.map((p) => p.z));
    const back = Math.min(...out.map((p) => p.z));
    const mid = (front + back) / 2;
    for (const p of out) p.z -= mid;
    return out;
  }
  const baseFiles = Math.max(1, Math.round(Math.sqrt(n) * cfg.aspect));
  const files = cfg.usesWidth
    ? Math.max(1, Math.min(n, Math.round(baseFiles * scaleW)))
    : Math.min(n, baseFiles);
  return gridOffsets(n, files, spacingX, cfg.rowSpacing, Boolean(cfg.stagger));
}

// Local slot offsets for a custom formation. Extra soldiers repeat the pattern behind it.
export function customOffsets(settings, points, count) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const n = Math.max(0, Math.floor(count));
  const list = points.map((p) => ({ x: p.x, z: p.z }));
  if (n <= list.length) return list.slice(0, n);
  const out = list.slice();
  const depth = Math.max(...list.map((p) => p.z)) - Math.min(...list.map((p) => p.z));
  const shift = depth + settings.formations.custom.tileGap;
  let tile = 1;
  while (out.length < n) {
    for (const p of list) {
      if (out.length >= n) break;
      out.push({ x: p.x, z: p.z - shift * tile });
    }
    tile++;
  }
  return out;
}

// Accepts an optional `formations` snapshot section. Returns the cleaned value (or null when absent/invalid).
export function validateFormationsState(raw, settings) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fc = settings.formations.custom;
  const out = { nextCustomId: 1, custom: [], savedGroups: [], groups: [] };
  if (Number.isInteger(raw.nextCustomId) && raw.nextCustomId >= 1) out.nextCustomId = raw.nextCustomId;
  if (Array.isArray(raw.custom)) {
    for (const c of raw.custom) {
      if (!c || typeof c.id !== 'string' || typeof c.name !== 'string') continue;
      if (out.custom.length >= fc.maxSaved) break;
      const pts = [];
      for (const p of (Array.isArray(c.points) ? c.points : []).slice(0, fc.maxSlots)) {
        if (!p || !finite(p.x) || !finite(p.z)) continue;
        pts.push({ x: clamp(p.x, -fc.maxExtent, fc.maxExtent), z: clamp(p.z, -fc.maxExtent, fc.maxExtent) });
      }
      if (pts.length === 0) continue;
      out.custom.push({ id: c.id, name: c.name.slice(0, fc.nameMaxLength), points: pts });
    }
  }
  if (Array.isArray(raw.savedGroups)) {
    for (const sg of raw.savedGroups) {
      if (!sg || !Number.isInteger(sg.number) || sg.number < 1 || sg.number > 9 || !Array.isArray(sg.unitIds)) continue;
      const ids = sg.unitIds.filter((id) => Number.isInteger(id) && id >= 0).slice(0, 2000);
      if (ids.length > 0) out.savedGroups.push({ number: sg.number, unitIds: ids });
    }
  }
  if (Array.isArray(raw.groups)) {
    for (const sg of raw.groups) {
      if (!sg || typeof sg.groupId !== 'string') continue;
      const clean = { groupId: sg.groupId, active: Boolean(sg.active) };
      if (ORDER_IDS.includes(sg.order)) clean.order = sg.order;
      if (ORDER_IDS.includes(sg.prevOrder)) clean.prevOrder = sg.prevOrder;
      if (FIRE_MODES.includes(sg.fireMode)) clean.fireMode = sg.fireMode;
      if (typeof sg.formationId === 'string') clean.formationId = sg.formationId;
      if (typeof sg.tempName === 'string') clean.tempName = sg.tempName.slice(0, fc.nameMaxLength);
      if (Array.isArray(sg.tempPoints)) {
        clean.tempPoints = sg.tempPoints.slice(0, fc.maxSlots)
          .filter((p) => p && finite(p.x) && finite(p.z))
          .map((p) => ({ x: clamp(p.x, -fc.maxExtent, fc.maxExtent), z: clamp(p.z, -fc.maxExtent, fc.maxExtent) }));
      }
      if (finite(sg.width)) clean.width = clamp(sg.width, settings.formations.width.min, settings.formations.width.max);
      if (finite(sg.facing)) clean.facing = sg.facing;
      if (finite(sg.facingTarget)) clean.facingTarget = sg.facingTarget;
      if (sg.faceMode === 'fixed' || sg.faceMode === 'path') clean.faceMode = sg.faceMode;
      if (finite(sg.anchorX) && finite(sg.anchorZ)) { clean.anchorX = sg.anchorX; clean.anchorZ = sg.anchorZ; }
      if (sg.dest && finite(sg.dest.x) && finite(sg.dest.z)) clean.dest = { x: sg.dest.x, z: sg.dest.z };
      if (Array.isArray(sg.path)) clean.path = sg.path.filter((p) => p && finite(p.x) && finite(p.z)).map((p) => ({ x: p.x, z: p.z }));
      if (Number.isInteger(sg.pathIndex)) clean.pathIndex = sg.pathIndex;
      if (typeof sg.moving === 'boolean') clean.moving = sg.moving;
      if (Number.isInteger(sg.engageTargetId)) clean.engageTargetId = sg.engageTargetId;
      if (sg.charge && typeof sg.charge === 'object') {
        clean.charge = {
          targetId: Number.isInteger(sg.charge.targetId) ? sg.charge.targetId : null,
          point: sg.charge.point && finite(sg.charge.point.x) && finite(sg.charge.point.z) ? { x: sg.charge.point.x, z: sg.charge.point.z } : null,
          elapsed: finite(sg.charge.elapsed) ? Math.max(0, sg.charge.elapsed) : 0,
          stage: sg.charge.stage === 'stage' ? 'stage' : 'run',
          pointMode: Boolean(sg.charge.pointMode),
        };
      }
      if (sg.surround && Number.isInteger(sg.surround.targetId) && sg.surround.targetId >= 0) {
        clean.surround = {
          targetId: sg.surround.targetId,
          lastX: finite(sg.surround.lastX) ? sg.surround.lastX : 0,
          lastZ: finite(sg.surround.lastZ) ? sg.surround.lastZ : 0,
        };
      }
      if (Array.isArray(sg.memberOrder)) clean.memberOrder = sg.memberOrder.filter((id) => Number.isInteger(id)).slice(0, 2000);
      out.groups.push(clean);
    }
  }
  return out;
}

// Strict shape check for saves. Returns an error message, or null when the section is usable.
export function validateFormationsRaw(raw, settings) {
  const fc = settings.formations.custom;
  const isInt = Number.isInteger;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'formation state is not valid';
  if (raw.nextCustomId !== undefined && (!isInt(raw.nextCustomId) || raw.nextCustomId < 1)) return 'formation counter is not valid';
  if (raw.custom !== undefined) {
    if (!Array.isArray(raw.custom) || raw.custom.length > fc.maxSaved * 2) return 'custom formations are not valid';
    for (const c of raw.custom) {
      if (!c || typeof c !== 'object' || typeof c.id !== 'string' || c.id.length > 64 || typeof c.name !== 'string' || c.name.length > 128) return 'custom formations are not valid';
      if (!Array.isArray(c.points) || c.points.length === 0 || c.points.length > fc.maxSlots * 2) return 'custom formations are not valid';
      for (const p of c.points) {
        if (!p || !finite(p.x) || !finite(p.z) || Math.abs(p.x) > 200 || Math.abs(p.z) > 200) return 'custom formations are not valid';
      }
    }
  }
  if (raw.savedGroups !== undefined) {
    if (!Array.isArray(raw.savedGroups) || raw.savedGroups.length > 9) return 'saved groups are not valid';
    for (const sg of raw.savedGroups) {
      if (!sg || !isInt(sg.number) || sg.number < 1 || sg.number > 9 || !Array.isArray(sg.unitIds) || sg.unitIds.length > 2000) return 'saved groups are not valid';
      for (const id of sg.unitIds) if (!isInt(id) || id < 0) return 'saved groups are not valid';
    }
  }
  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups) || raw.groups.length > 200) return 'group orders are not valid';
    for (const g of raw.groups) {
      if (!g || typeof g !== 'object' || typeof g.groupId !== 'string' || g.groupId.length > 64) return 'group orders are not valid';
      for (const key of ['width', 'facing', 'facingTarget', 'anchorX', 'anchorZ', 'pathIndex']) {
        if (g[key] !== undefined && !finite(g[key])) return 'group orders are not valid';
      }
      if (g.dest !== undefined && g.dest !== null && (!g.dest || !finite(g.dest.x) || !finite(g.dest.z))) return 'group orders are not valid';
      if (g.path !== undefined && g.path !== null) {
        if (!Array.isArray(g.path) || g.path.length > 5000) return 'group orders are not valid';
        for (const p of g.path) if (!p || !finite(p.x) || !finite(p.z)) return 'group orders are not valid';
      }
      if (g.tempPoints !== undefined && g.tempPoints !== null) {
        if (!Array.isArray(g.tempPoints) || g.tempPoints.length > fc.maxSlots * 2) return 'group orders are not valid';
        for (const p of g.tempPoints) if (!p || !finite(p.x) || !finite(p.z) || Math.abs(p.x) > 200 || Math.abs(p.z) > 200) return 'group orders are not valid';
      }
      if (g.charge !== undefined && g.charge !== null) {
        const c = g.charge;
        if (typeof c !== 'object' || (c.targetId !== null && c.targetId !== undefined && !isInt(c.targetId))) return 'group orders are not valid';
        if (c.point !== null && c.point !== undefined && (typeof c.point !== 'object' || !finite(c.point.x) || !finite(c.point.z))) return 'group orders are not valid';
        if (c.elapsed !== undefined && !finite(c.elapsed)) return 'group orders are not valid';
      }
      if (g.surround !== undefined && g.surround !== null) {
        const s = g.surround;
        if (typeof s !== 'object' || !isInt(s.targetId) || s.targetId < 0) return 'group orders are not valid';
      }
      if (g.memberOrder !== undefined && (!Array.isArray(g.memberOrder) || g.memberOrder.length > 2000)) return 'group orders are not valid';
      for (const key of ['order', 'prevOrder', 'fireMode', 'formationId', 'tempName', 'faceMode']) {
        if (g[key] !== undefined && typeof g[key] !== 'string') return 'group orders are not valid';
      }
      if (g.engageTargetId !== undefined && g.engageTargetId !== null && !isInt(g.engageTargetId)) return 'group orders are not valid';
      if (g.active !== undefined && typeof g.active !== 'boolean') return 'group orders are not valid';
    }
  }
  return null;
}

export class FormationSystem {
  constructor({ settings, scene, terrain, nav, unitSystem, combat, morale, ui, callbacks = {} }) {
    this.settings = settings;
    this.f = settings.formations;
    this.o = settings.orders;
    this.scene = scene;
    this.terrain = terrain;
    this.nav = nav;
    this.unitSystem = unitSystem;
    this.combat = combat;
    this.morale = morale;
    this.ui = ui;
    this.town = callbacks.town || null;
    this.cb = callbacks;
    this.now = 0;
    this.states = new Map();
    this.custom = new Map();
    this.nextCustomId = 1;
    this.place = null;
    this.editor = this._blankEditor();
    this.ghost = null;
    this._cavBlockNoteAt = -Infinity;
    this._buildGhost();
  }

  // ---------------------------------------------------------------- helpers

  _blankEditor() {
    return { open: false, points: [], name: '', selectedId: null, dirty: false, message: '', baseId: this.f.default, baseWidth: 1, baseFacing: 0 };
  }

  _rawMembers(group) {
    return this.morale.courage._members(group).filter((u) => u.team === 'town' && u.soldierType);
  }

  _activeMembers(group) {
    return this._rawMembers(group).filter((u) => !u.campTask && !u.returningToWork && !u.inTraining);
  }

  _soldierType(unit) {
    return this.combat?._soldierType?.(unit) || null;
  }

  _isMounted(unit) {
    const type = this._soldierType(unit);
    return Boolean(type && type.mounted && unit.hasHorse);
  }

  _isRanged(unit) {
    const type = this._soldierType(unit);
    return Boolean(type && type.range > 3);
  }

  _isPreset(id) {
    return Boolean(id && this.f.presets[id]);
  }

  _isCustom(id) {
    return id === 'custom-temp' || (typeof id === 'string' && this.custom.has(id));
  }

  _presetOr(id) {
    return this._isPreset(id) ? id : this.f.default;
  }

  _centroid(units) {
    let x = 0;
    let z = 0;
    let n = 0;
    for (const u of units) {
      if (u.dead) continue;
      x += u.x;
      z += u.z;
      n++;
    }
    if (n === 0) {
      const u = units[0];
      return u ? { x: u.x, z: u.z } : { x: 0, z: 0 };
    }
    return { x: x / n, z: z / n };
  }

  _roman(id) {
    if (id === null || id === undefined) return null;
    const m = this.combat?._romanMap?.get?.(id);
    if (m) return m;
    for (const u of this.unitSystem.units) {
      if (u.id === id && u.isRoman) return u;
    }
    return null;
  }

  _romanAlive(target) {
    return Boolean(target && !target.dead && !target.wounded && !target.routing);
  }

  _nearestRoman(x, z, radius, skipHidden = true) {
    let best = null;
    let bestD = radius;
    for (const u of this.unitSystem.units) {
      if (!u.isRoman || u.dead || u.wounded || u.routing) continue;
      if (skipHidden && u.hiddenByFog) continue;
      const d = Math.hypot(u.x - x, u.z - z);
      if (d <= bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  _nearestWalkable(x, z, maxDist, step) {
    if (this.nav.isWalkableWorld(x, z)) return { x, z };
    const maxR = Math.ceil(maxDist / step);
    for (let r = 1; r <= maxR; r++) {
      const d = r * step;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TWO_PI;
        const px = x + Math.cos(a) * d;
        const pz = z + Math.sin(a) * d;
        if (this.nav.isWalkableWorld(px, pz)) return { x: px, z: pz };
      }
    }
    return null;
  }

  // Slot offsets for a formation specification and a soldier count.
  _offsetsForSpec(formationId, tempPoints, width, count) {
    if (formationId === 'custom-temp') return customOffsets(this.settings, tempPoints || [], count);
    if (typeof formationId === 'string' && this.custom.has(formationId)) {
      return customOffsets(this.settings, this.custom.get(formationId).points, count);
    }
    return presetOffsets(this.settings, this._presetOr(formationId), count, width);
  }

  _slotWorld(st, lx, lz, out) {
    const s = Math.sin(st.facing);
    const c = Math.cos(st.facing);
    out.x = st.anchor.x + lx * c + lz * s;
    out.z = st.anchor.z - lx * s + lz * c;
    return out;
  }

  // ---------------------------------------------------------------- state

  _ensureState(group) {
    const existing = this.states.get(group.id);
    if (existing) return existing;
    const st = {
      groupId: group.id,
      active: false,
      order: this.o.default,
      prevOrder: this.o.default,
      fireMode: this.o.defaultFireMode,
      formationId: this.f.default,
      tempPoints: null,
      tempName: '',
      width: 1,
      facing: 0,
      facingTarget: 0,
      faceMode: 'path',
      anchor: { x: 0, z: 0 },
      hasAnchor: false,
      dest: null,
      path: null,
      pathIndex: 0,
      moving: false,
      moveFacing: 0,
      engaged: false,
      engageTargetId: null,
      charge: null,
      surround: null,
      slots: [],
      memberOrder: [],
      slotOf: new Map(),
      memberKey: '',
      wasBroken: false,
      braced: false,
    };
    this.states.set(group.id, st);
    const members = this._activeMembers(group);
    this._resetAnchor(st, members, true);
    return st;
  }

  _resetAnchor(st, members, keepFacing = false) {
    if (!members || members.length === 0) {
      st.moving = false;
      st.path = null;
      st.pathIndex = 0;
      st.dest = null;
      st.engaged = false;
      return;
    }
    let cx = 0;
    let cz = 0;
    let fx = 0;
    let fz = 0;
    for (const u of members) {
      cx += u.x;
      cz += u.z;
      const f = finite(u.facing) ? u.facing : 0;
      fx += Math.sin(f);
      fz += Math.cos(f);
    }
    st.anchor.x = cx / members.length;
    st.anchor.z = cz / members.length;
    st.hasAnchor = true;
    if (!keepFacing) {
      const fl = Math.hypot(fx, fz);
      st.facing = fl > 0.05 ? Math.atan2(fx, fz) : (finite(members[0].facing) ? members[0].facing : 0);
      st.facingTarget = st.facing;
      st.faceMode = 'fixed';
    }
    st.moving = false;
    st.path = null;
    st.pathIndex = 0;
    st.dest = null;
    st.engaged = false;
  }

  // Rebuild member order, slot positions and every member's formation fields.
  _assignSlots(st, members, prevOrder = null) {
    const n = members.length;
    const offsets = this._offsetsForSpec(st.formationId, st.tempPoints, st.width, n);
    const f = st.facing;
    const fx = Math.sin(f);
    const fz = Math.cos(f);
    const rx = Math.cos(f);
    const rz = -Math.sin(f);
    const ax = st.anchor.x;
    const az = st.anchor.z;
    const proj = (u) => ((u.x - ax) * fx + (u.z - az) * fz) * 1000 - ((u.x - ax) * rx + (u.z - az) * rz);
    let ordered;
    if (prevOrder && prevOrder.length) {
      const rank = new Map();
      prevOrder.forEach((id, i) => { if (!rank.has(id)) rank.set(id, i); });
      ordered = members.slice().sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id) : null;
        const rb = rank.has(b.id) ? rank.get(b.id) : null;
        if (ra !== null && rb !== null) return ra - rb;
        if (ra !== null) return -1;
        if (rb !== null) return 1;
        return a.id - b.id;
      });
    } else {
      ordered = members.slice().sort((a, b) => {
        const fa = (a.x - ax) * fx + (a.z - az) * fz;
        const fb = (b.x - ax) * fx + (b.z - az) * fz;
        if (Math.abs(fa - fb) > 0.3) return fb - fa;
        return proj(a) - proj(b) || a.id - b.id;
      });
    }
    st.slots = offsets;
    st.memberOrder = ordered.map((u) => u.id);
    st.slotOf = new Map();
    ordered.forEach((u, i) => {
      st.slotOf.set(u.id, i);
      const off = offsets[i] || { x: 0, z: 0 };
      const w = this._slotWorld(st, off.x, off.z, { x: 0, z: 0 });
      u.formX = w.x;
      u.formZ = w.z;
    });
    st.memberKey = this._memberKey(members);
  }

  _memberKey(members) {
    return members.map((u) => u.id).sort((a, b) => a - b).join(',');
  }

  // ---------------------------------------------------------------- selection and orders

  _selectedSoldiers() {
    return (this.cb.getSelectedSoldiers?.() || []).filter((u) => u && u.soldierType && !u.dead);
  }

  // Checks the soldiers an order would touch. Broken groups are skipped: they ignore orders until they rally.
  _prepare(units, { needMounted = false } = {}) {
    const all = (units || []).filter((u) => u && u.soldierType && !u.dead && !u.wounded && !u.inTraining && !u.returningToWork);
    if (all.length === 0) return { ok: false, message: 'Select soldiers first.' };
    const courage = this.morale.courage;
    let usable = all.filter((u) => !courage.isBroken(u));
    if (usable.length === 0) return { ok: false, broken: true, message: this.o.brokenMessage };
    if (needMounted) {
      usable = usable.filter((u) => this._isMounted(u));
      if (usable.length === 0) return { ok: false, message: 'Select mounted soldiers first.' };
    }
    const group = courage.formTownGroup(usable);
    if (!group) return { ok: false, message: 'Select soldiers first.' };
    const st = this._ensureState(group);
    return { ok: true, group, st, units: usable, broken: all.length - usable.length };
  }

  _notify(message, tone = 'info') {
    if (message) this.cb.notify?.(message, tone);
  }

  _cancelTransient(st) {
    st.charge = null;
    st.surround = null;
    st.engageTargetId = null;
    st.engaged = false;
  }

  _clearMemberCombat(units, keepTarget = false) {
    for (const u of units) {
      u.soldierChaseKey = null;
      u.soldierGoal = null;
      if (!keepTarget) u.soldierTargetId = null;
      u.chasing = false;
      u.formHold = false;
      u.thinkTimer = 0;
      u.formPath = null;
      u.formPathIndex = 0;
      this.unitSystem.stopUnit(u);
    }
  }

  _courageImmediate(group, key) {
    const map = {
      hold: 0,
      move: 0,
      attackMove: 0,
      attack: 0,
      formation: 0,
      shieldWall: 0,
      charge: (this.o.charge.courageImmediate || 0) + (this.o.courage.chargeImmediate || 0),
      cavalryCharge: (this.o.cavalryCharge.courageImmediate || 0) + (this.o.courage.cavalryChargeImmediate || 0),
      retreat: (this.o.retreat.courageImmediate || 0) + (this.o.courage.retreatImmediate || 0),
      surround: (this.o.surround.courageImmediate || 0) + (this.o.courage.surroundImmediate || 0),
    };
    const delta = map[key] || 0;
    if (delta !== 0) this.morale.courage.adjust?.(group, delta);
  }

  // Writes the order, formation and speed fields the unit and combat systems read every frame.
  _applyGroupFields(st, members) {
    const active = st.active;
    const order = st.order;
    const formationCfg = this._isPreset(st.formationId) ? this.f.presets[st.formationId] : null;
    const formationSpeed = formationCfg ? (formationCfg.speedMult ?? 1) : 1;
    for (const u of members) {
      u.formationId = st.formationId;
      u.fireMode = st.fireMode;
      u.braced = false;
      if (!active) {
        u.order = this.o.default;
        u.formActive = false;
        u.formFacing = null;
        u.formHold = false;
        u.chasing = false;
        u.orderSpeedMult = 1;
        u.formationSpeedMult = 1;
        u.chargeRun = 0;
        u.formPath = null;
        u.formPathIndex = 0;
        continue;
      }
      u.order = order;
      u.formActive = true;
      u.formFacing = st.facing;
      u.formationSpeedMult = formationSpeed;
      let mult = 1;
      if (order === 'retreat') mult = this.o.retreat.speedMult;
      else if (order === 'charge') mult = st.charge && st.charge.stage === 'run' ? this.o.charge.speedMult : 1;
      else if (order === 'cavalryCharge') mult = st.charge && st.charge.stage === 'stage' ? this.o.cavalryCharge.runUpSpeedMult : this.o.cavalryCharge.speedMult;
      u.orderSpeedMult = mult;
      if (order !== 'charge' && order !== 'cavalryCharge') u.chargeRun = 0;
      if (!(order === 'surround' || (order === 'attackMove' && st.engageTargetId !== null) || order === 'charge' || order === 'cavalryCharge')) {
        // Targets are cleared lazily by combat; no need to force it here.
      }
    }
  }

  orderSelected(order, opts = {}) {
    return this.orderUnits(this._selectedSoldiers(), order, opts);
  }

  orderUnits(units, order, opts = {}) {
    if (!ORDER_IDS.includes(order) && order !== 'attack') return { ok: false, message: 'Unknown order.' };
    // A charge ordered by mounted troops alone is a cavalry charge: stage, run-up, then hit hard.
    if (order === 'charge') {
      const fit = (units || []).filter((u) => u && u.soldierType && !u.dead && !u.wounded && !u.inTraining && !u.returningToWork);
      if (fit.length > 0 && fit.every((u) => this._isMounted(u))) order = 'cavalryCharge';
    }
    if (order === 'surround' && opts.targetId == null && opts.point === undefined) {
      const prep = this._prepare(units);
      if (!prep.ok) { this._notify(prep.message); return prep; }
      this._beginPick('surround', prep.units);
      this._notify('Surround: click a Roman or a spot near Roman troops.', 'info');
      return { ok: true, picking: true };
    }
    if ((order === 'charge' || order === 'cavalryCharge') && opts.targetId == null && !opts.point) {
      const cavalry = order === 'cavalryCharge';
      const prep = this._prepare(units, { needMounted: cavalry });
      if (!prep.ok) { this._notify(prep.message); return prep; }
      const c = this._centroid(prep.units);
      const target = this._nearestRoman(c.x, c.z, this.o.charge.seekRadius);
      if (target) return this._orderCharge(prep.st, prep.group, prep.units, { targetId: target.id }, cavalry);
      this._beginPick(order, prep.units);
      this._notify(cavalry ? 'Cavalry charge: click a Roman or a spot to charge.' : 'Charge: click a Roman or a spot to charge.', 'info');
      return { ok: true, picking: true };
    }
    const prep = this._prepare(units, { needMounted: order === 'cavalryCharge' });
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const { group, st, units: list } = prep;
    let res;
    switch (order) {
      case 'hold': res = this._orderHold(st, group, list); break;
      case 'move':
      case 'attackMove':
        res = opts.targetId != null ? this._orderAttack(st, group, list, opts.targetId) : this._placeGoal(st, group, list, opts.x, opts.z, { order, facing: opts.facing, faceMode: opts.faceMode || 'path' });
        break;
      case 'attack': res = this._orderAttack(st, group, list, opts.targetId); break;
      case 'charge': res = this._orderCharge(st, group, list, opts, false); break;
      case 'cavalryCharge': res = this._orderCharge(st, group, list, opts, true); break;
      case 'retreat': res = this._orderRetreat(st, group, list); break;
      case 'surround': res = this._startSurround(st, group, list, opts.targetId); break;
      default: res = { ok: false, message: 'Unknown order.' };
    }
    if (res && !res.ok && res.message) this._notify(res.message);
    return res;
  }

  _orderHold(st, group, list) {
    st.prevOrder = st.order !== 'hold' ? st.order : st.prevOrder;
    st.active = true;
    st.order = 'hold';
    this._cancelTransient(st);
    this._clearMemberCombat(list);
    if (!st.formationId) st.formationId = this.f.default;
    this._resetAnchor(st, list);
    this._assignSlots(st, list, st.memberOrder);
    this._applyGroupFields(st, list);
    this._tickBraced(st, list);
    this._courageImmediate(group, 'hold');
    this._notify(`${list.length} ${list.length === 1 ? 'soldier holds' : 'soldiers hold'} ground.`, 'info');
    this.cb.onSelectionChanged?.();
    return { ok: true, count: list.length, order: 'hold' };
  }

  _orderAttack(st, group, list, targetId) {
    const target = this._roman(targetId);
    if (!this._romanAlive(target)) return { ok: false, message: 'That Roman is already down.' };
    st.prevOrder = st.order;
    st.active = true;
    st.order = 'attackMove';
    st.charge = null;
    st.surround = null;
    st.engageTargetId = targetId;
    st.dest = null;
    st.path = null;
    st.pathIndex = 0;
    st.moving = false;
    st.engaged = false;
    this._resetAnchor(st, list);
    if (!st.formationId) st.formationId = this.f.default;
    st.facing = Math.atan2(target.x - st.anchor.x, target.z - st.anchor.z);
    st.facingTarget = st.facing;
    st.faceMode = 'fixed';
    this._assignSlots(st, list, st.memberOrder);
    for (const u of list) {
      u.soldierTargetId = targetId;
      u.soldierChaseKey = null;
      u.soldierGoal = null;
      u.chasing = false;
      u.formHold = false;
      u.thinkTimer = 0;
    }
    this._applyGroupFields(st, list);
    this.cb.onSelectionChanged?.();
    return { ok: true, count: list.length, order: 'attackMove', targetId };
  }

  _placeGoal(st, group, list, x, z, { order, facing = null, faceMode = 'path' } = {}) {
    if (!finite(x) || !finite(z)) return { ok: false, message: 'That spot is outside the map.' };
    let dest = this.nav.isWalkableWorld(x, z) ? { x, z } : this._nearestWalkable(x, z, 6, 0.5);
    if (!dest) return { ok: false, message: 'No way to reach that spot.' };
    const c = this._centroid(list);
    let path = this.nav.findPath({ x: c.x, z: c.z }, dest);
    if (!path || path.length === 0) {
      // The centroid can sit on a blocked cell (water, ditch). Start from the nearest soldier instead.
      for (const u of list) {
        const p = this.nav.findPath({ x: u.x, z: u.z }, dest);
        if (p && p.length > 0) { path = p; break; }
      }
    }
    if (!path || path.length === 0) return { ok: false, message: 'No way to reach that spot.' };
    st.active = true;
    st.prevOrder = st.order;
    st.order = order;
    st.charge = null;
    st.surround = null;
    st.engageTargetId = null;
    st.engaged = false;
    st.anchor.x = c.x;
    st.anchor.z = c.z;
    st.hasAnchor = true;
    st.dest = { x: dest.x, z: dest.z };
    st.path = path;
    st.pathIndex = 0;
    st.moving = true;
    st.faceMode = faceMode === 'fixed' ? 'fixed' : 'path';
    if (st.faceMode === 'fixed') {
      st.facing = finite(facing) ? facing : st.facing;
      st.facingTarget = st.facing;
    } else {
      st.facingTarget = Math.atan2(dest.x - c.x, dest.z - c.z);
    }
    if (!st.formationId) st.formationId = this.f.default;
    this._assignSlots(st, list, st.memberOrder);
    for (const u of list) {
      u.soldierTargetId = null;
      u.soldierChaseKey = null;
      u.soldierGoal = null;
      u.chasing = false;
      u.formHold = false;
      u.thinkTimer = 0;
    }
    this._applyGroupFields(st, list);
    this.cb.onSelectionChanged?.();
    return { ok: true, count: list.length, order, dest };
  }

  _orderRetreat(st, group, list) {
    for (const u of list) {
      u.campTask = null;
      u.campGoalKey = null;
    }
    this._clearMemberCombat(list);
    const rally = this.morale.courage._nearestTownRallyPoint(list[0]) || null;
    if (!rally) {
      // No rally point: hold where they stand.
      return this._orderHold(st, group, list);
    }
    const res = this._placeGoal(st, group, list, rally.x, rally.z, { order: 'retreat', faceMode: 'path' });
    if (!res.ok) return res;
    this._courageImmediate(group, 'retreat');
    const where = rally.kind === 'king' ? 'the King' : rally.kind === 'hall' ? 'the town hall'
      : rally.kind === 'warHorn' ? 'the war horn' : 'the warning horn post';
    this._notify(`${list.length} ${list.length === 1 ? 'soldier falls' : 'soldiers fall'} back to ${where}.`, 'info');
    return res;
  }

  _orderCharge(st, group, list, opts, cavalry) {
    let target = opts.targetId != null ? this._roman(opts.targetId) : null;
    if (target && !this._romanAlive(target)) target = null;
    if (opts.targetId != null && !target) return { ok: false, message: 'That Roman is already down.' };
    const point = !target && opts.point && finite(opts.point.x) && finite(opts.point.z) ? opts.point : null;
    if (!target && !point) return { ok: false, message: 'Pick a Roman or a spot to charge.' };
    const c = this._centroid(list);
    const tx = target ? target.x : point.x;
    const tz = target ? target.z : point.z;
    const cavCfg = this.o.cavalryCharge;
    let stagePath = null;
    let stageDest = null;
    let stage = 'run';
    if (cavalry && target) {
      // Ride back to a staging point first so the charge gets a proper run-up.
      const dx = c.x - tx;
      const dz = c.z - tz;
      const len = Math.hypot(dx, dz);
      let awayX;
      let awayZ;
      if (len > 0.05) { awayX = dx / len; awayZ = dz / len; } else { awayX = -Math.sin(st.facing); awayZ = -Math.cos(st.facing); }
      const back = cavCfg.runUpDistance + cavCfg.stageMargin;
      let sp = { x: tx + awayX * back, z: tz + awayZ * back };
      if (!this.nav.isWalkableWorld(sp.x, sp.z)) sp = this._nearestWalkable(sp.x, sp.z, 5, 0.5);
      if (sp && Math.hypot(sp.x - c.x, sp.z - c.z) > 0.8) {
        const p = this.nav.findPath({ x: c.x, z: c.z }, sp) || (() => null)();
        if (p && p.length > 0) {
          stagePath = p;
          stageDest = { x: sp.x, z: sp.z };
          stage = 'stage';
        }
      }
    }
    let pointPath = null;
    if (!target) {
      pointPath = this.nav.findPath({ x: c.x, z: c.z }, { x: tx, z: tz });
      if (!pointPath || pointPath.length === 0) return { ok: false, message: 'No way to reach that spot.' };
    }
    st.prevOrder = st.order;
    st.active = true;
    st.order = cavalry ? 'cavalryCharge' : 'charge';
    st.surround = null;
    st.engageTargetId = target ? target.id : null;
    if (!st.formationId) st.formationId = this.f.default;
    this._resetAnchor(st, list);
    st.facing = Math.atan2(tx - st.anchor.x, tz - st.anchor.z);
    st.facingTarget = st.facing;
    st.faceMode = 'fixed';
    st.charge = {
      targetId: target ? target.id : null,
      point: target ? null : { x: tx, z: tz },
      elapsed: 0,
      stage,
      pointMode: !target,
    };
    if (!target) {
      // Charge to a spot in formation.
      st.dest = { x: tx, z: tz };
      st.path = pointPath;
      st.pathIndex = 0;
      st.moving = true;
      st.faceMode = 'path';
      st.charge.stage = 'run';
    } else if (stage === 'stage') {
      st.dest = stageDest;
      st.path = stagePath;
      st.pathIndex = 0;
      st.moving = true;
      st.faceMode = 'path';
    } else {
      st.dest = null;
      st.path = null;
      st.pathIndex = 0;
      st.moving = false;
    }
    this._assignSlots(st, list, st.memberOrder);
    for (const u of list) {
      u.soldierTargetId = stage === 'run' && target ? target.id : null;
      u.soldierChaseKey = null;
      u.soldierGoal = null;
      u.chasing = false;
      u.formHold = false;
      u.thinkTimer = 0;
      u.chargeRun = 0;
      u.chargeImpact = false;
      u._formLastX = u.x;
      u._formLastZ = u.z;
    }
    this._applyGroupFields(st, list);
    this._courageImmediate(group, cavalry ? 'cavalryCharge' : 'charge');
    const label = target ? '' : ' toward the marked spot';
    this._notify(cavalry ? `${list.length} cavalry prepare to charge${label}.` : `${list.length} ${list.length === 1 ? 'soldier charges' : 'soldiers charge'}${label}.`, 'info');
    this.cb.onSelectionChanged?.();
    return { ok: true, count: list.length, order: st.order, targetId: st.charge.targetId };
  }

  _startSurround(st, group, list, targetId) {
    const target = this._roman(targetId);
    if (!this._romanAlive(target)) return { ok: false, message: 'That Roman is already down.' };
    st.prevOrder = st.order;
    st.active = true;
    st.order = 'surround';
    st.charge = null;
    st.engageTargetId = targetId;
    st.dest = null;
    st.path = null;
    st.pathIndex = 0;
    st.moving = false;
    if (!st.formationId) st.formationId = this.f.default;
    this._resetAnchor(st, list);
    st.facing = Math.atan2(target.x - st.anchor.x, target.z - st.anchor.z);
    st.facingTarget = st.facing;
    st.faceMode = 'fixed';
    st.surround = { targetId, slots: new Map(), lastX: target.x, lastZ: target.z };
    this._assignSurround(st, list, target);
    for (const u of list) {
      u.soldierTargetId = targetId;
      u.soldierChaseKey = null;
      u.soldierGoal = null;
      u.chasing = false;
      u.formHold = false;
      u.thinkTimer = 0;
    }
    this._applyGroupFields(st, list);
    this._courageImmediate(group, 'surround');
    this._notify(`${list.length} ${list.length === 1 ? 'soldier spreads' : 'soldiers spread'} around the Roman to strike its sides and back.`, 'info');
    this.cb.onSelectionChanged?.();
    return { ok: true, count: list.length, order: 'surround', targetId };
  }

  // Ring radius for a surround: big enough for everyone to stand shoulder to shoulder, but always
  // inside weapon reach so troops can strike from their slots. Ranged troops stand at most `flankRadius` out.
  _surroundRadius(members, target) {
    const sur = this.o.surround;
    let reach = sur.flankRadius;
    for (const u of members) {
      const t = this._soldierType(u);
      if (t) reach = Math.min(reach, t.range > 3 ? sur.flankRadius : t.range);
    }
    const minRadius = (target && target.radius ? target.radius : 0.4) + sur.gap;
    const reachRadius = Math.max(minRadius, reach - sur.ringInset);
    const fitRadius = members.length > 1 ? (sur.spacing * members.length) / TWO_PI : 0;
    return Math.max(minRadius, Math.min(reachRadius, Math.max(minRadius, fitRadius)));
  }

  // Gives every soldier an even slice of a ring around the target, nearest angles kept.
  _assignSurround(st, members, target) {
    const n = members.length;
    const sur = this.o.surround;
    if (n === 0 || !st.surround) return;
    const list = members.map((u) => ({ u, a: Math.atan2(u.z - target.z, u.x - target.x) })).sort((p, q) => p.a - q.a || p.u.id - q.u.id);
    const base = list[0].a;
    const radius = this._surroundRadius(members, target);
    const capacity = Math.max(3, Math.floor((TWO_PI * radius) / Math.max(0.4, sur.spacing)));
    st.surround.radius = radius;
    const slots = new Map();
    list.forEach((e, i) => {
      const ring = Math.floor(i / capacity);
      const inRing = i % capacity;
      const inRingCount = Math.min(capacity, n - ring * capacity);
      slots.set(e.u.id, { angle: base + (inRing + 0.5 * (ring % 2)) * (TWO_PI / Math.max(1, inRingCount)), ring });
    });
    st.surround.slots = slots;
    st.surround.targetId = target.id;
    st.surround.lastX = target.x;
    st.surround.lastZ = target.z;
  }

  // ---------------------------------------------------------------- fire mode, formation choice, width

  setFireModeSelected(mode) {
    return this.setFireMode(this._selectedSoldiers(), mode);
  }

  setFireMode(units, mode) {
    if (!FIRE_MODES.includes(mode)) return { ok: false, message: 'Unknown fire mode.' };
    const prep = this._prepare(units);
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const { group, st, units: list } = prep;
    st.fireMode = mode;
    for (const u of list) {
      u.fireMode = mode;
      if (mode === 'hold' && this._isRanged(u)) {
        u.soldierTargetId = null;
        u.soldierChaseKey = null;
        u.soldierGoal = null;
        u.chasing = false;
        u.thinkTimer = 0;
        this.unitSystem.stopUnit(u);
      }
    }
    this._notify(mode === 'hold' ? 'Ranged troops will hold fire.' : 'Ranged troops fire at will.', 'info');
    this.cb.onSelectionChanged?.();
    return { ok: true, fireMode: mode, groupId: group.id };
  }

  setFormationSelected(id) {
    return this.setFormation(this._selectedSoldiers(), id);
  }

  setFormation(units, id) {
    const prep = this._prepare(units);
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const { group, st, units: list } = prep;
    let tempPoints = null;
    let tempName = '';
    if (this.custom.has(id)) {
      const c = this.custom.get(id);
      tempPoints = c.points.map((p) => ({ x: p.x, z: p.z }));
      tempName = c.name;
    } else if (id !== 'custom-temp') {
      if (!this._isPreset(id)) return { ok: false, message: 'Unknown formation.' };
    }
    const res = this._applyFormation(st, group, list, id, { tempPoints, tempName });
    return res;
  }

  _applyFormation(st, group, list, id, { tempPoints = null, tempName = '' } = {}) {
    const wasActive = st.active;
    st.active = true;
    st.formationId = id;
    st.tempPoints = id === 'custom-temp' ? (tempPoints || st.tempPoints || []) : null;
    st.tempName = id === 'custom-temp' ? (tempName || 'Custom') : '';
    if (!ORDER_IDS.includes(st.order)) st.order = this.o.default;
    if (id !== 'custom-temp' && !this.custom.has(id)) st.width = st.width || 1;
    if (!wasActive || !st.hasAnchor) this._resetAnchor(st, list, wasActive);
    else {
      st.facingTarget = st.facing;
    }
    if (st.order === 'charge' || st.order === 'cavalryCharge' || st.order === 'surround') {
      this._cancelTransient(st);
      if (!st.moving) st.order = st.prevOrder && st.prevOrder !== 'charge' && st.prevOrder !== 'cavalryCharge' && st.prevOrder !== 'surround' ? st.prevOrder : 'hold';
      this._clearMemberCombat(list);
    }
    this._assignSlots(st, list, st.memberOrder);
    this._applyGroupFields(st, list);
    this._tickBraced(st, list);
    this.cb.onSelectionChanged?.();
    return { ok: true, formationId: id, label: this._formationLabel(st), order: st.order };
  }

  adjustWidthSelected(dir) {
    return this.adjustWidth(this._selectedSoldiers(), dir);
  }

  adjustWidth(units, dir) {
    const prep = this._prepare(units);
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const { group, st, units: list } = prep;
    if (this._isCustom(st.formationId)) {
      this._notify('Widen and narrow work on the preset formations. Edit a custom formation to change its shape.', 'info');
      return { ok: false, message: 'Custom formation.' };
    }
    const w = this.f.width;
    const step = dir >= 0 ? w.step : -w.step;
    const next = clamp(Math.round((st.width + step) * 100) / 100, w.min, w.max);
    if (next === st.width) {
      this._notify(dir >= 0 ? 'The formation is already as wide as it goes.' : 'The formation is already as narrow as it goes.', 'info');
      return { ok: false, width: st.width };
    }
    if (!st.active || !st.hasAnchor) {
      st.active = true;
      this._resetAnchor(st, list, false);
    }
    st.width = next;
    this._assignSlots(st, list, st.memberOrder);
    this._applyGroupFields(st, list);
    this._tickBraced(st, list);
    this.cb.onSelectionChanged?.();
    return { ok: true, width: next, formationId: st.formationId };
  }

  // ---------------------------------------------------------------- per-frame update

  update(dt, now = null) {
    if (typeof now === 'number') this.now = now;
    else this.now += dt;
    if (!(dt > 0)) dt = 0;
    this.morale.courage._syncMap?.();
    for (const id of [...this.states.keys()]) {
      if (!this.morale.courage.groups.get(id)) this.states.delete(id);
    }
    for (const group of this.morale.courage.groups.values()) {
      if (group.side !== 'town') continue;
      const st = this.states.get(group.id);
      if (st) this._tickGroup(group, st, dt);
    }
  }

  _tickGroup(group, st, dt) {
    const members = this._rawMembers(group);
    const fighters = this._activeMembers(group);
    if (group.state === 'broken') {
      if (!st.wasBroken) {
        this._dropToBroken(st, members);
        // Refresh the bottom bar at once: the order buttons must grey out as soon as the group breaks.
        this.cb.onSelectionChanged?.();
      }
      for (const u of members) {
        u.order = 'broken';
        u.formActive = false;
        u.formFacing = null;
        u.formHold = false;
        u.chasing = false;
        u.braced = false;
        u.chargeRun = 0;
        u.orderSpeedMult = 1;
        u.formationSpeedMult = 1;
        u.formPath = null;
        u.formPathIndex = 0;
      }
      st.braced = false;
      return;
    }
    if (st.wasBroken) {
      // The group rallied: it comes back steady and without the old orders.
      st.wasBroken = false;
      st.active = false;
      st.order = this.o.default;
      st.prevOrder = this.o.default;
      st.engageTargetId = null;
      st.charge = null;
      st.surround = null;
      st.moving = false;
      st.path = null;
      st.pathIndex = 0;
      st.dest = null;
      st.engaged = false;
      st.hasAnchor = false;
      st.memberKey = '';
      this.cb.onSelectionChanged?.();
    }
    if (!st.active) {
      // Home-guard groups that never got an order keep the old defend behaviour.
      st.braced = false;
      return;
    }
    if (fighters.length === 0) {
      st.braced = false;
      for (const u of members) {
        u.formActive = false;
        u.formFacing = null;
        u.braced = false;
      }
      return;
    }
    // A loss, a raid or a split changes the members: close the gaps at once.
    if (this._memberKey(fighters) !== st.memberKey) this._assignSlots(st, fighters, st.memberOrder);
    const fighterSet = new Set(fighters);
    for (const u of members) {
      if (fighterSet.has(u)) continue;
      u.formActive = false;
      u.formFacing = null;
      u.formHold = false;
      u.chasing = false;
      u.braced = false;
      u.orderSpeedMult = 1;
      u.formationSpeedMult = 1;
    }
    this._tickOrder(group, st, fighters, dt);
    this._turnFacing(st, dt);
    this._syncSlotPositions(st, fighters);
    this._applyGroupFields(st, fighters);
    if (st.order === 'surround' && st.surround) {
      // Face the target from every side of the ring.
      for (const u of fighters) {
        const slot = st.surround.slots.get(u.id);
        if (slot) u.formFacing = Math.atan2(st.surround.lastX - u.formX, st.surround.lastZ - u.formZ);
      }
    }
    this._tickChargeRun(st, fighters);
    this._tickBraced(st, fighters);
  }

  _tickOrder(group, st, fighters, dt) {
    const o = this.o;
    if (st.order === 'move' || st.order === 'attackMove' || st.order === 'retreat') {
      if (st.order === 'attackMove' && st.engageTargetId !== null && st.engageTargetId !== undefined && !this._romanAlive(this._roman(st.engageTargetId))) {
        // The marked target is down: the bar goes back from "Attack" to "Attack-move".
        st.engageTargetId = null;
        this.cb.onSelectionChanged?.();
      }
      if (st.moving && st.path && st.pathIndex < st.path.length) {
        let paused = false;
        if (st.order === 'attackMove') {
          // Stop the march while Romans are close; fight, then carry on.
          const near = this._nearestRoman(st.anchor.x, st.anchor.z, o.attackMove.aggroRadius);
          if (near) {
            st.engaged = true;
            st.engagedClear = 0;
          } else if (st.engaged) {
            st.engagedClear = (st.engagedClear || 0) + dt;
            if (st.engagedClear >= o.attackMove.resumeDelaySeconds) st.engaged = false;
          }
          paused = st.engaged;
        }
        if (!paused) this._advanceAnchor(st, fighters, dt);
      } else if (st.moving) {
        st.moving = false;
        st.path = null;
        st.pathIndex = 0;
        st.dest = null;
        st.engaged = false;
        if (st.order === 'retreat') {
          st.order = 'hold';
          this._clearMemberCombat(fighters);
          this.cb.onSelectionChanged?.();
        }
      }
    } else if (st.order === 'charge' || st.order === 'cavalryCharge') {
      this._tickCharge(group, st, fighters, dt);
    } else if (st.order === 'surround') {
      this._tickSurround(group, st, fighters, dt);
    }
  }

  _advanceAnchor(st, fighters, dt) {
    let remaining = this._anchorSpeed(st, fighters) * dt;
    while (remaining > 0 && st.path && st.pathIndex < st.path.length) {
      const node = st.path[st.pathIndex];
      const dx = node.x - st.anchor.x;
      const dz = node.z - st.anchor.z;
      const d = Math.hypot(dx, dz);
      if (d > 1e-6) {
        st.moveFacing = Math.atan2(dx, dz);
        const step = Math.min(remaining, d);
        st.anchor.x += (dx / d) * step;
        st.anchor.z += (dz / d) * step;
        remaining -= step;
        if (d - step > 1e-6) break;
      }
      st.pathIndex++;
    }
    if (st.faceMode === 'path') st.facingTarget = st.moveFacing;
  }

  _turnFacing(st, dt) {
    const diff = wrapAngle(st.facingTarget - st.facing);
    if (Math.abs(diff) < 1e-4) {
      st.facing = st.facingTarget;
      return;
    }
    const step = (this.f.turnRateDegPerSec * Math.PI / 180) * dt;
    st.facing = wrapAngle(st.facing + clamp(diff, -step, step));
  }

  _syncSlotPositions(st, fighters) {
    if (st.order === 'surround' && st.surround) {
      // Surround slot positions are set by _tickSurround.
      return;
    }
    const temp = { x: 0, z: 0 };
    for (const u of fighters) {
      const i = st.slotOf.get(u.id);
      const off = i === undefined ? null : st.slots[i];
      if (!off) continue;
      this._slotWorld(st, off.x, off.z, temp);
      u.formX = temp.x;
      u.formZ = temp.z;
    }
  }

  // The anchor moves at the slowest member's speed, so faster troops never outrun their slots.
  _anchorSpeed(st, fighters) {
    let minSpeed = Infinity;
    const injuries = this.settings.combat.injuries?.types || [];
    for (const u of fighters) {
      const injuryCfg = u.injury ? injuries.find((t) => t.id === u.injury) : null;
      const injuryMult = injuryCfg && injuryCfg.speedMult ? injuryCfg.speedMult : 1;
      const sm = this.unitSystem.speedMult ? this.unitSystem.speedMult(u) : 1;
      const sp = u.speed * sm * injuryMult;
      if (sp < minSpeed) minSpeed = sp;
    }
    if (!Number.isFinite(minSpeed)) return 0;
    let orderMult = 1;
    if (st.order === 'retreat') orderMult = this.o.retreat.speedMult;
    else if (st.order === 'charge') orderMult = this.o.charge.speedMult;
    else if (st.order === 'cavalryCharge') orderMult = this.o.cavalryCharge.speedMult;
    return Math.max(0, minSpeed * this.f.moveSpeedMult * orderMult);
  }

  // A running charge builds up distance in the right direction; standing troops lose it.
  _tickChargeRun(st, fighters) {
    if (!(st.order === 'charge' || st.order === 'cavalryCharge') || !st.charge || st.charge.stage !== 'run') return;
    for (const u of fighters) {
      const moving = !u.formHold && (u.chasing || u.goal || Boolean(st.charge.pointMode));
      const dx = u.x - (u._formLastX ?? u.x);
      const dz = u.z - (u._formLastZ ?? u.z);
      const d = Math.hypot(dx, dz);
      if (moving) {
        if (d > 1e-5 && d < 1.2) u.chargeRun = (u.chargeRun || 0) + d;
      } else {
        u.chargeRun = 0;
      }
      u._formLastX = u.x;
      u._formLastZ = u.z;
    }
  }

  // Shield walls brace when they stand in place in formation. Braced troops stop cavalry charges.
  _tickBraced(st, fighters) {
    const preset = this._isPreset(st.formationId) ? this.f.presets[st.formationId] : null;
    const was = Boolean(st.braced);
    let any = false;
    if (st.active && preset && preset.blocksCavalry) {
      const order = st.order;
      const standing = order === 'hold' || ((order === 'move' || order === 'attackMove') && !st.moving);
      if (standing) {
        for (const u of fighters) {
          u.braced = Boolean(!u.chasing && !u.campTask && Math.hypot(u.x - u.formX, u.z - u.formZ) <= 1.3);
          if (u.braced) any = true;
        }
      }
    }
    st.braced = any;
    // The status line shows "(braced)" while a shield wall stands ready: refresh it when that changes.
    if (any !== was) this.cb.onSelectionChanged?.();
  }

  _dropToBroken(st, members) {
    st.wasBroken = true;
    st.active = false;
    st.surround = null;
    st.charge = null;
    st.engageTargetId = null;
    st.moving = false;
    st.path = null;
    st.pathIndex = 0;
    st.dest = null;
    st.engaged = false;
    st.braced = false;
    for (const u of members) {
      u.formActive = false;
      u.formFacing = null;
      u.formHold = false;
      u.chasing = false;
      u.braced = false;
      u.chargeRun = 0;
      u.chargeImpact = false;
      u.order = 'broken';
      u.orderSpeedMult = 1;
      u.formationSpeedMult = 1;
      u.formPath = null;
      u.formPathIndex = 0;
    }
  }

  _endCharge(st, group, fighters, target) {
    const cav = st.order === 'cavalryCharge';
    const alive = this._romanAlive(target);
    st.charge = null;
    st.order = alive ? 'attackMove' : 'hold';
    st.engageTargetId = alive ? target.id : null;
    st.faceMode = 'fixed';
    this._resetAnchor(st, fighters, true);
    st.facingTarget = st.facing;
    st.memberKey = '';
    this._clearMemberCombat(fighters);
    if (alive) for (const u of fighters) u.soldierTargetId = target.id;
    this._assignSlots(st, fighters, st.memberOrder);
    this._notify(cav ? `${group.label}: the cavalry charge is over.` : `${group.label}: the charge is over${alive ? ', keep fighting' : ''}.`, 'info');
    this.cb.onSelectionChanged?.();
  }

  _tickCharge(group, st, fighters, dt) {
    const ch = st.charge;
    if (!ch) {
      st.order = 'hold';
      return;
    }
    ch.elapsed += dt;
    const cav = st.order === 'cavalryCharge';
    const cfg = cav ? this.o.cavalryCharge : this.o.charge;
    const target = ch.targetId != null ? this._roman(ch.targetId) : null;
    const alive = this._romanAlive(target);
    let done = false;
    if (ch.stage === 'stage') {
      if (st.moving && st.path && st.pathIndex < st.path.length) {
        this._advanceAnchor(st, fighters, dt);
      } else {
        st.moving = false;
        st.path = null;
        st.dest = null;
        ch.stage = 'run';
        if (!alive) done = true;
      }
      if (!done && ch.stage === 'run') {
        // The run begins at the target, straight from the staging point.
        if (alive) {
          st.facing = Math.atan2(target.x - st.anchor.x, target.z - st.anchor.z);
          st.facingTarget = st.facing;
          st.faceMode = 'fixed';
          for (const u of fighters) {
            u.soldierTargetId = target.id;
            u.soldierChaseKey = null;
            u.thinkTimer = 0;
            u.chargeRun = 0;
            u._formLastX = u.x;
            u._formLastZ = u.z;
          }
          this._notify(`${group.label}: charging now!`, 'info');
        } else {
          done = true;
        }
      }
      if (!done && ch.elapsed >= cfg.maxStageSeconds) {
        ch.stage = 'run';
        if (alive) {
          for (const u of fighters) u.soldierTargetId = target.id;
        } else done = true;
      }
    } else if (ch.pointMode) {
      // Charge to a marked spot in formation.
      if (st.moving && st.path && st.pathIndex < st.path.length) this._advanceAnchor(st, fighters, dt);
      else done = true;
    } else if (!alive) {
      done = true;
    } else {
      // Run at the target. Combat drives the chase; the anchor follows the troop centroid.
      const c = this._centroid(fighters);
      st.anchor.x = c.x;
      st.anchor.z = c.z;
      st.facingTarget = Math.atan2(target.x - c.x, target.z - c.z);
      ch.targetId = target.id;
    }
    if (ch.elapsed >= cfg.maxSeconds) done = true;
    if (done) this._endCharge(st, group, fighters, target);
  }

  _tickSurround(group, st, fighters, dt) {
    const sur = this.o.surround;
    let target = st.surround ? this._roman(st.surround.targetId) : null;
    if (!this._romanAlive(target)) {
      // The target is down: take the nearest Roman in reach, or finish.
      const c = this._centroid(fighters);
      target = this._nearestRoman(c.x, c.z, sur.retargetRadius, false);
      if (!target) {
        st.order = 'hold';
        this._cancelTransient(st);
        this._clearMemberCombat(fighters);
        this._resetAnchor(st, fighters, true);
        st.faceMode = 'fixed';
        st.facingTarget = st.facing;
        st.memberKey = '';
        this._assignSlots(st, fighters, st.memberOrder);
        this._notify(`${group.label}: no Romans left to surround.`, 'info');
        this.cb.onSelectionChanged?.();
        return;
      }
      st.surround = { targetId: target.id, slots: new Map(), lastX: target.x, lastZ: target.z };
      st.engageTargetId = target.id;
      for (const u of fighters) {
        u.soldierTargetId = target.id;
        u.thinkTimer = 0;
      }
    }
    const slots = st.surround.slots;
    let memberChanged = slots.size !== fighters.length;
    if (!memberChanged) {
      for (const u of fighters) {
        if (!slots.has(u.id)) { memberChanged = true; break; }
      }
    }
    if (memberChanged || !(st.surround.radius > 0)) this._assignSurround(st, fighters, target);
    st.surround.lastX = target.x;
    st.surround.lastZ = target.z;
    const radius = st.surround.radius;
    for (const u of fighters) {
      const slot = st.surround.slots.get(u.id);
      if (!slot) continue;
      const r = radius + slot.ring * sur.ringStep;
      u.formX = target.x + Math.cos(slot.angle) * r;
      u.formZ = target.z + Math.sin(slot.angle) * r;
      if (u.soldierTargetId !== target.id) {
        u.soldierTargetId = target.id;
        u.soldierChaseKey = null;
        u.soldierGoal = null;
        u.thinkTimer = 0;
      }
    }
  }

  // ---------------------------------------------------------------- combat and courage hooks

  // Called by combat just before a charging soldier lands a blow. Consumes the run-up.
  impactDamageMult(unit, target) {
    const cav = unit.order === 'cavalryCharge';
    const cfg = cav ? this.o.cavalryCharge : this.o.charge;
    let mult = 1;
    unit.chargeImpact = false;
    const run = unit.chargeRun || 0;
    // Foot charges use `minRunDistance`; cavalry charges use `runUpDistance`.
    const needed = cav ? cfg.runUpDistance : (cfg.runUpDistance ?? cfg.minRunDistance);
    if (run >= needed) {
      mult = cfg.damageMult;
      unit.chargeImpact = true;
      this.morale.courage.shockRoman?.(target, cfg.shockCourage || 0);
    }
    unit.chargeRun = 0;
    return mult;
  }

  // Roman wave cavalry ride down town troops in reach. Returns true when it handled the attack tick.
  romanCavalryTryAttack(unit, now) {
    const cfg = this.o.romanCavalry;
    if (!cfg || !this.combat) return false;
    if ((unit.cavStaggerUntil || 0) > now) return true;
    const range = this.combat._romanRange(unit) + cfg.engagePad;
    let target = null;
    let best = range;
    for (const u of this.unitSystem.units) {
      if (u.dead || u.wounded || u.team !== 'town' || u.hiding || u.inTraining) continue;
      if (!u.soldierType) continue;
      const d = Math.hypot(u.x - unit.x, u.z - unit.z);
      if (d <= best) {
        best = d;
        target = u;
      }
    }
    if (!target) return false;
    unit.flowDir = null;
    unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
    if (unit.attackTimer > 0) return true;
    const r = this.settings.combat.romans;
    const courage = this.morale.courage;
    unit.attackTimer = (unit.attackIntervalBase || r.attackInterval || 1) * (0.85 + Math.random() * 0.3) * (courage.intervalMult?.(unit) || 1);
    const blocked = this.romanChargeBlocked(unit, target, cfg);
    if (blocked.blocked) {
      // Stakes, spikes and braced shield walls stop the charge cold and hurt the riders.
      unit.cavRun = 0;
      unit.cavStaggerUntil = now + cfg.staggerSeconds;
      unit.attackTimer = Math.max(unit.attackTimer, cfg.staggerSeconds);
      this.combat.damageUnit(unit, cfg.recoilDamage, target);
      if (now - this._cavBlockNoteAt >= (cfg.noteCooldownSeconds || 5)) {
        this._cavBlockNoteAt = now;
        const label = blocked.by === 'shield wall' ? 'a braced shield wall' : blocked.by === 'stakes' ? 'sharpened stakes' : 'spikes';
        this._notify(`The Roman cavalry charge is stopped by ${label}.`, 'info');
      }
      return true;
    }
    let dmg = (unit.damage || r.damage || 8) * (courage.damageMult?.(unit) || 1);
    if ((unit.cavRun || 0) >= cfg.runUpDistance) {
      dmg *= cfg.damageMult;
      courage.shockTown?.(target, cfg.courageShock || 0);
    }
    unit.cavRun = 0;
    this.combat.damageUnit(target, dmg, unit);
    return true;
  }

  romanChargeBlocked(unit, target, cfg) {
    if (target && target.braced) return { blocked: true, by: 'shield wall' };
    const types = this.settings.buildings?.types || {};
    for (const b of this.town?.buildings || []) {
      if (!b.completed || b.health <= 0) continue;
      const def = types[b.type];
      if (!def || !def.thorns || (def.defense !== 'stakes' && def.defense !== 'spikes')) continue;
      const dx = Math.max(0, Math.abs(unit.x - b.x) - (b.width || 0) / 2);
      const dz = Math.max(0, Math.abs(unit.z - b.z) - (b.depth || 0) / 2);
      if (Math.hypot(dx, dz) <= cfg.stopRadius) return { blocked: true, by: def.defense === 'stakes' ? 'stakes' : 'spikes' };
    }
    return { blocked: false, by: null };
  }

  // ---------------------------------------------------------------- state for UI and courage

  stateOf(unit) {
    if (!unit || !unit.soldierType) return null;
    const group = this.morale.courage.groupOf(unit);
    if (!group || group.side !== 'town') return null;
    const st = this.states.get(group.id);
    return st && st.active ? st : null;
  }

  // Per-day courage change for keeping a steady order. Read by the courage system every frame.
  couragePerDay(group) {
    const st = this.states.get(group.id);
    if (!st || !st.active || group.state === 'broken') return 0;
    const c = this.o.courage;
    let perDay = 0;
    if (st.order === 'hold') perDay += c.holdPerDay || 0;
    if (st.order === 'surround') perDay += c.surroundPerDay || 0;
    if (this._isPreset(st.formationId) && this.f.presets[st.formationId].blocksCavalry) perDay += c.shieldWallPerDay || 0;
    return perDay;
  }

  _orderLabel(st) {
    const L = this.o.labels;
    if (!st || !st.active) return L.defend;
    if (st.order === 'attackMove' && st.engageTargetId !== null && st.engageTargetId !== undefined) return L.attack;
    return L[st.order] || st.order;
  }

  _formationLabel(st) {
    if (!st || !st.active) return '—';
    if (st.formationId === 'custom-temp') return st.tempName || 'Custom';
    const c = this.custom.get(st.formationId);
    if (c) return c.name;
    const cfg = this.f.presets[st.formationId];
    return cfg ? cfg.label : '—';
  }

  groupLabels(group) {
    const st = this.states.get(group.id);
    if (group.state === 'broken') return { orderLabel: this.o.labels.broken, formationLabel: '—', braced: false };
    if (!st || !st.active) return { orderLabel: this.o.labels.defend, formationLabel: '—', braced: false };
    return { orderLabel: this._orderLabel(st), formationLabel: this._formationLabel(st), braced: Boolean(st.braced) };
  }

  customList() {
    return [...this.custom.values()].map((c) => ({ id: c.id, name: c.name, count: c.points.length }));
  }

  // Everything the bottom bar needs to show the current order and formation of the selected soldiers.
  describeSelection(units) {
    const list = (units || []).filter((u) => u && u.soldierType && !u.dead);
    const custom = this.customList();
    if (list.length === 0) return null;
    const courage = this.morale.courage;
    const seen = new Set();
    const states = [];
    let broken = 0;
    for (const u of list) {
      if (courage.isBroken(u)) broken++;
      const g = courage.groupOf(u);
      if (!g) continue;
      const s = this.states.get(g.id);
      if (s && !seen.has(s)) {
        seen.add(s);
        states.push(s);
      }
    }
    const allBroken = broken === list.length;
    const activeStates = states.filter((s) => s.active);
    const primary = activeStates[0] || states[0] || null;
    const mixed = activeStates.length > 1 && activeStates.some((s) => s.order !== primary.order);
    const hasRanged = list.some((u) => this._isRanged(u));
    const hasCavalry = list.some((u) => this._isMounted(u));
    const w = this.f.width;
    const customFormation = Boolean(primary && primary.active && this._isCustom(primary.formationId));
    // Widen and narrow work on preset formations, and pick the default preset for a group that has none yet.
    const canWiden = Boolean(!customFormation && (!primary || primary.width + w.step <= w.max + 1e-6));
    const canNarrow = Boolean(!customFormation && (!primary || primary.width - w.step >= w.min - 1e-6));
    const active = Boolean(primary && primary.active);
    const order = allBroken ? 'broken' : (active ? (mixed ? 'mixed' : primary.order) : null);
    const orderLabel = allBroken ? this.o.labels.broken : (active ? (mixed ? 'Mixed' : this._orderLabel(primary)) : this.o.labels.defend);
    const formationLabel = allBroken ? '—' : (active ? this._formationLabel(primary) : '—');
    const formationId = active && !allBroken && !this._isCustom(primary.formationId) ? primary.formationId : null;
    const fireMode = primary ? primary.fireMode : this.o.defaultFireMode;
    let statusText;
    if (allBroken) statusText = 'Broken — ignores orders until it rallies.';
    else if (!active) statusText = 'Defend · no formation yet. Pick a formation or give an order to take command.';
    else {
      statusText = mixed ? 'Orders: mixed' : `Order: ${this._orderLabel(primary)}`;
      statusText += ` · Formation: ${this._formationLabel(primary)}`;
      if (primary.braced) statusText += ' (braced)';
      else if (customFormation && primary.tempPoints && primary.tempPoints.length) statusText += ` (${primary.tempPoints.length} positions)`;
      if (hasRanged) statusText += ` · Ranged: ${this.o.fireModes[fireMode] || fireMode}`;
    }
    if (broken > 0 && !allBroken) statusText += ` · ${broken} broken ignore orders`;
    return {
      count: list.length,
      broken: allBroken,
      someBroken: broken > 0,
      order,
      orderLabel,
      formationId,
      formationLabel,
      customFormation,
      canWiden,
      canNarrow,
      braced: Boolean(active && primary.braced && !allBroken),
      fireMode,
      fireLabel: this.o.fireModes[fireMode] || '',
      hasRanged,
      hasCavalry,
      custom,
      statusText,
    };
  }

  // ---------------------------------------------------------------- save and load

  captureState(savedGroups = null) {
    const groups = [];
    for (const st of this.states.values()) {
      const g = this.morale.courage.groups.get(st.groupId);
      if (!g || g.side !== 'town') continue;
      groups.push({
        groupId: st.groupId,
        active: Boolean(st.active),
        order: st.order,
        prevOrder: st.prevOrder,
        fireMode: st.fireMode,
        formationId: st.formationId,
        tempName: st.tempName || '',
        tempPoints: st.tempPoints ? st.tempPoints.map((p) => ({ x: p.x, z: p.z })) : null,
        width: st.width,
        facing: st.facing,
        facingTarget: st.facingTarget,
        faceMode: st.faceMode,
        anchorX: st.anchor.x,
        anchorZ: st.anchor.z,
        dest: st.dest ? { x: st.dest.x, z: st.dest.z } : null,
        path: st.path ? st.path.map((p) => ({ x: p.x, z: p.z })) : null,
        pathIndex: st.pathIndex,
        moving: Boolean(st.moving),
        engageTargetId: st.engageTargetId ?? null,
        charge: st.charge ? {
          targetId: st.charge.targetId ?? null,
          point: st.charge.point ? { x: st.charge.point.x, z: st.charge.point.z } : null,
          elapsed: st.charge.elapsed || 0,
          stage: st.charge.stage === 'stage' ? 'stage' : 'run',
          pointMode: Boolean(st.charge.pointMode),
        } : null,
        surround: st.surround ? { targetId: st.surround.targetId, lastX: st.surround.lastX, lastZ: st.surround.lastZ } : null,
        memberOrder: st.memberOrder.slice(),
      });
    }
    return {
      nextCustomId: this.nextCustomId,
      custom: [...this.custom.values()].map((c) => ({ id: c.id, name: c.name, points: c.points.map((p) => ({ x: p.x, z: p.z })) })),
      savedGroups: savedGroups
        ? [...savedGroups.entries()]
          .filter(([n, ids]) => Number.isInteger(n) && n >= 1 && n <= 9 && Array.isArray(ids))
          .map(([number, unitIds]) => ({ number, unitIds: unitIds.slice() }))
        : [],
      groups,
    };
  }

  _resetUnitFields(units) {
    for (const u of units) {
      if (!u || u.team !== 'town' || !u.soldierType) continue;
      u.order = this.o.default;
      u.fireMode = this.o.defaultFireMode;
      u.formationId = null;
      u.formActive = false;
      u.formFacing = null;
      u.formHold = false;
      u.chasing = false;
      u.braced = false;
      u.orderSpeedMult = 1;
      u.formationSpeedMult = 1;
      u.chargeRun = 0;
      u.chargeImpact = false;
      u.formPath = null;
      u.formPathIndex = 0;
    }
  }

  // Restores saved custom formations, saved groups and group orders after the morale system loaded its groups.
  applyState(state, savedGroups = null) {
    this.states.clear();
    this.custom.clear();
    this.nextCustomId = 1;
    this.cancelPlace();
    this.editor = this._blankEditor();
    this._resetUnitFields(this.unitSystem.units);
    if (savedGroups) savedGroups.clear();
    if (!state || typeof state !== 'object') return;
    const fc = this.f.custom;
    const clean = state; // callers pass a validated section
    if (Number.isInteger(clean.nextCustomId) && clean.nextCustomId >= 1) this.nextCustomId = clean.nextCustomId;
    for (const c of clean.custom || []) {
      if (this.custom.size >= fc.maxSaved) break;
      const pts = this._normalizePoints(this._sanitizePoints(c.points, fc.maxSlots));
      if (pts.length === 0) continue;
      this.custom.set(c.id, { id: c.id, name: String(c.name || 'Custom').slice(0, fc.nameMaxLength), points: pts });
      const num = Number(String(c.id).replace(/[^0-9]/g, ''));
      if (Number.isFinite(num)) this.nextCustomId = Math.max(this.nextCustomId, num + 1);
    }
    if (savedGroups) {
      for (const sg of clean.savedGroups || []) {
        if (!sg || !Number.isInteger(sg.number) || sg.number < 1 || sg.number > 9 || !Array.isArray(sg.unitIds)) continue;
        const ids = sg.unitIds.filter((id) => Number.isInteger(id) && id >= 0).slice(0, 2000);
        if (ids.length > 0) savedGroups.set(sg.number, ids);
      }
    }
    const courage = this.morale.courage;
    for (const sg of clean.groups || []) {
      const group = courage.groups.get(sg.groupId);
      if (!group || group.side !== 'town') continue;
      const st = this._ensureState(group);
      st.active = Boolean(sg.active);
      st.order = ORDER_IDS.includes(sg.order) ? sg.order : this.o.default;
      st.prevOrder = ORDER_IDS.includes(sg.prevOrder) ? sg.prevOrder : st.order;
      st.fireMode = FIRE_MODES.includes(sg.fireMode) ? sg.fireMode : this.o.defaultFireMode;
      const fid = sg.formationId;
      if (fid === 'custom-temp') {
        st.tempPoints = this._normalizePoints(this._sanitizePoints(sg.tempPoints, fc.maxSlots));
        st.tempName = String(sg.tempName || 'Custom').slice(0, fc.nameMaxLength);
        st.formationId = st.tempPoints.length > 0 ? 'custom-temp' : this.f.default;
        if (st.formationId !== 'custom-temp') st.tempPoints = null;
      } else if (typeof fid === 'string' && this.custom.has(fid)) {
        st.formationId = fid;
        st.tempPoints = null;
      } else {
        st.formationId = this._isPreset(fid) ? fid : this.f.default;
        st.tempPoints = null;
      }
      st.width = finite(sg.width) ? clamp(sg.width, this.f.width.min, this.f.width.max) : 1;
      st.facing = finite(sg.facing) ? wrapAngle(sg.facing) : 0;
      st.facingTarget = finite(sg.facingTarget) ? wrapAngle(sg.facingTarget) : st.facing;
      st.faceMode = sg.faceMode === 'fixed' ? 'fixed' : 'path';
      if (finite(sg.anchorX) && finite(sg.anchorZ)) {
        st.anchor.x = sg.anchorX;
        st.anchor.z = sg.anchorZ;
        st.hasAnchor = true;
      }
      st.dest = sg.dest && finite(sg.dest.x) && finite(sg.dest.z) ? { x: sg.dest.x, z: sg.dest.z } : null;
      st.path = Array.isArray(sg.path) && sg.path.length
        ? sg.path.filter((p) => p && finite(p.x) && finite(p.z)).map((p) => ({ x: p.x, z: p.z })) : null;
      st.pathIndex = Number.isInteger(sg.pathIndex) ? clamp(sg.pathIndex, 0, st.path ? st.path.length : 0) : 0;
      st.moving = Boolean(sg.moving && st.path && st.path.length > 0 && st.pathIndex < st.path.length);
      st.engaged = false;
      st.engageTargetId = Number.isInteger(sg.engageTargetId) ? sg.engageTargetId : null;
      st.charge = null;
      if (sg.charge && (Number.isInteger(sg.charge.targetId) || (sg.charge.point && finite(sg.charge.point.x) && finite(sg.charge.point.z)))) {
        st.charge = {
          targetId: Number.isInteger(sg.charge.targetId) ? sg.charge.targetId : null,
          point: sg.charge.point && finite(sg.charge.point.x) && finite(sg.charge.point.z) ? { x: sg.charge.point.x, z: sg.charge.point.z } : null,
          elapsed: finite(sg.charge.elapsed) ? Math.max(0, sg.charge.elapsed) : 0,
          stage: sg.charge.stage === 'stage' ? 'stage' : 'run',
          pointMode: Boolean(sg.charge.pointMode),
        };
      }
      st.surround = sg.surround && Number.isInteger(sg.surround.targetId)
        ? { targetId: sg.surround.targetId, slots: new Map(), lastX: finite(sg.surround.lastX) ? sg.surround.lastX : st.anchor.x, lastZ: finite(sg.surround.lastZ) ? sg.surround.lastZ : st.anchor.z }
        : null;
      if (st.order === 'surround' && !st.surround) st.order = 'hold';
      if ((st.order === 'charge' || st.order === 'cavalryCharge') && !st.charge) st.order = 'hold';
      const fighters = this._activeMembers(group);
      st.memberOrder = Array.isArray(sg.memberOrder) ? sg.memberOrder.filter((id) => Number.isInteger(id)) : [];
      st.memberKey = '';
      st.braced = false;
      this._assignSlots(st, fighters, st.memberOrder);
      this._applyGroupFields(st, fighters);
      this._tickBraced(st, fighters);
      if (!st.active) this._resetUnitFields(fighters);
    }
  }

  // Fresh game: forget every custom formation, order and saved group.
  resetAll() {
    this.states.clear();
    this.custom.clear();
    this.nextCustomId = 1;
    this.cancelPlace();
    this.editor = this._blankEditor();
    this._resetUnitFields(this.unitSystem.units);
  }

  // ---------------------------------------------------------------- placement ghost

  _buildGhost() {
    const gCfg = this.f.ghost;
    const group = new THREE.Group();
    group.visible = false;
    const dotGeo = new THREE.CircleGeometry(1, 16);
    const dotMat = new THREE.MeshBasicMaterial({ color: gCfg.color, transparent: true, opacity: 0.92, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    const dots = new THREE.InstancedMesh(dotGeo, dotMat, gCfg.maxDots);
    dots.renderOrder = 1000;
    dots.frustumCulled = false;
    dots.count = 0;
    dots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(dots);
    const arrowMat = new THREE.MeshBasicMaterial({ color: gCfg.facingColor, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    const arrow = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 1.6), arrowMat);
    shaft.rotation.x = Math.PI / 2;
    shaft.position.set(0, 0, 1.5);
    shaft.renderOrder = 1001;
    arrow.add(shaft);
    const headShape = new THREE.Shape();
    headShape.moveTo(0, 2.7);
    headShape.lineTo(-0.6, 1.8);
    headShape.lineTo(0, 2.12);
    headShape.lineTo(0.6, 1.8);
    headShape.closePath();
    const headGeo = new THREE.ShapeGeometry(headShape);
    headGeo.rotateX(Math.PI / 2);
    const head = new THREE.Mesh(headGeo, arrowMat);
    head.renderOrder = 1001;
    arrow.add(head);
    group.add(arrow);
    this.scene.add(group);
    this.ghost = { group, dots, dotMat, arrow, arrowMat };
    this._ghostDummy = new THREE.Object3D();
  }

  _hideGhost() {
    if (this.ghost) this.ghost.group.visible = false;
  }

  _ghostY(x, z, lift) {
    const h = this.terrain.heightAt ? this.terrain.heightAt(x, z) : 0;
    return (Number.isFinite(h) ? h : 0) + lift;
  }

  _refreshGhost() {
    const ghost = this.ghost;
    const p = this.place;
    if (!ghost) return;
    if (!p) { this._hideGhost(); return; }
    const gCfg = this.f.ghost;
    let anchor = null;
    let facing = 0;
    let dots = null;
    let showArrow = true;
    let walkable = true;
    if (p.type === 'formation' || p.type === 'move') {
      anchor = p.hover ? p.hover.anchor : p.start;
      if (!anchor) { this._hideGhost(); return; }
      facing = p.facing;
      const n = Math.min(p.units.length, gCfg.maxDots);
      const offsets = this._offsetsForSpec(p.formationId, p.tempPoints, p.width, n);
      const s = Math.sin(facing);
      const c = Math.cos(facing);
      dots = offsets.map((off) => ({ x: anchor.x + off.x * c + off.z * s, z: anchor.z - off.x * s + off.z * c }));
      walkable = this.nav.isWalkableWorld(anchor.x, anchor.z);
    } else if (p.type === 'surround') {
      const h = p.hover || {};
      const target = h.target;
      const px = target ? target.x : (h.point ? h.point.x : null);
      if (px === null || px === undefined) { this._hideGhost(); return; }
      const pz = target ? target.z : h.point.z;
      anchor = { x: px, z: pz };
      showArrow = false;
      const n = Math.min(p.units.length, gCfg.maxDots);
      const radius = this._surroundRadius(p.units, target);
      const arr = [];
      for (let i = 0; i < n; i++) {
        const a = (i / Math.max(1, n)) * TWO_PI;
        arr.push({ x: px + Math.cos(a) * radius, z: pz + Math.sin(a) * radius });
      }
      dots = arr;
    } else {
      // Charge and cavalry charge: mark the target and the direction of the charge.
      const h = p.hover || {};
      const target = h.target;
      const point = h.point;
      const px = target ? target.x : (point ? point.x : null);
      if (px === null || px === undefined) { this._hideGhost(); return; }
      const pz = target ? target.z : point.z;
      const c = this._centroid(p.units.filter((u) => !u.dead));
      anchor = { x: px, z: pz };
      facing = Math.atan2(px - c.x, pz - c.z);
      if (p.type === 'cavalryCharge') {
        // Show where the riders will line up for the run-up, behind the target.
        const cav = this.o.cavalryCharge;
        const back = cav.runUpDistance + cav.stageMargin;
        let ax = px - Math.sin(facing) * back;
        let az = pz - Math.cos(facing) * back;
        if (!this.nav.isWalkableWorld(ax, az)) { ax = px; az = pz; }
        const n = Math.min(p.units.length, gCfg.maxDots);
        const offsets = this._offsetsForSpec(p.formationId, p.tempPoints, p.width, n);
        const s = Math.sin(facing);
        const cc = Math.cos(facing);
        dots = offsets.map((off) => ({ x: ax + off.x * cc + off.z * s, z: az - off.x * s + off.z * cc }));
      }
    }
    const dummy = this._ghostDummy;
    const list = dots || [];
    const n = Math.min(list.length, gCfg.maxDots);
    for (let i = 0; i < n; i++) {
      const d = list[i];
      dummy.position.set(d.x, this._ghostY(d.x, d.z, 0.14), d.z);
      dummy.rotation.set(-Math.PI / 2, 0, 0);
      dummy.scale.set(gCfg.dotInnerRadius, gCfg.dotInnerRadius, 1);
      dummy.updateMatrix();
      ghost.dots.setMatrixAt(i, dummy.matrix);
    }
    ghost.dots.count = n;
    ghost.dots.instanceMatrix.needsUpdate = true;
    ghost.dotMat.color.setHex(walkable ? gCfg.color : gCfg.blockedColor);
    if (anchor) {
      ghost.arrow.position.set(anchor.x, this._ghostY(anchor.x, anchor.z, 0.16), anchor.z);
      ghost.arrow.rotation.y = facing;
    }
    ghost.arrow.visible = showArrow;
    ghost.group.visible = true;
  }

  // ---------------------------------------------------------------- placing and picking with the mouse

  isPlacing() {
    return Boolean(this.place);
  }

  cancelPlace() {
    if (!this.place) return;
    this.place = null;
    this._hideGhost();
    this.cb.onPlacingChange?.(false);
  }

  _defaultFacing(p, hit) {
    if (p.type === 'formation') return p.facing0;
    const c = this._centroid(p.units.filter((u) => !u.dead));
    const dx = hit.x - c.x;
    const dz = hit.z - c.z;
    return Math.hypot(dx, dz) > 0.6 ? Math.atan2(dx, dz) : p.facing0;
  }

  _beginPlacement(type, units, extra = {}) {
    const prep = this._prepare(units);
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const { st, units: list } = prep;
    this.cancelPlace();
    const facing0 = finite(extra.facing0) ? extra.facing0 : st.facing;
    this.place = {
      type,
      units: list,
      order: extra.order || (st.order === 'attackMove' || st.order === 'move' ? st.order : 'move'),
      formationId: st.formationId,
      tempPoints: st.tempPoints,
      tempName: st.tempName,
      width: st.width,
      facing0,
      start: null,
      hover: null,
      facing: facing0,
      dragFacing: null,
      dragging: false,
      pressed: false,
    };
    this.cb.onPlacingChange?.(true);
    return { ok: true, placing: true };
  }

  // Left-click, drag, release placement for the current formation of the selected soldiers.
  placeSelected() {
    const prep = this._prepare(this._selectedSoldiers());
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const res = this._beginPlacement('formation', prep.units, { facing0: prep.st.facing });
    if (res.ok) this._notify('Click the map to place the formation, then drag to set which way it faces. Right-click or Esc cancels.', 'info');
    return res;
  }

  // Left-click, drag, release move for the Move and Attack-move buttons.
  beginMovePlacement(order) {
    const prep = this._prepare(this._selectedSoldiers());
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const res = this._beginPlacement('move', prep.units, { order: order === 'attackMove' ? 'attackMove' : 'move' });
    if (res.ok) this._notify(`${order === 'attackMove' ? 'Attack-move' : 'Move'}: click the map, then drag to set which way they face. Right-click or Esc cancels.`, 'info');
    return res;
  }

  _beginPick(kind, units) {
    this.cancelPlace();
    this.place = { type: kind, units: units.slice(), start: null, hover: null, facing: 0, dragFacing: null, dragging: false, pressed: false };
    this.cb.onPlacingChange?.(true);
  }

  _hoverPick(clientX, clientY, kind) {
    const enemy = this.cb.pickEnemyAt?.(clientX, clientY) || null;
    const hit = this.cb.pickGroundAt?.(clientX, clientY);
    const point = hit ? { x: hit.x, z: hit.z } : null;
    let target = enemy && !enemy.dead && !enemy.wounded && !enemy.routing ? enemy : null;
    if (!target && point) {
      const radius = kind === 'surround' ? this.o.surround.pickRadius : this.o.charge.seekRadius;
      target = this._nearestRoman(point.x, point.z, radius, kind === 'surround');
    }
    return { target, point, enemy };
  }

  pointerDown(clientX, clientY) {
    const p = this.place;
    if (!p || !this.cb.pickGroundAt) return false;
    if (p.type === 'surround' || p.type === 'charge' || p.type === 'cavalryCharge') {
      p.pressed = true;
      p.hover = this._hoverPick(clientX, clientY, p.type);
      this._refreshGhost();
      return true;
    }
    const hit = this.cb.pickGroundAt(clientX, clientY);
    if (!hit) return false;
    p.start = { x: hit.x, z: hit.z };
    p.hover = { anchor: { x: hit.x, z: hit.z } };
    p.facing = this._defaultFacing(p, hit);
    p.dragFacing = null;
    p.dragging = true;
    this._refreshGhost();
    return true;
  }

  pointerMove(clientX, clientY) {
    const p = this.place;
    if (!p || !this.cb.pickGroundAt) return false;
    if (p.type === 'surround' || p.type === 'charge' || p.type === 'cavalryCharge') {
      p.hover = this._hoverPick(clientX, clientY, p.type);
      this._refreshGhost();
      return true;
    }
    const hit = this.cb.pickGroundAt(clientX, clientY);
    if (p.dragging && p.start && hit) {
      // Dragging sets which way the formation faces; the anchor stays where the drag started.
      const dx = hit.x - p.start.x;
      const dz = hit.z - p.start.z;
      if (Math.hypot(dx, dz) >= this.f.placeDragThreshold) {
        p.dragFacing = Math.atan2(dx, dz);
        p.facing = p.dragFacing;
      } else {
        p.dragFacing = null;
        p.facing = this._defaultFacing(p, p.start);
      }
      p.hover = { anchor: { x: p.start.x, z: p.start.z } };
    } else if (hit) {
      p.hover = { anchor: { x: hit.x, z: hit.z } };
      p.facing = this._defaultFacing(p, hit);
    }
    this._refreshGhost();
    return true;
  }

  pointerUp(clientX, clientY) {
    const p = this.place;
    if (!p) return false;
    if (p.type === 'surround' || p.type === 'charge' || p.type === 'cavalryCharge') {
      if (!p.pressed) return true;
      p.pressed = false;
      const h = this._hoverPick(clientX, clientY, p.type);
      return this._finishPick(p, h);
    }
    if (!p.dragging) return true;
    p.dragging = false;
    const { start, dragFacing, type, units, order } = p;
    const facing = dragFacing === null ? this._defaultFacing(p, start || { x: 0, z: 0 }) : dragFacing;
    this.cancelPlace();
    if (!start) return true;
    if (type === 'formation') return this._commitFormationPlace(units, start, facing);
    return this._commitMovement(units, order, start, dragFacing);
  }

  _finishPick(p, h) {
    if (p.type === 'surround') {
      if (!h.target) {
        this._notify('Surround: click a Roman or a spot near Roman troops.', 'info');
        this._refreshGhost();
        return false;
      }
      const targetId = h.target.id;
      this.cancelPlace();
      return Boolean(this.orderUnits(p.units, 'surround', { targetId }).ok);
    }
    const cavalry = p.type === 'cavalryCharge';
    if (!h.target && !h.point) {
      this._notify('Charge: click a Roman or a spot on the map.', 'info');
      return false;
    }
    const opts = h.target ? { targetId: h.target.id } : { point: { x: h.point.x, z: h.point.z } };
    this.cancelPlace();
    return Boolean(this.orderUnits(p.units, cavalry ? 'cavalryCharge' : 'charge', opts).ok);
  }

  _commitMovement(units, order, anchor, dragFacing) {
    const prep = this._prepare(units);
    if (!prep.ok) { this._notify(prep.message); return false; }
    const opts = { order: order === 'attackMove' ? 'attackMove' : 'move', faceMode: dragFacing !== null ? 'fixed' : 'path' };
    if (dragFacing !== null) opts.facing = dragFacing;
    const res = this._placeGoal(prep.st, prep.group, prep.units, anchor.x, anchor.z, opts);
    if (!res.ok) { this._notify(res.message); return false; }
    return true;
  }

  // Places the current formation on a new spot (still keeping their formation, not a march).
  _commitFormationPlace(units, anchor, facing) {
    const prep = this._prepare(units);
    if (!prep.ok) { this._notify(prep.message); return false; }
    const { group, st, units: list } = prep;
    const spot = this.nav.isWalkableWorld(anchor.x, anchor.z) ? anchor : this._nearestWalkable(anchor.x, anchor.z, 6, 0.5);
    if (!spot) { this._notify('No way to place the formation there.'); return false; }
    st.active = true;
    st.surround = null;
    st.charge = null;
    st.engageTargetId = null;
    if (!(st.order === 'move' || st.order === 'attackMove' || st.order === 'hold')) st.order = 'hold';
    st.moving = false;
    st.path = null;
    st.pathIndex = 0;
    st.dest = null;
    st.engaged = false;
    st.anchor.x = spot.x;
    st.anchor.z = spot.z;
    st.hasAnchor = true;
    st.facing = wrapAngle(facing);
    st.facingTarget = st.facing;
    st.faceMode = 'fixed';
    this._clearMemberCombat(list);
    this._assignSlots(st, list, st.memberOrder);
    this._applyGroupFields(st, list);
    this._tickBraced(st, list);
    this._notify(`${list.length} ${list.length === 1 ? 'soldier takes' : 'soldiers take'} up position.`, 'info');
    this.cb.onSelectionChanged?.();
    return true;
  }

  // ---------------------------------------------------------------- custom formation editor

  isEditorOpen() {
    return Boolean(this.editor && this.editor.open);
  }

  // Public view of the editor state for the UI (see _editorData).
  editorData(message = '') {
    return this._editorData(message);
  }

  _normalizePoints(points) {
    const n = points.length;
    if (n === 0) return [];
    let cx = 0;
    let cz = 0;
    for (const p of points) { cx += p.x; cz += p.z; }
    cx /= n;
    cz /= n;
    return points.map((p) => ({ x: Math.round((p.x - cx) * 1000) / 1000, z: Math.round((p.z - cz) * 1000) / 1000 }));
  }

  _sanitizePoints(points, max) {
    const out = [];
    const ext = this.f.custom.maxExtent;
    for (const p of (Array.isArray(points) ? points : []).slice(0, max)) {
      if (!p || !finite(p.x) || !finite(p.z)) continue;
      out.push({ x: clamp(p.x, -ext, ext), z: clamp(p.z, -ext, ext) });
    }
    return out;
  }

  _editorData(message = '') {
    const ed = this.editor;
    const count = ed.points.length;
    const selected = this._selectedSoldiers().filter((u) => !this.morale.courage.isBroken(u)).length;
    return {
      open: ed.open,
      points: ed.points.map((p) => ({ x: p.x, z: p.z })),
      name: ed.name,
      saved: this.customList(),
      selectedId: ed.selectedId,
      dirty: ed.dirty,
      maxSlots: this.f.custom.maxSlots,
      extent: this.f.custom.maxExtent,
      gridStep: this.f.custom.gridStep,
      minDistance: this.f.custom.minTokenDistance,
      nameMaxLength: this.f.custom.nameMaxLength,
      message: message || ed.message || '',
      countText: `${count} ${count === 1 ? 'soldier' : 'soldiers'} on the board${selected > 0 ? ` · ${selected} selected` : ' · no soldiers selected'}${selected > 0 && count > selected ? ' · extra soldiers repeat the pattern behind' : ''}`,
    };
  }

  openEditor() {
    const units = this._selectedSoldiers().filter((u) => !u.dead && !u.wounded && !u.inTraining && !u.returningToWork && !this.morale.courage.isBroken(u));
    const fc = this.f.custom;
    const count = units.length > 0 ? Math.min(units.length, fc.maxSlots) : Math.min(fc.defaultCount, fc.maxSlots);
    let baseId = this.f.default;
    let width = 1;
    let facing = 0;
    let points = null;
    let name = '';
    let selectedId = null;
    const g = units.length > 0 ? this.morale.courage.groupOf(units[0]) : null;
    const st = g ? this.states.get(g.id) : null;
    if (st && st.active) {
      baseId = st.formationId;
      width = st.width;
      facing = st.facing;
      if (baseId === 'custom-temp') {
        points = customOffsets(this.settings, st.tempPoints || [], count);
        name = st.tempName || '';
      } else if (this.custom.has(baseId)) {
        const c = this.custom.get(baseId);
        points = customOffsets(this.settings, c.points, count);
        name = c.name;
        selectedId = c.id;
      }
    }
    if (!points) points = presetOffsets(this.settings, this._presetOr(baseId), count, width);
    if (points.length === 0) points = presetOffsets(this.settings, this.f.default, Math.min(fc.defaultCount, fc.maxSlots), 1);
    this.cancelPlace();
    this.editor = {
      open: true,
      points: points.slice(0, fc.maxSlots).map((p) => ({ x: p.x, z: p.z })),
      name,
      selectedId,
      dirty: false,
      message: '',
      baseId,
      baseWidth: width,
      baseFacing: facing,
    };
    return { ok: true };
  }

  closeEditor() {
    if (!this.editor) return;
    this.editor.open = false;
    this.editor.message = '';
  }

  editorDraft(points, name) {
    if (!this.isEditorOpen()) return;
    if (Array.isArray(points)) this.editor.points = this._sanitizePoints(points, this.f.custom.maxSlots);
    if (typeof name === 'string') this.editor.name = name.slice(0, this.f.custom.nameMaxLength);
    this.editor.dirty = true;
    if (this.editor.message) this.editor.message = '';
  }

  editorName(name) {
    if (!this.isEditorOpen()) return;
    this.editor.name = String(name || '').slice(0, this.f.custom.nameMaxLength);
  }

  editorSave(name, points) {
    const fc = this.f.custom;
    const nm = String(name || (this.editor ? this.editor.name : '') || '').trim();
    if (!nm) return { ok: false, message: 'Give the formation a name first.' };
    if (nm.length > fc.nameMaxLength) return { ok: false, message: `Names can be up to ${fc.nameMaxLength} characters.` };
    const pts = this._normalizePoints(this._sanitizePoints(points || this.editor.points, fc.maxSlots));
    if (pts.length === 0) return { ok: false, message: 'The formation needs at least one soldier.' };
    let entry = [...this.custom.values()].find((c) => c.name.toLowerCase() === nm.toLowerCase()) || null;
    if (entry) {
      entry.name = nm;
      entry.points = pts;
    } else {
      if (this.custom.size >= fc.maxSaved) return { ok: false, message: `You can save up to ${fc.maxSaved} formations. Delete one first.` };
      const id = `custom-${this.nextCustomId++}`;
      entry = { id, name: nm, points: pts };
      this.custom.set(id, entry);
    }
    if (this.editor) {
      this.editor.points = pts.map((p) => ({ x: p.x, z: p.z }));
      this.editor.name = entry.name;
      this.editor.selectedId = entry.id;
      this.editor.dirty = false;
      this.editor.message = `Saved "${entry.name}".`;
    }
    this.cb.onSelectionChanged?.();
    return { ok: true, id: entry.id, name: entry.name, message: `Saved "${entry.name}".` };
  }

  editorLoad(id) {
    const c = this.custom.get(id);
    if (!c) return this._editorData('That formation is no longer saved.');
    this.editor.points = c.points.map((p) => ({ x: p.x, z: p.z }));
    this.editor.name = c.name;
    this.editor.selectedId = c.id;
    this.editor.dirty = false;
    this.editor.message = `Loaded "${c.name}".`;
    return this._editorData();
  }

  editorDelete(id) {
    const c = this.custom.get(id);
    if (!c) return this._editorData('');
    this.custom.delete(id);
    // Groups already using it keep their layout as a one-off custom formation.
    for (const st of this.states.values()) {
      if (st.formationId === id) {
        st.formationId = 'custom-temp';
        st.tempPoints = c.points.map((p) => ({ x: p.x, z: p.z }));
        st.tempName = c.name;
      }
    }
    if (this.editor && this.editor.selectedId === id) {
      this.editor.selectedId = null;
      if (this.editor.points.length !== c.points.length) {
        // keep the board, only the link is gone
      }
    }
    if (this.editor) {
      this.editor.dirty = true;
      this.editor.message = `Deleted "${c.name}".`;
    }
    this.cb.onSelectionChanged?.();
    return this._editorData();
  }

  editorReset() {
    const ed = this.editor;
    if (!ed) return null;
    let points;
    if (ed.selectedId && this.custom.has(ed.selectedId)) {
      points = this.custom.get(ed.selectedId).points.map((p) => ({ x: p.x, z: p.z }));
    } else {
      const n = Math.max(1, ed.points.length || this.f.custom.defaultCount);
      points = presetOffsets(this.settings, this._presetOr(ed.baseId), n, ed.baseWidth || 1);
    }
    ed.points = points;
    ed.dirty = false;
    ed.message = 'Reset the board.';
    return this._editorData();
  }

  // Takes the board as it stands and puts the selected soldiers into it (without saving it).
  editorApply(name, points) {
    const units = this._selectedSoldiers();
    const usable = units.filter((u) => !u.dead && !u.wounded && !u.inTraining && !u.returningToWork && !this.morale.courage.isBroken(u));
    if (usable.length === 0) return { ok: false, message: 'Select soldiers first, then apply the formation.' };
    const pts = this._normalizePoints(this._sanitizePoints(points || this.editor.points, this.f.custom.maxSlots));
    if (pts.length === 0) return { ok: false, message: 'The formation needs at least one soldier.' };
    const nm = String(name || (this.editor ? this.editor.name : '') || '').trim().slice(0, this.f.custom.nameMaxLength);
    let useId = 'custom-temp';
    let label = nm || 'Custom';
    for (const c of this.custom.values()) {
      if (c.points.length === pts.length && c.points.every((p, i) => Math.abs(p.x - pts[i].x) < 1e-6 && Math.abs(p.z - pts[i].z) < 1e-6)) {
        useId = c.id;
        label = c.name;
        break;
      }
    }
    const group = this.morale.courage.formTownGroup(usable);
    if (!group) return { ok: false, message: 'Select soldiers first, then apply the formation.' };
    const st = this._ensureState(group);
    if (useId === 'custom-temp') {
      st.tempPoints = pts;
      st.tempName = label;
    }
    this._applyFormation(st, group, usable, useId, { tempPoints: pts, tempName: label });
    this._notify(`${usable.length} ${usable.length === 1 ? 'soldier forms' : 'soldiers form'} up in "${label}".`, 'info');
    if (this.editor) {
      this.editor.dirty = false;
      this.editor.selectedId = useId === 'custom-temp' ? null : useId;
      this.editor.name = label;
    }
    return { ok: true, formationId: useId, name: label };
  }

  // Bottom bar custom formation button: form the selected soldiers up in a saved formation.
  useCustomSelected(id) {
    const c = this.custom.get(id);
    if (!c) { this._notify('That formation is no longer saved.', 'info'); return { ok: false }; }
    const prep = this._prepare(this._selectedSoldiers());
    if (!prep.ok) { this._notify(prep.message); return prep; }
    const res = this._applyFormation(prep.st, prep.group, prep.units, c.id, { tempPoints: c.points.map((p) => ({ x: p.x, z: p.z })), tempName: c.name });
    this._notify(`${prep.units.length} ${prep.units.length === 1 ? 'soldier forms' : 'soldiers form'} up in "${c.name}".`, 'info');
    return res;
  }
}

