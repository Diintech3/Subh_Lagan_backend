import mongoose from 'mongoose';

const savedLookSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      default: null,
    },
    productName: {
      type: String,
      required: true,
      trim: true,
    },
    productSlug: {
      type: String,
      default: '',
      trim: true,
    },
    fabric: {
      type: String,
      default: 'Pure Silk',
      trim: true,
    },
    price: {
      type: Number,
      default: 0,
    },
    originalPrice: {
      type: Number,
      default: 0,
    },
    productImage: {
      type: String,
      default: '',
    },
    resultImageUrl: {
      type: String,
      required: true,
    },
    taskId: {
      type: String,
      default: '',
    },
    clothType: {
      type: String,
      default: 'full_set',
    },
  },
  {
    timestamps: true,
  }
);

const SavedLook = mongoose.model('SavedLook', savedLookSchema);
export default SavedLook;
