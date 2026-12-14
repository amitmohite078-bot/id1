import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MockPaymentProvider, RazorpayRouteProvider } from '../../../lib/payment-provider.js';
import { CustomerService } from '../customer.service.js';
import type { DiscoveryRepository } from '../discovery.repository.js';
import type { BookingRepository } from '../booking.repository.js';
import type { SalonRepository } from '../../salon/salon.repository.js';

describe('Dynamic Per-Payment UPI QR & Webhook Lifecycle', () => {
  let mockBookingRepo: Partial<BookingRepository>;
  let mockSalonRepo: Partial<SalonRepository>;
  let paymentProvider: MockPaymentProvider;
  let customerService: CustomerService;

  beforeEach(() => {
    paymentProvider = new MockPaymentProvider();
    mockSalonRepo = {
      findSalonById: vi.fn().mockResolvedValue({
        id: 'salon-1',
        name: 'Glow Studio',
        status: 'approved',
        commissionRateBps: 1000,
        razorpayAccountId: null,
      }),
      findServicesByIds: vi.fn().mockResolvedValue([
        {
          id: 'svc-1',
          name: 'Haircut',
          pricePaise: 50000,
          durationMinutes: 45,
        },
      ]),
    };

    mockBookingRepo = {
      createBookingWithItems: vi.fn().mockResolvedValue({
        id: 'bk-1',
        bookingCode: 'SB-TEST1',
        customerId: 'cust-1',
        salonId: 'salon-1',
        status: 'pending_payment',
        paymentMode: 'online',
        totalAmountPaise: 50000,
        updatedAt: new Date('2026-12-14T06:00:00Z'),
      }),
      deleteSlotHold: vi.fn().mockResolvedValue(undefined),
      recordPayment: vi.fn().mockResolvedValue({ id: 'pay-1' }),
      getCustomerBookingById: vi.fn(),
      findPaymentByBookingId: vi.fn(),
      findPaymentByProviderRef: vi.fn(),
      confirmPaymentAndBooking: vi.fn(),
      markPaymentRefunded: vi.fn(),
    };

    customerService = new CustomerService(
      {} as DiscoveryRepository,
      mockBookingRepo as BookingRepository,
      mockSalonRepo as SalonRepository,
      paymentProvider,
    );
  });

  it('generates distinct single-use dynamic payment QR codes per booking', async () => {
    const closeBy = Math.floor(Date.now() / 1000) + 420;
    const qrA = await paymentProvider.createDynamicQr({
      amountPaise: 50000,
      currency: 'INR',
      bookingId: 'bk-a',
      bookingCode: 'SB-A1',
      salonName: 'Glow Studio',
      customerId: 'cust-1',
      closeByEpochSeconds: closeBy,
    });
    const qrB = await paymentProvider.createDynamicQr({
      amountPaise: 75000,
      currency: 'INR',
      bookingId: 'bk-b',
      bookingCode: 'SB-B2',
      salonName: 'Glow Studio',
      customerId: 'cust-1',
      closeByEpochSeconds: closeBy,
    });

    expect(qrA.providerQrId).not.toBe(qrB.providerQrId);
    expect(qrA.usage).toBe('single_use');
    expect(qrA.qrImageUrl).toMatch(/^data:image\/png;base64,/);
    expect(qrA.qrPayloadString).toContain('am=500.00');
    expect(qrA.qrPayloadString).toContain('tr=SB-A1');
    expect(qrB.qrPayloadString).toContain('am=750.00');
    expect(qrB.qrPayloadString).toContain('tr=SB-B2');
  });

  it('creates pending_payment booking and dynamic QR on online checkout', async () => {
    const res = await customerService.createBooking('cust-1', {
      salonId: '11111111-1111-4111-8111-111111111111',
      serviceIds: ['22222222-2222-4222-8222-222222222222'],
      startAt: '2026-12-15T10:00:00.000Z',
      paymentMode: 'online',
    });

    expect(res.booking.status).toBe('pending_payment');
    expect(res.paymentQr).not.toBeNull();
    expect(res.paymentQr?.providerQrId).toMatch(/^qr_mock_/);
    expect(res.paymentQr?.qrImageUrl).toMatch(/^data:image\/png;base64,/);
    expect(mockBookingRepo.recordPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'bk-1',
        providerOrderId: res.paymentQr?.providerQrId,
        amountPaise: 50000,
        status: 'created',
      }),
    );
  });

  it('verifies Razorpay HMAC-SHA256 webhook signatures strictly', () => {
    const provider = new RazorpayRouteProvider('rzp_test_1', 'sec_1', 'whsec_test');
    const body = JSON.stringify({ event: 'qr_code.credited' });
    const validSig = crypto.createHmac('sha256', 'whsec_test').update(body).digest('hex');

    expect(provider.verifyWebhookSignature(body, validSig)).toBe(true);
    expect(provider.verifyWebhookSignature(body + ' ', validSig)).toBe(false);
    expect(provider.verifyWebhookSignature(body, 'invalid_sig')).toBe(false);
  });

  it('rejects missing or invalid webhook signatures cleanly', async () => {
    await expect(customerService.handlePaymentWebhook('{"event":"qr_code.credited"}', '')).rejects.toThrow(
      'Invalid payment webhook signature',
    );
  });

  it('confirms booking idempotently on qr_code.credited webhook', async () => {
    (mockBookingRepo.findPaymentByProviderRef as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'pay-1',
      bookingId: 'bk-1',
      amountPaise: 50000,
    });
    (mockBookingRepo.confirmPaymentAndBooking as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        alreadyConfirmed: false,
        slotConflict: false,
        booking: { id: 'bk-1', status: 'confirmed' },
        payment: { id: 'pay-1', status: 'captured' },
      })
      .mockResolvedValueOnce({
        alreadyConfirmed: true,
        slotConflict: false,
        booking: { id: 'bk-1', status: 'confirmed' },
        payment: { id: 'pay-1', status: 'captured' },
      });

    const rawBody = JSON.stringify({
      event: 'qr_code.credited',
      payload: {
        qr_code: { entity: { id: 'qr_mock_123', notes: { bookingId: 'bk-1' } } },
        payment: { entity: { id: 'pay_rzp_999', amount: 50000 } },
      },
    });

    const first = await customerService.handlePaymentWebhook(rawBody, 'mock_valid_signature');
    expect(first).toEqual({
      received: true,
      processed: true,
      alreadyConfirmed: false,
      bookingId: 'bk-1',
      bookingStatus: 'confirmed',
    });

    const duplicate = await customerService.handlePaymentWebhook(rawBody, 'mock_valid_signature');
    expect(duplicate.alreadyConfirmed).toBe(true);
  });

  it('auto-refunds late payment if slot conflicted after expiry', async () => {
    const refundSpy = vi.spyOn(paymentProvider, 'initiateRefund');
    (mockBookingRepo.findPaymentByProviderRef as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'pay-1',
      bookingId: 'bk-1',
      amountPaise: 50000,
    });
    (mockBookingRepo.confirmPaymentAndBooking as ReturnType<typeof vi.fn>).mockResolvedValue({
      alreadyConfirmed: false,
      slotConflict: true,
      booking: { id: 'bk-1', status: 'expired' },
      payment: { id: 'pay-1', status: 'created' },
    });

    const rawBody = JSON.stringify({
      event: 'qr_code.credited',
      payload: {
        qr_code: { entity: { id: 'qr_mock_123', notes: { bookingId: 'bk-1' } } },
        payment: { entity: { id: 'pay_rzp_late', amount: 50000 } },
      },
    });

    const res = await customerService.handlePaymentWebhook(rawBody, 'mock_valid_signature');
    expect(refundSpy).toHaveBeenCalledWith('pay_rzp_late', 50000);
    expect(mockBookingRepo.markPaymentRefunded).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      received: true,
      processed: true,
      refundedDueToConflict: true,
      bookingStatus: 'cancelled',
    });
  });

  it('returns live payment polling status for owning customer', async () => {
    (mockBookingRepo.getCustomerBookingById as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'bk-1',
      bookingCode: 'SB-TEST1',
      status: 'confirmed',
      paymentMode: 'online',
      totalAmountPaise: 50000,
      updatedAt: new Date('2026-12-14T06:05:00Z'),
    });
    (mockBookingRepo.findPaymentByBookingId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'pay-1',
      status: 'captured',
      providerOrderId: 'qr_mock_123',
    });

    const status = await customerService.getBookingPaymentStatus('cust-1', 'bk-1');
    expect(status).toMatchObject({
      bookingId: 'bk-1',
      bookingCode: 'SB-TEST1',
      bookingStatus: 'confirmed',
      paymentStatus: 'captured',
      amountPaise: 50000,
      providerQrId: 'qr_mock_123',
    });
  });
});
