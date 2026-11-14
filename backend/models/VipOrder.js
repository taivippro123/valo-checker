import mongoose from 'mongoose';

const vipOrderSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  orderCode: {
    type: String,
    required: true,
    unique: true,
    uppercase: true
  },
  amountVND: {
    type: Number,
    required: true,
    min: 1
  },
  status: {
    type: String,
    enum: ['pending', 'paid'],
    default: 'pending',
    index: true
  },
  transactionId: {
    type: String,
    default: undefined
  },
  emailUid: {
    type: String,
    default: undefined
  },
  bank: {
    type: String,
    default: undefined
  },
  paidAt: {
    type: Date,
    default: null
  }
}, {
  timestamps: true,
  collection: 'vip_orders'
});

vipOrderSchema.index(
  { userId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } }
);
vipOrderSchema.index(
  { bank: 1, transactionId: 1 },
  { unique: true, partialFilterExpression: { transactionId: { $type: 'string' } } }
);
vipOrderSchema.index(
  { bank: 1, emailUid: 1 },
  { unique: true, partialFilterExpression: { emailUid: { $type: 'string' } } }
);

const VipOrder = mongoose.model('VipOrder', vipOrderSchema);

export default VipOrder;
