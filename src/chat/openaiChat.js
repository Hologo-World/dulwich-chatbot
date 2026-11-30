// Typed questions to the Lion via /api/chat (OpenAI + the DCB knowledge index).
// Same shape as askInline in compass/akemaBridge.js: resolves to the answer text.
//   askOpenAI(question, { history, context, languageName })
//   history: [{ role: 'user' | 'assistant', content }] (earlier turns, oldest first)
export async function askOpenAI(
  question,
  { history = [], context = null, languageName = null } = {},
) {
  const r = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [...history, { role: "user", content: question }],
      context,
      languageName,
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok)
    throw new Error(
      data.error || "The Lion couldn’t answer just now. Please try again.",
    );
  console.info(
    `[compass chat] answered in ${data.ms} ms (${data.model}) from`,
    (data.sources || []).map((s) => s.title),
  );
  return data.answer || "I’m sorry, I don’t have an answer for that just now.";
}
