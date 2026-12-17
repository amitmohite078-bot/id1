import { NextResponse } from 'next/server';
import { verifyStandardSignature } from '@/lib/razorpay-server';

export async function POST(req: Request) {
  let body: {
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
  };
  try {
    body = (await req.json()) as {
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    };
  } catch {
    return NextResponse.json({ verified: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const check = verifyStandardSignature(body);
  if (!check.valid) {
    return NextResponse.json(
      { verified: false, error: check.reason },
      { status: check.statusCode ?? 400 },
    );
  }

  // Forward verification to optional Fastify backend if configured so DB booking status syncs too.
  const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (apiUrl) {
    fetch(`${apiUrl}/api/verify-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        razorpay_order_id: body.razorpay_order_id,
        razorpay_payment_id: body.razorpay_payment_id,
        razorpay_signature: body.razorpay_signature,
      }),
    }).catch(() => {});
  }

  return NextResponse.json(
    {
      verified: true,
      order_id: body.razorpay_order_id,
      payment_id: body.razorpay_payment_id,
    },
    { status: 200 },
  );
}
