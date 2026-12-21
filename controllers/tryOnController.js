import mongoose from 'mongoose';
import User from '../models/User.js';
import CreditTransaction from '../models/CreditTransaction.js';
import SavedLook from '../models/SavedLook.js';
import { uploadToCloudinary } from '../config/cloudinary.js';
import { checkHumanPhoto } from '../utils/checkHumanPhoto.js';
import { runFitRoomTryOn } from '../utils/fitRoomTryOn.js';
import {
  isCashfreeConfigured,
  getCashfreeMode,
  createCashfreeOrder,
  fetchCashfreeOrderStatus,
} from '../utils/cashfreeClient.js';

export const CREDIT_PRICE_INR = 5;
export const JOINING_BONUS_CREDITS = 5;
export const ALLOWED_CREDIT_PACKS = [5, 10, 20, 50];

/**
 * Ensure existing users created before tryOnCredits was added
 * receive the 5-credit joining bonus once.
 */
export const ensureUserJoiningBonus = async (userId) => {
  const user = await User.findById(userId);
  if (!user) return null;

  if (typeof user.tryOnCredits !== 'number') {
    user.tryOnCredits = JOINING_BONUS_CREDITS;
    user.tryOnUsed = user.tryOnUsed || 0;
    user.joiningBonusClaimed = true;
    await user.save({ validateBeforeSave: false });

    await CreditTransaction.create({
      user: user._id,
      type: 'joining_bonus',
      creditsDelta: JOINING_BONUS_CREDITS,
      amountInr: 0,
      balanceAfter: user.tryOnCredits,
      note: '5 Free Virtual Try-On Joining Bonus Credits',
    });
  }

  return user;
};

// @desc    Get logged-in user's Try-On credit balance & recent history
// @route   GET /api/tryon/balance
// @access  Private
export const getTryOnBalance = async (req, res, next) => {
  try {
    const user = await ensureUserJoiningBonus(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const transactions = await CreditTransaction.find({ user: user._id })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    res.status(200).json({
      success: true,
      tryOnCredits: user.tryOnCredits,
      tryOnUsed: user.tryOnUsed || 0,
      creditPriceInr: CREDIT_PRICE_INR,
      allowedPacks: ALLOWED_CREDIT_PACKS,
      cashfreeConfigured: isCashfreeConfigured(),
      cashfreeEnv: getCashfreeMode(),
      transactions,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Validate human photo, run FitRoom AI Try-On & deduct 1 user credit on success
// @route   POST /api/tryon/generate
// @access  Private
export const generateTryOn = async (req, res, next) => {
  try {
    const user = await ensureUserJoiningBonus(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (user.tryOnCredits < 1) {
      return res.status(402).json({
        success: false,
        needsCredits: true,
        tryOnCredits: 0,
        creditPriceInr: CREDIT_PRICE_INR,
        message: 'Your free trial credits are over. Please add credits to continue.',
      });
    }

    const modelFile = req.files?.image?.[0] || req.file;
    if (!modelFile) {
      return res.status(400).json({
        success: false,
        message: 'Please upload your photo first.',
      });
    }

    // Resolve garment/cloth image from uploaded file OR remote URL
    let clothBuffer = req.files?.clothImage?.[0]?.buffer || null;
    let clothMimeType = req.files?.clothImage?.[0]?.mimetype || 'image/jpeg';
    const clothImageUrl = (req.body?.clothImageUrl || '').trim();

    if (!clothBuffer && clothImageUrl && /^https?:\/\//i.test(clothImageUrl)) {
      const clothRes = await fetch(clothImageUrl);
      if (!clothRes.ok) {
        return res.status(400).json({
          success: false,
          message: 'Could not load the selected outfit image. Please try another saree.',
        });
      }
      clothMimeType = clothRes.headers.get('content-type') || 'image/jpeg';
      clothBuffer = Buffer.from(await clothRes.arrayBuffer());
    }

    if (!clothBuffer) {
      return res.status(400).json({
        success: false,
        message: 'Selected saree/outfit image is missing.',
      });
    }

    // 1. Free Gemini Vision human-person check (saves FitRoom credits on animals/objects)
    const humanCheck = await checkHumanPhoto(modelFile.buffer, modelFile.mimetype);
    if (!humanCheck.isHuman) {
      return res.status(400).json({
        success: false,
        isHuman: false,
        tryOnCredits: user.tryOnCredits,
        message: 'Please upload a clear photo of a real person (animals or objects are not supported).',
        reason: humanCheck.reason,
      });
    }

    // 2. Call FitRoom Virtual Try-On v2 (1 FitRoom credit; only deduct user credit if it succeeds)
    const fitRoomResult = await runFitRoomTryOn({
      modelBuffer: modelFile.buffer,
      modelMimeType: modelFile.mimetype,
      clothBuffer,
      clothMimeType,
      clothType: req.body?.clothType || 'full_set',
    });

    // 3. Atomic credit deduction after FitRoom succeeds
    const updatedUser = await User.findOneAndUpdate(
      { _id: user._id, tryOnCredits: { $gte: 1 } },
      { $inc: { tryOnCredits: -1, tryOnUsed: 1 } },
      { new: true }
    );

    if (!updatedUser) {
      return res.status(402).json({
        success: false,
        needsCredits: true,
        tryOnCredits: 0,
        creditPriceInr: CREDIT_PRICE_INR,
        message: 'Insufficient try-on credits. Please add credits to continue.',
      });
    }

    const productName = req.body?.productName || 'Saree Virtual Trial';
    await CreditTransaction.create({
      user: updatedUser._id,
      type: 'tryon_used',
      creditsDelta: -1,
      amountInr: 0,
      balanceAfter: updatedUser.tryOnCredits,
      note: `Virtual Try-On: ${productName} (Task ${fitRoomResult.taskId})`,
    });

    // 4. Persist generated result permanently to Cloudinary (FitRoom URLs expire)
    let permanentResultUrl = fitRoomResult.resultUrl;
    try {
      const imgRes = await fetch(fitRoomResult.resultUrl);
      if (imgRes.ok) {
        const resultBuffer = Buffer.from(await imgRes.arrayBuffer());
        const uploaded = await uploadToCloudinary(resultBuffer, 'subh_lagan_tryon_looks');
        if (uploaded?.secure_url) {
          permanentResultUrl = uploaded.secure_url;
        }
      }
    } catch (cloudErr) {
      console.warn('Could not persist try-on look to Cloudinary, using direct URL:', cloudErr?.message);
    }

    const rawProductId = (req.body?.productId || '').trim();
    const validProductId = mongoose.Types.ObjectId.isValid(rawProductId) ? rawProductId : null;
    const savedLook = await SavedLook.create({
      user: updatedUser._id,
      product: validProductId,
      productName,
      productSlug: (req.body?.productSlug || '').trim(),
      fabric: (req.body?.fabric || 'Pure Silk').trim(),
      price: Number(req.body?.price) || 0,
      originalPrice: Number(req.body?.originalPrice) || Number(req.body?.price) || 0,
      productImage: clothImageUrl || '',
      resultImageUrl: permanentResultUrl,
      taskId: fitRoomResult.taskId || '',
      clothType: req.body?.clothType || 'full_set',
    });

    res.status(200).json({
      success: true,
      isHuman: true,
      resultImageUrl: permanentResultUrl,
      savedLook,
      taskId: fitRoomResult.taskId,
      tryOnCredits: updatedUser.tryOnCredits,
      tryOnUsed: updatedUser.tryOnUsed,
      validationModel: humanCheck.model,
      message: 'Virtual try-on generated and saved to Your Dresses!',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Free Test Mode credit top-up (simulates ₹5/credit prepaid purchase)
// @route   POST /api/tryon/topup-test
// @access  Private
export const topupTestCredits = async (req, res, next) => {
  try {
    const requestedCredits = Number(req.body?.credits);
    if (!Number.isInteger(requestedCredits) || requestedCredits < 1 || requestedCredits > 100) {
      return res.status(400).json({
        success: false,
        message: 'Please choose a valid credit pack between 1 and 100 credits.',
      });
    }

    await ensureUserJoiningBonus(req.user._id);

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { tryOnCredits: requestedCredits } },
      { new: true }
    );

    const amountInr = requestedCredits * CREDIT_PRICE_INR;

    await CreditTransaction.create({
      user: updatedUser._id,
      type: 'test_topup',
      creditsDelta: requestedCredits,
      amountInr,
      balanceAfter: updatedUser.tryOnCredits,
      note: `Test Mode Top-Up (+${requestedCredits} credits • ₹${amountInr} test pack)`,
    });

    res.status(200).json({
      success: true,
      tryOnCredits: updatedUser.tryOnCredits,
      tryOnUsed: updatedUser.tryOnUsed || 0,
      addedCredits: requestedCredits,
      amountInr,
      message: `+${requestedCredits} test credits added to your account!`,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get logged-in user's saved try-on looks ("Your Dresses" / "My Looks")
// @route   GET /api/tryon/looks
// @access  Private
export const getSavedLooks = async (req, res, next) => {
  try {
    const looks = await SavedLook.find({ user: req.user._id })
      .populate('product', 'name slug price discountPrice images fabric stock')
      .sort({ createdAt: -1 })
      .lean();

    const formatted = looks.map((look) => {
      const liveProduct = look.product;
      const livePrice = liveProduct
        ? liveProduct.discountPrice || liveProduct.price
        : look.price;
      const liveOriginalPrice = liveProduct
        ? liveProduct.price
        : look.originalPrice || look.price;

      return {
        ...look,
        productName: liveProduct?.name || look.productName,
        productSlug: liveProduct?.slug || look.productSlug,
        fabric: liveProduct?.fabric || look.fabric || 'Pure Silk',
        productImage: liveProduct?.images?.[0] || look.productImage,
        price: livePrice,
        originalPrice: liveOriginalPrice,
        productId: liveProduct?._id || look.product || null,
        inStock: liveProduct ? liveProduct.stock > 0 : true,
      };
    });

    res.status(200).json({
      success: true,
      count: formatted.length,
      looks: formatted,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete a saved try-on look belonging to the logged-in user
// @route   DELETE /api/tryon/looks/:id
// @access  Private
export const deleteSavedLook = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid look ID' });
    }
    const look = await SavedLook.findById(req.params.id);
    if (!look) {
      return res.status(404).json({ success: false, message: 'Saved look not found' });
    }
    if (look.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to delete this look' });
    }
    await look.deleteOne();
    res.status(200).json({
      success: true,
      message: 'Saved look removed',
      deletedId: req.params.id,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create a Cashfree Payment Gateway order (Sandbox/Live via .env) for Try-On credits
// @route   POST /api/tryon/cashfree/create-order
// @access  Private
export const createCashfreeCreditOrder = async (req, res, next) => {
  try {
    const requestedCredits = Number(req.body?.credits);
    if (!Number.isInteger(requestedCredits) || !ALLOWED_CREDIT_PACKS.includes(requestedCredits)) {
      return res.status(400).json({
        success: false,
        message: `Please select a valid credit pack (${ALLOWED_CREDIT_PACKS.join(', ')} credits).`,
      });
    }

    const user = await ensureUserJoiningBonus(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (!isCashfreeConfigured()) {
      return res.status(503).json({
        success: false,
        configured: false,
        message: 'Cashfree Sandbox keys are not set in backend/.env yet. Add CASHFREE_APP_ID & CASHFREE_SECRET_KEY to enable gateway payments.',
      });
    }

    const amountInr = requestedCredits * CREDIT_PRICE_INR;
    const orderId = `SLS_CR_${requestedCredits}_${Date.now()}_${String(user._id).slice(-5)}`;
    const clientBaseUrl = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/$/, '');
    const returnUrl = `${clientBaseUrl}/profile?tab=credits&cf_order_id={order_id}`;

    const cfOrder = await createCashfreeOrder({
      orderId,
      amountInr,
      customer: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
      returnUrl,
      note: `Try-On Pack: ${requestedCredits} Credits`,
    });

    res.status(201).json({
      success: true,
      configured: true,
      orderId: cfOrder.orderId,
      paymentSessionId: cfOrder.paymentSessionId,
      credits: requestedCredits,
      amountInr,
      mode: cfOrder.mode,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Verify Cashfree order status server-side & credit user atomically (idempotent)
// @route   POST /api/tryon/cashfree/verify
// @access  Private
export const verifyCashfreeCreditOrder = async (req, res, next) => {
  try {
    const orderId = String(req.body?.orderId || '').trim();
    if (!orderId || !/^SLS_CR_\d+_/.test(orderId)) {
      return res.status(400).json({ success: false, message: 'Invalid Cashfree order ID.' });
    }

    // Idempotency guard: if this Cashfree order was already credited, return immediately
    const existingTx = await CreditTransaction.findOne({ gatewayOrderId: orderId }).lean();
    if (existingTx) {
      const currentUser = await User.findById(req.user._id);
      return res.status(200).json({
        success: true,
        alreadyProcessed: true,
        tryOnCredits: currentUser?.tryOnCredits ?? existingTx.balanceAfter,
        addedCredits: existingTx.creditsDelta,
        amountInr: existingTx.amountInr,
        message: 'Credits already added for this payment.',
      });
    }

    const status = await fetchCashfreeOrderStatus(orderId);
    if (status.customerId && status.customerId !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Order does not belong to this account.' });
    }

    if (status.orderStatus !== 'PAID') {
      return res.status(400).json({
        success: false,
        orderStatus: status.orderStatus,
        message: `Payment not completed yet (Status: ${status.orderStatus}).`,
      });
    }

    // Derive credited count safely from server-verified order ID & paid amount
    const match = orderId.match(/^SLS_CR_(\d+)_/);
    const creditsCount = match ? Number(match[1]) : 0;
    const expectedAmount = creditsCount * CREDIT_PRICE_INR;
    if (!ALLOWED_CREDIT_PACKS.includes(creditsCount) || status.orderAmount < expectedAmount) {
      return res.status(400).json({
        success: false,
        message: 'Paid amount does not match the selected credit pack.',
      });
    }

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { tryOnCredits: creditsCount } },
      { new: true }
    );

    await CreditTransaction.create({
      user: updatedUser._id,
      type: status.mode === 'production' ? 'paid_topup' : 'test_topup',
      creditsDelta: creditsCount,
      amountInr: status.orderAmount,
      balanceAfter: updatedUser.tryOnCredits,
      gateway: `cashfree_${status.mode}`,
      gatewayOrderId: orderId,
      note: `Cashfree ${status.mode === 'production' ? 'Live' : 'Sandbox'} (+${creditsCount} credits • ₹${status.orderAmount})`,
    });

    res.status(200).json({
      success: true,
      paid: true,
      mode: status.mode,
      addedCredits: creditsCount,
      amountInr: status.orderAmount,
      tryOnCredits: updatedUser.tryOnCredits,
      message: `Payment verified! +${creditsCount} Try-On credits added.`,
    });
  } catch (error) {
    next(error);
  }
};
