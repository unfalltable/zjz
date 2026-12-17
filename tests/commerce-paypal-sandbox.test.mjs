import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PayPalSandbox } from "../backend/api/paypal-sandbox.mts";

const apiOrigin = "https://api-m.sandbox.paypal.com";
const orderId = "5O190127TN364715T";
const authorizationId = "0AW2184448108334S";
const captureId = "23T524207X938445J";
const orderPath = `/v2/checkout/orders/${orderId}`;
const authorizationPath = `/v2/payments/authorizations/${authorizationId}`;
const quote = { reference: "sandbox-miova-smoke", amountCents: 2995 };
const amount = { currency_code: "USD", value: "29.95" };
const shipping = {
  fullName: "Sandbox Buyer", street: "1 Test Street", city: "San Jose",
  region: "CA", postal: "95131", country: "US",
};
const approvalUrl = `https://www.sandbox.paypal.com/checkoutnow?token=${orderId}`;
const authorized = { id: authorizationId, status: "CREATED", amount };
const captured = { id: captureId, status: "COMPLETED", amount, final_capture: true };

function order(status, payments, fields = {}) {
  return {
    id: orderId, status, intent: "AUTHORIZE",
    purchase_units: [{ reference_id: quote.reference, amount, payments, ...fields }],
    payer: { email_address: "fixture@example.test" },
  };
}

function mockedPayPal(t, handler) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, apiOrigin);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
    const headers = new Headers(init.headers);
    const path = target.pathname;
    if (path === "/v1/oauth2/token") {
      assert.equal(init.method, "POST");
      assert.equal(headers.get("Authorization"), `Basic ${btoa("fixture-id:fixture-secret")}`);
      assert.equal(init.body, "grant_type=client_credentials");
      return Response.json({ access_token: "fixture-access-token" });
    }
    assert.equal(headers.get("Authorization"), "Bearer fixture-access-token");
    const entry = {
      path, method: init.method ?? "GET", requestId: headers.get("PayPal-Request-Id"),
      body: init.body ? JSON.parse(init.body) : null,
    };
    requests.push(entry);
    const result = await handler(entry);
    return result instanceof Response ? result : Response.json(result);
  });
  return {
    paypal: new PayPalSandbox({
      clientId: "fixture-id", clientSecret: "fixture-secret", returnOrigin: "https://store.example.test",
    }),
    requests,
  };
}

test("PayPal sandbox authorizes an approved order and captures it once at the quoted amount", async (t) => {
  let status = "PAYER_ACTION_REQUIRED";
  let payments;
  const { paypal, requests } = mockedPayPal(t, ({ path, method, requestId, body }) => {
    if (path === "/v2/checkout/orders") {
      assert.equal(method, "POST");
      assert.equal(requestId, createKey);
      assert.equal(body.intent, "AUTHORIZE");
      assert.deepEqual(body.purchase_units[0].amount, amount);
      assert.equal(body.purchase_units[0].reference_id, quote.reference);
      assert.equal(body.purchase_units[0].shipping.address.country_code, "US");
      assert.equal(body.payment_source.paypal.experience_context.shipping_preference, "SET_PROVIDED_ADDRESS");
      assert.equal(body.payment_source.paypal.experience_context.return_url, "https://store.example.test/?paypal-sandbox=return");
      return { id: orderId, status, links: [{ href: approvalUrl, rel: "payer-action", method: "GET" }] };
    }
    if (path === orderPath) return order(status, payments);
    if (path === `${orderPath}/authorize`) {
      assert.equal(requestId, authorizeKey);
      status = "COMPLETED";
      payments = { authorizations: [authorized] };
      // PayPal's authorize response can omit purchase_units[].amount and intent.
      return { id: orderId, status, purchase_units: [{ reference_id: quote.reference, payments }] };
    }
    if (path === authorizationPath) return authorized;
    assert.equal(path, `${authorizationPath}/capture`);
    assert.equal(requestId, captureKey);
    assert.deepEqual(body, { amount, final_capture: true });
    payments.captures = [captured];
    return captured;
  });
  const createKey = randomUUID(), authorizeKey = randomUUID(), captureKey = randomUUID();
  assert.deepEqual(await paypal.create(quote, shipping, createKey), { orderId, approvalUrl });
  await assert.rejects(paypal.authorize(orderId, quote, authorizeKey), /paypal_not_approved/);
  status = "APPROVED";
  const authorization = await paypal.authorize(orderId, quote, authorizeKey);
  assert.deepEqual(authorization.authorization, { id: authorizationId, status: "CREATED" });
  assert.equal(authorization.capture, null);
  assert.deepEqual(await paypal.authorize(orderId, quote, authorizeKey), authorization);
  const result = await paypal.capture(orderId, quote, captureKey);
  assert.deepEqual(result.capture, { id: captureId, status: "COMPLETED" });
  assert.deepEqual(await paypal.capture(orderId, quote, captureKey), result);
  assert.deepEqual(await paypal.inspect(orderId, quote), result);
  assert.equal(requests.filter(({ method }) => method === "POST").length, 3);
});

test("authorization refuses a PayPal order with a different reference, amount or currency", async (t) => {
  let fields;
  const { paypal, requests } = mockedPayPal(t, () => order("APPROVED", undefined, fields));
  for (const [field, error] of [
    [{ reference_id: "different-reference" }, /paypal_order_mismatch/],
    [{ amount: { ...amount, value: "29.94" } }, /paypal_amount_mismatch/],
    [{ amount: { ...amount, currency_code: "EUR" } }, /paypal_invalid_order/],
  ]) {
    fields = field;
    await assert.rejects(paypal.authorize(orderId, quote, randomUUID()), error);
  }
  assert.ok(requests.every(({ method }) => method === "GET"));
});

test("sandbox approval rejects live, foreign and mismatched checkout links", async (t) => {
  let href;
  const { paypal } = mockedPayPal(t, () => ({
    id: orderId, status: "CREATED", links: [{ rel: "approve", href }],
  }));
  for (const invalid of [
    approvalUrl.replace("www.sandbox.", "www."),
    approvalUrl.replace("www.sandbox.paypal.com", "sandbox.example.test"),
    approvalUrl.replace(orderId, "ANOTHERORDER"),
  ]) {
    href = invalid;
    await assert.rejects(paypal.create(quote, shipping, randomUUID()), /paypal_approval_url_invalid/);
  }
});

test("capture refuses a pending authorization and a changed amount without posting a capture", async (t) => {
  let authorization = { ...authorized, status: "PENDING" };
  const { paypal, requests } = mockedPayPal(t, ({ path }) =>
    path === orderPath ? order("COMPLETED", { authorizations: [authorization] })
      : { ...authorized, amount: { ...amount, value: "30.00" } });
  await assert.rejects(paypal.capture(orderId, quote, randomUUID()), /paypal_authorization_not_capturable/);
  authorization = authorized;
  await assert.rejects(paypal.capture(orderId, quote, randomUUID()), /paypal_amount_mismatch/);
  assert.ok(requests.every(({ method }) => method === "GET"));
});

test("a timed out capture remains uncertain until PayPal confirms the existing capture", async (t) => {
  let payments = { authorizations: [authorized] };
  const { paypal, requests } = mockedPayPal(t, ({ path }) => {
    if (path === orderPath) return order("COMPLETED", payments);
    if (path === authorizationPath) return authorized;
    payments = { ...payments, captures: [{ ...captured, status: "PENDING" }] };
    throw new Error("upstream connection dropped after capture");
  });
  const key = randomUUID();
  await assert.rejects(paypal.capture(orderId, quote, key), /paypal_response_unavailable/);
  const pending = await paypal.capture(orderId, quote, key);
  assert.deepEqual(pending.capture, { id: captureId, status: "PENDING" });
  assert.equal(requests.filter(({ method }) => method === "POST").length, 1);
  payments.captures[0] = captured;
  assert.equal((await paypal.inspect(orderId, quote)).capture.status, "COMPLETED");
});

test("invalid configuration and identifiers fail before connecting to PayPal", async (t) => {
  const { paypal, requests } = mockedPayPal(t, () => { throw new Error("unexpected request"); });
  assert.throws(() => new PayPalSandbox({}), /paypal_sandbox_credentials_required/);
  await assert.rejects(paypal.create(quote, shipping, "missing-uuid"), /paypal_invalid_request_id/);
  await assert.rejects(paypal.inspect("../../production", quote), /paypal_invalid_order_id/);
  await assert.rejects(paypal.create({ ...quote, amountCents: 0 }, shipping, randomUUID()), /paypal_invalid_quote/);
  assert.deepEqual(requests, []);
});
