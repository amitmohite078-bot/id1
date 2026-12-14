import crypto from 'node:crypto';
import QRCode from 'qrcode';
import type { AppEnv } from '../config/env.js';

export interface CreateOrderInput {
  amountPaise: number;
  currency: string;
  receipt: string;
  salonLinkedAccountId?: string | null;
  salonTransferAmountPaise?: number;
}

export interface PaymentOrderResult {
  provider: string;
  providerOrderId: string;
  amountPaise: number;
  currency: string;
  keyId: string;
}

export interface CreateDynamicQrInput {
  amountPaise: number;
  currency: string;
  bookingId: string;
  bookingCode: string;
  salonName: string;
  customerId: string;
  closeByEpochSeconds: number;
  description?: string;
}

export interface DynamicQrResult {
  provider: string;
  providerQrId: string;
  qrImageUrl: string;
  qrPayloadString?: string;
  amountPaise: number;
  currency: string;
  closeBy: number;
  usage: 'single_use';
  status: string;
}

export interface PaymentProvider {
  createOrder(input: CreateOrderInput): Promise<PaymentOrderResult>;
  createDynamicQr(input: CreateDynamicQrInput): Promise<DynamicQrResult>;
  closeDynamicQr?(providerQrId: string): Promise<void>;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
  initiateRefund(providerPaymentId: string, amountPaise: number): Promise<{ providerRefundId: string }>;
}

export class RazorpayRouteProvider implements PaymentProvider {
  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly webhookSecret: string,
  ) {}

  async createOrder(input: CreateOrderInput): Promise<PaymentOrderResult> {
    const payload: Record<string, unknown> = {
      amount: input.amountPaise,
      currency: input.currency,
      receipt: input.receipt,
    };

    // Automated marketplace split via Razorpay Route when salon KYC account is linked
    if (input.salonLinkedAccountId && input.salonTransferAmountPaise && input.salonTransferAmountPaise > 0) {
      payload.transfers = [
        {
          account: input.salonLinkedAccountId,
          amount: input.salonTransferAmountPaise,
          currency: input.currency,
          on_hold: 0,
        },
      ];
    }

    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Razorpay order creation failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as { id: string; amount: number; currency: string };
    return {
      provider: 'razorpay',
      providerOrderId: data.id,
      amountPaise: data.amount,
      currency: data.currency,
      keyId: this.keyId,
    };
  }

  async createDynamicQr(input: CreateDynamicQrInput): Promise<DynamicQrResult> {
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const payload = {
      type: 'upi_qr',
      name: input.salonName.slice(0, 80) || 'SalonBridge Checkout',
      usage: 'single_use' as const,
      fixed_amount: true,
      payment_amount: input.amountPaise,
      description: input.description ?? `Slot booking ${input.bookingCode}`,
      close_by: input.closeByEpochSeconds,
      notes: {
        bookingId: input.bookingId,
        bookingCode: input.bookingCode,
        customerId: input.customerId,
      },
    };

    const res = await fetch('https://api.razorpay.com/v1/qr_codes', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Razorpay QR creation failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as {
      id: string;
      image_url: string;
      payment_amount?: number;
      close_by?: number;
      status: string;
    };

    return {
      provider: 'razorpay',
      providerQrId: data.id,
      qrImageUrl: data.image_url,
      amountPaise: data.payment_amount ?? input.amountPaise,
      currency: input.currency,
      closeBy: data.close_by ?? input.closeByEpochSeconds,
      usage: 'single_use',
      status: data.status || 'active',
    };
  }

  async closeDynamicQr(providerQrId: string): Promise<void> {
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    await fetch(`https://api.razorpay.com/v1/qr_codes/${encodeURIComponent(providerQrId)}/close`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
    }).catch(() => {});
  }

  verifyWebhookSignature(rawBody: string, signature: string): boolean {
    const expected = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');
    const bufA = Buffer.from(expected);
    const bufB = Buffer.from(signature);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  async initiateRefund(
    providerPaymentId: string,
    amountPaise: number,
  ): Promise<{ providerRefundId: string }> {
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/payments/${providerPaymentId}/refund`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ amount: amountPaise }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Razorpay refund failed (${res.status}): ${text}`);
    }

    const data = (await res.json()) as { id: string };
    return { providerRefundId: data.id };
  }
}

export class MockPaymentProvider implements PaymentProvider {
  async createOrder(input: CreateOrderInput): Promise<PaymentOrderResult> {
    return {
      provider: 'mock_razorpay',
      providerOrderId: `order_mock_${crypto.randomBytes(6).toString('hex')}`,
      amountPaise: input.amountPaise,
      currency: input.currency,
      keyId: 'rzp_test_mock',
    };
  }

  async createDynamicQr(input: CreateDynamicQrInput): Promise<DynamicQrResult> {
    const providerQrId = `qr_mock_${crypto.randomBytes(6).toString('hex')}`;
    const amountRupees = (input.amountPaise / 100).toFixed(2);
    const qrPayloadString =
      `upi://pay?pa=salonbridge@mockupi` +
      `&pn=${encodeURIComponent(input.salonName)}` +
      `&am=${amountRupees}` +
      `&cu=${encodeURIComponent(input.currency)}` +
      `&tr=${encodeURIComponent(input.bookingCode)}` +
      `&tn=${encodeURIComponent(`Booking ${input.bookingCode} (${providerQrId})`)}`;

    const qrImageUrl = await QRCode.toDataURL(qrPayloadString, {
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'M',
    });

    return {
      provider: 'mock_razorpay',
      providerQrId,
      qrImageUrl,
      qrPayloadString,
      amountPaise: input.amountPaise,
      currency: input.currency,
      closeBy: input.closeByEpochSeconds,
      usage: 'single_use',
      status: 'active',
    };
  }

  verifyWebhookSignature(_rawBody: string, signature: string): boolean {
    return signature === 'mock_valid_signature' || signature.trim().length >= 8;
  }

  async initiateRefund(): Promise<{ providerRefundId: string }> {
    return { providerRefundId: `rfnd_mock_${crypto.randomBytes(6).toString('hex')}` };
  }
}

export function createPaymentProvider(env: AppEnv): PaymentProvider {
  if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
    return new RazorpayRouteProvider(
      env.RAZORPAY_KEY_ID,
      env.RAZORPAY_KEY_SECRET,
      env.RAZORPAY_WEBHOOK_SECRET ?? env.RAZORPAY_KEY_SECRET,
    );
  }
  return new MockPaymentProvider();
}

