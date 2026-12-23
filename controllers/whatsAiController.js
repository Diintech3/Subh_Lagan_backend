import User from '../models/User.js';
import Store from '../models/Store.js';
import Order from '../models/Order.js';
import WhatsAiConfig from '../models/WhatsAiConfig.js';
import {
  getWhatsAiBaseUrl,
  isPartnerKeyConfigured,
  isAgencyEnvConfigured,
  partnerRequest,
  clientRequest,
  loginWithApiSharing,
} from '../utils/whatsAiClient.js';

const maskKey = (val) => {
  if (!val || typeof val !== 'string') return '';
  if (val.length <= 6) return '••••••';
  return `${val.slice(0, 3)}••••${val.slice(-4)}`;
};

const sendErr = (res, err) => {
  const status = err?.statusCode || 500;
  return res.status(status).json({
    success: false,
    message: err?.message || 'Whats AI request failed',
  });
};

const hasValidObjectId = (id) => Boolean(id && /^[0-9a-fA-F]{24}$/.test(String(id).trim()));

const serializeConfig = (cfg, includeAdminFields = false) => {
  const agencyReady = isAgencyEnvConfigured();
  if (!cfg) {
    return {
      isConfigured: false,
      keysConfigured: false,
      usesCustomKeys: false,
      agencyConfigured: agencyReady,
      clientReady: false,
      isEnabled: false,
      syncStatus: 'not_synced',
      whatsAiClientId: '',
      storeSlug: '',
      storeName: '',
      whatsappPhoneNumberId: '',
      whatsappWabaId: '',
      hasAccessToken: false,
      connected: false,
      whatsappDisconnectedExplicitly: false,
      lastSyncedAt: null,
      lastStatusCheckAt: null,
    };
  }
  const usesCustomKeys = Boolean(cfg.apiSharingKey && cfg.accessToken && cfg.referenceKey);
  const clientReady = usesCustomKeys || (agencyReady && hasValidObjectId(cfg.whatsAiClientId));
  const out = {
    isConfigured: true,
    keysConfigured: usesCustomKeys,
    usesCustomKeys,
    agencyConfigured: agencyReady,
    clientReady,
    isEnabled: Boolean(cfg.isEnabled),
    syncStatus: cfg.syncStatus || 'not_synced',
    whatsAiClientId: cfg.whatsAiClientId || '',
    storeSlug: cfg.storeSlug || '',
    storeName: cfg.storeName || '',
    whatsappPhoneNumberId: cfg.whatsappPhoneNumberId || '',
    whatsappWabaId: cfg.whatsappWabaId || '',
    hasAccessToken: Boolean(cfg.hasAccessToken),
    connected: Boolean(cfg.hasAccessToken && !cfg.whatsappDisconnectedExplicitly),
    whatsappDisconnectedExplicitly: Boolean(cfg.whatsappDisconnectedExplicitly),
    lastSyncedAt: cfg.lastSyncedAt || null,
    lastStatusCheckAt: cfg.lastStatusCheckAt || null,
  };
  if (includeAdminFields) {
    if (usesCustomKeys) {
      out.apiSharingKeyMasked = maskKey(cfg.apiSharingKey);
      out.accessTokenMasked = maskKey(cfg.accessToken);
      out.referenceKeyMasked = maskKey(cfg.referenceKey);
    }
    // Admin/SuperAdmin-only values for view/edit + eye toggle (never sent on client /status)
    out.apiSharingKey = cfg.apiSharingKey || '';
    out.accessToken = cfg.accessToken || '';
    out.referenceKey = cfg.referenceKey || '';
    out.whatsappAccessToken = cfg.whatsappAccessToken || '';
  }
  return out;
};

const resolveClientStoreMeta = async (userDoc) => {
  const store = await Store.findOne({
    $or: [{ user: userDoc._id }, ...(userDoc.email ? [{ ownerEmail: userDoc.email }] : [])],
  }).select('slug name');

  if (store) {
    return { storeSlug: store.slug, storeName: store.name };
  }
  const fallbackSlug = userDoc.storeName
    ? userDoc.storeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    : '';
  return { storeSlug: fallbackSlug, storeName: userDoc.storeName || userDoc.name || '' };
};

// Both SuperAdmin and Admin can manage clients (matches managementController.js)
const findManagedClientOrFail = async (req, clientId) => {
  const client = await User.findOne({ _id: clientId, role: 'client' }).select('-password');
  if (!client) {
    const err = new Error('Client not found');
    err.statusCode = 404;
    throw err;
  }
  return client;
};

// Auto-sync a client to Whats AI via Partner Admin API if whatsAiClientId is missing
const ensureClientSynced = async (cfg, clientUser) => {
  if (hasValidObjectId(cfg?.whatsAiClientId)) return cfg;
  if (!isPartnerKeyConfigured()) {
    const err = new Error('Client is not synced with Whats AI yet. Click "Sync" in Admin WhatsApp AI Setup first.');
    err.statusCode = 400;
    throw err;
  }
  const storeMeta = await resolveClientStoreMeta(clientUser);
  const result = await partnerRequest('/api/partner/sync-client', {
    method: 'POST',
    body: {
      name: clientUser.name,
      email: clientUser.email,
      phone: clientUser.phone || '',
      businessName: storeMeta.storeName || clientUser.storeName || clientUser.name,
    },
  });
  const remote = result?.data || {};
  if (remote.clientId) cfg.whatsAiClientId = String(remote.clientId);
  cfg.syncStatus = remote.status === 'active' ? 'active' : 'pending';
  cfg.storeSlug = cfg.storeSlug || storeMeta.storeSlug;
  cfg.storeName = cfg.storeName || storeMeta.storeName;
  cfg.lastSyncedAt = new Date();
  await cfg.save();
  return cfg;
};

// Load enabled client config (uses Agency .env + x-client-id by default, or optional custom keys)
const getActiveClientConfig = async (userId) => {
  const cfg = await WhatsAiConfig.findOne({ user: userId }).select(
    '+apiSharingKey +accessToken +referenceKey +cachedJwt +jwtExpiresAt'
  );
  if (!cfg || !cfg.isEnabled) {
    const err = new Error('WhatsApp Marketing is not enabled for your store yet. Please contact Admin.');
    err.statusCode = 403;
    throw err;
  }
  const usesCustom = Boolean(cfg.apiSharingKey && cfg.accessToken && cfg.referenceKey);
  if (!usesCustom) {
    if (!isAgencyEnvConfigured()) {
      const err = new Error('Agency Whats AI keys are not configured in backend/.env. Please contact Admin.');
      err.statusCode = 400;
      throw err;
    }
    if (!hasValidObjectId(cfg.whatsAiClientId)) {
      const userDoc = await User.findById(userId).select('name email phone storeName');
      if (userDoc) {
        await ensureClientSynced(cfg, userDoc);
      }
    }
    if (!hasValidObjectId(cfg.whatsAiClientId)) {
      const err = new Error('Your store is not synced with Whats AI yet. Please ask Admin to click "Sync".');
      err.statusCode = 400;
      throw err;
    }
  }
  return cfg;
};

// Refresh client's OWN status (uses /api/partner/client-status — NEVER /api/auth/me in x-client-id mode!)
const syncClientStatusSnapshot = async (cfg, clientEmail) => {
  const usesCustom = Boolean(cfg.apiSharingKey && cfg.accessToken && cfg.referenceKey);

  if (usesCustom) {
    const profileRes = await clientRequest(cfg, '/api/auth/me', { method: 'GET' });
    const remoteUser = profileRes?.data?.user;
    if (remoteUser) {
      if (remoteUser._id && !cfg.whatsAiClientId) cfg.whatsAiClientId = String(remoteUser._id);
      if (remoteUser.status === 'active' || remoteUser.status === 'pending') {
        cfg.syncStatus = remoteUser.status;
      }
      cfg.whatsappPhoneNumberId = remoteUser.whatsappPhoneNumberId || '';
      cfg.whatsappWabaId = remoteUser.whatsappWabaId || '';
      cfg.hasAccessToken = Boolean(remoteUser.hasAccessToken);
      if (cfg.hasAccessToken) cfg.whatsappDisconnectedExplicitly = false;
      cfg.lastStatusCheckAt = new Date();
      await cfg.save();
    }
    return remoteUser;
  }

  if (isPartnerKeyConfigured() && clientEmail) {
    const partnerRes = await partnerRequest('/api/partner/client-status', {
      method: 'GET',
      query: { email: clientEmail },
    });
    const d = partnerRes?.data;
    if (d) {
      if (d.status) cfg.syncStatus = d.status === 'active' ? 'active' : 'pending';
      if (typeof d.whatsappConfigured === 'boolean') {
        cfg.hasAccessToken = d.whatsappConfigured;
        if (d.whatsappConfigured) cfg.whatsappDisconnectedExplicitly = false;
      }
      cfg.lastStatusCheckAt = new Date();
      await cfg.save();
    }
    return d;
  }
  return null;
};

// =========================================================================
// ADMIN & SUPERADMIN CONTROLLERS (Keys, Sync, Enable/Disable, Meta Connect)
// =========================================================================

// @route GET /api/whatsai/admin/clients
export const adminListClients = async (req, res) => {
  try {
    const clients = await User.find({ role: 'client' })
      .select('name email phone storeName accountStatus assignedAdmin createdAt')
      .populate('assignedAdmin', 'name email')
      .sort({ createdAt: -1 });

    const configs = await WhatsAiConfig.find({
      user: { $in: clients.map((c) => c._id) },
    }).select('+apiSharingKey +accessToken +referenceKey +whatsappAccessToken');

    const cfgMap = new Map(configs.map((c) => [String(c.user), c]));

    const rows = clients.map((client) => ({
      _id: client._id,
      name: client.name,
      email: client.email,
      phone: client.phone,
      storeName: client.storeName,
      accountStatus: client.accountStatus,
      assignedAdmin: client.assignedAdmin,
      whatsAi: serializeConfig(cfgMap.get(String(client._id)), true),
    }));

    return res.status(200).json({
      success: true,
      meta: {
        baseUrl: getWhatsAiBaseUrl(),
        partnerKeyConfigured: isPartnerKeyConfigured(),
        agencyConfigured: isAgencyEnvConfigured(),
      },
      clients: rows,
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// @route PUT /api/whatsai/admin/clients/:clientId/config
export const adminSaveClientConfig = async (req, res) => {
  try {
    const client = await findManagedClientOrFail(req, req.params.clientId);
    const {
      apiSharingKey,
      accessToken,
      referenceKey,
      clearCustomKeys,
      isEnabled,
      whatsAiClientId,
      storeSlug,
    } = req.body;

    let cfg = await WhatsAiConfig.findOne({ user: client._id }).select(
      '+apiSharingKey +accessToken +referenceKey +whatsappAccessToken +cachedJwt +jwtExpiresAt'
    );

    if (!cfg) {
      const storeMeta = await resolveClientStoreMeta(client);
      cfg = new WhatsAiConfig({
        user: client._id,
        storeSlug: storeMeta.storeSlug,
        storeName: storeMeta.storeName,
      });
    }

    let keysChanged = false;
    if (clearCustomKeys === true) {
      cfg.apiSharingKey = '';
      cfg.accessToken = '';
      cfg.referenceKey = '';
      cfg.cachedJwt = '';
      cfg.jwtExpiresAt = null;
    } else {
      if (typeof apiSharingKey === 'string' && apiSharingKey.trim()) {
        cfg.apiSharingKey = apiSharingKey.trim();
        keysChanged = true;
      }
      if (typeof accessToken === 'string' && accessToken.trim()) {
        cfg.accessToken = accessToken.trim();
        keysChanged = true;
      }
      if (typeof referenceKey === 'string' && referenceKey.trim()) {
        cfg.referenceKey = referenceKey.trim();
        keysChanged = true;
      }
    }
    if (typeof isEnabled === 'boolean') {
      cfg.isEnabled = isEnabled;
    }
    if (typeof whatsAiClientId === 'string' && whatsAiClientId.trim()) {
      cfg.whatsAiClientId = whatsAiClientId.trim();
    }
    if (typeof storeSlug === 'string' && storeSlug.trim()) {
      cfg.storeSlug = storeSlug.trim().toLowerCase();
    }

    if (keysChanged) {
      cfg.cachedJwt = '';
      cfg.jwtExpiresAt = null;
    }

    await cfg.save();

    // If custom keys are complete and were just updated, verify live login right away
    let loginError = null;
    if (keysChanged && cfg.apiSharingKey && cfg.accessToken && cfg.referenceKey) {
      try {
        await loginWithApiSharing(cfg);
      } catch (err) {
        loginError = err.message;
      }
    }

    return res.status(200).json({
      success: true,
      message: loginError
        ? `Custom keys saved, but live Whats AI login check failed: ${loginError}`
        : clearCustomKeys
        ? 'Switched back to Agency .env credentials'
        : 'Whats AI configuration saved successfully',
      loginError,
      whatsAi: serializeConfig(cfg, true),
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// @route POST /api/whatsai/admin/clients/:clientId/sync
export const adminSyncClient = async (req, res) => {
  try {
    const client = await findManagedClientOrFail(req, req.params.clientId);
    const storeMeta = await resolveClientStoreMeta(client);

    const result = await partnerRequest('/api/partner/sync-client', {
      method: 'POST',
      body: {
        name: client.name,
        email: client.email,
        phone: client.phone || '',
        businessName: storeMeta.storeName || client.storeName || client.name,
      },
    });

    const remote = result?.data || {};
    let cfg = await WhatsAiConfig.findOne({ user: client._id }).select(
      '+apiSharingKey +accessToken +referenceKey +whatsappAccessToken'
    );
    if (!cfg) {
      cfg = new WhatsAiConfig({
        user: client._id,
        storeSlug: storeMeta.storeSlug,
        storeName: storeMeta.storeName,
      });
    }
    if (remote.clientId) cfg.whatsAiClientId = String(remote.clientId);
    cfg.syncStatus = remote.status === 'active' ? 'active' : 'pending';
    cfg.storeSlug = cfg.storeSlug || storeMeta.storeSlug;
    cfg.storeName = cfg.storeName || storeMeta.storeName;
    cfg.lastSyncedAt = new Date();
    await cfg.save();

    return res.status(200).json({
      success: true,
      message: result?.message || 'Client synced to Whats AI',
      whatsAi: serializeConfig(cfg, true),
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// @route GET /api/whatsai/admin/clients/:clientId/status
export const adminCheckClientStatus = async (req, res) => {
  try {
    const client = await findManagedClientOrFail(req, req.params.clientId);
    let cfg = await WhatsAiConfig.findOne({ user: client._id }).select(
      '+apiSharingKey +accessToken +referenceKey +whatsappAccessToken +cachedJwt +jwtExpiresAt'
    );

    if (!cfg) {
      const storeMeta = await resolveClientStoreMeta(client);
      cfg = new WhatsAiConfig({
        user: client._id,
        storeSlug: storeMeta.storeSlug,
        storeName: storeMeta.storeName,
      });
    }

    const errors = [];
    try {
      await syncClientStatusSnapshot(cfg, client.email);
    } catch (err) {
      errors.push(err.message);
    }

    return res.status(200).json({
      success: true,
      message: errors.length ? errors.join(' | ') : 'Status refreshed',
      warnings: errors,
      whatsAi: serializeConfig(cfg, true),
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// @route POST /api/whatsai/admin/clients/:clientId/whatsapp/connect
export const adminConnectClientWhatsApp = async (req, res) => {
  try {
    const client = await findManagedClientOrFail(req, req.params.clientId);
    const { whatsappPhoneNumberId, whatsappAccessToken, whatsappWabaId } = req.body;

    if (!whatsappPhoneNumberId?.trim() || !whatsappAccessToken?.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Phone Number ID and Meta Access Token are required',
      });
    }

    let cfg = await WhatsAiConfig.findOne({ user: client._id }).select(
      '+apiSharingKey +accessToken +referenceKey +whatsappAccessToken +cachedJwt +jwtExpiresAt'
    );
    if (!cfg) {
      const storeMeta = await resolveClientStoreMeta(client);
      cfg = new WhatsAiConfig({
        user: client._id,
        storeSlug: storeMeta.storeSlug,
        storeName: storeMeta.storeName,
      });
    }
    const usesCustom = Boolean(cfg.apiSharingKey && cfg.accessToken && cfg.referenceKey);
    if (!usesCustom) {
      await ensureClientSynced(cfg, client);
    }

    const result = await clientRequest(cfg, '/api/whatsapp/connect', {
      method: 'POST',
      body: {
        whatsappPhoneNumberId: whatsappPhoneNumberId.trim(),
        whatsappAccessToken: whatsappAccessToken.trim(),
        ...(whatsappWabaId?.trim() ? { whatsappWabaId: whatsappWabaId.trim() } : {}),
      },
    });

    const remoteUser = result?.data?.user;
    cfg.whatsappPhoneNumberId = remoteUser?.whatsappPhoneNumberId || whatsappPhoneNumberId.trim();
    cfg.whatsappWabaId = remoteUser?.whatsappWabaId || whatsappWabaId?.trim() || '';
    cfg.whatsappAccessToken = whatsappAccessToken.trim();
    cfg.hasAccessToken = Boolean(remoteUser?.hasAccessToken ?? true);
    cfg.whatsappDisconnectedExplicitly = false;
    cfg.lastStatusCheckAt = new Date();
    await cfg.save();

    return res.status(200).json({
      success: true,
      message: result?.message || 'WhatsApp connected for client',
      whatsAi: serializeConfig(cfg, true),
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// @route POST /api/whatsai/admin/clients/:clientId/whatsapp/disconnect
export const adminDisconnectClientWhatsApp = async (req, res) => {
  try {
    const client = await findManagedClientOrFail(req, req.params.clientId);
    const cfg = await WhatsAiConfig.findOne({ user: client._id }).select(
      '+apiSharingKey +accessToken +referenceKey +whatsappAccessToken +cachedJwt +jwtExpiresAt'
    );
    if (!cfg) {
      return res.status(400).json({
        success: false,
        message: 'Whats AI is not configured for this client yet',
      });
    }

    const result = await clientRequest(cfg, '/api/whatsapp/disconnect', {
      method: 'POST',
      body: { clearWaba: req.body?.clearWaba !== false },
    });

    cfg.whatsappPhoneNumberId = '';
    if (req.body?.clearWaba !== false) cfg.whatsappWabaId = '';
    cfg.whatsappAccessToken = '';
    cfg.hasAccessToken = false;
    cfg.whatsappDisconnectedExplicitly = true;
    cfg.lastStatusCheckAt = new Date();
    await cfg.save();

    return res.status(200).json({
      success: true,
      message: result?.message || 'WhatsApp disconnected',
      whatsAi: serializeConfig(cfg, true),
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// @route GET /api/whatsai/admin/clients/:clientId/templates
export const adminGetClientTemplates = async (req, res) => {
  try {
    const client = await findManagedClientOrFail(req, req.params.clientId);
    const cfg = await WhatsAiConfig.findOne({ user: client._id }).select(
      '+apiSharingKey +accessToken +referenceKey +cachedJwt +jwtExpiresAt'
    );
    if (!cfg) {
      return res.status(400).json({
        success: false,
        message: 'Client is not synced with Whats AI yet. Click "Sync" first.',
      });
    }
    const usesCustom = Boolean(cfg.apiSharingKey && cfg.accessToken && cfg.referenceKey);
    if (!usesCustom) {
      await ensureClientSynced(cfg, client);
    }
    const result = await clientRequest(cfg, '/api/templates', { method: 'GET' });
    return res.status(200).json(result);
  } catch (err) {
    return sendErr(res, err);
  }
};

// =========================================================================
// CLIENT CONTROLLERS (Strictly Scoped to Logged-In Client — Zero Raw Keys!)
// =========================================================================

// @route GET /api/whatsai/status
export const getMyStatus = async (req, res) => {
  try {
    const cfg = await WhatsAiConfig.findOne({ user: req.user._id }).select(
      '+apiSharingKey +accessToken +referenceKey +cachedJwt +jwtExpiresAt'
    );

    if (!cfg) {
      return res.status(200).json({
        success: true,
        whatsAi: serializeConfig(null, false),
      });
    }

    // Refresh live connection snapshot when requested (uses /partner/client-status, never /auth/me for x-client-id)
    if (cfg.isEnabled && req.query.refresh === 'true') {
      try {
        await syncClientStatusSnapshot(cfg, req.user.email);
      } catch {
        // Keep last cached snapshot gracefully
      }
    }

    return res.status(200).json({
      success: true,
      whatsAi: serializeConfig(cfg, false),
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// ---------------- CONTACTS & GROUPS ----------------
export const listGroups = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/contacts/groups', { method: 'GET' });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const createGroup = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/contacts/groups', {
      method: 'POST',
      body: { name: req.body.name, description: req.body.description || '' },
    });
    return res.status(201).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const deleteGroup = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/contacts/groups/${req.params.id}`, {
      method: 'DELETE',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const listContacts = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/contacts', {
      method: 'GET',
      query: {
        group: req.query.group || req.query.groupId,
        search: req.query.search,
        page: req.query.page || 1,
        limit: req.query.limit || 20,
      },
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const createContact = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/contacts', {
      method: 'POST',
      body: {
        name: req.body.name,
        phone: req.body.phone,
        email: req.body.email || '',
        group: Array.isArray(req.body.group) ? req.body.group : [],
        tags: Array.isArray(req.body.tags) ? req.body.tags : [],
        optedOut: Boolean(req.body.optedOut),
      },
    });
    return res.status(201).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const updateContact = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/contacts/${req.params.id}`, {
      method: 'PATCH',
      body: req.body,
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const deleteContact = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/contacts/${req.params.id}`, {
      method: 'DELETE',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const importContactsCsv = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please upload a CSV file' });
    }
    const cfg = await getActiveClientConfig(req.user._id);
    const formData = new FormData();
    const blob = new Blob([req.file.buffer], { type: req.file.mimetype || 'text/csv' });
    formData.append('file', blob, req.file.originalname || 'contacts.csv');
    if (req.body.groupId) {
      formData.append('groupId', String(req.body.groupId));
    }

    const data = await clientRequest(cfg, '/api/contacts/import', {
      method: 'POST',
      formData,
      timeoutMs: 45000,
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

// Sync unique customers from THIS client's Store Orders directly into a Whats AI Group
export const syncOrdersToGroup = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const { groupId } = req.body;
    if (!groupId) {
      return res.status(400).json({ success: false, message: 'Please select a target Contact Group' });
    }

    const storeMeta = await resolveClientStoreMeta(req.user);
    const slug = (cfg.storeSlug || storeMeta.storeSlug || '').toLowerCase();

    const orderFilter = slug
      ? { storeSlug: slug }
      : { storeSlug: { $in: ['', 'subh-lagan'] } };

    const orders = await Order.find(orderFilter)
      .select('customerDetails shippingAddress user')
      .populate('user', 'name email phone')
      .lean();

    if (!orders.length) {
      return res.status(200).json({
        success: true,
        message: 'No orders found for your store yet',
        data: { imported: 0, skipped: 0, sourceOrders: 0 },
      });
    }

    const uniqueByPhone = new Map();
    for (const o of orders) {
      const rawPhone = o?.customerDetails?.phone || o?.shippingAddress?.phone || o?.user?.phone || '';
      const digits = String(rawPhone).replace(/\D/g, '');
      if (digits.length < 10) continue;
      const key = digits.slice(-10);
      if (!uniqueByPhone.has(key)) {
        uniqueByPhone.set(key, {
          name: (o?.customerDetails?.name || o?.shippingAddress?.fullName || o?.user?.name || 'Customer').replace(/[\r\n,"]+/g, ' ').trim(),
          phone: digits.length === 10 ? `91${digits}` : digits,
          email: (o?.customerDetails?.email || o?.user?.email || '').replace(/[\r\n,"]+/g, '').trim(),
        });
      }
    }

    if (uniqueByPhone.size === 0) {
      return res.status(200).json({
        success: true,
        message: 'No valid customer phone numbers found in your orders',
        data: { imported: 0, skipped: 0, sourceOrders: orders.length },
      });
    }

    const csvLines = ['name,phone,email'];
    for (const row of uniqueByPhone.values()) {
      csvLines.push(`"${row.name}","${row.phone}","${row.email}"`);
    }
    const csvBuffer = Buffer.from(csvLines.join('\n'), 'utf-8');

    const formData = new FormData();
    formData.append('file', new Blob([csvBuffer], { type: 'text/csv' }), 'store-orders.csv');
    formData.append('groupId', String(groupId));

    const data = await clientRequest(cfg, '/api/contacts/import', {
      method: 'POST',
      formData,
      timeoutMs: 45000,
    });

    return res.status(200).json({
      ...data,
      sourceCustomers: uniqueByPhone.size,
    });
  } catch (err) {
    return sendErr(res, err);
  }
};

// ---------------- TEMPLATES ----------------
export const listTemplates = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/templates', { method: 'GET' });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const uploadTemplateMedia = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Please select a media file to upload' });
    }
    const cfg = await getActiveClientConfig(req.user._id);
    const formData = new FormData();
    const blob = new Blob([req.file.buffer], { type: req.file.mimetype || 'application/octet-stream' });
    formData.append('file', blob, req.file.originalname || 'template-media');

    const data = await clientRequest(cfg, '/api/templates/upload-media', {
      method: 'POST',
      formData,
      timeoutMs: 45000,
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const createTemplate = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/templates', {
      method: 'POST',
      body: req.body,
    });
    return res.status(201).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const updateTemplate = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/templates/${req.params.id}`, {
      method: 'PATCH',
      body: req.body,
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const submitTemplateToAdmin = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/templates/${req.params.id}/submit-to-admin`, {
      method: 'POST',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const deleteTemplate = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/templates/${req.params.id}`, {
      method: 'DELETE',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

// ---------------- CAMPAIGNS ----------------
export const listCampaigns = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/campaigns', { method: 'GET' });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const getCampaignDetail = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/campaigns/${req.params.id}`, { method: 'GET' });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const createCampaign = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/campaigns', {
      method: 'POST',
      body: req.body,
    });
    return res.status(201).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const updateCampaign = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/campaigns/${req.params.id}`, {
      method: 'PATCH',
      body: req.body,
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const sendCampaign = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/campaigns/${req.params.id}/send`, {
      method: 'POST',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const deleteCampaign = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/campaigns/${req.params.id}`, {
      method: 'DELETE',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

// ---------------- INBOX & DIRECT SEND ----------------
export const listConversations = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/inbox/conversations', { method: 'GET' });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const getConversationMessages = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/inbox/conversations/${req.params.id}/messages`, {
      method: 'GET',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const replyConversation = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/inbox/conversations/${req.params.id}/reply`, {
      method: 'POST',
      body: { text: req.body.text },
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const sendTemplateDirect = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, '/api/inbox/send-template', {
      method: 'POST',
      body: req.body,
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const markConversationRead = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/inbox/conversations/${req.params.id}/mark-read`, {
      method: 'PUT',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const resolveConversation = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/inbox/conversations/${req.params.id}/resolve`, {
      method: 'PUT',
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};

export const assignConversation = async (req, res) => {
  try {
    const cfg = await getActiveClientConfig(req.user._id);
    const data = await clientRequest(cfg, `/api/inbox/conversations/${req.params.id}/assign`, {
      method: 'PATCH',
      body: { assignedAgent: req.body.assignedAgent || '' },
    });
    return res.status(200).json(data);
  } catch (err) {
    return sendErr(res, err);
  }
};
