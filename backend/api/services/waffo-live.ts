import { brandEnglish } from "@shared/brand";
import { env } from "cloudflare:workers";
import { Environment, Waffo, type HttpTransport } from "@waffo/waffo-node";
import { HttpError } from "@backend/http/json";
import type { StripeOrderLink } from "@backend/db/admin-commerce";
import { waffoCheckoutUrl } from "@shared/waffo";

const runtime = env as unknown as Record<string, string | undefined>;
const invalid = () => new HttpError(502, "Waffo could not confirm this payment. Check the order again.");
const unavailable = () => new HttpError(503, "Waffo is not configured.");
const transport: HttpTransport = {
  async send(request) {
    if (new URL(request.url).origin !== "https://api.waffo.com") throw unavailable();
    const response = await fetch(request.url, { method: request.method, headers: request.headers,
      body: request.body, redirect: "error", signal: AbortSignal.timeout(9000) });
    // SDK 3.x verifies signatures when present. Require one on every response.
    const signature = response.headers.get("x-signature");
    if (!response.ok || !signature?.trim()) throw invalid();
    return { statusCode: response.status, headers: { "x-signature": signature }, body: await response.text() };
  },
};
function config() {
  const merchantId = runtime.WAFFO_MERCHANT_ID?.trim();
  const apiKey = runtime.WAFFO_API_KEY?.trim();
  const privateKey = runtime.WAFFO_PRIVATE_KEY?.trim();
  const waffoPublicKey = runtime.WAFFO_PUBLIC_KEY?.trim();
  if (runtime.WAFFO_ENVIRONMENT !== "PRODUCTION" || !merchantId || !apiKey || !privateKey || !waffoPublicKey) throw unavailable();
  try {
    const url = new URL(runtime.STOREFRONT_URL ?? "");
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw unavailable();
    return { origin: url.origin, merchantId, client: new Waffo({ merchantId, apiKey, privateKey, waffoPublicKey,
      environment: Environment.PRODUCTION, httpTransport: transport }) };
  } catch { throw unavailable(); }
}
export function waffoConfigured() {
  try { config(); return true; } catch { return false; }
}

function webUrl(action: unknown) {
  if (typeof action !== "string") return null;
  try {
    const url = action.startsWith("https://") ? action : JSON.parse(action)?.webUrl;
    return typeof url === "string" ? waffoCheckoutUrl(url) : null;
  } catch { return null; }
}

export async function readWaffoSession(link: StripeOrderLink, sessionId: string, initialUrl?: string | null) {
  const { client, merchantId } = config();
  try {
    const response = await client.order().inquiry({ acquiringOrderId: sessionId });
    if (!response.isSuccess()) throw invalid();
    const data = response.getData();
    if (!data || data.acquiringOrderId !== sessionId || data.paymentRequestId !== link.id ||
      data.merchantOrderId !== link.orderNumber || data.orderCurrency !== "USD" ||
      (data.merchantInfo?.merchantId && data.merchantInfo.merchantId !== merchantId) ||
      typeof data.orderAmount !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(data.orderAmount) ||
      Math.round(Number(data.orderAmount) * 100) !== link.amountCents) throw invalid();
    if (data.orderStatus === "PAY_SUCCESS") return { id: sessionId, state: "paid" as const };
    if (data.orderStatus === "ORDER_CLOSE") return { id: sessionId, state: "expired" as const };
    const url = webUrl(data.orderAction) ?? initialUrl;
    if (url && (data.orderStatus === "PAY_IN_PROGRESS" || data.orderStatus === "AUTHORIZATION_REQUIRED")) {
      return { id: sessionId, state: "open" as const, url };
    }
    return { id: sessionId, state: "pending" as const };
  } catch { throw invalid(); }
}

export async function createWaffoSession(link: StripeOrderLink, email: string) {
  const { client, origin } = config();
  const back = origin + "/track?order=" + encodeURIComponent(link.orderNumber) + "&payment=returned";
  try {
    const response = await client.order().create({
      paymentRequestId: link.id, merchantOrderId: link.orderNumber, orderCurrency: "USD",
      orderAmount: (link.amountCents / 100).toFixed(2), orderDescription: `${brandEnglish} ${link.orderNumber}`,
      orderRequestedAt: new Date((link.expiresAt - 45 * 60) * 1000).toISOString(),
      orderExpiredAt: new Date(link.expiresAt * 1000).toISOString(),
      successRedirectUrl: back, failedRedirectUrl: back, cancelRedirectUrl: back,
      notifyUrl: origin + "/api/v1/payments/waffo/webhook",
      userInfo: { userId: link.orderId, userEmail: email, userTerminal: "WEB" },
      paymentInfo: { productName: "ONE_TIME_PAYMENT" }, goodsInfo: { goodsUrl: origin + "/" },
    });
    if (!response.isSuccess()) throw invalid();
    const data = response.getData();
    if (!data?.acquiringOrderId || typeof data.acquiringOrderId !== "string" ||
        data.paymentRequestId !== link.id || data.merchantOrderId !== link.orderNumber) throw invalid();
    return await readWaffoSession(link, data.acquiringOrderId, webUrl(data.orderAction));
  } catch { throw invalid(); }
}

export async function handleWaffoNotification(request: Request, reconcile: (reference: string, id: string) => Promise<void>) {
  const handler = config().client.webhook();
  const signature = request.headers.get("x-signature");
  const reader = request.body?.getReader();
  if (!signature || signature.length > 2048 || !reader) throw new HttpError(400, "Missing Waffo notification.");
  const buffer = new Uint8Array(65536);
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    if (length + part.value.length > buffer.length) { await reader.cancel(); throw new HttpError(413, "Notification too large."); }
    buffer.set(part.value, length);
    length += part.value.length;
  }
  const raw = new TextDecoder().decode(buffer.subarray(0, length));
  let event;
  try {
    if (!handler.verifySignature(raw, signature)) throw invalid();
    event = JSON.parse(raw);
  } catch { throw new HttpError(400, "Invalid Waffo notification."); }
  if (event?.eventType === "PAYMENT_NOTIFICATION") {
    const { paymentRequestId, acquiringOrderId } = event.result ?? {};
    if (typeof paymentRequestId !== "string" || !/^w[a-f0-9]{31}$/.test(paymentRequestId) ||
        typeof acquiringOrderId !== "string" || !acquiringOrderId) throw new HttpError(400, "Invalid payment reference.");
    await reconcile(paymentRequestId, acquiringOrderId);
  }
  const ack = handler.buildSuccessResponse();
  return new Response(ack.body, { headers: { "X-SIGNATURE": ack.signature, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

export async function refundWaffoOrder(input: {
  acquiringOrderId: string; refundRequestId: string; amountCents: number; reason: string;
}): Promise<{ refundId: string; status: string }> {
  const { client, origin } = config();
  if (!input.acquiringOrderId || !/^r[a-f0-9]{31}$/.test(input.refundRequestId) ||
      !Number.isSafeInteger(input.amountCents) || input.amountCents < 1 || input.amountCents > 99_999_999) {
    throw new HttpError(400, "Invalid Waffo refund input.");
  }
  try {
    const response = await client.order().refund({
      refundRequestId: input.refundRequestId,
      acquiringOrderId: input.acquiringOrderId,
      merchantRefundOrderId: input.refundRequestId,
      refundAmount: (input.amountCents / 100).toFixed(2),
      refundReason: input.reason.trim().slice(0, 200) || "Merchant approved refund",
      requestedAt: new Date().toISOString(),
      refundNotifyUrl: origin + "/api/v1/payments/waffo/webhook",
    });
    if (!response.isSuccess()) throw invalid();
    const data = response.getData();
    const status = data?.refundStatus ?? "";
    const refundId = data?.acquiringRefundOrderId || data?.refundRequestId || input.refundRequestId;
    if (!data || !["ORDER_FULLY_REFUNDED", "ORDER_PARTIALLY_REFUNDED", "REFUND_IN_PROGRESS"].includes(status)) {
      throw invalid();
    }
    return { refundId: String(refundId), status };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw invalid();
  }
}
