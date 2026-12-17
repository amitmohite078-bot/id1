import crypto from 'node:crypto';
import Razorpay from 'razorpay';

export interface StandardOrderRequest {
  amount: number;
  currency?: string;
  receipt?: string;
}

export interface StandardOrderResponse {
  order_id: string;
  amount: number;
  currency: string;
}

function getRazorpayCredentials(): { keyId: string; keySecret: string } {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() ?? '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() ?? '';
  if (!keyId || !keySecret) {
    const authErr = new Error('Razorpay credentials are not configured.') as Error & { statusCode?: number };
    authErr.statusCode = 401;
    throw authErr;
  }
  return { keyId, keySecret };
}

export function isRazorpayAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { statusCode?: number; error?: { description?: string }; message?: string };
  if (e.statusCode === 401) return true;
  const msg = String(e.error?.description ?? e.message ?? '').toLowerCase();
  return msg.includes('authentication failed') || msg.includes('unauthorized');
}

export async function createStandardOrder(input: StandardOrderRequest): Promise<StandardOrderResponse> {
  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount < 100) {
    const validationErr = new Error('Minimum amount is 100 paise (INR 1.00).') as Error & { statusCode?: number };
    validationErr.statusCode = 400;
    throw validationErr;
  }

  const currency = String(input.currency || 'INR').trim().toUpperCase();
  if (currency.length !== 3) {
    const validationErr = new Error('Currency must be a valid 3-letter ISO code.') as Error & { statusCode?: number };
    validationErr.statusCode = 400;
    throw validationErr;
  }

  const { keyId, keySecret } = getRazorpayCredentials();
  const client = new Razorpay({ key_id: keyId, key_secret: keySecret });

  const order = (await client.orders.create({
    amount,
    currency,
    receipt: String(input.receipt || `rcpt_${Date.now()}`).slice(0, 40),
  })) as { id: string; amount: number; currency: string };

  return {
    order_id: order.id,
    amount: Number(order.amount),
    currency: String(order.currency || currency),
  };
}

export function verifyStandardSignature(input: {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
}): { valid: boolean; reason?: string; statusCode?: number } {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = input;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return {
      valid: false,
      statusCode: 400,
      reason: 'Missing required fields: razorpay_order_id, razorpay_payment_id, razorpay_signature.',
    };
  }

  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() ?? '';
  if (!keySecret) {
    return {
      valid: false,
      statusCode: 401,
      reason: 'Razorpay key secret is not configured on the server.',
    };
  }

  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');

  const bufA = Buffer.from(expected);
  const bufB = Buffer.from(razorpay_signature);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return {
      valid: false,
      statusCode: 400,
      reason: 'Payment signature verification failed.',
    };
  }

  return { valid: true };
}
