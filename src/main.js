import * as THREE from '../vendor/three.module.min.js';
import { SETTINGS } from './settings.js';
import { Terrain } from './terrain.js';
import { CameraRig } from './camera.js';
import { Navigation } from './navigation.js';
import { BuildingPreview, createPlacedBuilding } from './buildings.js';
import { UnitSystem } from './units.js';
import { Input } from './input.js';
import { UI, showFatal } from './ui.js';

function addLights(scene, l) {
  const hemisphere = new THREE.HemisphereLight(
    l.hemisphereSky, l.hemisphereGround, l.hemisphereIntensity,
  );
  scene.add(hemisphere);

  const sun = new THREE.DirectionalLight(l.sunColor, l.sunIntensity);
  sun.position.set(l.sunPosition[0], l.sunPosition[1], l.sunPosition[2]);
  sun.castShadow = true;
  sun.shadow.mapSize.set(l.shadowMapSize, l.shadowMapSize);
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = -l.shadowExtent;
  shadowCamera.right = l.shadowExtent;
  shadowCamera.top = l.shadowExtent;
  shadowCamera.bottom = -l.shadowExtent;
  shadowCamera.near = l.shadowNear;
  shadowCamera.far = l.shadowFar;
  shadowCamera.updateProjectionMatrix();
  sun.shadow.bias = l.shadowBias;
  sun.shadow.normalBias = l.shadowNormalBias;
  scene.add(sun);
  scene.add(sun.target);
  return sun;
}

function startGame() {
  const canvas = document.getElementById('scene');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, SETTINGS.rendering.maxPixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SETTINGS.rendering.background);
  addLights(scene, SETTINGS.lighting);

  const terrain = new Terrain(SETTINGS);
  scene.add(terrain.mesh);

  const cameraRig = new CameraRig(
    SETTINGS,
    window.innerWidth / Math.max(1, window.innerHeight),
  );
  const nav = new Navigation(terrain, SETTINGS);
  const unitSystem = new UnitSystem(scene, terrain, SETTINGS);
  unitSystem.spawnInitial();
  const preview = new BuildingPreview(scene, terrain, SETTINGS);

  const counts = {};
  for (const type of Object.keys(SETTINGS.buildings.types)) counts[type] = 0;

  const state = {
    buildMode: null,
    previewResult: null,
    buildings: [],
    counts,
    selection: new Set(),
    drag: null,
  };

  const ui = new UI(SETTINGS, (type) => toggleBuildMode(type));
  const input = new Input(canvas, SETTINGS, {
    onKeyDown: handleKeyDown,
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: handlePointerUp,
    onPointerCancel: handlePointerCancel,
    onBlur: handleWindowBlur,
  });

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const groundHit = { x: 0, y: 0, z: 0 };
  const projected = new THREE.Vector3();

  // ---------- Ground picking and screen projection ----------

  function pickGroundAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, cameraRig.camera);
    return terrain.pickGround(raycaster.ray, groundHit);
  }

  function unitScreenPosition(unit) {
    const look = unit.isKing ? SETTINGS.units.look.king : SETTINGS.units.look.person;
    const height = SETTINGS.units.pickHeight * look.scale;
    projected
      .set(unit.x, terrain.heightAt(unit.x, unit.z) + height, unit.z)
      .project(cameraRig.camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
      visible: projected.z > -1 && projected.z < 1,
    };
  }

  function pickUnitAt(clientX, clientY) {
    let best = null;
    let bestDistance = SETTINGS.units.pickRadiusPx;
    for (const unit of unitSystem.units) {
      const point = unitScreenPosition(unit);
      if (!point.visible) continue;
      const distance = Math.hypot(point.x - clientX, point.y - clientY);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = unit;
      }
    }
    return best;
  }

  // ---------- Selection ----------

  function syncSelection() {
    let king = 0;
    let people = 0;
    for (const unit of unitSystem.units) {
      const selected = state.selection.has(unit);
      if (unit.selected !== selected) unitSystem.setSelected(unit, selected);
      if (selected) {
        if (unit.isKing) king++;
        else people++;
      }
    }
    ui.syncSelection({ king, people });
  }

  function selectAtPoint(clientX, clientY, additive) {
    const unit = pickUnitAt(clientX, clientY);
    if (!unit) {
      if (!additive) state.selection.clear();
    } else if (additive) {
      if (state.selection.has(unit)) state.selection.delete(unit);
      else state.selection.add(unit);
    } else {
      state.selection.clear();
      state.selection.add(unit);
    }
    syncSelection();
  }

  function selectInBox(rect, additive) {
    const hits = [];
    for (const unit of unitSystem.units) {
      const point = unitScreenPosition(unit);
      if (!point.visible) continue;
      if (
        point.x >= rect.left &&
        point.x <= rect.left + rect.width &&
        point.y >= rect.top &&
        point.y <= rect.top + rect.height
      ) {
        hits.push(unit);
      }
    }
    if (!additive) state.selection.clear();
    for (const unit of hits) state.selection.add(unit);
    syncSelection();
  }

  function dragRect(drag) {
    const left = Math.min(drag.startX, drag.currentX);
    const top = Math.min(drag.startY, drag.currentY);
    return {
      left,
      top,
      width: Math.abs(drag.currentX - drag.startX),
      height: Math.abs(drag.currentY - drag.startY),
    };
  }

  function updateDragBoxVisual(drag) {
    const raw = dragRect(drag);
    const left = Math.max(0, raw.left);
    const top = Math.max(0, raw.top);
    const right = Math.min(window.innerWidth, raw.left + raw.width);
    const bottom = Math.min(window.innerHeight, raw.top + raw.height);
    if (right <= left || bottom <= top) {
      ui.hideSelectionBox();
      return;
    }
    ui.showSelectionBox({ left, top, width: right - left, height: bottom - top });
  }

  function cancelDrag() {
    if (!state.drag) return;
    state.drag.cancelled = true;
    state.drag = null;
    ui.hideSelectionBox();
    updateCursor();
  }

  function updateCursor() {
    const dragging = Boolean(state.drag && state.drag.dragging);
    canvas.style.cursor = state.buildMode || dragging ? 'crosshair' : 'default';
  }

  // ---------- Building placement ----------

  function refreshPreview() {
    if (!state.buildMode) return;
    const pointer = input.pointer;
    if (!pointer.insideCanvas) {
      preview.hide();
      state.previewResult = null;
      return;
    }
    const hit = pickGroundAt(pointer.x, pointer.y);
    if (!hit) {
      preview.hide();
      state.previewResult = null;
      return;
    }
    state.previewResult = preview.update(hit.x, hit.z, state.buildings);
  }

  function toggleBuildMode(type) {
    const def = SETTINGS.buildings.types[type];
    if (!def) return;

    if (state.buildMode === type) {
      cancelBuildMode();
      return;
    }
    if (def.unique && state.counts[type] > 0) {
      ui.notify(`Only one ${def.label.toLowerCase()} is allowed.`, 'info');
      return;
    }

    cancelDrag();
    state.buildMode = type;
    state.previewResult = null;
    preview.setType(type);
    ui.setBuildMode(type);
    updateCursor();
    refreshPreview();
  }

  function cancelBuildMode() {
    if (!state.buildMode) return;
    state.buildMode = null;
    state.previewResult = null;
    preview.hide();
    ui.setBuildMode(null);
    updateCursor();
  }

  function attemptPlace(clientX, clientY) {
    const type = state.buildMode;
    if (!type) return;
    const def = SETTINGS.buildings.types[type];

    const hit = pickGroundAt(clientX, clientY);
    if (!hit) {
      ui.notify('Can only build inside the map.', 'error');
      return;
    }

    const result = preview.update(hit.x, hit.z, state.buildings);
    state.previewResult = result;
    if (!result.ok) {
      ui.notify(`Can't build there: ${result.reason}`, 'error');
      return;
    }

    const building = createPlacedBuilding(type, hit.x, hit.z, result.baseY, SETTINGS);
    scene.add(building.group);
    state.buildings.push(building);
    state.counts[type] += 1;

    nav.setBuildings(state.buildings);
    unitSystem.onBuildingsChanged(state.buildings, nav);
    ui.updateCounts(state.counts);
    ui.notify(`${def.label} placed.`, 'info');

    if (def.unique) {
      cancelBuildMode();
    } else {
      ui.setBuildMode(state.buildMode);
      refreshPreview();
    }
  }

  // ---------- Unit orders ----------

  function moveBlockedMessage(reason) {
    if (reason === 'outside') return 'That spot is outside the map.';
    if (reason === 'building') return 'A building is in the way.';
    if (reason === 'steep') return 'That ground is too steep to stand on.';
    return 'No way to reach that spot.';
  }

  function orderMove(clientX, clientY) {
    if (state.selection.size === 0) {
      ui.notify('Select a unit or group first.', 'info');
      return;
    }

    const hit = pickGroundAt(clientX, clientY);
    if (!hit) {
      ui.notify('That spot is outside the map.', 'error');
      return;
    }
    const target = { x: hit.x, z: hit.z };

    const blocked = nav.blockReasonAt(target.x, target.z);
    if (blocked) {
      ui.notify(moveBlockedMessage(blocked), 'error');
      return;
    }

    const selected = unitSystem.units.filter((unit) => state.selection.has(unit));
    const result = unitSystem.commandMove(selected, target, nav);
    if (!result.ok) {
      ui.notify(result.reason || 'No way to reach that spot.', 'error');
    }
  }

  // ---------- Input callbacks ----------

  function handleKeyDown(event) {
    if (event.code === SETTINGS.controls.cancelKey) {
      if (state.drag) {
        cancelDrag();
        return;
      }
      if (state.buildMode) cancelBuildMode();
      return;
    }
    if (event.repeat) return;
    const type = SETTINGS.controls.buildKeys[event.code];
    if (type) toggleBuildMode(type);
  }

  function handlePointerDown(event) {
    const active = document.activeElement;
    if (active && active !== document.body && typeof active.blur === 'function') {
      active.blur();
    }

    if (event.button === 0) {
      if (state.buildMode) {
        attemptPlace(event.clientX, event.clientY);
        return;
      }
      if (state.drag) cancelDrag();
      state.drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        currentX: event.clientX,
        currentY: event.clientY,
        dragging: false,
        additive: event.shiftKey,
        cancelled: false,
      };
      return;
    }

    if (event.button === 2) {
      if (state.buildMode || state.drag) return;
      orderMove(event.clientX, event.clientY);
    }
  }

  function handlePointerMove(event) {
    if (state.buildMode) return;
    const drag = state.drag;
    if (!drag || drag.cancelled || event.pointerId !== drag.pointerId) return;

    drag.currentX = event.clientX;
    drag.currentY = event.clientY;
    if (
      !drag.dragging &&
      Math.hypot(drag.currentX - drag.startX, drag.currentY - drag.startY) >=
        SETTINGS.units.dragThresholdPx
    ) {
      drag.dragging = true;
      updateCursor();
    }
    if (drag.dragging) updateDragBoxVisual(drag);
  }

  function handlePointerUp(event) {
    if (event.button !== 0) return;
    const drag = state.drag;
    if (!drag || drag.cancelled) return;
    if (event.pointerId !== undefined && event.pointerId !== drag.pointerId) return;

    drag.currentX = event.clientX;
    drag.currentY = event.clientY;
    state.drag = null;
    ui.hideSelectionBox();
    updateCursor();

    const travelled = Math.hypot(drag.currentX - drag.startX, drag.currentY - drag.startY);
    if (drag.dragging || travelled >= SETTINGS.units.dragThresholdPx) {
      selectInBox(dragRect(drag), drag.additive);
    } else {
      selectAtPoint(drag.startX, drag.startY, drag.additive);
    }
  }

  function handlePointerCancel() {
    cancelDrag();
  }

  function handleWindowBlur() {
    cancelDrag();
  }

  // ---------- Resize and frame loop ----------

  function onResize() {
    const width = window.innerWidth;
    const height = Math.max(1, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, SETTINGS.rendering.maxPixelRatio));
    renderer.setSize(width, height, false);
    cameraRig.resize(width / height);
  }
  window.addEventListener('resize', onResize);

  ui.updateCounts(state.counts);
  ui.setBuildMode(null);
  syncSelection();
  updateCursor();

  let lastTime = performance.now();
  function frame(now) {
    const dt = Math.min(
      SETTINGS.rendering.maxDeltaSeconds,
      Math.max(0, (now - lastTime) / 1000),
    );
    lastTime = now;

    cameraRig.update(dt, input.getPanVector());
    if (state.buildMode) refreshPreview();
    unitSystem.update(dt, state.buildings);
    renderer.render(scene, cameraRig.camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Read-only hook for automated checks. It is only added with ?debug in the URL.
  if (new URLSearchParams(window.location.search).has('debug')) {
    window.__rts = { state, unitSystem, nav, terrain, cameraRig, preview, input, renderer, scene, settings: SETTINGS };
  }
}

try {
  startGame();
} catch (error) {
  console.error(error);
  showFatal(error instanceof Error ? error.message : String(error));
}
