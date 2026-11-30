// LionMascot.js - small helper around the Hologo lion glTF for three.js (r150+).
// Usage:
//   import { LionMascot } from './LionMascot.js';
//   const lion = await LionMascot.load('./Lion_Mascot.gltf');   // or './Lion_Mascot.glb'
//   scene.add(lion.root);
//   lion.play('Idle');                                           // looping idle
//   // in your render loop:  lion.update(clock.getDelta());
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const CLIPS = ['Idle', 'Talk', 'Mouth_Open', 'Mouth_OpenClose', 'Blink', 'Ear_Wiggle', 'Happy_Nod'];
export const MORPHS = ['Jaw_Open', 'Smile', 'Frown', 'Mouth_O', 'Mouth_Wide',
                       'Brows_Up', 'Brows_Down', 'Brows_Angry', 'Brows_Sad', 'Cheek_Puff'];
const LOOPING = new Set(['Idle', 'Talk']);

export class LionMascot {
  static async load(url, { size = 1 } = {}) {
    const gltf = await new GLTFLoader().loadAsync(url);
    return new LionMascot(gltf, size);
  }

  /** Load from an ArrayBuffer (e.g. a .glb embedded in the page). */
  static async fromBuffer(arrayBuffer, { size = 1 } = {}) {
    const gltf = await new GLTFLoader().parseAsync(arrayBuffer, '');
    return new LionMascot(gltf, size);
  }

  constructor(gltf, size = 1) {
    this.gltf = gltf;
    this.model = gltf.scene;
    // The model is ~1.2 units tall and sits above the origin. Wrap it so the head is centred on (0,0,0)
    // and scaled to `size` units tall. Move/scale `root`, never the inner model.
    this.root = new THREE.Group();
    const box = new THREE.Box3().setFromObject(this.model);
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    this.model.position.sub(c);
    this.root.scale.setScalar(size / s.y);
    this.root.add(this.model);

    this.model.traverse(o => {
      if (o.isMesh) {
        o.frustumCulled = false;            // skinned + morph meshes: avoid popping at screen edges
        if (o.material && o.material.map) o.material.map.anisotropy = 4;
      }
    });

    this.mixer = new THREE.AnimationMixer(this.model);
    this.actions = {};
    for (const clip of gltf.animations) {
      const a = this.mixer.clipAction(clip);
      if (!LOOPING.has(clip.name)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = false; }
      this.actions[clip.name] = a;
    }
    this.current = null;
    this.mixer.addEventListener('finished', e => {
      // one-shot clips return to Idle automatically
      if (e.action !== this.actions.Idle && this.current === e.action) this.play('Idle');
    });

    // bones
    this.bones = {};
    this.model.traverse(o => { if (o.isBone) this.bones[o.name] = o; });
    // reference poses sampled from the clips (no guessing of bone axes)
    this._jawRest = this.bones.Jaw.quaternion.clone();
    this._jawOpen = this._sampleQuat('Mouth_Open', 'Jaw', 1.0) || this._jawRest.clone();
    this._eyeRest = { L: this.bones.Eye_L.quaternion.clone(), R: this.bones.Eye_R.quaternion.clone() };

    // morph targets: name -> list of {mesh, index}  (Jaw_Open lives on head + mane + tongue)
    this.morphs = {};
    this.model.traverse(o => {
      if (o.isMesh && o.morphTargetDictionary) {
        for (const [name, idx] of Object.entries(o.morphTargetDictionary)) {
          (this.morphs[name] ||= []).push({ mesh: o, index: idx });
        }
      }
    });

    this._jaw = null;          // manual jaw override 0..1 (null = let clips drive it)
    this._look = null;         // {x, y} in -1..1
    this._analyser = null;
  }

  _sampleQuat(clipName, boneName, time) {
    const clip = this.gltf.animations.find(c => c.name === clipName);
    if (!clip) return null;
    const track = clip.tracks.find(t => t.name === `${boneName}.quaternion`);
    if (!track) return null;
    const interp = track.createInterpolant();
    const v = interp.evaluate(Math.min(time, clip.duration));
    return new THREE.Quaternion(v[0], v[1], v[2], v[3]);
  }

  /** Play a clip. Loops for Idle/Talk, one-shot (then back to Idle) for the rest. */
  play(name, { fade } = {}) {
    const next = this.actions[name];
    if (fade == null) fade = LOOPING.has(name) ? 0.3 : 0.06;   // short one-shots (Blink) need a quick fade
    if (!next) { console.warn('LionMascot: no clip', name, Object.keys(this.actions)); return; }
    if (this.current === next && LOOPING.has(name)) return;
    next.reset().setEffectiveWeight(1).fadeIn(fade).play();
    if (this.current && this.current !== next) this.current.fadeOut(fade);
    this.current = next;
  }

  /** Set a facial expression morph 0..1, e.g. setMorph('Smile', 1). */
  setMorph(name, value) {
    for (const { mesh, index } of this.morphs[name] || []) mesh.morphTargetInfluences[index] = value;
  }

  /** Open the mouth 0..1 with the jaw bone (use this for lip sync). null hands control back to the clips. */
  setJaw(value) { this._jaw = value; }

  /** Make the eyes look: x,y in -1..1 (right/up positive). null = look straight. */
  lookAt(x, y) { this._look = x == null ? null : { x, y }; }

  /** Simple lip sync from an <audio> element (call after a user gesture). */
  speakWith(audioEl) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaElementSource(audioEl);
    const an = ctx.createAnalyser(); an.fftSize = 512;
    src.connect(an); an.connect(ctx.destination);
    this._analyser = an; this._buf = new Uint8Array(an.fftSize); this._lvl = 0;
    audioEl.addEventListener('ended', () => { this._analyser = null; this.setJaw(null); });
    return ctx;
  }

  /** Call once per frame. */
  update(dt) {
    this.mixer.update(dt);
    if (this._analyser) {
      this._analyser.getByteTimeDomainData(this._buf);
      let s = 0; for (const b of this._buf) { const v = (b - 128) / 128; s += v * v; }
      const rms = Math.sqrt(s / this._buf.length);
      this._lvl += (Math.min(1, rms * 6) - this._lvl) * 0.35;
      this._jaw = this._lvl;
    }
    if (this._jaw != null) {
      this.bones.Jaw.quaternion.slerpQuaternions(this._jawRest, this._jawOpen, THREE.MathUtils.clamp(this._jaw, 0, 1));
    }
    if (this._look) {
      const e = new THREE.Euler(-this._look.y * 0.25, this._look.x * 0.35, 0);
      const q = new THREE.Quaternion().setFromEuler(e);
      this.bones.Eye_L.quaternion.copy(this._eyeRest.L).multiply(q);
      this.bones.Eye_R.quaternion.copy(this._eyeRest.R).multiply(q);
    }
  }

  dispose() {
    this.mixer.stopAllAction();
    this.model.traverse(o => {
      if (o.isMesh) {
        o.geometry.dispose();
        for (const m of [].concat(o.material)) { m.map && m.map.dispose(); m.dispose(); }
      }
    });
  }
}
