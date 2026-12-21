import express from 'express';
import {
  getAdminStats,
  getTryOnUsers,
  adjustUserTryOnCredits,
  getTryOnTrials,
} from '../controllers/adminController.js';
import { protect, adminOnly } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(protect, adminOnly);

router.get('/stats', getAdminStats);
router.get('/tryon-users', getTryOnUsers);
router.get('/tryon-trials', getTryOnTrials);
router.post('/tryon-users/:userId/credits', adjustUserTryOnCredits);

export default router;

