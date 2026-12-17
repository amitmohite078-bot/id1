'use client';

import { useState } from 'react';
import { Button } from '@salonbridge/ui';

interface RazorpaySuccessResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayFailureResponse {
  error?: {
    code?: string;
    description?: string;
    reason?: string;
  };
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, handler: (res: RazorpayFailureResponse) => void) => void;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  theme?: { color?: string };
  modal?: {
    ondismiss?: () => void;
  };
  handler: (response: RazorpaySuccessResponse) => void | Promise<void>;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

export interface RazorpayCheckoutButtonProps {
  amountPaise: number;
  currency?: string;
  receipt?: string;
  merchantName?: string;
  description?: string;
  prefill?: { name?: string; email?: string; contact?: string };
  disabled?: boolean;
  label?: string;
  prepareOrder?: () => Promise<{ order_id: string; amount: number; currency: string }>;
  onVerified: (res: { order_id: string; payment_id: string }) => void;
  onError: (message: string) => void;
}

async function ensureRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (window.Razorpay) return true;

  await new Promise<void>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => resolve(), { once: true });
      setTimeout(resolve, 4000);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => resolve();
    document.body.appendChild(script);
  });

  return Boolean(window.Razorpay);
}

export function RazorpayCheckoutButton({
  amountPaise,
  currency = 'INR',
  receipt,
  merchantName = 'SalonBridge',
  description = 'Salon Service Payment',
  prefill,
  disabled,
  label = 'Pay with Razorpay',
  prepareOrder,
  onVerified,
  onError,
}: RazorpayCheckoutButtonProps) {
  const [busy, setBusy] = useState(false);

  async function handlePay() {
    if (amountPaise < 100) {
      onError('Minimum payable amount is ₹1.00 (100 paise).');
      return;
    }

    const publicKey = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? '';
    if (!publicKey) {
      onError('NEXT_PUBLIC_RAZORPAY_KEY_ID is not configured.');
      return;
    }

    setBusy(true);
    try {
      const sdkReady = await ensureRazorpayScript();
      if (!sdkReady || !window.Razorpay) {
        onError('Unable to load Razorpay Checkout script. Check your network connection.');
        setBusy(false);
        return;
      }

      let orderData: { order_id: string; amount: number; currency: string };
      if (prepareOrder) {
        orderData = await prepareOrder();
      } else {
        const orderRes = await fetch('/api/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: Math.round(amountPaise),
            currency,
            receipt: receipt || `rcpt_${Date.now()}`,
          }),
        });
        const parsed = (await orderRes.json()) as {
          order_id?: string;
          amount?: number;
          currency?: string;
          error?: string;
        };
        if (!orderRes.ok || !parsed.order_id) {
          throw new Error(parsed.error || `Order creation failed (${orderRes.status})`);
        }
        orderData = {
          order_id: parsed.order_id,
          amount: Number(parsed.amount ?? amountPaise),
          currency: String(parsed.currency ?? currency),
        };
      }

      const rzp = new window.Razorpay({
        key: publicKey,
        amount: orderData.amount,
        currency: orderData.currency,
        name: merchantName,
        description,
        order_id: orderData.order_id,
        prefill,
        theme: { color: '#18181b' },
        modal: {
          ondismiss: () => {
            setBusy(false);
            onError('Payment cancelled before completion.');
          },
        },
        handler: async (response) => {
          try {
            const verifyRes = await fetch('/api/verify-payment', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyData = (await verifyRes.json()) as {
              verified?: boolean;
              order_id?: string;
              payment_id?: string;
              error?: string;
            };
            if (!verifyRes.ok || !verifyData.verified) {
              throw new Error(verifyData.error || 'Payment signature verification failed.');
            }
            onVerified({
              order_id: verifyData.order_id ?? response.razorpay_order_id,
              payment_id: verifyData.payment_id ?? response.razorpay_payment_id,
            });
          } catch (verifyErr) {
            onError((verifyErr as Error).message);
          } finally {
            setBusy(false);
          }
        },
      });

      rzp.on('payment.failed', (failRes) => {
        setBusy(false);
        const desc = failRes?.error?.description || failRes?.error?.reason || 'Payment failed.';
        onError(`Payment failed: ${desc}`);
      });

      rzp.open();
    } catch (err) {
      setBusy(false);
      onError((err as Error).message);
    }
  }

  return (
    <Button disabled={disabled || busy} onClick={() => void handlePay()}>
      {busy ? 'Opening Razorpay...' : label}
    </Button>
  );
}
