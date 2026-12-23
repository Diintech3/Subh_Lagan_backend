import crypto from 'crypto';
import User from '../models/User.js';
import PhoneOtp from '../models/PhoneOtp.js';
import generateToken from '../utils/generateToken.js';
import sendEmail from '../utils/sendEmail.js';
import {
  normalizeIndianPhone,
  isWhatsAppOtpEnabled,
  generateNumericOtp,
  hashOtpValue,
  hashTokenValue,
  timingSafeEqualHex,
  sendWhatsAppOtp,
} from '../utils/whatsappOtp.js';
import { syncCustomerToWhatsAi } from '../utils/whatsAiContactSync.js';

const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const VERIFY_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes to submit registration after verifying OTP
const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const HOUR_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_SENDS_PER_HOUR = 5;
const MAX_VERIFY_ATTEMPTS = 5;

const resolveStoreSlug = (req) =>
  String(req.body?.storeSlug || req.headers['x-store-slug'] || 'subh-lagan')
    .toLowerCase()
    .trim();

const formatUserResponse = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone || '',
  phoneVerified: Boolean(user.phoneVerified),
  profileImage: user.profileImage || '',
  role: user.role,
  storeName: user.storeName || '',
});

const needsPhoneVerifyFlag = (user) =>
  Boolean(user && user.role === 'customer' && (!normalizeIndianPhone(user.phone) || !user.phoneVerified));

/**
 * Shared rate-limited WhatsApp OTP issuer backed by PhoneOtp collection.
 */
const issuePhoneOtp = async ({ phone, purpose, userId = null }) => {
  if (!isWhatsAppOtpEnabled()) {
    const err = new Error('WhatsApp OTP service is currently unavailable. Please contact support.');
    err.statusCode = 503;
    throw err;
  }

  const now = Date.now();
  let record = await PhoneOtp.findOne({ phone, purpose });

  if (record) {
    const elapsedSinceLast = now - new Date(record.lastSentAt).getTime();
    if (elapsedSinceLast < RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((RESEND_COOLDOWN_MS - elapsedSinceLast) / 1000);
      const err = new Error(`Please wait ${waitSec}s before requesting another OTP.`);
      err.statusCode = 429;
      throw err;
    }

    const windowElapsed = now - new Date(record.windowStart).getTime();
    if (windowElapsed < HOUR_WINDOW_MS && record.sendCount >= MAX_SENDS_PER_HOUR) {
      const err = new Error('Too many OTP requests for this number. Please try again after an hour.');
      err.statusCode = 429;
      throw err;
    }

    if (windowElapsed >= HOUR_WINDOW_MS) {
      record.windowStart = new Date(now);
      record.sendCount = 0;
    }
  }

  const otp = generateNumericOtp();
  const otpHash = hashOtpValue(phone, purpose, otp);
  const expiresAt = new Date(now + OTP_TTL_MS);

  // Send OTP via WhatsApp Cloud API BEFORE committing cooldown / record
  await sendWhatsAppOtp({ phone, otp });

  if (!record) {
    record = await PhoneOtp.create({
      phone,
      purpose,
      userId,
      otpHash,
      attempts: 0,
      lastSentAt: new Date(now),
      sendCount: 1,
      windowStart: new Date(now),
      verified: false,
      verificationTokenHash: '',
      expiresAt,
    });
  } else {
    record.userId = userId;
    record.otpHash = otpHash;
    record.attempts = 0;
    record.lastSentAt = new Date(now);
    record.sendCount += 1;
    record.verified = false;
    record.verificationTokenHash = '';
    record.expiresAt = expiresAt;
    await record.save();
  }

  return { cooldownSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000) };
};

/**
 * Shared timing-safe OTP verification helper.
 */
const checkPhoneOtp = async ({ phone, purpose, otp, userId = null }) => {
  const cleanOtp = String(otp || '').replace(/\D/g, '').trim();
  if (cleanOtp.length !== 6) {
    const err = new Error('Please enter the 6-digit OTP sent to your WhatsApp.');
    err.statusCode = 400;
    throw err;
  }

  const record = await PhoneOtp.findOne({ phone, purpose });
  if (!record || new Date(record.expiresAt).getTime() <= Date.now()) {
    const err = new Error('OTP expired or not requested. Please request a new OTP.');
    err.statusCode = 400;
    throw err;
  }

  if (userId && record.userId && String(record.userId) !== String(userId)) {
    const err = new Error('OTP session does not match your account. Please resend OTP.');
    err.statusCode = 403;
    throw err;
  }

  if (record.attempts >= MAX_VERIFY_ATTEMPTS) {
    await PhoneOtp.deleteOne({ _id: record._id });
    const err = new Error('Too many incorrect attempts. Please request a new OTP.');
    err.statusCode = 429;
    throw err;
  }

  const expectedHash = hashOtpValue(phone, purpose, cleanOtp);
  if (!timingSafeEqualHex(record.otpHash, expectedHash)) {
    record.attempts += 1;
    await record.save();
    const remaining = Math.max(0, MAX_VERIFY_ATTEMPTS - record.attempts);
    const err = new Error(
      remaining > 0
        ? `Invalid OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
        : 'Invalid OTP. Maximum attempts reached, please request a new OTP.'
    );
    err.statusCode = 400;
    throw err;
  }

  return record;
};

// @desc    Public OTP configuration flag (no secrets exposed)
// @route   GET /api/auth/otp-config
// @access  Public
export const getOtpConfig = (req, res) => {
  return res.status(200).json({
    success: true,
    whatsappOtpEnabled: isWhatsAppOtpEnabled(),
  });
};

// @desc    Send WhatsApp OTP for new customer registration
// @route   POST /api/auth/send-register-otp
// @access  Public
export const sendRegisterOtp = async (req, res, next) => {
  try {
    const { phone, email } = req.body;
    const cleanPhone = normalizeIndianPhone(phone);
    if (!cleanPhone) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit Indian mobile number.' });
    }

    if (email) {
      const normalizedEmail = String(email).toLowerCase().trim();
      const emailExists = await User.findOne({ email: normalizedEmail });
      if (emailExists) {
        return res.status(400).json({ success: false, message: 'An account already exists with this email address.' });
      }
    }

    const phoneExists = await User.findOne({ phone: { $regex: `${cleanPhone}$` } });
    if (phoneExists) {
      return res.status(400).json({
        success: false,
        message: 'An account already exists with this mobile number. Please Sign In.',
      });
    }

    const result = await issuePhoneOtp({ phone: cleanPhone, purpose: 'register' });
    return res.status(200).json({
      success: true,
      message: `Verification OTP sent to WhatsApp (+91 ${cleanPhone}).`,
      phone: cleanPhone,
      cooldownSeconds: result.cooldownSeconds,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// @desc    Verify WhatsApp OTP for registration and issue single-use proof token
// @route   POST /api/auth/verify-register-otp
// @access  Public
export const verifyRegisterOtp = async (req, res, next) => {
  try {
    const cleanPhone = normalizeIndianPhone(req.body?.phone);
    if (!cleanPhone) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit mobile number.' });
    }

    const record = await checkPhoneOtp({
      phone: cleanPhone,
      purpose: 'register',
      otp: req.body?.otp,
    });

    const proofToken = crypto.randomBytes(24).toString('hex');
    record.verified = true;
    record.verificationTokenHash = hashTokenValue(proofToken);
    record.expiresAt = new Date(Date.now() + VERIFY_TOKEN_TTL_MS);
    await record.save();

    return res.status(200).json({
      success: true,
      message: 'Mobile number verified on WhatsApp!',
      phone: cleanPhone,
      verificationToken: proofToken,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// @desc    Register a new customer (requires verified WhatsApp OTP when enabled)
// @route   POST /api/auth/register
// @access  Public
export const register = async (req, res, next) => {
  try {
    const { name, email, phone, password, phoneVerificationToken } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide all required fields.' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const cleanPhone = normalizeIndianPhone(phone);
    if (!cleanPhone) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid 10-digit Indian mobile number.',
      });
    }

    if (String(password).length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.',
      });
    }

    const userExists = await User.findOne({ email: normalizedEmail });
    if (userExists) {
      return res.status(400).json({ success: false, message: 'User already exists with this email address.' });
    }

    const phoneExists = await User.findOne({ phone: { $regex: `${cleanPhone}$` } });
    if (phoneExists) {
      return res.status(400).json({
        success: false,
        message: 'An account already exists with this mobile number. Please Sign In.',
      });
    }

    let isPhoneVerified = false;
    if (isWhatsAppOtpEnabled()) {
      if (!phoneVerificationToken) {
        return res.status(400).json({
          success: false,
          requiresPhoneOtp: true,
          message: 'Please verify your mobile number via WhatsApp OTP first.',
        });
      }

      const otpRecord = await PhoneOtp.findOne({
        phone: cleanPhone,
        purpose: 'register',
        verified: true,
      });

      if (
        !otpRecord ||
        new Date(otpRecord.expiresAt).getTime() <= Date.now() ||
        !timingSafeEqualHex(otpRecord.verificationTokenHash, hashTokenValue(phoneVerificationToken))
      ) {
        return res.status(400).json({
          success: false,
          requiresPhoneOtp: true,
          message: 'Mobile verification expired or invalid. Please verify your WhatsApp OTP again.',
        });
      }

      await PhoneOtp.deleteOne({ _id: otpRecord._id });
      isPhoneVerified = true;
    }

    const user = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      phone: cleanPhone,
      phoneVerified: isPhoneVerified,
      phoneVerifiedAt: isPhoneVerified ? new Date() : null,
      password,
    });

    // Auto-sync new customer to store's Whats AI Contacts (non-blocking)
    syncCustomerToWhatsAi({
      storeSlug: resolveStoreSlug(req),
      name: user.name,
      phone: user.phone,
      email: user.email,
      source: 'register',
    });

    res.status(201).json({
      success: true,
      message: 'Account created successfully',
      user: formatUserResponse(user),
      token: generateToken(user._id),
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Send WhatsApp OTP to logged-in user (e.g. Google login mobile verification)
// @route   POST /api/auth/me/send-phone-otp
// @access  Private
export const sendMyPhoneOtp = async (req, res, next) => {
  try {
    const cleanPhone = normalizeIndianPhone(req.body?.phone);
    if (!cleanPhone) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit Indian mobile number.' });
    }

    const otherUser = await User.findOne({
      _id: { $ne: req.user._id },
      phone: { $regex: `${cleanPhone}$` },
    });
    if (otherUser) {
      return res.status(400).json({
        success: false,
        message: 'This mobile number is already linked to another account.',
      });
    }

    const result = await issuePhoneOtp({
      phone: cleanPhone,
      purpose: 'verify_phone',
      userId: req.user._id,
    });

    return res.status(200).json({
      success: true,
      message: `OTP sent to your WhatsApp (+91 ${cleanPhone}).`,
      phone: cleanPhone,
      cooldownSeconds: result.cooldownSeconds,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// @desc    Verify WhatsApp OTP and link verified mobile number to logged-in user
// @route   POST /api/auth/me/verify-phone
// @access  Private
export const verifyMyPhoneOtp = async (req, res, next) => {
  try {
    const cleanPhone = normalizeIndianPhone(req.body?.phone);
    if (!cleanPhone) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit Indian mobile number.' });
    }

    const otherUser = await User.findOne({
      _id: { $ne: req.user._id },
      phone: { $regex: `${cleanPhone}$` },
    });
    if (otherUser) {
      return res.status(400).json({
        success: false,
        message: 'This mobile number is already linked to another account.',
      });
    }

    const record = await checkPhoneOtp({
      phone: cleanPhone,
      purpose: 'verify_phone',
      otp: req.body?.otp,
      userId: req.user._id,
    });

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    user.phone = cleanPhone;
    user.phoneVerified = true;
    user.phoneVerifiedAt = new Date();
    await user.save({ validateBeforeSave: false });
    await PhoneOtp.deleteOne({ _id: record._id });

    // Auto-sync verified customer to store's Whats AI Contacts (non-blocking)
    if (user.role === 'customer') {
      syncCustomerToWhatsAi({
        storeSlug: resolveStoreSlug(req),
        name: user.name,
        phone: user.phone,
        email: user.email,
        source: 'google-verified',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Mobile number verified successfully!',
      user: formatUserResponse(user),
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// @desc    Send WhatsApp OTP to mobile number for OTP Login (no plaintext OTP leaked!)
// @route   POST /api/auth/send-mobile-otp
// @access  Public
export const sendMobileOTP = async (req, res, next) => {
  try {
    const cleanPhone = normalizeIndianPhone(req.body?.phone);
    if (!cleanPhone) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit Indian mobile number.' });
    }

    let user = await User.findOne({ phone: { $regex: `${cleanPhone}$` } });
    if (!user) {
      let candidateEmail = `customer${cleanPhone}@subhlagansarees.com`;
      const existingEmail = await User.findOne({ email: candidateEmail });
      if (existingEmail) {
        candidateEmail = `customer${cleanPhone}_${Date.now()}@subhlagansarees.com`;
      }

      user = await User.create({
        name: `Customer (${cleanPhone.slice(-4)})`,
        email: candidateEmail,
        phone: cleanPhone,
        phoneVerified: false,
        password: `Otp_${crypto.randomBytes(12).toString('hex')}!`,
        role: 'customer',
        accountStatus: 'active',
      });
    }

    if (user.accountStatus !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account is inactive or suspended.' });
    }

    const result = await issuePhoneOtp({
      phone: cleanPhone,
      purpose: 'login',
      userId: user._id,
    });

    res.status(200).json({
      success: true,
      message: `OTP sent to your WhatsApp (+91 ${cleanPhone}).`,
      phone: cleanPhone,
      cooldownSeconds: result.cooldownSeconds,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// @desc    Verify mobile OTP & authenticate user (timing-safe, NO testing bypass)
// @route   POST /api/auth/verify-mobile-otp
// @access  Public
export const verifyMobileOTP = async (req, res, next) => {
  try {
    const cleanPhone = normalizeIndianPhone(req.body?.phone);
    if (!cleanPhone || !req.body?.otp) {
      return res.status(400).json({ success: false, message: 'Please provide mobile number and 6-digit OTP.' });
    }

    const user = await User.findOne({ phone: { $regex: `${cleanPhone}$` } });
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found with this mobile number.' });
    }

    if (user.accountStatus !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account is inactive or suspended.' });
    }

    const record = await checkPhoneOtp({
      phone: cleanPhone,
      purpose: 'login',
      otp: req.body.otp,
      userId: user._id,
    });

    await PhoneOtp.deleteOne({ _id: record._id });

    user.phone = cleanPhone;
    user.phoneVerified = true;
    user.phoneVerifiedAt = new Date();
    await user.save({ validateBeforeSave: false });

    // Auto-sync verified customer to Whats AI Contacts (non-blocking)
    if (user.role === 'customer') {
      syncCustomerToWhatsAi({
        storeSlug: resolveStoreSlug(req),
        name: user.name,
        phone: user.phone,
        email: user.email,
        source: 'otp-login',
      });
    }

    res.status(200).json({
      success: true,
      message: `Welcome back, ${user.name}!`,
      user: formatUserResponse(user),
      token: generateToken(user._id),
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

// @desc    Authenticate user & get token
// @route   POST /api/auth/login
// @access  Public
export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email and password' });
    }

    const user = await User.findOne({ email: String(email).toLowerCase().trim() }).select('+password');

    if (!user || !(await user.matchPassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    if (user.accountStatus !== 'active') {
      return res.status(403).json({ success: false, message: 'Your account is inactive or suspended' });
    }

    res.status(200).json({
      success: true,
      message: 'Logged in successfully',
      user: formatUserResponse(user),
      token: generateToken(user._id),
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get currently logged in user
// @route   GET /api/auth/me
// @access  Private
export const getMe = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    res.status(200).json({
      success: true,
      user,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Send OTP for forgot password
// @route   POST /api/auth/forgot-password
// @access  Public
export const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ success: false, message: 'Please provide your email address' });
    }

    const user = await User.findOne({ email: String(email).toLowerCase().trim() });
    if (!user) {
      return res.status(404).json({ success: false, message: 'No account found with this email' });
    }

    const otp = generateNumericOtp();
    const otpExpires = new Date(Date.now() + 15 * 60 * 1000);

    user.resetPasswordOTP = otp;
    user.resetPasswordOTPExpires = otpExpires;
    await user.save({ validateBeforeSave: false });

    const emailSubject = 'Subh Lagan Sarees - Password Reset OTP';
    const emailHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #C6A15B; border-radius: 8px;">
        <h2 style="color: #681B2C; text-align: center;">Subh Lagan Sarees</h2>
        <p>Dear ${user.name},</p>
        <p>You requested a password reset. Use the 6-digit OTP below to verify your identity and reset your password:</p>
        <div style="background-color: #FFF8EF; padding: 15px; text-align: center; font-size: 24px; font-weight: bold; letter-spacing: 5px; color: #681B2C; border: 1px dashed #C6A15B; margin: 20px 0;">
          ${otp}
        </div>
        <p style="font-size: 13px; color: #666;">This OTP is valid for 15 minutes. If you did not request this, please ignore this email.</p>
        <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;">
        <p style="text-align: center; font-size: 12px; color: #999;">&copy; ${new Date().getFullYear()} Subh Lagan Sarees. All rights reserved.</p>
      </div>
    `;

    await sendEmail({
      to: user.email,
      subject: emailSubject,
      html: emailHtml,
      text: `Your Subh Lagan Sarees password reset OTP is ${otp}. Valid for 15 minutes.`,
    });

    res.status(200).json({
      success: true,
      message: 'OTP has been sent to your email address (valid for 15 mins)',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Verify OTP (password reset)
// @route   POST /api/auth/verify-otp
// @access  Public
export const verifyOTP = async (req, res, next) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ success: false, message: 'Please provide email and OTP' });
    }

    const user = await User.findOne({
      email: String(email).toLowerCase().trim(),
      resetPasswordOTP: String(otp).trim(),
      resetPasswordOTPExpires: { $gt: Date.now() },
    }).select('+resetPasswordOTP +resetPasswordOTPExpires');

    if (!user) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
    }

    res.status(200).json({
      success: true,
      message: 'OTP verified successfully. You can now reset your password.',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Reset password with OTP
// @route   POST /api/auth/reset-password
// @access  Public
export const resetPassword = async (req, res, next) => {
  try {
    const { email, otp, password } = req.body;
    if (!email || !otp || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email, OTP, and new password' });
    }

    const user = await User.findOne({
      email: String(email).toLowerCase().trim(),
      resetPasswordOTP: String(otp).trim(),
      resetPasswordOTPExpires: { $gt: Date.now() },
    }).select('+resetPasswordOTP +resetPasswordOTPExpires');

    if (!user) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
    }

    user.password = password;
    user.resetPasswordOTP = undefined;
    user.resetPasswordOTPExpires = undefined;
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Password has been successfully updated. You can now log in.',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Google OAuth Sign-In & Sign-Up (STRICTLY token-verified!)
// @route   POST /api/auth/google
// @access  Public
export const googleLogin = async (req, res, next) => {
  try {
    const { token, credential } = req.body;
    let googleUser = null;

    // 1. Verify Google ID Token / Credential directly with Google
    if (credential) {
      try {
        const verifyRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
        );
        if (verifyRes.ok) {
          const payload = await verifyRes.json();
          const expectedAud = process.env.GOOGLE_CLIENT_ID?.trim();
          if (payload.email && (!expectedAud || payload.aud === expectedAud)) {
            googleUser = {
              email: payload.email,
              name: payload.name || payload.given_name || 'Customer',
              picture: payload.picture,
              googleId: payload.sub,
            };
          }
        }
      } catch (err) {
        console.warn('Google ID token verification failed:', err.message);
      }
    }

    // 2. Verify Google OAuth Access Token directly with Google userinfo API
    if (!googleUser && token) {
      try {
        const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (userRes.ok) {
          const payload = await userRes.json();
          if (payload.email && payload.email_verified !== false) {
            googleUser = {
              email: payload.email,
              name: payload.name || `${payload.given_name || ''} ${payload.family_name || ''}`.trim() || 'Customer',
              picture: payload.picture,
              googleId: payload.sub,
            };
          }
        }
      } catch (err) {
        console.warn('Google Access Token verification failed:', err.message);
      }
    }

    if (!googleUser || !googleUser.email) {
      return res.status(401).json({
        success: false,
        message: 'Google authentication could not be verified. Please try again.',
      });
    }

    const email = googleUser.email.toLowerCase().trim();
    let user = await User.findOne({ email });

    if (!user) {
      const randomPassword = 'Ggl_' + crypto.randomBytes(12).toString('hex') + '!';
      user = await User.create({
        name: googleUser.name || 'Customer',
        email,
        phone: '',
        phoneVerified: false,
        password: randomPassword,
        profileImage: googleUser.picture || '',
        role: 'customer',
        accountStatus: 'active',
      });
    } else if (!user.profileImage && googleUser.picture) {
      user.profileImage = googleUser.picture;
      await user.save({ validateBeforeSave: false });
    }

    if (user.accountStatus !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Your account is inactive or suspended',
      });
    }

    res.status(200).json({
      success: true,
      message: `Welcome, ${user.name}! ✨`,
      user: formatUserResponse(user),
      needsPhoneVerification: needsPhoneVerifyFlag(user),
      token: generateToken(user._id),
    });
  } catch (error) {
    next(error);
  }
};
