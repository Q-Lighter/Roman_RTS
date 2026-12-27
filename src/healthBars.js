import * as THREE from '../vendor/three.module.min.js';
import { modelTopHeight } from './buildings.js';

// One instanced bar mesh pair for damaged units and buildings. Cheap even with 300 units.
export class HealthBars {
  constructor(scene, settings) {
    this.settings = settings;
    this.cfg = settings.combat.healthBar;
    const cap = this.cfg.capacity;

    const backgroundMaterial = new THREE.MeshBasicMaterial({
      color: this.cfg.background,
      transparent: true,
      opacity: 0.78,
      depthTest: false,
      depthWrite: false,
    });
    const fillMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });

    this.background = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), backgroundMaterial, cap);
    this.fill = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), fillMaterial, cap);
    for (const mesh of [this.background, this.fill]) {
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
    }
    this.background.renderOrder = 40;
    this.fill.renderOrder = 41;
    this._color = new THREE.Color();
    this.fill.setColorAt(0, this._color.setHex(this.cfg.goodColor));
    this.fill.instanceColor.needsUpdate = true;

    this._matrix = new THREE.Matrix4();
    this._position = new THREE.Vector3();
    this._scale = new THREE.Vector3();
    this._entries = [];
  }

  _addEntry(entry) {
    if (this._entries.length < this.cfg.capacity) this._entries.push(entry);
  }

  update(camera, units, buildings, terrain) {
    const cfg = this.cfg;
    const settings = this.settings;
    const entries = this._entries;
    entries.length = 0;
    const quat = camera.quaternion;

    const pushBar = (x, y, z, width, ratio, color) => {
      this._addEntry({ x, y, z, width, ratio, color });
    };

    for (const unit of units) {
      if (unit.dead) continue;
      if (unit.hiddenByFog || (unit.group && !unit.group.visible)) continue;
      if (!(unit.health < unit.maxHealth - 0.01 || unit.wounded)) continue;
      const look = unit.isKing
        ? settings.units.look.king
        : unit.isRomanScout ? settings.units.look.romanScout
          : unit.isScout ? settings.units.look.scout
            : unit.isRoman ? settings.units.look.roman : settings.units.look.person;
      const topY = terrain.heightAt(unit.x, unit.z) + look.headY * look.scale + cfg.unitOffsetY;
      const width = unit.isKing ? cfg.kingWidth : cfg.unitWidth;
      const ratio = Math.max(0, Math.min(1, unit.health / unit.maxHealth));
      const color = ratio > 0.55 ? cfg.goodColor : ratio > 0.28 ? cfg.warnColor : cfg.lowColor;
      pushBar(unit.x, topY, unit.z, width, ratio, color);
    }

    const defs = settings.buildings.types;
    for (const building of buildings) {
      if (building.group && !building.group.visible) continue;
      if (!building.maxHealth || building.health >= building.maxHealth - 0.01) continue;
      const def = defs[building.type];
      if (!def) continue;
      const scaleY = building.model ? building.model.scale.y : 1;
      const topY = building.group.position.y + modelTopHeight(def) * scaleY + cfg.buildingOffsetY;
      const width = Math.max(cfg.minBuildingWidth, Math.min(cfg.maxBuildingWidth, building.width * 0.72));
      const ratio = Math.max(0, Math.min(1, building.health / building.maxHealth));
      const color = ratio > 0.55 ? cfg.goodColor : ratio > 0.28 ? cfg.warnColor : cfg.lowColor;
      pushBar(building.x, topY, building.z, width, ratio, color);
    }

    const count = Math.min(entries.length, cfg.capacity);
    const bg = this.background;
    const fill = this.fill;
    for (let i = 0; i < count; i++) {
      const e = entries[i];
      this._position.set(e.x, e.y, e.z);
      this._scale.set(e.width + cfg.gap * 2, cfg.height + cfg.gap * 2, 1);
      this._matrix.compose(this._position, quat, this._scale);
      bg.setMatrixAt(i, this._matrix);
      this._scale.set(e.width * e.ratio, cfg.height, 1);
      this._matrix.compose(this._position, quat, this._scale);
      fill.setMatrixAt(i, this._matrix);
      fill.setColorAt(i, this._color.setHex(e.color));
    }
    bg.count = count;
    fill.count = count;
    bg.instanceMatrix.needsUpdate = true;
    fill.instanceMatrix.needsUpdate = true;
    if (fill.instanceColor) fill.instanceColor.needsUpdate = true;
  }
}
