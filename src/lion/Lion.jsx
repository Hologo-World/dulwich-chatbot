import {
  lazy,
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  askInline,
  forgetConversation,
  openAkemaChat,
  getLanguages,
  preloadVoice,
  setLanguage,
  startVoiceCall,
  voiceAvailable,
} from "../compass/akemaBridge";
import { emptyFamily, loadFamily, saveFamily } from "../compass/storage";
import { findGapTopics, logGap } from "../compass/gaps";
import { cleanAnswer, mediaFor, spokenLinks, VIRTUAL_TOUR } from "./media";
import { startOpenAIVoiceCall } from "../../voice/openaiVoice";
import { askOpenAI } from "../chat/openaiChat";
import { track } from "../analytics/track";
import "./LionChat.css";

// The 3D mascot loads only when first shown (three.js is large)
const LionAvatar = lazy(() => import("../../mascot/LionAvatar"));
// The mascot's mood for each call status
const AVATAR_STATE = {
  connecting: "connecting",
  joining: "connecting",
  reconnecting: "connecting",
  initializing: "connecting",
  listening: "listening",
  thinking: "thinking",
  speaking: "speaking",
  error: "sad",
};
function Mascot({ state = "idle", stream = null, className = "" }) {
  return (
    <Suspense
      fallback={
        <span className={`lion-avatar ${className}`} aria-hidden="true">
          <span className="lion-avatar__emoji">🦁</span>
        </span>
      }
    >
      <LionAvatar state={state} stream={stream} className={className} />
    </Suspense>
  );
}

// ─────────────────────────────────────────────────────────────
// "Ask the Lion": answers from the Akema agent, shown on the page.
//   useLion()        – ask, askInSheet, openSheet, openChat, ...
//   useLionAnswer()  – [state, run] for an inline answer in any card
//   LionAnswerCard   – renders one answer (pending / done / error)
// The Akema bubble stays a separate, optional full chat.
// ─────────────────────────────────────────────────────────────

// Which service runs voice calls.
// Set VITE_VOICE_PROVIDER: "akema", or a neutral word like "lion" for our own
// service (the value is built into the site, so no provider names).
const VOICE_PROVIDER = (
  import.meta.env.VITE_VOICE_PROVIDER || "akema"
).toLowerCase();
const USE_OPENAI_VOICE = VOICE_PROVIDER !== "akema"; // any other value (e.g. "lion") = our own service
const startCallWith = USE_OPENAI_VOICE ? startOpenAIVoiceCall : startVoiceCall;
// Which service answers typed questions (chat, journey cards, pathways):
// "openai" (our DCB knowledge base, /api/chat) or "akema"
const USE_OPENAI_CHAT =
  (import.meta.env.VITE_CHAT_PROVIDER || "akema").toLowerCase() !== "akema";

const LionContext = createContext(null);
export const useLion = () => useContext(LionContext);

// ── One chat per child, kept in this browser ────────────────
// threads: { [childId]: entries[] }
// sent:    { [childId]: the family context the Lion already has }
const THREADS_KEY = "compass-lion-threads";
const SENT_KEY = "compass-lion-sent";
const OLD_THREAD_KEY = "compass-lion-thread"; // the single shared chat from before

const readJSON = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const writeJSON = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
};
const finished = (list) =>
  (Array.isArray(list) ? list : []).filter((m) => m.status !== "pending");

function loadThreads(firstChildId) {
  const saved = readJSON(THREADS_KEY, null);
  if (saved && typeof saved === "object") {
    return Object.fromEntries(
      Object.entries(saved).map(([k, v]) => [k, finished(v)]),
    );
  }
  // Move the old shared chat to the first child
  const old = finished(readJSON(OLD_THREAD_KEY, []));
  return old.length ? { [firstChildId]: old } : {};
}

// The family always exists, so every question belongs to a child's chat
function initialChildId() {
  let family = loadFamily();
  if (!family) {
    family = emptyFamily();
    saveFamily(family);
  }
  return family.activeId || family.children[0]?.id;
}

const SUGGESTIONS = [
  "What makes DCB different?",
  "How is Mandarin taught at DCB?",
  "What are the steps to apply?",
  "What sport can students do?",
];

// onOpen: called whenever the chat opens (the site opens the journey behind it)
export function LionProvider({ children, onLink, onOpen }) {
  const [sheetOpen, setSheetOpen] = useState(false);

  // Whose chat is showing: follows the child selected in the journey
  const [activeKey, setActiveKey] = useState(initialChildId);
  const activeKeyRef = useRef(activeKey);
  const [threads, setThreads] = useState(() => loadThreads(activeKey));
  const sent = useRef(readJSON(SENT_KEY, {}));

  const pageContext = useRef(null); // the active child's selections, as a sentence
  const [contextLabel, setContextLabel] = useState(null); // e.g. "Maya"
  const [memory, setMemory] = useState([]); // e.g. ["Year 4, age 8", "Art"]
  const [familyList, setFamilyList] = useState([]); // [{ id, label }]
  const familyListRef = useRef(familyList);
  useEffect(() => {
    familyListRef.current = familyList;
  }, [familyList]);
  const [requestedChild, setRequestedChild] = useState(null);
  const [viewer, setViewer] = useState(null); // a photo, video or the tour, shown in Compass

  // The Lion's language: what Akema has switched on for this website
  const [languages, setLanguages] = useState({
    current: "en",
    options: [{ tag: "en", name: "English" }],
  });
  const langRef = useRef(languages);
  useEffect(() => {
    langRef.current = languages;
  }, [languages]);
  useEffect(() => {
    getLanguages().then((l) => {
      if (!l) return;
      // OpenAI voice and chat speak Mandarin even if Akema doesn't offer it
      if (
        (USE_OPENAI_VOICE || USE_OPENAI_CHAT) &&
        !l.options.some((o) => o.tag.startsWith("zh"))
      ) {
        l = { ...l, options: [...l.options, { tag: "zh", name: "中文" }] };
      }
      setLanguages(l);
    });
  }, []);
  const changeLanguage = useCallback(async (tag) => {
    const name =
      langRef.current.options.find((o) => o.tag === tag)?.name || tag;
    setLanguages((l) => ({ ...l, current: tag }));
    track("language", { tag, name });
    await setLanguage(tag);
    // Akema fixes a conversation's language when the conversation starts,
    // so every child gets a fresh conversation in the new language. Their
    // details are sent again with the next question, so nothing is lost.
    Object.keys(readJSON("compass-lion-conversations", {})).forEach((k) =>
      forgetConversation(k),
    );
    sent.current = {};
    writeJSON(SENT_KEY, {});
    // A small note in the open chat
    const key = activeKeyRef.current;
    setThreads((all) => ({
      ...all,
      [key]: [
        ...(all[key] || []),
        {
          id: `lang-${Date.now()}`,
          kind: "note",
          status: "done",
          text: `The Lion will now reply in ${name}.`,
          at: new Date().toISOString(),
        },
      ],
    }));
  }, []);

  const onLinkRef = useRef(onLink);
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  }, [onOpen]);
  useEffect(() => {
    onLinkRef.current = onLink;
  }, [onLink]);

  useEffect(() => {
    writeJSON(
      THREADS_KEY,
      Object.fromEntries(
        Object.entries(threads).map(([k, v]) => [k, finished(v).slice(-50)]),
      ),
    );
  }, [threads]);

  const updateThread = (key, fn) =>
    setThreads((all) => ({ ...all, [key]: fn(all[key] || []) }));

  // Every question goes into the chat of the child it was asked for, and to
  // that child's own Akema conversation. The child's selections are sent the
  // first time and again whenever they change, so the Lion always knows them.
  const ask = useCallback(async (question, { context, source } = {}) => {
    const key = activeKeyRef.current;
    const id = `${Date.now()}-${Math.random()}`;
    track("question", {
      text: question,
      source: source || "chat",
      channel: "text",
    });
    updateThread(key, (t) => [
      ...t,
      { id, question, source, status: "pending", at: new Date().toISOString() },
    ]);
    // Akema accepts up to 500 characters per message: if the child's details
    // and the question don't fit together, send the question on its own
    // (the details stay "unsent", so they go with the next question that fits)
    const withContext =
      context && context !== sent.current[key]
        ? `${context} ${question}`
        : null;
    const contextFits = withContext && withContext.length <= 440;
    const base = contextFits ? withContext : question;
    // Outside English, ask for answers in the chosen language
    const lang = langRef.current;
    const langName = lang.options.find((o) => o.tag === lang.current)?.name;
    const message =
      lang.current !== "en" && langName
        ? `${base} (Please answer in ${langName}.)`
        : base;
    try {
      let answer;
      if (USE_OPENAI_CHAT) {
        // Our knowledge base: send the recent conversation and the child's
        // details every time (no message-length limit here)
        const history = (threadsRef.current[key] || [])
          .filter(
            (m) =>
              m.status === "done" &&
              m.question &&
              m.answer &&
              m.kind !== "voice",
          )
          .slice(-6)
          .flatMap((m) => [
            { role: "user", content: m.question },
            { role: "assistant", content: m.answer },
          ]);
        try {
          answer = await askOpenAI(question, {
            history,
            context: context || pageContext.current,
            languageName: langName || null,
          });
        } catch {
          // The main service is unavailable (e.g. out of credit): answer
          // through the backup so the family still gets a reply
          console.info("[compass chat] using the backup service");
          answer = await askInline(message, { conversationKey: key });
        }
      } else {
        answer = await askInline(message, { conversationKey: key });
      }
      // "I don't have verified DCB information about X" → the gap list
      findGapTopics(answer).forEach((topic) =>
        logGap(topic, {
          source: "chat",
          question,
          child: familyListRef.current.find((c) => c.id === key)?.label || null,
        }),
      );
      if (context && (contextFits || context === sent.current[key])) {
        sent.current = { ...sent.current, [key]: context };
        writeJSON(SENT_KEY, sent.current);
      }
      updateThread(key, (t) =>
        t.map((m) => (m.id === id ? { ...m, status: "done", answer } : m)),
      );
      return answer;
    } catch (err) {
      updateThread(key, (t) =>
        t.map((m) =>
          m.id === id ? { ...m, status: "error", answer: err.message } : m,
        ),
      );
      throw err;
    }
  }, []);

  // Adds a finished entry (e.g. a voice call transcript) to a child's chat
  const addEntry = useCallback((entry, key = activeKeyRef.current) => {
    updateThread(key, (t) => [
      ...t,
      {
        id: `${Date.now()}-${Math.random()}`,
        status: "done",
        at: new Date().toISOString(),
        ...entry,
      },
    ]);
  }, []);

  const openSheet = useCallback(() => {
    setSheetOpen(true);
    onOpenRef.current?.();
  }, []);

  const askInSheet = useCallback(
    (question, opts = {}) => {
      openSheet();
      ask(question, {
        context: opts.context ?? pageContext.current,
        source: opts.source,
      }).catch(() => {
        /* the error is shown in the conversation */
      });
    },
    [ask, openSheet],
  );

  const closeSheet = useCallback(() => setSheetOpen(false), []);

  // Called by the open child's journey: who they are and what's known about them
  const setPageContext = useCallback(
    (c, label = null, childId, memoryChips) => {
      pageContext.current = c;
      setContextLabel(label);
      if (childId) {
        activeKeyRef.current = childId;
        setActiveKey(childId);
      }
      if (memoryChips) setMemory(memoryChips);
    },
    [],
  );

  // The family's children, for the switcher in the chat
  const setChildren = useCallback((list) => setFamilyList(list), []);

  // Switching child from the chat: the journey follows (see Family.jsx)
  const selectChild = useCallback((id) => {
    activeKeyRef.current = id;
    setActiveKey(id);
    setRequestedChild(id);
  }, []);
  const clearRequest = useCallback(() => setRequestedChild(null), []);

  // A child removed from the family: drop their chat and conversation
  const forgetChild = useCallback((id) => {
    setThreads((all) => {
      const next = { ...all };
      delete next[id];
      return next;
    });
    const nextSent = { ...sent.current };
    delete nextSent[id];
    sent.current = nextSent;
    writeJSON(SENT_KEY, nextSent);
    forgetConversation(id);
  }, []);

  // A link that takes the parent somewhere on the page (a journey card or a
  // site section) also slides the chat away, so they can see where they landed.
  // The Lion tab on the right brings the conversation back.
  const handleLink = useCallback((url) => {
    const handled = !!onLinkRef.current?.(url);
    if (handled) setSheetOpen(false);
    return handled;
  }, []);
  const getPageContext = useCallback(() => pageContext.current, []);
  const threadsRef = useRef(threads);
  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);
  const getThread = useCallback((key) => threadsRef.current[key] || [], []);
  const openViewer = useCallback((item) => {
    setViewer(item);
    track(item?.kind === "tour" ? "tour_open" : "photo_view", {
      title: item?.title || item?.alt || "",
    });
  }, []);
  const closeViewer = useCallback(() => setViewer(null), []);
  const thread = threads[activeKey] || [];

  const value = useMemo(
    () => ({
      ask,
      askInSheet,
      sheetOpen,
      openSheet,
      closeSheet,
      thread,
      activeKey,
      handleLink,
      setPageContext,
      contextLabel,
      memory,
      familyList,
      setChildren,
      selectChild,
      requestedChild,
      clearRequest,
      forgetChild,
      addEntry,
      getPageContext,
      viewer,
      openViewer,
      closeViewer,
      getThread,
      languages,
      changeLanguage,
      openChat: openAkemaChat,
    }),
    [
      ask,
      askInSheet,
      sheetOpen,
      openSheet,
      closeSheet,
      thread,
      activeKey,
      handleLink,
      setPageContext,
      contextLabel,
      memory,
      familyList,
      setChildren,
      selectChild,
      requestedChild,
      clearRequest,
      forgetChild,
      addEntry,
      getPageContext,
      viewer,
      openViewer,
      closeViewer,
      getThread,
      languages,
      changeLanguage,
    ],
  );

  return (
    <LionContext.Provider value={value}>
      {children}
      <LionSheet />
      <MediaViewer />
    </LionContext.Provider>
  );
}

// [state, run, reset] for an inline answer. state: { status, question, answer }
export function useLionAnswer(initial) {
  const { ask } = useLion();
  const [state, setState] = useState(() =>
    initial && initial.status === "done" ? initial : { status: "idle" },
  );
  const run = useCallback(
    (question, opts) => {
      setState({ status: "pending", question });
      ask(question, opts).then(
        (answer) => setState({ status: "done", question, answer }),
        (err) => setState({ status: "error", question, answer: err.message }),
      );
    },
    [ask],
  );
  const reset = useCallback(() => setState({ status: "idle" }), []);
  return [state, run, reset];
}

export function LionAnswerCard({ state, inSheet = false }) {
  const { handleLink, openSheet } = useLion();
  if (!state || state.status === "idle") return null;

  return (
    <div
      className="lion-answer"
      aria-live="polite"
      aria-busy={state.status === "pending"}
    >
      <p className="lion-answer__head">
        <span aria-hidden="true">🦁</span> The Lion
      </p>

      {state.status === "pending" && (
        <div className="lion-answer__pending">
          <span className="sr-only">
            Looking through verified DCB information
          </span>
          <i />
          <i />
          <i />
        </div>
      )}

      {state.status === "done" && (
        <>
          <Markdown
            text={cleanAnswer({
              question: state.question,
              answer: state.answer,
            })}
            onLink={handleLink}
          />
          <AnswerMedia question={state.question} answer={state.answer} />
          {!inSheet && (
            <button type="button" className="link" onClick={openSheet}>
              See the whole conversation
            </button>
          )}
        </>
      )}

      {state.status === "error" && (
        <p className="lion-answer__error">{state.answer}</p>
      )}
    </div>
  );
}

// ── The full-page chat, with the journey behind it ──────────
// Closed: a Lion tab on the right edge pulls it back in.
function LionSheet() {
  const {
    sheetOpen,
    openSheet,
    closeSheet,
    thread,
    askInSheet,
    contextLabel,
    handleLink,
    addEntry,
    activeKey,
    memory,
    familyList,
    selectChild,
    getPageContext,
    languages,
    changeLanguage,
  } = useLion();
  const [question, setQuestion] = useState("");
  const endRef = useRef(null);
  const scrollRef = useRef(null); // the conversation's scrolling area
  const columnRef = useRef(null);
  const stickRef = useRef(true); // follow new messages unless the parent scrolled up
  const inputRef = useRef(null);

  // ── Voice ──
  const [voiceOk, setVoiceOk] = useState(false);
  const [call, setCall] = useState(null); // { status, lines, muted, error }
  const callRef = useRef(null);
  const linesRef = useRef([]);
  const mergeRef = useRef(new Map()); // later parts of a sentence → its first bubble
  const retriesRef = useRef(0);
  // The booking form the voice Lion opens: { start, slots, childName, previous, resolve }
  const [bookingForm, setBookingForm] = useState(null);

  useEffect(() => {
    if (!sheetOpen) return;
    let alive = true;
    // OpenAI voice is always available (it speaks English and Mandarin);
    // Akema voice depends on its settings for the language
    (USE_OPENAI_VOICE ? Promise.resolve(true) : voiceAvailable()).then((ok) => {
      if (!alive) return;
      setVoiceOk(ok);
      if (ok && !USE_OPENAI_VOICE) preloadVoice(); // ready before the mic is pressed
    });
    return () => {
      alive = false;
    };
  }, [sheetOpen, languages.current]);

  const startingRef = useRef(false);
  const backupVoiceRef = useRef(false); // switched on if the main voice service fails

  // carryOver: lines to continue with when a call is restarted
  // (e.g. after a language change), so it stays one conversation
  const startCall = async (isRetry = false, carryOver = null) => {
    // One call at a time: ignore double taps (Akema allows 3 calls in total)
    if (!isRetry && (startingRef.current || callRef.current)) return;
    startingRef.current = true;
    if (!isRetry) retriesRef.current = 0;
    // The second retry starts a fresh Akema conversation, in case the
    // child's conversation is what's stopping the call
    const fresh = false;
    const callKey = activeKey; // the child this call is about
    const callStarted = Date.now();
    if (!isRetry && !carryOver) track("voice_call", { phase: "start" });
    const context = getPageContext();
    linesRef.current = carryOver || [];
    mergeRef.current = new Map();
    setCall({
      status: isRetry || carryOver ? "reconnecting" : "connecting",
      lines: linesRef.current,
      muted: false,
    });
    try {
      callRef.current = await (
        backupVoiceRef.current ? startVoiceCall : startCallWith
      )({
        conversationKey: callKey,
        context,
        languageName:
          languages.options.find((o) => o.tag === languages.current)?.name ||
          null,
        fresh,
        onAudioStream: (stream) => setCall((c) => (c ? { ...c, stream } : c)),
        onBookingRequest: (request) =>
          new Promise((resolve) =>
            setBookingForm({
              ...request,
              childName: request.childName || contextLabel || "",
              resolve,
            }),
          ),
        onAudioBlocked: (blocked) =>
          setCall((c) => (c ? { ...c, audioBlocked: blocked } : c)),
        onContext: (result) => {
          if (!context) return; // only the voice rules were sent: nothing to show
          const note = {
            id: "context-note",
            role: "note",
            text:
              result === "shared"
                ? `Shared ${contextLabel || "your child"}’s details with the Lion`
                : `Couldn’t share ${contextLabel || "your child"}’s details with the Lion`,
          };
          linesRef.current = [
            note,
            ...linesRef.current.filter((l) => l.id !== note.id),
          ];
          setCall((c) => (c ? { ...c, lines: linesRef.current } : c));
        },
        onStatus: (status) => setCall((c) => (c ? { ...c, status } : c)),
        onTranscript: (raw) => {
          let seg = { ...raw, text: cleanSpoken(raw.text) };
          // A parent pausing mid-sentence produces several pieces: keep
          // them in one bubble until the Lion replies
          if (seg.role === "user") {
            let m = mergeRef.current.get(seg.id);
            if (!m) {
              const last = linesRef.current.at(-1);
              if (last && last.role === "user" && last.id !== seg.id) {
                m = { target: last.id, base: last.text };
                mergeRef.current.set(seg.id, m);
              }
            }
            if (m) {
              const piece = seg.text;
              seg = {
                ...seg,
                id: m.target,
                text: piece ? `${m.base} ${piece}` : m.base,
              };
              if (seg.final && !piece) {
                // the extra piece was noise: keep the bubble as it was
                linesRef.current = linesRef.current.map((l) =>
                  l.id === m.target ? { ...l, text: m.base } : l,
                );
                setCall((c) => (c ? { ...c, lines: linesRef.current } : c));
                return;
              }
            }
          }
          // Speech recognition sometimes "hears" a stray word in a quiet
          // moment ("from"). Drop it from the captions and the journey.
          if (seg.final && seg.role === "user" && isStrayWord(seg.text)) {
            console.info("[compass voice] ignored a stray word:", seg.text);
            linesRef.current = linesRef.current.filter((l) => l.id !== seg.id);
            setCall((c) => (c ? { ...c, lines: linesRef.current } : c));
            return;
          }
          // What the parent says can shape the journey (e.g. "he loves to read")
          if (seg.final && seg.role === "user") tellJourney(seg.text, callKey);
          if (
            seg.final &&
            seg.role === "user" &&
            seg.text.split(/\s+/).length >= 3
          ) {
            track("question", {
              text: seg.text,
              source: "voice call",
              channel: "voice",
            });
          }
          if (seg.role === "note" && seg.meeting) {
            track("meeting_booked", {
              when: seg.meeting.when,
              replaced: !!seg.meeting.replaced,
            });
            setCall((c) => (c ? { ...c, mood: "happy" } : c));
            setTimeout(
              () => setCall((c) => (c ? { ...c, mood: null } : c)),
              2500,
            );
          }
          // The Lion switched language by voice: the language button follows
          if (
            USE_OPENAI_VOICE &&
            seg.final &&
            seg.role === "assistant" &&
            seg.text.length > 8
          ) {
            const chinese = /\p{Script=Han}/u.test(seg.text);
            const cur = langRef.current;
            if (chinese !== cur.startsWith("zh")) {
              const target = chinese
                ? languages.options.find((o) => o.tag.startsWith("zh"))
                : languages.options.find((o) => o.tag.startsWith("en"));
              if (target) {
                followVoiceRef.current = true; // no restart: the call already switched
                changeLanguage(target.tag);
              }
            }
          }
          // What the Lion says it doesn't know goes on the gap list
          if (seg.final && seg.role === "assistant") {
            const asked = [...linesRef.current]
              .reverse()
              .find((l) => l.role === "user");
            findGapTopics(seg.text).forEach((topic) =>
              logGap(topic, {
                source: "voice",
                question: asked?.text || null,
                child: contextLabel || null,
              }),
            );
          }
          const lines = linesRef.current.some((l) => l.id === seg.id)
            ? linesRef.current.map((l) => (l.id === seg.id ? seg : l))
            : [...linesRef.current, seg];
          linesRef.current = lines;
          setCall((c) => (c ? { ...c, lines } : c));
        },
        onEnd: (reason) => {
          startingRef.current = false;
          if (!replacingRef.current) {
            track("voice_call", {
              phase: "end",
              seconds: Math.round((Date.now() - callStarted) / 1000),
              reason,
            });
          }
          setBookingForm((f) => {
            f?.resolve(null);
            return null;
          });
          // Replaced by a restarted call: its lines carry on there
          if (replacingRef.current) {
            replacingRef.current = false;
            return;
          }
          const spoke = linesRef.current.some(
            (l) => l.role !== "note" && l.text.trim(),
          );
          const byService = reason && reason !== "ended";

          // A call that never got going: try again (up to twice)
          // One retry only: every attempt holds one of Akema's voice lines
          if (byService && !spoke && retriesRef.current < 1) {
            retriesRef.current += 1;
            console.info(
              `[compass voice] retry ${retriesRef.current} after`,
              reason,
            );
            callRef.current = null;
            setCall({ status: "reconnecting", lines: [], muted: false });
            // Give the abandoned room a few seconds to close and free its line
            setTimeout(() => startCall(true), 5000);
            return;
          }

          // Keep the call in the conversation as a transcript. If the Lion
          // ended it after talking (e.g. after saying goodbye), that's a
          // normal ending, so just note it.
          const lines = linesRef.current.filter(
            (l) =>
              (l.role !== "note" ||
                l.sources?.length ||
                l.photos?.length ||
                l.tour ||
                l.slots?.length ||
                l.meeting) &&
              l.text.trim(),
          );
          if (lines.some((l) => l.role !== "note")) {
            if (byService) {
              lines.push({
                id: "ended-note",
                role: "note",
                text: "The Lion ended the call",
              });
            }
            addEntry({ kind: "voice", source: "a voice call", lines }, callKey);
          }
          callRef.current = null;

          if (byService && !spoke) {
            setCall({
              status: "error",
              lines: [],
              muted: false,
              error:
                "The Lion couldn’t join the call just now. Try again in a moment, or keep typing.",
            });
          } else {
            setCall(null);
          }
        },
      });
      startingRef.current = false; // the call is up; callRef guards from here
    } catch (err) {
      console.error("[compass] voice call failed", err?.code || "");
      startingRef.current = false;
      callRef.current = null;
      // The main voice service is unavailable: try the backup voice once
      if (
        USE_OPENAI_VOICE &&
        err?.code === "service" &&
        !backupVoiceRef.current
      ) {
        console.info("[compass voice] using the backup voice service");
        backupVoiceRef.current = true;
        startCall(true, carryOver);
        return;
      }
      setCall({
        status: "error",
        lines: [],
        muted: false,
        error: VOICE_ERRORS[err?.code] || VOICE_ERRORS.default,
      });
    }
  };

  // If the Lion stays silent for 15 s after joining, offer to reconnect
  const lionSpoke = !!call?.lines?.some(
    (l) => l.role === "assistant" && l.text.trim(),
  );
  useEffect(() => {
    if (!call || lionSpoke || call.stalled) return;
    if (!["listening", "speaking", "thinking"].includes(call.status)) return;
    const t = setTimeout(() => {
      console.warn("[compass voice] the Lion hasn't spoken for 15 s");
      setCall((c) => (c ? { ...c, stalled: true } : c));
    }, 15000);
    return () => clearTimeout(t);
  }, [call, lionSpoke]);

  // Restart the call, continuing the same transcript (note: why it restarted)
  const replacingRef = useRef(false);
  const reconnect = (note = "Call reconnected") => {
    const carry = [
      ...linesRef.current.filter((l) => l.text.trim()),
      { id: `restart-${Date.now()}`, role: "note", text: note },
    ];
    if (callRef.current) {
      const old = callRef.current;
      callRef.current = null;
      replacingRef.current = true;
      old.end();
    }
    startingRef.current = false;
    startCall(false, carry);
  };

  // Chinese captions in a non-Chinese call: the call's voice can't speak them.
  // Offer to restart the call in Chinese (if Akema has Chinese switched on).
  const chineseOption = languages.options.find((o) => o.tag.startsWith("zh"));
  const notChinese = !languages.current.startsWith("zh");
  const chineseInCaptions =
    notChinese &&
    !!call?.lines?.some(
      (l) => l.role === "assistant" && /\p{Script=Han}/u.test(l.text),
    );
  // The parent asking for Chinese out loud ("can we talk in Chinese?", "中文")
  const askedForChinese =
    notChinese &&
    !!call?.lines?.some(
      (l) =>
        l.role === "user" &&
        /\b(?:chinese|mandarin|putonghua)\b|中文|普通话|汉语|國語|国语/i.test(
          l.text,
        ),
    );
  const chineseHint =
    !USE_OPENAI_VOICE && (chineseInCaptions || askedForChinese)
      ? {
          name: chineseOption?.name || "中文",
          asked: askedForChinese && !chineseInCaptions,
          onSwitch: chineseOption
            ? () => changeLanguage(chineseOption.tag)
            : null,
        }
      : null;

  // Language changed during a call. OpenAI switches in place (keeping the
  // conversation); Akema voice has to restart the call in the new language.
  const langRef = useRef(languages.current);
  const followVoiceRef = useRef(false);
  const langCallRef = useRef(languages.current);
  useEffect(() => {
    langRef.current = languages.current;
    if (langCallRef.current === languages.current) return;
    langCallRef.current = languages.current;
    if (!callRef.current) return;
    if (USE_OPENAI_VOICE) {
      const name =
        languages.options.find((o) => o.tag === languages.current)?.name ||
        languages.current;
      if (!followVoiceRef.current) callRef.current.setLanguage?.(name);
      followVoiceRef.current = false;
      return;
    }
    console.info("[compass voice] language changed: restarting the call");
    // Give the language switch a moment to reach Akema first
    const name =
      languages.options.find((o) => o.tag === languages.current)?.name ||
      languages.current;
    const t = setTimeout(() => reconnect(`Call restarted in ${name}`), 800);
    return () => clearTimeout(t);
  }, [languages.current]);

  const toggleMute = () => {
    if (!call || !callRef.current) return;
    const muted = !call.muted;
    callRef.current.setMuted(muted); // side effect outside the state update
    setCall((c) => (c ? { ...c, muted } : c));
  };

  const endCall = () => {
    if (callRef.current) callRef.current.end();
    else setCall(null);
  };

  // Switching to another child ends any call. Hiding the chat doesn't:
  // the call carries on in a small bar (MiniCall) while the parent browses.
  useEffect(() => {
    if (callRef.current) callRef.current.end();
  }, [activeKey]);
  useEffect(() => () => callRef.current?.end(), []);

  // Auto-scroll: keep the newest message in view as answers arrive, voice
  // captions stream in and photos load. If the parent scrolls up to read,
  // stop following until they come back to the bottom (or send something).
  const scrollToEnd = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useEffect(() => {
    if (sheetOpen && stickRef.current) scrollToEnd();
  }, [thread, call?.lines, call?.status, sheetOpen]);
  useEffect(() => {
    if (sheetOpen) {
      stickRef.current = true;
      scrollToEnd(false); // opening the chat starts at the latest message
    }
  }, [sheetOpen]);
  useEffect(() => {
    // Photos and answers change height after they appear: stay at the bottom
    const col = columnRef.current;
    if (!col || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) scrollToEnd(false);
    });
    ro.observe(col);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!sheetOpen) return;
    inputRef.current?.focus({ preventScroll: true });
    const onKey = (e) => {
      // A card drawer opened from an answer closes first
      if (
        e.key === "Escape" &&
        !document.querySelector(".drawer-backdrop, .lion-viewer")
      )
        closeSheet();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen, closeSheet]);

  const resize = (el) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  };

  const submit = (e) => {
    e?.preventDefault();
    const q = question.trim();
    if (!q) return;
    tellJourney(q, activeKey); // statements like "she loves music" update the journey
    stickRef.current = true;
    setQuestion("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    askInSheet(q);
  };

  return (
    <>
      <button
        type="button"
        className={`lion-tab${sheetOpen ? " lion-tab--hidden" : ""}`}
        onClick={openSheet}
        aria-label="Open the chat with the Lion"
        tabIndex={sheetOpen ? -1 : 0}
      >
        <span className="lion-tab__icon" aria-hidden="true">
          🦁
        </span>
        <span className="lion-tab__text">Ask the Lion</span>
      </button>

      <section
        className={`lion-sheet lion-chat${sheetOpen ? " lion-sheet--open" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Chat with the Lion"
        aria-hidden={!sheetOpen}
      >
        <header className="lion-chat__bar">
          <span className="lion-chat__avatar" aria-hidden="true">
            🦁
          </span>
          <div className="lion-chat__who">
            <strong>The Lion</strong>
            <span>Answers from verified DCB information</span>
          </div>
          {familyList.length > 1 ? (
            <div
              className="lion-chat__children"
              role="tablist"
              aria-label="Whose chat"
            >
              {familyList.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={c.id === activeKey}
                  className={`lion-chat__child${c.id === activeKey ? " lion-chat__child--on" : ""}`}
                  onClick={() => selectChild(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>
          ) : (
            contextLabel && (
              <span className="lion-chat__context">
                Thinking about {contextLabel}
              </span>
            )
          )}
          <div className="lion-chat__lang">
            <LanguagePicker compact />
          </div>
          <button
            type="button"
            className="lion-chat__hide"
            onClick={closeSheet}
          >
            Back to the journey
            <span aria-hidden="true">›</span>
          </button>
        </header>

        {memory.length > 0 && (
          <div
            className="lion-chat__memory"
            aria-label="What the Lion remembers"
          >
            <span>What I know about {contextLabel || "your child"}</span>
            <ul>
              {memory.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="lion-chat__scroll" ref={scrollRef} onScroll={onScroll}>
          <div className="lion-chat__column" ref={columnRef}>
            {thread.length === 0 && !call ? (
              <div className="lion-chat__empty">
                <Mascot className="lion-avatar--hello" />
                <h2>How can I help you explore DCB?</h2>
                <p>
                  Ask about learning, activities, admissions or everyday life at
                  the College.
                  {contextLabel ? ` I’ll keep ${contextLabel} in mind.` : ""}
                </p>
                <div className="lion-chat__suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="lion-suggestion"
                      onClick={() => askInSheet(s)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              thread.map((m) =>
                m.kind === "note" ? (
                  <p key={m.id} className="lion-thread-note">
                    {m.text}
                  </p>
                ) : m.kind === "voice" ? (
                  <VoiceTranscript key={m.id} lines={m.lines} />
                ) : (
                  <div key={m.id} className="lion-turn2">
                    {m.source && (
                      <p className="lion-msg__source">Asked from {m.source}</p>
                    )}
                    <div className="lion-msg lion-msg--you">
                      <p>{m.question}</p>
                    </div>
                    <div
                      className="lion-msg lion-msg--lion"
                      aria-live="polite"
                      aria-busy={m.status === "pending"}
                    >
                      <span className="lion-msg__avatar" aria-hidden="true">
                        🦁
                      </span>
                      <div className="lion-msg__body">
                        {m.status === "pending" && (
                          <div className="lion-answer__pending">
                            <span className="sr-only">
                              Looking through verified DCB information
                            </span>
                            <i />
                            <i />
                            <i />
                          </div>
                        )}
                        {m.status === "done" && (
                          <>
                            <Markdown
                              text={cleanAnswer({
                                question: m.question,
                                answer: m.answer,
                              })}
                              onLink={handleLink}
                            />
                            <AnswerMedia
                              question={m.question}
                              answer={m.answer}
                            />
                          </>
                        )}
                        {m.status === "error" && (
                          <p className="lion-answer__error">{m.answer}</p>
                        )}
                      </div>
                    </div>
                  </div>
                ),
              )
            )}
            {call && call.lines.length > 0 && (
              <VoiceTranscript lines={call.lines} live />
            )}
            <div ref={endRef} />
          </div>
        </div>

        {call ? (
          <VoiceBar
            call={call}
            langHint={chineseHint}
            onMute={toggleMute}
            onEnd={endCall}
            onRetry={() => startCall()}
            onEnableAudio={() => callRef.current?.enableAudio()}
            onReconnect={() => reconnect()}
          />
        ) : (
          <form className="lion-chat__composer" onSubmit={submit}>
            <div className="lion-chat__box">
              <textarea
                ref={inputRef}
                rows={1}
                value={question}
                onChange={(e) => {
                  setQuestion(e.target.value);
                  resize(e.target);
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    submit();
                  }
                }}
                placeholder="Ask the Lion anything about DCB"
                aria-label="Message the Lion"
              />
              {voiceOk && (
                <button
                  type="button"
                  className="lion-chat__mic"
                  onClick={() => startCall()}
                  aria-label="Talk to the Lion"
                  title="Talk to the Lion"
                >
                  <MicIcon />
                </button>
              )}
              <button
                type="submit"
                className="lion-chat__send"
                aria-label="Send"
                disabled={!question.trim()}
              >
                <span aria-hidden="true">↑</span>
              </button>
            </div>
            <p className="lion-chat__fine">
              The Lion answers only from DCB’s verified information.
            </p>
          </form>
        )}
      </section>

      {bookingForm && (
        <BookingForm
          request={bookingForm}
          onDone={(details) => {
            bookingForm.resolve(details);
            setBookingForm(null);
          }}
        />
      )}

      {call && !sheetOpen && (
        <MiniCall
          call={call}
          onOpen={openSheet}
          onMute={toggleMute}
          onEnd={endCall}
        />
      )}
    </>
  );
}

// ── Photos, videos and the campus tour, inside Compass ──────
function AnswerMedia({ question, answer }) {
  const { openViewer } = useLion();
  const { images, videos, tour, meeting } = useMemo(
    () => mediaFor({ question, answer }),
    [question, answer],
  );
  if (!images.length && !videos.length && !tour && !meeting) return null;

  return (
    <div className="answer-media">
      {meeting && (
        <div className="meet-card">
          <span className="meet-card__icon" aria-hidden="true">
            📅
          </span>
          <span className="meet-card__text">
            <strong>Video call with DCB Admissions</strong>
            <small>
              {meeting.when ? `${meeting.when}. ` : ""}A calendar invitation has
              been sent to your email.
            </small>
          </span>
          <a
            className="meet-card__join"
            href={meeting.url}
            target="_blank"
            rel="noreferrer"
          >
            Join Google Meet
          </a>
        </div>
      )}
      {images.length > 0 && (
        <p className="answer-media__label-top">Photos from DCB</p>
      )}
      {images.length > 0 && (
        <div className="answer-media__strip">
          {images.map((i) => (
            <button
              key={i.url}
              type="button"
              className="answer-media__img"
              onClick={() => openViewer(i)}
              aria-label={`View photo: ${i.title || i.alt}`}
            >
              <img src={i.url} alt={i.alt || ""} loading="lazy" />
              {i.title && <span>{i.title}</span>}
            </button>
          ))}
        </div>
      )}

      {videos.map((v) => (
        <button
          key={v.url}
          type="button"
          className="answer-media__wide"
          onClick={() => openViewer(v)}
        >
          <span className="answer-media__thumb">
            {v.poster && <img src={v.poster} alt="" loading="lazy" />}
            <span className="answer-media__play" aria-hidden="true">
              ▶
            </span>
          </span>
          <span className="answer-media__label">
            <strong>{v.title}</strong>
            <small>Watch here</small>
          </span>
        </button>
      ))}

      {tour && (
        <button
          type="button"
          className="answer-media__wide"
          onClick={() => openViewer(tour)}
        >
          <span className="answer-media__thumb">
            <img src={tour.thumb} alt="" loading="lazy" />
            <span className="answer-media__play" aria-hidden="true">
              360°
            </span>
          </span>
          <span className="answer-media__label">
            <strong>Take the virtual campus tour</strong>
            <small>Walk around DCB without leaving this page</small>
          </span>
        </button>
      )}
    </div>
  );
}

function MediaViewer() {
  const { viewer, closeViewer, handleLink } = useLion();

  useEffect(() => {
    if (!viewer) return;
    const onKey = (e) => e.key === "Escape" && closeViewer();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewer, closeViewer]);

  if (!viewer) return null;
  const v = viewer;
  const title = v.kind === "tour" ? v.title : v.title || v.alt || "DCB";

  return (
    <div
      className="lion-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={closeViewer}
    >
      <div
        className={`lion-viewer__panel lion-viewer__panel--${v.kind}`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="lion-viewer__bar">
          <p>{title}</p>
          <button
            type="button"
            className="lion-viewer__close"
            aria-label="Close"
            onClick={closeViewer}
          >
            ×
          </button>
        </header>

        <div className="lion-viewer__stage">
          {v.kind === "image" && <img src={v.url} alt={v.alt || ""} />}
          {v.kind === "video" &&
            (v.type === "mp4" ? (
              <video
                src={v.url}
                poster={v.poster}
                controls
                autoPlay
                playsInline
              />
            ) : (
              <iframe
                src={v.url}
                title={v.title}
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
              />
            ))}
          {v.kind === "tour" && (
            <iframe
              src={v.url}
              title="DCB virtual campus tour"
              allow="fullscreen; accelerometer; gyroscope; xr-spatial-tracking"
              allowFullScreen
            />
          )}
        </div>

        <footer className="lion-viewer__foot">
          {v.kind === "tour" ? (
            <>
              <span>
                If the tour doesn’t load here, it can open in a new tab.
              </span>
              <a href={v.url} target="_blank" rel="noreferrer">
                Open the tour in a new tab
              </a>
            </>
          ) : (
            v.page && (
              <button
                type="button"
                className="lion-viewer__more"
                onClick={() => {
                  closeViewer();
                  handleLink(v.page);
                }}
              >
                See this in the journey
              </button>
            )
          )}
        </footer>
      </div>
    </div>
  );
}

// A lone filler or function word heard in a quiet moment ("from", "the",
// "um") rather than something the parent said. Any word with meaning on its
// own ("Music", "Yes", "Swimming") is kept.
const STRAY_WORDS = new Set([
  "a",
  "an",
  "the",
  "from",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "by",
  "and",
  "or",
  "but",
  "so",
  "as",
  "is",
  "it",
  "its",
  "that",
  "this",
  "then",
  "um",
  "uh",
  "er",
  "erm",
  "hm",
  "hmm",
  "mm",
  "ah",
  "oh",
  "eh",
  "huh",
  "you",
  "i",
  "we",
  "be",
  "do",
  "if",
  "up",
]);
function isStrayWord(text = "") {
  const words = String(text)
    .toLowerCase()
    .replace(/[^\p{L}\s']/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return true;
  return words.length === 1 && STRAY_WORDS.has(words[0]);
}

// The agent sometimes writes its tools as text ("call:end_call{}");
// keep that out of the captions
function cleanSpoken(text = "") {
  return String(text)
    .replace(/\bcall\s*:\s*\w+\s*(?:\{[^}]*\}|\([^)]*\))?/gi, "")
    .replace(
      /\b(?:end_call|hang_up|transfer_call)\s*(?:\{[^}]*\}|\([^)]*\))/gi,
      "",
    )
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

// A call that carries on while the chat is hidden
function MiniCall({ call, onOpen, onMute, onEnd }) {
  const state = VOICE_STATUS[call.status] ? call.status : "listening";
  return (
    <div className="mini-call" role="region" aria-label="Call with the Lion">
      <button type="button" className="mini-call__open" onClick={onOpen}>
        <span
          className={`mini-call__orb lion-voice__orb--${state}`}
          aria-hidden="true"
        >
          🦁
        </span>
        <span className="mini-call__text">
          <strong>On a call with the Lion</strong>
          <small>
            {call.muted ? "Microphone off" : VOICE_STATUS[state] || "In a call"}
          </small>
        </span>
      </button>
      {call.status !== "error" && (
        <button
          type="button"
          className={`mini-call__btn${call.muted ? " mini-call__btn--on" : ""}`}
          onClick={onMute}
          aria-pressed={call.muted}
        >
          {call.muted ? "Unmute" : "Mute"}
        </button>
      )}
      <button
        type="button"
        className="mini-call__btn mini-call__btn--end"
        onClick={onEnd}
      >
        End
      </button>
    </div>
  );
}

// Language for the Lion (from Akema's settings). Mandarin is shown as
// coming soon if it isn't switched on yet.
export function LanguagePicker({ compact = false }) {
  const { languages, changeLanguage } = useLion();
  const hasChinese = languages.options.some((o) => o.tag.startsWith("zh"));
  return (
    <label className={`lang-picker${compact ? " lang-picker--compact" : ""}`}>
      <span className="lang-picker__icon" aria-hidden="true">
        🌐
      </span>
      <span className="sr-only">Language</span>
      <select
        value={languages.current}
        onChange={(e) => changeLanguage(e.target.value)}
        aria-label="Language for the Lion"
      >
        {languages.options.map((o) => (
          <option key={o.tag} value={o.tag}>
            {o.name}
          </option>
        ))}
        {!hasChinese && (
          <option value="zh-coming" disabled>
            中文 (coming soon)
          </option>
        )}
      </select>
    </label>
  );
}

// ── Voice pieces ────────────────────────────────────────────
// What went wrong, in words a parent can act on
const VOICE_ERRORS = {
  "mic-denied":
    "Compass needs your microphone to talk with the Lion. Allow microphone access (the icon in your browser’s address bar), then try again.",
  "mic-missing":
    "No microphone was found. Connect one, or keep chatting by typing.",
  "mic-busy":
    "Your microphone is being used by another app, such as a video call. Close it, then try again.",
  "lines-busy":
    "All of the Lion’s voice lines are busy right now. Please try again in a few minutes, or keep typing.",
  service:
    "The voice service couldn’t be reached just now. Try again in a moment, or keep typing.",
  default:
    "The call couldn’t start just now. Try again in a moment, or keep typing.",
};

const VOICE_STATUS = {
  connecting: "Connecting to the Lion…",
  joining: "Waiting for the Lion to join…",
  reconnecting: "Reconnecting to the Lion…",
  initializing: "Connecting to the Lion…",
  listening: "Listening",
  thinking: "Thinking…",
  speaking: "The Lion is speaking",
};

function MicIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
    </svg>
  );
}

// Lets the open child's journey pick up what the parent says or types
// in the chat (Compass.jsx listens for this)
function tellJourney(text, childId) {
  window.dispatchEvent(
    new CustomEvent("compass:said", { detail: { text, childId } }),
  );
}

function VoiceTranscript({ lines, live = false }) {
  const { handleLink } = useLion();
  return (
    <div
      className={`lion-turn2 lion-voice-log${live ? " lion-voice-log--live" : ""}`}
    >
      <p className="lion-msg__source">
        {live ? "Voice call, live" : "Voice call"}
      </p>
      {lines.map((l) =>
        l.role === "note" && l.meeting ? (
          <MeetingNote key={l.id} meeting={l.meeting} />
        ) : l.role === "note" && l.slots?.length ? (
          <div key={l.id} className="voice-sources">
            <p className="answer-media__label-top">{l.text}</p>
            <ul className="voice-slots">
              {l.slots.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        ) : l.role === "note" && (l.photos?.length || l.tour) ? (
          <VoicePhotos key={l.id} line={l} />
        ) : l.role === "note" && l.sources?.length ? (
          <VoiceSources key={l.id} line={l} />
        ) : l.role === "note" ? (
          <p key={l.id} className="lion-voice-log__note">
            {l.text}
          </p>
        ) : l.role === "user" ? (
          <div key={l.id} className="lion-msg lion-msg--you">
            <p>{l.text}</p>
          </div>
        ) : (
          <div key={l.id} className="lion-msg lion-msg--lion">
            <span className="lion-msg__avatar" aria-hidden="true">
              🦁
            </span>
            <div className="lion-msg__body">
              {/* Links in the Lion's words show as links, not [text](url) */}
              <Markdown text={l.text} onLink={handleLink} />
              {/* Once the line is complete, show the pages it mentioned */}
              {(!live || l.final) && <SpokenPages text={l.text} />}
            </div>
          </div>
        ),
      )}
    </div>
  );
}

// The DCB pages the Lion's search read: links, their photos, and the campus
// tour when the question was about seeing the campus (e.g. the pool)
function VoiceSources({ line }) {
  const { handleLink } = useLion();
  // Web pages are links; documents are listed by name
  return (
    <div className="voice-sources">
      <p className="voice-pages">
        <span>{line.text}:</span>
        {line.sources.map((p) =>
          p.url ? (
            <LionLink key={p.url} href={p.url} onLink={handleLink}>
              {p.title}
            </LionLink>
          ) : (
            <span
              key={p.title}
              className="voice-pages__doc"
              title="DCB document"
            >
              📄 {p.title}
            </span>
          ),
        )}
      </p>
    </div>
  );
}

// The form the Lion opens to book a video call: the parent confirms the time
// and types their name and email (never spelled out loud)
function BookingForm({ request, onDone }) {
  const slots = request.slots?.length
    ? request.slots
    : [{ start: request.start, label: request.start }];
  const [start, setStart] = useState(
    slots.some((s) => s.start === request.start)
      ? request.start
      : slots[0].start,
  );
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [replace, setReplace] = useState(true);
  const [touched, setTouched] = useState(false);
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
  const ok = name.trim().length > 1 && emailOk;

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onDone(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);

  const submit = (e) => {
    e.preventDefault();
    setTouched(true);
    if (!ok) return;
    onDone({
      parentName: name.trim(),
      email: email.trim().toLowerCase(),
      start,
      replaceEventId:
        request.previous && replace ? request.previous.eventId : null,
    });
  };

  return (
    <div className="booking-backdrop" onClick={() => onDone(null)}>
      <form
        className="booking"
        role="dialog"
        aria-modal="true"
        aria-labelledby="booking-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <p className="booking__kicker">📅 Video call with DCB Admissions</p>
        <h2 id="booking-title">Book your call</h2>
        <p className="booking__lead">
          A 30-minute Google Meet call
          {request.childName ? ` about ${request.childName}` : ""}. We’ll email
          you the invitation.
        </p>

        <label className="booking__field">
          <span>Time (Beijing)</span>
          <select value={start} onChange={(e) => setStart(e.target.value)}>
            {slots.map((s) => (
              <option key={s.start} value={s.start}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="booking__field">
          <span>Your name</span>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            placeholder="First and last name"
          />
        </label>
        <label className="booking__field">
          <span>Email for the invitation</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            placeholder="you@example.com"
            aria-invalid={touched && !emailOk}
          />
        </label>
        {touched && !ok && (
          <p className="booking__error">
            Please add your name and a valid email address.
          </p>
        )}

        {request.previous && (
          <label className="booking__replace">
            <input
              type="checkbox"
              checked={replace}
              onChange={(e) => setReplace(e.target.checked)}
            />
            <span>
              Replace my earlier booking ({request.previous.label}). It will be
              cancelled.
            </span>
          </label>
        )}

        <div className="booking__actions">
          <button
            type="button"
            className="booking__btn"
            onClick={() => onDone(null)}
          >
            Not now
          </button>
          <button type="submit" className="booking__btn booking__btn--primary">
            Book the call
          </button>
        </div>
        <p className="booking__fine">
          Your name and email are used only to arrange this call with DCB
          Admissions.
        </p>
      </form>
    </div>
  );
}

// A video call the Lion booked during a voice call
function MeetingNote({ meeting }) {
  return (
    <div className="voice-sources">
      <div className="meet-card">
        <span className="meet-card__icon" aria-hidden="true">
          📅
        </span>
        <span className="meet-card__text">
          <strong>
            Video call with DCB Admissions{meeting.replaced ? " (updated)" : ""}
          </strong>
          <small>
            {meeting.when ? `${meeting.when}. ` : ""}
            {meeting.replaced
              ? "Your earlier booking has been cancelled. "
              : ""}
            {meeting.email
              ? `The invitation has been sent to ${meeting.email}.`
              : "A calendar invitation has been sent to your email."}
          </small>
        </span>
        {meeting.url && (
          <a
            className="meet-card__join"
            href={meeting.url}
            target="_blank"
            rel="noreferrer"
          >
            Join Google Meet
          </a>
        )}
      </div>
    </div>
  );
}

// Photos the parent asked to see (found by the Lion's photo search)
function VoicePhotos({ line }) {
  const { openViewer } = useLion();
  const [broken, setBroken] = useState([]); // photos that failed to load are hidden
  const photos = (line.photos || []).filter((p) => !broken.includes(p.url));
  return (
    <div className="voice-sources answer-media">
      {photos.length > 0 && (
        <>
          <p className="answer-media__label-top">Photos from DCB</p>
          <div className="answer-media__strip">
            {photos.map((p) => (
              <button
                key={p.url}
                type="button"
                className="answer-media__img"
                onClick={() =>
                  openViewer({
                    kind: "image",
                    url: p.url,
                    alt: p.alt,
                    title: p.alt,
                    page: p.page,
                  })
                }
                aria-label={`View photo: ${p.alt}`}
              >
                <img
                  src={p.url}
                  alt={p.alt}
                  loading="lazy"
                  onError={() => setBroken((b) => [...b, p.url])}
                />
                <span>{p.alt}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {line.tour && (
        <button
          type="button"
          className="answer-media__wide"
          onClick={() => openViewer(VIRTUAL_TOUR)}
        >
          <span className="answer-media__thumb">
            <img src={VIRTUAL_TOUR.thumb} alt="" loading="lazy" />
            <span className="answer-media__play" aria-hidden="true">
              360°
            </span>
          </span>
          <span className="answer-media__label">
            <strong>Take the virtual campus tour</strong>
            <small>Walk around DCB without leaving this page</small>
          </span>
        </button>
      )}
    </div>
  );
}

// "…on the student leadership page of our website" → the link and its photos
function SpokenPages({ text }) {
  const { handleLink } = useLion();
  const pages = useMemo(() => spokenLinks(text), [text]);
  const linkText = pages.map((p) => `[${p.label}](${p.url})`).join(" ");
  if (
    !pages.length &&
    !/\b(?:tour|facilities|look around|walk around)\b/i.test(text)
  )
    return null;
  return (
    <>
      {pages.length > 0 && (
        <p className="voice-pages">
          <span>Mentioned:</span>
          {pages.map((p) => (
            <LionLink key={p.url} href={p.url} onLink={handleLink}>
              {p.label}
            </LionLink>
          ))}
        </p>
      )}
      {!USE_OPENAI_VOICE && <AnswerMedia question={text} answer={linkText} />}
    </>
  );
}

function VoiceBar({
  call,
  onMute,
  onEnd,
  onRetry,
  onEnableAudio,
  onReconnect,
  langHint,
}) {
  if (call.status === "error") {
    return (
      <div className="lion-voice" role="status">
        <p className="lion-voice__error">{call.error}</p>
        <div className="lion-voice__actions">
          <button type="button" className="lion-voice__btn" onClick={onRetry}>
            Try again
          </button>
          <button
            type="button"
            className="lion-voice__btn lion-voice__btn--end"
            onClick={onEnd}
          >
            Back to typing
          </button>
        </div>
      </div>
    );
  }
  const state = VOICE_STATUS[call.status] ? call.status : "listening";
  return (
    <div className="lion-voice">
      <Mascot
        state={call.mood || AVATAR_STATE[call.status] || "listening"}
        stream={call.stream}
        className="lion-avatar--call"
      />
      <p className="lion-voice__status" role="status" aria-live="polite">
        {call.muted ? "Microphone off" : VOICE_STATUS[state]}
      </p>
      {langHint?.asked && langHint.onSwitch && (
        <button
          type="button"
          className="lion-voice__hint-btn"
          onClick={langHint.onSwitch}
        >
          Switch the call to {langHint.name}
        </button>
      )}
      {langHint && !(langHint.asked && langHint.onSwitch) && (
        <p className="lion-voice__hint">
          {langHint.asked
            ? `This call is in English.`
            : `The Lion’s voice in this call can’t speak ${langHint.name}.`}{" "}
          {langHint.onSwitch ? (
            <button
              type="button"
              className="lion-voice__link"
              onClick={langHint.onSwitch}
            >
              Switch the call to {langHint.name}
            </button>
          ) : (
            `${langHint.name} voice isn’t available yet, so the reply is shown as text above.`
          )}
        </p>
      )}
      {call.audioBlocked && (
        <button
          type="button"
          className="lion-voice__hint-btn"
          onClick={onEnableAudio}
        >
          🔊 Tap to hear the Lion
        </button>
      )}
      {call.stalled && !call.audioBlocked && (
        <p className="lion-voice__hint">
          The Lion hasn’t said anything yet. Try saying hello, or{" "}
          <button
            type="button"
            className="lion-voice__link"
            onClick={onReconnect}
          >
            reconnect
          </button>
          .
        </p>
      )}
      <div className="lion-voice__actions">
        <button
          type="button"
          className={`lion-voice__btn${call.muted ? " lion-voice__btn--on" : ""}`}
          onClick={onMute}
          aria-pressed={call.muted}
          disabled={["connecting", "joining", "reconnecting"].includes(
            call.status,
          )}
        >
          {call.muted ? "Unmute" : "Mute"}
        </button>
        <button
          type="button"
          className="lion-voice__btn lion-voice__btn--end"
          onClick={onEnd}
        >
          End call
        </button>
      </div>
    </div>
  );
}

// ── Small, safe markdown: paragraphs, lists, bold, links ────
function LionLink({ href, onLink, children }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        if (onLink && onLink(href)) e.preventDefault();
      }}
    >
      {children}
    </a>
  );
}

function renderInline(text, onLink, keyPrefix) {
  const re =
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*\*([^*]+)\*\*|(https?:\/\/[^\s)<]+)/g;
  const out = [];
  let last = 0;
  let n = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyPrefix}-${n++}`;
    if (m[1]) {
      out.push(
        <LionLink key={key} href={m[2]} onLink={onLink}>
          {m[1]}
        </LionLink>,
      );
    } else if (m[3]) {
      out.push(<strong key={key}>{m[3]}</strong>);
    } else {
      const url = m[4].replace(/[.,;:!?]+$/, "");
      out.push(
        <LionLink key={key} href={url} onLink={onLink}>
          {url}
        </LionLink>,
      );
      if (url.length < m[4].length) out.push(m[4].slice(url.length));
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, onLink }) {
  const blocks = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) blocks.push({ type: "p", lines: para });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push({ type: "ul", items: list });
    list = null;
  };

  String(text || "")
    .split("\n")
    .forEach((line) => {
      const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
      if (item) {
        flushPara();
        if (!list) list = [];
        list.push(item[1]);
        return;
      }
      flushList();
      if (!line.trim()) {
        flushPara();
        return;
      }
      para.push(line.replace(/^#+\s*/, ""));
    });
  flushPara();
  flushList();

  return (
    <div className="md">
      {blocks.map((b, i) =>
        b.type === "p" ? (
          <p key={i}>
            {b.lines.map((l, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {renderInline(l, onLink, `${i}-${j}`)}
              </span>
            ))}
          </p>
        ) : (
          <ul key={i}>
            {b.items.map((t, j) => (
              <li key={j}>{renderInline(t, onLink, `${i}-${j}`)}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
