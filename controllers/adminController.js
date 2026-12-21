import Order from '../models/Order.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import Category from '../models/Category.js';
import Contact from '../models/Contact.js';
import Newsletter from '../models/Newsletter.js';
import CreditTransaction from '../models/CreditTransaction.js';
import { ensureUserJoiningBonus } from './tryOnController.js';

// @desc    Get dashboard metrics & aggregated statistics (Admin)
// @route   GET /api/admin/stats
// @access  Private/Admin
export const getAdminStats = async (req, res, next) => {
  try {
    // Store isolation filters
    let orderFilter = {};
    let productFilter = {};
    let contactFilter = {};

    const subhLaganStoreFilter = {
      $or: [
        { storeSlug: 'subh-lagan' },
        { storeSlug: 'subh-lagan-sarees-flagship' },
        { storeSlug: 'subh-lagan-sarees' },
        { storeSlug: { $regex: /^subh-lagan/i } },
        { storeSlug: null },
        { storeSlug: { $exists: false } },
      ],
    };

    if (req.user && (req.user.role === 'client' || (req.user.role === 'admin' && req.user.storeName))) {
      const userStoreSlug = (req.user.storeName || '').toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-');
      if (!userStoreSlug || userStoreSlug === 'subh-lagan' || userStoreSlug.includes('subh-lagan')) {
        orderFilter.$or = subhLaganStoreFilter.$or;
        productFilter.$or = subhLaganStoreFilter.$or;
        contactFilter.$or = subhLaganStoreFilter.$or;
      } else {
        orderFilter.storeSlug = userStoreSlug;
        productFilter.storeSlug = userStoreSlug;
        contactFilter.storeSlug = userStoreSlug;
      }
    } else if (req.query.store && req.query.store !== 'all') {
      const storeSlug = req.query.store.toLowerCase().trim();
      if (storeSlug === 'subh-lagan' || storeSlug.includes('subh-lagan')) {
        orderFilter.$or = subhLaganStoreFilter.$or;
        productFilter.$or = subhLaganStoreFilter.$or;
        contactFilter.$or = subhLaganStoreFilter.$or;
      } else {
        orderFilter.storeSlug = storeSlug;
        productFilter.storeSlug = storeSlug;
        contactFilter.storeSlug = storeSlug;
      }
    } else {
      orderFilter.$or = subhLaganStoreFilter.$or;
      productFilter.$or = subhLaganStoreFilter.$or;
      contactFilter.$or = subhLaganStoreFilter.$or;
    }

    // 1. Order Counts & Revenue
    const totalOrders = await Order.countDocuments(orderFilter);
    const pendingOrders = await Order.countDocuments({
      ...orderFilter,
      orderStatus: { $in: ['Placed', 'Processing'] },
    });
    const shippedOrders = await Order.countDocuments({ ...orderFilter, orderStatus: 'Shipped' });
    const deliveredOrders = await Order.countDocuments({ ...orderFilter, orderStatus: 'Delivered' });
    const cancelledOrders = await Order.countDocuments({ ...orderFilter, orderStatus: 'Cancelled' });

    // Calculate revenue from non-cancelled orders
    const revenueAggregation = await Order.aggregate([
      { $match: { ...orderFilter, orderStatus: { $ne: 'Cancelled' } } },
      { $group: { _id: null, totalRevenue: { $sum: '$totalAmount' } } },
    ]);
    const totalRevenue = revenueAggregation.length > 0 ? revenueAggregation[0].totalRevenue : 0;

    // 2. Product Counts & Low Stock
    const totalProducts = await Product.countDocuments(productFilter);
    const lowStockCount = await Product.countDocuments({ ...productFilter, stock: { $lte: 5 } });
    const totalCategories = await Category.countDocuments({ status: 'active' });

    // 3. Customers & Leads
    const totalCustomers = await User.countDocuments({ role: 'customer' });
    const totalEnquiries = await Contact.countDocuments(contactFilter);
    const newEnquiries = await Contact.countDocuments({ ...contactFilter, status: 'new' });
    const totalSubscribers = await Newsletter.countDocuments();

    // 4. Recent 8 Orders
    const recentOrders = await Order.find(orderFilter)
      .populate('user', 'name email phone')
      .sort({ createdAt: -1 })
      .limit(8);

    // 5. Orders by Status Breakdown
    const ordersByStatus = {
      Placed: await Order.countDocuments({ ...orderFilter, orderStatus: 'Placed' }),
      Processing: await Order.countDocuments({ ...orderFilter, orderStatus: 'Processing' }),
      Shipped: shippedOrders,
      Delivered: deliveredOrders,
      Cancelled: cancelledOrders,
    };

    // 6. Low stock products alert list
    const lowStockAlerts = await Product.find({ ...productFilter, stock: { $lte: 5 } })
      .select('name sku stock price images')
      .limit(6);

    res.status(200).json({
      success: true,
      stats: {
        totalRevenue,
        totalOrders,
        pendingOrders,
        deliveredOrders,
        shippedOrders,
        cancelledOrders,
        totalProducts,
        lowStockCount,
        totalCategories,
        totalCustomers,
        totalEnquiries,
        newEnquiries,
        totalSubscribers,
        ordersByStatus,
        recentOrders,
        lowStockAlerts,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get users with their Virtual Try-On credits & recent credit transactions (Admin)
// @route   GET /api/admin/tryon-users
// @access  Private/Admin
export const getTryOnUsers = async (req, res, next) => {
  try {
    const search = (req.query.search || '').trim();
    const filter = {};
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
      ];
    }

    const users = await User.find(filter)
      .select('name email phone role accountStatus tryOnCredits tryOnUsed createdAt')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    const normalizedUsers = users.map((u) => ({
      ...u,
      tryOnCredits: typeof u.tryOnCredits === 'number' ? u.tryOnCredits : 5,
      tryOnUsed: typeof u.tryOnUsed === 'number' ? u.tryOnUsed : 0,
    }));

    const summary = normalizedUsers.reduce(
      (acc, u) => {
        acc.totalCreditsRemaining += u.tryOnCredits;
        acc.totalTrialsUsed += u.tryOnUsed;
        return acc;
      },
      { totalUsers: normalizedUsers.length, totalCreditsRemaining: 0, totalTrialsUsed: 0 }
    );

    const recentTransactions = await CreditTransaction.find()
      .populate('user', 'name email phone')
      .populate('addedBy', 'name email')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    res.status(200).json({
      success: true,
      summary,
      users: normalizedUsers,
      recentTransactions,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Manually add or adjust Virtual Try-On credits for a specific user (Admin)
// @route   POST /api/admin/tryon-users/:userId/credits
// @access  Private/Admin
export const adjustUserTryOnCredits = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const amount = Number(req.body?.amount);
    const note = (req.body?.note || '').trim();

    if (!Number.isInteger(amount) || amount === 0) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid non-zero whole number of credits.',
      });
    }

    const user = await ensureUserJoiningBonus(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const nextBalance = Math.max(0, (user.tryOnCredits || 0) + amount);
    const actualDelta = nextBalance - (user.tryOnCredits || 0);

    user.tryOnCredits = nextBalance;
    await user.save({ validateBeforeSave: false });

    const transaction = await CreditTransaction.create({
      user: user._id,
      type: actualDelta >= 0 ? 'admin_manual_add' : 'admin_manual_deduct',
      creditsDelta: actualDelta,
      amountInr: 0,
      balanceAfter: nextBalance,
      note:
        note ||
        (actualDelta >= 0
          ? `Admin added +${actualDelta} credits`
          : `Admin deducted ${actualDelta} credits`),
      addedBy: req.user._id,
    });

    res.status(200).json({
      success: true,
      message:
        actualDelta >= 0
          ? `Added +${actualDelta} credits to ${user.name}`
          : `Deducted ${Math.abs(actualDelta)} credits from ${user.name}`,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        tryOnCredits: user.tryOnCredits,
        tryOnUsed: user.tryOnUsed || 0,
      },
      transaction,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get real Virtual Try-On trial logs & summary from MongoDB (Admin)
// @route   GET /api/admin/tryon-trials
// @access  Private/Admin
export const getTryOnTrials = async (req, res, next) => {
  try {
    const search = (req.query.search || '').trim().toLowerCase();

    const allTrials = await CreditTransaction.find({ type: 'tryon_used' })
      .populate('user', 'name email phone tryOnCredits tryOnUsed')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const uniqueUserIds = new Set();
    let trialsToday = 0;

    const normalized = allTrials.map((tx) => {
      if (tx.user?._id) uniqueUserIds.add(String(tx.user._id));
      if (tx.createdAt && new Date(tx.createdAt) >= startOfToday) {
        trialsToday += 1;
      }
      const rawNote = tx.note || '';
      const cleaned = rawNote.replace(/^Virtual Try-On:\s*/i, '');
      const taskMatch = cleaned.match(/\(Task\s+([^)]+)\)/i);
      const sareeName = cleaned.replace(/\s*\(Task\s+[^)]+\)\s*$/i, '').trim() || 'Saree Virtual Trial';
      return {
        _id: tx._id,
        sareeName,
        taskId: taskMatch ? taskMatch[1] : '',
        customerName: tx.user?.name || 'Customer',
        customerEmail: tx.user?.email || '',
        customerPhone: tx.user?.phone || '',
        creditsDeducted: Math.abs(tx.creditsDelta || 1),
        balanceAfter: tx.balanceAfter,
        createdAt: tx.createdAt,
      };
    });

    const filtered = search
      ? normalized.filter(
          (t) =>
            t.sareeName.toLowerCase().includes(search) ||
            t.customerName.toLowerCase().includes(search) ||
            t.customerEmail.toLowerCase().includes(search) ||
            t.taskId.toLowerCase().includes(search)
        )
      : normalized;

    res.status(200).json({
      success: true,
      summary: {
        totalTrials: normalized.length,
        uniqueUsers: uniqueUserIds.size,
        trialsToday,
        totalCreditsUsed: normalized.reduce((sum, t) => sum + t.creditsDeducted, 0),
      },
      trials: filtered,
    });
  } catch (error) {
    next(error);
  }
};

