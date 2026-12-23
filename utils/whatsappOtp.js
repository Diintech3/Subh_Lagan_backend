import crypto from 'crypto';

/**
 * Normalize Indian 10-digit mobile number.
 * Returns empty string if invalid.
 */
export const normalizeIndianPhone = (raw = '') => {
  const digits = String(raw || '').replace(/\D/g, '');
  const last10 = digits.length >= 10 ? digits.slice(-10) : '';
  if (!/^[6-9]\d{9}$/.test(last10)) return '';
  return last10;
};

/**
 * Convert a 10-digit Indian mobile number to WhatsApp E.164 digits (91XXXXXXXXXX).
 */
export const toWhatsAppRecipient = (raw = '') => {
  const clean10 = normalizeIndianPhone(raw);
  if (clean10) return `91${clean10}`;
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 11 && digits.length <= 15 ? digits : '';
};

export const isWhatsAppOtpEnabled = () => {
  const enabledFlag =
    String(process.env.WHATSAPP_ENABLED || '').toLowerCase() === 'true' ||
    String(process.env.USE_WHATSAPP || '').toLowerCase() === 'true';
  if (!enabledFlag) return false;
  return Boolean(
    process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() &&
      process.env.WHATSAPP_ACCESS_TOKEN?.trim() &&
      process.env.WHATSAPP_TEMPLATE_NAME?.trim()
  );
};

const getOtpSecret = () =>
  process.env.JWT_SECRET || process.env.WHATSAPP_ACCESS_TOKEN || 'sls-otp-fallback-key';

export const generateNumericOtp = () => crypto.randomInt(100000, 1000000).toString();

export const hashOtpValue = (phone, purpose, otp) =>
  crypto
    .createHmac('sha256', getOtpSecret())
    .update(`${phone}:${purpose}:${String(otp).trim()}`)
    .digest('hex');

export const hashTokenValue = (token) =>
  crypto
    .createHmac('sha256', getOtpSecret())
    .update(`verify-token:${String(token).trim()}`)
    .digest('hex');

export const timingSafeEqualHex = (hexA, hexB) => {
  if (!hexA || !hexB || typeof hexA !== 'string' || typeof hexB !== 'string') return false;
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const postTemplateMessage = async ({ endpoint, token, recipient, templateName, languageCode, otp, includeButton }) => {
  const components = [
    {
      type: 'body',
      parameters: [{ type: 'text', text: String(otp) }],
    },
  ];

  if (includeButton) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: String(otp) }],
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          components,
        },
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Send OTP via Meta WhatsApp Cloud API using the configured AUTHENTICATION template.
 * Auto-adapts if the template uses body-only {{1}} vs body {{1}} + Copy Code URL button.
 */
export const sendWhatsAppOtp = async ({ phone, otp }) => {
  if (!isWhatsAppOtpEnabled()) {
    const err = new Error('WhatsApp OTP service is not configured on the server.');
    err.statusCode = 503;
    throw err;
  }

  const recipient = toWhatsAppRecipient(phone);
  if (!recipient) {
    const err = new Error('Invalid mobile number for WhatsApp OTP.');
    err.statusCode = 400;
    throw err;
  }

  const version = (process.env.WHATSAPP_GRAPH_VERSION || 'v19.0').trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID.trim();
  const token = process.env.WHATSAPP_ACCESS_TOKEN.trim();
  const templateName = process.env.WHATSAPP_TEMPLATE_NAME.trim();
  const primaryLang = (process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim();
  const altLang = primaryLang === 'en_US' ? 'en' : 'en_US';
  const endpoint = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;

  const attempts = [
    { languageCode: primaryLang, includeButton: true },
    { languageCode: primaryLang, includeButton: false },
    { languageCode: altLang, includeButton: true },
    { languageCode: altLang, includeButton: false },
  ];

  let lastError = null;
  for (const cfg of attempts) {
    try {
      const result = await postTemplateMessage({
        endpoint,
        token,
        recipient,
        templateName,
        languageCode: cfg.languageCode,
        otp,
        includeButton: cfg.includeButton,
      });

      if (result.ok) {
        return {
          success: true,
          messageId: result.data?.messages?.[0]?.id || '',
          languageCode: cfg.languageCode,
          includedButton: cfg.includeButton,
        };
      }

      const metaErr = result.data?.error || {};
      const errCode = Number(metaErr.code || 0);
      lastError = metaErr.message || `WhatsApp API rejected OTP (HTTP ${result.status})`;

      // Retry only on template parameter / button / language mismatch errors
      const isTemplateShapeError = [132000, 132001, 132012, 132018].includes(errCode);
      if (!isTemplateShapeError) {
        console.error('[WhatsApp OTP] Meta API error:', errCode, lastError);
        break;
      }
    } catch (networkErr) {
      lastError =
        networkErr?.name === 'AbortError'
          ? 'WhatsApp OTP request timed out. Please try again.'
          : 'Could not reach WhatsApp server. Please try again.';
      console.error('[WhatsApp OTP] Network error:', networkErr.message);
      break;
    }
  }

  const err = new Error(lastError || 'Failed to send OTP on WhatsApp. Please try again.');
  err.statusCode = 502;
  throw err;
};
