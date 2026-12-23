import User from '../models/User.js';
import { uploadToCloudinary } from '../config/cloudinary.js';
import { normalizeIndianPhone } from '../utils/whatsappOtp.js';
import { syncCustomerToWhatsAi } from '../utils/whatsAiContactSync.js';

// @desc    Get user profile
// @route   GET /api/users/profile
// @access  Private
export const getUserProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.status(200).json({ success: true, user });
  } catch (error) {
    next(error);
  }
};

// @desc    Update user profile
// @route   PUT /api/users/profile
// @access  Private
export const updateUserProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.name = req.body.name || user.name;
    if (req.body.phone !== undefined) {
      const prevClean = normalizeIndianPhone(user.phone);
      const nextClean = normalizeIndianPhone(req.body.phone);
      if (req.body.phone && !nextClean) {
        return res.status(400).json({ success: false, message: 'Please provide a valid 10-digit Indian mobile number.' });
      }
      if (nextClean !== prevClean) {
        user.phone = nextClean;
        user.phoneVerified = false;
        user.phoneVerifiedAt = null;
      }
    }

    // Handle profile image upload if provided
    if (req.file) {
      try {
        const uploadResult = await uploadToCloudinary(req.file.buffer, 'subh_lagan_sarees/profiles');
        user.profileImage = uploadResult.secure_url;
      } catch (uploadError) {
        console.error('Image upload warning:', uploadError.message);
      }
    } else if (req.body.profileImage) {
      user.profileImage = req.body.profileImage;
    }

    const updatedUser = await user.save();

    if (updatedUser.role === 'customer' && updatedUser.phone) {
      syncCustomerToWhatsAi({
        storeSlug: req.headers['x-store-slug'] || 'subh-lagan',
        name: updatedUser.name,
        phone: updatedUser.phone,
        email: updatedUser.email,
        source: 'profile',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      user: {
        _id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
        phone: updatedUser.phone,
        phoneVerified: Boolean(updatedUser.phoneVerified),
        profileImage: updatedUser.profileImage,
        addresses: updatedUser.addresses,
      },
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Change user password
// @route   PUT /api/users/change-password
// @access  Private
export const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Please provide current and new password' });
    }

    const user = await User.findById(req.user._id).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const isMatch = await user.matchPassword(currentPassword);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Incorrect current password' });
    }

    user.password = newPassword;
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Password changed successfully',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get user addresses
// @route   GET /api/users/addresses
// @access  Private
export const getAddresses = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    res.status(200).json({ success: true, addresses: user.addresses || [] });
  } catch (error) {
    next(error);
  }
};

// @desc    Add new address
// @route   POST /api/users/addresses
// @access  Private
export const addAddress = async (req, res, next) => {
  try {
    const { fullName, phone, houseNo, street, city, state, pincode, isDefault } = req.body;
    const user = await User.findById(req.user._id);

    if (isDefault) {
      user.addresses.forEach(addr => addr.isDefault = false);
    }

    user.addresses.push({
      fullName,
      phone,
      houseNo,
      street,
      city,
      state,
      pincode,
      isDefault: isDefault || user.addresses.length === 0,
    });

    await user.save();

    if (user.role === 'customer' && normalizeIndianPhone(phone)) {
      syncCustomerToWhatsAi({
        storeSlug: req.headers['x-store-slug'] || 'subh-lagan',
        name: fullName || user.name,
        phone,
        email: user.email,
        source: 'address',
      });
    }

    res.status(201).json({
      success: true,
      message: 'Address added successfully',
      addresses: user.addresses,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Set default address
// @route   PUT /api/users/addresses/:id/default
// @access  Private
export const setDefaultAddress = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    const target = user.addresses.find((addr) => addr._id.toString() === req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Address not found' });
    }
    user.addresses.forEach((addr) => {
      addr.isDefault = addr._id.toString() === req.params.id;
    });
    await user.save();
    res.status(200).json({
      success: true,
      message: 'Default address updated',
      addresses: user.addresses,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete address
// @route   DELETE /api/users/addresses/:id
// @access  Private
export const deleteAddress = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    const deletedWasDefault = user.addresses.some(
      (addr) => addr._id.toString() === req.params.id && addr.isDefault
    );
    user.addresses = user.addresses.filter((addr) => addr._id.toString() !== req.params.id);
    if (deletedWasDefault && user.addresses.length > 0) {
      user.addresses[0].isDefault = true;
    }
    await user.save();
    res.status(200).json({
      success: true,
      message: 'Address removed successfully',
      addresses: user.addresses,
    });
  } catch (error) {
    next(error);
  }
};

