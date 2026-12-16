import type { VercelRequest, VercelResponse } from '@vercel/node'

function parseChatJsonSafe(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .trim()

  for (const candidate of [trimmed, unfenced]) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Try extracting the outermost JSON object below
    }
  }

  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(unfenced.slice(start, end + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
  }

  return null
}

// POST /api/chat — RAG-grounded chat call (TRD §4.2)
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  try {
    const { query, retrievedChunks, relevantJsonSlice, chatHistory } = req.body ?? {}

    if (!query || typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({ error: 'query is required and must be a non-empty string' })
    }

    // Safeguard: limit chat history to last 20 turns to protect context window
    const truncatedHistory = Array.isArray(chatHistory)
      ? chatHistory.slice(-20)
      : []

    // Safeguard: limit each retrieved chunk to ~2000 chars
    const truncatedChunks = (Array.isArray(retrievedChunks) ? retrievedChunks : []).map((c: { id?: string; text?: string }) => ({
      id: c.id || 'unknown',
      text: (c.text || '').slice(0, 2000),
    }))

    const GEMINI_API_KEY = process.env.GEMINI_API_KEY
    if (!GEMINI_API_KEY) {
      return res.status(500).json({ error: 'GEMINI_API_KEY not configured' })
    }

    const systemPrompt = `Answer only using the provided source chunks and knowledge graph slice.
- For "sourceIds", include the exact "id" values of the topics, subtopics, or customInsights from relevantJsonSlice that support your answer (for example "topic-1" or "subtopic-1-2"). Never invent IDs and do not put chunk IDs in "sourceIds".
- Set "isInsightWorthy": true and provide a concise, high-value synthesis in "insightText" (1-2 sentences) whenever the user asks for an insight or your answer connects multiple ideas, reveals a non-obvious takeaway, or highlights a key principle worth pinning to the knowledge map. Otherwise set "isInsightWorthy": false and "insightText": null.
- If the question asks for a diagram, drawing, visual, or schematic, or if a compact ASCII diagram makes the explanation clearer, include it in "asciiDrawing"; otherwise set "asciiDrawing": null.
- If the answer isn't present in either the source chunks or the knowledge graph slice, respond with: "answer": "This isn't covered in your uploaded material.", "sourceIds": [], "isInsightWorthy": false, "insightText": null, "asciiDrawing": null, "correctionFlag": false.
- Do not use outside knowledge, even if you know the answer. Prefer saying you don't know over inventing a plausible-sounding answer.
- If the source chunks contradict the knowledge graph slice on a specific point, set "correctionFlag": true and populate "correction" rather than silently picking one.
- Return ONLY valid JSON matching the given schema. No prose outside the JSON.

Respond with a JSON object of this exact shape:
{
  "answer": "string",
  "sourceIds": ["exact topic/subtopic/customInsight id(s) from relevantJsonSlice"],
  "isInsightWorthy": false,
  "insightText": null,
  "asciiDrawing": null,
  "correctionFlag": false,
  "correction": {
    "targetId": null,
    "issue": null,
    "suggestedFix": null,
    "isStructural": null
  }
}`

    const userPrompt = JSON.stringify({
      query,
      retrievedChunks: truncatedChunks,
      relevantJsonSlice,
      chatHistory: truncatedHistory,
    })

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemPrompt }]
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: userPrompt }]
            },
          ],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 4096,
          },
        }),
      },
    )

    if (!geminiRes.ok) {
      const errText = await geminiRes.text()
      console.error('Gemini API error:', geminiRes.status, errText)

      // Fallback to Groq if available
      const GROQ_API_KEY = process.env.GROQ_API_KEY
      if (GROQ_API_KEY) {
        const groqRes = await fetch(
          'https://api.groq.com/openai/v1/chat/completions',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${GROQ_API_KEY}`,
            },
            body: JSON.stringify({
              model: 'mixtral-8x7b-32768',
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              temperature: 0.2,
              max_tokens: 4096,
            }),
          },
        )

        if (groqRes.ok) {
          const groqData = await groqRes.json()
          const text = groqData?.choices?.[0]?.message?.content
          if (typeof text === 'string' && text.trim()) {
            const parsedGroq = parseChatJsonSafe(text)
            if (parsedGroq) {
              return res.status(200).json(parsedGroq)
            }
          }
        }
      }

      return res.status(502).json({ error: 'AI provider error', detail: errText })
    }

    const geminiData = await geminiRes.json()
    const text = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text

    if (typeof text !== 'string' || !text.trim()) {
      return res.status(502).json({ error: 'Empty AI response' })
    }

    const parsed = parseChatJsonSafe(text)
    if (!parsed) {
      return res.status(502).json({ error: 'AI returned invalid JSON' })
    }

    return res.status(200).json(parsed)
  } catch (err) {
    console.error('Chat endpoint error:', err)
    return res.status(500).json({ error: 'Internal server error' })
  }
}

export const maxDuration = 60
