// Vercel serverless function: grounded Gemini answer. The API key never reaches the browser.
// Guardrails: answers must come from Google Search grounding; otherwise we return noData.

const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

const SYSTEM = `You answer a user's question for a chatbot. Rules:
1. ALWAYS use Google Search and answer ONLY from what the search results say. Never use memory to fill gaps.
2. If the results do not clearly answer the question, or the question is about private/personal data, or you are unsure, reply with exactly: NO_DATA
3. Be concise: at most 4 short sentences, plain text, no markdown, no lists.
4. Do not invent numbers, dates, names, quotes or links.`;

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

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: question }] }],
          tools: [{ google_search: {} }],
          generationConfig: {
            maxOutputTokens: 350,
            temperature: 0.2,
            thinkingConfig: { thinkingBudget: 0 },
          },
        }),
      }
    );
    if (!r.ok) return res.status(200).json({ noData: true, reason: "upstream" });

    const data = await r.json();
    const cand = data.candidates && data.candidates[0];
    const text = ((cand && cand.content && cand.content.parts) || [])
      .map((p) => p.text || "")
      .join("")
      .trim();
    const chunks = (cand && cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];

    // Not grounded or model declined -> no hallucinated answer.
    if (!text || /NO_DATA/.test(text) || chunks.length === 0) {
      return res.status(200).json({ noData: true, reason: "ungrounded" });
    }

    const sources = [...new Set(chunks.map((c) => c.web && c.web.title).filter(Boolean))].slice(0, 2);
    return res.status(200).json({ noData: false, text, sources });
  } catch {
    return res.status(200).json({ noData: true, reason: "error" });
  }
};
