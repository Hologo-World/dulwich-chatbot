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
// ctx: { onBookingRequest, offeredSlots, previousBooking }
async function runTool(name, args, ctx = {}) {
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
    if (name === "show_photos") {
      const r = await fetch(
        `/api/dcb-photos?q=${encodeURIComponent(args.query || "")}`,
      );
      const data = await r.json();
      log(
        `photos "${args.query}" → ${data.photos?.length || 0} photo(s)${data.tour ? " + tour" : ""}`,
      );
      return data;
    }
    if (name === "find_meeting_times") {
      const r = await fetch("/api/meeting-slots");
      return await r.json();
    }
    if (name === "book_meeting") {
      // The parent types their name and email in a form, never out loud.
      // Return as soon as the form is open, so the Lion can say so now;
      // the outcome is reported to the Lion when the parent books or closes it.
      if (!ctx.onBookingRequest)
        return { error: "Booking is not available here." };
      const formClosed = ctx.onBookingRequest({
        start: args.start,
        slots: ctx.offeredSlots || [],
        childName: args.childName || "",
        previous: ctx.previousBooking || null,
      });
      formClosed.then(async (details) => {
        if (!details) {
          ctx.onBookingResult?.({ booked: false, cancelled: true });
          return;
        }
        try {
          const r = await fetch("/api/book-meeting", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              parentName: details.parentName,
              email: details.email,
              start: details.start,
              childName: args.childName,
              yearGroup: args.yearGroup,
              topic: args.topic,
            }),
          });
          const result = await r.json();
          // Replacing an earlier booking: cancel it once the new one is made
          if (result.booked && details.replaceEventId) {
            const c = await fetch("/api/cancel-meeting", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ eventId: details.replaceEventId }),
            });
            result.replacedEarlierBooking = c.ok;
          }
          ctx.onBookingResult?.(result);
        } catch {
          ctx.onBookingResult?.({
            booked: false,
            error: "The booking could not be completed.",
          });
        }
      });
      return {
        formOpen: true,
        note: "The booking form is now on the parent's screen. Tell them in one short sentence to add their name and email and press Book, then wait. You'll be told when they have booked or closed the form.",
      };
    }
    return { error: `Unknown tool ${name}` };
  } catch (err) {
    console.error("[compass voice/openai] tool failed", name, err);
    return { error: "The tool could not be reached just now." };
  }
}

// Is a transcribed utterance real speech, or noise (a sniff, a cough, "mm")?
// While the Lion is talking, it takes a few words to interrupt it.
const FILLERS = new Set(
  "a an the um uh er erm hm hmm mm mhm ah oh eh huh so and but ok okay yeah yes no right".split(
    " ",
  ),
);
function isMeaningful(text, lionSpeaking) {
  const clean = String(text || "")
    .replace(/[\[(][^\])]*[\])]/g, " ") // [sniff], (coughs)
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .trim();
  if (!clean) return false;
  if (/\p{Script=Han}/u.test(clean))
    return clean.replace(/\s/g, "").length >= (lionSpeaking ? 4 : 1);
  const words = clean.toLowerCase().split(/\s+/);
  if (lionSpeaking) return words.length >= 3; // "thank you" or "mm yes" won't cut the Lion off
  return words.some((w) => !FILLERS.has(w)) || words.length >= 2;
}

const TOOL_NOTES = {
  find_meeting_times: "Looking for free times with Admissions…",
  book_meeting: "A booking form is open on your screen…",
};

export async function startOpenAIVoiceCall({
  onStatus,
  onTranscript,
  onEnd,
  onContext,
  onAudioBlocked,
  context = null,
  languageName = null,
  onBookingRequest = null, // (request) => Promise<{ parentName, email, start, replaceEventId } | null>
  onAudioStream = null, // the Lion's voice as a MediaStream (for the mascot's lip sync)
} = {}) {
  const started = performance.now();
  const elapsed = () => `${Math.round(performance.now() - started)} ms`;

  onStatus?.("connecting");
  const mic = await getMicrophone();
  log("microphone OK after", elapsed());

  // 1. A short-lived key from our server, with persona, context and tools set
  let token;
  let speed = 1;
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
    speed = Number(data.speed) || 1;
    log(
      "session key ready after",
      elapsed(),
      `(${data.model}, voice ${data.voice}, speed ${speed})`,
    );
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
    onAudioStream?.(e.streams[0]);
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
    clearTimeout(replyTimer);
    try {
      captions.clear();
    } catch {
      /* not set up yet */
    }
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

  // ── Booking state for this call ──
  const booking = { offeredSlots: [], previousBooking: null };

  // The parent booked (or closed the form): show the card, tell the Lion
  const bookingFinished = (result) => {
    if (ended) return;
    if (result.booked) {
      booking.previousBooking = {
        eventId: result.eventId,
        label: result.label,
      };
      onTranscript?.({
        id: `meeting-${result.eventId || Date.now()}`,
        role: "note",
        text: "Video call booked",
        meeting: {
          url: result.meetLink,
          when: result.label,
          email: result.invitedEmail,
          replaced: !!result.replacedEarlierBooking,
        },
        final: true,
      });
    }
    const text = result.booked
      ? `The parent has booked the video call for ${result.label}${result.replacedEarlierBooking ? ", replacing their earlier booking" : ""}. The invitation has been emailed to them. Confirm this in one warm sentence (say the day and time, not the email address or link).`
      : result.cancelled
        ? "The parent closed the booking form without booking. In one sentence, ask if they would like a different time or have any other questions."
        : `The booking didn't go through (${result.error || "unknown problem"}). Apologise briefly and offer to try another time.`;
    send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "system",
        content: [{ type: "input_text", text }],
      },
    });
    // Only one reply at a time: if the Lion is mid-reply, confirm right after it
    if (responseActive) confirmAfterReply = true;
    else send({ type: "response.create" });
  };
  let responseActive = false;
  let confirmAfterReply = false;

  // ── Sources waiting to be shown after the next spoken answer ──
  const pendingSources = [];
  const flushSources = () => {
    if (!pendingSources.length) return;
    const sources = pendingSources.splice(0, 5);
    pendingSources.length = 0;
    onTranscript?.({
      id: `sources-${Date.now()}`,
      role: "note",
      text: "From DCB’s verified information",
      sources,
      final: true,
    });
  };

  // ── Captions paced to the voice ──
  // OpenAI sends the words much faster than it speaks them, and WebRTC gives
  // no word timings. So captions are revealed at the voice's speaking rate,
  // and that rate is LEARNED: after each answer, Compass compares how long
  // the audio played with how much text it contained, and adjusts.
  const captions = (() => {
    const items = []; // { key, text, done, shown }
    let playing = false;
    let timer = null;
    let rate = 13 * speed; // characters a second; corrected after each answer
    let playStart = 0;
    let playKeys = new Set(); // captions spoken during this stretch of audio
    let playSpoken = 0; // characters of those already finished
    const show = (it, final = false) => {
      let cut = final ? it.text.length : Math.floor(it.shown);
      if (!final && cut < it.text.length) {
        const space = it.text.lastIndexOf(" ", cut); // end on a whole word
        cut = space > 0 ? space : 0;
      }
      onTranscript?.({
        id: it.key,
        role: "assistant",
        text: it.text.slice(0, cut),
        ...(final ? { final: true } : {}),
      });
    };
    const finishItem = (it) => {
      if (playKeys.has(it.key)) {
        playSpoken += it.text.length;
        playKeys.delete(it.key);
      }
      show(it, true);
      items.splice(items.indexOf(it), 1);
      flushSources(); // sources go after the answer they belong to
    };
    const tick = () => {
      const it = items[0];
      if (!it) return;
      it.shown = Math.min(it.text.length, it.shown + rate / 10);
      show(it);
      if (it.done && it.shown >= it.text.length) finishItem(it);
    };
    const start = () => {
      if (!timer) timer = setInterval(tick, 100);
    };
    const stop = () => {
      clearInterval(timer);
      timer = null;
    };
    return {
      add(key, delta) {
        let it = items.find((i) => i.key === key);
        if (!it) items.push((it = { key, text: "", done: false, shown: 0 }));
        it.text += delta;
        if (playing) {
          playKeys.add(key);
          start();
        }
      },
      done(key, transcript) {
        const it = items.find((i) => i.key === key);
        if (!it) return;
        if (transcript) it.text = transcript;
        it.done = true;
        if (!playing) finishItem(it); // no audio playing: show it whole
      },
      audioStarted() {
        playing = true;
        playStart = performance.now();
        playKeys = new Set(items.map((it) => it.key));
        playSpoken = 0;
        start();
      },
      audioStopped(interrupted = false) {
        playing = false;
        stop();
        // Learn the real speaking rate from this stretch of audio
        const seconds = (performance.now() - playStart) / 1000;
        const spoken =
          playSpoken +
          items
            .filter((it) => playKeys.has(it.key))
            .reduce((n, it) => n + it.text.length, 0);
        if (!interrupted && seconds > 2 && spoken > 30) {
          const measured = spoken / seconds;
          rate = Math.min(22, Math.max(7, rate * 0.5 + measured * 0.5));
          log(
            `caption pace ${rate.toFixed(1)} characters/s (measured ${measured.toFixed(1)})`,
          );
        }
        // the voice has finished (or was interrupted): show the rest
        [...items].forEach((it) =>
          it.done ? finishItem(it) : show(it, false),
        );
      },
      clear() {
        stop();
        items.length = 0;
      },
    };
  })();

  // ── Turn-taking: Compass decides when the Lion replies ──
  let lionSpeaking = false;
  let replyTimer = null;
  const scheduleReply = () => {
    clearTimeout(replyTimer);
    // a short pause, in case the parent is only taking a breath mid-thought
    replyTimer = setTimeout(() => send({ type: "response.create" }), 700);
  };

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
        clearTimeout(replyTimer); // the parent is still talking
        if (!lionSpeaking) onStatus?.("listening");
        break;
      case "conversation.item.input_audio_transcription.delta": {
        const text = (partial.get(e.item_id) || "") + (e.delta || "");
        partial.set(e.item_id, text);
        onTranscript?.({ id: e.item_id, role: "user", text });
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        partial.delete(e.item_id);
        const said = e.transcript || "";
        if (!isMeaningful(said, lionSpeaking)) {
          // noise: forget it completely (no caption, no reply, no interruption)
          log("ignored noise:", JSON.stringify(said));
          send({ type: "conversation.item.delete", item_id: e.item_id });
          onTranscript?.({
            id: e.item_id,
            role: "user",
            text: "",
            final: true,
          });
          break;
        }
        onTranscript?.({
          id: e.item_id,
          role: "user",
          text: said,
          final: true,
        });
        if (lionSpeaking) {
          // real words while the Lion talks: let the parent take over
          log("parent interrupted");
          send({ type: "response.cancel" });
          send({ type: "output_audio_buffer.clear" });
        }
        scheduleReply();
        break;
      }

      // The Lion
      case "response.created":
        responseActive = true;
        onStatus?.("thinking");
        break;
      case "output_audio_buffer.started":
        lionSpeaking = true;
        onStatus?.("speaking");
        captions.audioStarted();
        break;
      case "output_audio_buffer.stopped":
        lionSpeaking = false;
        onStatus?.("listening");
        captions.audioStopped();
        break;
      case "output_audio_buffer.cleared": // the parent interrupted
        lionSpeaking = false;
        onStatus?.("listening");
        captions.audioStopped(true);
        break;
      case "response.output_audio_transcript.delta":
        captions.add(`a-${e.item_id}`, e.delta || "");
        break;
      case "response.output_audio_transcript.done":
        captions.done(`a-${e.item_id}`, e.transcript || "");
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
          runTool(e.name, args, {
            onBookingRequest,
            onBookingResult: bookingFinished,
            offeredSlots: booking.offeredSlots,
            previousBooking: booking.previousBooking,
          }).then((result) => {
            if (e.name === "find_meeting_times" && result.slots?.length) {
              booking.offeredSlots = result.slots;
            }

            // Free times with Admissions: listed on screen while the Lion offers them
            if (e.name === "find_meeting_times" && result.slots?.length) {
              onTranscript?.({
                id: `slots-${e.call_id}`,
                role: "note",
                text: "Free times for a video call with Admissions",
                slots: result.slots.map((sl) => sl.label),
                final: true,
              });
            }
            // Photos the parent asked to see: on screen straight away
            if (
              e.name === "show_photos" &&
              (result.photos?.length || result.tour)
            ) {
              onTranscript?.({
                id: `photos-${e.call_id}`,
                role: "note",
                text: "Photos from DCB",
                photos: result.photos || [],
                tour: !!result.tour,
                final: true,
              });
            }
            // Which DCB pages and documents the answer comes from: shown
            // once the Lion has finished saying that answer
            if (e.name === "search_dcb_knowledge") {
              // Web pages (with links and photos) and documents (by name)
              const seen = new Set();
              const sources = (result.results || [])
                .map((r) => ({
                  title: r.url ? r.title.replace(/^[^:]+:\s*/, "") : r.title,
                  url: r.url || null,
                }))
                .filter((r) => {
                  const key = r.url || r.title;
                  return !seen.has(key) && seen.add(key);
                });
              sources.forEach((src) => {
                if (
                  !pendingSources.some(
                    (p) => (p.url || p.title) === (src.url || src.title),
                  )
                ) {
                  pendingSources.push(src);
                }
              });
            }
            return { call_id: e.call_id, result };
          }),
        );
        break;
      }
      case "response.done": {
        responseActive = false;
        if (confirmAfterReply && !pendingTools.length) {
          confirmAfterReply = false;
          send({ type: "response.create" });
          break;
        }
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
    // The language button during a call: no restart needed, the Lion switches
    setLanguage: (name) => {
      send({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "system",
          content: [
            {
              type: "input_text",
              text: `The parent has chosen ${name}. From now on, speak ${name} naturally and fluently, keeping the whole conversation's context.`,
            },
          ],
        },
      });
      log("language switched to", name);
    },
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
