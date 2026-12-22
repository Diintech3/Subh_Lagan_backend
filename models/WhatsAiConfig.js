import mongoose from 'mongoose';

const whatsAiConfigSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },
    storeSlug: {
      type: String,
      default: '',
      lowercase: true,
      trim: true,
      index: true,
    },
    storeName: {
      type: String,
      default: '',
      trim: true,
    },
    whatsAiClientId: {
      type: String,
      default: '',
      trim: true,
    },
    // Admin enables/disables WhatsApp Marketing access for this client
    isEnabled: {
      type: Boolean,
      default: false,
    },
    syncStatus: {
      type: String,
      enum: ['not_synced', 'pending', 'active'],
      default: 'not_synced',
    },
    // API Sharing Credentials (NEVER exposed to browser / client UI)
    apiSharingKey: {
      type: String,
      default: '',
      select: false,
    },
    accessToken: {
      type: String,
      default: '',
      select: false,
    },
    referenceKey: {
      type: String,
      default: '',
      select: false,
    },
    // Cached 12h JWT from POST /api/auth/api-sharing-login
    cachedJwt: {
      type: String,
      default: '',
      select: false,
    },
    jwtExpiresAt: {
      type: Date,
      default: null,
      select: false,
    },
    // Meta WhatsApp Connection Snapshot (safe to show in UI)
    whatsappPhoneNumberId: {
      type: String,
      default: '',
      trim: true,
    },
    whatsappWabaId: {
      type: String,
      default: '',
      trim: true,
    },
    // Stored strictly for Admin/SuperAdmin view & edit (NEVER returned to client panel)
    whatsappAccessToken: {
      type: String,
      default: '',
      select: false,
    },
    hasAccessToken: {
      type: Boolean,
      default: false,
    },
    // Set true when a client explicitly disconnects their own number so UI blocks silent fallback sending
    whatsappDisconnectedExplicitly: {
      type: Boolean,
      default: false,
    },
    lastSyncedAt: {
      type: Date,
      default: null,
    },
    lastStatusCheckAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

const WhatsAiConfig = mongoose.model('WhatsAiConfig', whatsAiConfigSchema);
export default WhatsAiConfig;
