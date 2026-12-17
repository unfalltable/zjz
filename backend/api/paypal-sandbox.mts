import { z } from "zod";

const apiOrigin = "https://api-m.sandbox.paypal.com";
const checkoutOrigin = "https://www.sandbox.paypal.com";
const ordersPath = "/v2/checkout/orders";
const uuid = z.string().uuid();
const providerId = z.string().regex(/^[A-Z0-9]{1,36}$/);
const quoteSchema = z.object({
  reference: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  amountCents: z.number().int().positive().safe(),
});
const shippingSchema = z.object({
  fullName: z.string().trim().min(1).max(300),
  street: z.string().trim().min(1).max(300),
  unit: z.string().trim().max(300).optional(),
  city: z.string().trim().min(1).max(120),
  region: z.string().trim().max(120).optional(),
  postal: z.string().trim().min(1).max(60),
  country: z.string().regex(/^[A-Z]{2}$/),
});
const amountSchema = z.object({
  currency_code: z.literal("USD"),
  value: z.string().max(32).regex(/^\d+(?:\.\d{1,2})?$/),
});
const transactionSchema = z.object({ id: providerId, amount: amountSchema, status: z.string() });
const captureSchema = transactionSchema.extend({ final_capture: z.literal(true) });
const orderResponse = z.object({
  id: providerId,
  status: z.string(),
  intent: z.literal("AUTHORIZE").optional(),
  purchase_units: z.tuple([z.object({
    reference_id: z.string(),
    amount: amountSchema.optional(),
    payments: z.object({
      authorizations: z.array(transactionSchema).max(1).optional(),
      captures: z.array(captureSchema).max(1).optional(),
    }).optional(),
  })]),
});

export class PayPalSandboxError extends Error {
  constructor(code: string) {
    super(code);
    this.name = "PayPalSandboxError";
  }
}

type Quote = z.infer<typeof quoteSchema>;
type Shipping = z.infer<typeof shippingSchema>;
type Order = z.infer<typeof orderResponse>;

function checked<T>(schema: z.ZodType<T>, value: unknown, code: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new PayPalSandboxError(code);
  return result.data;
}

function amountFor(cents: number) {
  const whole = Math.floor(cents / 100);
  return { currency_code: "USD", value: `${whole}.${String(cents % 100).padStart(2, "0")}` };
}

function checkAmount(amount: z.infer<typeof amountSchema>, cents: number) {
  const [whole, decimal = ""] = amount.value.split(".");
  if (BigInt(whole) * BigInt(100) + BigInt(decimal.padEnd(2, "0")) !== BigInt(cents)) {
    throw new PayPalSandboxError("paypal_amount_mismatch");
  }
}

function orderDetails(raw: unknown, id: string, quote: Quote, fromRead: boolean) {
  const order = checked(orderResponse, raw, "paypal_invalid_order");
  const [unit] = order.purchase_units;
  if (order.id !== id || unit.reference_id !== quote.reference ||
      (fromRead && (order.intent !== "AUTHORIZE" || !unit.amount))) {
    throw new PayPalSandboxError("paypal_order_mismatch");
  }
  if (unit.amount) checkAmount(unit.amount, quote.amountCents);
  return order;
}

function transactionDetails(order: Order, quote: Quote) {
  const { payments } = order.purchase_units[0];
  const authorization = payments?.authorizations?.[0];
  const capture = payments?.captures?.[0];
  if (authorization) checkAmount(authorization.amount, quote.amountCents);
  if (capture) checkAmount(capture.amount, quote.amountCents);
  return {
    orderId: order.id,
    status: order.status,
    authorization: authorization ? { id: authorization.id, status: authorization.status } : null,
    capture: capture ? { id: capture.id, status: capture.status } : null,
  };
}

function approvalUrl(raw: string | undefined, id: string) {
  try {
    const url = new URL(raw ?? "");
    if (url.origin === checkoutOrigin && !url.username && !url.password && !url.hash &&
        url.pathname === "/checkoutnow" && url.searchParams.getAll("token").length === 1 &&
        url.searchParams.get("token") === id) return url.href;
  } catch { /* An untrusted or missing URL is rejected below. */ }
  throw new PayPalSandboxError("paypal_approval_url_invalid");
}

export class PayPalSandbox {
  readonly #credentials: string;
  readonly #returnOrigin: string;

  constructor(config: { clientId?: string; clientSecret?: string; returnOrigin?: string }) {
    const clientId = config.clientId?.trim();
    const secret = config.clientSecret?.trim();
    if (!clientId || !secret || !/^[a-zA-Z0-9_-]+$/.test(clientId) || !/^[a-zA-Z0-9_-]+$/.test(secret)) {
      throw new PayPalSandboxError("paypal_sandbox_credentials_required");
    }
    let origin: URL;
    try { origin = new URL(config.returnOrigin ?? ""); }
    catch { throw new PayPalSandboxError("paypal_sandbox_https_origin_required"); }
    if (origin.protocol !== "https:" || origin.username || origin.password ||
        origin.pathname !== "/" || origin.search || origin.hash) {
      throw new PayPalSandboxError("paypal_sandbox_https_origin_required");
    }
    this.#credentials = btoa(`${clientId}:${secret}`);
    this.#returnOrigin = origin.origin;
  }

  async #request(path: string, options: RequestInit) {
    try {
      const response = await fetch(apiOrigin + path, {
        ...options, redirect: "error", signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new PayPalSandboxError(`paypal_http_${response.status}`);
      }
      return await response.json();
    } catch (error) {
      if (error instanceof PayPalSandboxError) throw error;
      throw new PayPalSandboxError("paypal_response_unavailable");
    }
  }

  async #authenticate() {
    const raw = await this.#request("/v1/oauth2/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${this.#credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    return checked(z.object({ access_token: z.string().regex(/^[a-zA-Z0-9._~-]+$/) }),
      raw, "paypal_invalid_token_response").access_token;
  }

  async #api(token: string, path: string, mutation?: { requestId: string; body: object }) {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (!mutation) return this.#request(path, { headers });
    return this.#request(path, {
      method: "POST",
      headers: {
        ...headers, "Content-Type": "application/json",
        "PayPal-Request-Id": mutation.requestId, Prefer: "return=representation",
      },
      body: JSON.stringify(mutation.body),
    });
  }

  async create(quote: Quote, shipping: Shipping, requestId: string) {
    const expected = checked(quoteSchema, quote, "paypal_invalid_quote");
    const address = checked(shippingSchema, shipping, "paypal_invalid_shipping");
    const key = checked(uuid, requestId, "paypal_invalid_request_id");
    const token = await this.#authenticate();
    const raw = await this.#api(token, ordersPath, {
      requestId: key,
      body: {
        intent: "AUTHORIZE",
        purchase_units: [{
          reference_id: expected.reference,
          amount: amountFor(expected.amountCents),
          shipping: {
            name: { full_name: address.fullName },
            address: {
              address_line_1: address.street, address_line_2: address.unit,
              admin_area_2: address.city, admin_area_1: address.region,
              postal_code: address.postal, country_code: address.country,
            },
          },
        }],
        payment_source: {
          paypal: {
            experience_context: {
              shipping_preference: "SET_PROVIDED_ADDRESS", user_action: "CONTINUE",
              return_url: `${this.#returnOrigin}/?paypal-sandbox=return`,
              cancel_url: `${this.#returnOrigin}/?paypal-sandbox=cancel`,
            },
          },
        },
      },
    });
    const result = checked(z.object({
      id: providerId,
      status: z.enum(["CREATED", "PAYER_ACTION_REQUIRED"]),
      links: z.array(z.object({ rel: z.string(), href: z.string(), method: z.string().optional() })),
    }), raw, "paypal_invalid_create_response");
    const link = result.links.find(({ rel, method }) =>
      (rel === "approve" || rel === "payer-action") && (!method || method === "GET"));
    return { orderId: result.id, approvalUrl: approvalUrl(link?.href, result.id) };
  }

  async #readOrder(token: string, id: string, quote: Quote) {
    return orderDetails(await this.#api(token, `${ordersPath}/${id}`), id, quote, true);
  }

  async inspect(orderId: string, quote: Quote) {
    const id = checked(providerId, orderId, "paypal_invalid_order_id");
    const expected = checked(quoteSchema, quote, "paypal_invalid_quote");
    const token = await this.#authenticate();
    return transactionDetails(await this.#readOrder(token, id, expected), expected);
  }

  async authorize(orderId: string, quote: Quote, requestId: string) {
    const id = checked(providerId, orderId, "paypal_invalid_order_id");
    const expected = checked(quoteSchema, quote, "paypal_invalid_quote");
    const key = checked(uuid, requestId, "paypal_invalid_request_id");
    const token = await this.#authenticate();
    const previous = transactionDetails(await this.#readOrder(token, id, expected), expected);
    if (previous.authorization) return previous;
    if (previous.status !== "APPROVED" || previous.capture) throw new PayPalSandboxError("paypal_not_approved");
    const raw = await this.#api(token, `${ordersPath}/${id}/authorize`, { requestId: key, body: {} });
    const authorized = transactionDetails(orderDetails(raw, id, expected, false), expected);
    if (!authorized.authorization) throw new PayPalSandboxError("paypal_authorization_unconfirmed");
    return authorized;
  }

  async capture(orderId: string, quote: Quote, requestId: string) {
    const id = checked(providerId, orderId, "paypal_invalid_order_id");
    const expected = checked(quoteSchema, quote, "paypal_invalid_quote");
    const key = checked(uuid, requestId, "paypal_invalid_request_id");
    const token = await this.#authenticate();
    const previous = transactionDetails(await this.#readOrder(token, id, expected), expected);
    if (previous.capture) return previous;
    if (previous.status !== "COMPLETED" || previous.authorization?.status !== "CREATED") {
      throw new PayPalSandboxError("paypal_authorization_not_capturable");
    }
    const authorizationId = previous.authorization.id;
    const authorizationPath = `/v2/payments/authorizations/${authorizationId}`;
    const authorization = checked(transactionSchema, await this.#api(token, authorizationPath),
      "paypal_invalid_authorization");
    if (authorization.id !== authorizationId || authorization.status !== "CREATED") {
      throw new PayPalSandboxError("paypal_authorization_not_capturable");
    }
    checkAmount(authorization.amount, expected.amountCents);
    const raw = await this.#api(token, `${authorizationPath}/capture`, {
      requestId: key, body: { amount: amountFor(expected.amountCents), final_capture: true },
    });
    const capture = checked(captureSchema, raw, "paypal_capture_unconfirmed");
    checkAmount(capture.amount, expected.amountCents);
    return { ...previous, capture: { id: capture.id, status: capture.status } };
  }
}
