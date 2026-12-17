'use client';

import { useState } from 'react';
import Link from 'next/link';
import { RazorpayCheckoutButton } from '@/components/razorpay-checkout-button';

export default function StandardCheckoutPage() {
  const [amountRupees, setAmountRupees] = useState('499');
  const [name, setName] = useState('Priya Sharma');
  const [email, setEmail] = useState('priya@example.com');
  const [phone, setPhone] = useState('9876543210');
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ order_id: string; payment_id: string; amountRupees: number } | null>(null);

  const parsedRupees = Number(amountRupees);
  const amountPaise = Number.isFinite(parsedRupees) ? Math.round(parsedRupees * 100) : 0;

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <Link href="/" className="text-lg font-bold tracking-tight">
            SalonBridge Checkout
          </Link>
          <Link href="/search" className="text-sm font-medium text-zinc-600 hover:text-zinc-900">
            Browse Salons →
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-lg px-4 py-10">
        <div className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
          <div>
            <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
              Razorpay Standard Web Checkout
            </span>
            <h1 className="mt-2 text-2xl font-bold tracking-tight">Instant Service Payment</h1>
            <p className="mt-1 text-xs text-zinc-500">
              Creates a server-side Razorpay order, opens the payment modal, and verifies the HMAC-SHA256 signature.
            </p>
          </div>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
          )}

          {receipt && (
            <div className="space-y-1 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <p className="font-bold">✓ Payment Verified & Confirmed</p>
              <p className="text-xs">Amount Paid: ₹{receipt.amountRupees.toFixed(2)}</p>
              <p className="font-mono text-xs">Order ID: {receipt.order_id}</p>
              <p className="font-mono text-xs">Payment ID: {receipt.payment_id}</p>
            </div>
          )}

          <div className="space-y-3 text-sm">
            <div>
              <label className="mb-1 block font-medium text-zinc-700">Amount (INR, min ₹1)</label>
              <input
                type="number"
                min="1"
                step="1"
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-zinc-700">Full Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-zinc-700">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-zinc-700">Phone</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2"
                />
              </div>
            </div>
          </div>

          <div className="pt-2">
            <RazorpayCheckoutButton
              amountPaise={amountPaise}
              merchantName="SalonBridge"
              description="Salon Booking Checkout"
              prefill={{ name, email, contact: phone }}
              label={`Pay ₹${(amountPaise / 100).toFixed(2)} with Razorpay`}
              onVerified={(res) => {
                setError(null);
                setReceipt({ ...res, amountRupees: amountPaise / 100 });
              }}
              onError={(msg) => {
                setReceipt(null);
                setError(msg);
              }}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
