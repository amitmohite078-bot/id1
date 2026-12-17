import crypto from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadEnv } from '../../../config/env.js';
import { RazorpayRouteProvider, verifyRazorpayStandardSignature } from '../../../lib/payment-provider.js';
import { registerStandardPaymentRoutes } from '../payment-standard.routes.js';
import type { PaymentProvider } from '../../../lib/payment-provider.js';
import type { BookingRepository } from '../booking.repository.js';

describe('Razorpay Standard Checkout Routes (/api/create-order & /api/verify-payment)', () => {
  const testSecret = 'sec_unit_test_123456';
  let app: ReturnType<typeof Fastify>;
  let mockProvider: PaymentProvider;
  let mockBookingRepo: Partial<BookingRepository>;

  beforeEach(() => {
    app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);

    mockProvider = {
      createOrder: vi.fn().mockResolvedValue({
        provider: 'razorpay',
        providerOrderId: 'order_std_12345',
        amountPaise: 50000,
        currency: 'INR',
        keyId: 'rzp_test_unit',
      }),
      createDynamicQr: vi.fn(),
      verifyStandardPaymentSignature: ({ orderId, paymentId, signature }) =>
        verifyRazorpayStandardSignature(orderId, paymentId, signature, testSecret),
      verifyWebhookSignature: vi.fn().mockReturnValue(true),
      initiateRefund: vi.fn(),
    };

    mockBookingRepo = {
      findPaymentByProviderRef: vi.fn().mockResolvedValue(null),
      confirmPaymentAndBooking: vi.fn(),
    };

    registerStandardPaymentRoutes(app, {
      env: loadEnv({
        RAZORPAY_KEY_ID: 'rzp_test_unit',
        RAZORPAY_KEY_SECRET: testSecret,
      }),
      paymentProvider: mockProvider,
      bookingRepo: mockBookingRepo as BookingRepository,
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it('rejects amount below 100 paise with HTTP 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/create-order',
      payload: { amount: 99, currency: 'INR', receipt: 'rcpt_small' },
    });
    expect(res.statusCode).toBe(400);
    expect(mockProvider.createOrder).not.toHaveBeenCalled();
  });

  it('creates a Razorpay order and returns { order_id, amount, currency }', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/create-order',
      payload: { amount: 50000, currency: 'inr', receipt: 'rcpt_ok' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      order_id: 'order_std_12345',
      amount: 50000,
      currency: 'INR',
    });
  });

  it('returns 401 when Razorpay auth fails', async () => {
    const authErr = Object.assign(new Error('Authentication failed'), { statusCode: 401 });
    (mockProvider.createOrder as ReturnType<typeof vi.fn>).mockRejectedValueOnce(authErr);

    const res = await app.inject({
      method: 'POST',
      url: '/api/create-order',
      payload: { amount: 15000, currency: 'INR' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns 500 on unexpected Razorpay API errors', async () => {
    (mockProvider.createOrder as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Gateway timeout'),
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/create-order',
      payload: { amount: 15000, currency: 'INR' },
    });
    expect(res.statusCode).toBe(500);
  });

  it('returns 400 when verification payload is missing required fields', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/verify-payment',
      payload: { razorpay_order_id: 'order_std_12345' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().verified).toBe(false);
  });

  it('returns 400 and does NOT mark as paid when HMAC-SHA256 signature mismatches', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/verify-payment',
      payload: {
        razorpay_order_id: 'order_std_12345',
        razorpay_payment_id: 'pay_abc123',
        razorpay_signature: 'tampered_signature_0000',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().verified).toBe(false);
    expect(mockBookingRepo.confirmPaymentAndBooking).not.toHaveBeenCalled();
  });

  it('verifies valid HMAC-SHA256 signature and confirms matching payment', async () => {
    const orderId = 'order_std_12345';
    const paymentId = 'pay_valid_987';
    const sig = crypto.createHmac('sha256', testSecret).update(`${orderId}|${paymentId}`).digest('hex');

    (mockBookingRepo.findPaymentByProviderRef as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: 'pay-row-1',
      bookingId: 'bk-row-1',
    });

    const provider = new RazorpayRouteProvider('rzp_test_unit', testSecret, testSecret);
    expect(
      provider.verifyStandardPaymentSignature({
        orderId,
        paymentId,
        signature: sig,
      }),
    ).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: '/api/verify-payment',
      payload: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: sig,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      verified: true,
      order_id: orderId,
      payment_id: paymentId,
    });
    expect(mockBookingRepo.confirmPaymentAndBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'pay-row-1',
        bookingId: 'bk-row-1',
        providerPaymentId: paymentId,
      }),
    );
  });
});
