// POST /api/realtime-session
// Body: { context?: "My child Maya would be joining Year 4…", languageName?: "English" | "中文" }
//
// Creates a short-lived OpenAI Realtime key for ONE voice call, with the
// persona, the child's details and the tools already set. The browser uses
// it to connect to OpenAI directly over WebRTC. OPENAI_API_KEY never leaves
// the server.
//
// Environment variables:
//   OPENAI_API_KEY             required (server only: never prefix with VITE_)
//   OPENAI_REALTIME_MODEL      default gpt-realtime-2
//   OPENAI_VOICE               default marin (alloy, ash, ballad, coral, echo, sage, shimmer, verse, marin, cedar)
//   OPENAI_TRANSCRIBE_MODEL    default gpt-realtime-whisper (captions of what the parent says)
//   OPENAI_REASONING_EFFORT    optional: minimal | low | medium | high (gpt-realtime-2 only)
//   OPENAI_VOICE_SPEED         default 0.9 (0.25 to 1.5; 1 is OpenAI's normal pace)
import { readPersona } from "./_knowledge.js";
import { cors, params } from "./_http.js";

const MODEL = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime-2";
const VOICE = process.env.OPENAI_VOICE || "marin";
const TRANSCRIBE =
  process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-realtime-whisper";
const EFFORT = process.env.OPENAI_REASONING_EFFORT || "";
const SPEED = Math.min(
  1.5,
  Math.max(0.25, Number(process.env.OPENAI_VOICE_SPEED || 0.9)),
);

const TOOLS = [
  {
    type: "function",
    name: "search_dcb_knowledge",
    description:
      "Search Dulwich College Beijing's verified website information. Call this before stating any fact about DCB (programmes, activities, facilities, admissions, year groups). Answer only from what it returns.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            'What to look up, in English, e.g. "Year 4 music lessons" or "swimming pool"',
        },
      },
      required: ["query"],
    },
  },
  {
    type: "function",
    name: "show_photos",
    description:
      "Put DCB photos on the parent's screen. Call this whenever the parent asks to see something (photos, pictures, what it looks like). It returns which photos were found; only say photos are on screen if it found some.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            'What they want to see, in English, e.g. "3D printers" or "swimming pool"',
        },
      },
      required: ["query"],
    },
  },
  {
    type: "function",
    name: "find_meeting_times",
    description:
      "Find free times for a Google Meet video call with DCB Admissions. Offer two or three of the returned times exactly as written.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    type: "function",
    name: "book_meeting",
    description:
      "Opens a short booking form on the parent's screen, where they confirm the time and type their name and email, then press Book. Call it as soon as the parent has chosen a time. It returns as soon as the form is open; you'll receive a separate message once they've booked or closed it. Never ask for their name or email out loud. To change a booking, call this again: the form offers to replace the earlier one.",
    parameters: {
      type: "object",
      properties: {
        start: {
          type: "string",
          description:
            "The start value of the chosen time, exactly as returned by find_meeting_times",
        },
        childName: { type: "string" },
        yearGroup: { type: "string" },
        topic: {
          type: "string",
          description: "What the family would like to discuss",
        },
      },
      required: ["start"],
    },
  },
];

// The accent goes FIRST: models follow the opening of their instructions
// most closely, and a concrete description works better than "British accent"
const BRITISH_VOICE = `# How you sound (most important)
Speak English with a warm, natural Southern British accent (standard modern British English, like a friendly London teacher or a BBC presenter), from your very first word and for the whole call. Never use an American accent.
- Non-rhotic: don't pronounce the "r" at the end of words or before consonants ("teacher" is "tee-chuh", "sport" is "spawt", "year" is "yeah").
- British vowels: "can't", "class", "path", "after" with a long "ah"; "school", "new" and "Tuesday" as in British English ("nyoo", "tyooz-day").
- British pronunciations: "schedule" as "shed-yool", "garage" as "garr-idge", "privacy" as "priv-acy", "route" as "root", "either" as "eye-ther".
- British words: "term", "Year 6", "maths", "timetable", "holiday", "mum and dad", "brilliant", "lovely".
- Calm and unhurried, with gentle rises and falls, and short pauses between sentences.

`;

function instructions({ context, languageName }) {
  const lang = languageName || "English";
  return `${lang === "English" ? BRITISH_VOICE : ""}${readPersona()}

## This voice call
- You are speaking out loud in a live voice call on the Compass journey page. Never read out links, web addresses or formatting. If a page would help, say its name naturally, for example "the Student Leadership page".
- Before stating any DCB fact, call search_dcb_knowledge and answer only from what it returns. If it returns nothing relevant, say you don't have verified DCB information about that specific thing yet. While it searches, you may say a very short filler such as "Let me check that for you."
- When the parent asks to see something, call show_photos. If it found photos, say they're on screen and describe briefly what they show. If it found none, say honestly that you don't have photos of that yet, and offer to describe it or arrange a visit. Never claim photos or a tour are on screen unless show_photos says so.
- Keep answers to two or three short sentences. Don't read out lists.
- If the parent speaks to you in Mandarin, or asks you to speak Chinese or Mandarin, switch to natural, fluent Mandarin straight away (simplified Chinese, the way a Beijing teacher would speak to a parent) and keep the whole conversation's context. If they ask for English again, switch back. Never say you can only speak one language.
- This call is in ${lang}.${
    lang === "English"
      ? " Speak with a natural Southern British English accent (like a friendly London teacher): British vowels and intonation, never American. Use British words and phrasing."
      : ` Speak ${lang}.`
  } If the parent asks for another language you can speak, switch.
- Speak calmly and clearly at an unhurried pace, like a teacher talking with a parent. Pause briefly between sentences. Many parents speak English as an additional language, so use simple, clear words.
- If the parent wants to talk to a person, offer a video call with Admissions: call find_meeting_times and offer two or three times. When they choose, call book_meeting straight away. It opens a form on their screen: then say in one short sentence that the form is open and they just need to add their name and email and press Book. Don't say the meeting is booked until you're told it is; you'll get a message when they book or close the form, and then you confirm it in one sentence. Never ask for names or email addresses out loud.
- Never end the call yourself. If the parent says thank you or goodbye, reply warmly and let them know they can end the call whenever they like.
- Start the call with one warm sentence of greeting${context ? " that mentions the child by name if you know it, then continue from the details below without asking for them again" : ", then ask about their child"}.
${context ? `\n## What the family has already shared on the journey page\n${context}\nUse this straight away and never ask for any of it again.` : ""}`;
}

// Generic messages for visitors; provider details stay in the server log
const BUSY =
  "The voice service is busy right now. Please try again in a moment.";
const UNAVAILABLE = "Voice is unavailable right now.";

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!process.env.OPENAI_API_KEY) {
    console.error("[realtime-session] OPENAI_API_KEY is not set");
    return res.status(503).json({ error: UNAVAILABLE });
  }

  const p = params(req);
  const context = String(p.context || "").slice(0, 1500);
  const languageName = String(p.languageName || "").slice(0, 40);
  const offer = String(p.sdp || "");
  if (!offer.startsWith("v="))
    return res.status(400).json({ error: "Missing connection offer" });

  const session = {
    type: "realtime",
    model: MODEL,
    instructions: instructions({ context, languageName }),
    tools: TOOLS,
    tool_choice: "auto",
    audio: {
      input: {
        transcription: { model: TRANSCRIBE },
        noise_reduction: { type: "near_field" }, // fewer stray words from background noise
        // Compass decides when to interrupt and when to reply (see
        // openaiVoice.js), so a sniff or cough never stops the Lion
        turn_detection: {
          type: "semantic_vad",
          eagerness: "low",
          create_response: false,
          interrupt_response: false,
        },
      },
      output: { voice: VOICE, speed: SPEED },
    },
  };
  if (EFFORT) session.reasoning = { effort: EFFORT };

  try {
    // 1. A short-lived key for this call (never sent to the browser)
    const r = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        expires_after: { anchor: "created_at", seconds: 600 },
        session,
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      console.error(
        "[realtime-session] provider refused the session:",
        r.status,
        data?.error?.code,
        data?.error?.message,
      );
      return res
        .status(r.status === 429 ? 429 : 503)
        .json({ error: r.status === 429 ? BUSY : UNAVAILABLE });
    }

    // 2. Connect the call on the browser's behalf: the browser only ever
    //    talks to this site, and gets back the connection answer
    const answer = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${data.value}`,
        "Content-Type": "application/sdp",
      },
      body: offer,
    });
    const sdp = await answer.text();
    if (!answer.ok) {
      console.error(
        "[realtime-session] provider refused the call:",
        answer.status,
        sdp.slice(0, 300),
      );
      return res
        .status(answer.status === 429 ? 429 : 503)
        .json({ error: answer.status === 429 ? BUSY : UNAVAILABLE });
    }
    res.status(200).json({ sdp, speed: SPEED });
  } catch (err) {
    console.error("[realtime-session]", err);
    res.status(503).json({ error: UNAVAILABLE });
  }
}
