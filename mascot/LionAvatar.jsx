import { useEffect, useRef, useState } from "react";
import "./LionAvatar.css";

// ─────────────────────────────────────────────────────────────
// The 3D Lion mascot (Hologo's rigged glTF lion), reacting to the Lion's
// state: idle, listening, thinking, speaking (lip sync from the real
// voice), happy, sad.
//   <LionAvatar state="speaking" stream={remoteAudioStream} />
// three.js and the model load only when this is first shown. Falls back
// to the 🦁 emoji if WebGL or the model isn't available.
// Files: public/models/lion/Lion_Mascot.glb, src/mascot/LionMascot.js
// ─────────────────────────────────────────────────────────────
const MODEL_URL =
  import.meta.env.VITE_LION_MODEL || "/models/lion/Lion_Mascot.glb";

// The face for each state: morph targets (0 to 1) and where the eyes look
const FACES = {
  idle: { morphs: {}, look: null },
  connecting: { morphs: { Brows_Up: 0.3 }, look: [0, 0.1] },
  listening: { morphs: { Smile: 0.3, Brows_Up: 0.15 }, look: null },
  thinking: { morphs: { Brows_Down: 0.25, Mouth_O: 0.1 }, look: [0.45, 0.5] },
  speaking: { morphs: { Smile: 0.2 }, look: [0, 0] },
  happy: { morphs: { Smile: 1, Brows_Up: 0.6 }, look: [0, 0] },
  sad: { morphs: { Brows_Sad: 0.7, Frown: 0.4 }, look: [0, -0.2] },
};
const ALL_MORPHS = [
  "Smile",
  "Frown",
  "Mouth_O",
  "Brows_Up",
  "Brows_Down",
  "Brows_Sad",
];

export default function LionAvatar({
  state = "idle", // idle | connecting | listening | thinking | speaking | happy | sad
  stream = null, // the Lion's voice (MediaStream) for lip sync
  followPointer = true,
  label = "The Lion",
  className = "",
}) {
  const box = useRef(null);
  const lionRef = useRef(null);
  const stateRef = useRef(state);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const reduceMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  // ── Load three.js, the model and the scene (once) ──
  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    (async () => {
      try {
        const [THREE, { RoomEnvironment }, { LionMascot }] = await Promise.all([
          import("three"),
          import("three/addons/environments/RoomEnvironment.js"),
          import("./LionMascot.js"),
        ]);
        const el = box.current;
        if (disposed || !el) return;

        const renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: true,
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.NeutralToneMapping;
        el.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const pmrem = new THREE.PMREMGenerator(renderer);
        scene.environment = pmrem.fromScene(
          new RoomEnvironment(),
          0.04,
        ).texture;
        scene.environmentIntensity = 0.8;
        const light = new THREE.DirectionalLight(0xfff2e6, 1.6);
        light.position.set(-1, 1.5, 2);
        scene.add(light);
        const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 50);
        camera.position.set(0, 0, 2.6);

        const lion = await LionMascot.load(MODEL_URL, { size: 1 });
        if (disposed) {
          lion.dispose();
          renderer.dispose();
          return;
        }
        scene.add(lion.root);
        lion.play("Idle");
        lionRef.current = lion;

        const resize = () => {
          const w = el.clientWidth || 1;
          const h = el.clientHeight || 1;
          renderer.setSize(w, h, false);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
        };
        resize();
        const ro = new ResizeObserver(resize);
        ro.observe(el);

        // Render only while visible
        const clock = new THREE.Clock();
        const loop = () => {
          lion.update(clock.getDelta());
          renderer.render(scene, camera);
        };
        const io = new IntersectionObserver(([e]) => {
          if (e.isIntersecting) {
            clock.getDelta();
            renderer.setAnimationLoop(loop);
          } else renderer.setAnimationLoop(null);
        });
        io.observe(el);

        setReady(true);
        cleanup = () => {
          io.disconnect();
          ro.disconnect();
          renderer.setAnimationLoop(null);
          lion.dispose();
          pmrem.dispose();
          renderer.dispose();
          renderer.domElement.remove();
          lionRef.current = null;
        };
      } catch (err) {
        console.warn(
          "[lion avatar] using the emoji instead:",
          err?.message || err,
        );
        if (!disposed) setFailed(true);
      }
    })();
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  // ── Face and clip for the current state ──
  useEffect(() => {
    const prev = stateRef.current;
    stateRef.current = state;
    const lion = lionRef.current;
    if (!lion) return;
    const face = FACES[state] || FACES.idle;
    ALL_MORPHS.forEach((m) => lion.setMorph(m, face.morphs[m] || 0));
    if (!followPointer || face.look) lion.lookAt(...(face.look || [null]));
    if (state === "speaking") lion.play(reduceMotion ? "Idle" : "Talk");
    else if (state === "happy") lion.play("Happy_Nod");
    else lion.play("Idle");
    if (state === "listening" && prev !== "listening" && !reduceMotion)
      lion.play("Ear_Wiggle");
  }, [state, ready, followPointer, reduceMotion]);

  // ── Eyes follow the pointer (when the face isn't looking somewhere) ──
  useEffect(() => {
    if (!followPointer || reduceMotion) return;
    const onMove = (e) => {
      const lion = lionRef.current;
      if (!lion || FACES[stateRef.current]?.look) return;
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      const x = (e.clientX - (r.left + r.width / 2)) / (window.innerWidth / 2);
      const y =
        -(e.clientY - (r.top + r.height / 2)) / (window.innerHeight / 2);
      lion.lookAt(Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y)));
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [followPointer, reduceMotion]);

  // ── Lip sync from the Lion's real voice ──
  useEffect(() => {
    if (!stream || state !== "speaking" || reduceMotion) {
      lionRef.current?.setJaw(null);
      return;
    }
    let ctx;
    let raf = 0;
    try {
      ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser); // analysis only: the <audio> element plays the sound
      const data = new Float32Array(analyser.fftSize);
      let jaw = 0;
      const tick = () => {
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        const rms = Math.sqrt(sum / data.length);
        const target = Math.min(1, Math.max(0, (rms - 0.015) * 9));
        jaw += (target - jaw) * 0.45; // smooth, so the mouth doesn't flicker
        lionRef.current?.setJaw(jaw);
        raf = requestAnimationFrame(tick);
      };
      ctx.resume().catch(() => {});
      tick();
    } catch (err) {
      console.warn("[lion avatar] lip sync unavailable:", err?.message || err);
    }
    return () => {
      cancelAnimationFrame(raf);
      lionRef.current?.setJaw(null);
      ctx?.close().catch(() => {});
    };
  }, [stream, state, reduceMotion]);

  return (
    <span
      ref={box}
      className={`lion-avatar lion-avatar--${state}${ready ? " lion-avatar--ready" : ""} ${className}`}
      role="img"
      aria-label={`${label}${state && state !== "idle" ? `, ${state}` : ""}`}
    >
      {(!ready || failed) && (
        <span className="lion-avatar__emoji" aria-hidden="true">
          🦁
        </span>
      )}
    </span>
  );
}
