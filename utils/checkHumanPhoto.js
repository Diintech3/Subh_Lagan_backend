const callGeminiVision = async (apiKey, model, prompt, mimeType, base64Image) => {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: mimeType,
                data: base64Image,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
      },
    }),
  });

  const data = await response.json();
  return { response, data, model };
};

/**
 * Validate whether an uploaded image contains a real human person
 * using Google Gemini Vision API configured via GEMINI_API_KEY and GEMINI_MODEL.
 */
export const checkHumanPhoto = async (imageBuffer, mimeType = 'image/jpeg') => {
  const apiKey = process.env.GEMINI_API_KEY;
  const primaryModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const fallbackModel = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3-flash-preview';

  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment variables.');
  }

  const base64Image = imageBuffer.toString('base64');

  const prompt = [
    'Analyze this image for a virtual clothing try-on app.',
    'Determine if the main subject is a real human person whose face or body is clearly visible for trying on outfits.',
    'Return ONLY valid JSON in this exact format: {"isHuman": true, "reason": "short explanation"}',
    'Set isHuman to false if the image shows an animal, object, scenery, text, cartoon/anime, or no clear human person.',
  ].join(' ');

  let result = await callGeminiVision(apiKey, primaryModel, prompt, mimeType, base64Image);

  // Retry once with fallback model if primary model hits temporary 503/429 capacity spike
  if (!result.response.ok && [429, 503].includes(result.response.status) && fallbackModel && fallbackModel !== primaryModel) {
    result = await callGeminiVision(apiKey, fallbackModel, prompt, mimeType, base64Image);
  }

  if (!result.response.ok) {
    const errMsg = result.data?.error?.message || `Gemini API error (${result.response.status})`;
    throw new Error(errMsg);
  }

  const rawText = result.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const usedModel = result.model;
  try {
    const parsed = JSON.parse(rawText);
    return {
      isHuman: Boolean(parsed.isHuman),
      reason: String(parsed.reason || ''),
      model: usedModel,
    };
  } catch {
    const lower = rawText.toLowerCase();
    const isHuman = lower.includes('"ishuman": true') || lower.includes('"ishuman":true');
    return {
      isHuman,
      reason: rawText.slice(0, 160),
      model: usedModel,
    };
  }
};
