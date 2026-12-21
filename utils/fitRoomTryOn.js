const FITROOM_BASE_URL = 'https://platform.fitroom.app';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run FitRoom Virtual Try-On v2:
 * 1. Create try-on task (POST /api/tryon/v2/tasks)
 * 2. Poll task status (GET /api/tryon/v2/tasks/:taskId) until COMPLETED or FAILED
 * Skips optional input_check endpoints (0.5+0.5 credits) because Gemini Vision
 * already validates human photos on our backend for free.
 */
export const runFitRoomTryOn = async ({
  modelBuffer,
  modelMimeType = 'image/jpeg',
  clothBuffer,
  clothMimeType = 'image/jpeg',
  clothType = 'full_set',
  timeoutMs = 60000,
}) => {
  const apiKey = process.env.FITROOM_API_KEY;
  if (!apiKey) {
    throw new Error('FITROOM_API_KEY is not configured in environment variables.');
  }

  const formData = new FormData();
  const modelBlob = new Blob([modelBuffer], { type: modelMimeType });
  const clothBlob = new Blob([clothBuffer], { type: clothMimeType });

  formData.append('model_image', modelBlob, 'model.jpg');
  formData.append('cloth_image', clothBlob, 'cloth.jpg');
  formData.append('cloth_type', clothType);

  const createRes = await fetch(`${FITROOM_BASE_URL}/api/tryon/v2/tasks`, {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
    },
    body: formData,
  });

  const createData = await createRes.json().catch(() => ({}));

  if (!createRes.ok || !createData?.task_id) {
    const rawMsg =
      createData?.message ||
      createData?.detail ||
      createData?.error ||
      `FitRoom task creation failed (${createRes.status})`;
    const msg = /insufficient\s+credits?/i.test(rawMsg)
      ? 'AI Try-On provider balance is exhausted. Please recharge FitRoom API credits.'
      : rawMsg;
    throw new Error(msg);
  }

  const taskId = createData.task_id;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    await sleep(2000);

    const statusRes = await fetch(`${FITROOM_BASE_URL}/api/tryon/v2/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      headers: {
        'X-API-KEY': apiKey,
      },
    });

    const statusData = await statusRes.json().catch(() => ({}));
    const state = String(statusData?.status || '').toUpperCase();

    if (state === 'COMPLETED') {
      const resultUrl =
        statusData.download_signed_url ||
        statusData.result_url ||
        statusData.output_url ||
        '';
      if (!resultUrl) {
        throw new Error('FitRoom completed without returning an image URL.');
      }
      return {
        taskId,
        resultUrl,
        status: state,
      };
    }

    if (state === 'FAILED' || state === 'ERROR') {
      const failMsg =
        statusData?.error ||
        statusData?.message ||
        statusData?.detail ||
        'FitRoom could not process this photo & outfit combination.';
      throw new Error(failMsg);
    }
  }

  throw new Error('FitRoom generation timed out. Please try again with a clearer photo.');
};
