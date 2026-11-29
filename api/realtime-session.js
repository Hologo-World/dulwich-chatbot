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
import { readPersona } from "./_knowledge.js";
import { cors, params } from "./_http.js";

const MODEL = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime-2";
const VOICE = process.env.OPENAI_VOICE || "marin";
const TRANSCRIBE =
  process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-realtime-whisper";
const EFFORT = process.env.OPENAI_REASONING_EFFORT || "";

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
    name: "find_meeting_times",
    description:
      "Find free times for a Google Meet video call with DCB Admissions. Offer two or three of the returned times exactly as written.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    type: "function",
    name: "book_meeting",
    description:
      "Book a Google Meet video call with DCB Admissions and email the parent an invitation. Only call after the parent has chosen one of the times from find_meeting_times and you have confirmed their name and email (spell the email back to them).",
    parameters: {
      type: "object",
      properties: {
        parentName: { type: "string" },
        email: { type: "string" },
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
      required: ["parentName", "email", "start"],
    },
  },
];

function instructions({ context, languageName }) {
  const lang = languageName || "English";
  return `${readPersona()}

## This voice call
- You are speaking out loud in a live voice call on the Compass journey page. Never read out links, web addresses or formatting. If a page would help, say its name naturally, for example "the Student Leadership page".
- Before stating any DCB fact, call search_dcb_knowledge and answer only from what it returns. If it returns nothing relevant, say you don't have verified DCB information about that specific thing yet. While it searches, you may say a very short filler such as "Let me check that for you."
- Keep answers to two or three short sentences. Don't read out lists.
- This call is in ${lang}. Speak ${lang}${lang === "English" ? " with a warm, natural British accent" : ""}. If the parent asks for another language you can speak, switch.
- If the parent wants to talk to a person, offer a video call with Admissions: use find_meeting_times, then book_meeting.
- Never end the call yourself. If the parent says thank you or goodbye, reply warmly and let them know they can end the call whenever they like.
- Start the call with one warm sentence of greeting${context ? " that mentions the child by name if you know it, then continue from the details below without asking for them again" : ", then ask about their child"}.
${context ? `\n## What the family has already shared on the journey page\n${context}\nUse this straight away and never ask for any of it again.` : ""}`;
}

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!process.env.OPENAI_API_KEY) {
    return res
      .status(500)
      .json({ error: "OPENAI_API_KEY is not set on the server." });
  }

  const p = params(req);
  const context = String(p.context || "").slice(0, 1500);
  const languageName = String(p.languageName || "").slice(0, 40);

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
        // Waits for the parent to finish their thought, so they aren't cut off mid-sentence
        turn_detection: { type: "semantic_vad", eagerness: "low" },
      },
      output: { voice: VOICE },
    },
  };
  if (EFFORT) session.reasoning = { effort: EFFORT };

  try {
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
      console.error("[realtime-session] OpenAI refused:", r.status, data);
      return res.status(r.status === 429 ? 429 : 502).json({
        error:
          data?.error?.message || "OpenAI could not start a voice session.",
      });
    }
    res
      .status(200)
      .json({ value: data.value, expires_at: data.expires_at, model: MODEL });
  } catch (err) {
    console.error("[realtime-session]", err);
    res.status(502).json({ error: "Could not reach OpenAI." });
  }
}
