import Review from '../models/Review.js';
import Product from '../models/Product.js';

// @desc    Add review for a product
// @route   POST /api/reviews
// @access  Private
export const createReview = async (req, res, next) => {
  try {
    const { productId, rating, comment } = req.body;

    if (!productId || !rating || !comment) {
      return res.status(400).json({ success: false, message: 'Please provide product ID, rating, and comment' });
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    // Check if user already reviewed
    const alreadyReviewed = await Review.findOne({
      user: req.user._id,
      product: productId,
    });

    if (alreadyReviewed) {
      return res.status(400).json({ success: false, message: 'You have already reviewed this product' });
    }

    const review = await Review.create({
      user: req.user._id,
      product: productId,
      userName: req.user.name,
      rating: Number(rating),
      comment: comment.trim(),
    });

    // Update product ratings average and numReviews
    const reviews = await Review.find({ product: productId });
    const avgRating = reviews.reduce((acc, item) => item.rating + acc, 0) / reviews.length;

    product.ratings = Number(avgRating.toFixed(1));
    product.numReviews = reviews.length;
    await product.save();

    res.status(201).json({
      success: true,
      message: 'Thank you! Your review has been submitted.',
      review,
      productRating: product.ratings,
      numReviews: product.numReviews,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all reviews for a product
// @route   GET /api/reviews/product/:productId
// @access  Public
export const getProductReviews = async (req, res, next) => {
  try {
    const reviews = await Review.find({ product: req.params.productId })
      .sort({ createdAt: -1 })
      .populate('user', 'name profileImage');

    res.status(200).json({
      success: true,
      count: reviews.length,
      reviews,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all customer reviews for Admin Panel (with optional rating/search filter)
// @route   GET /api/reviews/admin/all
// @access  Private (Admin / Client / SuperAdmin)
export const getAllReviewsAdmin = async (req, res, next) => {
  try {
    const { rating, search } = req.query;
    const query = {};
    if (rating && rating !== 'all') {
      query.rating = Number(rating);
    }

    let reviews = await Review.find(query)
      .sort({ createdAt: -1 })
      .populate('user', 'name email profileImage')
      .populate('product', 'name slug images storeSlug ratings numReviews')
      .lean();

    // Scope reviews to client's own store products when logged in as store admin
    if (req.user && req.user.role === 'client' && req.user.storeName) {
      const userSlug = req.user.storeName
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '-')
        .replace(/-+/g, '-');
      const isFlagship = userSlug.includes('subh-lagan');
      reviews = reviews.filter((r) => {
        const pSlug = (r.product?.storeSlug || '').toLowerCase();
        if (isFlagship) {
          return !pSlug || pSlug.includes('subh-lagan');
        }
        return pSlug === userSlug;
      });
    }

    if (search && search.trim()) {
      const term = search.trim().toLowerCase();
      reviews = reviews.filter(
        (r) =>
          (r.userName || '').toLowerCase().includes(term) ||
          (r.comment || '').toLowerCase().includes(term) ||
          (r.product?.name || '').toLowerCase().includes(term)
      );
    }

    const avgRating =
      reviews.length > 0
        ? Number((reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / reviews.length).toFixed(1))
        : 0;

    res.status(200).json({
      success: true,
      count: reviews.length,
      avgRating,
      reviews,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete a review and recalculate product ratings
// @route   DELETE /api/reviews/admin/:id
// @access  Private (Admin / Client / SuperAdmin)
export const deleteReviewAdmin = async (req, res, next) => {
  try {
    const review = await Review.findById(req.params.id).populate('product', 'storeSlug');
    if (!review) {
      return res.status(404).json({ success: false, message: 'Review not found' });
    }

    // Store ownership guard for store admins
    if (req.user && req.user.role === 'client' && req.user.storeName) {
      const userSlug = req.user.storeName
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '-')
        .replace(/-+/g, '-');
      const isFlagship = userSlug.includes('subh-lagan');
      const pSlug = (review.product?.storeSlug || '').toLowerCase();
      const allowed = isFlagship ? !pSlug || pSlug.includes('subh-lagan') : pSlug === userSlug;
      if (!allowed) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only manage reviews for your own store products.',
        });
      }
    }

    const productId = review.product?._id || review.product;
    await Review.findByIdAndDelete(req.params.id);

    // Recalculate product rating average & count
    if (productId) {
      const remaining = await Review.find({ product: productId });
      const avg =
        remaining.length > 0
          ? Number((remaining.reduce((acc, r) => acc + r.rating, 0) / remaining.length).toFixed(1))
          : 0;
      await Product.findByIdAndUpdate(productId, {
        ratings: avg,
        numReviews: remaining.length,
      });
    }

    res.status(200).json({
      success: true,
      message: 'Review deleted and product rating updated.',
    });
  } catch (error) {
    next(error);
  }
};

