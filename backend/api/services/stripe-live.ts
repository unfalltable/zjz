import { brandEnglish } from "@shared/brand";
import { env } from "cloudflare:workers";
import { HttpError } from "@backend/http/json";

const runtime = env as unknown as Record<string, string | undefined>;
const sessions = "https://api.stripe.com/v1/checkout/sessions";
const sessionId = /^cs_live_[A-Za-z0-9_]{1,180}$/;
type StripeReference = { id: string; amountCents: number; expiresAt: number; orderNumber: string };
export type VerifiedStripeSession = {
  id: string; state: "open" | "paid" | "expired" | "pending"; url?: string;
};

function credential() {
  const key = runtime.STRIPE_LIVE_SECRET_KEY?.trim() ?? "";
  return /^(?:sk|rk)_live_[A-Za-z0-9_]+$/.test(key) ? key : null;
}
function signingSecret() {
  const value = runtime.STRIPE_LIVE_WEBHOOK_SECRET?.trim() ?? "";
  return /^whsec_[A-Za-z0-9_-]+$/.test(value) ? value : null;
}
function returnOrigin() {
  try {
    const url = new URL(runtime.STOREFRONT_URL ?? "");
    if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" &&
        !url.search && !url.hash) return url.origin;
  } catch { /* Require a valid HTTPS storefront origin. */ }
  return null;
}
export const stripeLiveConfigured = () => Boolean(credential() && signingSecret() && returnOrigin());

function invalidSession(): never { throw new HttpError(502, "Stripe could not confirm this payment session."); }

async function stripeRequest(url: string, init?: RequestInit) {
  const key = credential();
  if (!key) throw new HttpError(503, "Stripe credentials are unavailable.");
  try {
    const response = await fetch(url, {
      ...init, headers: { Authorization: `Bearer ${key}`, ...init?.headers },
      redirect: "error", signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return invalidSession();
    }
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalidSession();
    return value as Record<string, unknown>;
  } catch { return invalidSession(); }
}

function verifySession(value: Record<string, unknown>, ref: StripeReference, expectedId?: string): VerifiedStripeSession {
  if (typeof value.id !== "string" || !sessionId.test(value.id) || (expectedId && value.id !== expectedId) ||
      value.livemode !== true || value.mode !== "payment" || value.currency !== "usd" ||
      value.client_reference_id !== ref.id || value.amount_total !== ref.amountCents ||
      value.expires_at !== ref.expiresAt) return invalidSession();
  if (value.status === "complete") return { id: value.id, state: value.payment_status === "paid" ? "paid" : "pending" };
  if (value.status === "expired" && value.payment_status === "unpaid") return { id: value.id, state: "expired" };
  if (value.status !== "open" || value.payment_status !== "unpaid" || typeof value.url !== "string") return invalidSession();
  let url: URL;
  try { url = new URL(value.url); } catch { return invalidSession(); }
  if (url.origin !== "https://checkout.stripe.com" || url.username || url.password ||
      !url.pathname.startsWith("/c/pay/")) return invalidSession();
  return { id: value.id, state: "open", url: url.href };
}

export async function createStripeSession(ref: StripeReference) {
  const origin = returnOrigin();
  if (!origin || !signingSecret()) throw new HttpError(503, "Stripe checkout is not configured.");
  const track = `${origin}/track?order=${encodeURIComponent(ref.orderNumber)}`;
  const input = new URLSearchParams({
    mode: "payment", client_reference_id: ref.id, expires_at: String(ref.expiresAt),
    success_url: `${track}&payment=returned`, cancel_url: track,
    "payment_method_types[0]": "card",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(ref.amountCents),
    "line_items[0][price_data][product_data][name]": `${brandEnglish} order ${ref.orderNumber}`,
    "line_items[0][quantity]": "1",
  });
  return verifySession(await stripeRequest(sessions, {
    method: "POST", body: input,
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": ref.id },
  }), ref);
}

export async function readStripeSession(ref: StripeReference, id: string) {
  if (!sessionId.test(id)) return invalidSession();
  return verifySession(await stripeRequest(`${sessions}/${id}`), ref, id);
}

const relevantEvents = new Set(["checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_succeeded"]);

export async function readStripeEvent(request: Request) {
  const secret = signingSecret();
  if (!secret) throw new HttpError(503, "Stripe webhook is not configured.");
  const header = request.headers.get("stripe-signature") ?? "";
  const parts = header.split(",").map((part) => part.trim());
  const timestamp = parts.find((part) => /^t=\d{1,12}$/.test(part))?.slice(2);
  const signatures = parts.filter((part) => /^v1=[a-fA-F0-9]{64}$/.test(part)).map((part) => part.slice(3).toLowerCase());
  if (!timestamp || !signatures.length || header.length > 2048 ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
    throw new HttpError(400, "Invalid Stripe signature.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "Missing Stripe event.");
  const bytes = new Uint8Array(64 * 1024);
  let length = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    if (length + item.value.length > bytes.length) {
      await reader.cancel();
      throw new HttpError(413, "Stripe event is too large.");
    }
    bytes.set(item.value, length);
    length += item.value.length;
  }
  const encoder = new TextEncoder();
  const prefix = encoder.encode(timestamp + ".");
  const message = new Uint8Array(prefix.length + length);
  message.set(prefix);
  message.set(bytes.subarray(0, length), prefix.length);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const valid = await Promise.all(signatures.map((value) =>
    crypto.subtle.verify("HMAC", key, Uint8Array.from(value.match(/../g)!, (part) => parseInt(part, 16)), message)));
  if (!valid.some(Boolean)) throw new HttpError(400, "Invalid Stripe signature.");
  let event;
  try { event = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length))); }
  catch { throw new HttpError(400, "Invalid Stripe event."); }
  if (event?.livemode !== true || !relevantEvents.has(event.type)) return null;
  const object = event.data?.object;
  if (object?.object !== "checkout.session" || typeof object.id !== "string" || !sessionId.test(object.id) ||
      typeof object.client_reference_id !== "string" || !/^[a-f0-9-]{36}$/i.test(object.client_reference_id)) return null;
  return { reference: object.client_reference_id as string, sessionId: object.id as string };
}

export async function refundStripeSession(input: {
  sessionId: string; refundRequestId: string; amountCents: number; reason: string;
}): Promise<{ refundId: string; status: string }> {
  if (!sessionId.test(input.sessionId) || !Number.isSafeInteger(input.amountCents) || input.amountCents < 1) {
    throw new HttpError(400, "Invalid Stripe refund input.");
  }
  const session = await stripeRequest(`${sessions}/${input.sessionId}`);
  const intent = typeof session.payment_intent === "string" ? session.payment_intent : "";
  if (session.livemode !== true || !/^pi_[A-Za-z0-9_]+$/.test(intent)) {
    return invalidSession();
  }
  const body = new URLSearchParams({
    payment_intent: intent,
    amount: String(input.amountCents),
    reason: "requested_by_customer",
    "metadata[miova_refund_request_id]": input.refundRequestId,
    "metadata[miova_refund_reason]": input.reason.trim().slice(0, 200),
  });
  const refund = await stripeRequest("https://api.stripe.com/v1/refunds", {
    method: "POST",
    body,
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": input.refundRequestId },
  });
  const refundId = typeof refund.id === "string" ? refund.id : "";
  const status = typeof refund.status === "string" ? refund.status : "";
  if (!/^re_[A-Za-z0-9_]+$/.test(refundId) || !["succeeded", "pending"].includes(status)) {
    return invalidSession();
  }
  return { refundId, status };
}
