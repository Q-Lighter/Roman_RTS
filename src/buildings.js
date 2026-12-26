import * as THREE from '../vendor/three.module.min.js';

function createPyramidGeometry(width, depth, height) {
  const w = width / 2;
  const d = depth / 2;
  // Base corners, then apex. At = [x, baseY, z].
  const a = [-w, 0, -d];
  const b = [w, 0, -d];
  const c = [w, 0, d];
  const e = [-w, 0, d];
  const apex = [0, height, 0];
  const vertices = [
    ...a, ...apex, ...b,
    ...b, ...apex, ...c,
    ...c, ...apex, ...e,
    ...e, ...apex, ...a,
  ];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function createPartGeometry(part) {
  if (part.type === 'pyramid') return createPyramidGeometry(part.width, part.depth, part.height);
  return new THREE.BoxGeometry(part.size[0], part.size[1], part.size[2]);
}

function partPosition(part) {
  const base = part.at;
  if (part.type === 'pyramid') {
    return [base[0], base[1] + part.height / 2, base[2]];
  }
  return [base[0], base[1] + part.size[1] / 2, base[2]];
}

function buildBuildingGroup(typeId, settings, materials, includeFoundation) {
  const b = settings.buildings;
  const def = b.types[typeId];
  const group = new THREE.Group();
  group.name = `building-${typeId}`;

  if (includeFoundation) {
    const inset = b.foundationInset;
    const foundation = new THREE.Mesh(
      new THREE.BoxGeometry(def.width - inset * 2, b.foundationDepth, def.depth - inset * 2),
      materials.forColor(b.foundationColor),
    );
    foundation.position.y = -b.foundationDepth / 2 + 0.02;
    foundation.castShadow = true;
    foundation.receiveShadow = true;
    group.add(foundation);
  }

  const threshold = b.placement.lineThresholdDeg;
  for (const part of def.parts) {
    const geometry = createPartGeometry(part);
    const mesh = new THREE.Mesh(geometry, materials.forColor(part.color));
    const [px, py, pz] = partPosition(part);
    mesh.position.set(px, py, pz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (materials.addEdges) {
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry, threshold),
        materials.edgeMaterial,
      );
      edges.renderOrder = 6;
      mesh.add(edges);
    }
    if (materials.renderOrder !== undefined) mesh.renderOrder = materials.renderOrder;
    group.add(mesh);
  }

  return group;
}

export function createPlacedBuilding(typeId, x, z, baseY, settings) {
  const def = settings.buildings.types[typeId];
  const materials = {
    forColor: (color) =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.95, metalness: 0 }),
  };
  const group = buildBuildingGroup(typeId, settings, materials, true);
  group.position.set(x, baseY, z);

  return {
    type: typeId,
    label: def.label,
    x,
    z,
    width: def.width,
    depth: def.depth,
    baseY,
    group,
  };
}

export function footprintMinHeight(terrain, x, z, width, depth, samples) {
  let minHeight = Infinity;
  for (let j = 0; j < samples; j++) {
    const v = samples === 1 ? 0 : j / (samples - 1) - 0.5;
    for (let i = 0; i < samples; i++) {
      const u = samples === 1 ? 0 : i / (samples - 1) - 0.5;
      minHeight = Math.min(minHeight, terrain.heightAt(x + u * width, z + v * depth));
    }
  }
  return minHeight;
}

export function footprintMaxSlope(terrain, x, z, width, depth, samples) {
  let maxSlope = 0;
  for (let j = 0; j < samples; j++) {
    const v = samples === 1 ? 0 : j / (samples - 1) - 0.5;
    for (let i = 0; i < samples; i++) {
      const u = samples === 1 ? 0 : i / (samples - 1) - 0.5;
      maxSlope = Math.max(maxSlope, terrain.slopeAt(x + u * width, z + v * depth));
    }
  }
  return maxSlope;
}

// Checks the map edge, steep ground, building overlaps and the one-hall rule.
export function validatePlacement({ terrain, buildings, typeId, x, z, settings }) {
  const def = settings.buildings.types[typeId];
  const placement = settings.buildings.placement;
  if (!def) return { ok: false, reason: 'Unknown building.' };

  if (def.unique && buildings.some((building) => building.type === typeId)) {
    return { ok: false, reason: `Only one ${def.label.toLowerCase()} is allowed.` };
  }

  const halfW = def.width / 2;
  const halfD = def.depth / 2;
  const pad = placement.mapEdgePad;
  if (
    !terrain.inBounds(x - halfW, z - halfD, pad) ||
    !terrain.inBounds(x + halfW, z + halfD, pad)
  ) {
    return { ok: false, reason: 'Outside the map.' };
  }

  const samples = placement.footprintSamples;
  const maxSlope = footprintMaxSlope(terrain, x, z, def.width, def.depth, samples);
  const baseY = footprintMinHeight(terrain, x, z, def.width, def.depth, samples) - placement.foundationSink;

  if (maxSlope > def.maxSlope) {
    return { ok: false, reason: 'Too steep for a building.', baseY, maxSlope, x, z };
  }

  for (const other of buildings) {
    const gap = placement.gap;
    const overlapsX = Math.abs(x - other.x) < (def.width + other.width) / 2 + gap;
    const overlapsZ = Math.abs(z - other.z) < (def.depth + other.depth) / 2 + gap;
    if (overlapsX && overlapsZ) {
      return { ok: false, reason: `Overlaps the ${other.label.toLowerCase()}.`, baseY, maxSlope, x, z };
    }
  }

  return { ok: true, baseY, maxSlope, x, z };
}

// Transparent coloured ghost of the building plus a footprint that follows the ground.
export class BuildingPreview {
  constructor(scene, terrain, settings) {
    this.scene = scene;
    this.terrain = terrain;
    this.settings = settings;
    this.placement = settings.buildings.placement;
    this.type = null;
    this.def = null;

    this.root = new THREE.Group();
    this.root.name = 'placement-preview';
    this.root.visible = false;
    scene.add(this.root);

    const p = this.placement;
    this.ghostMaterial = new THREE.MeshStandardMaterial({
      color: p.validColor,
      roughness: 0.9,
      metalness: 0,
      transparent: true,
      opacity: p.ghostOpacity,
      depthWrite: false,
      flatShading: true,
    });
    this.edgeMaterial = new THREE.LineBasicMaterial({
      color: p.validColor,
      transparent: true,
      opacity: p.outlineOpacity,
    });
    this.fillMaterial = new THREE.MeshBasicMaterial({
      color: p.validColor,
      transparent: true,
      opacity: p.fillOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.outlineMaterial = new THREE.LineBasicMaterial({
      color: p.validColor,
      transparent: true,
      opacity: p.outlineOpacity,
    });

    this.ghost = new THREE.Group();
    this.root.add(this.ghost);
    this._createFootprintMeshes();
  }

  _createFootprintMeshes() {
    const n = this.placement.previewSegments;

    this._fillUV = [];
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        this._fillUV.push(i / n - 0.5, j / n - 0.5);
      }
    }
    const fillIndices = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        const b = a + 1;
        const c = a + (n + 1);
        const d = c + 1;
        fillIndices.push(a, c, b, b, c, d);
      }
    }
    this.fillGeometry = new THREE.BufferGeometry();
    this.fillGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array((n + 1) * (n + 1) * 3), 3),
    );
    this.fillGeometry.setIndex(fillIndices);
    this.fillMesh = new THREE.Mesh(this.fillGeometry, this.fillMaterial);
    this.fillMesh.frustumCulled = false;
    this.fillMesh.renderOrder = 3;
    this.root.add(this.fillMesh);

    this._outlineUV = [];
    const addSide = (u1, v1, u2, v2) => {
      for (let k = 0; k < n; k++) {
        const t0 = k / n;
        const t1 = (k + 1) / n;
        this._outlineUV.push(
          u1 + (u2 - u1) * t0, v1 + (v2 - v1) * t0,
          u1 + (u2 - u1) * t1, v1 + (v2 - v1) * t1,
        );
      }
    };
    addSide(-0.5, -0.5, 0.5, -0.5);
    addSide(0.5, -0.5, 0.5, 0.5);
    addSide(0.5, 0.5, -0.5, 0.5);
    addSide(-0.5, 0.5, -0.5, -0.5);

    this.outlineGeometry = new THREE.BufferGeometry();
    this.outlineGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(this._outlineUV.length * 3), 3),
    );
    this.outline = new THREE.LineSegments(this.outlineGeometry, this.outlineMaterial);
    this.outline.frustumCulled = false;
    this.outline.renderOrder = 4;
    this.root.add(this.outline);
  }

  setType(typeId) {
    if (this.type === typeId) return;
    this._clearGhost();
    this.type = typeId;
    this.def = this.settings.buildings.types[typeId];

    const materials = {
      forColor: () => this.ghostMaterial,
      addEdges: true,
      edgeMaterial: this.edgeMaterial,
      renderOrder: 5,
    };
    const group = buildBuildingGroup(typeId, this.settings, materials, false);
    this.ghost.add(group);
    this.root.visible = false;
  }

  _clearGhost() {
    for (const child of this.ghost.children) {
      child.traverse((object) => {
        if (object.isMesh && object.geometry) object.geometry.dispose();
        if (object.isLineSegments && object.geometry) object.geometry.dispose();
      });
    }
    this.ghost.clear();
  }

  hide() {
    this.root.visible = false;
  }

  // Places the preview at a ground point. Returns the placement check result.
  update(x, z, buildings) {
    const result = validatePlacement({
      terrain: this.terrain,
      buildings,
      typeId: this.type,
      x,
      z,
      settings: this.settings,
    });

    const color = result.ok ? this.placement.validColor : this.placement.invalidColor;
    this.ghostMaterial.color.setHex(color);
    this.edgeMaterial.color.setHex(color);
    this.fillMaterial.color.setHex(color);
    this.outlineMaterial.color.setHex(color);

    const width = this.def.width;
    const depth = this.def.depth;
    this._updateFootprint(x, z, width, depth);

    const baseY = result.baseY ?? this.terrain.heightAt(x, z) - this.placement.foundationSink;
    this.ghost.position.set(x, baseY, z);
    this.root.visible = true;
    return result;
  }

  _updateFootprint(x, z, width, depth) {
    const fill = this.fillGeometry.attributes.position.array;
    const fillOffset = this.placement.fillOffset;
    for (let i = 0; i < this._fillUV.length; i += 2) {
      const wx = x + this._fillUV[i] * width;
      const wz = z + this._fillUV[i + 1] * depth;
      const base = (i / 2) * 3;
      fill[base] = wx;
      fill[base + 1] = this.terrain.heightAt(wx, wz) + fillOffset;
      fill[base + 2] = wz;
    }
    this.fillGeometry.attributes.position.needsUpdate = true;

    const outline = this.outlineGeometry.attributes.position.array;
    const outlineOffset = this.placement.outlineOffset;
    for (let i = 0; i < this._outlineUV.length; i += 2) {
      const wx = x + this._outlineUV[i] * width;
      const wz = z + this._outlineUV[i + 1] * depth;
      const base = (i / 2) * 3;
      outline[base] = wx;
      outline[base + 1] = this.terrain.heightAt(wx, wz) + outlineOffset;
      outline[base + 2] = wz;
    }
    this.outlineGeometry.attributes.position.needsUpdate = true;
  }
}
