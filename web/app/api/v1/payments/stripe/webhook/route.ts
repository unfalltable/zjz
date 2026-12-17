import { errorResponse, json, HttpError } from "@backend/http/json";
import { readStripeEvent } from "@backend/services/stripe-live";
import { stripeOwner, stripePaymentEvent } from "@backend/services/stripe-order-payment";

export async function POST(request: Request) {
  try {
    const event = await readStripeEvent(request);
    if (event) await stripePaymentEvent(stripeOwner(), event.reference, event.sessionId);
    return json({ ok: true });
  } catch (error) {
    // Any reconciliation conflict is transient. Stripe can safely retry.
    return errorResponse(error instanceof HttpError && error.status === 409
      ? new HttpError(503, error.message) : error);
  }
}
