// All page text and controls outside the 3D view.
export class UI {
  constructor(settings, onBuildSelect) {
    this.settings = settings;
    this.onBuildSelect = onBuildSelect;
    this.activeType = null;
    this.counts = {};

    this.noticeEl = document.getElementById('notice');
    this.placementBanner = document.getElementById('placement-banner');
    this.placementTitle = document.getElementById('placement-title');
    this.selectionTitle = document.getElementById('selection-title');
    this.selectionHint = document.getElementById('selection-hint');
    this.selectionCard = document.getElementById('selection-card');
    this.selectionBox = document.getElementById('selection-box');
    this.noticeTimer = null;

    this.buttons = Array.from(document.querySelectorAll('.build-btn'));
    this.buttonsByType = new Map();
    for (const button of this.buttons) {
      const type = button.dataset.building;
      this.buttonsByType.set(type, button);
      button.addEventListener('click', () => {
        button.blur();
        this.onBuildSelect(type);
      });
    }

    this.countEls = new Map();
    for (const el of document.querySelectorAll('[data-count]')) {
      this.countEls.set(el.dataset.count, el);
    }
  }

  updateCounts(counts) {
    this.counts = counts;
    for (const [type, def] of Object.entries(this.settings.buildings.types)) {
      const count = counts[type] || 0;
      const countEl = this.countEls.get(type);
      if (countEl) countEl.textContent = def.unique ? `${count} / 1` : String(count);

      const button = this.buttonsByType.get(type);
      if (!button) continue;
      const unavailable = Boolean(def.unique && count > 0);
      button.disabled = unavailable;
      const note = button.querySelector('.build-note');
      if (note && def.unique) note.textContent = unavailable ? 'Placed' : 'One only';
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
      const def = this.settings.buildings.types[type];
      this.placementTitle.textContent = `Placing: ${def.label}`;
      this.placementBanner.hidden = false;
    } else {
      this.placementBanner.hidden = true;
    }
  }

  syncSelection({ king, people }) {
    let title;
    if (king > 0 && people > 0) {
      title = `King + ${people} ${people === 1 ? 'person' : 'people'}`;
    } else if (king > 0) {
      title = 'The King';
    } else if (people > 0) {
      title = `${people} ${people === 1 ? 'person' : 'people'}`;
    } else {
      title = 'No one selected';
    }

    this.selectionTitle.textContent = title;
    this.selectionHint.textContent = title === 'No one selected'
      ? 'Click a unit or drag a box to select.'
      : 'Right-click the ground to move.';
    this.selectionCard.classList.toggle('has-selection', king + people > 0);
  }

  notify(message, tone = 'error') {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeEl.textContent = message;
    this.noticeEl.dataset.tone = tone;
    this.noticeEl.hidden = false;
    this.noticeTimer = setTimeout(() => {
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
