import express from 'express';
import {
  getStoreBySlug,
  getStoreByDomain,
  getDefaultStore,
  getAllStores,
  getMyStore,
  createStore,
  updateStore,
  updateStoreTemplate,
  deleteStore,
} from '../controllers/storeController.js';
import { protect, superAdminOnly, adminOrSuperAdminOnly, adminOnly } from '../middleware/authMiddleware.js';

const router = express.Router();

// Public routes
router.get('/default', getDefaultStore);
router.get('/by-domain/:domain', getStoreByDomain);
router.get('/by-slug/:slug', getStoreBySlug);
router.get('/my-store', protect, adminOnly, getMyStore);
router.get('/', getAllStores);

// Protected management routes
router.post('/', protect, adminOrSuperAdminOnly, createStore);
router.put('/:id/template', protect, adminOrSuperAdminOnly, updateStoreTemplate);
router.put('/:id', protect, adminOnly, updateStore);
router.delete('/:id', protect, superAdminOnly, deleteStore);

export default router;

