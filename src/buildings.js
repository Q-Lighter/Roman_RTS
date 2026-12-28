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
  if (part.type === 'cylinder') {
    return new THREE.CylinderGeometry(
      part.radiusTop, part.radiusBottom, part.height, part.radialSegments,
    );
  }
  return new THREE.BoxGeometry(part.size[0], part.size[1], part.size[2]);
}

function partHeight(part) {
  if (part.type === 'box') return part.size[1];
  return part.height;
}

function partPosition(part) {
  const base = part.at;
  if (part.type === 'pyramid' || part.type === 'cylinder') {
    return [base[0], base[1] + part.height / 2, base[2]];
  }
  return [base[0], base[1] + part.size[1] / 2, base[2]];
}

export function modelTopHeight(def) {
  let top = 0;
  for (const part of def.parts) top = Math.max(top, part.at[1] + partHeight(part));
  return top;
}

function buildModelGroup(typeId, settings, materials) {
  const b = settings.buildings;
  const def = b.types[typeId];
  const group = new THREE.Group();
  const threshold = b.placement.lineThresholdDeg;

  for (const part of def.parts) {
    const geometry = createPartGeometry(part);
    const mesh = new THREE.Mesh(geometry, materials.forColor(part.color));
    const [px, py, pz] = partPosition(part);
    mesh.position.set(px, py, pz);
    mesh.castShadow = materials.castShadow !== false;
    mesh.receiveShadow = materials.receiveShadow !== false;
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

function createFoundation(def, settings, materials) {
  const b = settings.buildings;
  const inset = def.foundationInset ?? b.foundationInset;
  const depth = def.foundationDepth ?? b.foundationDepth;
  const cell = b.grid.cellSize;
  const foundation = new THREE.Mesh(
    new THREE.BoxGeometry(
      def.footprint.w * cell - inset * 2, depth, def.footprint.d * cell - inset * 2,
    ),
    materials.forColor(b.foundationColor),
  );
  foundation.position.y = -depth / 2 + 0.02;
  foundation.castShadow = true;
  foundation.receiveShadow = true;
  return foundation;
}

// Thin wooden posts and rails that show a building site before it is finished.
function createScaffold(def, settings) {
  const c = settings.buildings.construction;
  const scaffold = new THREE.Group();
  scaffold.name = 'scaffold';
  const material = new THREE.MeshStandardMaterial({
    color: c.scaffoldColor,
    roughness: 0.95,
    metalness: 0,
    flatShading: true,
  });
  const t = c.scaffoldThickness;
  const inset = c.scaffoldInset;
  const cell = settings.buildings.grid.cellSize;
  const halfW = (def.footprint.w * cell) / 2 - inset;
  const halfD = (def.footprint.d * cell) / 2 - inset;
  const top = def.scaffoldHeight ?? Math.max(1.4, modelTopHeight(def) * c.scaffoldHeightFactor);
  const corners = [
    [-halfW, -halfD], [halfW, -halfD], [halfW, halfD], [-halfW, halfD],
  ];

  for (const [cx, cz] of corners) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(t, top, t), material);
    post.position.set(cx, top / 2, cz);
    post.castShadow = true;
    scaffold.add(post);
  }
  for (let i = 0; i < 4; i++) {
    const [ax, az] = corners[i];
    const [bx, bz] = corners[(i + 1) % 4];
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(Math.abs(bx - ax) + t, t, Math.abs(bz - az) + t),
      material,
    );
    rail.position.set((ax + bx) / 2, top - t / 2, (az + bz) / 2);
    rail.castShadow = true;
    scaffold.add(rail);
  }
  return scaffold;
}

export function createPlacedBuilding(typeId, placement, settings) {
  const def = settings.buildings.types[typeId];
  const b = settings.buildings;
  const materials = {
    forColor: (color) =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.95, metalness: 0 }),
  };
  const group = new THREE.Group();
  group.name = `building-${typeId}`;

  const foundation = createFoundation(def, settings, materials);
  foundation.raycast = () => {}; // do not let clicks on the ground hit the buried base
  group.add(foundation);

  const model = buildModelGroup(typeId, settings, materials);
  group.add(model);

  const scaffold = createScaffold(def, settings);
  group.add(scaffold);

  const rotation = placement.rot ?? 0;
  const steps = b.rotationSteps;
  group.position.set(placement.x, placement.baseY, placement.z);
  group.rotation.y = rotation * (Math.PI * 2 / steps);
  group.userData.buildingType = typeId;

  const footprint = {
    w: placement.w ?? def.footprint.w,
    d: placement.d ?? def.footprint.d,
  };

  return {
    uid: 0,
    type: typeId,
    label: def.label,
    x: placement.x,
    z: placement.z,
    gx: placement.gx,
    gz: placement.gz,
    rotation,
    footprint,
    width: placement.width ?? footprint.w * b.grid.cellSize,
    depth: placement.depth ?? footprint.d * b.grid.cellSize,
    baseY: placement.baseY,
    group,
    model,
    scaffold,
    completed: false,
    buildProgress: 0,
    builders: 0,
    workers: [],
    jobOrder: def.jobs.slice(),
    jobCounts: {},
  };
}

export function updateConstructionVisual(building, settings) {
  const def = settings.buildings.types[building.type];
  if (building.completed) {
    building.model.scale.y = 1;
    building.scaffold.visible = false;
    return;
  }
  const c = settings.buildings.construction;
  const progress = Math.max(0, Math.min(1, building.buildProgress / def.buildWork));
  building.model.scale.y = c.startScaleY + (1 - c.startScaleY) * progress;
  building.scaffold.visible = true;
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

// Checks the grid cells under the footprint: off-map, too steep, or overlapping.
// `extra` carries town rules such as cost and the one-hall rule.
export function validatePlacement({ terrain, buildings, typeId, x, z, settings, grid, extra, rot = 0 }) {
  const def = settings.buildings.types[typeId];
  const placement = settings.buildings.placement;
  if (!def) return { ok: false, reason: 'Unknown building.' };

  const block = grid.snap(typeId, x, z, rot);
  const baseY = footprintMinHeight(
    terrain, block.x, block.z, block.width, block.depth, placement.footprintSamples,
  ) - placement.foundationSink;
  const context = { ...block, baseY, maxSlope: 0 };

  for (let dz = 0; dz < block.d; dz++) {
    for (let dx = 0; dx < block.w; dx++) {
      if (!grid.isOnMap(block.gx + dx, block.gz + dz)) {
        return { ...context, ok: false, reason: 'Outside the map.' };
      }
    }
  }

  // Update 13A: border land. The town cannot build within map.edgeNoBuild of the map edge.
  // On the Dartmoor map this is the band near the edges where the Roman camps stand.
  const band = settings.map.edgeNoBuild || 0;
  if (band > 0) {
    const half = settings.map.size / 2;
    const reachX = half - (Math.abs(block.x) + block.width / 2);
    const reachZ = half - (Math.abs(block.z) + block.depth / 2);
    if (Math.min(reachX, reachZ) < band) {
      return { ...context, ok: false, reason: 'Border land: too close to the edge of the map.' };
    }
  }

  let maxSlope = 0;
  for (let dz = 0; dz < block.d; dz++) {
    for (let dx = 0; dx < block.w; dx++) {
      maxSlope = Math.max(maxSlope, grid.cellMaxSlope(block.gx + dx, block.gz + dz));
    }
  }
  context.maxSlope = maxSlope;
  if (maxSlope > def.maxSlope) {
    return { ...context, ok: false, reason: 'Too steep for a building.' };
  }

  for (const other of buildings) {
    const overlapsX = block.gx < other.gx + other.footprint.w && block.gx + block.w > other.gx;
    const overlapsZ = block.gz < other.gz + other.footprint.d && block.gz + block.d > other.gz;
    if (overlapsX && overlapsZ) {
      return { ...context, ok: false, reason: `Overlaps the ${other.label.toLowerCase()}.` };
    }
  }

  if (extra && typeof extra.campBlock === 'function' && extra.campBlock(block.x, block.z)) {
    return { ...context, ok: false, reason: extra.campBlockReason || 'A Roman camp is in the way.' };
  }

  // Update 10: river water, bridges and dams need the right ground under the footprint.
  if (extra && typeof extra.landCheck === 'function') {
    const landReason = extra.landCheck({ ...block, maxSlope, baseY, ok: true });
    if (landReason) return { ...context, ok: false, reason: landReason };
  }

  if (extra && !extra.ok) {
    return { ...context, ok: false, reason: extra.reason };
  }

  return { ...context, ok: true, reason: null };
}

// Transparent coloured ghost of the building plus a footprint that follows the ground.
export class BuildingPreview {
  constructor(scene, terrain, settings, grid) {
    this.scene = scene;
    this.terrain = terrain;
    this.settings = settings;
    this.grid = grid;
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
      castShadow: false,
      receiveShadow: false,
    };
    const group = buildModelGroup(typeId, this.settings, materials);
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

  // Snaps to the grid, checks the cells and town rules, and colours the preview.
  update(x, z, buildings, extra, rot = 0) {
    const result = validatePlacement({
      terrain: this.terrain,
      buildings,
      typeId: this.type,
      x,
      z,
      settings: this.settings,
      grid: this.grid,
      extra,
      rot,
    });

    const color = result.ok ? this.placement.validColor : this.placement.invalidColor;
    this.ghostMaterial.color.setHex(color);
    this.edgeMaterial.color.setHex(color);
    this.fillMaterial.color.setHex(color);
    this.outlineMaterial.color.setHex(color);

    this._updateFootprint(result.x, result.z, result.width, result.depth);

    const baseY = result.baseY ?? this.terrain.heightAt(result.x, result.z) - this.placement.foundationSink;
    this.ghost.position.set(result.x, baseY, result.z);
    this.ghost.rotation.y = result.rot * (Math.PI * 2 / this.settings.buildings.rotationSteps);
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
