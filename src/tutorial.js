// Update 13B: the optional tutorial.
// It starts only when the player ticks "Play tutorial" for a new game. It shows one short step
// at a time and each step completes when the player does the action. It can be skipped at any
// time. While the player has not yet built a defence (or skipped), main.js holds the first
// Roman attack back.

const STEPS = [
  {
    id: 'camera',
    text: 'Look around. Move the view with W, A, S, D or the arrow keys. Turn it with Q or E. Zoom with the mouse wheel.',
  },
  {
    id: 'selectMove',
    text: 'Select a person with a left-click. Then right-click the ground to move there.',
  },
  {
    id: 'build',
    text: 'Press C or click Build. Pick Town hall and click the ground to place it.',
  },
  {
    id: 'jobs',
    text: 'When the town hall is finished, click it and press Add worker to give someone a job there.',
  },
  {
    id: 'foodWater',
    text: 'Food and water: build a forager\'s hut (or a farm) for food, and a well for water.',
  },
  {
    id: 'king',
    text: 'The King has the gold ring. Click him, then click Follow me (or press F) to ask nearby people to follow.',
  },
  {
    id: 'defences',
    text: 'Defences: open Build, Defence tab, and place a wooden fence or sharpened stakes near the town hall.',
  },
  {
    id: 'fighting',
    text: 'Fight: click the town hall and press Call to arms with tools. With people selected, right-click a Roman to attack. After the fight, press Stand down so people go back to work.',
  },
  {
    id: 'scouting',
    text: 'Scouting: build a Scout\'s lodge, train a scout, then select the scout and click the ground to look around.',
  },
];

function emptyCredits() {
  return {
    camera: false, move: false, buildPlaced: false, job: false,
    food: false, water: false, follow: false, defence: false, fight: false, scoutLook: false,
  };
}

export class Tutorial {
  constructor(settings, callbacks = {}) {
    this.settings = settings;
    this.cfg = settings.tutorial;
    this.cb = callbacks;
    this.steps = STEPS;
    this.active = false;
    this.completed = false;
    this.stepIndex = 0;
    this.credits = emptyCredits();
    this.hideTimer = null;
    this.panel = document.getElementById('tutorial-panel');
    this.countEl = document.getElementById('tutorial-count');
    this.textEl = document.getElementById('tutorial-text');
    this.skipBtn = document.getElementById('tutorial-skip');
    if (this.skipBtn) {
      this.skipBtn.addEventListener('click', () => {
        this.skipBtn.blur();
        this.skip();
      });
    }
    // Remember the player's choice for the next new game.
    try {
      const saved = window.localStorage.getItem(this.cfg.storageKey);
      this.wanted = saved === null ? this.cfg.defaultOn !== false : saved === '1';
    } catch {
      this.wanted = this.cfg.defaultOn !== false;
    }
    this._render();
  }

  setWanted(on) {
    this.wanted = Boolean(on);
    try {
      window.localStorage.setItem(this.cfg.storageKey, this.wanted ? '1' : '0');
    } catch {
      // The choice still holds for this page.
    }
  }

  get currentId() {
    return this.active && this.stepIndex < this.steps.length ? this.steps[this.stepIndex].id : null;
  }

  // True while the first Roman attack must wait for the defence step.
  holdsFirstAttack() {
    return Boolean(this.active && !this.credits.defence);
  }

  start() {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    this.active = true;
    this.completed = false;
    this.stepIndex = 0;
    this.credits = emptyCredits();
    this._render();
    this.cb.onChange?.(this.info());
  }

  stop() {
    if (!this.active) return false;
    this.active = false;
    this._render();
    this.cb.onChange?.(this.info());
    return true;
  }

  skip() {
    if (!this.active) return;
    this.active = false;
    this._render();
    this.cb.onSkip?.(this.info());
    this.cb.onChange?.(this.info());
  }

  // Load tutorial progress from a save. Older saves have no tutorial state.
  restore(saved) {
    this.completed = false;
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (saved && saved.active === true) {
      const step = Number.isInteger(saved.step) ? Math.max(0, Math.min(this.steps.length, saved.step)) : 0;
      this.stepIndex = step;
      this.credits = { ...emptyCredits(), ...(saved.credits && typeof saved.credits === 'object' ? saved.credits : {}) };
      for (const key of Object.keys(this.credits)) this.credits[key] = Boolean(this.credits[key]);
      this.active = step < this.steps.length;
      if (!this.active) this.completed = Boolean(saved.done);
    } else {
      this.active = false;
      this.stepIndex = 0;
      this.credits = emptyCredits();
      this.completed = Boolean(saved && saved.done);
    }
    this._render();
  }

  captureState() {
    return {
      active: this.active,
      step: this.stepIndex,
      done: this.completed,
      credits: { ...this.credits },
    };
  }

  info() {
    const total = this.steps.length;
    const step = this.steps[Math.min(this.stepIndex, total - 1)];
    return {
      active: this.active,
      completed: this.completed,
      step: this.stepIndex,
      total,
      id: this.currentId,
      text: this.active ? step.text : '',
      holdingFirstAttack: this.holdsFirstAttack(),
    };
  }

  // The player did something. Credits are kept even if that step is still ahead, so an early
  // action (for example building a fence before the defence step) still counts.
  notify(action, detail = null) {
    if (!this.active) return;
    const c = this.credits;
    switch (action) {
      case 'camera': c.camera = true; break;
      case 'move': c.move = true; break;
      case 'buildPlaced': c.buildPlaced = true; break;
      case 'job': c.job = true; break;
      case 'follow': c.follow = true; break;
      case 'fight': c.fight = true; break;
      case 'scoutLook': c.scoutLook = true; break;
      case 'waveDefeated': c.fight = true; break;
      case 'built': {
        const type = detail && detail.type;
        if (!type) break;
        if ((this.cfg.foodBuildings || []).includes(type)) c.food = true;
        if ((this.cfg.waterBuildings || []).includes(type)) c.water = true;
        if ((this.cfg.combatBuildings || []).includes(type)) c.defence = true;
        break;
      }
      default: break;
    }
    this._check();
  }

  _stepDone(id) {
    const c = this.credits;
    switch (id) {
      case 'camera': return c.camera;
      case 'selectMove': return c.move;
      case 'build': return c.buildPlaced;
      case 'jobs': return c.job;
      case 'foodWater': return c.food && c.water;
      case 'king': return c.follow;
      case 'defences': return c.defence;
      case 'fighting': return c.fight;
      case 'scouting': return c.scoutLook;
      default: return true;
    }
  }

  _check() {
    let advanced = false;
    while (this.active && this._stepDone(this.currentId)) {
      const finished = this.currentId;
      this.stepIndex += 1;
      advanced = true;
      if (this.stepIndex >= this.steps.length) {
        this._finish();
        return;
      }
      this.cb.onStepDone?.(finished, this.info());
    }
    if (advanced) {
      this._render();
      this.cb.onChange?.(this.info());
    }
  }

  _finish() {
    this.active = false;
    this.completed = true;
    this._render();
    this.cb.onComplete?.(this.info());
    this.cb.onChange?.(this.info());
    const delay = this.cfg.doneVisibleMs ?? 4500;
    if (this.panel) this.panel.hidden = false;
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.completed = false;
      this._render();
    }, delay);
  }

  _render() {
    if (!this.panel) return;
    if (this.active && this.stepIndex < this.steps.length) {
      this.panel.hidden = false;
      if (this.countEl) {
        this.countEl.textContent = `Tutorial · step ${this.stepIndex + 1} of ${this.steps.length}`;
      }
      if (this.textEl) this.textEl.textContent = this.steps[this.stepIndex].text;
      if (this.skipBtn) this.skipBtn.hidden = false;
      this.panel.classList.remove('is-done');
    } else if (this.completed) {
      this.panel.hidden = false;
      if (this.countEl) this.countEl.textContent = 'Tutorial complete';
      if (this.textEl) this.textEl.textContent = 'Well done. The rest is up to you. Open Help in the top bar for all controls.';
      if (this.skipBtn) this.skipBtn.hidden = true;
      this.panel.classList.add('is-done');
    } else {
      this.panel.hidden = true;
    }
    // Update 13B polish: top notices sit below the tutorial panel so they never cover it.
    const noticeTop = this.panel.hidden ? 52 : Math.round(this.panel.getBoundingClientRect().bottom + 8);
    document.documentElement.style.setProperty('--notice-top', `${noticeTop}px`);
  }
}
