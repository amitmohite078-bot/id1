import type { FastifyInstance } from 'fastify';
import type { CustomerService } from './customer.service.js';

export function registerPaymentWebhookRoutes(app: FastifyInstance, customerService: CustomerService) {
  app.register(async function webhookScope(scoped) {
    scoped.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
      done(null, body as string);
    });

    scoped.post(
      '/api/v1/webhooks/razorpay',
      {
        schema: {
          tags: ['Webhooks'],
          summary: 'Receive signed Razorpay QR/payment webhooks to confirm bookings idempotently',
        },
      },
      async (request, reply) => {
        const rawBody = typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? {});
        const sigHeader = request.headers['x-razorpay-signature'];
        const signature = Array.isArray(sigHeader) ? sigHeader[0] ?? '' : sigHeader ?? '';

        const result = await customerService.handlePaymentWebhook(rawBody, signature);
        return reply.status(200).send({ data: result });
      },
    );
  });
}
