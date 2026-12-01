// POST /api/chat
// Body: { messages: [{ role: 'user' | 'assistant', content }], context?, languageName? }
//
// Typed answers from the Lion with OpenAI (Responses API), using the same
// persona and DCB knowledge index as voice calls. The model searches the
// index with a tool; this endpoint runs the searches and returns the answer.
//
// Environment variables:
//   OPENAI_API_KEY             required (server only)
//   OPENAI_CHAT_MODEL          default gpt-6-luna
//   OPENAI_CHAT_EFFORT         default low (none | low | medium | high)
import { readPersona, searchKnowledge } from "./_knowledge.js";
import { cors, params } from "./_http.js";

const MODEL = process.env.OPENAI_CHAT_MODEL || "gpt-6-luna";
const EFFORT = process.env.OPENAI_CHAT_EFFORT || "low";

const TOOLS = [
  {
    type: "function",
    name: "search_dcb_knowledge",
    description:
      "Search Dulwich College Beijing's verified information (documents and website). Call this before stating any fact about DCB. Answer only from what it returns.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look up, in English" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

function instructions({ context, languageName }) {
  const lang = languageName || "English";
  return `${readPersona()}

## This conversation (typed chat)
- You are answering in the typed chat on the Compass journey page.
- Before stating any DCB fact, call search_dcb_knowledge (once per interest or topic, including the child's section, e.g. "Junior School robotics") and answer only from what it returns. If it returns nothing relevant, say: "I don't have verified DCB information about [the specific thing] yet." Never stop there: in the same reply, add the closest verified information you do have (search again for the wider topic if needed), link the most relevant page from the list, and offer to connect them with the team. Never mention searching, tools or documents.
- Keep answers short: usually 2 to 4 sentences, at most about 120 words, written as complete paragraphs (no line breaks inside sentences). Use a short bulleted list only when it genuinely helps.
- When an answer relates to one of the verified DCB pages listed above, end with the matching page as a markdown link, using the page name as the link text, for example [Physical Education (Sports)](https://beijing.dulwich.org/learning/holistic-education/sports). Give at most three links, and only pages from that list. Documents have no links: never invent addresses.
- If the parent wants to speak to someone, suggest a video call with Admissions (they can tap the microphone and ask the Lion to book one) and link the Enquire or Visit Us page.
- Reply in ${lang}.${lang === "English" ? " Use British English spelling." : ""}
${context ? `\n## What the family has shared on the journey page\n${context}\nUse this and never ask for any of it again.` : ""}`;
}

async function openai(body) {
  const r = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) {
    const err = new Error(data?.error?.message || `OpenAI error ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return data;
}

const textOf = (data) =>
  (data.output || [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content || [])
    .filter((c) => c.type === "output_text")
    .map((c) => c.text)
    .join("\n")
    .trim();

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!process.env.OPENAI_API_KEY) {
    console.error("[chat] OPENAI_API_KEY is not set");
    return res
      .status(503)
      .json({ error: "The Lion couldn’t answer just now. Please try again." });
  }

  const p = params(req);
  const messages = (Array.isArray(p.messages) ? p.messages : [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
    .slice(-12) // the recent conversation is enough
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
  if (!messages.length || messages.at(-1).role !== "user") {
    return res
      .status(400)
      .json({ error: "The last message must be the parent’s question." });
  }
  const context = String(p.context || "").slice(0, 1500);
  const languageName = String(p.languageName || "").slice(0, 40);
  const instr = instructions({ context, languageName });

  try {
    const started = Date.now();
    const sources = [];
    let data = await openai({
      model: MODEL,
      instructions: instr,
      input: messages,
      tools: TOOLS,
      reasoning: { effort: EFFORT },
    });
    // Run the searches the model asks for (a few rounds at most)
    for (let round = 0; round < 4; round++) {
      const calls = (data.output || []).filter(
        (o) => o.type === "function_call",
      );
      if (!calls.length) break;
      const outputs = [];
      for (const call of calls) {
        let args = {};
        try {
          args = JSON.parse(call.arguments || "{}");
        } catch {
          /* empty */
        }
        const found = await searchKnowledge(args.query || "", 5);
        found.results.forEach((r) => {
          const key = r.url || r.title;
          if (!sources.some((s) => (s.url || s.title) === key))
            sources.push({ title: r.title, url: r.url || null });
        });
        outputs.push({
          type: "function_call_output",
          call_id: call.call_id,
          output: JSON.stringify({
            results: found.results,
            note: found.results.length
              ? "Answer only from these passages."
              : "Nothing found: say you do not have verified DCB information about it yet.",
          }),
        });
      }
      data = await openai({
        model: MODEL,
        instructions: instr, // instructions aren't carried over between turns
        previous_response_id: data.id,
        input: outputs,
        tools: TOOLS,
        reasoning: { effort: EFFORT },
      });
    }
    res
      .status(200)
      .json({
        answer: textOf(data),
        sources: sources.slice(0, 6),
        ms: Date.now() - started,
      });
  } catch (err) {
    console.error("[chat]", err);
    res
      .status(err.status === 429 ? 429 : 502)
      .json({ error: "The Lion couldn’t answer just now. Please try again." });
  }
}
