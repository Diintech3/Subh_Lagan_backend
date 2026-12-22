import mongoose from 'mongoose';

const templateSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: [true, 'Please provide a unique template key'],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Please provide template name'],
      trim: true,
    },
    description: {
      type: String,
      default: '',
      trim: true,
    },
    storeType: {
      type: String,
      enum: ['saree', 'jewellery', 'hair', 'general'],
      default: 'saree',
      index: true,
    },
    previewImage: {
      type: String,
      default: '',
      trim: true,
    },
    demoUrl: {
      type: String,
      default: '',
      trim: true,
    },
    tags: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active',
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
    isAvailableForClients: {
      type: Boolean,
      default: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
    },
    version: {
      type: String,
      default: '1.0.0',
      trim: true,
    },
  },
  { timestamps: true }
);

export default mongoose.model('Template', templateSchema);
