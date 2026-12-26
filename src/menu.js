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
  return {
    title: label,
    summary: `Day ${s.day} · ${people} · ${buildings}${wave}`,
    meta: `Saved ${savedTimeText(slot.record.savedAt)}${recovered}`,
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

  render({ slots, selectedSlot = null, canResume = false, message = null, messageTone = 'info' }) {
    this.slots = slots;
    this.canResume = Boolean(canResume);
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

  show(options) {
    this.visible = true;
    this.root.hidden = false;
    this.render(options);
  }

  hide() {
    this.visible = false;
    this.root.hidden = true;
    this._hideConfirm();
    this._clearMessage();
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
