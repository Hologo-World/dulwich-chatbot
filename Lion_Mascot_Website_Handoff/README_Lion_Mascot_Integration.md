# Hologo Lion Mascot – Website Integration Guide

A rigged, animated 3D lion head for the website, made in Blender and exported as glTF 2.0.
It works with any glTF viewer. The examples below use **three.js**.

> **Using an AI coding assistant?** Paste this whole file into it, together with the
> "Prompt for an AI assistant" section at the end.

---

## 1. What's in the folder

```
Website Handoff/
├─ Lion_Mascot.gltf              ← main file (JSON: scene, rig, animations, morph targets)
├─ Lion_Mascot.bin               ← geometry + animation data (referenced by the .gltf)
├─ textures/                     ← 5 colour textures, 512×512 PNG (referenced by the .gltf)
│   ├─ Lion3_Head_BaseColor.png
│   ├─ Lion3_Mane_BaseColor.png
│   ├─ Lion3_ManeSpike_BaseColor.png
│   ├─ Lion3_Eye_BaseColor.png
│   └─ Lion3_Lid_BaseColor.png
├─ Lion_Mascot.glb               ← SAME model in one single binary file (textures embedded)
├─ LionMascot.js                 ← small helper class for three.js (load, play clips, expressions, lip sync, eye look)
├─ Lion_Mascot_Demo_Embedded.html ← ONE-FILE demo: double-click to open, works offline (model + three.js built in)
├─ demo.html                     ← same demo using the separate files (needs a local web server)
└─ README_Lion_Mascot_Integration.md   ← this guide
```

**Which file should I use?**
- **`Lion_Mascot.glb`** is the easiest. It's one file of about 1.1 MB, with nothing to keep together. Use it unless you have a reason not to.
- **`Lion_Mascot.gltf` + `.bin` + `textures/`** is the same model, split into parts. Upload all of them, keep the folder structure exactly as it is, and keep the file names case-sensitive.

Both files have identical content.

---

## 2. Quick test (2 minutes)

**Easiest:** double-click **`Lion_Mascot_Demo_Embedded.html`**. It opens in any modern browser with no server and no internet,
because the model and three.js are built into the file.

**`demo.html`** (the version that loads the separate files) shows a blank page if you double-click it, because
browsers block loading files from `file://`. Run it through a local web server instead:

```bash
cd "Website Handoff"
npx serve .            # or:  python -m http.server 8000
```

Open `http://localhost:3000/demo.html` (or port 8000). You'll see:
- buttons for every animation clip
- sliders for each expression
- a slider to open the jaw
- an audio file picker that lip-syncs the lion to the audio
- the eyes following the mouse

The demo loads three.js from the jsDelivr CDN, so it needs internet access.

---

## 3. Model facts

| Item | Value |
|---|---|
| Format | glTF 2.0, Y-up, metres, front of the face looks toward **+Z** |
| Size | about 1.13 wide × 1.29 tall × 1.07 deep (units = metres). The model sits about 1.46 units above the origin. `LionMascot.js` recentres and rescales it for you. |
| Triangles | about 15,400 |
| Materials | standard PBR (`MeshStandardMaterial` in three.js), base-colour textures only, all 512×512 |
| Skinning | 1 armature (`Lion3_Rig`), 9 bones |
| Animations | 7 clips, 30 fps, bone animation only |
| Morph targets | 10 facial shape keys on the head mesh |

### Bones

| Bone | What it does |
|---|---|
| `Root` | whole model |
| `Head` | head tilt / nod (everything follows it) |
| `Jaw` | opens the mouth (lower lip, chin, mouth inside, tongue, front of the beard) |
| `Eye_L`, `Eye_R` | eyeball direction |
| `Lid_L`, `Lid_R` | eyelids (blink) |
| `Ear_L`, `Ear_R` | ear twitch |

`_L` means the lion's left, which is on the right of the screen when it faces you.

### Animation clips (`gltf.animations`)

| Clip | Length | Use |
|---|---|---|
| `Idle` | 4.0 s | **loop**: gentle head sway, a blink, ear twitches |
| `Talk` | 2.0 s | **loop**: jaw chatter, for when the lion is "speaking" |
| `Mouth_Open` | 1.33 s | opens the mouth and holds it open |
| `Mouth_OpenClose` | 1.0 s | opens and closes once |
| `Blink` | 0.3 s | one blink |
| `Ear_Wiggle` | 0.53 s | both ears wiggle |
| `Happy_Nod` | 1.13 s | nods twice with a small mouth open |

### Morph targets (expressions, values 0–1)

On mesh `Lion3_Head`: `Jaw_Open`, `Smile`, `Frown`, `Mouth_O`, `Mouth_Wide`, `Brows_Up`,
`Brows_Down`, `Brows_Angry`, `Brows_Sad`, `Cheek_Puff`.

They can be mixed. For example, `Smile` 1 + `Brows_Up` 0.6 makes a happy face.

> `Jaw_Open` also exists on `Lion3_Mane` and `Lion3_Tongue`. If you open the mouth with the
> morph instead of the `Jaw` bone, set it on **all three** meshes.
> `LionMascot.setMorph('Jaw_Open', v)` does that for you.
> For lip sync, using the **Jaw bone** (`setJaw`) is recommended.

---

## 4. Integration with three.js (recommended)

### Install
```bash
npm install three
```
Copy `LionMascot.js` into your source folder. Put the model files in your public/static folder,
for example `/public/models/lion/`.

### Minimal code
```js
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { LionMascot } from './LionMascot.js';

const container = document.getElementById('lion');           // any sized <div>
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });  // alpha = transparent background
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(container.clientWidth, container.clientHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.8;
const light = new THREE.DirectionalLight(0xfff2e6, 1.6); light.position.set(-1, 1.5, 2); scene.add(light);

const camera = new THREE.PerspectiveCamera(30, container.clientWidth / container.clientHeight, 0.01, 50);
camera.position.set(0, 0, 2.6);                                // lion is 1 unit tall, centred on (0,0,0)

const lion = await LionMascot.load('/models/lion/Lion_Mascot.glb', { size: 1 });
scene.add(lion.root);
lion.play('Idle');

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  lion.update(clock.getDelta());      // REQUIRED every frame (animations, lip sync, eyes)
  renderer.render(scene, camera);
});
```

### `LionMascot` API
| Call | Effect |
|---|---|
| `await LionMascot.load(url, { size })` | Loads `.glb` or `.gltf`, centres the head on (0,0,0) and scales it to `size` units tall |
| `await LionMascot.fromBuffer(arrayBuffer, { size })` | Same, from an already-loaded `.glb` ArrayBuffer |
| `lion.root` | `THREE.Group` to add to the scene. Move/rotate/scale **this**, not the inner model. |
| `lion.play(name)` | Crossfades to a clip. `Idle`/`Talk` loop. The others play once, then return to `Idle`. |
| `lion.setMorph(name, 0..1)` | Sets a facial expression |
| `lion.setJaw(0..1)` | Opens the mouth with the jaw bone (overrides clips). `setJaw(null)` hands control back to the clips. |
| `lion.speakWith(audioElement)` | Simple lip sync: opens the jaw with the audio volume. Call it after a user click (browser audio rules). |
| `lion.lookAt(x, y)` | Eyes look in a direction, `x, y` in -1..1. `lookAt(null)` = straight ahead. |
| `lion.update(dt)` | Call every frame |
| `lion.dispose()` | Frees GPU memory when the component is removed |

### Example: talking with an audio file
```js
button.onclick = () => {
  const audio = new Audio('/audio/welcome.mp3');
  lion.speakWith(audio);
  lion.play('Talk');            // head motion + blinks while talking
  audio.play();
  audio.onended = () => lion.play('Idle');
};
```
`speakWith` sets the jaw from the audio every frame, so the `Talk` clip's own jaw chatter is replaced by the real audio.

### Example: eyes follow the mouse
```js
addEventListener('pointermove', e =>
  lion.lookAt((e.clientX / innerWidth) * 2 - 1, -((e.clientY / innerHeight) * 2 - 1)));
```

### Example: react to events
```js
lion.play('Happy_Nod');                 // after a correct answer
lion.setMorph('Smile', 1);
setTimeout(() => lion.setMorph('Smile', 0), 1500);
```

---

## 5. React / React Three Fiber

```jsx
import { Canvas, useFrame } from '@react-three/fiber';
import { Environment } from '@react-three/drei';
import { useEffect, useState } from 'react';
import { LionMascot } from './LionMascot';

function Lion({ clip = 'Idle' }) {
  const [lion, setLion] = useState(null);
  useEffect(() => {
    let alive = true, l;
    LionMascot.load('/models/lion/Lion_Mascot.glb', { size: 1 }).then(x => { l = x; if (alive) setLion(x); });
    return () => { alive = false; l?.dispose(); };
  }, []);
  useEffect(() => { lion?.play(clip); }, [lion, clip]);
  useFrame((_, dt) => lion?.update(dt));
  return lion ? <primitive object={lion.root} /> : null;
}

export default function LionCanvas() {
  return (
    <Canvas camera={{ position: [0, 0, 2.6], fov: 30 }} gl={{ alpha: true }}>
      <Environment preset="apartment" />
      <directionalLight position={[-1, 1.5, 2]} intensity={1.6} />
      <Lion clip="Idle" />
    </Canvas>
  );
}
```
In Next.js, render this component on the client only (`'use client'` / `dynamic(..., { ssr: false })`).
`LionMascot.js` imports `three/addons/...`. If your bundler can't resolve that path, change it to `three/examples/jsm/loaders/GLTFLoader.js`.

---

## 6. No-code option: `<model-viewer>`

If you only need to show the lion playing a clip (no lip sync or expressions):
```html
<script type="module" src="https://unpkg.com/@google/model-viewer/dist/model-viewer.min.js"></script>
<model-viewer src="/models/lion/Lion_Mascot.glb" autoplay animation-name="Idle"
              camera-controls disable-zoom shadow-intensity="0" style="width:400px;height:400px"></model-viewer>
```
To switch clips, set `element.animationName = 'Talk'`.

---

## 7. Hosting checklist and common problems

| Problem | Fix |
|---|---|
| Model doesn't load with a `.gltf` file | Upload **`.gltf`, `.bin` and the `textures/` folder together**, same structure. Names are case-sensitive on Linux servers. Or just use the `.glb`. |
| 404 / wrong MIME type | Serve `.glb` as `model/gltf-binary`, `.gltf` as `model/gltf+json`, `.bin` as `application/octet-stream`. |
| Loads locally, fails from a CDN or other domain | Enable CORS on the file host (`Access-Control-Allow-Origin`). |
| Colours look washed out or too dark | Keep `renderer.outputColorSpace = SRGBColorSpace` and add an environment light as shown. Don't change the texture colour space yourself; GLTFLoader already sets it. |
| Model is black | There's no light. Add `scene.environment` and/or a `DirectionalLight`. |
| Model is huge or off-centre | Use `LionMascot.load(..., { size })` and position `lion.root`. If you use your own loader, centre it with `Box3`. |
| Animations don't move | `update(dt)` / `mixer.update(dt)` must run every frame. |
| Parts disappear at the screen edge | Already handled in `LionMascot.js` (`frustumCulled = false` on skinned meshes). |
| Audio lip sync is silent or doesn't move | Browsers only allow audio after a user click. Start it from a click handler. |
| Mane looks see-through from the back | Mane materials are double-sided. Don't force `side = FrontSide`. |

**Performance:** about 15k triangles, 5 small textures and 1 draw call per material.
That's light enough for mobile. Cap the pixel ratio at 2, and pause rendering
(`renderer.setAnimationLoop(null)`) when the canvas is off-screen.

**Optional extra compression:** for an even smaller `.glb`, run
`npx @gltf-transform/cli optimize Lion_Mascot.glb Lion_Mascot.min.glb --compress meshopt --texture-compress webp`.
Meshopt needs `loader.setMeshoptDecoder(MeshoptDecoder)` in three.js, so check it still animates afterwards.

---

## 8. Prompt for an AI assistant

Copy everything between the lines into your AI tool, then attach or paste `LionMascot.js` and this README.

---
I need to add an animated 3D mascot (a cartoon lion head) to our website.

Assets (already made; don't change them):
- `Lion_Mascot.glb` (glTF 2.0 binary, ~1.1 MB, Y-up, faces +Z). There's also a split `Lion_Mascot.gltf` + `.bin` + `textures/` version with the same content.
- `LionMascot.js`: a helper class for three.js with this API:
  `LionMascot.load(url, {size})` → instance; `.root` (THREE.Group to add to the scene);
  `.play(clipName)` (crossfade; Idle/Talk loop, others play once then return to Idle);
  `.setMorph(name, 0..1)`; `.setJaw(0..1 | null)`; `.speakWith(HTMLAudioElement)` (volume-based lip sync);
  `.lookAt(x, y | null)` (eyes, -1..1); `.update(dt)` (must be called every frame); `.dispose()`.
- Animation clips: Idle (4 s loop), Talk (2 s loop), Mouth_Open, Mouth_OpenClose, Blink, Ear_Wiggle, Happy_Nod.
- Morph targets: Jaw_Open, Smile, Frown, Mouth_O, Mouth_Wide, Brows_Up, Brows_Down, Brows_Angry, Brows_Sad, Cheek_Puff.
- Bones: Root, Head, Jaw, Eye_L, Eye_R, Lid_L, Lid_R, Ear_L, Ear_R.

Our site uses: [FILL IN: plain HTML/JS | React | Next.js | Vue | other] with [FILL IN bundler: Vite/Webpack/Next].

Please:
1. Install three.js (pin the version) and add LionMascot.js to the project (fix the `three/addons/` import path if our bundler needs `three/examples/jsm/`).
2. Put the model in the public/static folder and load it with LionMascot.load.
3. Create a reusable component `<LionMascot />` that renders in a transparent canvas inside a sized container, with
   sRGB output, NeutralToneMapping, a RoomEnvironment (or drei Environment) plus one directional light, and a camera at (0,0,2.6) with fov 30.
4. Play `Idle` by default. Expose props/methods to play a clip, set expressions, and speak with an audio URL (start audio only after a user click).
5. Make the eyes follow the mouse pointer.
6. Handle resize, pause rendering when the canvas isn't visible (IntersectionObserver), cap the pixel ratio at 2, and call dispose() on unmount.
7. If it's Next.js/SSR, render the 3D component on the client only.
Don't modify the model files. Keep everything as a separate component so it's easy to place on any page.
---

---

*Source file: `Lion_Mascot 2.blend`, collection `Lion_v3`. Re-export from Blender with
glTF 2.0: include Selected Objects (Lion_v3 + Lion3_Rig), Animation mode "Actions", Shape Keys on, Skinning on.*
