import { env } from "cloudflare:workers";
import { z } from "zod";
import { getD1 } from "@backend/db/index";
import { cancelCustomerUnpaidOrder, createCustomerAfterSale } from "@backend/db/admin-commerce";
import { listCustomerStorefrontOrders } from "@backend/db/storefront";
import { getPublicFulfillment } from "@backend/db/public-fulfillment";
import { refreshStripeBuyerPayment } from "@backend/services/stripe-order-payment";
import { resolveCustomerSession } from "./customer-account";
import { errorResponse, HttpError, json, readJson } from "./json";

type CustomerOrderLineSummary = {
  sku: string; name: string; quantity: number; priceCents: number;
  shippedQuantity: number; claimableQuantity: number;
};

type CustomerAfterSaleSummary = {
  id: string; kind: "return" | "refund"; status: string; amountCents: number;
  providerRefundId: string | null; createdAt: string;
};

async function readCustomerOrderExtras(ownerId: string, orderNumber: string): Promise<{
  lines: CustomerOrderLineSummary[];
  afterSales: CustomerAfterSaleSummary[];
}> {
  const db = getD1();
  const order = await db.prepare("SELECT id, line_items_json AS lineItemsJson FROM orders WHERE owner_id=? AND order_number=?")
    .bind(ownerId, orderNumber).first<{ id: string; lineItemsJson: string | null }>();
  if (!order) return { lines: [], afterSales: [] };
  const [reservations, cases] = await Promise.all([
    db.prepare("SELECT sku, shipped FROM order_reservations WHERE owner_id=? AND order_id=?")
      .bind(ownerId, order.id).all<{ sku: string; shipped: number }>(),
    db.prepare(`SELECT id, kind, status, amount_cents AS amountCents, lines_json AS linesJson,
        provider_refund_id AS providerRefundId, created_at AS createdAt
      FROM after_sales WHERE owner_id=? AND order_id=? ORDER BY created_at DESC LIMIT 50`)
      .bind(ownerId, order.id).all<{
        id: string; kind: "return" | "refund"; status: string; amountCents: number;
        linesJson: string; providerRefundId: string | null; createdAt: string;
      }>(),
  ]);

  let parsedLines: Array<{ sku: string; name: string; quantity: number; priceCents: number }> = [];
  try {
    const raw = JSON.parse(order.lineItemsJson ?? "[]");
    if (Array.isArray(raw)) {
      parsedLines = raw.filter((item): item is { sku: string; name: string; quantity: number; priceCents: number } =>
        Boolean(item && typeof item.sku === "string" && typeof item.name === "string"
          && Number.isSafeInteger(item.quantity) && item.quantity > 0
          && Number.isSafeInteger(item.priceCents) && item.priceCents >= 0));
    }
  } catch { parsedLines = []; }

  const activeCases = cases.results.filter((item) => item.status !== "rejected");
  const claimedBySku = new Map<string, number>();
  for (const item of activeCases) {
    try {
      const entries = JSON.parse(item.linesJson);
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (entry && typeof entry.sku === "string" && Number.isSafeInteger(entry.quantity) && entry.quantity > 0) {
            claimedBySku.set(entry.sku, (claimedBySku.get(entry.sku) ?? 0) + entry.quantity);
          }
        }
      }
    } catch { /* ignore malformed lines */ }
  }

  const lines: CustomerOrderLineSummary[] = parsedLines.map((line) => {
    const shippedQuantity = reservations.results.find((r) => r.sku === line.sku)?.shipped ?? 0;
    const claimed = claimedBySku.get(line.sku) ?? 0;
    return {
      sku: line.sku,
      name: line.name,
      quantity: line.quantity,
      priceCents: line.priceCents,
      shippedQuantity,
      claimableQuantity: Math.max(0, shippedQuantity - claimed),
    };
  });

  const afterSales: CustomerAfterSaleSummary[] = cases.results.map(({ id, kind, status, amountCents, providerRefundId, createdAt }) => ({
    id, kind, status, amountCents, providerRefundId: providerRefundId ?? null, createdAt,
  }));

  return { lines, afterSales };
}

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

    const enriched = await Promise.all(orders.map(async (order) => {
      const [fulfillment, extras] = await Promise.all([
        getPublicFulfillment(ownerId, order.orderNumber),
        readCustomerOrderExtras(ownerId, order.orderNumber),
      ]);
      return {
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
        ...fulfillment,
        ...extras,
      };
    }));

    return json({ ok: true, orders: enriched });
  } catch (error) {
    return errorResponse(error);
  }
}

const customerOrderActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("cancel"),
    reason: z.string().trim().max(500).optional(),
  }).strict(),
  z.object({
    action: z.literal("after_sale"),
    kind: z.enum(["return", "refund"]),
    reason: z.string().trim().min(3).max(1000),
    lines: z.array(z.object({
      sku: z.string().trim().min(1).max(100),
      quantity: z.number().int().min(1).max(1000),
    }).strict()).min(1).max(20),
    amountCents: z.number().int().min(0).max(100_000_000),
  }).strict(),
]);

export async function handleCustomerOrderAction(request: Request, orderNumber: string) {
  try {
    const ownerId = (env as unknown as Record<string, string | undefined>).STORE_OWNER_ID?.trim();
    if (!ownerId) throw new HttpError(503, "Orders are temporarily unavailable.");
    const origin = (() => { try { return new URL(request.url).origin; } catch { return null; } })();
    const session = await resolveCustomerSession(request.headers.get("cookie"), { origin });
    if (!session) throw new HttpError(401, "Sign in to manage your orders.");
    const normalizedNumber = orderNumber.trim().toUpperCase();
    if (!/^MW-\d{5,8}$/.test(normalizedNumber)) throw new HttpError(404, "Order not found.");

    const raw = await readJson(request);
    const parsed = customerOrderActionSchema.safeParse(raw);
    if (!parsed.success) throw new HttpError(422, "Please check the request details.");

    const result = parsed.data.action === "cancel"
      ? await cancelCustomerUnpaidOrder(ownerId, session.userId, normalizedNumber, parsed.data.reason ?? "")
      : await createCustomerAfterSale(ownerId, session.userId, normalizedNumber, {
        kind: parsed.data.kind,
        reason: parsed.data.reason,
        lines: parsed.data.lines,
        amountCents: parsed.data.amountCents,
      });

    if (!result.ok) {
      const status = result.code === "not_found" ? 404 : result.code === "invalid_input" ? 422 : 409;
      return json(result, status);
    }
    return json(result, 200);
  } catch (error) {
    return errorResponse(error);
  }
}
