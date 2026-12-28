// All page text and controls outside the 3D view.
function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function floorAmount(value) {
  return String(Math.round(value + 1e-6));
}

function formatRate(value) {
  return Number(value.toFixed(1)).toString();
}

function formatCost(value) {
  const cost = value && value.cost ? value.cost : value;
  return Object.entries(cost || {})
    .map(([resource, amount]) => `${amount} ${resource}`)
    .join(' + ');
}

export class UI {
  constructor(settings, callbacks = {}) {
    this.settings = settings;
    this.cb = typeof callbacks === 'function' ? { onBuildSelect: callbacks } : callbacks;
    this.activeType = null;
    this.counts = {};
    this.panelMode = 'none';
    this.controlsKey = null;

    this.researchScreen = document.getElementById('research-screen');
    this.researchOpenBtn = document.getElementById('research-open-btn');
    this.researchCloseBtn = document.getElementById('research-close-btn');
    this.researchSummary = document.getElementById('research-summary');
    this.researchUpgrade = document.getElementById('research-upgrade');
    this.researchTable = document.getElementById('research-table');
    this.researchOpen = false;
    this.researchLastKey = null;

    this.noticeEl = document.getElementById('notice');
    this.placementBanner = document.getElementById('placement-banner');
    this.placementTitle = document.getElementById('placement-title');
    this.selectionLabel = document.getElementById('selection-label');
    this.selectionTitle = document.getElementById('selection-title');
    this.selectionHint = document.getElementById('selection-hint');
    this.selectionCard = document.getElementById('selection-card');
    this.buildingControls = document.getElementById('building-controls');
    this.scoutControls = document.getElementById('scout-controls');
    this.scoutStatus = document.getElementById('scout-status');
    this.soldierControls = document.getElementById('soldier-controls');
    this.soldierStatus = document.getElementById('soldier-status');
    this.soldierReturnBtn = this.soldierControls ? this.soldierControls.querySelector('[data-action="return-soldiers"]') : null;
    this.soldierRetreatBtn = this.soldierControls ? this.soldierControls.querySelector('[data-action="retreat"]') : null;
    this.soldierHorsesBtn = this.soldierControls ? this.soldierControls.querySelector('[data-action="send-horses-home"]') : null;
    this.soldierKey = null;
    this.intelReadout = document.getElementById('intel-readout');
    this.intelBtn = document.querySelector('.test-btn[data-test="intel"]');
    this.campsReadout = document.getElementById('camps-readout');
    this.showCampsBtn = document.querySelector('.test-btn[data-test="showCamps"]');
    this.campStageBtn = document.querySelector('.test-btn[data-test="campStage"]');
    // Update 8: season, weather and shortage elements.
    this.weatherWarning = document.getElementById('weather-warning');
    this.weatherBtns = Array.from(document.querySelectorAll('.test-btn[data-weather]'));
    // Update 9: morale elements.
    this.groupBars = document.getElementById('group-bars');
    this.courageKey = null;
    this.moraleKey = null;
    this.followControls = document.getElementById('follow-controls');
    this.followBtn = this.followControls ? this.followControls.querySelector('[data-action="follow"]') : null;
    this.dismissBtn = this.followControls ? this.followControls.querySelector('[data-action="dismiss"]') : null;
    this.followerSummary = document.getElementById('follower-summary');
    this.followerList = document.getElementById('follower-list');
    this.followerKey = null;
    this.attackWarning = document.getElementById('attack-warning');
    this.gameOverEl = document.getElementById('game-over');
    this.gameOverReason = document.getElementById('game-over-reason');
    this.restartBtn = document.getElementById('restart-btn');
    this.gameOverMenuBtn = document.getElementById('game-over-menu-btn');
    this.timeState = document.getElementById('time-state');
    this.pauseBtn = document.getElementById('pause-btn');
    this.menuOpenBtn = document.getElementById('menu-open-btn');
    this.speedBtns = Array.from(document.querySelectorAll('.time-btn[data-speed]'));
    this.testButtons = Array.from(document.querySelectorAll('.test-btn'));
    this.testFps = document.getElementById('hud-fps');
    this.testUnits = document.getElementById('hud-units');
    this.placementRotation = document.getElementById('placement-rotation');
    this.selectionBox = document.getElementById('selection-box');
    this.noticeTimer = null;
    this.noticeSeq = 0;
    this.buildRotation = 0;

    this.hud = {
      day: document.getElementById('hud-day'),
      phase: document.getElementById('hud-phase'),
      tier: document.getElementById('hud-tier'),
      researchMini: document.getElementById('hud-research'),
      resources: {},
      civTotal: document.getElementById('hud-civ-total'),
      civFree: document.getElementById('hud-civ-free'),
      beds: document.getElementById('hud-beds'),
      homeless: document.getElementById('hud-homeless'),
      militia: document.getElementById('hud-militia'),
      soldiers: document.getElementById('hud-soldiers'),
      wounded: document.getElementById('hud-wounded'),
      camps: document.getElementById('hud-camps'),
      anger: document.getElementById('hud-anger'),
      angerFill: document.getElementById('hud-anger-fill'),
      angerBar: document.getElementById('hud-anger-bar'),
      season: document.getElementById('hud-season'),
      seasonDay: document.getElementById('hud-season-day'),
      seasonLen: document.getElementById('hud-season-len'),
      weather: document.getElementById('hud-weather'),
      weatherBadge: document.getElementById('hud-weather-badge'),
      spirit: document.getElementById('hud-spirit'),
      spiritLevel: document.getElementById('hud-spirit-level'),
      spiritWork: document.getElementById('hud-spirit-work'),
      spiritUp: document.getElementById('hud-spirit-up'),
      spiritDown: document.getElementById('hud-spirit-down'),
      election: document.getElementById('hud-election'),
      courageList: document.getElementById('hud-courage-list'),
      shortages: document.getElementById('hud-shortages'),
    };
    for (const key of Object.keys(this.settings.town.resources)) {
      this.hud.resources[key] = {
        row: document.getElementById(`res-row-${key}`),
        amount: document.getElementById(`hud-${key}`),
        cap: document.getElementById(`hud-${key}-cap`),
        use: document.getElementById(`hud-${key}-use`),
      };
    }
    if (this.hud.researchMini) this.hud.researchMini.hidden = true;

    this.buttons = Array.from(document.querySelectorAll('.build-btn'));
    this.buttonsByType = new Map();
    for (const button of this.buttons) {
      const type = button.dataset.building;
      this.buttonsByType.set(type, button);
      button.addEventListener('click', () => {
        button.blur();
        this.cb.onBuildSelect?.(type);
      });
    }

    this.buildingControls.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (!button || button.disabled) return;
      button.blur();
      const action = button.dataset.action;
      if (action === 'assign') this.cb.onAssignWorker?.();
      else if (action === 'unassign') this.cb.onUnassignWorker?.();
      else if (action === 'job-up') this.cb.onMoveJob?.(button.dataset.job, -1);
      else if (action === 'job-down') this.cb.onMoveJob?.(button.dataset.job, 1);
      else if (action === 'repair-add') this.cb.onAssignRepairer?.();
      else if (action === 'repair-remove') this.cb.onUnassignRepairer?.();
      else if (action === 'call-tools') this.cb.onCallToArms?.('tools');
      else if (action === 'call-spears') this.cb.onCallToArms?.('spears');
      else if (action === 'stand-down') this.cb.onStandDown?.();
      else if (action === 'train-scout') this.cb.onTrainScout?.();
      else if (action === 'train-soldier') this.cb.onTrainSoldier?.(button.dataset.soldier);
      else if (action === 'open-sluice') this.cb.onOpenSluiceBuilding?.();
      else if (action === 'upgrade-building') this.cb.onUpgradeBuilding?.();
    });
    this.landToolBtn = document.querySelector('.test-btn[data-test="markTrees"]');
    this.stoneTestBtn = document.querySelector('.test-btn[data-test="stoneTest"]');

    if (this.scoutControls) {
      this.scoutControls.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button || button.disabled) return;
        button.blur();
        const action = button.dataset.action;
        if (action === 'careful' || action === 'quick') this.cb.onScoutMode?.(action);
        else if (action === 'recall') this.cb.onScoutRecall?.();
      });
    }

    if (this.followControls) {
      this.followControls.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button || button.disabled) return;
        button.blur();
        if (button.dataset.action === 'follow') this.cb.onAskFollow?.();
        else if (button.dataset.action === 'dismiss') this.cb.onDismissFollowers?.();
      });
    }

    if (this.soldierControls) {
      this.soldierControls.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button || button.disabled) return;
        button.blur();
        if (button.dataset.action === 'return-soldiers') this.cb.onReturnSoldiers?.();
        else if (button.dataset.action === 'raid') this.cb.onRaidSoldiers?.(button.dataset.mode);
        else if (button.dataset.action === 'retreat') this.cb.onRetreatSoldiers?.();
        else if (button.dataset.action === 'send-horses-home') this.cb.onSendHorsesHome?.();
      });
    }

    for (const button of this.testButtons) {
      button.addEventListener('click', () => {
        button.blur();
        if (button.dataset.test === 'attack') this.cb.onStartAttack?.();
        else if (button.dataset.test === 'spawn300') this.cb.onSpawnStress?.();
        else if (button.dataset.test === 'resources') this.cb.onGiveResources?.();
        else if (button.dataset.test === 'intel') this.cb.onToggleIntel?.();
        else if (button.dataset.test === 'showCamps') this.cb.onShowCamps?.();
        else if (button.dataset.test === 'campStage') this.cb.onAdvanceCampStage?.();
        else if (button.dataset.test === 'season') this.cb.onNextSeason?.();
        else if (button.dataset.test === 'weather') this.cb.onSetWeather?.(button.dataset.weather);
        else if (button.dataset.test === 'spiritUp') this.cb.onRaiseSpirit?.();
        else if (button.dataset.test === 'spiritDown') this.cb.onLowerSpirit?.();
        else if (button.dataset.test === 'breakGroup') this.cb.onBreakGroup?.();
        else if (button.dataset.test === 'removeKing') this.cb.onRemoveKing?.();
        // Update 10: land works.
        else if (button.dataset.test === 'markTrees') this.cb.onLandTool?.('trees');
        else if (button.dataset.test === 'giveDirt') this.cb.onGiveDirt?.();
        else if (button.dataset.test === 'openSluice') this.cb.onOpenSluice?.();
        else if (button.dataset.test === 'washBridge') this.cb.onWashBridge?.();
        else if (button.dataset.test === 'stoneTest') this.cb.onToggleStoneTest?.();
        else if (button.dataset.test === 'tier4') this.cb.onJumpTier?.(4);
        else if (button.dataset.test === 'tier5') this.cb.onJumpTier?.(5);
        else if (button.dataset.test === 'tier6') this.cb.onJumpTier?.(6);
        else if (button.dataset.test === 'tier7') this.cb.onJumpTier?.(7);
        else if (button.dataset.test === 'siegeAttack') this.cb.onSiegeAttack?.();
      });
    }

    if (this.researchOpenBtn) {
      this.researchOpenBtn.addEventListener('click', () => {
        this.researchOpenBtn.blur();
        this.openResearch();
      });
    }
    if (this.researchCloseBtn) {
      this.researchCloseBtn.addEventListener('click', () => {
        this.researchCloseBtn.blur();
        this.closeResearch();
      });
    }
    if (this.researchScreen) {
      this.researchScreen.addEventListener('click', (event) => {
        if (event.target === this.researchScreen) {
          this.closeResearch();
          return;
        }
        const button = event.target.closest('button');
        if (!button || button.disabled) return;
        button.blur();
        if (button.dataset.research) {
          this.cb.onStartResearch?.(button.dataset.research);
        } else if (button.dataset.action === 'upgrade-hall') {
          this.cb.onUpgradeHall?.();
        }
      });
    }

    if (this.restartBtn) {
      this.restartBtn.addEventListener('click', () => {
        this.restartBtn.blur();
        this.cb.onRestart?.();
      });
    }

    if (this.gameOverMenuBtn) {
      this.gameOverMenuBtn.addEventListener('click', () => {
        this.gameOverMenuBtn.blur();
        this.cb.onOpenMenu?.();
      });
    }

    if (this.pauseBtn) {
      this.pauseBtn.addEventListener('click', () => {
        this.pauseBtn.blur();
        this.cb.onTogglePause?.();
      });
    }

    for (const button of this.speedBtns) {
      button.addEventListener('click', () => {
        button.blur();
        this.cb.onSetSpeed?.(Number(button.dataset.speed));
      });
    }

    if (this.menuOpenBtn) {
      this.menuOpenBtn.addEventListener('click', () => {
        this.menuOpenBtn.blur();
        this.cb.onOpenMenu?.();
      });
    }
  }

  // ---------- Town stores, people and day ----------

  updateTown(info) {
    setText(this.hud.day, String(info.day));
    if (info.phase) setText(this.hud.phase, info.phase);
    const shownTier = info.hallTier || info.maxTier || 1;
    setText(this.hud.tier, String(shownTier));
    for (const [resource, els] of Object.entries(this.hud.resources)) {
      if (!els) continue;
      const value = info.resources[resource] ?? 0;
      const cap = info.caps[resource] ?? 0;
      setText(els.amount, floorAmount(value));
      setText(els.cap, `/ ${floorAmount(cap)}`);
      if (els.row) {
        const revealed = info.revealedResources ? Boolean(info.revealedResources[resource]) : (resource === 'wood' || resource === 'food' || resource === 'water');
        els.row.hidden = !revealed;
      }
    }
    if (this.hud.resources.food?.use) setText(this.hud.resources.food.use, `use ${formatRate(info.foodUsePerDay)} / day`);
    if (this.hud.resources.water?.use) setText(this.hud.resources.water.use, `use ${formatRate(info.waterUsePerDay)} / day`);
    if (this.hud.researchMini) {
      const active = info.research?.activeId
        ? this.settings.research.items.find((item) => item.id === info.research.activeId) : null;
      if (active) {
        setText(this.hud.researchMini, `Researching: ${active.name} · ${Math.ceil(info.research.remaining || 0)}s`);
        this.hud.researchMini.hidden = false;
      } else {
        this.hud.researchMini.hidden = true;
      }
    }
    setText(this.hud.civTotal, String(info.civilians.total));
    setText(this.hud.civFree, String(info.civilians.free));
    setText(this.hud.beds, String(info.housing.beds));
    setText(this.hud.homeless, String(info.housing.homeless));
    const militia = info.militia || { count: 0, wounded: 0 };
    setText(this.hud.militia, String(militia.count));
    setText(this.hud.soldiers, String(info.soldiers?.total || 0));
    setText(this.hud.wounded, String(militia.wounded));
  }

  // ---------- Romans, warnings and test readouts ----------

  updateCombat(info) {
    if (this.attackWarning) {
      if (info.warningActive && info.warningText) {
        setText(this.attackWarning, info.warningText);
        this.attackWarning.dataset.tone = info.warningTone || 'warning';
        this.attackWarning.hidden = false;
      } else if (!this.attackWarning.hidden) {
        this.attackWarning.hidden = true;
      }
    }
  }

  updateTestInfo({ fps = 0, units = 0 } = {}) {
    setText(this.testFps, String(fps));
    setText(this.testUnits, String(units));
  }

  // Update 7: camp count, army room and the Roman anger meter.
  updateCamps(summary) {
    if (!summary || !this.hud) return;
    if (this.hud.camps) {
      const label = summary.count === 1 ? 'camp' : 'camps';
      setText(this.hud.camps, `${summary.count} ${label} · room ${summary.capacity}`);
    }
    setText(this.hud.anger, String(summary.anger));
    if (this.hud.angerFill) {
      const pct = Math.max(0, Math.min(100, (summary.anger / Math.max(1, summary.angerMax)) * 100));
      this.hud.angerFill.style.width = `${pct.toFixed(0)}%`;
    }
    if (this.hud.angerBar) {
      const level = summary.anger >= 80 ? 'high' : summary.anger >= 40 ? 'mid' : 'low';
      if (this.hud.angerBar.dataset.level !== level) this.hud.angerBar.dataset.level = level;
    }
  }

  updateCampsReadout(active = false, text = '') {
    if (this.showCampsBtn) {
      this.showCampsBtn.classList.toggle('is-active', active);
      this.showCampsBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      setText(this.showCampsBtn, active ? 'Hide camps' : 'Show camps');
    }
    if (this.campsReadout) {
      this.campsReadout.hidden = !active;
      if (active) setText(this.campsReadout, text);
    }
  }

  // Update 8: season, weather, forecast warnings, spirit and shortage lines.
  updateWeather(info, shortages) {
    if (!info || !this.hud) return;
    setText(this.hud.season, info.season || 'Spring');
    setText(this.hud.seasonDay, String(info.seasonDay || 1));
    setText(this.hud.seasonLen, String(info.daysEach || 6));
    setText(this.hud.weather, info.weatherLabel || 'Clear');
    if (this.hud.weatherBadge) {
      const kind = info.pending ? info.pending.type : info.current;
      if (this.hud.weatherBadge.dataset.weather !== kind) this.hud.weatherBadge.dataset.weather = kind;
    }
    for (const button of this.weatherBtns) {
      const active = button.dataset.weather === info.current;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (this.weatherWarning) {
      const text = info.warningText || info.alertText;
      if (text) {
        setText(this.weatherWarning, text);
        const tone = info.pending ? 'warning' : (info.current === 'flood' || info.current === 'wildfire') ? 'danger' : 'info';
        this.weatherWarning.dataset.tone = tone;
        this.weatherWarning.hidden = false;
      } else if (!this.weatherWarning.hidden) {
        this.weatherWarning.hidden = true;
      }
    }
    if (shortages) {
      setText(this.hud.spirit, String(shortages.spirit));
      if (this.hud.shortages) {
        setText(this.hud.shortages, shortages.text);
        if (this.hud.shortages.dataset.level !== shortages.level) this.hud.shortages.dataset.level = shortages.level;
      }
      const woodUse = this.hud.resources.wood?.use;
      if (woodUse) {
        setText(woodUse, shortages.firewoodPerDay > 0 ? `fuel ${formatRate(shortages.firewoodPerDay)} / day` : '');
      }
    }
  }

  // Update 9: town spirit with its list, courage bars, leaders and elections.
  updateMorale(info, groups = []) {
    if (!info || !this.hud) return;
    setText(this.hud.spirit, String(info.spiritInt));
    if (this.hud.spiritLevel) {
      setText(this.hud.spiritLevel, info.level || 'Steady');
      const levels = this.settings.morale.spirit.levels;
      const lvl = info.spiritInt >= levels.highAt ? 'high' : info.spiritInt >= levels.lowAt ? 'steady' : 'low';
      if (this.hud.spiritLevel.dataset.level !== lvl) this.hud.spiritLevel.dataset.level = lvl;
    }
    if (this.hud.spiritWork) setText(this.hud.spiritWork, `work ×${formatRate(info.workMult || 1)}`);
    const fmt = (i) => `${i.label} ${i.delta > 0 ? '+' : '−'}${Math.abs(i.delta)}${i.perDay ? '/day' : ''}`;
    if (this.hud.spiritUp) {
      setText(this.hud.spiritUp, info.raises && info.raises.length
        ? `Raising: ${info.raises.map(fmt).join(' · ')}` : 'Raising: nothing yet');
    }
    if (this.hud.spiritDown) {
      setText(this.hud.spiritDown, info.lowers && info.lowers.length
        ? `Lowering: ${info.lowers.map(fmt).join(' · ')}` : 'Lowering: nothing');
    }
    if (this.hud.election) {
      const lines = [];
      if (info.kingElection) {
        const days = Math.max(0, Math.ceil(info.kingElection.daysLeft));
        const cand = (info.kingElection.candidates || []).map((c) => `${c.name} (${c.score}: ${c.reason})`).join(' · ');
        lines.push(`King election in ${days} ${days === 1 ? 'day' : 'days'}${cand ? `: ${cand}` : ''}`);
      }
      if (info.romanGeneralElection) {
        const days = Math.max(0, Math.ceil(info.romanGeneralElection.daysLeft));
        lines.push(`Romans choose a new general in ${days} ${days === 1 ? 'day' : 'days'}`);
      }
      if (info.lastElection) {
        const le = info.lastElection;
        const beat = le.runnerUps && le.runnerUps.length
          ? ` · beat ${le.runnerUps.map((c) => `${c.name} (${c.score})`).join(', ')}` : '';
        lines.push(`Elected ${le.winnerName} as King: renown ${le.score} (${le.reason})${beat}`);
      } else if (info.noKing && !info.kingElection) {
        lines.push('No King. Battle orders and town work carry on, but no one can be asked to follow.');
      }
      setText(this.hud.election, lines.join(' · '));
      this.hud.election.hidden = lines.length === 0;
    }
    // Group courage list in the town panel.
    if (this.hud.courageList) {
      const key = groups.map((g) => `${g.id}:${g.state}:${g.courage}:${g.count}:${g.label}`).join('|');
      if (key !== this.courageKey) {
        this.courageKey = key;
        this.hud.courageList.textContent = '';
        for (const g of groups) this.hud.courageList.appendChild(this._courageRow(g));
      }
    }
    // Simple courage bars above each group leader in the world.
    if (this.groupBars) {
      const worldKey = groups.map((g) => `${g.id}:${g.state}:${g.courage}:${g.label}:${g.leaderLabel}:${g.side}`).join('|');
      if (worldKey !== this.moraleKey) {
        this.moraleKey = worldKey;
        this.groupBars.textContent = '';
        for (const g of groups) this.groupBars.appendChild(this._groupBar(g));
      }
      const bars = this.groupBars.children;
      for (let i = 0; i < bars.length && i < groups.length; i++) {
        const bar = bars[i];
        const g = groups[i];
        if (g.screen) {
          bar.hidden = false;
          bar.style.left = `${Math.round(g.screen.x)}px`;
          bar.style.top = `${Math.round(g.screen.y)}px`;
        } else {
          bar.hidden = true;
        }
      }
    }
  }

  _courageRow(g) {
    const row = document.createElement('div');
    row.className = 'courage-row';
    row.dataset.state = g.state;
    row.dataset.side = g.side;
    const name = document.createElement('span');
    name.className = 'courage-name';
    name.textContent = g.side === 'roman' ? `${g.label} · ${g.leaderLabel}` : g.label;
    const bar = document.createElement('span');
    bar.className = 'courage-bar';
    const fill = document.createElement('span');
    fill.className = 'courage-fill';
    fill.style.width = `${Math.max(0, Math.min(100, g.courage))}%`;
    bar.appendChild(fill);
    const state = document.createElement('span');
    state.className = 'courage-state';
    state.textContent = `${g.stateLabel} ${g.courage}`;
    row.append(name, bar, state);
    return row;
  }

  _groupBar(g) {
    const el = document.createElement('div');
    el.className = 'group-bar';
    el.dataset.state = g.state;
    el.dataset.side = g.side;
    const label = document.createElement('span');
    label.className = 'group-bar-label';
    label.textContent = g.side === 'roman' ? `${g.leaderLabel} · ${g.stateLabel}` : `${g.label} · ${g.stateLabel}`;
    const track = document.createElement('span');
    track.className = 'courage-bar';
    const fill = document.createElement('span');
    fill.className = 'courage-fill';
    fill.style.width = `${Math.max(0, Math.min(100, g.courage))}%`;
    track.appendChild(fill);
    el.append(label, track);
    return el;
  }

  updateIntel({ active = false, text = '' } = {}) {
    if (this.intelBtn) {
      this.intelBtn.classList.toggle('is-active', active);
      this.intelBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      setText(this.intelBtn, active ? 'Hide intel' : 'Show intel');
    }
    if (this.intelReadout) {
      this.intelReadout.hidden = !active;
      if (active) setText(this.intelReadout, text);
    }
  }

  updateTime({ paused = false, speed = 1 } = {}) {
    if (this.pauseBtn) {
      setText(this.pauseBtn, paused ? 'Resume' : 'Pause');
      this.pauseBtn.classList.toggle('is-paused', paused);
      this.pauseBtn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    }
    for (const button of this.speedBtns) {
      const value = Number(button.dataset.speed);
      const active = value === speed && !paused;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', value === speed ? 'true' : 'false');
    }
    setText(this.timeState, paused ? `Paused · ${speed}x` : `${speed}x speed`);
  }

  showGameOver(reason) {
    if (this.attackWarning) this.attackWarning.hidden = true;
    if (!this.gameOverEl) return;
    setText(this.gameOverReason, reason || 'The town has fallen.');
    this.gameOverEl.hidden = false;
    if (this.restartBtn) this.restartBtn.focus();
  }

  hideGameOver() {
    if (this.gameOverEl) this.gameOverEl.hidden = true;
  }

  // ---------- Research screen ----------

  openResearch() {
    if (!this.researchScreen) return;
    this.researchScreen.hidden = false;
    this.researchOpen = true;
    this.researchLastKey = null;
    this.cb.onOpenResearch?.();
  }

  closeResearch() {
    if (!this.researchScreen) return;
    this.researchScreen.hidden = true;
    this.researchOpen = false;
    this.researchLastKey = null;
  }

  isResearchOpen() {
    return this.researchOpen;
  }

  updateResearch(info) {
    if (!this.researchScreen) return;
    if (!this.researchOpen) {
      this.researchLastKey = null;
      return;
    }
    const itemState = info.items.map((item) => {
      const state = item.completed ? 'done' : item.active ? 'active' : item.later ? 'later'
        : item.locked ? 'locked' : item.canStart ? 'ready' : item.affordable ? 'busy' : 'cost';
      return `${item.id}:${state}`;
    }).join(',');
    const key = [
      info.hallTier, info.maxTier, info.activeId || '-', Math.ceil(info.remaining || 0),
      info.upgrade.canUpgrade ? 1 : 0, info.upgrade.reason, itemState,
    ].join('|');
    if (key === this.researchLastKey) return;
    this.researchLastKey = key;

    const activeItem = info.activeId
      ? info.items.find((item) => item.id === info.activeId) : null;
    const tierText = info.hallTier ? `Town hall tier ${info.hallTier} of ${this.settings.research.maxTier}` : 'No finished town hall';
    const activeText = activeItem
      ? `Researching: ${activeItem.name} · ${Math.ceil(info.remaining || 0)}s`
      : 'No research in progress.';
    setText(this.researchSummary, `${tierText} · Highest tier reached ${info.maxTier} · ${activeText}`);

    const up = info.upgrade;
    let upgradeHtml;
    if (up.atMax) {
      upgradeHtml = '<div class="upgrade-copy"><strong>Town hall tier ' + info.hallTier + '</strong><span>Highest tier reached.</span></div><span class="research-tag is-done">All tiers done</span>';
    } else if (!info.hallTier) {
      upgradeHtml = `<div class="upgrade-copy"><strong>Upgrade the town hall</strong><span>Finish the town hall first, then research and upgrade it here.</span></div><button type="button" class="research-btn" data-action="upgrade-hall" disabled>Upgrade hall</button>`;
    } else {
      const costText = formatCost(up.cost);
      const reason = up.reason || `Ready to upgrade to tier ${up.nextTier}.`;
      upgradeHtml = `
        <div class="upgrade-copy">
          <strong>Upgrade hall to tier ${up.nextTier}</strong>
          <span>Tier ${info.hallTier} research: ${up.done} / ${up.needed} done · Cost: ${costText}</span>
          <span class="upgrade-reason${up.canUpgrade ? ' is-ready' : ''}">${reason}</span>
        </div>
        <button type="button" class="research-btn upgrade-btn" data-action="upgrade-hall" ${up.canUpgrade ? '' : 'disabled'} title="${up.canUpgrade ? `Upgrade the town hall to tier ${up.nextTier}` : reason}">Upgrade to tier ${up.nextTier}</button>
      `;
    }
    this.researchUpgrade.innerHTML = upgradeHtml;

    const columns = this.settings.research.columns;
    const rows = [];
    for (let tier = 1; tier <= this.settings.research.maxTier; tier++) {
      const cells = columns.map((column) => {
        const item = info.items.find((entry) => entry.tier === tier && entry.column === column);
        if (!item) return '<div class="research-cell is-empty"></div>';
        let tag = '';
        let button = '';
        if (item.completed) {
          tag = '<span class="research-tag is-done">Done</span>';
        } else if (item.later) {
          tag = '<span class="research-tag is-later">Coming later</span>';
        } else if (item.active) {
          const total = Math.max(1, item.seconds || 1);
          const pct = Math.max(0, Math.min(100, (1 - (info.remaining || 0) / total) * 100));
          tag = `<span class="research-tag is-active">Researching · ${Math.ceil(info.remaining || 0)}s</span>`;
          button = `<span class="research-bar" aria-hidden="true"><span style="width:${pct.toFixed(1)}%"></span></span>`;
        } else if (item.locked) {
          tag = `<span class="research-tag is-locked">Needs hall tier ${item.tier}</span>`;
        } else if (!item.affordable) {
          tag = '<span class="research-tag is-cost">Not enough resources</span>';
        } else if (info.activeId) {
          tag = '<span class="research-tag is-locked">One research at a time</span>';
        }
        if (!item.completed && !item.later && !item.locked && !item.active) {
          const title = item.canStart ? `Start research: ${item.name}`
            : info.activeId ? 'Finish the current research first.' : 'Not enough resources.';
          button = `<button type="button" class="research-btn" data-research="${item.id}" ${item.canStart ? '' : 'disabled'} title="${title}">Research</button>`;
        }
        const meta = item.cost
          ? `Cost: ${formatCost(item.cost)} · ${item.seconds}s`
          : (item.later ? 'Feature not built yet' : '');
        return `
          <div class="research-cell${item.completed ? ' is-done' : ''}${item.later ? ' is-later' : ''}" data-research-cell="${item.id}">
            <div class="research-cell-head">
              <strong class="research-name">${item.name}</strong>
              ${tag}
            </div>
            <p class="research-desc">${item.description}</p>
            <div class="research-foot">
              <span class="research-meta">${meta}</span>
              ${button}
            </div>
          </div>
        `;
      }).join('');
      rows.push(`
        <div class="research-row">
          <div class="research-tier"><span>Tier</span><b>${tier}</b></div>
          ${cells}
        </div>
      `);
    }
    const head = `<div class="research-row research-columns"><div class="research-tier"></div>${columns.map((c) => `<div class="research-col-head">${c}</div>`).join('')}</div>`;
    this.researchTable.innerHTML = head + rows.join('');
  }

  // ---------- Build menu ----------

  updateCounts(counts, extra = {}) {
    this.counts = counts;
    const locks = extra.locks || {};
    for (const [type, def] of Object.entries(this.settings.buildings.types)) {
      const count = counts[type] || 0;
      const button = this.buttonsByType.get(type);
      if (!button) continue;
      const lock = locks[type] || null;
      const unavailable = Boolean(def.unique && count > 0);
      button.disabled = unavailable || Boolean(lock);
      button.classList.toggle('is-locked', Boolean(lock));
      const note = button.querySelector('.build-note');
      if (note) {
        const costValue = type === 'townHall' && extra.hallCost ? extra.hallCost : def;
        const cost = formatCost(costValue) || 'Free';
        let text;
        if (lock) text = lock;
        else if (def.unique) {
          if (unavailable) text = 'Placed';
          else if (type === 'townHall' && extra.hallTier > 1) text = `${cost} · tier ${extra.hallTier}`;
          else text = `${cost} · one only`;
        } else text = `${cost} · ×${count}`;
        setText(note, text);
      }
    }
  }

  setBuildMode(type) {
    this.activeType = type;
    for (const button of this.buttons) {
      const active = button.dataset.building === type;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (type) {
      this.placementBanner.hidden = false;
      this._updatePlacementText();
    } else {
      this.placementBanner.hidden = true;
    }
  }

  setBuildRotation(rotation) {
    this.buildRotation = rotation || 0;
    if (this.activeType) this._updatePlacementText();
  }

  // Update 10: tree marking tool and stone test button states.
  setLandTool(tool) {
    if (!this.landToolBtn) return;
    const active = tool === 'trees';
    this.landToolBtn.classList.toggle('is-active', active);
    this.landToolBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  setStoneTest(on) {
    if (!this.stoneTestBtn) return;
    this.stoneTestBtn.classList.toggle('is-active', Boolean(on));
    this.stoneTestBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  _updatePlacementText() {
    if (!this.activeType) return;
    const def = this.settings.buildings.types[this.activeType];
    const steps = this.settings.buildings.rotationSteps;
    const degrees = Math.round((this.buildRotation % steps) * (360 / steps));
    this.placementTitle.textContent = `Placing: ${def.label}`;
    if (this.placementRotation) {
      this.placementRotation.textContent = `${degrees}°`;
      this.placementRotation.classList.toggle('is-rotated', this.buildRotation !== 0);
    }
  }

  // ---------- Selection card: units or a building ----------

  syncSelection({ king = 0, people = 0, soldiers = 0, directControl = true, followers = 0, followerLabels = [], nearby = 0, scout = null, soldier = null } = {}) {
    this.panelMode = 'units';
    this.controlsKey = null;
    if (!this.buildingControls.hidden) this.buildingControls.hidden = true;
    if (this.buildingControls.childElementCount > 0) this.buildingControls.innerHTML = '';

    const scoutCount = scout ? scout.count : 0;
    const otherPeople = Math.max(0, people - scoutCount);
    let title;
    if (soldiers > 0) {
      const parts = [];
      if (king > 0) parts.push('The King');
      parts.push(`${soldiers} ${soldiers === 1 ? 'soldier' : 'soldiers'}`);
      if (people > 0) parts.push(`${people} ${people === 1 ? 'person' : 'people'}`);
      title = parts.join(' + ');
    } else if (king > 0 && people > 0) {
      title = `King + ${people} ${people === 1 ? 'person' : 'people'}`;
    } else if (king > 0) {
      title = followers > 0
        ? `The King + ${followers} ${followers === 1 ? 'follower' : 'followers'}`
        : 'The King';
    } else if (scoutCount > 0 && otherPeople === 0) {
      title = `${scoutCount} ${scoutCount === 1 ? 'scout' : 'scouts'}`;
    } else if (people > 0) {
      title = `${people} ${people === 1 ? 'person' : 'people'}`;
    } else {
      title = 'No one selected';
    }

    let hint;
    if (title === 'No one selected') {
      hint = directControl
        ? 'Click a unit, drag a box, or click a building.'
        : 'Click the King or a soldier to select them. Civilians work on their own.';
    } else if (soldiers > 0) {
      hint = king > 0 || people > 0
        ? 'Right-click the ground to move the selected units. Soldiers attack a Roman or camp you right-click.'
        : 'Right-click the ground to move. Right-click a Roman, camp or cart to attack. Raid buttons attack, steal, burn or retreat.';
    } else if (king > 0) {
      if (people > 0) {
        hint = 'Right-click the ground to move the selected units.';
      } else if (followers > 0) {
        hint = `Right-click the ground to move the King and ${followers === 1 ? 'his follower' : `his ${followers} followers`}.`;
      } else {
        hint = 'Right-click the ground to move the King. F or Follow me gathers nearby civilians.';
      }
    } else if (scoutCount > 0 && otherPeople === 0) {
      hint = 'Click the ground where the scout should look. Careful is slow and harder to spot; quick is fast but easier to spot.';
    } else {
      hint = directControl
        ? 'Right-click the ground to move. After the town hall is finished, you control only the King and soldiers.'
        : 'Right-click the ground to move. Assigned workers are not selectable.';
    }

    setText(this.selectionLabel, 'Selected');
    setText(this.selectionTitle, title);
    setText(this.selectionHint, hint);
    this.selectionCard.classList.toggle('has-selection', king + people + soldiers > 0);
    this.selectionCard.classList.remove('has-building');

    if (this.soldierControls) {
      this.soldierControls.hidden = soldiers === 0;
      if (soldiers > 0 && soldier) {
        if (this.soldierReturnBtn) {
          this.soldierReturnBtn.disabled = !soldier.canReturn;
          this.soldierReturnBtn.title = soldier.canReturn
            ? soldier.returnReason
            : (soldier.anyReturning
              ? 'The selected soldiers are already returning to the camp.'
              : soldier.returnReason);
        }
        if (this.soldierRetreatBtn) {
          this.soldierRetreatBtn.disabled = !soldier.anyRaid;
          this.soldierRetreatBtn.title = soldier.anyRaid
            ? 'Pull the selected raiders back to the town'
            : 'No selected soldiers are raiding a camp.';
        }
        if (this.soldierHorsesBtn) {
          this.soldierHorsesBtn.disabled = !soldier.canSendHorses;
          this.soldierHorsesBtn.title = soldier.sendHorsesReason || 'Send horses back to the stable';
        }
        const lines = soldier.lines.map((line) =>
          `${line.name} · ${line.label} (${line.role}) · XP ${line.xp} · Kills ${line.kills} · Battles ${line.battles}${line.status ? ` · ${line.status}` : ''}`,
        ).join('\n');
        const extra = soldier.count > soldier.lines.length
          ? `\n…and ${soldier.count - soldier.lines.length} more` : '';
        setText(this.soldierStatus, lines + extra);
        this.soldierKey = `${soldier.count}:${soldier.anyRaid ? 1 : 0}:${lines}${extra}`;
      } else {
        this.soldierKey = null;
      }
    }

    if (this.scoutControls) {
      this.scoutControls.hidden = scoutCount === 0;
      if (scoutCount > 0 && scout) {
        const carefulBtn = this.scoutControls.querySelector('[data-action="careful"]');
        const quickBtn = this.scoutControls.querySelector('[data-action="quick"]');
        const recallBtn = this.scoutControls.querySelector('[data-action="recall"]');
        if (carefulBtn) {
          carefulBtn.classList.toggle('is-active', scout.mode === 'careful');
          carefulBtn.setAttribute('aria-pressed', scout.mode === 'careful' ? 'true' : 'false');
        }
        if (quickBtn) {
          quickBtn.classList.toggle('is-active', scout.mode === 'quick');
          quickBtn.setAttribute('aria-pressed', scout.mode === 'quick' ? 'true' : 'false');
        }
        if (recallBtn) recallBtn.disabled = !scout.canRecall;
        const stateText = scout.state === 'idle' ? 'Idle'
          : scout.state === 'travel' ? 'On the way'
            : scout.state === 'observe'
              ? `Looking${scout.observeRemaining !== null ? ` · ${Math.ceil(scout.observeRemaining)}s` : ''}`
              : scout.state === 'return' ? 'Returning home' : 'On missions';
        let statusText = `${scout.count} ${scout.count === 1 ? 'scout' : 'scouts'} · ${stateText}`;
        if (scout.spotted) statusText += ' · spotted by Romans!';
        if (scout.armyReport) {
          const r = scout.armyReport;
          if (r.regrouping) {
            const days = r.restDays || 1;
            statusText += ` · Romans regrouping, next attack in about ${days} ${days === 1 ? 'day' : 'days'}`;
          } else {
            statusText += ` · Roman army seen: ${r.soldiers} ${r.soldiers === 1 ? 'soldier' : 'soldiers'}, ${r.scouts} ${r.scouts === 1 ? 'scout' : 'scouts'}`;
          }
        } else {
          statusText += ' · no Roman army seen yet';
        }
        setText(this.scoutStatus, statusText);
      }
    }

    const showFollow = king > 0;
    if (this.followControls) {
      this.followControls.hidden = !showFollow;
      if (showFollow) {
        if (this.followBtn) {
          this.followBtn.disabled = nearby === 0;
          this.followBtn.title = nearby === 0
            ? 'No civilians are within reach.'
            : `Press F or click to ask ${nearby} nearby ${nearby === 1 ? 'civilian' : 'civilians'} to follow the King`;
          setText(this.followBtn, 'Follow me');
        }
        if (this.dismissBtn) {
          this.dismissBtn.disabled = followers === 0;
          this.dismissBtn.title = followers === 0
            ? 'No one is following the King.'
            : 'Press G or click to dismiss followers back to work';
          setText(this.dismissBtn, 'Dismiss');
        }
        if (this.followerSummary) {
          setText(this.followerSummary, `Followers: ${followers} · ${nearby} nearby`);
        }
        if (this.followerList) {
          const counts = new Map();
          for (const label of followerLabels.slice(0, followers)) {
            counts.set(label, (counts.get(label) || 0) + 1);
          }
          const entries = [...counts.entries()].map(([label, count]) =>
            (count > 1 ? `${count}× ${label}` : label),
          );
          const key = entries.join('|');
          if (key !== this.followerKey) {
            this.followerKey = key;
            this.followerList.innerHTML = '';
            for (const entry of entries) {
              const item = document.createElement('li');
              item.textContent = entry;
              this.followerList.appendChild(item);
            }
          }
          this.followerList.hidden = entries.length === 0;
        }
      }
    }
  }

  showBuilding(info) {
    this.panelMode = 'building';
    if (this.followControls) this.followControls.hidden = true;
    this.buildingControls.hidden = false;
    this.selectionLabel.textContent = 'Building';
    this.selectionTitle.textContent = info.label;
    setText(this.selectionHint, info.hint);
    this.selectionCard.classList.add('has-building');
    this.selectionCard.classList.remove('has-selection');

    const key = [
      info.uid,
      info.completed ? 1 : 0,
      info.workersEnabled ? 1 : 0,
      info.maxWorkers,
      info.hall ? 1 : 0,
      info.isLodge ? 1 : 0,
      info.sluice ? `${info.sluice.open ? 1 : 0}:${info.sluice.canOpen ? 1 : 0}` : '',
      info.jobs.map((job) => `${job.id}:${job.locked ? 1 : 0}`).join(','),
      info.trainingCamp
        ? info.trainingCamp.options.map((o) => `${o.id}:${o.unlocked ? 1 : 0}:${o.needsSmith ? 1 : 0}`).join(',')
        : '',
      info.upgrade ? `${info.upgrade.level}:${info.upgrade.canUpgrade ? 1 : 0}` : '',
    ].join('|');

    if (key !== this.controlsKey) {
      this.controlsKey = key;
      this._buildBuildingControls(info);
    }
    this._updateBuildingControls(info);
  }

  _buildBuildingControls(info) {
    const parts = [];

    if (info.workersEnabled) {
      parts.push(`
        <div class="worker-row">
          <span class="worker-label">Workers</span>
          <span class="worker-spacer"></span>
          <button type="button" class="worker-btn" data-action="unassign" aria-label="Remove one worker" title="Remove one worker">−</button>
          <span class="worker-count"><b data-worker-count>0</b> / ${info.maxWorkers}</span>
          <button type="button" class="worker-btn" data-action="assign" aria-label="Add one worker" title="Add one worker">+</button>
        </div>
      `);
    }

    if (info.hall) {
      parts.push(`
        <div class="worker-row repair-row">
          <span class="worker-label">Repairers</span>
          <span class="worker-spacer"></span>
          <button type="button" class="worker-btn" data-action="repair-remove" aria-label="Remove one repairer" title="Remove one repairer">−</button>
          <span class="worker-count"><b data-repair-count>0</b> / ${info.hall.maxRepairers}</span>
          <button type="button" class="worker-btn" data-action="repair-add" aria-label="Add one repairer" title="Add one repairer">+</button>
        </div>
        <div class="arms-block">
          <div class="arms-head"><span>Call to arms</span><span class="arms-status" data-arms-status>Militia: 0 · Wounded: 0</span></div>
          <div class="arms-buttons">
            <button type="button" class="follow-btn arms-btn" data-action="call-tools">Work tools</button>
            <button type="button" class="follow-btn arms-btn" data-action="call-spears">Spears</button>
            <button type="button" class="follow-btn arms-btn arms-stand" data-action="stand-down">Stand down</button>
          </div>
        </div>
      `);
    }

    if (info.isLodge) {
      parts.push(`
        <div class="lodge-block">
          <div class="worker-row">
            <span class="worker-label">Scouts</span>
            <span class="worker-spacer"></span>
            <span class="worker-count"><b data-scout-count>0</b> / ${info.maxScouts}</span>
          </div>
          <button type="button" class="follow-btn lodge-train-btn" data-action="train-scout">Train scout (${info.costWood} wood)</button>
          <p class="panel-note" data-lodge-note></p>
        </div>
      `);
    }

    if (info.trainingCamp) {
      const options = info.trainingCamp.options || [];
      const buttons = options.map((o) =>
        `<button type="button" class="follow-btn train-btn" data-action="train-soldier" data-soldier="${o.id}">Train ${o.label.toLowerCase()} (${o.costText})</button>`,
      ).join('');
      parts.push(`
        <div class="train-block">
          <div class="worker-row">
            <span class="worker-label">Training</span>
            <span class="worker-spacer"></span>
            <span class="worker-count"><b data-train-status>Ready</b></span>
          </div>
          <p class="panel-note train-role-note" data-train-note></p>
          <div class="train-list">${buttons}</div>
        </div>
      `);
    }

    if (info.sluice) {
      parts.push(`
        <div class="worker-row sluice-row">
          <span class="worker-label">Sluice</span>
          <span class="worker-spacer"></span>
          <span class="worker-count" data-sluice-status></span>
          <button type="button" class="follow-btn" data-action="open-sluice">Open sluice</button>
        </div>
      `);
    }

    if (info.upgrade) {
      parts.push(`
        <div class="worker-row upgrade-row">
          <span class="worker-label">Upgrade</span>
          <span class="worker-spacer"></span>
          <span class="worker-count">Level <b data-upgrade-level>0</b> / ${info.upgrade.maxLevel}</span>
          <button type="button" class="follow-btn" data-action="upgrade-building">Upgrade</button>
        </div>
      `);
    }

    if (info.jobs.length > 0) {
      const rows = info.jobs.map((job, index) => `
        <li class="job-row${job.locked ? ' is-locked' : ''}" data-job="${job.id}">
          <span class="job-order">${index + 1}</span>
          <span class="job-copy">
            <span class="job-name">${job.label}</span>
            ${job.locked ? `<span class="job-lock">${job.lockedNote}</span>` : ''}
          </span>
          <span class="job-count" data-job-count title="Workers on this job">0</span>
          <button type="button" class="job-btn" data-action="job-up" data-job="${job.id}" aria-label="Move ${job.label} up" title="Move up"${index === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" class="job-btn" data-action="job-down" data-job="${job.id}" aria-label="Move ${job.label} down" title="Move down"${index === info.jobs.length - 1 ? ' disabled' : ''}>↓</button>
        </li>
      `).join('');
      parts.push(`
        <div class="job-head"><span>Job list</span><span class="job-head-hint">top first · workers</span></div>
        <ol class="job-list">${rows}</ol>
      `);
    }

    parts.push('<p class="panel-note" id="building-note"></p>');
    this.buildingControls.innerHTML = parts.join('');
  }

  _updateBuildingControls(info) {
    setText(this.selectionHint, info.hint);
    const note = this.buildingControls.querySelector('#building-note');
    if (note) {
      setText(note, info.note || '');
      note.hidden = !info.note;
    }

    const assign = this.buildingControls.querySelector('[data-action="assign"]');
    const unassign = this.buildingControls.querySelector('[data-action="unassign"]');
    if (assign) {
      assign.disabled = !info.canAdd;
      assign.title = info.canAdd ? 'Add one free civilian' : (info.assignHint || 'No free civilians.');
    }
    if (unassign) {
      unassign.disabled = !info.canRemove;
      unassign.title = info.canRemove ? 'Return one civilian to the free pool' : 'No workers here.';
    }
    setText(this.buildingControls.querySelector('[data-worker-count]'), String(info.workers));

    if (info.upgrade) {
      const upBtn = this.buildingControls.querySelector('[data-action="upgrade-building"]');
      setText(this.buildingControls.querySelector('[data-upgrade-level]'), String(info.upgrade.level));
      if (upBtn) {
        const maxed = info.upgrade.level >= info.upgrade.maxLevel;
        setText(upBtn, maxed ? 'Max' : (info.upgrade.costText ? `Upgrade (${info.upgrade.costText})` : 'Upgrade'));
        upBtn.disabled = !info.upgrade.canUpgrade;
        upBtn.title = maxed ? 'Fully upgraded.' : (info.upgrade.canUpgrade ? `Upgrade to level ${info.upgrade.level + 1}` : info.upgrade.reason);
      }
    }

    if (info.sluice) {
      const sluiceBtn = this.buildingControls.querySelector('[data-action="open-sluice"]');
      const sluiceStatus = this.buildingControls.querySelector('[data-sluice-status]');
      if (sluiceStatus) setText(sluiceStatus, info.sluice.open ? 'Open · refilling' : 'Closed');
      if (sluiceBtn) {
        sluiceBtn.disabled = !info.sluice.canOpen;
        sluiceBtn.title = info.sluice.canOpen
          ? 'Open the sluice: water floods the low ground below the dam and the lake refills over a season'
          : info.sluice.status;
      }
    }

    if (info.isLodge) {
      const train = this.buildingControls.querySelector('[data-action="train-scout"]');
      setText(this.buildingControls.querySelector('[data-scout-count]'), String(info.scouts));
      if (train) {
        if (info.training) {
          setText(train, `Training… ${Math.ceil(info.trainRemaining || 0)}s`);
        } else {
          setText(train, `Train scout (${info.costWood} wood)`);
        }
        train.disabled = !info.canTrain;
        train.title = info.hint;
      }
      const lodgeNote = this.buildingControls.querySelector('[data-lodge-note]');
      if (lodgeNote) setText(lodgeNote, info.hint || '');
    }

    if (info.trainingCamp) {
      const camp = info.trainingCamp;
      for (const button of this.buildingControls.querySelectorAll('[data-action="train-soldier"]')) {
        const option = camp.options.find((entry) => entry.id === button.dataset.soldier);
        if (!option) continue;
        setText(button, `Train ${option.label.toLowerCase()} (${option.costText})`);
        button.disabled = !option.canTrain;
        button.title = option.canTrain
          ? `${option.role}. Cost: ${option.costText}. Trains a free civilian.`
          : option.reason;
      }
      const status = this.buildingControls.querySelector('[data-train-status]');
      if (status) {
        setText(status, camp.training
          ? `${camp.training.label} · ${Math.ceil(camp.training.remaining || 0)}s`
          : (camp.options.some((o) => o.canTrain) ? 'Ready' : 'Waiting'));
      }
      const roleNote = this.buildingControls.querySelector('[data-train-note]');
      if (roleNote) {
        setText(roleNote, camp.options.map((o) => `${o.label}: ${o.role}`).join(' · '));
      }
    }

    if (info.hall) {
      const hall = info.hall;
      const repairAdd = this.buildingControls.querySelector('[data-action="repair-add"]');
      const repairRemove = this.buildingControls.querySelector('[data-action="repair-remove"]');
      setText(this.buildingControls.querySelector('[data-repair-count]'), String(hall.repairers));
      if (repairAdd) {
        repairAdd.disabled = !hall.canAddRepairer;
        repairAdd.title = hall.addRepairerHint;
      }
      if (repairRemove) {
        repairRemove.disabled = !hall.canRemoveRepairer;
        repairRemove.title = hall.canRemoveRepairer ? 'Return one repairer to the free pool' : 'No repairers assigned.';
      }
      const callTools = this.buildingControls.querySelector('[data-action="call-tools"]');
      const callSpears = this.buildingControls.querySelector('[data-action="call-spears"]');
      const standDown = this.buildingControls.querySelector('[data-action="stand-down"]');
      if (callTools) {
        callTools.disabled = !hall.canCallTools;
        callTools.title = hall.canCallTools ? 'Call every able civilian to arms with work tools' : 'Everyone able already has a tool.';
      }
      if (callSpears) {
        setText(callSpears, hall.spearCost > 0
          ? `Spears (${hall.spearCost} wood)`
          : 'Spears');
        callSpears.disabled = !hall.canCallSpears;
        callSpears.title = !hall.canCallSpears
          ? (hall.spearCost > 0 ? `Need ${hall.spearCost} wood.` : 'Everyone able already has a spear.')
          : 'Call every able civilian to arms with sharpened spears';
      }
      if (standDown) {
        standDown.disabled = !hall.canStandDown;
        standDown.title = hall.canStandDown ? 'Send the militia back to civilian life' : 'No one is called to arms.';
      }
      setText(this.buildingControls.querySelector('[data-arms-status]'),
        `Militia: ${hall.militia}${hall.militiaWeapon ? ` (${hall.militiaWeapon})` : ''} · Wounded: ${hall.wounded}`);
    }

    for (const row of this.buildingControls.querySelectorAll('.job-row')) {
      const id = row.dataset.job;
      const job = info.jobs.find((entry) => entry.id === id);
      if (!job) continue;
      const countEl = row.querySelector('[data-job-count]');
      const text = job.locked ? '–' : String(job.count);
      setText(countEl, text);
      countEl.hidden = job.locked;
      row.classList.toggle('is-active', job.count > 0);
      row.classList.toggle('is-locked', job.locked);
    }
  }

  // ---------- Notices and drag box ----------

  notify(message, tone = 'error') {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeSeq += 1;
    const seq = this.noticeSeq;
    this.noticeEl.textContent = message;
    this.noticeEl.dataset.tone = tone;
    this.noticeEl.hidden = false;
    this.noticeTimer = setTimeout(() => {
      if (seq !== this.noticeSeq) return;
      this.noticeEl.hidden = true;
      this.noticeTimer = null;
    }, this.settings.ui.noticeDurationMs);
  }

  showSelectionBox({ left, top, width, height }) {
    this.selectionBox.hidden = false;
    this.selectionBox.style.left = `${left}px`;
    this.selectionBox.style.top = `${top}px`;
    this.selectionBox.style.width = `${width}px`;
    this.selectionBox.style.height = `${height}px`;
  }

  hideSelectionBox() {
    this.selectionBox.hidden = true;
  }
}

export function showFatal(message) {
  const el = document.getElementById('fatal');
  if (!el) return;
  el.hidden = false;
  const detail = el.querySelector('[data-fatal-detail]');
  if (detail) detail.textContent = message;
}
