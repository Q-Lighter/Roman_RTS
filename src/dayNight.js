import * as THREE from '../vendor/three.module.min.js';

// Smooth day and night lighting. One full cycle matches one game day (5 minutes).
// Time 0 is dawn, the start of a new day, so the day counter and the sky always agree.
export class DayNight {
  constructor(settings) {
    this.settings = settings;
    this.lighting = settings.lighting;
    this.cycle = this.lighting.cycle;
    this.dayLength = settings.town.dayLengthSeconds;
    this._sky = new THREE.Color();
    this._ground = new THREE.Color();
    this._sun = new THREE.Color();
    this._background = new THREE.Color();
    this._a = new THREE.Color();
    this._b = new THREE.Color();
    this.position = new THREE.Vector3();
    this._sample = {
      hemisphereSky: new THREE.Color(),
      hemisphereGround: new THREE.Color(),
      hemisphereIntensity: 0,
      sunColor: new THREE.Color(),
      sunIntensity: 0,
      background: new THREE.Color(),
      sunPosition: [0, 0, 0],
      sunProgress: 0,
    };
  }

  // 0 = dawn (new day), 0.5 = afternoon, 0.8 = night.
  fraction(time) {
    const t = ((time % this.dayLength) + this.dayLength) % this.dayLength;
    return t / this.dayLength;
  }

  phaseLabel(time) {
    const f = this.fraction(time);
    for (const phase of this.lighting.phases) {
      if (f < phase.until) return phase.label;
    }
    return this.lighting.phases[this.lighting.phases.length - 1].label;
  }

  // Interpolates the keyframes with a smooth ease so changes never snap.
  apply(lights, time) {
    const cycle = this.cycle;
    const f = this.fraction(time);
    let index = 0;
    for (let i = 0; i < cycle.length - 1; i++) {
      if (f >= cycle[i].time && f < cycle[i + 1].time) {
        index = i;
        break;
      }
    }
    const from = cycle[index];
    const to = cycle[index + 1] || cycle[cycle.length - 1];
    const span = Math.max(1e-6, to.time - from.time);
    const raw = Math.max(0, Math.min(1, (f - from.time) / span));
    const s = raw * raw * (3 - 2 * raw);

    const lerpColor = (out, a, b) => {
      this._a.setHex(a);
      this._b.setHex(b);
      out.copy(this._a).lerp(this._b, s);
    };
    lerpColor(this._sky, from.hemisphereSky, to.hemisphereSky);
    lerpColor(this._ground, from.hemisphereGround, to.hemisphereGround);
    lerpColor(this._sun, from.sunColor, to.sunColor);
    lerpColor(this._background, from.background, to.background);

    lights.hemisphere.color.copy(this._sky);
    lights.hemisphere.groundColor.copy(this._ground);
    lights.hemisphere.intensity = from.hemisphereIntensity +
      (to.hemisphereIntensity - from.hemisphereIntensity) * s;
    lights.sun.color.copy(this._sun);
    lights.sun.intensity = from.sunIntensity + (to.sunIntensity - from.sunIntensity) * s;

    const p0 = from.sunPosition;
    const p1 = to.sunPosition;
    lights.sun.position.set(
      p0[0] + (p1[0] - p0[0]) * s,
      p0[1] + (p1[1] - p0[1]) * s,
      p0[2] + (p1[2] - p0[2]) * s,
    );

    if (lights.scene && lights.scene.background && lights.scene.background.isColor) {
      lights.scene.background.copy(this._background);
    }
    return {
      fraction: f,
      hemisphereIntensity: lights.hemisphere.intensity,
      sunIntensity: lights.sun.intensity,
      background: this._background.getHex(),
      sunPosition: [lights.sun.position.x, lights.sun.position.y, lights.sun.position.z],
      phase: this.phaseLabel(time),
    };
  }
}
