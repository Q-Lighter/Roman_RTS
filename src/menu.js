// Main menu overlay: save slots and the New game, Continue, Load, Delete, Export and Import buttons.
function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function savedTimeText(savedAt) {
  try {
    return new Date(savedAt).toLocaleString(undefined, {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return new Date(savedAt).toLocaleString();
  }
}

function slotSummaryText(settings, slot, label) {
  if (slot.status === 'empty') {
    return { title: label, summary: 'Empty', meta: 'Start a new game here.', tone: 'empty' };
  }
  if (slot.status === 'damaged') {
    return {
      title: label,
      summary: 'Damaged save — no usable backup',
      meta: 'Delete to clear this slot.',
      tone: 'damaged',
    };
  }
  const s = slot.record.summary;
  const people = `${s.people} ${s.people === 1 ? 'person' : 'people'}`;
  const buildings = `${s.buildings} ${s.buildings === 1 ? 'building' : 'buildings'}`;
  const wave = s.wave > 0 ? ` · wave ${s.wave}` : '';
  const recovered = slot.source === 'backup' ? ' · recovered from hidden backup' : '';
  // Update 13A: each save shows the map it belongs to (old saves have no mapId: old test map).
  const mapId = slot.record.state && typeof slot.record.state.mapId === 'string' ? slot.record.state.mapId : 'test';
  const mapDef = settings.maps && settings.maps[mapId];
  const mapName = mapDef ? mapDef.label : 'Old test map';
  return {
    title: label,
    summary: `Day ${s.day} · ${people} · ${buildings}${wave}`,
    meta: `${mapName} · Saved ${savedTimeText(slot.record.savedAt)}${recovered}`,
    tone: 'ok',
  };
}

export class SaveMenu {
  constructor(settings, callbacks = {}) {
    this.settings = settings;
    this.cb = callbacks;
    this.root = document.getElementById('main-menu');
    this.slotsEl = document.getElementById('menu-slots');
    this.messageEl = document.getElementById('menu-message');
    this.confirmEl = document.getElementById('menu-confirm');
    this.confirmText = document.getElementById('menu-confirm-text');
    this.fileInput = document.getElementById('import-file');
    // Update 12: Chronicles, opened from the main menu.
    this.chroniclesEl = document.getElementById('menu-chronicles');
    this.chroniclesBtn = document.getElementById('menu-chronicles-btn');
    this.chroniclesOpen = false;
    // Update 13A: map note and the low graphics switch.
    this.mapNoteEl = document.getElementById('menu-map-note');
    this.lowGraphicsEl = document.getElementById('menu-low-graphics');
    this.lowGraphics = false;
    if (this.lowGraphicsEl) {
      this.lowGraphicsEl.addEventListener('change', () => {
        this.lowGraphics = Boolean(this.lowGraphicsEl.checked);
        this.cb.onToggleLowGraphics?.(this.lowGraphics);
      });
    }
    // Update 13B: tutorial choice, sound sliders, mute and the credits screen.
    this.tutorialEl = document.getElementById('menu-tutorial');
    this.tutorialWanted = true;
    if (this.tutorialEl) {
      this.tutorialEl.addEventListener('change', () => {
        this.tutorialWanted = Boolean(this.tutorialEl.checked);
        this.cb.onToggleTutorial?.(this.tutorialWanted);
      });
    }
    this.musicSlider = document.getElementById('menu-music-volume');
    this.musicValue = document.getElementById('menu-music-value');
    this.effectsSlider = document.getElementById('menu-effects-volume');
    this.effectsValue = document.getElementById('menu-effects-value');
    this.muteEl = document.getElementById('menu-mute');
    if (this.musicSlider) {
      this.musicSlider.addEventListener('input', () => {
        const value = Number(this.musicSlider.value) / 100;
        setText(this.musicValue, `${Math.round(value * 100)}%`);
        this.cb.onMusicVolume?.(value);
      });
    }
    if (this.effectsSlider) {
      this.effectsSlider.addEventListener('input', () => {
        const value = Number(this.effectsSlider.value) / 100;
        setText(this.effectsValue, `${Math.round(value * 100)}%`);
        this.cb.onEffectsVolume?.(value);
      });
    }
    if (this.muteEl) {
      this.muteEl.addEventListener('change', () => {
        this.cb.onToggleMute?.(Boolean(this.muteEl.checked));
      });
    }
    this.creditsEl = document.getElementById('menu-credits');
    this.creditsBtn = document.getElementById('menu-credits-btn');
    this.creditsOpen = false;
    if (this.creditsBtn) {
      this.creditsBtn.addEventListener('click', () => {
        this.creditsBtn.blur();
        if (this.creditsOpen) {
          this._hideCredits();
          return;
        }
        this._hideChronicles();
        this.creditsOpen = true;
        if (this.creditsEl) this.creditsEl.hidden = false;
      });
    }
    this.buttons = {
      newGame: document.getElementById('menu-new'),
      continue: document.getElementById('menu-continue'),
      load: document.getElementById('menu-load'),
      delete: document.getElementById('menu-delete'),
      export: document.getElementById('menu-export'),
      import: document.getElementById('menu-import'),
      resume: document.getElementById('menu-resume'),
      confirmYes: document.getElementById('menu-confirm-yes'),
      confirmNo: document.getElementById('menu-confirm-no'),
    };

    this.visible = false;
    this.slots = [];
    this.selectedSlot = null;
    this.canResume = false;
    this.pendingConfirm = null;

    this.slotsEl.addEventListener('click', (event) => {
      const card = event.target.closest('.slot-card');
      if (!card || !card.dataset.slot) return;
      card.blur();
      this._select(card.dataset.slot);
    });

    this.buttons.newGame.addEventListener('click', () => {
      this.buttons.newGame.blur();
      const slot = this._selected();
      if (!slot) return;
      const label = slotSummaryText(this.settings, slot, slot.label).title;
      if (slot.status !== 'empty') {
        this.askConfirm(`Start a new game in ${label}? The saved game there will be overwritten.`, () => {
          this.cb.onNew?.(slot.slot);
        });
      } else {
        this.cb.onNew?.(slot.slot);
      }
    });

    this.buttons.continue.addEventListener('click', () => {
      this.buttons.continue.blur();
      this.cb.onContinue?.();
    });

    this.buttons.load.addEventListener('click', () => {
      this.buttons.load.blur();
      const slot = this._selected();
      if (!slot) return;
      if (slot.status !== 'ok') {
        this.showMessage(
          slot.status === 'damaged'
            ? 'That save is damaged and its hidden backup is missing.'
            : 'That slot is empty.',
          'error',
        );
        return;
      }
      this.cb.onLoad?.(slot.slot);
    });

    this.buttons.delete.addEventListener('click', () => {
      this.buttons.delete.blur();
      const slot = this._selected();
      if (!slot || slot.status === 'empty') return;
      const label = slotSummaryText(this.settings, slot, slot.label).title;
      this.askConfirm(`Delete the saved game in ${label}? This cannot be undone.`, () => {
        this.cb.onDelete?.(slot.slot);
      });
    });

    this.buttons.export.addEventListener('click', () => {
      this.buttons.export.blur();
      const slot = this._selected();
      if (!slot) return;
      if (slot.status !== 'ok') {
        this.showMessage(
          slot.status === 'damaged'
            ? 'That save is damaged and its hidden backup is missing, so there is nothing to export.'
            : 'That slot is empty.',
          'error',
        );
        return;
      }
      this.cb.onExport?.(slot.slot);
    });

    this.buttons.import.addEventListener('click', () => {
      this.buttons.import.blur();
      if (!this.fileInput) return;
      this.fileInput.value = '';
      this.fileInput.click();
    });

    if (this.chroniclesBtn) {
      this.chroniclesBtn.addEventListener('click', () => {
        this.chroniclesBtn.blur();
        if (this.chroniclesOpen) {
          this._hideChronicles();
          return;
        }
        this.chroniclesOpen = true;
        this.showChronicles(this.cb.getChronicles?.() || []);
      });
    }

    if (this.fileInput) {
      this.fileInput.addEventListener('change', () => {
        const file = this.fileInput.files && this.fileInput.files[0];
        if (!file) return;
        if (file.size > this.settings.saves.maxImportChars) {
          this.showMessage('That file is too large to be a save.', 'error');
          return;
        }
        file.text().then((text) => {
          this.cb.onImport?.(text, this.selectedSlot);
        }).catch(() => {
          this.showMessage('That file could not be read. Nothing was changed.', 'error');
        });
      });
    }

    this.buttons.resume.addEventListener('click', () => {
      this.buttons.resume.blur();
      this.cb.onResume?.();
    });

    this.buttons.confirmYes.addEventListener('click', () => {
      this.buttons.confirmYes.blur();
      const pending = this.pendingConfirm;
      this._hideConfirm();
      if (pending && typeof pending.onYes === 'function') pending.onYes();
    });

    this.buttons.confirmNo.addEventListener('click', () => {
      this.buttons.confirmNo.blur();
      this._hideConfirm();
    });
  }

  _selected() {
    return this.slots.find((slot) => slot.slot === this.selectedSlot) || null;
  }

  _select(slotId) {
    if (!this.slots.some((slot) => slot.slot === slotId)) return;
    this.selectedSlot = slotId;
    this._renderSlots();
    this._refreshButtons();
  }

  render({ slots, selectedSlot = null, canResume = false, message = null, messageTone = 'info', mapLabel = null, newGameMapLabel = null, lowGraphics = false, tutorialWanted = true, audio = null }) {
    this.slots = slots;
    this.canResume = Boolean(canResume);
    // Update 13B: keep the tutorial tick box and the sound controls in step with the game.
    this.tutorialWanted = tutorialWanted !== false;
    if (this.tutorialEl) this.tutorialEl.checked = this.tutorialWanted;
    if (audio) this.renderAudio(audio);
    // Update 13A: keep the map note and low graphics switch in step with the game.
    if (this.mapNoteEl) {
      const newGame = newGameMapLabel || mapLabel || 'the new map';
      this.mapNoteEl.textContent = `New games are set on ${newGame}: real terrain, rivers, woods, open moor and tors. Old saves load on the old test map.`;
    }
    this.lowGraphics = Boolean(lowGraphics);
    if (this.lowGraphicsEl) this.lowGraphicsEl.checked = this.lowGraphics;
    if (selectedSlot && slots.some((slot) => slot.slot === selectedSlot)) {
      this.selectedSlot = selectedSlot;
    } else if (!slots.some((slot) => slot.slot === this.selectedSlot)) {
      this.selectedSlot = slots.length > 0
        ? (slots.find((slot) => slot.status === 'ok') || slots[0]).slot
        : null;
    }
    this._renderSlots();
    if (message) this.showMessage(message, messageTone);
    else this._clearMessage();
    this._hideConfirm();
    this._refreshButtons();
  }

  renderAudio({ music = 0.55, effects = 0.8, muted = false } = {}) {
    const m = Math.round(Math.max(0, Math.min(1, music)) * 100);
    const e = Math.round(Math.max(0, Math.min(1, effects)) * 100);
    if (this.musicSlider) this.musicSlider.value = String(m);
    if (this.effectsSlider) this.effectsSlider.value = String(e);
    setText(this.musicValue, `${m}%`);
    setText(this.effectsValue, `${e}%`);
    if (this.muteEl) this.muteEl.checked = Boolean(muted);
  }

  show(options) {
    this.visible = true;
    this.root.hidden = false;
    this._hideChronicles();
    this._hideCredits();
    this.render(options);
  }

  hide() {
    this.visible = false;
    this.root.hidden = true;
    this._hideConfirm();
    this._clearMessage();
    this._hideChronicles();
    this._hideCredits();
  }

  _hideCredits() {
    this.creditsOpen = false;
    if (this.creditsEl) this.creditsEl.hidden = true;
  }

  _hideChronicles() {
    this.chroniclesOpen = false;
    if (this.chroniclesEl) {
      this.chroniclesEl.hidden = true;
      this.chroniclesEl.textContent = '';
    }
  }

  showChronicles(entries) {
    if (!this.chroniclesEl) return;
    this._hideCredits();
    this.chroniclesEl.textContent = '';
    this.chroniclesEl.hidden = false;
    const title = document.createElement('h3');
    title.className = 'chronicles-title';
    title.textContent = 'Chronicles';
    this.chroniclesEl.appendChild(title);
    const intro = document.createElement('p');
    intro.className = 'chronicle-meta';
    intro.textContent = 'Each finished game keeps its story here, even after its saves are deleted. Milestones give no bonus.';
    this.chroniclesEl.appendChild(intro);
    if (!Array.isArray(entries) || entries.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'chronicle-empty';
      empty.textContent = 'No finished games yet. When a game is lost, its story is kept here.';
      this.chroniclesEl.appendChild(empty);
      return;
    }
    for (const entry of entries) {
      const card = document.createElement('div');
      card.className = 'chronicle-entry';
      const s = entry.stats || {};
      const head = document.createElement('strong');
      const day = entry.endedDay || 1;
      head.textContent = `Day ${day} · Town hall tier ${entry.hallTier || 1} · Wave ${entry.wave || 0}`;
      card.appendChild(head);
      const meta = document.createElement('p');
      meta.className = 'chronicle-meta';
      const when = entry.endedAt ? new Date(entry.endedAt).toLocaleString() : '';
      meta.textContent = [when, entry.reason || 'The town has fallen.'].filter(Boolean).join(' · ');
      card.appendChild(meta);
      const stats = document.createElement('p');
      stats.className = 'chronicle-stats';
      stats.textContent = `Romans killed ${Math.round(s.romansKilled || 0)} · Soldiers lost ${Math.round(s.soldiersLost || 0)} · Civilians lost ${Math.round(s.civiliansLost || 0)} · Battles won ${Math.round(s.battlesWon || 0)} · Camps destroyed ${Math.round(s.campsDestroyed || 0)} · Champions ${Math.round(s.championsPicked || 0)}`;
      card.appendChild(stats);
      if (Array.isArray(entry.milestones) && entry.milestones.length) {
        const milestones = document.createElement('p');
        milestones.className = 'chronicle-meta';
        milestones.textContent = `Milestones: ${entry.milestones.map((m) => m.label).join(', ')}`;
        card.appendChild(milestones);
      }
      if (Array.isArray(entry.topSoldiers) && entry.topSoldiers.length) {
        const top = document.createElement('p');
        top.className = 'chronicle-meta';
        top.textContent = `Top soldiers: ${entry.topSoldiers.map((t) => `${t.name} (${t.average}/100)`).join(', ')}`;
        card.appendChild(top);
      }
      if (Array.isArray(entry.champions) && entry.champions.length) {
        const champs = document.createElement('p');
        champs.className = 'chronicle-meta';
        champs.textContent = `Champions: ${entry.champions.map((c) => c.name).join(', ')}`;
        card.appendChild(champs);
      }
      if (Array.isArray(entry.memorial) && entry.memorial.length) {
        const fallen = document.createElement('p');
        fallen.className = 'chronicle-memorial';
        fallen.textContent = `Memorial: ${entry.memorial.map((m) => `${m.name} (${m.typeLabel || 'soldier'})`).join(', ')}`;
        card.appendChild(fallen);
      }
      this.chroniclesEl.appendChild(card);
    }
  }

  showMessage(text, tone = 'info') {
    if (!this.messageEl) return;
    this.messageEl.textContent = text;
    this.messageEl.dataset.tone = tone;
    this.messageEl.hidden = false;
  }

  _clearMessage() {
    if (!this.messageEl) return;
    this.messageEl.hidden = true;
    this.messageEl.textContent = '';
  }

  askConfirm(text, onYes) {
    this.pendingConfirm = { text, onYes };
    if (this.confirmText) this.confirmText.textContent = text;
    if (this.confirmEl) this.confirmEl.hidden = false;
    if (this.buttons.confirmNo) this.buttons.confirmNo.focus();
  }

  _hideConfirm() {
    this.pendingConfirm = null;
    if (this.confirmEl) this.confirmEl.hidden = true;
  }

  _renderSlots() {
    if (!this.slotsEl) return;
    this.slotsEl.innerHTML = '';
    for (const slot of this.slots) {
      const text = slotSummaryText(this.settings, slot, slot.label);
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `slot-card is-${text.tone}`;
      card.dataset.slot = slot.slot;
      card.setAttribute('role', 'option');
      const selected = slot.slot === this.selectedSlot;
      card.setAttribute('aria-selected', selected ? 'true' : 'false');
      card.classList.toggle('is-selected', selected);

      const title = document.createElement('span');
      title.className = 'slot-name';
      title.textContent = text.title;
      const summary = document.createElement('span');
      summary.className = 'slot-summary';
      summary.textContent = text.summary;
      const meta = document.createElement('span');
      meta.className = 'slot-meta';
      meta.textContent = text.meta;
      card.append(title, summary, meta);
      this.slotsEl.appendChild(card);
    }
  }

  _refreshButtons() {
    const slot = this._selected();
    const anyOk = this.slots.some((entry) => entry.status === 'ok');
    if (this.buttons.continue) this.buttons.continue.disabled = !anyOk;
    if (this.buttons.load) this.buttons.load.disabled = !slot || slot.status !== 'ok';
    if (this.buttons.delete) this.buttons.delete.disabled = !slot || slot.status === 'empty';
    if (this.buttons.export) this.buttons.export.disabled = !slot || slot.status !== 'ok';
    if (this.buttons.newGame) this.buttons.newGame.disabled = !slot;
    if (this.buttons.resume) this.buttons.resume.hidden = !this.canResume;
  }
}
