import { brandEnglish } from "@shared/brand";
import { env } from "cloudflare:workers";
import { PayPalSandbox, PayPalSandboxError } from "@backend/paypal-sandbox.mts";
import type { PaymentProviderId, SandboxState } from "@shared/payment-settings";

const runtime = env as unknown as Record<string, string | undefined>;
const stripeOrigin = "https://api.stripe.com";
const airOrigin = "https://api.sandbox.airwallex.com";
const stripePath = "/v1/checkout/sessions";
const airPath = "/api/v1/checkout/checkout_sessions";
const title = `${brandEnglish} sandbox payment test`;
const amountCents = 100;
const stripeKey = /^(?:sk|rk)_test_[a-zA-Z0-9_]+$/;
const stripeId = /^cs_test_[a-zA-Z0-9_]{1,180}$/;
const apiId = /^[a-zA-Z0-9_-]{1,120}$/;
const paypalId = /^[A-Z0-9]{1,36}$/;
type ProviderView = { id: string; state: Exclude<SandboxState, "creating">; url?: string };
type Data = Record<string, unknown>;

export function sandboxReturnOrigin(): string | null {
  try {
    const url = new URL(runtime.PAYMENT_SANDBOX_RETURN_ORIGIN || runtime.STOREFRONT_URL || "");
    return url.protocol === "https:" && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}

export function sandboxConfigured(provider: PaymentProviderId): boolean {
  if (provider === "stripe") return stripeKey.test(runtime.STRIPE_SANDBOX_SECRET_KEY?.trim() ?? "");
  if (provider === "paypal") return [runtime.PAYPAL_SANDBOX_CLIENT_ID, runtime.PAYPAL_SANDBOX_CLIENT_SECRET]
    .every((value) => /^[a-zA-Z0-9_-]+$/.test(value?.trim() ?? ""));
  return Boolean(runtime.AIRWALLEX_SANDBOX_CLIENT_ID?.trim() && runtime.AIRWALLEX_SANDBOX_API_KEY?.trim() &&
    /^acct_[a-zA-Z0-9_-]+$/.test(runtime.AIRWALLEX_SANDBOX_ACCOUNT_ID?.trim() ?? ""));
}

export class SandboxProviderError extends Error {
  constructor() { super("Payment provider could not confirm the sandbox request."); }
}

function record(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SandboxProviderError();
  return value as Data;
}
function id(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new SandboxProviderError();
  return value;
}
function hostedUrl(value: unknown, hosts: string[], pathPrefix: string): string {
  try {
    if (typeof value !== "string") throw new Error();
    const url = new URL(value);
    if (hosts.includes(url.origin) && !url.username && !url.password &&
        url.pathname.startsWith(pathPrefix)) return url.href;
  } catch { /* Reject provider redirects outside the hosted payment surface. */ }
  throw new SandboxProviderError();
}

async function request(origin: string, path: string, init: RequestInit) {
  try {
    const response = await fetch(origin + path, {
      ...init, redirect: "error", signal: AbortSignal.timeout(7_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SandboxProviderError();
    }
    return record(await response.json());
  } catch { throw new SandboxProviderError(); }
}

async function stripe(reference: string, origin: string, providerId?: string): Promise<ProviderView> {
  const auth = { Authorization: `Bearer ${runtime.STRIPE_SANDBOX_SECRET_KEY!.trim()}` };
  const result = providerId
    ? await request(stripeOrigin, `${stripePath}/${id(providerId, stripeId)}`, { headers: auth })
    : await request(stripeOrigin, stripePath, {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": reference, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        mode: "payment", client_reference_id: reference,
        "payment_method_types[0]": "card",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(amountCents),
        "line_items[0][price_data][product_data][name]": title,
        "line_items[0][quantity]": "1",
        success_url: `${origin}/?payment-sandbox=return`, cancel_url: `${origin}/?payment-sandbox=cancel`,
      }),
    });
  const sessionId = id(result.id, stripeId);
  if ((providerId && providerId !== sessionId) || result.client_reference_id !== reference ||
      result.livemode !== false || result.amount_total !== amountCents || result.currency !== "usd") {
    throw new SandboxProviderError();
  }
  if (result.status === "complete" && result.payment_status === "paid") return { id: sessionId, state: "passed" };
  if (result.status === "expired") return { id: sessionId, state: "closed" };
  return { id: sessionId, state: "waiting", ...(result.status === "open"
    ? { url: hostedUrl(result.url, ["https://checkout.stripe.com"], "/c/") } : {}) };
}

// Distinct, deterministic request IDs allow an interrupted authorization or
// capture to be reconciled against the same provider operation.
async function paypalKey(reference: string, operation: "authorize" | "capture") {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${reference}:${operation}`)));
  digest[6] = (digest[6] & 15) | 64;
  digest[8] = (digest[8] & 63) | 128;
  const hex = Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

async function paypal(reference: string, origin: string, providerId?: string, settle = false): Promise<ProviderView> {
  const client = new PayPalSandbox({
    clientId: runtime.PAYPAL_SANDBOX_CLIENT_ID, clientSecret: runtime.PAYPAL_SANDBOX_CLIENT_SECRET, returnOrigin: origin,
  });
  const quote = { reference, amountCents };
  if (!providerId) {
    const created = await client.create(quote, {
      fullName: "Sandbox Buyer", street: "2211 N First Street", city: "San Jose",
      region: "CA", postal: "95131", country: "US",
    }, reference);
    return { id: created.orderId, state: "waiting", url: created.approvalUrl };
  }
  let order = await client.inspect(id(providerId, paypalId), quote);
  if (settle && order.status === "APPROVED" && !order.authorization) {
    order = await client.authorize(providerId, quote, await paypalKey(reference, "authorize"));
  }
  if (settle && order.authorization?.status === "CREATED" && !order.capture) {
    order = await client.capture(providerId, quote, await paypalKey(reference, "capture"));
  }
  if (order.capture?.status === "COMPLETED") return { id: providerId, state: "passed" };
  if (order.status === "VOIDED" || ["DENIED", "VOIDED", "EXPIRED"].includes(order.authorization?.status ?? "") ||
      ["DECLINED", "FAILED"].includes(order.capture?.status ?? "")) return { id: providerId, state: "closed" };
  const needsBuyer = order.status === "CREATED" || order.status === "PAYER_ACTION_REQUIRED";
  return { id: providerId, state: "waiting", ...(needsBuyer
    ? { url: `https://www.sandbox.paypal.com/checkoutnow?token=${providerId}` } : {}) };
}

async function airwallex(reference: string, origin: string, providerId?: string): Promise<ProviderView> {
  const accountId = runtime.AIRWALLEX_SANDBOX_ACCOUNT_ID!.trim();
  const access = await request(airOrigin, "/api/v1/authentication/login", {
    method: "POST", headers: {
      "x-client-id": runtime.AIRWALLEX_SANDBOX_CLIENT_ID!.trim(),
      "x-api-key": runtime.AIRWALLEX_SANDBOX_API_KEY!.trim(),
    },
  });
  const token = id(access.token, /^[a-zA-Z0-9._~+\/-]{1,4096}={0,2}$/);
  const auth = { Authorization: `Bearer ${token}` };
  const result = providerId
    ? await request(airOrigin, `${airPath}/${id(providerId, apiId)}`, { headers: auth })
    : await request(airOrigin, `${airPath}/create`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        account_id: accountId, mode: "PAYMENT", ui_mode: "HOSTED", request_id: reference, currency: "USD",
        success_url: `${origin}/?payment-sandbox=return`, back_url: `${origin}/?payment-sandbox=cancel`,
        metadata: { miova_sandbox_reference: reference },
        line_items: [{ quantity: 1, price: {
          currency: "USD", pricing_model: "PER_UNIT", unit_amount: amountCents / 100, product: { name: title },
        } }],
        payment_options: { auto_capture: true },
      }),
    });
  const sessionId = id(result.id, apiId);
  if ((providerId && providerId !== sessionId) || result.account_id !== accountId || result.mode !== "PAYMENT" ||
      result.currency !== "USD" || record(result.metadata).miova_sandbox_reference !== reference) {
    throw new SandboxProviderError();
  }
  if (result.status === "COMPLETED" && result.payment_intent_id) {
    const paymentId = id(result.payment_intent_id, apiId);
    const payment = await request(airOrigin, `/api/v1/pa/payment_intents/${paymentId}`, { headers: auth });
    if (payment.id !== paymentId || payment.currency !== "USD" || payment.amount !== amountCents / 100) {
      throw new SandboxProviderError();
    }
    if (payment.status === "SUCCEEDED") return { id: sessionId, state: "passed" };
    if (payment.status === "CANCELLED") return { id: sessionId, state: "closed" };
  }
  if (["EXPIRED", "CANCELLED"].includes(String(result.status))) return { id: sessionId, state: "closed" };
  return { id: sessionId, state: "waiting", ...(result.status === "ACTIVE" ? {
    url: hostedUrl(result.url, ["https://checkout.airwallex.com", "https://checkout-demo.airwallex.com", "https://checkout.sandbox.airwallex.com"], "/pay"),
  } : {}) };
}

export async function runSandbox(
  provider: PaymentProviderId, reference: string, origin: string, providerId?: string, settle?: boolean,
): Promise<ProviderView> {
  if (provider === "stripe") return stripe(reference, origin, providerId);
  if (provider === "airwallex") return airwallex(reference, origin, providerId);
  try { return await paypal(reference, origin, providerId, settle); }
  catch (error) {
    if (error instanceof PayPalSandboxError) throw new SandboxProviderError();
    throw error;
  }
}
