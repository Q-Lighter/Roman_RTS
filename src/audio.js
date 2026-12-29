// Update 13B: sound and music.
// All sounds are real audio files kept in assets/audio (see CREDITS.md). Every level, limit and
// file path is set in settings.audio. Sound starts only after the first click or key press,
// because browsers block audio until the player does something. One-shot sounds are capped so
// a big battle stays smooth: a short gap between sounds and a maximum number of voices.

const DEFAULTS = { music: 0.55, effects: 0.8, muted: false };

function clamp01(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export class GameAudio {
  constructor(settings) {
    this.settings = settings;
    this.cfg = settings.audio;
    this.ctx = null;
    this.unlocked = false;
    this.loading = false;
    this.loaded = 0;
    this.failed = [];
    this.buffers = new Map(); // key -> AudioBuffer[]
    this.loops = new Map(); // key -> { source, gain }
    this.musicMode = 'menu';
    this.ambience = { wind: 0, rain: 0 };
    this.voices = 0;
    this.maxVoices = 0;
    this.lastPlayAt = new Map();
    this.lastCombatAt = -Infinity;
    this.playIndex = 0;
    this.musicVolume = this.cfg.defaultMusicVolume ?? DEFAULTS.music;
    this.effectsVolume = this.cfg.defaultEffectsVolume ?? DEFAULTS.effects;
    this.muted = false;
    this.prefs = { ...DEFAULTS, music: this.musicVolume, effects: this.effectsVolume };
    this._readPrefs();
    this.maxVoices = this.cfg.maxVoices || 8;
    this._onGesture = () => this.unlock();
    // The listener stays on so a browser that needs a second gesture can start sound later.
    window.addEventListener('pointerdown', this._onGesture, true);
    window.addEventListener('keydown', this._onGesture, true);
    window.addEventListener('touchstart', this._onGesture, true);
  }

  // ---------- Saved volumes ----------

  _readPrefs() {
    let saved = null;
    try {
      const raw = window.localStorage.getItem(this.cfg.storageKey);
      if (raw) saved = JSON.parse(raw);
    } catch {
      saved = null;
    }
    if (saved && typeof saved === 'object') {
      this.musicVolume = clamp01(saved.music, this.musicVolume);
      this.effectsVolume = clamp01(saved.effects, this.effectsVolume);
      this.muted = Boolean(saved.muted);
    }
    this.prefs = { music: this.musicVolume, effects: this.effectsVolume, muted: this.muted };
  }

  _writePrefs() {
    this.prefs = { music: this.musicVolume, effects: this.effectsVolume, muted: this.muted };
    try {
      window.localStorage.setItem(this.cfg.storageKey, JSON.stringify(this.prefs));
    } catch {
      // Without local storage the volumes last until the page is closed.
    }
  }

  // ---------- First gesture and loading ----------

  unlock() {
    if (this.ctx || this.unlocked) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch {
      return;
    }
    this.unlocked = true;
    this._buildGraph();
    this._resume();
    this._loadAll();
  }

  _resume() {
    if (!this.ctx) return;
    try {
      const p = this.ctx.resume();
      if (p && p.catch) p.catch(() => {});
    } catch {
      // The next gesture tries again.
    }
  }

  // Called on every click or key press while sound is on, so a paused context wakes up.
  wake() {
    if (!this.ctx) return;
    if (this.ctx.state !== 'running') this._resume();
  }

  _buildGraph() {
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(ctx.destination);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.musicVolume;
    this.musicBus.connect(this.master);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.effectsVolume;
    this.sfxBus.connect(this.master);
    this.ambBus = ctx.createGain();
    this.ambBus.gain.value = 1;
    this.ambBus.connect(this.master);
  }

  _loadAll() {
    if (this.loading) return;
    this.loading = true;
    const files = this.cfg.files || {};
    const jobs = [];
    for (const [key, def] of Object.entries(files)) {
      const sources = Array.isArray(def.src) ? def.src : [def.src];
      for (const src of sources) jobs.push(this._loadOne(key, src));
    }
    this.loading = false;
    return Promise.all(jobs);
  }

  async _loadOne(key, src) {
    if (!this.ctx) return;
    try {
      const res = await fetch(src);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.arrayBuffer();
      const buffer = await new Promise((resolve, reject) => {
        let settled = false;
        const done = (b) => { if (!settled) { settled = true; resolve(b); } };
        const fail = (e) => { if (!settled) { settled = true; reject(e || new Error('decode')); } };
        try {
          const p = this.ctx.decodeAudioData(data, done, fail);
          if (p && p.catch) p.catch(fail);
        } catch (e) {
          fail(e);
        }
      });
      if (!this.buffers.has(key)) this.buffers.set(key, []);
      this.buffers.get(key).push(buffer);
      this.loaded += 1;
      if (this.cfg.loops && this.cfg.loops[key]) {
        this._ensureLoop(key);
        this._applyLoops();
      }
    } catch {
      if (!this.failed.includes(key)) this.failed.push(key);
    }
  }

  // ---------- Loops: wind, rain and music ----------

  _ensureLoop(key) {
    if (this.loops.has(key) || !this.ctx) return;
    const list = this.buffers.get(key);
    const def = this.cfg.loops && this.cfg.loops[key];
    if (!def || !list || list.length === 0) return;
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = list[0];
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    gain.connect(def.bus === 'music' ? this.musicBus : this.ambBus);
    try {
      source.start();
    } catch {
      // A stopped context starts the loop on wake.
    }
    this.loops.set(key, { source, gain });
  }

  _ramp(param, value, seconds) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const safe = Math.max(0, value);
    try {
      param.cancelScheduledValues(t);
      param.setValueAtTime(param.value, t);
      param.linearRampToValueAtTime(safe, t + Math.max(0.02, seconds));
    } catch {
      param.value = safe;
    }
  }

  _applyLoops() {
    if (!this.ctx) return;
    const fade = this.cfg.fadeSeconds ?? 1.6;
    const ramp = this.cfg.ambienceRampSeconds ?? 0.7;
    this._applyMusic(fade);
    const wind = this.loops.get('amb-wind');
    if (wind) this._ramp(wind.gain.gain, this.ambience.wind, ramp);
    const rain = this.loops.get('amb-rain');
    if (rain) this._ramp(rain.gain.gain, this.ambience.rain, ramp);
  }

  _applyMusic(fade) {
    if (!this.ctx) return;
    const peace = this.loops.get('music-peace');
    const battle = this.loops.get('music-battle');
    const inGame = this.musicMode === 'peace' || this.musicMode === 'battle';
    const musicLevel = inGame ? 1 : 0;
    if (peace) this._ramp(peace.gain.gain, this.musicMode === 'peace' ? musicLevel : 0, fade);
    if (battle) this._ramp(battle.gain.gain, this.musicMode === 'battle' ? musicLevel : 0, fade);
  }

  // 'menu' (silent music), 'peace' (calm tune) or 'battle' (building battle tune).
  setMusicMode(mode) {
    const next = mode === 'peace' || mode === 'battle' ? mode : 'menu';
    if (next === this.musicMode) return;
    this.musicMode = next;
    this._applyMusic(this.cfg.fadeSeconds ?? 1.6);
  }

  // wind and rain are 0 to 1. Main sets them from the current weather.
  setAmbience({ wind = 0, rain = 0 } = {}) {
    const nextWind = clamp01(wind, 0);
    const nextRain = clamp01(rain, 0);
    if (Math.abs(nextWind - this.ambience.wind) < 0.005 && Math.abs(nextRain - this.ambience.rain) < 0.005) return;
    this.ambience.wind = nextWind;
    this.ambience.rain = nextRain;
    const t = this.cfg.ambienceRampSeconds ?? 0.7;
    const w = this.loops.get('amb-wind');
    const r = this.loops.get('amb-rain');
    if (w) this._ramp(w.gain.gain, this.ambience.wind, t);
    if (r) this._ramp(r.gain.gain, this.ambience.rain, t);
  }

  // ---------- Volumes and mute ----------

  setMusicVolume(value) {
    this.musicVolume = clamp01(value, this.musicVolume);
    if (this.musicBus) this._ramp(this.musicBus.gain, this.musicVolume, 0.08);
    this._writePrefs();
  }

  setEffectsVolume(value) {
    this.effectsVolume = clamp01(value, this.effectsVolume);
    if (this.sfxBus) this._ramp(this.sfxBus.gain, this.effectsVolume, 0.08);
    this._writePrefs();
  }

  setMuted(value) {
    this.muted = Boolean(value);
    if (this.master) this._ramp(this.master.gain, this.muted ? 0 : 1, 0.08);
    this._writePrefs();
  }

  // ---------- One-shot sounds ----------

  // Play a sound by key. Returns true when a voice started.
  play(key, { volume = 1, rate = 1 } = {}) {
    if (!this.ctx || this.ctx.state !== 'running' || this.muted) return false;
    const def = this.cfg.files && this.cfg.files[key];
    const list = this.buffers.get(key);
    if (!def || !list || list.length === 0) return false;
    const now = performance.now();
    let gap = def.throttle ?? this.cfg.throttleSeconds ?? 0.08;
    if (def.combat) gap = Math.max(gap, this.cfg.combatMinGapSeconds ?? 0.16);
    if (now - (this.lastPlayAt.get(key) ?? -Infinity) < gap * 1000) return false;
    if (def.combat && now - this.lastCombatAt < (this.cfg.combatMinGapSeconds ?? 0.16) * 1000) return false;
    if (this.voices >= this.maxVoices) return false;

    this.lastPlayAt.set(key, now);
    if (def.combat) this.lastCombatAt = now;
    this.playIndex += 1;
    const buffer = list[this.playIndex % list.length];
    const ctx = this.ctx;
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const pitch = rate * (def.pitchJitter ? 1 + (Math.random() * 2 - 1) * def.pitchJitter : 1);
      source.playbackRate.value = Math.max(0.5, Math.min(2, pitch));
      const gain = ctx.createGain();
      gain.gain.value = (def.gain ?? 0.5) * volume;
      source.connect(gain);
      gain.connect(this.sfxBus);
      this.voices += 1;
      source.onended = () => {
        this.voices = Math.max(0, this.voices - 1);
        try { gain.disconnect(); } catch { /* already gone */ }
      };
      source.start();
      return true;
    } catch {
      return false;
    }
  }

  // Sounds for the game's events. The cap in play() keeps a big fight quiet and smooth.
  notify(tone) {
    if (tone === 'error') this.play('alert');
  }

  combatSound(kind) {
    this.play(kind === 'clash' ? 'clash' : 'fight', { volume: kind === 'clash' ? 0.9 : 1 });
  }

  // Wind and rain levels for the current weather (all weather values live in settings.audio).
  ambienceFor(weatherKind) {
    const table = this.cfg.ambienceByWeather || {};
    return table[weatherKind] || table.clear || { wind: 0.25, rain: 0 };
  }

  // Called each frame: follow the weather when outdoors, and pick the music for the mood.
  update({ weatherKind = 'clear', inGame = false, battle = false, menu = false } = {}) {
    if (!this.ctx) return;
    if (menu || !inGame) this.setMusicMode('menu');
    else this.setMusicMode(battle ? 'battle' : 'peace');
    if (menu || !inGame) this.setAmbience(this.cfg.menuAmbience || { wind: 0.12, rain: 0 });
    else this.setAmbience(this.ambienceFor(weatherKind));
  }

  unlockInfo() {
    return {
      unlocked: this.unlocked,
      contextState: this.ctx ? this.ctx.state : 'none',
      loaded: this.loaded,
      failed: [...this.failed],
      loops: [...this.loops.keys()],
      buffers: [...this.buffers.keys()],
      musicMode: this.musicMode,
      ambience: { ...this.ambience },
      voices: this.voices,
      maxVoices: this.maxVoices,
      musicVolume: this.musicVolume,
      effectsVolume: this.effectsVolume,
      muted: this.muted,
    };
  }
}
