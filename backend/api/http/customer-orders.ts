import { env } from "cloudflare:workers";
import { listCustomerStorefrontOrders } from "@backend/db/storefront";
import { getPublicFulfillment } from "@backend/db/public-fulfillment";
import { refreshStripeBuyerPayment } from "@backend/services/stripe-order-payment";
import { resolveCustomerSession } from "./customer-account";
import { errorResponse, HttpError, json } from "./json";

export async function GET(request: Request) {
  try {
    const ownerId = (env as unknown as Record<string, string | undefined>).STORE_OWNER_ID?.trim();
    if (!ownerId) throw new HttpError(503, "Orders are temporarily unavailable.");
    const origin = (() => { try { return new URL(request.url).origin; } catch { return null; } })();
    const session = await resolveCustomerSession(request.headers.get("cookie"), { origin });
    if (!session) throw new HttpError(401, "Sign in to view your orders.");

    let orders = await listCustomerStorefrontOrders(ownerId, session.userId, 50);
    // Sync verified payment status on up to 3 most recent pending orders.
    const pendingToCheck = orders.filter((item) => item.paymentStatus === "pending" && item.customerEmail).slice(0, 3);
    let refreshed = false;
    for (const order of pendingToCheck) {
      const paid = await refreshStripeBuyerPayment(ownerId, {
        orderNumber: order.orderNumber,
        email: order.customerEmail.toLowerCase(),
      }).catch(() => false);
      if (paid) refreshed = true;
    }
    if (refreshed) {
      orders = await listCustomerStorefrontOrders(ownerId, session.userId, 50);
    }

    const enriched = await Promise.all(orders.map(async (order) => ({
      orderNumber: order.orderNumber,
      productName: order.productName,
      amountCents: order.amountCents,
      currency: order.currency,
      deliveryMethod: order.deliveryMethod,
      fulfillmentMode: order.fulfillmentMode,
      routeModes: order.routeModes,
      paymentStatus: order.paymentStatus,
      status: order.status,
      progress: order.progress,
      customerEmail: order.customerEmail,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      ...await getPublicFulfillment(ownerId, order.orderNumber),
    })));

    return json({ ok: true, orders: enriched });
  } catch (error) {
    return errorResponse(error);
  }
}
