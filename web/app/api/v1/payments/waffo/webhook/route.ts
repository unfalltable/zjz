import { errorResponse, HttpError } from "@backend/http/json";
import { stripeOwner, waffoPaymentEvent } from "@backend/services/stripe-order-payment";
import { handleWaffoNotification } from "@backend/services/waffo-live";

export async function POST(request: Request) {
  try {
    const ownerId = stripeOwner();
    return await handleWaffoNotification(request, (ref, id) => waffoPaymentEvent(ownerId, ref, id));
  } catch (error) {
    return errorResponse(error instanceof HttpError ? error : new HttpError(503, "Unable to confirm notification."));
  }
}
