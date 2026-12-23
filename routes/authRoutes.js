import express from 'express';
import {
  register,
  login,
  getOtpConfig,
  sendRegisterOtp,
  verifyRegisterOtp,
  sendMyPhoneOtp,
  verifyMyPhoneOtp,
  sendMobileOTP,
  verifyMobileOTP,
  getMe,
  forgotPassword,
  verifyOTP,
  resetPassword,
  googleLogin,
} from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/otp-config', getOtpConfig);
router.post('/send-register-otp', sendRegisterOtp);
router.post('/verify-register-otp', verifyRegisterOtp);
router.post('/register', register);
router.post('/login', login);
router.post('/google', googleLogin);
router.post('/send-mobile-otp', sendMobileOTP);
router.post('/verify-mobile-otp', verifyMobileOTP);
router.get('/me', protect, getMe);
router.post('/me/send-phone-otp', protect, sendMyPhoneOtp);
router.post('/me/verify-phone', protect, verifyMyPhoneOtp);
router.post('/forgot-password', forgotPassword);
router.post('/verify-otp', verifyOTP);
router.post('/reset-password', resetPassword);

export default router;

