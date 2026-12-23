import WhatsAiConfig from '../models/WhatsAiConfig.js';
import { clientRequest, isAgencyEnvConfigured } from './whatsAiClient.js';

const FLAGSHIP_SLUGS = ['subh-lagan', 'subh-lagan-sarees', 'subh-lagan-sarees-flagship', 'default', ''];

const resolveWhatsAiConfigForStore = async (rawStoreSlug = '') => {
  const slug = String(rawStoreSlug || '').toLowerCase().trim();
  const candidates =
    !slug || FLAGSHIP_SLUGS.includes(slug) ? FLAGSHIP_SLUGS : [slug];

  const cfg = await WhatsAiConfig.findOne({
    storeSlug: { $in: candidates },
    isEnabled: true,
  }).select('+apiSharingKey +accessToken +referenceKey +cachedJwt +jwtExpiresAt');

  if (!cfg) return null;

  const hasCustom = Boolean(cfg.apiSharingKey && cfg.accessToken && cfg.referenceKey);
  const hasAgency =
    isAgencyEnvConfigured() && Boolean(cfg.whatsAiClientId && /^[0-9a-fA-F]{24}$/.test(cfg.whatsAiClientId));

  if (!hasCustom && !hasAgency) return null;
  return cfg;
};

const isPlaceholderName = (name = '') =>
  !name || /^customer\s*\(\d{4}\)$/i.test(String(name).trim()) || String(name).trim().toLowerCase() === 'customer';

const isPlaceholderEmail = (email = '') =>
  !email || /^customer\d+(@|_).*@subhlagansarees\.com$/i.test(String(email).trim());

/**
 * Fire-and-forget sync of customer contact details (name, phone, email)
 * into the store's Whats AI Contacts list.
 * NEVER throws or blocks caller requests.
 */
export const syncCustomerToWhatsAi = ({
  storeSlug = 'subh-lagan',
  name = '',
  phone = '',
  email = '',
  source = 'website',
} = {}) => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 10) return;

  const last10 = digits.slice(-10);
  const formattedPhone = digits.length === 10 ? `91${last10}` : digits;
  const cleanName = String(name || '').replace(/[\r\n]+/g, ' ').trim() || `Customer (${last10.slice(-4)})`;
  const cleanEmail = String(email || '').trim().toLowerCase();

  setImmediate(async () => {
    try {
      const cfg = await resolveWhatsAiConfigForStore(storeSlug);
      if (!cfg) return;

      try {
        await clientRequest(cfg, '/api/contacts', {
          method: 'POST',
          body: {
            name: cleanName,
            phone: formattedPhone,
            email: cleanEmail,
            tags: ['website', source].filter(Boolean),
          },
          timeoutMs: 15000,
        });
      } catch (createErr) {
        // Handle duplicate contact cleanly: update placeholder name/email if real details arrive
        const isDuplicate =
          createErr?.statusCode === 409 ||
          (createErr?.statusCode === 400 && /exist|duplicate|already/i.test(createErr?.message || ''));

        if (!isDuplicate) {
          console.warn(`[WhatsAI Sync] Contact sync skipped (${source}):`, createErr?.message);
          return;
        }

        try {
          const searchRes = await clientRequest(cfg, '/api/contacts', {
            method: 'GET',
            query: { search: last10, limit: 5, page: 1 },
            timeoutMs: 15000,
          });
          const list = searchRes?.data?.contacts || [];
          const existing = list.find((c) => String(c.phone || '').replace(/\D/g, '').endsWith(last10));
          if (!existing?._id) return;

          const patchBody = {};
          if (!isPlaceholderName(cleanName) && (isPlaceholderName(existing.name) || existing.name !== cleanName)) {
            patchBody.name = cleanName;
          }
          if (cleanEmail && !isPlaceholderEmail(cleanEmail) && (!existing.email || isPlaceholderEmail(existing.email))) {
            patchBody.email = cleanEmail;
          }
          if (Object.keys(patchBody).length > 0) {
            await clientRequest(cfg, `/api/contacts/${existing._id}`, {
              method: 'PATCH',
              body: patchBody,
              timeoutMs: 15000,
            });
          }
        } catch (patchErr) {
          console.warn(`[WhatsAI Sync] Existing contact patch skipped (${source}):`, patchErr?.message);
        }
      }
    } catch (err) {
      console.warn(`[WhatsAI Sync] Unexpected sync error (${source}):`, err?.message);
    }
  });
};
