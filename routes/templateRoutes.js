import express from 'express';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import {
  getTemplates,
  getTemplateByKey,
  createTemplate,
  updateTemplate,
  setDefaultTemplate,
  deleteTemplate,
} from '../controllers/templateController.js';
import { protect, adminOrSuperAdminOnly } from '../middleware/authMiddleware.js';

const router = express.Router();

// Optional auth helper so public/client see active templates while admins can request all
const optionalAuth = async (req, res, next) => {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      const token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'fallback_secret');
      req.user = await User.findById(decoded.id).select('-password');
    } catch {
      req.user = null;
    }
  }
  next();
};

// Public / Client read endpoints
router.get('/', optionalAuth, getTemplates);
router.get('/:key', getTemplateByKey);

// Admin & SuperAdmin Template Management routes
router.post('/', protect, adminOrSuperAdminOnly, createTemplate);
router.put('/:id', protect, adminOrSuperAdminOnly, updateTemplate);
router.put('/:id/set-default', protect, adminOrSuperAdminOnly, setDefaultTemplate);
router.delete('/:id', protect, adminOrSuperAdminOnly, deleteTemplate);

export default router;
