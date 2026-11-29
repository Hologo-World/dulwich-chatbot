// ─────────────────────────────────────────────────────────────
// Voice calls with OpenAI Realtime (gpt-realtime-2) over WebRTC.
//
// Same interface as startVoiceCall in compass/akemaBridge.js, so the chat,
// captions, mini call bar, retries and language switching work unchanged:
//   startOpenAIVoiceCall({ onStatus, onTranscript, onEnd, onContext,
//                          onAudioBlocked, context, languageName })
//   → { setMuted(bool), end(), enableAudio() }
//
// Flow: our server (/api/realtime-session) creates a short-lived key with
// the persona, the child's details and the tools → the browser connects to
// OpenAI directly → the agent calls our tools (/api/dcb-search,
// /api/meeting-slots, /api/book-meeting) through the data channel.
// ─────────────────────────────────────────────────────────────

const log = (...a) => console.info("[compass voice/openai]", ...a);

function voiceError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

async function getMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw voiceError(
      "mic-missing",
      "This browser cannot use a microphone here.",
    );
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    log("microphone failed:", err.name, err.message);
    if (err.name === "NotAllowedError" || err.name === "SecurityError") {
      throw voiceError("mic-denied", "Microphone access was blocked.");
    }
    if (err.name === "NotFoundError" || err.name === "OverconstrainedError") {
      throw voiceError("mic-missing", "No microphone was found.");
    }
    if (err.name === "NotReadableError" || err.name === "AbortError") {
      throw voiceError(
        "mic-busy",
        "The microphone is being used by another app.",
      );
    }
    throw voiceError(
      "mic-denied",
      err.message || "The microphone could not be used.",
    );
  }
}

// ── The agent's tools, run in the browser via our own API ──
async function runTool(name, args) {
  try {
    if (name === "search_dcb_knowledge") {
      const r = await fetch(
        `/api/dcb-search?q=${encodeURIComponent(args.query || "")}`,
      );
      const data = await r.json();
      log(
        `search "${args.query}" → ${data.results?.length || 0} results (${data.mode}, ${data.ms} ms)`,
      );
      return data;
    }
    if (name === "find_meeting_times") {
      const r = await fetch("/api/meeting-slots");
      return await r.json();
    }
    if (name === "book_meeting") {
      const r = await fetch("/api/book-meeting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      return await r.json();
    }
    return { error: `Unknown tool ${name}` };
  } catch (err) {
    console.error("[compass voice/openai] tool failed", name, err);
    return { error: "The tool could not be reached just now." };
  }
}

const TOOL_NOTES = {
  search_dcb_knowledge: "Checking DCB’s verified information…",
  find_meeting_times: "Looking for free times with Admissions…",
  book_meeting: "Booking the video call…",
};

export async function startOpenAIVoiceCall({
  onStatus,
  onTranscript,
  onEnd,
  onContext,
  onAudioBlocked,
  context = null,
  languageName = null,
} = {}) {
  const started = performance.now();
  const elapsed = () => `${Math.round(performance.now() - started)} ms`;

  onStatus?.("connecting");
  const mic = await getMicrophone();
  log("microphone OK after", elapsed());

  // 1. A short-lived key from our server, with persona, context and tools set
  let token;
  try {
    const r = await fetch("/api/realtime-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context, languageName }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      mic.getTracks().forEach((t) => t.stop());
      log("session refused:", r.status, data.error);
      throw voiceError(
        r.status === 429 ? "lines-busy" : "service",
        data.error || "Voice is unavailable.",
      );
    }
    token = data.value;
    log("session key ready after", elapsed(), `(${data.model})`);
  } catch (err) {
    mic.getTracks().forEach((t) => t.stop());
    throw err.code ? err : voiceError("service", err.message);
  }

  // 2. WebRTC connection straight to OpenAI
  const pc = new RTCPeerConnection();
  const audioEl = document.createElement("audio");
  audioEl.autoplay = true;
  audioEl.setAttribute("data-compass-voice", "");
  document.body.appendChild(audioEl);

  pc.ontrack = (e) => {
    audioEl.srcObject = e.streams[0];
    audioEl
      .play()
      .then(() => onAudioBlocked?.(false))
      .catch(() => onAudioBlocked?.(true)); // the browser wants a click first
  };
  mic.getTracks().forEach((t) => pc.addTrack(t, mic));
  const dc = pc.createDataChannel("oai-events");

  let ended = false;
  const finish = (reason = "ended") => {
    if (ended) return;
    ended = true;
    window.removeEventListener("pagehide", onPageHide);
    try {
      dc.close();
    } catch {
      /* already closed */
    }
    pc.close();
    mic.getTracks().forEach((t) => t.stop());
    audioEl.remove();
    log("call ended:", reason, "after", elapsed());
    onEnd?.(reason);
  };
  const onPageHide = () => finish("ended");
  window.addEventListener("pagehide", onPageHide);

  pc.onconnectionstatechange = () => {
    log("connection:", pc.connectionState);
    if (pc.connectionState === "failed") finish("CONNECTION_FAILED");
    if (pc.connectionState === "disconnected") {
      // brief network blips recover by themselves; give it a few seconds
      setTimeout(
        () =>
          pc.connectionState === "disconnected" && finish("CONNECTION_LOST"),
        5000,
      );
    }
  };

  const send = (event) =>
    dc.readyState === "open" && dc.send(JSON.stringify(event));

  // ── Events from OpenAI ──
  const partial = new Map(); // item_id → text so far
  const pendingTools = []; // promises of tool outputs for the current response
  dc.onmessage = async (msg) => {
    let e;
    try {
      e = JSON.parse(msg.data);
    } catch {
      return;
    }
    switch (e.type) {
      case "session.created":
        log("session started after", elapsed());
        break;

      // The parent
      case "input_audio_buffer.speech_started":
        onStatus?.("listening");
        break;
      case "conversation.item.input_audio_transcription.delta": {
        const text = (partial.get(e.item_id) || "") + (e.delta || "");
        partial.set(e.item_id, text);
        onTranscript?.({ id: e.item_id, role: "user", text });
        break;
      }
      case "conversation.item.input_audio_transcription.completed":
        partial.delete(e.item_id);
        onTranscript?.({
          id: e.item_id,
          role: "user",
          text: e.transcript || "",
          final: true,
        });
        break;

      // The Lion
      case "response.created":
        onStatus?.("thinking");
        break;
      case "output_audio_buffer.started":
        onStatus?.("speaking");
        break;
      case "output_audio_buffer.stopped":
        onStatus?.("listening");
        break;
      case "response.output_audio_transcript.delta": {
        const key = `a-${e.item_id}`;
        const text = (partial.get(key) || "") + (e.delta || "");
        partial.set(key, text);
        onTranscript?.({ id: key, role: "assistant", text });
        break;
      }
      case "response.output_audio_transcript.done":
        partial.delete(`a-${e.item_id}`);
        onTranscript?.({
          id: `a-${e.item_id}`,
          role: "assistant",
          text: e.transcript || "",
          final: true,
        });
        break;

      // Tools: run them, then let the Lion continue with the results
      case "response.function_call_arguments.done": {
        let args = {};
        try {
          args = JSON.parse(e.arguments || "{}");
        } catch {
          /* leave empty */
        }
        log("tool:", e.name, args);
        if (TOOL_NOTES[e.name]) {
          onTranscript?.({
            id: `tool-${e.call_id}`,
            role: "note",
            text: TOOL_NOTES[e.name],
            final: true,
          });
        }
        pendingTools.push(
          runTool(e.name, args).then((result) => ({
            call_id: e.call_id,
            result,
          })),
        );
        break;
      }
      case "response.done": {
        // (the status returns to "listening" when the audio finishes playing)
        if (!pendingTools.length) break;
        const outputs = await Promise.all(pendingTools.splice(0));
        outputs.forEach(({ call_id, result }) =>
          send({
            type: "conversation.item.create",
            item: {
              type: "function_call_output",
              call_id,
              output: JSON.stringify(result),
            },
          }),
        );
        send({ type: "response.create" });
        break;
      }

      case "error":
        console.error("[compass voice/openai] OpenAI error:", e.error);
        break;
      default:
        break;
    }
  };

  dc.onopen = () => {
    log("connected after", elapsed());
    // The child's details are already in the session instructions
    if (context) onContext?.("shared");
    onStatus?.("thinking");
    send({ type: "response.create" }); // the Lion greets first
  };

  // 3. Exchange connection details (SDP) with OpenAI
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const sdp = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      body: offer.sdp,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/sdp",
      },
    });
    if (!sdp.ok)
      throw new Error(`OpenAI answered ${sdp.status}: ${await sdp.text()}`);
    await pc.setRemoteDescription({ type: "answer", sdp: await sdp.text() });
  } catch (err) {
    console.error("[compass voice/openai] could not connect", err);
    finish("CONNECT_FAILED");
    throw voiceError("service", "The voice service could not be reached.");
  }

  return {
    setMuted: (muted) =>
      mic.getAudioTracks().forEach((t) => (t.enabled = !muted)),
    end: () => finish("ended"),
    enableAudio: async () => {
      try {
        await audioEl.play();
        onAudioBlocked?.(false);
      } catch {
        onAudioBlocked?.(true);
      }
    },
  };
}
