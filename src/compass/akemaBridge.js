// ─────────────────────────────────────────────────────────────
// Bridge between Compass and the Akema chat widget.
//
// The widget exposes (undocumented, confirm with Akema):
//   window.Chatbot.open() / close() / send(text) / state / api()
//   window.ChatbotWidgetConfig.onEvent(event)
//
// askInline() sends a question through the widget's conversation
// WITHOUT opening the bubble, waits for the Lion's reply and returns
// the text, so the page can show the answer wherever it wants.
// ─────────────────────────────────────────────────────────────

const AKEMA_CONFIG = {
    key:
        import.meta.env.VITE_AKEMA_KEY ||
        'pk_434a91e8a5f2403c62aa06bfe5ae7e9b5e0265a67fde234e3f5d2f09b241529e',
    appKey: import.meta.env.VITE_AKEMA_APP_KEY || '2a60d798f32afecda0c066cb06ea9b61',
    api: import.meta.env.VITE_AKEMA_API || 'https://akema.ai/api',
    ws: import.meta.env.VITE_AKEMA_WS || 'wss://akema.ai',
    // Bubble sits bottom-left so it never covers the Ask the Lion panel (right)
    position: 'left',
}

const listeners = new Set()
const rawListeners = new Set() // raw widget events, used by askInline
const sentByCompass = new Set() // messages Compass sent, so we don't re-parse them

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const textOf = (parts) =>
    (parts || [])
        .filter((p) => p.type === 'text' && p.text)
        .map((p) => p.text)
        .join(' ')
        .trim()

// ── Events from the widget ──────────────────────────────────
// { type: 'message', from: 'visitor' | 'ai' | ..., text }
// { type: 'tool', tool, url, method, body }
export function onAkemaEvent(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
}

function emit(event) {
    listeners.forEach((fn) => {
        try {
            fn(event)
        } catch (err) {
            console.error('[compass] listener failed', err)
        }
    })
}

function handleWidgetEvent(e) {
    if (!e || !e.kind) return
    rawListeners.forEach((fn) => {
        try {
            fn(e)
        } catch {
            /* ignore */
        }
    })

    if (e.kind === 'req' && e.message === 'POST /messages' && e.detail?.item) {
        const text = textOf(e.detail.item.parts)
        if (!text) return
        if (sentByCompass.has(text)) {
            sentByCompass.delete(text)
            return
        }
        emit({ type: 'message', from: 'visitor', text })
        return
    }

    if (e.kind === 'evt' && e.message.startsWith('timelineItemCreated') && e.detail?.item) {
        const item = e.detail.item
        const from = item.actor?.type || 'unknown'
        if (from === 'visitor') return
        const text = textOf(item.parts)
        if (text) emit({ type: 'message', from, text })
        return
    }

    if (e.kind === 'tool' && e.detail?.url) {
        emit({
            type: 'tool',
            tool: String(e.message).split(' → ')[0],
            url: e.detail.url,
            method: e.detail.method || 'GET',
            body: e.detail.body ?? null,
        })
    }
}

// ── Loading the widget ──────────────────────────────────────
export function loadAkemaWidget() {
    if (document.getElementById('akema-widget')) return

    // Must be set before the script runs; the widget reads it at startup
    window.ChatbotWidgetConfig = {
        ...(window.ChatbotWidgetConfig || {}),
        onEvent: handleWidgetEvent,
    }

    const script = document.createElement('script')
    script.id = 'akema-widget'
    script.src = 'https://akema.ai/embed/widget.js'
    script.async = true
    script.dataset.chatbotKey = AKEMA_CONFIG.key
    script.dataset.chatbotApi = AKEMA_CONFIG.api
    script.dataset.chatbotWs = AKEMA_CONFIG.ws
    script.dataset.chatbotAppKey = AKEMA_CONFIG.appKey
    script.dataset.chatbotPosition = AKEMA_CONFIG.position
    document.body.appendChild(script)
}

// Wait for window.Chatbot to exist, then (briefly) for it to finish booting
function waitForChatbot(mountTimeout = 10000, bootTimeout = 6000) {
    return new Promise((resolve) => {
        const start = Date.now()
        let mountedAt = null
        const tick = () => {
            const bot = window.Chatbot
            if (bot && bot.__mounted) {
                mountedAt = mountedAt || Date.now()
                if (bot.state?.booted || Date.now() - mountedAt > bootTimeout) return resolve(bot)
            } else if (Date.now() - start > mountTimeout) {
                return resolve(null)
            }
            setTimeout(tick, 150)
        }
        tick()
    })
}

// ── One Akema conversation per child ────────────────────────
// Remembers which Akema conversation belongs to which child (or other
// key), so each child's chat has its own memory on the Lion's side too.
const CONV_KEY = 'compass-lion-conversations'

function loadConversations() {
    try {
        return JSON.parse(localStorage.getItem(CONV_KEY)) || {}
    } catch {
        return {}
    }
}

function rememberConversation(key, id) {
    if (!key || !id) return
    try {
        const map = loadConversations()
        map[key] = id
        localStorage.setItem(CONV_KEY, JSON.stringify(map))
    } catch {
        /* storage unavailable */
    }
}

export function forgetConversation(key) {
    try {
        const map = loadConversations()
        delete map[key]
        localStorage.setItem(CONV_KEY, JSON.stringify(map))
    } catch {
        /* storage unavailable */
    }
}

// Points the widget at this key's conversation (or a fresh one)
async function switchConversation(bot, key) {
    if (!key) return
    const id = loadConversations()[key]
    if (!id) {
        bot.state.conversation = null
        return
    }
    if (bot.state.conversation?.id === id) return
    try {
        bot.state.conversation = await bot.api('GET', `/conversations/${encodeURIComponent(id)}`)
    } catch {
        bot.state.conversation = null // it may have been removed; start a new one
    }
}

// ── Inline answers (the bubble stays closed) ────────────────
async function readTimeline(bot, conversationId) {
    const res = await bot.api('GET', `/conversations/${conversationId}/timeline?limit=50`)
    return res?.items || []
}

// The Lion only replies reliably while the widget's live connection is up,
// which normally happens when the chat panel is opened. Opening and closing
// in the same moment starts that connection without ever showing the panel.
async function ensureLive(bot, timeout = 6000) {
    if (bot.state.subscribed) return true
    if (!bot.state.panelOpen) {
        bot.open()
        bot.close()
    }
    const start = Date.now()
    while (Date.now() - start < timeout) {
        if (bot.state.subscribed) return true
        await sleep(150)
    }
    console.warn('[compass] the chat connection did not come up; answers may be slow')
    return false
}

const isReply = (i) => i && i.type === 'message' && i.actor && i.actor.type !== 'visitor'

async function askInlineNow(question, { conversationKey, timeout = 60000 } = {}) {
    loadAkemaWidget()
    const bot = await waitForChatbot()
    if (!bot) throw new Error('The Lion isn’t available right now. Please try again in a moment.')
    if (bot.state?.bootError) throw new Error('The Lion couldn’t connect. Please try again later.')

    await ensureLive(bot)
    await switchConversation(bot, conversationKey)

    // A closed conversation can't take new messages, so start a fresh one
    const current = bot.state.conversation
    if (current && (current.status === 'resolved' || current.acceptsMessages === false)) {
        bot.state.conversation = null
    }

    // Remember everything already in the conversation, so only new replies count
    const before = new Set()
    if (bot.state.conversation) {
        try {
            ; (await readTimeline(bot, bot.state.conversation.id)).forEach((i) => before.add(i.id))
        } catch {
            /* fall back to what the widget already holds */
        }
    }
    bot.state.items.forEach((_, id) => before.add(id))

    // Listen for replies arriving live (fast path)
    const live = []
    const onRaw = (e) => {
        if (e.kind !== 'evt' || !String(e.message).startsWith('timelineItemCreated')) return
        const d = e.detail
        if (!d || !isReply(d.item) || before.has(d.item.id)) return
        const text = textOf(d.item.parts)
        if (text && !live.some((r) => r.id === d.item.id)) {
            live.push({ id: d.item.id, conversationId: d.conversationId, text })
        }
    }
    rawListeners.add(onRaw)

    try {
        // Akema rejects messages over 500 characters
        let text = question.trim()
        if (text.length > 500) {
            console.warn('[compass] message shortened to 500 characters')
            text = `${text.slice(0, 497)}…`
        }
        sentByCompass.add(text)
        await bot.send(text)

        const sent = [...bot.state.items.values()].find(
            (i) => !before.has(i.id) && i.actor?.type === 'visitor',
        )
        if (!bot.state.conversation || (sent && bot.state.failed.has(sent.id))) {
            throw new Error('Your question couldn’t be sent. Please try again.')
        }
        const conversationId = bot.state.conversation.id
        rememberConversation(conversationKey, conversationId)

        // Wait for the reply: live events first, the timeline as a backup
        const deadline = Date.now() + timeout
        let polled = []
        let firstSeen = null
        let tick = 0
        while (Date.now() < deadline) {
            await sleep(400)
            tick += 1
            if (tick % 4 === 0) {
                try {
                    polled = (await readTimeline(bot, conversationId))
                        .filter((i) => !before.has(i.id) && isReply(i))
                        .map((i) => textOf(i.parts))
                        .filter(Boolean)
                } catch {
                    /* try again on the next round */
                }
            }
            const fromLive = live.filter((r) => r.conversationId === conversationId).map((r) => r.text)
            const found = fromLive.length >= polled.length ? fromLive : polled
            if (found.length) {
                // Give a follow-up message a moment to arrive, then answer
                if (!firstSeen) firstSeen = Date.now()
                else if (Date.now() - firstSeen > 1200) return found.join('\n\n')
            }
        }
        throw new Error('The Lion is taking longer than usual. Try again, or continue in the chat.')
    } finally {
        rawListeners.delete(onRaw)
    }
}

// One question at a time, so each reply is matched to the right question
let inlineQueue = Promise.resolve()
// opts.conversationKey: e.g. a child's id, so each child has their own conversation
export function askInline(question, opts = {}) {
    const run = () => askInlineNow(question, opts)
    const result = inlineQueue.then(run, run)
    inlineQueue = result.catch(() => { })
    return result
}

// ── Voice calls ─────────────────────────────────────────────
// Rebuilds the widget's own voice feature for our chat: the same
// LiveKit client and /voice/token endpoint the widget uses, with our UI.

// An error with a code the chat can explain:
//   mic-denied, mic-missing, mic-busy, lines-busy
function voiceError(code, message) {
    const err = new Error(message)
    err.code = code
    return err
}

// Check the microphone BEFORE asking Akema for a voice line, so a
// microphone problem never uses up one of their limited lines
async function checkMicrophone() {
    if (!navigator.mediaDevices?.getUserMedia) {
        throw voiceError('mic-missing', 'This browser cannot use a microphone here.')
    }
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        stream.getTracks().forEach((t) => t.stop())
    } catch (err) {
        console.warn('[compass voice] microphone check failed:', err.name, err.message)
        if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
            throw voiceError('mic-denied', 'Microphone access was blocked.')
        }
        if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') {
            throw voiceError('mic-missing', 'No microphone was found.')
        }
        if (err.name === 'NotReadableError' || err.name === 'AbortError') {
            throw voiceError('mic-busy', 'The microphone is being used by another app.')
        }
        throw voiceError('mic-denied', err.message || 'The microphone could not be used.')
    }
}

// The voice library is large: load it once, ahead of the first call
let livekitPromise = null
function loadLiveKit(url) {
    if (!livekitPromise) {
        livekitPromise = import(/* @vite-ignore */ url).catch((err) => {
            livekitPromise = null // try again next time
            throw err
        })
    }
    return livekitPromise
}

// Call when the chat opens, so pressing the mic starts the call faster
export async function preloadVoice() {
    const bot = await waitForChatbot()
    const url = bot?.state?.voice?.clientUrl
    if (url) loadLiveKit(url).catch(() => { })
}

// Timings for each step of a call, in the Console
let callStart = 0
const elapsed = () => `${Math.round(performance.now() - callStart)} ms`

// True when Akema has voice switched on for this website and language
export async function voiceAvailable() {
    loadAkemaWidget()
    const bot = await waitForChatbot()
    const voice = bot?.state?.voice
    return !!(
        bot &&
        !bot.state.bootError &&
        bot.state.features?.voice === true &&
        voice?.clientUrl &&
        (voice.languages || []).includes(bot.state.language)
    )
}

// Starts a call. Callbacks:
//   onStatus('connecting' | 'listening' | 'thinking' | 'speaking')
//   onTranscript({ id, role: 'user' | 'assistant', text })  (text grows as it streams)
//   onEnd()
// Returns { setMuted(bool), end() }.
// context: the child's details as a sentence, handed to the voice agent as
// soon as the call connects, so it never has to ask for them again.
// onContext('shared' | 'failed'): whether the agent received the details
// onAudioBlocked(true|false): the browser is blocking the Lion's sound
export async function startVoiceCall({
    onStatus,
    onTranscript,
    onEnd,
    onContext,
    onAudioBlocked,
    conversationKey,
    context,
    fresh = false, // start a new Akema conversation (used when retries keep failing)
    languageName = null, // the call's language, e.g. "English" or "中文"
} = {}) {
    loadAkemaWidget()
    const bot = await waitForChatbot()
    if (!bot || bot.state.bootError) throw new Error('The Lion isn’t available right now.')
    await ensureLive(bot) // also registers the visitor, which the token needs
    await switchConversation(bot, conversationKey)

    // Join the current conversation if it's open, so voice and text share it
    const conv = bot.state.conversation
    const reuse = !fresh && conv && conv.status !== 'resolved' && conv.acceptsMessages !== false
    const conversationId = reuse ? conv.id : bot.ulid()
    if (!reuse) bot.state.conversation = null
    if (fresh) console.info('[compass voice] starting in a fresh conversation')

    callStart = performance.now()
    onStatus?.('connecting')
    await checkMicrophone()
    console.info('[compass voice] microphone OK after', elapsed())

    let lk, token
    try {
        ;[lk, token] = await Promise.all([
            loadLiveKit(bot.state.voice.clientUrl),
            bot.api('POST', '/voice/token', { conversationId }),
        ])
    } catch (err) {
        // Akema has a limited number of simultaneous voice calls ("lines")
        if (err?.status === 503 || /busy/i.test(err?.message || '')) {
            throw voiceError('lines-busy', err.message || 'Every voice line is busy.')
        }
        throw err
    }

    rememberConversation(conversationKey, token.conversationId || conversationId)

    const room = new lk.Room()
    const audio = new Set()
    let ended = false
    let agentWatch = null
    // reason: 'ended' when the parent hangs up, otherwise LiveKit's reason name
    // Closing or refreshing the page mid-call: leave the room straight away so
    // the line is freed now, not when Akema's server notices
    const leaveOnPageHide = () => {
        console.info('[compass voice] page closing: leaving the call')
        room.disconnect()
    }
    window.addEventListener('pagehide', leaveOnPageHide)

    const finish = (reason = 'ended') => {
        if (ended) return
        ended = true
        window.removeEventListener('pagehide', leaveOnPageHide)
        clearTimeout(agentWatch)
        audio.forEach((el) => el.remove())
        audio.clear()
        onEnd?.(reason)
    }

    // Diagnostics: who joins and leaves the call, and why it ended
    const who = (p) => `${p.identity}${p.isAgent ? ' (agent)' : ''}`
    room.on(lk.RoomEvent.ParticipantConnected, (p) =>
        console.info('[compass voice] joined:', who(p), 'after', elapsed()),
    )
    room.on(lk.RoomEvent.ParticipantDisconnected, (p) =>
        console.info('[compass voice] left:', who(p)),
    )

    // The Lion's voice
    room.on(lk.RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind !== lk.Track.Kind.Audio) return
        const name = publication?.trackName || ''
        console.info('[compass voice] audio track:', name || '(unnamed)', 'from', participant?.identity)
        // The agent's "thinking" sound (keyboard typing) comes on its own
        // background-audio track: don't play it, only the Lion's voice
        if (/background|ambient|thinking|typing/i.test(name)) {
            console.info('[compass voice] muted the background sound track:', name)
            return
        }
        const el = track.attach()
        el.setAttribute('data-compass-voice', '')
        document.body.appendChild(el)
        audio.add(el)
    })
    room.on(lk.RoomEvent.TrackUnsubscribed, (track) => {
        track.detach().forEach((el) => {
            el.remove()
            audio.delete(el)
        })
    })
    room.on(lk.RoomEvent.Disconnected, (code) => {
        const name = (lk.DisconnectReason && lk.DisconnectReason[code]) || String(code)
        console.info('[compass voice] call ended:', name, 'after', elapsed(), { conversationId })
        finish(name === 'CLIENT_INITIATED' ? 'ended' : name)
    })

    // listening / thinking / speaking
    room.on(lk.RoomEvent.ParticipantAttributesChanged, (changed, participant) => {
        if (changed['lk.agent.state'] !== undefined) {
            onStatus?.(participant.attributes['lk.agent.state'])
        }
    })

    // Live captions for both sides
    room.registerTextStreamHandler('lk.transcription', async (reader) => {
        const attrs = reader.info.attributes || {}
        const id = attrs['lk.segment_id'] || reader.info.id
        const trackId = attrs['lk.transcribed_track_id']
        const role =
            trackId && room.localParticipant.trackPublications.has(trackId) ? 'user' : 'assistant'
        let text = ''
        for await (const chunk of reader) {
            text += chunk
            onTranscript?.({ id, role, text })
        }
        onTranscript?.({ id, role, text, final: true }) // the line is complete
    })

    try {
        console.info('[compass voice] token and library ready after', elapsed())
        await room.connect(token.url, token.token)
        console.info('[compass voice] connected to the call after', elapsed())
        await room.localParticipant.setMicrophoneEnabled(true)

        // Browsers only play sound after a click. Unlock it now, and say so if
        // it's still blocked (e.g. after an automatic reconnect)
        room.on(lk.RoomEvent.AudioPlaybackStatusChanged, () => {
            console.info('[compass voice] sound allowed:', room.canPlaybackAudio)
            onAudioBlocked?.(!room.canPlaybackAudio)
        })
        try {
            await room.startAudio()
        } catch {
            /* reported through canPlaybackAudio */
        }
        onAudioBlocked?.(!room.canPlaybackAudio)
    } catch (err) {
        room.disconnect()
        finish()
        throw err
    }
    // Waiting for Akema's voice agent to arrive (its own states take over then)
    onStatus?.(findAgent(lk, room) ? 'listening' : 'joining')

    // If the Lion hasn't joined within 25 s, give up on this attempt. Each
    // attempt holds one of Akema's voice lines, so don't give up too early.
    agentWatch = setTimeout(() => {
        if (ended || findAgent(lk, room)) return
        console.warn('[compass voice] the Lion did not join within 25 s')
        finish('AGENT_TIMEOUT')
        room.disconnect()
    }, 25000)

    // Hand the agent the child's details. LiveKit voice agents accept typed
    // input on the "lk.chat" topic as if the parent had said it. The agent
    // joins a moment after us, and messages only reach people already in the
    // call, so wait for it to join and finish its greeting first.
    // Switch off for testing with: window.COMPASS_VOICE_CONTEXT = false
    // Sent on every call: the voice rules always, the child's details when known
    if (window.COMPASS_VOICE_CONTEXT !== false) {
        shareContextWithAgent(lk, room, context, languageName).then(
            (ok) => onContext?.(ok ? 'shared' : 'failed'),
            () => onContext?.('failed'),
        )
    }

    return {
        // Call from a click to let the Lion's voice play
        enableAudio: async () => {
            try {
                await room.startAudio()
            } catch {
                /* still blocked */
            }
            onAudioBlocked?.(!room.canPlaybackAudio)
        },
        setMuted: (muted) => room.localParticipant.setMicrophoneEnabled(!muted),
        end: () => {
            finish('ended')
            room.disconnect()
        },
    }
}

// Finds the voice agent among the people in the call
function findAgent(lk, room) {
    return [...room.remoteParticipants.values()].find(
        (p) =>
            p.isAgent ||
            (lk.ParticipantKind && p.kind === lk.ParticipantKind.AGENT) ||
            /agent/i.test(p.identity || ''),
    )
}

function waitFor(check, timeout) {
    return new Promise((resolve) => {
        const start = Date.now()
        const tick = () => {
            const value = check()
            if (value) return resolve(value)
            if (Date.now() - start > timeout) return resolve(null)
            setTimeout(tick, 200)
        }
        tick()
    })
}

// The first message of every call. The voice agent treats it as something the
// parent said, so it sets the rules for the call even if the agent's own
// instructions don't cover voice.
const VOICE_RULES =
    "We're talking out loud, so please never read out links, web addresses, " +
    "page names in brackets or any formatting. If there's a useful page, just " +
    "say something like \"there's more on the sport page of our website\". " +
    "Keep your answers to two or three short sentences, and don't read out lists. " +
    "Photos and the campus tour appear in the chat on my screen, so you can " +
    "mention them. " +
    "Please never end the call yourself, even if I say no thank you, thanks or " +
    "goodbye. Reply warmly and let me know I can end the call whenever I like; " +
    "I'll hang up with the End call button when I'm finished."

function voiceBriefing(context, languageName) {
    const lang = languageName
        ? ` This call is in ${languageName}: please speak only ${languageName}, even if I ask for another language. If I do, tell me to choose it with the language button on the page.`
        : ''
    return context
        ? `Here is what I've already shared on the journey page: ${context} Please use this and don't ask me for it again. ${VOICE_RULES}${lang}`
        : `${VOICE_RULES}${lang}`
}

async function shareContextWithAgent(lk, room, context, languageName) {
    // 1. The agent has joined (up to 15 s)
    const agent = await waitFor(() => findAgent(lk, room), 25000)
    if (agent) console.info('[compass voice] agent found:', agent.identity, 'after', elapsed())
    if (!agent) {
        console.warn('[compass] the voice agent never joined, so the details were not shared')
        return false
    }

    // 2. Let it finish its greeting. The agent briefly reports "listening" as
    //    it joins, BEFORE greeting, and anything sent then interrupts the
    //    greeting mid-sentence. So wait for it to start speaking (up to 8 s),
    //    then to finish and go back to listening (up to 20 s).
    const state = () => agent.attributes?.['lk.agent.state']
    const greeted = await waitFor(() => state() === 'speaking', 8000)
    const listening = await waitFor(() => state() === 'listening', greeted ? 20000 : 4000)
    await new Promise((r) => setTimeout(r, 400)) // a breath after the greeting
    console.info(
        `[compass voice] agent ready after ${elapsed()}, state:`,
        state() ?? 'unknown',
        greeted ? '(after its greeting)' : '(no greeting heard)',
        listening ? '' : '(timed out waiting for "listening")',
    )

    // 3. Send the details to the agent itself
    try {
        if (context) await room.localParticipant.setAttributes?.({ 'compass.context': context })
    } catch {
        /* attributes are optional */
    }
    if (typeof room.localParticipant.sendText !== 'function') return false
    await room.localParticipant.sendText(
        voiceBriefing(context, languageName),
        { topic: 'lk.chat', destinationIdentities: [agent.identity] },
    )
    console.info('[compass voice] briefing sent to', agent.identity, 'after', elapsed())
    return true
}

// ── Language ────────────────────────────────────────────────
// The languages switched on for this website in Akema, and the current one
export async function getLanguages() {
    loadAkemaWidget()
    const bot = await waitForChatbot()
    if (!bot) return null
    const langs = bot.state.website?.languages || {}
    const details = langs.details || {}
    const enabled = Array.isArray(langs.enabled) && langs.enabled.length ? langs.enabled : ['en']
    return {
        current: bot.state.language || 'en',
        options: enabled.map((tag) => ({ tag, name: details[tag]?.name || tag })),
    }
}

// Switches the Lion's language (the same thing the widget's language menu does)
export async function setLanguage(tag) {
    const bot = await waitForChatbot()
    if (!bot) return false
    bot.state.language = tag
    try {
        localStorage.setItem(`chatbot.language.${bot.config?.publicKey || 'anonymous'}`, tag)
    } catch {
        /* storage unavailable */
    }
    try {
        if (bot.state.visitorId) {
            await bot.api('PATCH', `/visitors/${bot.state.visitorId}`, { language: tag })
        }
    } catch (err) {
        console.warn('[compass] could not save the language with Akema', err)
    }
    return true
}

// ── Opening the full chat ───────────────────────────────────
export async function openAkemaChat() {
    loadAkemaWidget()
    const bot = await waitForChatbot()
    if (bot) bot.open()
    return !!bot
}

// ── Links clicked inside the chat bubble ────────────────────
// If fn(url) returns true, the page handles the click instead of a new tab.
export function onAkemaLinkClick(fn) {
    let root = null
    let stopped = false

    const handler = (e) => {
        const link = e.composedPath().find((el) => el.tagName === 'A' && el.href)
        if (link && fn(link.href)) {
            e.preventDefault()
            e.stopPropagation()
        }
    }

    const attach = () => {
        if (stopped) return
        const r = window.Chatbot?.root
        if (!r) return setTimeout(attach, 300)
        root = r
        root.addEventListener('click', handler, true)
    }
    attach()

    return () => {
        stopped = true
        root?.removeEventListener('click', handler, true)
    }
}