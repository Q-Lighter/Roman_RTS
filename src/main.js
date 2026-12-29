import * as THREE from '../vendor/three.module.min.js';
import { SETTINGS, applyMap } from './settings.js';
import { Terrain } from './terrain.js';
import { CameraRig } from './camera.js';
import { Navigation } from './navigation.js';
import { BuildGrid } from './grid.js';
import { BuildingPreview, createPlacedBuilding } from './buildings.js';
import { UnitSystem } from './units.js';
import { Town } from './town.js';
import { CombatSystem } from './combat.js';
import { FogOfWar } from './fog.js';
import { ScoutingSystem } from './scouting.js';
import { CampSystem } from './camps.js';
import { WeatherSystem } from './weather.js';
import { ShortageSystem } from './shortages.js';
import { MoraleSystem } from './morale.js';
import { LandSystem } from './land.js';
import { RecordsSystem } from './records.js';
import { FormationSystem } from './formations.js';
import { Input } from './input.js';
import { UI, showFatal } from './ui.js';
import { DayNight } from './dayNight.js';
import { SaveMenu } from './menu.js';
import { GameAudio } from './audio.js';
import { Tutorial } from './tutorial.js';
import { captureSnapshot, applySnapshot, recordMapId } from './saveState.js';
import {
  slotIds, slotLabel, mainKey, backupKey, listSlots, readSlot, writeSlot, deleteSlot,
  latestSlot, exportSlot, parseImport, makeRecord, buildSummary,
} from './saves.js';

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
  return { hemisphere, sun, scene };
}

const BOOT_KEY = 'romanRTS.boot.v1';

// Update 13A: reads the pending boot request without clearing it (boot() clears it later).
function peekBootRequest() {
  try {
    const raw = window.sessionStorage.getItem(BOOT_KEY);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

// The map a new game or a load needs: a load uses the map saved with that game, everything else
// starts on the new Dartmoor map. Old saves have no mapId, so they use the old test map.
function mapIdForBootRequest(request) {
  if (request && request.action === 'load' && request.slot) {
    const slot = readSlot(SETTINGS, request.slot);
    if (slot.status === 'ok') return recordMapId(SETTINGS, slot.record.state);
  }
  return SETTINGS.newGameMap;
}

function readLowGraphics() {
  try {
    return window.localStorage.getItem(SETTINGS.graphics.storageKey) === '1';
  } catch {
    return false;
  }
}

function writeLowGraphics(on) {
  try {
    window.localStorage.setItem(SETTINGS.graphics.storageKey, on ? '1' : '0');
  } catch {
    // The switch still works for this session when storage is blocked.
  }
}

function activePixelRatio() {
  if (SETTINGS.graphics.lowGraphics) return Math.min(window.devicePixelRatio || 1, SETTINGS.graphics.low.pixelRatio);
  return Math.min(window.devicePixelRatio || 1, SETTINGS.rendering.maxPixelRatio);
}

async function startGame() {
  // Update 13A: pick the map and graphics level before any game system is built, so the terrain,
  // rivers, trees, camp sites, flood zones and spawn points all belong to the right map.
  applyMap(SETTINGS, mapIdForBootRequest(peekBootRequest()));
  let lowGraphics = readLowGraphics();
  SETTINGS.graphics.lowGraphics = lowGraphics;

  const canvas = document.getElementById('scene');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(activePixelRatio());
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SETTINGS.rendering.background);
  const lightSettings = lowGraphics
    ? { ...SETTINGS.lighting, shadowMapSize: SETTINGS.graphics.low.shadowMapSize }
    : SETTINGS.lighting;
  const lights = addLights(scene, lightSettings);
  if (lowGraphics) lights.sun.castShadow = false;
  const dayNight = new DayNight(SETTINGS);

  // Real OS Terrain 50 data is fetched and parsed here. If it is missing, say which files are
  // needed instead of drawing made-up ground.
  const terrain = new Terrain(SETTINGS);
  try {
    await terrain.load();
  } catch (error) {
    console.error(error);
    showFatal(error instanceof Error ? error.message : String(error));
    return;
  }
  scene.add(terrain.mesh);
  if (terrain.props) scene.add(terrain.props);

  const cameraRig = new CameraRig(
    SETTINGS,
    window.innerWidth / Math.max(1, window.innerHeight),
  );
  const nav = new Navigation(terrain, SETTINGS);
  const unitSystem = new UnitSystem(scene, terrain, SETTINGS);
  unitSystem.spawnInitial();
  const buildGrid = new BuildGrid(scene, terrain, SETTINGS);
  const preview = new BuildingPreview(scene, terrain, SETTINGS, buildGrid);

  const counts = {};
  for (const type of Object.keys(SETTINGS.buildings.types)) counts[type] = 0;

  const state = {
    buildMode: null,
    previewResult: null,
    buildings: [],
    counts,
    selection: new Set(),
    selectedBuilding: null,
    drag: null,
    buildRotation: 0,
    landTool: null,
    gameOver: false,
  };

  // Update 13B: sound and music, and the optional tutorial. Sound starts on the first gesture.
  const audio = new GameAudio(SETTINGS);
  const tutorial = new Tutorial(SETTINGS, {
    onStepDone: () => audio.play('build-done', { volume: 0.85 }),
    onComplete: () => audio.play('alert'),
    onSkip: () => audio.play('order'),
  });

  const bootKey = 'romanRTS.boot.v1';
  let activeSlot = null;
  let sessionStarted = false;
  let gameOverSlot = null;
  let menuOpen = true;
  let timePaused = false;
  let gameSpeed = SETTINGS.time.defaultSpeed;
  let lastSpeed = gameSpeed;
  let saveMenu = null;
  let pendingSaveReasons = new Set();
  let trailingSaveAt = null;
  let lastAutosaveReal = -Infinity;
  let lastSeenDay = 1;
  let saveErrorShown = false;
  let suppressCloseSave = false;
  let dayNightInfo = null;
  let wasDirectControl = true;
  // Update 13: saved control groups and the building alert cooldown map.
  const savedGroups = new Map();
  const buildingAlertAt = new Map();
  let lastMinimapAt = -Infinity;
  // Update 13B: timer for the building work noises.
  let workSoundTimer = 0;

  let town;
  let ui;
  let combat;
  let scouting;
  let camps;
  let weather;
  let shortages;
  let morale;
  let land;
  let records;
  let formations;
  let intelTestOn = false;
  let showCampsOn = false;
  const fog = new FogOfWar(scene, terrain, nav, SETTINGS);
  town = new Town(SETTINGS, terrain, unitSystem, nav, state.buildings, {
    notify: (message, tone) => ui.notify(message, tone),
    onMajorEvent: (kind) => handleMajorEvent(kind),
    onResearchDone: () => {
      if (!ui) return;
      refreshBuildCounts();
      ui.updateResearch(town.getResearchInfo());
    },
    onBuildingFinished: (building) => {
      land?.onBuildingFinished(building);
      // Update 13B: a chime when a building is finished, and tutorial progress.
      audio.play('build-done');
      tutorial.notify('built', { type: building.type });
    },
  });
  combat = new CombatSystem(scene, terrain, SETTINGS, unitSystem, town, nav, {
    removeBuilding: (building) => removeBuilding(building),
    notify: (message, tone) => ui.notify(message, tone),
    onUnitRemoved: (unit) => {
      state.selection.delete(unit);
      unitSystem.setSelected(unit, false);
    },
    onGameOver: (reason) => handleGameOver(reason),
    onMajorEvent: (kind, unit) => handleMajorEvent(kind, unit),
    onBuildingAttacked: (building, source) => handleBuildingAttacked(building, source),
    onWaveStarted: (info) => handleWaveStarted(info),
    // Update 13B: fight sounds, the war horn warning and the tutorial hold on the first wave.
    onCombatSound: (kind) => audio.combatSound(kind),
    onWaveWarning: () => audio.play('horn'),
    holdFirstWave: () => tutorial.holdsFirstAttack(),
  });
  scouting = new ScoutingSystem({
    scene, terrain, nav, settings: SETTINGS, unitSystem, town, combat, fog,
    notify: (message, tone) => ui.notify(message, tone),
  });
  combat.attachScouting(scouting);
  camps = new CampSystem({
    scene, terrain, nav, settings: SETTINGS, unitSystem, town, combat,
    notify: (message, tone) => ui?.notify(message, tone),
    onMajorEvent: (kind) => handleMajorEvent(kind),
  });
  combat.attachCamps(camps);
  town.camps = camps;
  wasDirectControl = town.directControl;
  ui = new UI(SETTINGS, {
    // Update 13B: alert tone for error notices (rate limited in audio.js).
    onNotify: (tone) => audio.notify(tone),
    onBuildSelect: (type) => toggleBuildMode(type),
    onAssignWorker: () => {
      if (!state.selectedBuilding) return;
      const result = town.assignWorker(state.selectedBuilding);
      if (!result.ok) {
        ui.notify(result.reason, 'error');
        return;
      }
      state.selection.delete(result.unit);
      unitSystem.setSelected(result.unit, false);
      audio.play('order');
      tutorial.notify('job');
      syncSelection();
    },
    onUnassignWorker: () => {
      if (!state.selectedBuilding) return;
      const result = town.unassignWorker(state.selectedBuilding);
      if (!result.ok) {
        ui.notify(result.reason, 'error');
        return;
      }
      syncSelection();
    },
    onMoveJob: (jobId, direction) => {
      if (!state.selectedBuilding) return;
      if (town.moveJob(state.selectedBuilding, jobId, direction)) {
        tutorial.notify('job');
        syncSelection();
      }
    },
    onAskFollow: handleAskFollow,
    onDismissFollowers: handleDismissFollowers,
    onAssignRepairer: () => {
      if (!state.selectedBuilding) return;
      const result = town.assignRepairer(state.selectedBuilding);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      syncSelection();
    },
    onUnassignRepairer: () => {
      if (!state.selectedBuilding) return;
      const result = town.unassignRepairer(state.selectedBuilding);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      syncSelection();
    },
    onCallToArms: (weapon) => {
      const result = town.callToArms(weapon);
      if (!result.ok) {
        ui.notify(result.reason, 'error');
        return;
      }
      const label = weapon === 'spears' ? 'sharpened spears' : 'work tools';
      const total = town.getSummary().militia.count;
      ui.notify(`${total} ${total === 1 ? 'civilian' : 'civilians'} called to arms with ${label}.`, 'info');
      audio.play('order');
      tutorial.notify('fight');
      syncSelection();
    },
    onStandDown: () => {
      const result = town.standDown();
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      ui.notify('Militia stood down.', 'info');
      syncSelection();
    },
    onTrainScout: () => {
      if (!state.selectedBuilding) return;
      const result = scouting.trainScout(state.selectedBuilding);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      syncSelection();
    },
    onTrainSoldier: (typeId) => {
      if (!state.selectedBuilding) return;
      const result = town.trainSoldier(state.selectedBuilding, typeId);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      syncSelection();
    },
    onReturnSoldiers: () => {
      if (state.gameOver) return;
      const soldiers = selectedSoldierUnits();
      const result = town.orderReturnToWork(soldiers);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      if (result.changed > 0) {
        ui.notify(
          `${result.changed} ${result.changed === 1 ? 'soldier walks' : 'soldiers walk'} to the training camp to return to work.`,
          'info',
        );
      } else {
        ui.notify('The selected soldiers are already returning to the camp.', 'info');
      }
      syncSelection();
    },
    onScoutMode: (mode) => {
      const scouts = selectedScouts();
      if (scouts.length === 0) return;
      scouting.setMode(scouts, mode);
      syncSelection();
    },
    onScoutRecall: () => {
      const result = scouting.recall(selectedScouts());
      if (result.ok) ui.notify('Scouts recalled.', 'info');
      syncSelection();
    },
    onRaidSoldiers: (mode) => orderRaidSelected(mode),
    onRetreatSoldiers: () => orderRetreatSelected(),
    // Update 10: land works and tree marking.
    onLandTool: (tool) => toggleLandTool(tool),
    onOpenSluiceBuilding: () => {
      if (!state.selectedBuilding) return;
      const result = land.openSluice(state.selectedBuilding);
      if (!result.ok) ui.notify(result.reason, 'info');
      else ui.notify('The sluice opens. Water floods the low ground below the dam.', 'info');
      weatherUiTick();
      refreshPanel();
    },
    // Update 11A: building upgrades and horses going home.
    onUpgradeBuilding: () => {
      if (!state.selectedBuilding) return;
      const result = town.upgradeBuilding(state.selectedBuilding);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      ui.updateTown({ ...town.getSummary(), phase: dayNightInfo?.phase || dayNight.phaseLabel(town.time) });
      refreshBuildCounts();
      syncSelection();
    },
    onSendHorsesHome: () => {
      const result = town.sendHorseHome(selectedSoldierUnits());
      if (!result.ok) {
        ui.notify('No selected soldiers have horses.', 'info');
        return;
      }
      syncSelection();
    },
    onOpenResearch: () => {
      ui.updateResearch(town.getResearchInfo());
    },
    onStartResearch: (id) => {
      const result = town.startResearch(id);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      ui.updateResearch(town.getResearchInfo());
      refreshBuildCounts();
      syncSelection();
    },
    onUpgradeHall: () => {
      const result = town.upgradeHall();
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      handleMajorEvent('hallUpgrade');
      ui.updateResearch(town.getResearchInfo());
      refreshBuildCounts();
      syncSelection();
    },
    // Update 12: names, soldier stats, Champions and records pages.
    onRenameSelected: (name) => {
      const unit = singleSelectedTownUnit();
      if (!unit) return;
      const result = records.renameUnit(unit, name);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      syncSelection();
      if (sessionStarted && !state.gameOver) handleMajorEvent('records');
    },
    onShowSelectedStats: () => {
      const unit = singleSelectedTownUnit();
      if (unit && unit.soldierType) ui.openRecords('soldier', unit.id);
      else ui.openRecords('people');
    },
    onMakeChampion: () => {
      const unit = singleSelectedTownUnit();
      if (!unit) return;
      const result = records.makeChampion(unit);
      if (!result.ok) {
        ui.notify(result.reason, 'info');
        return;
      }
      syncSelection();
      if (sessionStarted && !state.gameOver) handleMajorEvent('records');
    },
    onRecordsChanged: () => {
      syncSelection();
      if (sessionStarted && !state.gameOver) handleMajorEvent('records');
    },
    onRestart: () => handleRestart(),
    onTogglePause: () => setPaused(!timePaused),
    onSetSpeed: (speed) => setGameSpeed(speed),
    onOpenMenu: () => handleOpenMenu(),
    // Update 14: battle orders, formations and the custom formation editor.
    onOrder: (order) => handleOrderButton(order),
    onFireMode: (mode) => {
      formations?.setFireModeSelected(mode);
      syncSelection();
    },
    onFormation: (id) => {
      formations?.setFormationSelected(id);
      syncSelection();
    },
    onFormationAdjust: (dir) => {
      formations?.adjustWidthSelected(dir);
      syncSelection();
    },
    onPlaceFormation: () => {
      formations?.placeSelected();
      syncSelection();
    },
    onUseCustomFormation: (id) => {
      formations?.useCustomSelected(id);
      syncSelection();
    },
    onOpenFormationEditor: () => openFormationEditor(),
    onCloseFormationEditor: () => closeFormationEditor(),
    onFormationEditorDraft: (points, name) => formations?.editorDraft(points, name),
    onFormationEditorName: (name) => formations?.editorName(name),
    onFormationEditorSave: (name) => editorSave(name),
    onFormationEditorApply: (name) => editorApply(name),
    onFormationEditorReset: () => {
      const data = formations?.editorReset();
      if (data) ui.renderFormationEditor(data);
    },
    onFormationEditorLoad: (id) => {
      const data = formations?.editorLoad(id);
      if (data) ui.renderFormationEditor(data);
    },
    onFormationEditorDelete: (id) => {
      const data = formations?.editorDelete(id);
      if (data) ui.renderFormationEditor(data);
      syncSelection();
    },
    // Update 13: minimap, alerts and the compass.
    onMinimapMove: (x, z) => cameraRig.focusOn(x, z),
    onAlertJump: (x, z) => jumpToAlert(x, z),
    onResetCamera: () => resetCameraView(),
  });

  // Update 8: seasons, weather, floods, wildfire, snow tracks and shortages.
  weather = new WeatherSystem({
    scene, terrain, nav, settings: SETTINGS,
    notify: (message, tone) => ui.notify(message, tone),
    onMajorEvent: (kind) => handleMajorEvent(kind),
  });
  shortages = new ShortageSystem({
    settings: SETTINGS,
    notify: (message, tone) => ui.notify(message, tone),
    onMajorEvent: (kind) => handleMajorEvent(kind),
  });
  // Update 9: town spirit, group courage, leaders and elections.
  morale = new MoraleSystem({
    settings: SETTINGS,
    notify: (message, tone) => ui.notify(message, tone),
    onMajorEvent: (kind) => handleMajorEvent(kind),
    onKingElected: (king, winner) => {
      state.selection.delete(winner);
      unitSystem.setSelected(winner, false);
    },
    getSelected: () => [...state.selection],
  });
  weather.attach({ town, combat, camps, scouting, unitSystem, lights, camera: cameraRig, fog });
  shortages.attach({ town, combat, unitSystem, weather });
  morale.attach({ town, combat, unitSystem, weather, shortages, camps });
  town.weather = weather;
  town.shortages = shortages;
  town.morale = morale;
  combat.weather = weather;
  combat.morale = morale;
  scouting.weather = weather;
  camps.weather = weather;
  unitSystem.speedMult = (unit) => weather.moveMult(unit);
  weather.resetNewGame();
  shortages.resetState();
  morale.resetNewGame();

  camps.resetNewGame();
  // Update 10: shaping the land - river, lakes, trees, ditches, mounds, roads, carts and dams.
  land = new LandSystem({
    scene, terrain, nav, settings: SETTINGS, town, combat, unitSystem, camps, weather,
    callbacks: {
      notify: (message, tone) => ui.notify(message, tone),
      removeBuilding: (building) => removeBuilding(building),
      onMajorEvent: (kind) => handleMajorEvent(kind),
    },
  });
  weather.land = land;
  town.land = land;
  combat.land = land;
  unitSystem.land = land;
  unitSystem.speedMult = (unit) => weather.moveMult(unit) * land.speedMult(unit);
  land.resetNewGame();

  // Update 12: records, soldier stats, Champions, weapons, memorial and Chronicles.
  records = new RecordsSystem(SETTINGS, {
    notify: (message, tone) => ui.notify(message, tone),
  });
  records.attach({ town, unitSystem, combat, camps, weather, morale });
  records.resetNewGame();
  ui.records = records;

  // Update 14: formations and battle orders. Groups keep their order and formation in this system.
  formations = new FormationSystem({
    settings: SETTINGS, scene, terrain, nav, unitSystem, combat, morale, ui,
    callbacks: {
      town,
      getSelectedSoldiers: () => selectedSoldierUnits(),
      pickGroundAt: (x, y) => pickGroundAt(x, y),
      pickEnemyAt: (x, y) => pickEnemyAt(x, y),
      notify: (message, tone) => ui.notify(message, tone),
      onSelectionChanged: () => syncSelection(),
      onPlacingChange: () => updateCursor(),
    },
  });
  combat.orders = formations;
  morale.orders = formations;

  const input = new Input(canvas, SETTINGS, {
    onKeyDown: handleKeyDown,
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: handlePointerUp,
    onPointerCancel: handlePointerCancel,
    onBlur: handleWindowBlur,
    // Update 13: camera orbiting, zoom and middle-button drag. Update 13B: tutorial camera step.
    onMiddleDrag: (dx) => {
      cameraRig.rotateByDegrees(-dx * SETTINGS.camera.middleDragRotateDegPerPx);
      tutorial.notify('camera');
    },
    onCameraRotate: (degrees) => {
      cameraRig.rotateByDegrees(degrees);
      tutorial.notify('camera');
    },
    onCameraZoom: (delta) => {
      cameraRig.zoomBy(delta);
      tutorial.notify('camera');
    },
  });

  saveMenu = new SaveMenu(SETTINGS, {
    onNew: (slotId) => handleMenuNew(slotId),
    onContinue: () => handleMenuContinue(),
    onLoad: (slotId) => handleMenuLoad(slotId),
    onDelete: (slotId) => handleMenuDelete(slotId),
    onExport: (slotId) => handleMenuExport(slotId),
    onImport: (text, slotId) => handleMenuImport(text, slotId),
    onResume: () => resumeGame(),
    getChronicles: () => records.getChronicles(),
    // Update 13A: low graphics switch (kept in this browser).
    onToggleLowGraphics: (on) => setLowGraphics(on),
    getLowGraphics: () => lowGraphics,
    // Update 13B: tutorial choice and sound controls.
    onToggleTutorial: (on) => tutorial.setWanted(on),
    onMusicVolume: (value) => audio.setMusicVolume(value),
    onEffectsVolume: (value) => audio.setEffectsVolume(value),
    onToggleMute: (on) => audio.setMuted(on),
    getAudio: () => ({ music: audio.musicVolume, effects: audio.effectsVolume, muted: audio.muted }),
  });

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const groundHit = { x: 0, y: 0, z: 0 };
  const projected = new THREE.Vector3();

  // ---------- Ground picking and screen projection ----------

  function setRay(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, cameraRig.camera);
  }

  function pickGroundAt(clientX, clientY) {
    setRay(clientX, clientY);
    return terrain.pickGround(raycaster.ray, groundHit);
  }

  function pickBuildingAt(clientX, clientY) {
    if (state.buildings.length === 0) return null;
    setRay(clientX, clientY);
    const hits = raycaster.intersectObjects(state.buildings.map((b) => b.group), true);
    for (const hit of hits) {
      let object = hit.object;
      while (object) {
        if (object.userData && object.userData.building) {
          const building = object.userData.building;
          if (building.group && building.group.visible) return building;
          break;
        }
        object = object.parent;
      }
    }
    return null;
  }

  function unitScreenPosition(unit) {
    const look = unit.isKing
      ? SETTINGS.units.look.king
      : unit.isRomanScout ? SETTINGS.units.look.romanScout
        : unit.isScout ? SETTINGS.units.look.scout
          : unit.isRoman ? SETTINGS.units.look.roman : SETTINGS.units.look.person;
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

  // Before the first town hall is finished, all free, non-following units can be selected.
  // After it is finished, only the King can be selected directly.
  // Destroying the hall later does not turn direct civilian control back on.
  function canSelectDirectly(unit) {
    if (!unit || unit.dead || unit.team !== 'town' || unit.wounded) return false;
    if (unit.hiddenByFog) return false;
    if (unit.isKing) return true;
    // Scouts and trained soldiers stay under the player's command even after the hall is finished.
    if (unit.isScout) return true;
    if (unit.soldierType) return true;
    if (unit.following || unit.employer || unit.militia || unit.repairer) return false;
    if (town.directControl) return true;
    return false;
  }

  function selectedScouts() {
    return unitSystem.units.filter((unit) =>
      state.selection.has(unit) && unit.isScout && !unit.dead && !unit.wounded);
  }

  function selectedSoldierUnits() {
    return unitSystem.units.filter((unit) =>
      state.selection.has(unit) && unit.soldierType && !unit.dead && !unit.wounded);
  }

  function singleSelectedTownUnit() {
    const list = unitSystem.units.filter((unit) => state.selection.has(unit) && canSelectDirectly(unit));
    return list.length === 1 && list[0].team === 'town' ? list[0] : null;
  }

  function pickUnitAt(clientX, clientY) {
    let best = null;
    let bestDistance = SETTINGS.units.pickRadiusPx;
    for (const unit of unitSystem.units) {
      if (!canSelectDirectly(unit)) continue;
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

  function pickEnemyAt(clientX, clientY) {
    let best = null;
    let bestDistance = SETTINGS.units.pickRadiusPx * 1.35;
    for (const unit of unitSystem.units) {
      if (!unit.isRoman || unit.dead || unit.wounded || unit.hiddenByFog) continue;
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

  function campKnownAt(camp) {
    return showCampsOn || intelTestOn || fog.isExploredAt(camp.x, camp.z);
  }

  function pickCartAt(clientX, clientY) {
    let best = null;
    let bestDist = 26;
    for (const camp of camps.living()) {
      if (camp.carts.length === 0 || !campKnownAt(camp)) continue;
      for (const cart of camp.carts) {
        const pt = worldToScreenPoint(cart.x, cart.z, 0.9);
        if (!pt.visible) continue;
        const d = Math.hypot(pt.x - clientX, pt.y - clientY);
        if (d <= bestDist) {
          bestDist = d;
          best = { camp, cart };
        }
      }
    }
    return best;
  }

  function pickCampAt(clientX, clientY) {
    let best = null;
    let bestDist = Infinity;
    for (const camp of camps.living()) {
      if (!campKnownAt(camp)) continue;
      const stage = camps.stageOf(camp);
      const center = worldToScreenPoint(camp.x, camp.z, 1.4);
      if (!center.visible) continue;
      const edge = worldToScreenPoint(camp.x + stage.radius, camp.z, 1.4);
      const radiusPx = Math.max(34, Math.hypot(edge.x - center.x, edge.y - center.y));
      const d = Math.hypot(center.x - clientX, center.y - clientY);
      if (d <= radiusPx && d < bestDist) {
        bestDist = d;
        best = camp;
      }
    }
    return best;
  }

  function orderRaidSelected(mode, campId = null) {
    if (state.gameOver) return { ok: false, message: 'The game is over.' };
    const soldiers = selectedSoldierUnits();
    const result = camps.orderRaid(soldiers, mode, campId);
    if (result.ok) morale.courage.formTownGroup(soldiers);
    if (!result.ok) ui.notify(result.message || 'Cannot raid now.', 'info');
    syncSelection();
    return result;
  }

  function orderRetreatSelected() {
    if (state.gameOver) return { ok: false, message: 'The game is over.' };
    const soldiers = selectedSoldierUnits().filter((unit) => unit.campTask);
    const result = camps.orderRetreat(soldiers);
    if (!result.ok) ui.notify(result.message || 'No selected soldiers are raiding a camp.', 'info');
    syncSelection();
    return result;
  }

  function syncCampVisibility() {
    for (const camp of camps.camps) {
      const show = campKnownAt(camp);
      if (camp.group && camp.group.visible !== show) camp.group.visible = show;
    }
  }

  // ---------- Selection ----------

  function selectedCounts() {
    let king = 0;
    let people = 0;
    let soldiers = 0;
    for (const unit of state.selection) {
      if (!canSelectDirectly(unit)) continue;
      if (unit.isKing) king++;
      else if (unit.soldierType) soldiers++;
      else people++;
    }
    return { king, people, soldiers };
  }

  function selectionInfo() {
    const counts = selectedCounts();
    const king = town._king();
    const followers = town.followers();
    const selected = unitSystem.units.filter((unit) => state.selection.has(unit) && canSelectDirectly(unit));
    const selectedSoldiers = selected.filter((unit) => unit.soldierType);
    const single = selected.length === 1 && selected[0].team === 'town' ? selected[0] : null;
    return {
      ...counts,
      directControl: town.directControl,
      followers: followers.length,
      followerLabels: followers.map((unit) => town.followerLabel(unit)),
      nearby: king ? town.nearbyCandidates(king).length : 0,
      scout: scouting.getScoutInfo(selected),
      soldier: town.getSoldierSelectionInfo(selectedSoldiers),
      // Update 14: the group's current order and formation for the bottom bar.
      orders: formations && selectedSoldiers.length > 0 ? formations.describeSelection(selectedSoldiers) : null,
      person: single ? {
        id: single.id,
        name: single.name || '',
        canRename: !single.dead,
        isSoldier: Boolean(single.soldierType),
        champion: Boolean(single.champion),
      } : null,
    };
  }

  function refreshPanel() {
    if (state.selectedBuilding) {
      const building = state.selectedBuilding;
      let info = town.getBuildingInfo(building);
      if (building.type === 'scoutLodge') {
        const lodge = scouting.getLodgeInfo(building);
        info = {
          ...info,
          ...lodge,
          hint: building.completed
            ? (lodge.training ? `Training a scout · ${Math.ceil(lodge.trainRemaining)}s` : `Scouts: ${lodge.scouts} / ${lodge.maxScouts}`)
            : info.hint,
          note: lodge.hint,
        };
      } else if (building.type === 'brazier') {
        info = { ...info, hint: 'Brazier', note: SETTINGS.buildings.types.brazier.note };
      } else if (building.type === 'trainingCamp') {
        const camp = town.getTrainingCampInfo(building);
        info = { ...info, trainingCamp: camp, hint: camp ? camp.hint : info.hint };
      }
      ui.showBuilding(info);
    } else {
      ui.syncSelection(selectionInfo());
    }
  }

  // Syncs ring visuals, then updates the selection card (building or units).
  function syncSelection() {
    for (const unit of unitSystem.units) {
      const selected = state.selection.has(unit) && canSelectDirectly(unit);
      if (unit.selected !== selected) unitSystem.setSelected(unit, selected);
    }
    refreshPanel();
  }

  function handleDirectControlLost() {
    for (const unit of unitSystem.units) {
      if (unit.isKing || unit.isScout || unit.soldierType || unit.team !== 'town') continue;
      state.selection.delete(unit);
    }
    syncSelection();
  }

  function handleGameOver(reason) {
    state.gameOver = true;
    // Update 12: write this game's story to the Chronicles before its saves are deleted.
    const report = records.archiveGame(reason);
    ui.closeResearch();
    ui.closeRecords();
    ui.closeHelp();
    ui.closeBuildMenu();
    ui.closeTopDetail();
    ui.clearAlerts();
    buildingAlertAt.clear();
    // Update 13B: the tutorial ends with the game.
    tutorial.stop();
    cancelDrag();
    if (state.buildMode) cancelBuildMode();
    state.selection.clear();
    state.selectedBuilding = null;
    syncSelection();
    pendingSaveReasons.clear();
    trailingSaveAt = null;
    // No rewinding: a finished game loses its saves and its hidden backup.
    const lostSlot = activeSlot;
    activeSlot = null;
    sessionStarted = false;
    gameOverSlot = lostSlot;
    if (lostSlot) deleteSlot(SETTINGS, lostSlot);
    ui.showGameOver(reason, report);
  }

  function selectAtPoint(clientX, clientY, additive) {
    const unit = pickUnitAt(clientX, clientY);

    if (unit) {
      state.selectedBuilding = null;
      if (additive) {
        if (state.selection.has(unit)) state.selection.delete(unit);
        else state.selection.add(unit);
      } else {
        state.selection.clear();
        state.selection.add(unit);
      }
      audio.play('select');
      syncSelection();
      return;
    }

    if (!additive) {
      state.selectedBuilding = pickBuildingAt(clientX, clientY);
      state.selection.clear();
      syncSelection();
    }
  }

  function selectInBox(rect, additive) {
    const hits = [];
    for (const unit of unitSystem.units) {
      if (!canSelectDirectly(unit)) continue;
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
    if (hits.length > 0 || !additive) state.selectedBuilding = null;
    if (!additive) state.selection.clear();
    for (const unit of hits) state.selection.add(unit);
    if (hits.length > 0) audio.play('select');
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
    const placing = Boolean(formations && formations.isPlacing());
    canvas.style.cursor = state.buildMode || state.landTool || dragging || placing ? 'crosshair' : 'default';
  }

  // Update 10: the tree marking tool. Click a tree to mark it for felling, click it again to clear.
  function toggleLandTool(tool) {
    if (state.gameOver) return;
    const next = state.landTool === tool ? null : tool;
    state.landTool = next;
    if (next && state.buildMode) cancelBuildMode();
    updateCursor();
    if (next === 'trees') {
      ui.notify('Mark trees: click a tree to mark it for felling. Click it again to clear the mark.', 'info');
    }
  }

  function attemptTreeMark(clientX, clientY) {
    const hit = pickGroundAt(clientX, clientY);
    if (!hit) {
      ui.notify('Can only mark trees inside the map.', 'error');
      return;
    }
    const result = land.toggleTreeMarkAt(hit.x, hit.z);
    if (!result.ok) {
      ui.notify(result.reason, 'info');
      return;
    }
    ui.notify(result.marked ? 'Tree marked to be felled.' : 'Tree mark removed.', 'info');
  }

  // ---------- Building placement ----------

  function buildCountExtra() {
    const locks = {};
    for (const type of Object.keys(SETTINGS.buildings.types)) {
      const lock = town.getBuildLock(type);
      if (lock) locks[type] = lock;
    }
    const hallTier = town.hallBuildTier();
    const hallCost = town._hall() ? null : town._costFor('townHall', hallTier);
    return { locks, hallTier, hallCost };
  }

  function refreshBuildCounts() {
    if (!ui) return;
    ui.updateCounts(state.counts, buildCountExtra());
  }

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
    state.previewResult = preview.update(
      hit.x, hit.z, state.buildings, town.checkBuild(state.buildMode), state.buildRotation,
    );
  }

  function toggleBuildMode(type) {
    if (state.gameOver) return;
    const def = SETTINGS.buildings.types[type];
    if (!def) return;

    if (state.buildMode === type) {
      cancelBuildMode();
      return;
    }
    if (state.landTool) {
      state.landTool = null;
      updateCursor();
    }
    if (def.unique && state.counts[type] > 0) {
      ui.notify(`Only one ${def.label.toLowerCase()} is allowed.`, 'info');
      return;
    }
    const lock = town.getBuildLock(type);
    if (lock) {
      ui.notify(`${lock}.`, 'info');
      return;
    }

    cancelDrag();
    state.buildMode = type;
    state.buildRotation = 0;
    state.previewResult = null;
    preview.setType(type);
    buildGrid.show();
    ui.setBuildMode(type);
    ui.setBuildRotation(0);
    updateCursor();
    refreshPreview();
  }

  function cancelBuildMode() {
    if (!state.buildMode) return;
    state.buildMode = null;
    state.buildRotation = 0;
    state.previewResult = null;
    preview.hide();
    buildGrid.hide();
    ui.setBuildMode(null);
    updateCursor();
  }

  function attemptPlace(clientX, clientY) {
    const type = state.buildMode;
    if (!type || state.gameOver) return;
    const def = SETTINGS.buildings.types[type];

    const hit = pickGroundAt(clientX, clientY);
    if (!hit) {
      ui.notify('Can only build inside the map.', 'error');
      return;
    }

    const hallTier = type === 'townHall' ? town.hallBuildTier() : null;
    const result = preview.update(
      hit.x, hit.z, state.buildings, town.checkBuild(type, hallTier), state.buildRotation,
    );
    state.previewResult = result;
    if (!result.ok) {
      ui.notify(`Can't build there: ${result.reason}`, 'error');
      return;
    }

    const building = createPlacedBuilding(type, result, SETTINGS);
    building.group.userData.building = building;
    if (type === 'townHall') building.tier = hallTier || 1;
    town.registerBuilding(building);
    town.payCost(type, hallTier);
    scene.add(building.group);
    state.counts[type] += 1;

    nav.setBuildings(state.buildings);
    unitSystem.onBuildingsChanged(state.buildings, nav);
    land?.onBuildingPlaced(building);
    refreshBuildCounts();
    // Update 13B: placing a site plays a work sound and counts for the tutorial.
    audio.play('build-start');
    tutorial.notify('buildPlaced', { type });

    state.selectedBuilding = building;
    state.selection.clear();
    syncSelection();

    const message = type === 'townHall'
      ? (building.tier > 1
        ? `Town hall tier ${building.tier} site placed. Add workers to build it.`
        : 'Town hall site placed. Add workers to build it.')
      : `${def.label} site placed. It needs builders.`;
    ui.notify(message, 'info');

    if (def.unique) {
      cancelBuildMode();
    } else {
      ui.setBuildMode(state.buildMode);
      refreshPreview();
    }
  }

  // Removes a building at once (used when a building is destroyed later in the game).
  function removeBuilding(building) {
    if (!building || !town.destroyBuilding(building)) return false;
    state.counts[building.type] = Math.max(0, (state.counts[building.type] || 0) - 1);
    if (state.selectedBuilding === building) state.selectedBuilding = null;
    scouting.onBuildingRemoved(building);
    nav.setBuildings(state.buildings);
    unitSystem.onBuildingsChanged(state.buildings, nav);
    land?.onBuildingRemoved(building);
    refreshBuildCounts();
    syncSelection();
    return true;
  }

  // ---------- Unit orders ----------

  function moveBlockedMessage(reason) {
    if (reason === 'outside') return 'That spot is outside the map.';
    if (reason === 'building') return 'A building is in the way.';
    if (reason === 'water') return 'That is water. Build a bridge to cross.';
    if (reason === 'flood') return 'That low ground is flooded. Wait for the water to drain.';
    if (reason === 'steep') return 'That ground is too steep to stand on.';
    return 'No way to reach that spot.';
  }

  function orderScoutLookAt(x, z) {
    const scouts = selectedScouts();
    if (scouts.length === 0) return { ok: false };
    const result = scouting.orderLook(scouts, x, z);
    if (!result.ok) ui.notify(result.reason || 'No way to reach that spot.', 'error');
    else {
      audio.play('order');
      tutorial.notify('scoutLook');
    }
    syncSelection();
    return result;
  }

  function toggleIntelTest(force) {
    intelTestOn = force === undefined ? !intelTestOn : Boolean(force);
    fog.setTestReveal(intelTestOn, town, unitSystem);
    scouting.setTestReveal(intelTestOn);
    syncCampVisibility();
    ui.updateIntel({ active: intelTestOn, text: scouting.readoutText() });
  }

  // Update 8: season, weather, forecast warnings, spirit and shortage lines.
  function weatherUiTick() {
    if (!ui || !weather || !shortages) return;
    ui.updateWeather(weather.getSummary(), shortages.getSummary());
    moraleUiTick();
  }

  // Update 9: town spirit with its list, courage bars, leaders and elections.
  function moraleUiTick() {
    if (!ui || !morale) return;
    const info = morale.getSummary();
    const groups = info.groups.map((g) => {
      const a = g.anchor;
      const pt = a ? worldToScreenPoint(a.x, a.z, a.lift || 2) : null;
      const copy = { ...g };
      delete copy.anchor;
      copy.screen = pt && pt.visible ? { x: pt.x, y: pt.y } : null;
      return copy;
    });
    ui.updateMorale(info, groups);
  }

  function handleNextSeason() {
    if (state.gameOver) return;
    weather.nextSeason();
    weatherUiTick();
    ui.notify(`A new season begins: ${weather.seasonLabel()}, day 1.`, 'info');
  }

  function handleSetWeather(type) {
    if (state.gameOver) return;
    weather.setWeather(type);
    weatherUiTick();
  }

  // Test button: show every Roman camp on the map and report what each one holds.
  function toggleCampsTest(force) {
    showCampsOn = force === undefined ? !showCampsOn : Boolean(force);
    camps.setTestReveal(showCampsOn);
    syncCampVisibility();
    ui.updateCampsReadout(showCampsOn, camps.readoutText());
  }

  function orderMove(clientX, clientY) {
    if (state.gameOver) return;
    const selected = unitSystem.units.filter((unit) => state.selection.has(unit) && canSelectDirectly(unit));
    if (selected.length === 0) {
      ui.notify(town.directControl ? 'Select a free unit or the King first.' : 'Select the King or a soldier first.', 'info');
      return;
    }

    // A right-click on a Roman sends the selected soldiers to attack it.
    const soldierUnits = selected.filter((unit) => unit.soldierType);
    if (soldierUnits.length > 0) {
      const enemy = pickEnemyAt(clientX, clientY);
      if (enemy) {
        town.cancelReturning(soldierUnits);
        // Update 14: soldiers attack in formation. Broken groups ignore the order.
        const res = formations.orderUnits(soldierUnits, 'attack', { targetId: enemy.id });
        if (res.ok) {
          ui.notify(
            `${soldierUnits.length} ${soldierUnits.length === 1 ? 'soldier attacks' : 'soldiers attack'} the Roman.`,
            'info',
          );
          audio.play('order');
          tutorial.notify('fight');
        }
        syncSelection();
        return;
      }
      const cartHit = pickCartAt(clientX, clientY);
      if (cartHit) {
        town.cancelReturning(soldierUnits);
        const result = camps.orderCartRaid(soldierUnits, cartHit.cart.id);
        if (result.ok) morale.courage.formTownGroup(soldierUnits);
        if (!result.ok) ui.notify(result.message || 'That supply cart is gone.', 'info');
        syncSelection();
        return;
      }
      if (pickCampAt(clientX, clientY)) {
        const raid = orderRaidSelected('attack', pickCampAt(clientX, clientY).id);
        if (raid.ok) {
          audio.play('order');
          tutorial.notify('fight');
        }
        return;
      }
    }

    const hit = pickGroundAt(clientX, clientY);
    if (!hit) {
      ui.notify('That spot is outside the map.', 'error');
      return;
    }
    const target = { x: hit.x, z: hit.z };
    const scouts = selected.filter((unit) => unit.isScout);
    const others = selected.filter((unit) => !unit.isScout);

    // With only scouts selected, a click (left or right) gives them a place to look.
    if (others.length === 0) {
      orderScoutLookAt(target.x, target.z);
      return;
    }

    const blocked = nav.blockReasonAt(target.x, target.z);
    if (blocked) {
      ui.notify(moveBlockedMessage(blocked), 'error');
      return;
    }

    // A move order cancels a chase, a camp raid or a return to the training camp.
    for (const unit of others) {
      if (!unit.soldierType) continue;
      town.cancelReturning([unit]);
      unit.soldierTargetId = null;
      unit.soldierChaseKey = null;
      unit.soldierGoal = null;
      unit.campTask = null;
      unit.campGoalKey = null;
      unit.thinkTimer = 0;
    }

    // Update 14: soldiers march in formation; right-clicking the ground is an attack-move.
    const marshalSoldiers = others.filter((unit) => unit.soldierType);
    const otherUnits = others.filter((unit) => !unit.soldierType);
    let moved = false;
    if (marshalSoldiers.length > 0) {
      const res = formations.orderUnits(marshalSoldiers, 'attackMove', { x: target.x, z: target.z, faceMode: 'fixed' });
      if (!res.ok && otherUnits.length === 0) {
        ui.notify(res.message || 'No way to reach that spot.', 'error');
        return;
      }
      if (res.ok) moved = true;
    }
    const kingSelected = others.some((unit) => unit.isKing);
    if (otherUnits.length > 0) {
      const result = unitSystem.commandMove(otherUnits, target, nav);
      if (!result.ok) {
        if (marshalSoldiers.length === 0) {
          ui.notify(result.reason || 'No way to reach that spot.', 'error');
          return;
        }
      } else {
        moved = true;
      }
    }
    if (scouts.length > 0) scouting.orderLook(scouts, target.x, target.z);
    // Followers move with the King, before or after the hall is built.
    if (kingSelected) town.orderFollowers(target);
    // Update 13B: an accepted move order plays a short sound and counts for the tutorial.
    if (moved) {
      audio.play('order');
      tutorial.notify('move');
    } else if (scouts.length > 0) {
      tutorial.notify('scoutLook');
      audio.play('order');
    }
    syncSelection();
  }

  // ---------- Update 14: battle orders, formations and the editor ----------

  function handleOrderButton(order) {
    if (state.gameOver || !formations) return;
    if (order === 'move' || order === 'attackMove') {
      formations.beginMovePlacement(order);
    } else {
      formations.orderSelected(order);
    }
    syncSelection();
  }

  function refreshFormationEditor(message = undefined) {
    if (!formations) return;
    ui.renderFormationEditor(formations.editorData(message));
  }

  function openFormationEditor() {
    if (state.gameOver || !formations) return;
    if (ui.isBuildMenuOpen()) ui.closeBuildMenu();
    if (state.buildMode) cancelBuildMode();
    if (formations.isPlacing()) formations.cancelPlace();
    if (state.drag) cancelDrag();
    ui.closeTopDetail();
    formations.openEditor();
    refreshFormationEditor();
    updateCursor();
  }

  function closeFormationEditor() {
    if (!formations || !formations.isEditorOpen()) return;
    formations.closeEditor();
    refreshFormationEditor();
    updateCursor();
    syncSelection();
  }

  function editorSave(name) {
    if (!formations || !formations.isEditorOpen()) return;
    const res = formations.editorSave(name);
    refreshFormationEditor(res.ok ? res.message : res.message);
    syncSelection();
  }

  function editorApply(name) {
    if (!formations || !formations.isEditorOpen()) return;
    const res = formations.editorApply(name);
    if (!res.ok) {
      refreshFormationEditor(res.message);
      return;
    }
    // Close the editor so the player sees the squad form up in the custom layout.
    closeFormationEditor();
  }

  // ---------- Followers ----------

  function handleAskFollow() {
    if (state.gameOver) return;
    const result = town.askNearbyToFollow();
    if (!result.ok) {
      ui.notify(result.reason || 'No civilians are nearby.', 'info');
      return;
    }
    for (const unit of result.units || []) {
      state.selection.delete(unit);
      unitSystem.setSelected(unit, false);
    }
    const who = result.added === 1 ? '1 nearby civilian follows' : `${result.added} nearby civilians follow`;
    ui.notify(`${who} the King.`, 'info');
    audio.play('order');
    tutorial.notify('follow');
    syncSelection();
  }

  function handleDismissFollowers() {
    if (state.gameOver) return;
    const result = town.dismissFollowers();
    if (!result.ok) {
      ui.notify('No one is following the King.', 'info');
      return;
    }
    ui.notify('Followers dismissed back to work.', 'info');
    audio.play('order');
    syncSelection();
  }

  // ---------- Update 13: alerts, minimap jumps, groups and camera reset ----------

  function defaultCameraSpot() {
    const hall = town._hall();
    if (hall) return { x: hall.x, z: hall.z };
    return { x: SETTINGS.camera.start.x, z: SETTINGS.camera.start.z };
  }

  function jumpToAlert(x, z) {
    if (Number.isFinite(x) && Number.isFinite(z)) {
      cameraRig.focusOn(x, z);
    } else {
      const spot = defaultCameraSpot();
      cameraRig.focusOn(spot.x, spot.z);
    }
    ui.closeTopDetail();
  }

  function resetCameraView() {
    cameraRig.resetView();
    ui.updateCompass(cameraRig.yawDeg);
  }

  // Short alert: a building is under Roman attack. Clicking it jumps to the building.
  function handleBuildingAttacked(building, source) {
    if (!building || !sessionStarted || state.gameOver) return;
    if (!source || !source.isRoman) return;
    const now = performance.now();
    const last = buildingAlertAt.get(building.uid) ?? -Infinity;
    if (now - last < SETTINGS.ui.buildingAlertCooldownMs) return;
    buildingAlertAt.set(building.uid, now);
    ui.pushAlert({
      id: `building:${building.uid}`,
      text: `${building.label} under attack`,
      tone: 'attack',
      target: () => ({ x: building.x, z: building.z }),
    });
  }

  function handleWaveStarted(info) {
    if (!sessionStarted || state.gameOver) return;
    // Update 13B: war horn when the attack arrives (the warning also plays it).
    audio.play('horn', { volume: 0.85 });
    const count = info?.count || 0;
    ui.pushAlert({
      id: 'roman-wave',
      text: count > 0 ? `Romans attack! ${count} ${count === 1 ? 'soldier is' : 'soldiers are'} coming` : 'Romans attack!',
      tone: 'attack',
      target: () => {
        const roman = unitSystem.units.find((unit) => unit.isRoman && !unit.dead && !unit.wounded && !unit.hiddenByFog);
        if (roman) return { x: roman.x, z: roman.z };
        return defaultCameraSpot();
      },
    });
  }

  function unitTypeKey(unit) {
    if (unit.isKing) return 'king';
    if (unit.isScout) return 'scout';
    if (unit.soldierType) return `soldier:${unit.soldierType}`;
    return 'person';
  }

  // Ctrl+click selects every unit of the same type that is visible on screen.
  function selectSameTypeOnScreen(source) {
    if (!source) return;
    const key = unitTypeKey(source);
    const hits = [];
    for (const unit of unitSystem.units) {
      if (!canSelectDirectly(unit) || unitTypeKey(unit) !== key) continue;
      const point = unitScreenPosition(unit);
      if (!point.visible) continue;
      if (point.x < 0 || point.x > window.innerWidth || point.y < 0 || point.y > window.innerHeight) continue;
      hits.push(unit);
    }
    if (hits.length === 0) hits.push(source);
    state.selectedBuilding = null;
    state.selection.clear();
    for (const unit of hits) state.selection.add(unit);
    syncSelection();
    ui.notify(`${hits.length} ${hits.length === 1 ? 'unit' : 'units'} of this type selected on screen.`, 'info');
  }

  // Backquote selects all soldiers; if there are none yet, it selects the King.
  function selectAllTroops() {
    let troops = unitSystem.units.filter((unit) => canSelectDirectly(unit) && unit.soldierType);
    if (troops.length === 0) troops = unitSystem.units.filter((unit) => canSelectDirectly(unit) && unit.isKing);
    if (troops.length === 0) {
      ui.notify('No troops to select.', 'info');
      return;
    }
    state.selectedBuilding = null;
    state.selection.clear();
    for (const unit of troops) state.selection.add(unit);
    syncSelection();
  }

  function saveGroup(number) {
    const selected = unitSystem.units.filter((unit) => state.selection.has(unit) && canSelectDirectly(unit));
    if (selected.length === 0) {
      ui.notify('Select units before saving a group.', 'info');
      return;
    }
    savedGroups.set(number, selected.map((unit) => unit.id));
    ui.notify(`Group ${number} saved: ${selected.length} ${selected.length === 1 ? 'unit' : 'units'}.`, 'info');
  }

  function recallGroup(number) {
    const ids = savedGroups.get(number);
    if (!ids || ids.length === 0) {
      ui.notify(`Group ${number} is not saved.`, 'info');
      return;
    }
    const idSet = new Set(ids);
    const units = unitSystem.units.filter((unit) => idSet.has(unit.id) && canSelectDirectly(unit));
    if (units.length === 0) {
      savedGroups.delete(number);
      ui.notify(`Group ${number} has no units left.`, 'info');
      return;
    }
    state.selectedBuilding = null;
    state.selection.clear();
    for (const unit of units) state.selection.add(unit);
    syncSelection();
  }

  function changeSpeedBy(direction) {
    const speeds = SETTINGS.time.speeds;
    let index = speeds.indexOf(gameSpeed);
    if (index < 0) index = 0;
    const next = Math.max(0, Math.min(speeds.length - 1, index + direction));
    setGameSpeed(speeds[next]);
  }

  function groupIndexForCode(code) {
    const controls = SETTINGS.controls;
    let index = controls.groupDigitKeys.indexOf(code);
    if (index >= 0) return index + 1;
    index = controls.groupNumpadKeys.indexOf(code);
    return index >= 0 ? index + 1 : 0;
  }

  // ---------- Input callbacks ----------

  function handleKeyDown(event) {
    if (menuOpen) {
      if (
        event.code === SETTINGS.controls.cancelKey &&
        sessionStarted &&
        !state.gameOver &&
        saveMenu.pendingConfirm === null
      ) {
        resumeGame();
      }
      return;
    }
    if (ui.isHelpOpen()) {
      if (event.code === SETTINGS.controls.cancelKey) ui.closeHelp();
      return;
    }
    if (ui.isRecordsOpen()) {
      if (event.code === SETTINGS.controls.cancelKey) ui.closeRecords();
      return;
    }
    if (ui.isResearchOpen()) {
      if (event.code === SETTINGS.controls.cancelKey) ui.closeResearch();
      return;
    }
    const controls = SETTINGS.controls;
    // Update 14: while the custom formation editor is open the game waits; only Esc or N closes it.
    if (formations && formations.isEditorOpen()) {
      if (event.code === controls.cancelKey || event.code === controls.formationEditorKey) {
        event.preventDefault();
        closeFormationEditor();
      }
      return;
    }
    if (state.gameOver) return;
    if (event.code === controls.cancelKey) {
      // Esc backs out one step at a time.
      if (formations && formations.isPlacing()) {
        formations.cancelPlace();
        return;
      }
      if (ui.isTopDetailOpen()) {
        ui.closeTopDetail();
        return;
      }
      if (ui.isBuildMenuOpen()) {
        ui.closeBuildMenu();
        return;
      }
      if (state.drag) {
        cancelDrag();
        return;
      }
      if (state.landTool) {
        state.landTool = null;
        updateCursor();
        return;
      }
      if (state.buildMode) {
        cancelBuildMode();
        return;
      }
      if (state.selectedBuilding || state.selection.size > 0) {
        state.selectedBuilding = null;
        state.selection.clear();
        syncSelection();
      }
      return;
    }
    if (event.code === controls.pauseKey) {
      event.preventDefault();
      if (!event.repeat) setPaused(!timePaused);
      return;
    }
    if (event.repeat) return;
    if (controls.speedDownKeys.includes(event.code)) {
      event.preventDefault();
      changeSpeedBy(-1);
      return;
    }
    if (controls.speedUpKeys.includes(event.code)) {
      event.preventDefault();
      changeSpeedBy(1);
      return;
    }
    if (event.code === controls.buildMenuKey) {
      event.preventDefault();
      if (ui.isBuildMenuOpen()) {
        ui.closeBuildMenu();
      } else {
        if (state.buildMode) cancelBuildMode();
        ui.openBuildMenu();
      }
      return;
    }
    if (event.code === controls.selectAllTroopsKey) {
      event.preventDefault();
      selectAllTroops();
      return;
    }
    const groupNumber = groupIndexForCode(event.code);
    if (groupNumber > 0) {
      event.preventDefault();
      if (event.shiftKey) saveGroup(groupNumber);
      else if (ui.isBuildMenuOpen()) ui.pickBuildMenuItem(event.code);
      else recallGroup(groupNumber);
      return;
    }
    if (ui.isBuildMenuOpen() && ui.pickBuildMenuItem(event.code)) {
      event.preventDefault();
      return;
    }
    if (event.code === controls.intelKey) {
      toggleIntelTest();
      return;
    }
    if (event.code === controls.followKey) {
      handleAskFollow();
      return;
    }
    if (event.code === controls.dismissKey) {
      handleDismissFollowers();
      return;
    }
    if (event.code === controls.markTreesKey && !event.shiftKey) {
      toggleLandTool('trees');
      return;
    }
    if (state.buildMode && event.code === controls.rotateKey) {
      state.buildRotation = (state.buildRotation + 1) % SETTINGS.buildings.rotationSteps;
      ui.setBuildRotation(state.buildRotation);
      refreshPreview();
      return;
    }
    // Update 14: the custom formation editor (N) and the order keys H, Z and X.
    if (event.code === controls.formationEditorKey && !event.shiftKey) {
      event.preventDefault();
      openFormationEditor();
      return;
    }
    if (event.code === controls.holdKey || event.code === controls.chargeKey || event.code === controls.retreatKey) {
      if (ui.isBuildMenuOpen()) return;
      const order = event.code === controls.holdKey ? 'hold' : event.code === controls.chargeKey ? 'charge' : 'retreat';
      formations?.orderSelected(order);
      syncSelection();
    }
  }

  function handlePointerDown(event) {
    if (state.gameOver) return;
    if (formations && formations.isEditorOpen()) return;
    // Update 14: placing a formation or a move order uses left-click and drag only.
    if (formations && formations.isPlacing()) {
      if (event.button === 0) {
        if (state.drag) cancelDrag();
        formations.pointerDown(event.clientX, event.clientY);
      } else if (event.button === 2) {
        formations.cancelPlace();
        updateCursor();
      }
      return;
    }
    const active = document.activeElement;
    if (active && active !== document.body && typeof active.blur === 'function') {
      active.blur();
    }
    ui.closeTopDetail();
    if (ui.isBuildMenuOpen()) ui.closeBuildMenu();

    if (event.button === 0) {
      if (state.buildMode) {
        attemptPlace(event.clientX, event.clientY);
        return;
      }
      if (state.landTool) {
        attemptTreeMark(event.clientX, event.clientY);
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
      if (state.buildMode) return;
      if (state.drag) cancelDrag();
      orderMove(event.clientX, event.clientY);
    }
  }

  function handlePointerMove(event) {
    if (formations && formations.isPlacing()) {
      if (event.target === canvas || (event.buttons & 1) !== 0) {
        formations.pointerMove(event.clientX, event.clientY);
      }
      return;
    }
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
    if (formations && formations.isPlacing()) {
      formations.pointerUp(event.clientX, event.clientY);
      updateCursor();
      syncSelection();
      return;
    }
    const drag = state.drag;
    if (!drag || drag.cancelled) return;
    if (event.pointerId !== undefined && event.pointerId !== drag.pointerId) return;

    drag.currentX = event.clientX;
    drag.currentY = event.clientY;
    state.drag = null;
    ui.hideSelectionBox();
    updateCursor();

    const travelled = Math.hypot(drag.currentX - drag.startX, drag.currentY - drag.startY);
    const ctrlClick = Boolean(event.ctrlKey || event.metaKey) && !drag.additive;
    if (drag.dragging || travelled >= SETTINGS.units.dragThresholdPx) {
      selectInBox(dragRect(drag), drag.additive || ctrlClick);
    } else if (ctrlClick && pickUnitAt(drag.startX, drag.startY)) {
      // Ctrl+click selects all of that unit type that is on screen.
      selectSameTypeOnScreen(pickUnitAt(drag.startX, drag.startY));
    } else if (selectedScouts().length > 0 && !drag.additive &&
      selectedScouts().length === unitSystem.units.filter((u) => state.selection.has(u) && canSelectDirectly(u)).length &&
      !state.selectedBuilding &&
      !pickUnitAt(drag.startX, drag.startY) && !pickBuildingAt(drag.startX, drag.startY)) {
      // A selected scout: left-click the ground to look there.
      const hit = pickGroundAt(drag.startX, drag.startY);
      if (hit) orderScoutLookAt(hit.x, hit.z);
      else selectAtPoint(drag.startX, drag.startY, false);
    } else {
      selectAtPoint(drag.startX, drag.startY, drag.additive);
    }
  }

  function handlePointerCancel() {
    if (formations && formations.isPlacing()) formations.cancelPlace();
    cancelDrag();
  }

  function handleWindowBlur() {
    cancelDrag();
  }

  // ---------- Time controls ----------

  function updateTimeUi() {
    ui.updateTime({ paused: timePaused, speed: gameSpeed });
  }

  function setPaused(value) {
    if (state.gameOver || menuOpen) return;
    timePaused = Boolean(value);
    if (!timePaused) gameSpeed = lastSpeed || 1;
    updateTimeUi();
  }

  function setGameSpeed(speed) {
    if (state.gameOver || menuOpen) return;
    if (!SETTINGS.time.speeds.includes(speed)) return;
    gameSpeed = speed;
    lastSpeed = speed;
    timePaused = false;
    updateTimeUi();
  }

  // ---------- Saving and loading ----------

  function slotExists(slotId) {
    return slotIds(SETTINGS).includes(slotId);
  }

  function currentDay() {
    return 1 + Math.floor(town.time / SETTINGS.town.dayLengthSeconds);
  }

  function handleMajorEvent(kind, unit) {
    if (!sessionStarted || state.gameOver || combat.gameOver) return;
    // Update 12: milestones give no bonus, only a line in the records and Chronicles.
    if (kind === 'hallUpgrade') records.syncMilestones();
    else if (kind === 'winterSurvived') records.addMilestone('winterSurvived');
    else if (kind === 'campDestroyed') records.addMilestone('firstCampDestroyed');
    // Update 13: short alerts for fires and the fall of the King. Clicking jumps there.
    if (kind === 'fire' && unit) {
      ui.pushAlert({
        id: `fire:${unit.uid}`,
        text: `${unit.label} on fire`,
        tone: 'warning',
        target: () => ({ x: unit.x, z: unit.z }),
      });
    } else if (kind === 'death' && unit && unit.isKing) {
      ui.pushAlert({
        id: 'king-fallen',
        text: 'The King has fallen',
        tone: 'attack',
        target: () => ({ x: unit.x, z: unit.z }),
      });
    } else if (kind === 'attackOver') {
      // Update 13B: militia stay called up until the player stands them down, so remind them
      // once no Roman is left on the field (wounded Romans can get up again after a short rest).
      const romansLeft = unitSystem.units.some((u) => u.isRoman && !u.dead && !u.isCampGarrison && !u.isRomanScout);
      const militia = town.getSummary().militia.count;
      if (militia > 0 && !romansLeft) {
        ui.notify(`The attack is over. ${militia} people are still called to arms: press Stand down in the town hall panel so they go back to work.`, 'info');
      }
    }
    // Trees felled and carts delivered happen often; they are saved with the next autosave.
    if (kind === 'treeFelled' || kind === 'cartDelivered') return;
    queueAutosave(kind);
  }

  function queueAutosave(reason) {
    pendingSaveReasons.add(reason);
  }

  function saveNow(reason = 'manual') {
    if (!sessionStarted || !activeSlot || state.gameOver || combat.gameOver) {
      pendingSaveReasons.clear();
      trailingSaveAt = null;
      return { ok: false, reason: 'no game' };
    }
    const snapshot = captureSnapshot({ town, combat, unitSystem, state, settings: SETTINGS, fog, scouting, camps, weather, shortages, morale, land, records, formations, savedGroups, tutorial });
    const summary = buildSummary(SETTINGS, snapshot);
    const record = makeRecord(SETTINGS, activeSlot, summary, snapshot);
    const result = writeSlot(SETTINGS, activeSlot, record);
    pendingSaveReasons.clear();
    trailingSaveAt = null;
    lastAutosaveReal = performance.now();
    if (!result.ok) {
      if (!saveErrorShown) {
        saveErrorShown = true;
        ui.notify('Could not save the game. The browser store may be full.', 'error');
      }
      return { ok: false, error: result.error };
    }
    saveErrorShown = false;
    return { ok: true, reason };
  }

  function processAutosave(nowReal) {
    if (!sessionStarted || state.gameOver || combat.gameOver) {
      pendingSaveReasons.clear();
      trailingSaveAt = null;
      return;
    }
    if (pendingSaveReasons.size > 0) {
      const urgent = [...pendingSaveReasons].some((reason) => reason !== 'death');
      const gap = SETTINGS.saves.deathAutosaveGapMs;
      if (urgent || nowReal - lastAutosaveReal >= gap) {
        saveNow([...pendingSaveReasons].join(','));
        return;
      }
      if (trailingSaveAt === null) trailingSaveAt = lastAutosaveReal + gap;
    }
    if (trailingSaveAt !== null && nowReal >= trailingSaveAt) {
      saveNow('death');
    }
  }

  function saveOnClose() {
    if (suppressCloseSave || !sessionStarted || state.gameOver || combat.gameOver || menuOpen) return;
    saveNow('close');
  }
  window.addEventListener('pagehide', saveOnClose);
  window.addEventListener('beforeunload', saveOnClose);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveOnClose();
  });

  function setBootRequest(request) {
    try {
      window.sessionStorage.setItem(bootKey, JSON.stringify(request));
    } catch {
      // Without session storage the reload opens the main menu.
    }
  }

  function clearBootRequest() {
    try {
      window.sessionStorage.removeItem(bootKey);
    } catch {
      // Ignore unavailable storage.
    }
  }

  function takeBootRequest() {
    try {
      const raw = window.sessionStorage.getItem(bootKey);
      if (raw === null) return null;
      window.sessionStorage.removeItem(bootKey);
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function reloadBoot(request) {
    suppressCloseSave = true;
    setBootRequest(request);
    window.location.reload();
  }

  function menuData(selectedSlot = null, message = null, messageTone = 'info') {
    const slots = listSlots(SETTINGS).map((slot) => ({
      ...slot,
      label: slotLabel(SETTINGS, slot.slot),
    }));
    const canResume = menuOpen && sessionStarted && !state.gameOver;
    saveMenu.show({
      slots,
      selectedSlot: selectedSlot || activeSlot,
      canResume,
      message,
      messageTone,
      // Update 13A: the menu shows the map of the current scene, the new-game map and the graphics switch.
      mapLabel: SETTINGS.map.label,
      newGameMapLabel: SETTINGS.maps[SETTINGS.newGameMap].label,
      lowGraphics,
      // Update 13B: the menu also shows the tutorial tick box and the sound controls.
      tutorialWanted: tutorial.wanted,
      audio: { music: audio.musicVolume, effects: audio.effectsVolume, muted: audio.muted },
    });
  }

  function finishStart(slotId) {
    activeSlot = slotId;
    sessionStarted = true;
    if (lowGraphics) {
      if (weather?.foliage) weather.foliage.castShadow = false;
      if (weather?.trunks) weather.trunks.castShadow = false;
      if (terrain?.props) terrain.props.castShadow = false;
    }
    menuOpen = false;
    gameOverSlot = null;
    pendingSaveReasons.clear();
    trailingSaveAt = null;
    lastSeenDay = currentDay();
    wasDirectControl = town.directControl;
    saveMenu.hide();
    ui.closeResearch();
    ui.closeHelp();
    ui.closeBuildMenu();
    ui.closeTopDetail();
    ui.clearAlerts();
    buildingAlertAt.clear();
    lastMinimapAt = -Infinity;
    ui.renderFormationEditor(null);
    resetCameraView();
    toggleIntelTest(false);
    toggleCampsTest(false);
    ui.updateCamps(camps.getSummary());
    refreshBuildCounts();
    ui.setBuildMode(null);
    state.landTool = null;
    records.syncMilestones();
    if (ui.isRecordsOpen()) ui.renderRecords();
    syncSelection();
    updateTimeUi();
    updateCursor();
    dayNightInfo = dayNight.apply(lights, town.time);
    fog.sightMult = weather.sightMult();
    fog.update(0, town.time, dayNightInfo.phase, town, unitSystem, true);
    weather.applyVisuals(0, { lights, camera: cameraRig });
    ui.updateTown({ ...town.getSummary(), phase: dayNightInfo.phase });
    ui.updateResearch(town.getResearchInfo());
    ui.updateCombat(combat.getStatus());
    weatherUiTick();
    refreshPanel();
  }

  function applyLoadedRecord(record, slotId) {
    applySnapshot(record.state, { town, combat, unitSystem, nav, state, scene, settings: SETTINGS, fog, scouting, camps, weather, shortages, morale, land, records, formations, savedGroups, tutorial });
    finishStart(slotId);
  }

  function startFreshGame(slotId, wantTutorial = false) {
    // A new game starts with no saved groups, custom formations or orders.
    savedGroups.clear();
    formations.resetAll();
    finishStart(slotId);
    // Update 13B: the tutorial is optional and chosen at New game.
    if (wantTutorial) tutorial.start();
    else tutorial.restore({ active: false, step: 0, done: false });
    saveNow('newGame');
  }

  function loadSlot(slotId) {
    const slot = readSlot(SETTINGS, slotId);
    if (slot.status !== 'ok') {
      menuData(slotId, slot.status === 'damaged'
        ? 'That save is damaged and its hidden backup is missing.'
        : 'That slot is empty.', 'error');
      return false;
    }
    if (!sessionStarted) {
      // Update 13A: a save made on another map (for example an old save on the test map) reloads
      // the page so the terrain and every map system are built for that save's map.
      if (recordMapId(SETTINGS, slot.record.state) !== SETTINGS.map.id) {
        reloadBoot({ action: 'load', slot: slotId });
        return true;
      }
      try {
        applyLoadedRecord(slot.record, slotId);
        return true;
      } catch (error) {
        console.error(error);
        clearBootRequest();
        window.location.reload();
        return false;
      }
    }
    reloadBoot({ action: 'load', slot: slotId });
    return true;
  }

  function showBootMenu(message = null, messageTone = 'info') {
    menuOpen = true;
    sessionStarted = false;
    activeSlot = null;
    menuData(null, message, messageTone);
  }

  function boot() {
    const request = takeBootRequest();
    if (request && request.action === 'new' && slotExists(request.slot)) {
      startFreshGame(request.slot, Boolean(request.tutorial));
      return;
    }
    if (request && request.action === 'load' && slotExists(request.slot)) {
      const slot = readSlot(SETTINGS, request.slot);
      if (slot.status === 'ok') {
        try {
          applyLoadedRecord(slot.record, request.slot);
          return;
        } catch (error) {
          console.error(error);
        }
      }
      showBootMenu(slot.status === 'damaged'
        ? 'That save is damaged and its hidden backup is missing.'
        : 'That save could not be loaded.', 'error');
      return;
    }
    showBootMenu();
  }

  function resumeGame() {
    if (!sessionStarted || state.gameOver) return;
    menuOpen = false;
    saveMenu.hide();
    updateTimeUi();
    syncSelection();
  }

  function handleOpenMenu() {
    if (state.gameOver) {
      showMenuAfterGameOver();
      return;
    }
    if (!sessionStarted) return;
    if (!menuOpen) saveNow('menu');
    ui.closeResearch();
    ui.closeHelp();
    ui.closeBuildMenu();
    ui.closeTopDetail();
    if (formations && formations.isEditorOpen()) closeFormationEditor();
    menuOpen = true;
    cancelDrag();
    if (state.buildMode) cancelBuildMode();
    menuData(activeSlot);
  }

  function showMenuAfterGameOver() {
    sessionStarted = false;
    menuOpen = true;
    ui.hideGameOver();
    menuData(null, 'That game is over. Its saves were deleted.', 'info');
  }

  function handleMenuNew(slotId) {
    if (!slotExists(slotId)) return;
    // Update 13B: the tutorial tick box is read when a new game starts.
    const wantTutorial = saveMenu.tutorialWanted !== false;
    if (!sessionStarted) {
      startFreshGame(slotId, wantTutorial);
      return;
    }
    reloadBoot({ action: 'new', slot: slotId, tutorial: wantTutorial });
  }

  function handleMenuContinue() {
    const slot = latestSlot(SETTINGS);
    if (!slot) {
      menuData(null, 'No saved game to continue.', 'error');
      return;
    }
    loadSlot(slot.slot);
  }

  function handleMenuLoad(slotId) {
    if (!slotExists(slotId)) return;
    loadSlot(slotId);
  }

  function handleMenuDelete(slotId) {
    if (!slotExists(slotId)) return;
    const wasActive = slotId === activeSlot;
    deleteSlot(SETTINGS, slotId);
    if (wasActive) {
      activeSlot = null;
      sessionStarted = false;
      clearBootRequest();
      suppressCloseSave = true;
      window.location.reload();
      return;
    }
    menuData(slotId, `${slotLabel(SETTINGS, slotId)} deleted.`);
  }

  function handleMenuExport(slotId) {
    const result = exportSlot(SETTINGS, slotId);
    if (!result.ok) {
      menuData(slotId, result.error, 'error');
      return;
    }
    const blob = new Blob([result.text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    anchor.href = url;
    anchor.download = `roman-rts-${slotId}-${stamp}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    menuData(slotId, `${slotLabel(SETTINGS, slotId)} exported as a save file.`);
  }

  function restoreRaw(key, value) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      // Ignore rollback errors.
    }
  }

  function readRaw(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function handleMenuImport(text, targetSlot) {
    const slotId = targetSlot && slotExists(targetSlot) ? targetSlot : slotIds(SETTINGS)[0];
    const parsed = parseImport(SETTINGS, text, slotId);
    if (!parsed.ok) {
      saveMenu.showMessage(`${parsed.error} Nothing was changed.`, 'error');
      return;
    }
    const slot = readSlot(SETTINGS, slotId);
    const previous = {
      main: slot.status !== 'empty' ? readRaw(mainKey(SETTINGS, slotId)) : null,
      backup: slot.status !== 'empty' ? readRaw(backupKey(SETTINGS, slotId)) : null,
    };
    const finishImport = () => {
      const result = writeSlot(SETTINGS, slotId, parsed.record);
      if (!result.ok) {
        restoreRaw(mainKey(SETTINGS, slotId), previous.main);
        restoreRaw(backupKey(SETTINGS, slotId), previous.backup);
        saveMenu.showMessage('Could not store the imported save. Nothing was changed.', 'error');
        return;
      }
      if (!sessionStarted) {
        if (recordMapId(SETTINGS, parsed.record.state) !== SETTINGS.map.id) {
          reloadBoot({ action: 'load', slot: slotId });
          return;
        }
        try {
          applyLoadedRecord(parsed.record, slotId);
        } catch (error) {
          console.error(error);
          restoreRaw(mainKey(SETTINGS, slotId), previous.main);
          restoreRaw(backupKey(SETTINGS, slotId), previous.backup);
          clearBootRequest();
          suppressCloseSave = true;
          window.location.reload();
        }
        return;
      }
      reloadBoot({ action: 'load', slot: slotId });
    };
    if (slot.status !== 'empty') {
      saveMenu.askConfirm(
        `Import this save into ${slotLabel(SETTINGS, slotId)}? The saved game there will be overwritten.`,
        finishImport,
      );
    } else {
      finishImport();
    }
  }

  function handleRestart() {
    const slots = listSlots(SETTINGS);
    const preferred = gameOverSlot && slots.find((slot) => slot.slot === gameOverSlot && slot.status === 'empty');
    const target = preferred || slots.find((slot) => slot.status === 'empty') || slots[0];
    if (!target) {
      suppressCloseSave = true;
      clearBootRequest();
      window.location.reload();
      return;
    }
    reloadBoot({ action: 'new', slot: target.slot, tutorial: tutorial.wanted });
  }

  function worldToScreenPoint(x, z, lift = 1) {
    projected.set(x, terrain.heightAt(x, z) + lift, z).project(cameraRig.camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
      visible: projected.z > -1 && projected.z < 1,
    };
  }

  // ---------- Resize and frame loop ----------

  function onResize() {
    const width = window.innerWidth;
    const height = Math.max(1, window.innerHeight);
    renderer.setPixelRatio(activePixelRatio());
    renderer.setSize(width, height, false);
    cameraRig.resize(width / height);
  }
  window.addEventListener('resize', onResize);

  // Update 13A: low graphics for Chromebooks and slower laptops. Lowers the pixel ratio, turns off
  // sun shadows, drops the haze and uses fewer weather particles. Saved in this browser.
  function setLowGraphics(on) {
    lowGraphics = Boolean(on);
    SETTINGS.graphics.lowGraphics = lowGraphics;
    writeLowGraphics(lowGraphics);
    renderer.setPixelRatio(activePixelRatio());
    renderer.setSize(window.innerWidth, Math.max(1, window.innerHeight), false);
    lights.sun.castShadow = !lowGraphics;
    if (weather?.foliage) weather.foliage.castShadow = !lowGraphics;
    if (weather?.trunks) weather.trunks.castShadow = !lowGraphics;
    if (terrain?.props) terrain.props.castShadow = !lowGraphics;
    if (saveMenu && saveMenu.visible) menuData(activeSlot);
  }

  refreshBuildCounts();
  ui.setBuildMode(null);
  ui.updateTown({ ...town.getSummary(), phase: dayNight.phaseLabel(town.time) });
  ui.updateResearch(town.getResearchInfo());
  ui.updateCombat(combat.getStatus());
  ui.updateCamps(camps.getSummary());
  weatherUiTick();
  ui.updateTime({ paused: timePaused, speed: gameSpeed });
  syncSelection();
  updateCursor();

  let lastTime = performance.now();
  let fps = 0;
  let fpsFrames = 0;
  let fpsTime = 0;

  boot();

  function frame(now) {
    const rawDt = Math.max(0, (now - lastTime) / 1000);
    const dt = Math.min(SETTINGS.rendering.maxDeltaSeconds, rawDt);
    lastTime = now;

    fpsFrames += 1;
    fpsTime += rawDt;
    if (fpsTime >= 0.5) {
      fps = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0;
      fpsTime = 0;
    }

    // The camera always uses real time, so you can look around while paused (not while the editor is open).
    const editorOpen = Boolean(formations && formations.isEditorOpen());
    if (!menuOpen && !editorOpen) {
      const pan = input.getPanVector();
      const rotate = input.getRotateVector();
      cameraRig.update(dt, pan, rotate);
      // Update 13B: moving the camera by hand completes the tutorial camera step.
      if (pan.x || pan.z || rotate) tutorial.notify('camera');
    }
    ui.updateCompass(cameraRig.yawDeg);
    if (!menuOpen && !state.gameOver) {
      // Update 14: the game pauses while the custom formation editor is open.
      const gameDt = timePaused || editorOpen ? 0 : dt * gameSpeed;
      if (gameDt > 0) {
        town.update(gameDt);
        weather.update(gameDt);
        land.update(gameDt);
        // Orders and formation slots are worked out before combat and movement read them.
        formations.update(gameDt, town.time);
        combat.update(gameDt);
        scouting.update(gameDt, dayNight.phaseLabel(town.time));
        if (wasDirectControl && !town.directControl) {
          wasDirectControl = false;
          handleDirectControlLost();
        }
        unitSystem.update(gameDt, state.buildings);
      }
      const day = currentDay();
      if (day !== lastSeenDay) {
        lastSeenDay = day;
        if (sessionStarted && !state.gameOver) queueAutosave('day');
      }
      processAutosave(now);
    }
    if (state.buildMode) refreshPreview();

    dayNightInfo = dayNight.apply(lights, town.time);
    fog.sightMult = weather.sightMult();
    const runningNow = !menuOpen && !state.gameOver && !timePaused && !editorOpen;
    if (runningNow) {
      fog.update(dt * gameSpeed, town.time, dayNightInfo.phase, town, unitSystem);
    } else {
      fog.update(0, town.time, dayNightInfo.phase, town, unitSystem);
    }
    // Simple weather looks: sky, ground, trees, rain, snow, flood water, flames and tracks.
    weather.applyVisuals(runningNow ? dt * gameSpeed : 0, {
      lights, camera: cameraRig,
    });
    // Update 13B: work noises while a site is being built, then music and weather ambience.
    if (runningNow) {
      workSoundTimer -= dt * gameSpeed;
      if (workSoundTimer <= 0) {
        workSoundTimer = (SETTINGS.audio.workGapSeconds || 1.1) * (0.75 + Math.random() * 0.6);
        if (sessionStarted && state.buildings.some((b) => !b.completed)) audio.play('work', { volume: 0.8 });
      }
    }
    audio.update({
      weatherKind: weather.getSummary().current || 'clear',
      inGame: sessionStarted && !state.gameOver,
      battle: Boolean(combat.attackInProgress),
      menu: menuOpen || !sessionStarted || state.gameOver,
    });
    syncCampVisibility();
    if (intelTestOn) ui.updateIntel({ active: true, text: scouting.readoutText() });
    if (showCampsOn) ui.updateCampsReadout(true, camps.readoutText());
    ui.updateTown({ ...town.getSummary(), phase: dayNightInfo.phase });
    ui.updateResearch(town.getResearchInfo());
    ui.updateCombat(combat.getStatus());
    ui.updateScouting(scouting.playerReport);
    ui.updateCamps(camps.getSummary());
    weatherUiTick();
    refreshPanel();
    if (!menuOpen && now - lastMinimapAt >= SETTINGS.ui.minimapUpdateMs) {
      lastMinimapAt = now;
      ui.drawMinimap({
        terrain,
        fog,
        buildings: state.buildings,
        camps: camps.living().filter((camp) => campKnownAt(camp)).map((camp) => ({ x: camp.x, z: camp.z })),
        units: unitSystem.units,
        camera: { x: cameraRig.target.x, z: cameraRig.target.z, yawRad: cameraRig.yaw },
      });
    }
    combat.updateHealthBars(cameraRig.camera);

    renderer.render(scene, cameraRig.camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Read-only hook for automated checks. It is only added with ?debug in the URL.
  if (new URLSearchParams(window.location.search).has('debug')) {
    window.__rts = {
      state, unitSystem, town, combat, nav, terrain, cameraRig, preview, buildGrid, input,
      renderer, scene, settings: SETTINGS, ui, destroyBuilding: removeBuilding,
      // Update 13B test helpers: sound state and tutorial state.
      audio, tutorial,
      getAudio: () => audio.unlockInfo(),
      getTutorial: () => tutorial.info(),
      // Update 13A test helpers.
      mapId: SETTINGS.map.id,
      setLowGraphics: (on) => setLowGraphics(on),
      getLowGraphics: () => lowGraphics,
      fog, scouting, toggleIntelTest, camps, toggleCampsTest, weather, shortages, morale, courage: morale.courage,
      land, records, toggleLandTool, attemptTreeMark,
      // Update 14 test helpers.
      formations, savedGroups,
      orderSelected: (order, opts) => formations.orderSelected(order, opts),
      describeOrders: () => formations.describeSelection(selectedSoldierUnits()),
      jumpTier: (tier) => town.testJumpTier(tier),
      upgradeBuilding: (building) => town.upgradeBuilding(building),
      sendHorsesHome: (units) => town.sendHorseHome(units),
      moraleUiTick: () => moraleUiTick(),
      nextSeason: () => handleNextSeason(),
      setWeather: (type) => handleSetWeather(type),
      openResearch: () => ui.openResearch(),
      closeResearch: () => ui.closeResearch(),
      // Update 13 test helpers.
      saveGroup: (n) => saveGroup(n),
      recallGroup: (n) => recallGroup(n),
      selectAllTroops: () => selectAllTroops(),
      selectSameTypeOnScreen: (unit) => selectSameTypeOnScreen(unit),
      jumpToAlert: (x, z) => jumpToAlert(x, z),
      resetCameraView: () => resetCameraView(),
      orderScoutLook: (x, z) => scouting.orderLook(selectedScouts(), x, z),
      worldToScreen: (x, z, lift = 1) => worldToScreenPoint(x, z, lift),
      unitScreen: (id) => {
        const unit = unitSystem.units.find((entry) => entry.id === id);
        return unit ? unitScreenPosition(unit) : null;
      },
      getSelection: () => [...state.selection],
      // Test-only: check a placement at world coordinates through the normal preview path.
      checkAt: (type, x, z, rot = 0) => {
        if (!SETTINGS.buildings.types[type]) return { ok: false, reason: 'Unknown building.' };
        const hallTier = type === 'townHall' ? town.hallBuildTier() : null;
        if (preview.type !== type) preview.setType(type);
        const result = preview.update(x, z, state.buildings, town.checkBuild(type, hallTier), rot);
        preview.hide();
        return result;
      },
      // Test-only: place a building at world coordinates through the normal placement path.
      placeAt: (type, x, z, rot = 0) => {
        if (state.gameOver) return { ok: false, reason: 'The game is over.' };
        if (!SETTINGS.buildings.types[type]) return { ok: false, reason: 'Unknown building.' };
        const hallTier = type === 'townHall' ? town.hallBuildTier() : null;
        if (preview.type !== type) preview.setType(type);
        const result = preview.update(
          x, z, state.buildings, town.checkBuild(type, hallTier), rot,
        );
        preview.hide();
        state.previewResult = result;
        if (!result.ok) return result;
        const building = createPlacedBuilding(type, result, SETTINGS);
        building.group.userData.building = building;
        if (type === 'townHall') building.tier = hallTier || 1;
        town.registerBuilding(building);
        town.payCost(type, hallTier);
        scene.add(building.group);
        state.counts[type] += 1;
        nav.setBuildings(state.buildings);
        unitSystem.onBuildingsChanged(state.buildings, nav);
        land?.onBuildingPlaced(building);
        refreshBuildCounts();
        audio.play('build-start');
        tutorial.notify('buildPlaced', { type });
        state.selectedBuilding = building;
        state.selection.clear();
        syncSelection();
        return { ok: true, building, uid: building.uid };
      },
      selectedSoldiers: () => selectedSoldierUnits(),
      orderReturnSoldiers: () => town.orderReturnToWork(selectedSoldierUnits()),
      trainSoldier: (typeId) => (state.selectedBuilding ? town.trainSoldier(state.selectedBuilding, typeId) : null),
      getFps: () => fps,
      dayNight, lights, saveMenu, saveNow,
      getTime: () => ({
        paused: timePaused, speed: gameSpeed, menuOpen, activeSlot, sessionStarted, gameOverSlot,
      }),
      getLighting: () => dayNightInfo,
      getSlots: () => listSlots(SETTINGS),
      openMenu: () => handleOpenMenu(),
      loadSlot: (slotId) => loadSlot(slotId),
      currentDay: () => currentDay(),
      raidSoldiers: (mode, campId = null) => orderRaidSelected(mode, campId),
      retreatSoldiers: () => orderRetreatSelected(),
      showCamps: () => toggleCampsTest(),
      advanceCampStage: () => camps.advanceAllStage(),
      provokeEarlyAttack: (reason) => combat.provokeEarlyAttack(reason),
      pickCampAt,
      capture: () => captureSnapshot({ town, combat, unitSystem, state, settings: SETTINGS, fog, scouting, camps, weather, shortages, morale, land, records, formations, savedGroups, tutorial }),
    };
  }
}

// Update 13A: startGame is async because it loads the real terrain files before the first frame.
startGame().catch((error) => {
  console.error(error);
  showFatal(error instanceof Error ? error.message : String(error));
});
