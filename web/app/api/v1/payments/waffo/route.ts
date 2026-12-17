import { errorResponse, HttpError, json, readJson } from "@backend/http/json";
import { startStripeOrderPayment, stripeBuyerInput, waffoCheckoutAvailable, stripeOwner } from "@backend/services/stripe-order-payment";

export const dynamic = "force-dynamic";

export async function GET() {
  try { return json({ ok: true, available: await waffoCheckoutAvailable(stripeOwner()) }); }
  catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const parsed = stripeBuyerInput.safeParse(await readJson(request));
    if (!parsed.success) throw new HttpError(422, "Enter the order number and checkout email.");
    return json({ ok: true, ...await startStripeOrderPayment(stripeOwner(), parsed.data, "waffo") });
  } catch (error) { return errorResponse(error); }
}
