# WorstBot

A chat that makes you do mental maths before it answers. Static `index.html` plus one Vercel function (`api/chat.js`) that calls Gemini with Google Search grounding. If the answer is not grounded, the bot says it has no data instead of guessing.

## Deploy
1. Push this folder to GitHub, import it in Vercel (no build step).
2. Add env var `GEMINI_API_KEY` in Vercel project settings.
3. Deploy. Local run: `npx vercel dev` with a `.env` file.
