import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { upload } from '../middleware/uploadMiddleware.js';
import {
  getTryOnBalance,
  generateTryOn,
  topupTestCredits,
  getSavedLooks,
  deleteSavedLook,
  createCashfreeCreditOrder,
  verifyCashfreeCreditOrder,
} from '../controllers/tryOnController.js';

const router = express.Router();

// All try-on & credit routes require user login
router.use(protect);

router.get('/balance', getTryOnBalance);
router.get('/looks', getSavedLooks);
router.delete('/looks/:id', deleteSavedLook);
router.post('/cashfree/create-order', createCashfreeCreditOrder);
router.post('/cashfree/verify', verifyCashfreeCreditOrder);
router.post(
  '/generate',
  upload.fields([
    { name: 'image', maxCount: 1 },
    { name: 'clothImage', maxCount: 1 },
  ]),
  generateTryOn
);
router.post('/topup-test', topupTestCredits);

export default router;
