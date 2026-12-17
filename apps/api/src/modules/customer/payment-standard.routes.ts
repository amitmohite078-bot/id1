import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppEnv } from '../../config/env.js';
import type { PaymentProvider } from '../../lib/payment-provider.js';
import type { BookingRepository } from './booking.repository.js';

const CreateStandardOrderSchema = z.object({
  amount: z.coerce.number().int(),
  currency: z.string().min(3).max(3).default('INR'),
  receipt: z.string().max(40).optional(),
});

const VerifyStandardPaymentSchema = z.object({
  razorpay_order_id: z.string().optional(),
  razorpay_payment_id: z.string().optional(),
  razorpay_signature: z.string().optional(),
});

function isRazorpayAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { statusCode?: number; error?: { code?: string; description?: string }; message?: string };
  if (e.statusCode === 401) return true;
  const msg = String(e.error?.description ?? e.message ?? '').toLowerCase();
  return msg.includes('authentication failed') || msg.includes('unauthorized') || msg.includes('(401)');
}

export function registerStandardPaymentRoutes(
  app: FastifyInstance,
  deps: {
    env: AppEnv;
    paymentProvider: PaymentProvider;
    bookingRepo?: BookingRepository;
  },
) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  server.post('/api/create-order', {
    schema: {
      tags: ['Payments'],
      summary: 'Create Razorpay order for Standard Web Checkout',
      body: CreateStandardOrderSchema,
    },
    handler: async (request, reply) => {
      const { amount, currency, receipt } = request.body;
      if (!Number.isInteger(amount) || amount < 100) {
        return reply.status(400).send({
          error: 'Amount must be an integer >= 100 paise (INR 1.00).',
        });
      }

      if (!deps.env.RAZORPAY_KEY_ID || !deps.env.RAZORPAY_KEY_SECRET) {
        return reply.status(401).send({
          error: 'Razorpay credentials are not configured on the server.',
        });
      }

      try {
        const order = await deps.paymentProvider.createOrder({
          amountPaise: amount,
          currency: currency.toUpperCase(),
          receipt: receipt || `rcpt_${Date.now()}`,
        });

        return reply.status(200).send({
          order_id: order.providerOrderId,
          amount: order.amountPaise,
          currency: order.currency,
        });
      } catch (err) {
        if (isRazorpayAuthError(err)) {
          return reply.status(401).send({
            error: 'Razorpay authentication failed. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
          });
        }
        app.log.error(err, 'Razorpay create-order error');
        return reply.status(500).send({
          error: 'Failed to create Razorpay order.',
        });
      }
    },
  });

  server.post('/api/verify-payment', {
    schema: {
      tags: ['Payments'],
      summary: 'Verify Razorpay Standard Checkout HMAC-SHA256 payment signature',
      body: VerifyStandardPaymentSchema,
    },
    handler: async (request, reply) => {
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = request.body;
      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return reply.status(400).send({
          verified: false,
          error: 'Missing required fields: razorpay_order_id, razorpay_payment_id, razorpay_signature.',
        });
      }

      const valid = deps.paymentProvider.verifyStandardPaymentSignature({
        orderId: razorpay_order_id,
        paymentId: razorpay_payment_id,
        signature: razorpay_signature,
      });

      if (!valid) {
        return reply.status(400).send({
          verified: false,
          error: 'Invalid payment signature.',
        });
      }

      if (deps.bookingRepo) {
        try {
          const payment = await deps.bookingRepo.findPaymentByProviderRef(razorpay_order_id);
          if (payment) {
            await deps.bookingRepo.confirmPaymentAndBooking({
              paymentId: payment.id,
              bookingId: payment.bookingId,
              providerPaymentId: razorpay_payment_id,
              rawPayload: { razorpay_order_id, razorpay_payment_id, source: 'standard_checkout' },
            });
          }
        } catch (err) {
          app.log.warn(err, 'Could not sync DB booking on verify-payment');
        }
      }

      return reply.status(200).send({
        verified: true,
        order_id: razorpay_order_id,
        payment_id: razorpay_payment_id,
      });
    },
  });
}
