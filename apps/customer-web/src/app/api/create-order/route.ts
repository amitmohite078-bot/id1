import { NextResponse } from 'next/server';
import { createStandardOrder, isRazorpayAuthError } from '@/lib/razorpay-server';

export async function POST(req: Request) {
  let body: { amount?: number; currency?: string; receipt?: string };
  try {
    body = (await req.json()) as { amount?: number; currency?: string; receipt?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  try {
    const order = await createStandardOrder({
      amount: Number(body?.amount),
      currency: body?.currency,
      receipt: body?.receipt,
    });
    return NextResponse.json(order, { status: 200 });
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 400) {
      return NextResponse.json({ error: (err as Error).message }, { status: 400 });
    }
    if (isRazorpayAuthError(err)) {
      return NextResponse.json(
        { error: 'Razorpay authentication failed. Check server credentials.' },
        { status: 401 },
      );
    }
    return NextResponse.json(
      { error: (err as Error).message || 'Failed to create Razorpay order.' },
      { status: 500 },
    );
  }
}
