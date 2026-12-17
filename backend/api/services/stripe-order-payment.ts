import { env } from "cloudflare:workers";
import { z } from "zod";
import { getD1 } from "@backend/db/index";
import { checkoutProvider, activeStripeOrderLink, expireStaleCreatingLinks, listExpiredCheckoutLinks, lookupStripeLink, prepareStripeLink, readOrderPaymentTarget, reserveStripeCheckout, settleStripeCheckout, stripeBuyerOrder,
  type StripeOrderLink } from "@backend/db/admin-commerce";
import { HttpError } from "@backend/http/json";
import { createStripeSession, readStripeSession, stripeLiveConfigured } from "./stripe-live";

import { createWaffoSession, readWaffoSession, waffoConfigured } from "./waffo-live";

const runtime = env as unknown as Record<string, string | undefined>;
export function stripeOwner() {
  const ownerId = runtime.STORE_OWNER_ID?.trim();
  if (!ownerId) throw new HttpError(503, "The store is unavailable.");
  return ownerId;
}
function requireWritable() {
  if (runtime.MIOVA_MAINTENANCE === "true") throw new HttpError(503, "Payment updates are paused during maintenance.");
}
export const stripeBuyerInput = z.object({
  orderNumber: z.string().trim().toUpperCase().regex(/^MW-\d{5,8}$/),
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
}).strict();

export async function stripeCheckoutAvailable(ownerId: string) {
  if (runtime.MIOVA_MAINTENANCE === "true" || !stripeLiveConfigured()) return false;
  return Boolean(await getD1().prepare(`SELECT 1 FROM payment_settings
    WHERE owner_id=? AND json_extract(settings_json,'$.stripeLiveEnabled')=1`).bind(ownerId).first());
}

export async function waffoCheckoutAvailable(ownerId: string) {
  if (runtime.MIOVA_MAINTENANCE === "true" || !waffoConfigured()) return false;
  return Boolean(await getD1().prepare(`SELECT 1 FROM payment_settings
    WHERE owner_id=? AND json_extract(settings_json,'$.waffoLiveEnabled')=1`).bind(ownerId).first());
}

async function reconcile(ownerId: string, link: StripeOrderLink) {
  if (!link.sessionId) throw new HttpError(409, "Checkout is still being prepared.");
  const session = checkoutProvider(link) === "waffo"
    ? await readWaffoSession(link, link.sessionId) : await readStripeSession(link, link.sessionId);
  if (session.state !== "paid" && session.state !== "expired") return session;
  requireWritable();
  const result = await settleStripeCheckout(ownerId, link, session.state);
  if (!result.ok) throw new HttpError(409, "Payment reconciliation is pending. Check the order again shortly.");
  return session;
}

export async function stripePaymentEvent(ownerId: string, reference: string, sessionId: string) {
  // Webhooks remain active while the merchant pauses new payments.
  requireWritable();
  const link = await lookupStripeLink(ownerId, reference);
  if (!link || checkoutProvider(link) !== "stripe" || link.state !== "open" || link.sessionId !== sessionId) return;
  await reconcile(ownerId, link);
}

export async function waffoPaymentEvent(ownerId: string, reference: string, sessionId: string) {
  requireWritable();
  const link = await lookupStripeLink(ownerId, reference);
  if (!link || checkoutProvider(link) !== "waffo" || link.state === "creating" || link.sessionId !== sessionId) {
    throw new HttpError(503, "Payment reconciliation pending.");
  }
  if (link.state !== "open") return;
  const session = await reconcile(ownerId, link);
  if (session.state !== "paid" && session.state !== "expired") throw new HttpError(503, "Awaiting final payment status.");
}

export async function refreshStripeBuyerPayment(ownerId: string, buyer: z.infer<typeof stripeBuyerInput>) {
  if (runtime.MIOVA_MAINTENANCE === "true" || (!stripeLiveConfigured() && !waffoConfigured())) return false;
  const order = await stripeBuyerOrder(ownerId, buyer.orderNumber, buyer.email);
  if (!order || order.paymentStatus !== "pending") return false;
  const link = await activeStripeOrderLink(ownerId, order.id);
  if (link?.state !== "open") return false;
  const provider = checkoutProvider(link);
  if (provider === "waffo" ? !waffoConfigured() : !stripeLiveConfigured()) return false;
  return (await reconcile(ownerId, link)).state === "paid";
}

function loopbackWebOrigin() {
  try {
    const url = new URL(runtime.WEB_INTERNAL_URL?.trim() || "http://127.0.0.1:3100");
    if (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname) &&
        !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) {
      return url.origin;
    }
  } catch { /* Require a strict loopback URL for inter-service reconciliation. */ }
  return null;
}

export type ReconcileOrderResult = {
  ok: boolean;
  code?: string;
  message?: string;
  state?: "none" | "creating" | "open" | "pending" | "paid" | "expired";
  provider?: "waffo" | "stripe";
};

export async function reconcileOrderPayment(ownerId: string, orderNumber: string): Promise<ReconcileOrderResult> {
  requireWritable();
  const order = await readOrderPaymentTarget(ownerId, orderNumber);
  if (!order) return { ok: false, code: "not_found", message: "Order not found." };
  if (order.paymentStatus === "paid") return { ok: true, state: "paid", message: "该订单已是已付款状态。" };
  const cleanedCreating = await expireStaleCreatingLinks(ownerId, order.id);
  const link = await activeStripeOrderLink(ownerId, order.id);
  if (!link) {
    return {
      ok: true,
      state: cleanedCreating > 0 ? "expired" : "none",
      message: cleanedCreating > 0 ? "已清理超时的未完成支付会话，订单无预留占用。" : "该订单当前没有进行中的在线支付会话。",
    };
  }
  const provider = checkoutProvider(link);
  if (link.state === "creating") {
    return { ok: true, state: "creating", provider, message: "支付会话仍在创建窗口内（未占用库存），请稍后再核对。" };
  }
  const localReady = provider === "waffo" ? waffoConfigured() : stripeLiveConfigured();
  if (localReady) {
    const session = await reconcile(ownerId, link);
    if (session.state === "paid") return { ok: true, state: "paid", provider, message: "支付商已确认收款，订单已更新为已付款。" };
    if (session.state === "expired") return { ok: true, state: "expired", provider, message: "支付会话已确认过期关闭，预留库存已释放。" };
    return { ok: true, state: session.state, provider, message: "支付商显示该会话仍在进行中，暂不可释放库存或取消订单。" };
  }
  const webOrigin = runtime.MIOVA_RUNTIME === "node" ? loopbackWebOrigin() : null;
  if (!webOrigin || !order.customerEmail) {
    return { ok: false, code: "provider_unconfigured", message: "当前服务未配置该渠道正式密钥，无法向支付商查单对账。" };
  }
  try {
    const response = await fetch(`${webOrigin}/api/v1/orders/track`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderNumber: order.orderNumber, email: order.customerEmail }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) return { ok: false, code: "web_reconcile_failed", message: "未能通过商城服务完成支付商查单，请检查 miova-web 与支付凭据。" };
  } catch {
    return { ok: false, code: "web_reconcile_failed", message: "无法连接本地商城服务完成查单，请检查 miova-web 状态。" };
  }
  const updatedOrder = await readOrderPaymentTarget(ownerId, orderNumber);
  if (updatedOrder?.paymentStatus === "paid") return { ok: true, state: "paid", provider, message: "已通过商城服务确认收款，订单已更新为已付款。" };
  const remainingLink = await activeStripeOrderLink(ownerId, order.id);
  if (!remainingLink) return { ok: true, state: "expired", provider, message: "已通过商城服务确认会话关闭，预留库存已释放。" };
  return { ok: true, state: "open", provider, message: "会话仍处于未终态（或商城服务暂未注入该渠道凭据），请稍后重试或检查 miova-web 凭据。" };
}

export async function reconcileExpiredCheckouts(ownerId: string, limit = 5) {
  if (runtime.MIOVA_MAINTENANCE === "true") {
    return { skipped: true, expiredCreating: 0, checked: 0, paid: 0, expired: 0, failed: 0 };
  }
  const expiredCreating = await expireStaleCreatingLinks(ownerId);
  if (!waffoConfigured() && !stripeLiveConfigured()) {
    return { skipped: false, expiredCreating, checked: 0, paid: 0, expired: 0, failed: 0 };
  }
  const links = await listExpiredCheckoutLinks(ownerId, limit);
  let checked = 0, paid = 0, expired = 0, failed = 0;
  for (const link of links) {
    const provider = checkoutProvider(link);
    if (provider === "waffo" ? !waffoConfigured() : !stripeLiveConfigured()) continue;
    checked++;
    try {
      const session = await reconcile(ownerId, link);
      if (session.state === "paid") paid++;
      else if (session.state === "expired") expired++;
    } catch {
      failed++;
    }
  }
  return { skipped: false, expiredCreating, checked, paid, expired, failed };
}

export async function startStripeOrderPayment(ownerId: string, buyer: z.infer<typeof stripeBuyerInput>, provider: "waffo" | "stripe" = "stripe") {
  const available = provider === "waffo" ? waffoCheckoutAvailable : stripeCheckoutAvailable;
  if (!await available(ownerId)) throw new HttpError(503, "Online payment is temporarily unavailable.");
  for (let pass = 0; pass < 2; pass++) {
    const order = await stripeBuyerOrder(ownerId, buyer.orderNumber, buyer.email);
    if (!order) throw new HttpError(404, "No order matched this order number and checkout email.");
    if (order.reviewStatus === "cancelled") throw new HttpError(409, "This order was cancelled.");
    if (order.paymentStatus === "paid") return { state: "paid" as const };
    if (order.paymentStatus !== "pending" || order.currency !== "USD" ||
        !Number.isSafeInteger(order.amountCents) || order.amountCents < 50 || order.amountCents > 99_999_999) {
      throw new HttpError(409, "This order is unavailable for online payment.");
    }

    const link = await prepareStripeLink(ownerId, order, provider);
    if (!link) throw new HttpError(409, "The order changed. Check the order again.");
    if (link.state === "open") {
      const session = await reconcile(ownerId, link);
      if (session.state === "expired") continue;
      if (session.state === "open" && checkoutProvider(link) !== provider) {
        throw new HttpError(409, "Use the original payment method for this checkout.");
      }
      return { state: session.state, ...(session.url ? { checkoutUrl: session.url } : {}) };
    }

    if (checkoutProvider(link) !== provider) throw new HttpError(409, "A different payment method is in progress.");
    const session = provider === "waffo" ? await createWaffoSession(link, buyer.email) : await createStripeSession(link);
    if (session.state !== "open" || !session.url) throw new HttpError(409, "The checkout is unavailable. Check the order again.");
    requireWritable();
    const reserved = await reserveStripeCheckout(ownerId, link, session.id);
    if (!reserved.ok) {
      const latest = await lookupStripeLink(ownerId, link.id);
      if (latest?.state === "open" && latest.sessionId === session.id) {
        continue; // A concurrent request completed the same stock reservation.
      }
      throw new HttpError(409, reserved.message ?? "Stock or delivery changed. Review your order before paying.");
    }
    return { state: "open" as const, checkoutUrl: session.url };
  }
  throw new HttpError(409, "The payment session changed. Try again.");
}
