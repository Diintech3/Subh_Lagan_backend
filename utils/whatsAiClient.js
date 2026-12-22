// Server-to-server proxy client for Whats AI Backend
// Architecture: ONE-TIME Agency Admin keys in backend/.env + cached 12h Admin JWT + x-client-id per store.
// (Optional per-client custom keys override is supported if explicitly saved on WhatsAiConfig.)

const JWT_CACHE_MS = 11.5 * 60 * 60 * 1000; // 11.5h safety margin before 12h expiry

// In-memory cache for the shared Agency Admin JWT
let agencyJwtCache = {
  token: '',
  expiresAt: 0,
  keyFingerprint: '',
};

export const getWhatsAiBaseUrl = () => {
  const raw = process.env.WHATS_AI_BASE_URL || 'https://w-a-backend.onrender.com';
  return raw.replace(/\/+$/, '');
};

export const isPartnerKeyConfigured = () => Boolean(process.env.WHATS_AI_PARTNER_KEY?.trim());

export const isAgencyEnvConfigured = () =>
  Boolean(
    process.env.WHATS_AI_PARTNER_KEY?.trim() &&
      process.env.WHATS_AI_ACCESS_TOKEN?.trim() &&
      process.env.WHATS_AI_REFERENCE_KEY?.trim()
  );

const buildUrl = (path, query) => {
  const url = new URL(`${getWhatsAiBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`);
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }
  return url.toString();
};

const createHttpError = (statusCode, message, payload = null) => {
  const err = new Error(message || 'Whats AI request failed');
  err.statusCode = statusCode || 500;
  if (payload) err.payload = payload;
  return err;
};

const parseResponse = async (res) => {
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { success: res.ok, message: text || res.statusText };
  }
  if (!res.ok) {
    throw createHttpError(
      res.status,
      json?.message || json?.error || `Whats AI API error (${res.status})`,
      json
    );
  }
  return json;
};

const fetchWithTimeout = async (url, options = {}, timeoutMs = 30000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw createHttpError(504, 'Whats AI server timed out (it may be waking up, please retry in a moment)');
    }
    throw createHttpError(502, `Could not reach Whats AI backend: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
};

// Track B — Partner Admin APIs (/api/partner/*)
// Sends ONLY x-partner-key (NO Authorization or x-client-id).
export const partnerRequest = async (path, { method = 'GET', body, query } = {}) => {
  const partnerKey = process.env.WHATS_AI_PARTNER_KEY?.trim();
  if (!partnerKey) {
    throw createHttpError(
      400,
      'WHATS_AI_PARTNER_KEY is not configured in backend/.env. Add your Whats AI Admin key to use Sync/Status.'
    );
  }

  const headers = { 'x-partner-key': partnerKey };
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const res = await fetchWithTimeout(buildUrl(path, query), {
    method,
    headers,
    body: payload,
  });
  return parseResponse(res);
};

// Cached 12-hour JWT login for the shared Agency Admin account from backend/.env
export const loginAgencyAdmin = async (forceRefresh = false) => {
  const apiSharingKey = process.env.WHATS_AI_PARTNER_KEY?.trim();
  const accessToken = process.env.WHATS_AI_ACCESS_TOKEN?.trim();
  const referenceKey = process.env.WHATS_AI_REFERENCE_KEY?.trim();

  if (!apiSharingKey || !accessToken || !referenceKey) {
    throw createHttpError(
      400,
      'Agency Whats AI env keys are incomplete. Set WHATS_AI_PARTNER_KEY, WHATS_AI_ACCESS_TOKEN, and WHATS_AI_REFERENCE_KEY in backend/.env.'
    );
  }

  const fingerprint = `${apiSharingKey.slice(-6)}:${accessToken.slice(-6)}:${referenceKey.slice(-6)}`;
  if (
    !forceRefresh &&
    agencyJwtCache.token &&
    agencyJwtCache.keyFingerprint === fingerprint &&
    agencyJwtCache.expiresAt > Date.now()
  ) {
    return agencyJwtCache.token;
  }

  const res = await fetchWithTimeout(buildUrl('/api/auth/api-sharing-login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiSharingKey, accessToken, referenceKey }),
  });

  const data = await parseResponse(res);
  const jwt = data?.data?.accessToken;
  if (!jwt) {
    throw createHttpError(401, 'Whats AI admin login succeeded without returning a JWT token');
  }

  agencyJwtCache = {
    token: jwt,
    expiresAt: Date.now() + JWT_CACHE_MS,
    keyFingerprint: fingerprint,
  };

  return jwt;
};

// Optional custom per-client API Sharing login (only if Admin explicitly saved override keys)
export const loginWithApiSharing = async (config) => {
  if (!config?.apiSharingKey || !config?.accessToken || !config?.referenceKey) {
    throw createHttpError(
      400,
      'Custom API Sharing keys are incomplete for this client.'
    );
  }

  const res = await fetchWithTimeout(buildUrl('/api/auth/api-sharing-login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apiSharingKey: config.apiSharingKey,
      accessToken: config.accessToken,
      referenceKey: config.referenceKey,
    }),
  });

  const data = await parseResponse(res);
  const jwt = data?.data?.accessToken;
  if (!jwt) {
    throw createHttpError(401, 'Whats AI login succeeded without returning a JWT token');
  }

  config.cachedJwt = jwt;
  config.jwtExpiresAt = new Date(Date.now() + JWT_CACHE_MS);
  const remoteUser = data?.data?.user;
  if (remoteUser?._id && !config.whatsAiClientId) {
    config.whatsAiClientId = String(remoteUser._id);
  }
  await config.save();
  return jwt;
};

const hasCustomKeys = (config) =>
  Boolean(config?.apiSharingKey && config?.accessToken && config?.referenceKey);

// Track A — Client-scoped API calls
// Mode 1 (Recommended Default): Agency .env Admin keys + cached 12h Admin JWT + x-client-id: <whatsAiClientId>
// Mode 2 (Optional Override): Per-client custom keys if explicitly saved on WhatsAiConfig
export const clientRequest = async (
  config,
  path,
  { method = 'GET', body, query, formData, timeoutMs = 30000 } = {}
) => {
  const useCustom = hasCustomKeys(config);

  if (!useCustom) {
    if (!isAgencyEnvConfigured()) {
      throw createHttpError(
        400,
        'Agency Whats AI keys are not configured in backend/.env. Set WHATS_AI_PARTNER_KEY, WHATS_AI_ACCESS_TOKEN, and WHATS_AI_REFERENCE_KEY.'
      );
    }
    if (!config?.whatsAiClientId || !/^[0-9a-fA-F]{24}$/.test(String(config.whatsAiClientId).trim())) {
      throw createHttpError(
        400,
        'Client is not synced with Whats AI yet. Click "Sync" in Admin WhatsApp AI Setup first.'
      );
    }
  }

  const getAuth = async (forceRefresh = false) => {
    if (useCustom) {
      const validCache =
        !forceRefresh &&
        config.cachedJwt &&
        config.jwtExpiresAt &&
        new Date(config.jwtExpiresAt).getTime() > Date.now();
      const jwt = validCache ? config.cachedJwt : await loginWithApiSharing(config);
      return {
        apiKey: config.apiSharingKey,
        jwt,
        clientId: null,
      };
    }

    const jwt = await loginAgencyAdmin(forceRefresh);
    return {
      apiKey: process.env.WHATS_AI_PARTNER_KEY.trim(),
      jwt,
      clientId: String(config.whatsAiClientId).trim(),
    };
  };

  const execute = async ({ apiKey, jwt, clientId }) => {
    const headers = {
      'x-api-key': apiKey,
      Authorization: `Bearer ${jwt}`,
      ...(clientId ? { 'x-client-id': clientId } : {}),
    };

    const options = { method, headers };
    if (formData) {
      options.body = formData;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    const res = await fetchWithTimeout(buildUrl(path, query), options, timeoutMs);
    return parseResponse(res);
  };

  let auth = await getAuth(false);
  try {
    return await execute(auth);
  } catch (err) {
    // Auto re-login once on expired/invalid JWT
    if (err.statusCode === 401) {
      auth = await getAuth(true);
      return await execute(auth);
    }
    throw err;
  }
};
