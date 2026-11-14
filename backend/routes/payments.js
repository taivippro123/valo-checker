import express from 'express';
import {
  applyPayhookTransaction,
  verifyPayhookSignature
} from '../services/vipBillingService.js';

const router = express.Router();

router.post('/payhook', express.raw({ type: 'application/json', limit: '64kb' }), async (req, res) => {
  const secret = process.env.PAYHOOK_WEBHOOK_SECRET;
  if (!secret) {
    console.error('[Payhook] PAYHOOK_WEBHOOK_SECRET is not configured.');
    return res.status(503).json({ message: 'Payment webhook is not configured.' });
  }

  if (!Buffer.isBuffer(req.body)) {
    return res.status(415).json({ message: 'Expected an application/json payload.' });
  }

  if (!verifyPayhookSignature(req.body, req.get('X-Payhook-Signature'), secret)) {
    console.warn('[Payhook] Rejected webhook with an invalid signature.');
    return res.status(401).json({ message: 'Invalid Payhook signature.' });
  }

  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch (error) {
    console.warn('[Payhook] Rejected malformed JSON payload:', error.message);
    return res.status(400).json({ message: 'Invalid JSON payload.' });
  }

  try {
    const result = await applyPayhookTransaction(payload);
    if (!result.matched) {
      console.info(`[Payhook] Transaction acknowledged without VIP activation: ${result.reason}`);
    }
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    if (error.code === 11000) {
      console.info('[Payhook] Duplicate transaction acknowledged.');
      return res.status(200).json({ success: true, duplicate: true });
    }
    console.error('[Payhook] Failed to process transaction:', error);
    return res.status(500).json({ message: 'Could not process payment transaction.' });
  }
});

export default router;
