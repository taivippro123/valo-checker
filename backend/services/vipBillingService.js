import crypto from 'crypto';
import axios from 'axios';
import VipOrder from '../models/VipOrder.js';
import User from '../models/User.js';

const VIP_PRICE_VND = 50000;
const PAYMENT_BANK_ACCOUNT = '0356882700';
const PAYMENT_BANK_CODE = 'cake';
const QR_ENDPOINT = 'https://rimmed-improvise-hatchery.ngrok-free.dev/api/qr/img';
const ORDER_CODE_PATTERN = /PAYHOOK(\d+)/i;
const createOrderCode = () => `PAYHOOK${Date.now()}${crypto.randomInt(100, 1000)}`;

const createQrUrl = (order) => {
  const url = new URL(QR_ENDPOINT);
  url.searchParams.set('acc', PAYMENT_BANK_ACCOUNT);
  url.searchParams.set('bank', PAYMENT_BANK_CODE);
  url.searchParams.set('amount', String(order.amountVND));
  url.searchParams.set('des', order.orderCode);
  url.searchParams.set('ngrok-skip-browser-warning', 'true');
  url.searchParams.set('v', '1');
  return url.toString();
};

export const serializeVipOrder = (order) => ({
  orderCode: order.orderCode,
  amountVND: VIP_PRICE_VND,
  bankAccount: PAYMENT_BANK_ACCOUNT,
  bankCode: PAYMENT_BANK_CODE,
  qrUrl: createQrUrl(order),
  status: order.status,
  createdAt: order.createdAt
});

export const createVipOrder = async (userId) => {
  const user = await User.findById(userId).select('isPremium');
  if (!user) {
    throw new Error('User not found.');
  }
  if (user.isPremium) {
    return null;
  }

  let order = await VipOrder.findOne({ userId, status: 'pending' });
  if (order) {
    if (!ORDER_CODE_PATTERN.test(order.orderCode)) {
      order.orderCode = createOrderCode();
    }
    if (order.amountVND !== VIP_PRICE_VND) {
      order.amountVND = VIP_PRICE_VND;
    }
    if (order.isModified()) {
      await order.save();
    }
  } else if (!order) {
    try {
      order = await VipOrder.create({
        userId,
        orderCode: createOrderCode(),
        amountVND: VIP_PRICE_VND
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      order = await VipOrder.findOne({ userId, status: 'pending' });
      if (!order) throw error;
    }
  }

  return serializeVipOrder(order);
};

export const getVipOrderStatus = async (userId, orderCode) => {
  const order = await VipOrder.findOne({ userId, orderCode: orderCode.toUpperCase() })
    .select('orderCode amountVND status createdAt');
  return order;
};

export const getVipOrderQrImage = async (userId, orderCode) => {
  const order = await VipOrder.findOne({ userId, orderCode: orderCode.toUpperCase() })
    .select('orderCode amountVND status');
  if (!order) return null;

  const response = await axios.get(createQrUrl(order), {
    headers: {
      Accept: 'image/*',
      'ngrok-skip-browser-warning': 'true'
    },
    responseType: 'arraybuffer',
    timeout: 15000
  });
  const contentType = response.headers['content-type'];
  if (typeof contentType !== 'string' || !contentType.startsWith('image/')) {
    throw new Error('QR provider returned a non-image response.');
  }

  return { data: response.data, contentType };
};

export const applyPayhookTransaction = async (payload) => {
  const transaction = payload?.transaction;
  const transactionId = transaction?.transactionId === undefined || transaction?.transactionId === null
    ? ''
    : String(transaction.transactionId).trim();
  const emailUid = transaction?.emailUid === undefined || transaction?.emailUid === null
    ? ''
    : String(transaction.emailUid).trim();
  const bank = typeof transaction?.bank === 'string'
    ? transaction.bank.trim().toUpperCase()
    : '';
  const amountVND = Number(transaction?.amountVND);
  const description = typeof transaction?.description === 'string'
    ? transaction.description
    : '';

  if (payload?.event !== 'transaction.detected' || (!transactionId && !emailUid) || bank !== 'CAKE' || !Number.isSafeInteger(amountVND) || amountVND < 1) {
    return { matched: false, reason: 'Unsupported or incomplete transaction payload.' };
  }

  const orderCode = description.match(ORDER_CODE_PATTERN)?.[0]?.toUpperCase();
  if (!orderCode) {
    return { matched: false, reason: 'Transaction description has no PAYHOOK order code.' };
  }
  const expectedOrderId = orderCode.slice('PAYHOOK'.length);
  if (payload.orderId !== undefined && String(payload.orderId).trim() !== expectedOrderId) {
    return { matched: false, reason: `Webhook orderId does not match ${orderCode}.` };
  }

  const order = await VipOrder.findOne({ orderCode });
  if (!order) {
    return { matched: false, reason: `No VIP order found for ${orderCode}.` };
  }
  if (amountVND !== VIP_PRICE_VND || amountVND !== order.amountVND) {
    return { matched: false, reason: `Amount does not match VIP order ${orderCode}.` };
  }
  if (order.status === 'paid' && (
    order.bank !== bank
    || (transactionId && order.transactionId && order.transactionId !== transactionId)
    || (emailUid && order.emailUid && order.emailUid !== emailUid)
  )) {
    return { matched: false, reason: `VIP order ${orderCode} was already paid by another transaction.` };
  }

  if (order.status === 'pending') {
    const paidOrder = await VipOrder.findOneAndUpdate(
      { _id: order._id, status: 'pending', amountVND },
      {
        $set: {
          status: 'paid',
          ...(transactionId ? { transactionId } : {}),
          ...(emailUid ? { emailUid } : {}),
          bank,
          paidAt: new Date()
        }
      },
      { new: true }
    );

    if (!paidOrder) {
      const currentOrder = await VipOrder.findById(order._id).select('status transactionId emailUid bank userId');
      if (
        currentOrder?.status !== 'paid'
        || currentOrder.bank !== bank
        || (transactionId && currentOrder.transactionId !== transactionId)
        || (emailUid && currentOrder.emailUid !== emailUid)
      ) {
        return { matched: false, reason: `VIP order ${orderCode} changed before payment could be applied.` };
      }
    }
  }

  const userUpdate = await User.updateOne(
    { _id: order.userId },
    { $set: { isPremium: true } }
  );
  if (userUpdate.matchedCount !== 1) {
    throw new Error(`Could not activate VIP for order ${orderCode}: user not found.`);
  }

  return { matched: true, orderCode };
};

export const verifyPayhookSignature = (rawBody, signature, secret) => {
  if (!rawBody || !signature || !secret || !/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
};
