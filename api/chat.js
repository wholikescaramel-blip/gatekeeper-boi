// Vercel serverless function: grounded Gemini answer. The API key never reaches the browser.
// Guardrails: answers must come from Google Search grounding; otherwise we return noData.

const MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";

const SYSTEM = `You answer a user's question for a chatbot. Rules:
1. ALWAYS use Google Search and answer ONLY from what the search results say. Never use memory to fill gaps.
2. If the results do not clearly answer the question, or the question is about private/personal data, or you are unsure, reply with exactly: NO_DATA
3. Be concise: at most 4 short sentences, plain text, no markdown, no lists.
4. Do not invent numbers, dates, names, quotes or links.`;

const SYSTEM_STRICT = `You answer a user's question for a chatbot. Rules:
1. Answer ONLY if it is a well-established fact you are completely certain about.
2. If it involves recent events (2025 or later), live data, prices, schedules, private or personal information, local details, opinions you cannot verify, or you are not fully certain, reply with exactly: NO_DATA
3. At most 4 short sentences, plain text, no markdown. Never invent numbers, dates, names or links.`;

const hits = new Map(); // tiny per-instance rate limit
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 15;
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const question = String((body && body.question) || "").trim().slice(0, 300);
  if (!question) return res.status(400).json({ error: "empty question" });

  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0] || "anon";
  if (limited(ip)) return res.status(429).json({ noData: true, reason: "rate" });

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ noData: true, reason: "no-key" });

  const call = (system, tools) =>
    fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: question }] }],
        ...(tools ? { tools } : {}),
        generationConfig: { maxOutputTokens: 350, temperature: 0.2 },
      }),
    });
  const textOf = (d) => {
    const cand = d.candidates && d.candidates[0];
    return ((cand && cand.content && cand.content.parts) || []).map((p) => p.text || "").join("").trim();
  };

  try {
    // 1) Grounded answer via Google Search (best case).
    let r = await call(SYSTEM, [{ google_search: {} }]);
    if (r.ok) {
      const data = await r.json();
      const text = textOf(data);
      const chunks = (data.candidates[0].groundingMetadata || {}).groundingChunks || [];
      if (text && !/NO_DATA/.test(text) && chunks.length) {
        const sources = [...new Set(chunks.map((c) => c.web && c.web.title).filter(Boolean))].slice(0, 2);
        return res.status(200).json({ noData: false, text, sources });
      }
      return res.status(200).json({ noData: true, reason: "ungrounded" });
    }

    // 2) Search not available on this key/plan: strict fallback, only well-established facts.
    r = await call(SYSTEM_STRICT, null);
    if (!r.ok) return res.status(200).json({ noData: true, reason: "upstream" });
    const text = textOf(await r.json());
    if (!text || /NO_DATA/.test(text)) return res.status(200).json({ noData: true, reason: "unsure" });
    return res.status(200).json({ noData: false, text, sources: [] });
  } catch {
    return res.status(200).json({ noData: true, reason: "error" });
  }
};
