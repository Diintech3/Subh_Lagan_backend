import express from 'express';
import {
  createReview,
  getProductReviews,
  getAllReviewsAdmin,
  deleteReviewAdmin,
} from '../controllers/reviewController.js';
import { protect, adminOnly } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/product/:productId', getProductReviews);
router.post('/', protect, createReview);

// Admin moderation routes
router.get('/admin/all', protect, adminOnly, getAllReviewsAdmin);
router.delete('/admin/:id', protect, adminOnly, deleteReviewAdmin);

export default router;

