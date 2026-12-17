'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@salonbridge/ui';
import { RazorpayCheckoutButton } from '@/components/razorpay-checkout-button';
import { apiFetch } from '@/lib/api';

interface ServiceItem {
  id: string;
  name: string;
  pricePaise: number;
  durationMinutes: number;
}

interface SalonDetail {
  salon: {
    id: string;
    slug: string;
    name: string;
    description: string;
    city: string;
    avgRating: string;
    reviewCount: number;
    amenities: string[];
  };
  services: ServiceItem[];
  reviews: Array<{ id: string; rating: number; comment: string; createdAt: string }>;
}

interface DynamicQrState {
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

interface PendingBookingInfo {
  id: string;
  bookingCode: string;
  totalAmountPaise: number;
  status: string;
}

export default function SalonDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const [data, setData] = useState<SalonDetail | null>(null);
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slots, setSlots] = useState<Array<{ startTime: string; startAt: string }>>([]);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [holdId, setHoldId] = useState<string | null>(null);
  const [holdExpiresAt, setHoldExpiresAt] = useState<string | null>(null);
  const [bookingSuccess, setBookingSuccess] = useState<string | null>(null);
  const [pendingBooking, setPendingBooking] = useState<PendingBookingInfo | null>(null);
  const [paymentQr, setPaymentQr] = useState<DynamicQrState | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<SalonDetail>(`/api/v1/public/salons/${slug}`).then(setData).catch(() => {});
  }, [slug]);

  useEffect(() => {
    if (!pendingBooking || !paymentQr) return;

    const updateTimer = () => {
      const rem = Math.max(0, paymentQr.closeBy - Math.floor(Date.now() / 1000));
      setSecondsLeft(rem);
    };
    updateTimer();
    const timerId = setInterval(updateTimer, 1000);

    const pollId = setInterval(async () => {
      try {
        const st = await apiFetch<{
          bookingId: string;
          bookingCode: string;
          bookingStatus: string;
          paymentStatus: string;
          amountPaise: number;
        }>(`/api/v1/customer/bookings/${pendingBooking.id}/payment-status`);

        if (st.bookingStatus === 'confirmed' || st.paymentStatus === 'captured') {
          setBookingSuccess(
            `Payment received & booking confirmed! Code: ${st.bookingCode} (Paid: ₹${(st.amountPaise / 100).toFixed(0)})`,
          );
          setPaymentQr(null);
          setPendingBooking(null);
        } else if (st.bookingStatus === 'cancelled' || st.bookingStatus === 'expired' || st.paymentStatus === 'refunded') {
          setError(
            st.paymentStatus === 'refunded'
              ? `Slot expired before confirmation; payment for ${st.bookingCode} was automatically refunded.`
              : `Payment QR for ${st.bookingCode} expired. Please select a slot again.`,
          );
          setPaymentQr(null);
          setPendingBooking(null);
        }
      } catch {
        // Ignore transient network poll error and retry next tick.
      }
    }, 3000);

    return () => {
      clearInterval(timerId);
      clearInterval(pollId);
    };
  }, [pendingBooking, paymentQr]);

  function toggleService(id: string) {
    setSelectedServices((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id],
    );
  }

  async function loadSlots() {
    if (!data || selectedServices.length === 0) return;
    setError(null);
    try {
      const qs = new URLSearchParams({ date, serviceIds: selectedServices.join(',') });
      const res = await apiFetch<{ slots: Array<{ startTime: string; startAt: string }> }>(
        `/api/v1/public/salons/${slug}/availability?${qs.toString()}`,
      );
      setSlots(res.slots);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleLockSlot(slot: { startTime: string; startAt: string }) {
    if (!data) return;
    setError(null);
    setSelectedSlot(slot.startAt);
    try {
      const hold = await apiFetch<{ holdId: string; expiresAt: string }>(
        '/api/v1/customer/holds',
        {
          method: 'POST',
          body: JSON.stringify({
            salonId: data.salon.id,
            serviceIds: selectedServices,
            startAt: slot.startAt,
          }),
        },
      );
      setHoldId(hold.holdId);
      setHoldExpiresAt(hold.expiresAt);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleConfirmBooking(paymentMode: 'online' | 'pay_at_salon') {
    if (!data || !selectedSlot) return;
    setError(null);
    setBookingSuccess(null);
    try {
      const res = await apiFetch<{
        booking: { id: string; bookingCode: string; totalAmountPaise: number; status: string };
        paymentOrder: { providerOrderId: string; keyId: string } | null;
        paymentQr: DynamicQrState | null;
      }>('/api/v1/customer/bookings', {
        method: 'POST',
        body: JSON.stringify({
          holdId: holdId || undefined,
          salonId: data.salon.id,
          serviceIds: selectedServices,
          startAt: selectedSlot,
          paymentMode,
        }),
      });

      if (paymentMode === 'online' && res.paymentQr) {
        setPendingBooking(res.booking);
        setPaymentQr(res.paymentQr);
      } else {
        setPendingBooking(null);
        setPaymentQr(null);
        setBookingSuccess(
          `Booking confirmed! Code: ${res.booking.bookingCode} (Amount: ₹${(res.booking.totalAmountPaise / 100).toFixed(0)})`,
        );
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!data) {
    return <div className="p-8 text-center text-sm text-zinc-500">Loading salon details...</div>;
  }

  const totalPricePaise = data.services
    .filter((s) => selectedServices.includes(s.id))
    .reduce((acc, s) => acc + s.pricePaise, 0);

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
          <Link href="/search" className="text-sm font-medium text-zinc-600 hover:text-zinc-900">
            ← Back to Search
          </Link>
          <Link href="/bookings" className="text-sm font-medium text-zinc-700">
            My Bookings
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6">
        <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <div className="flex items-start justify-between">
            <div>
              <h1 className="text-2xl font-bold">{data.salon.name}</h1>
              <p className="mt-1 text-sm text-zinc-500">{data.salon.city}</p>
            </div>
            <span className="rounded-lg bg-zinc-100 px-3 py-1 text-sm font-semibold">
              ★ {data.salon.avgRating} ({data.salon.reviewCount} reviews)
            </span>
          </div>
          <p className="mt-3 text-sm text-zinc-600">{data.salon.description}</p>
        </div>

        {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {bookingSuccess && (
          <p className="rounded-lg bg-emerald-50 p-4 text-sm font-medium text-emerald-800">
            {bookingSuccess}
          </p>
        )}
        {paymentQr && pendingBooking && (
          <div className="rounded-2xl border-2 border-zinc-900 bg-white p-6 shadow-lg">
            <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-left">
              <div className="shrink-0 rounded-xl border border-zinc-200 bg-zinc-50 p-2">
                <img
                  src={paymentQr.qrImageUrl}
                  alt={`Payment QR for ${pendingBooking.bookingCode}`}
                  className="h-44 w-44 object-contain"
                />
              </div>
              <div className="space-y-2 text-sm">
                <span className="inline-block rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
                  Single-Use Dynamic Payment QR · Expires in {Math.floor(secondsLeft / 60)}:
                  {String(secondsLeft % 60).padStart(2, '0')}
                </span>
                <h3 className="text-lg font-bold text-zinc-900">
                  Scan to Pay ₹{(paymentQr.amountPaise / 100).toFixed(0)} for {pendingBooking.bookingCode}
                </h3>
                <p className="text-xs text-zinc-500">
                  QR ID: <span className="font-mono">{paymentQr.providerQrId}</span> · Checking confirmation
                  automatically every 3 seconds...
                </p>
                {paymentQr.qrPayloadString?.startsWith('upi://') && (
                  <a
                    href={paymentQr.qrPayloadString}
                    className="inline-block rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800"
                  >
                    Open in UPI App →
                  </a>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="grid gap-6 md:grid-cols-3">
          <div className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm md:col-span-2">
            <h2 className="font-semibold">1. Choose Services</h2>
            <div className="divide-y divide-zinc-100">
              {data.services.map((s) => {
                const checked = selectedServices.includes(s.id);
                return (
                  <label
                    key={s.id}
                    className="flex cursor-pointer items-center justify-between py-3 text-sm"
                  >
                    <div>
                      <span className="font-medium">{s.name}</span>
                      <p className="text-xs text-zinc-500">{s.durationMinutes} mins</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-semibold">₹{(s.pricePaise / 100).toFixed(0)}</span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleService(s.id)}
                      />
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
            <h2 className="font-semibold">2. Choose Slot & Book</h2>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 p-2 text-sm"
            />
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              onClick={loadSlots}
              disabled={selectedServices.length === 0}
            >
              Find Available Slots
            </Button>

            <div className="grid grid-cols-2 gap-2 pt-2">
              {slots.map((s) => (
                <button
                  key={s.startTime}
                  onClick={() => void handleLockSlot(s)}
                  className={`rounded border px-2 py-1.5 text-xs font-medium ${
                    selectedSlot === s.startAt
                      ? 'border-zinc-900 bg-zinc-900 text-white'
                      : 'border-zinc-200 hover:bg-zinc-50'
                  }`}
                >
                  {s.startTime}
                </button>
              ))}
            </div>

            {holdId && (
              <div className="rounded bg-amber-50 p-2 text-xs text-amber-800">
                Slot locked for 7 minutes! Complete checkout below.
              </div>
            )}

            <div className="border-t border-zinc-100 pt-3">
              <div className="flex justify-between text-sm font-semibold">
                <span>Total:</span>
                <span>₹{(totalPricePaise / 100).toFixed(0)}</span>
              </div>
              <div className="mt-3 flex flex-col gap-2">
                <RazorpayCheckoutButton
                  amountPaise={totalPricePaise}
                  merchantName={data.salon.name}
                  description={`Booking at ${data.salon.name}`}
                  disabled={!selectedSlot || totalPricePaise < 100}
                  label="Pay Online (Razorpay Checkout)"
                  prepareOrder={async () => {
                    setError(null);
                    setBookingSuccess(null);
                    const res = await apiFetch<{
                      booking: { id: string; bookingCode: string; totalAmountPaise: number; status: string };
                      paymentOrder: { providerOrderId: string; amountPaise?: number; currency?: string } | null;
                      paymentQr: DynamicQrState | null;
                    }>('/api/v1/customer/bookings', {
                      method: 'POST',
                      body: JSON.stringify({
                        holdId: holdId || undefined,
                        salonId: data.salon.id,
                        serviceIds: selectedServices,
                        startAt: selectedSlot,
                        paymentMode: 'online',
                      }),
                    });

                    if (res.paymentOrder?.providerOrderId && !res.paymentOrder.providerOrderId.startsWith('order_mock_')) {
                      setPendingBooking(res.booking);
                      return {
                        order_id: res.paymentOrder.providerOrderId,
                        amount: res.booking.totalAmountPaise,
                        currency: 'INR',
                      };
                    }

                    const fallbackOrderRes = await fetch('/api/create-order', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        amount: res.booking.totalAmountPaise,
                        currency: 'INR',
                        receipt: res.booking.bookingCode,
                      }),
                    });
                    const fallbackOrder = (await fallbackOrderRes.json()) as {
                      order_id?: string;
                      amount?: number;
                      currency?: string;
                      error?: string;
                    };
                    if (!fallbackOrderRes.ok || !fallbackOrder.order_id) {
                      throw new Error(fallbackOrder.error || 'Failed to create Razorpay order.');
                    }
                    setPendingBooking(res.booking);
                    return {
                      order_id: fallbackOrder.order_id,
                      amount: Number(fallbackOrder.amount ?? res.booking.totalAmountPaise),
                      currency: String(fallbackOrder.currency ?? 'INR'),
                    };
                  }}
                  onVerified={({ order_id, payment_id }) => {
                    setPaymentQr(null);
                    setPendingBooking(null);
                    setBookingSuccess(
                      `Payment verified & booking confirmed! Order: ${order_id} · Payment: ${payment_id}`,
                    );
                  }}
                  onError={(msg) => setError(msg)}
                />
                <Button
                  disabled={!selectedSlot}
                  variant="outline"
                  onClick={() => void handleConfirmBooking('online')}
                >
                  Pay via Dynamic UPI QR
                </Button>
                <Button
                  disabled={!selectedSlot}
                  variant="outline"
                  onClick={() => void handleConfirmBooking('pay_at_salon')}
                >
                  Pay at Salon
                </Button>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

