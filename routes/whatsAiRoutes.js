import express from 'express';
import multer from 'multer';
import { protect, adminOnly, adminOrSuperAdminOnly } from '../middleware/authMiddleware.js';
import {
  adminListClients,
  adminSaveClientConfig,
  adminSyncClient,
  adminCheckClientStatus,
  adminConnectClientWhatsApp,
  adminDisconnectClientWhatsApp,
  adminGetClientTemplates,
  getMyStatus,
  listGroups,
  createGroup,
  deleteGroup,
  listContacts,
  createContact,
  updateContact,
  deleteContact,
  importContactsCsv,
  syncOrdersToGroup,
  listTemplates,
  uploadTemplateMedia,
  createTemplate,
  updateTemplate,
  submitTemplateToAdmin,
  deleteTemplate,
  listCampaigns,
  getCampaignDetail,
  createCampaign,
  updateCampaign,
  sendCampaign,
  deleteCampaign,
  listConversations,
  getConversationMessages,
  replyConversation,
  sendTemplateDirect,
  markConversationRead,
  resolveConversation,
  assignConversation,
} from '../controllers/whatsAiController.js';

const router = express.Router();

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

// ================= ADMIN & SUPERADMIN SETUP ROUTES =================
router.get('/admin/clients', protect, adminOrSuperAdminOnly, adminListClients);
router.put('/admin/clients/:clientId/config', protect, adminOrSuperAdminOnly, adminSaveClientConfig);
router.post('/admin/clients/:clientId/sync', protect, adminOrSuperAdminOnly, adminSyncClient);
router.get('/admin/clients/:clientId/status', protect, adminOrSuperAdminOnly, adminCheckClientStatus);
router.post('/admin/clients/:clientId/whatsapp/connect', protect, adminOrSuperAdminOnly, adminConnectClientWhatsApp);
router.post('/admin/clients/:clientId/whatsapp/disconnect', protect, adminOrSuperAdminOnly, adminDisconnectClientWhatsApp);
router.get('/admin/clients/:clientId/templates', protect, adminOrSuperAdminOnly, adminGetClientTemplates);

// ================= CLIENT ROUTES (NO RAW KEYS EXPOSED) =================
router.get('/status', protect, adminOnly, getMyStatus);

// Contacts & Groups
router.get('/groups', protect, adminOnly, listGroups);
router.post('/groups', protect, adminOnly, createGroup);
router.delete('/groups/:id', protect, adminOnly, deleteGroup);

router.get('/contacts', protect, adminOnly, listContacts);
router.post('/contacts', protect, adminOnly, createContact);
router.post('/contacts/import', protect, adminOnly, csvUpload.single('file'), importContactsCsv);
router.post('/contacts/sync-orders', protect, adminOnly, syncOrdersToGroup);
router.patch('/contacts/:id', protect, adminOnly, updateContact);
router.delete('/contacts/:id', protect, adminOnly, deleteContact);

// Templates
router.get('/templates', protect, adminOnly, listTemplates);
router.post('/templates/upload-media', protect, adminOnly, mediaUpload.single('file'), uploadTemplateMedia);
router.post('/templates', protect, adminOnly, createTemplate);
router.patch('/templates/:id', protect, adminOnly, updateTemplate);
router.post('/templates/:id/submit-to-admin', protect, adminOnly, submitTemplateToAdmin);
router.delete('/templates/:id', protect, adminOnly, deleteTemplate);

// Campaigns
router.get('/campaigns', protect, adminOnly, listCampaigns);
router.get('/campaigns/:id', protect, adminOnly, getCampaignDetail);
router.post('/campaigns', protect, adminOnly, createCampaign);
router.patch('/campaigns/:id', protect, adminOnly, updateCampaign);
router.post('/campaigns/:id/send', protect, adminOnly, sendCampaign);
router.delete('/campaigns/:id', protect, adminOnly, deleteCampaign);

// Inbox & Direct Template Send
router.get('/inbox/conversations', protect, adminOnly, listConversations);
router.get('/inbox/conversations/:id/messages', protect, adminOnly, getConversationMessages);
router.post('/inbox/conversations/:id/reply', protect, adminOnly, replyConversation);
router.post('/inbox/send-template', protect, adminOnly, sendTemplateDirect);
router.put('/inbox/conversations/:id/mark-read', protect, adminOnly, markConversationRead);
router.put('/inbox/conversations/:id/resolve', protect, adminOnly, resolveConversation);
router.patch('/inbox/conversations/:id/assign', protect, adminOnly, assignConversation);

export default router;
