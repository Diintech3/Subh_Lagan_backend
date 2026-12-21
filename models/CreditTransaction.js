import mongoose from 'mongoose';

const creditTransactionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: [
        'joining_bonus',
        'tryon_used',
        'test_topup',
        'paid_topup',
        'admin_manual_add',
        'admin_manual_deduct',
        'refund',
      ],
      required: true,
    },
    creditsDelta: {
      type: Number,
      required: true,
    },
    amountInr: {
      type: Number,
      default: 0,
    },
    balanceAfter: {
      type: Number,
      required: true,
    },
    note: {
      type: String,
      default: '',
    },
    gateway: {
      type: String,
      default: '',
    },
    gatewayOrderId: {
      type: String,
      default: '',
      index: true,
    },
    addedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

const CreditTransaction = mongoose.model('CreditTransaction', creditTransactionSchema);
export default CreditTransaction;
