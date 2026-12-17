import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { register } from "node:module";
import { test } from "node:test";
import { createDatabase, insertOrder, insertProduct } from "./commerce-db-fixture.mjs";
import { createD1Adapter } from "./commerce-d1-fixture.mjs";
import { env } from "./commerce-test-env.mjs";

register("./commerce-module-loader.mjs", import.meta.url);
const { savePaymentSettings, getPaymentWorkspace } = await import("../backend/api/db/payment-settings.ts");
const { getAdminOrderDetail, reviewOrder } = await import("../backend/api/db/admin-commerce.ts");
const { reconcileOrderPayment } = await import("../backend/api/services/stripe-order-payment.ts");
const buyerRoute = await import("../web/app/api/v1/payments/stripe/route.ts");
const webhookRoute = await import("../web/app/api/v1/payments/stripe/webhook/route.ts");

const owner = "live-stripe-fixture";
const email = "buyer@example.test";
const orderNumber = "MW-13579";
const modeKey = "sk_live_fixture";
const signatureKey = "whsec_fixture";
const origin = "https://store.example.test";

async function fixture(t, { withStock = 3, enable = true } = {}) {
  const db = createDatabase();
  Object.assign(env, { DB: createD1Adapter(db), STORE_OWNER_ID: owner, STOREFRONT_URL: origin,
    STRIPE_LIVE_SECRET_KEY: modeKey, STRIPE_LIVE_WEBHOOK_SECRET: signatureKey });
  t.after(() => {
    db.close();
    for (const key of ["DB", "STORE_OWNER_ID", "STOREFRONT_URL", "STRIPE_LIVE_SECRET_KEY",
      "STRIPE_LIVE_WEBHOOK_SECRET", "MIOVA_MAINTENANCE"]) delete env[key];
  });
  insertProduct(db, { owner_id: owner, sku: "PAY-01", reserved: 0, stock: withStock,
    status: "active", name: "Fixture item", storefront_id: "payment-fixture",
    category: "home", image: "/products/kumo.webp", price_cents: 2000, shipping_weight_grams: 500 });
  const order = {
    owner_id: owner, order_number: orderNumber, customer_email: email,
    destination: "Test City, United States", payment_status: "pending", status: "payment_pending", progress: 5,
    line_items_json: JSON.stringify([{ sku: "PAY-01", name: "Fixture item", quantity: 1, priceCents: 2000, fulfillmentMode: "self" }]),
    phone: "+15555550100", shipping_address: "123 Fixture Lane", postal_code: "12345",
    amount_cents: 2890, shipping_cents: 890, delivery_method: "standard",
  };
  insertOrder(db, order);
  const config = await getPaymentWorkspace(owner);
  await savePaymentSettings(owner, config.version, { ...config.settings, stripeLiveEnabled: enable });
  const sessions = new Map();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (rawUrl, options) => {
    calls++;
    const url = new URL(rawUrl);
    assert.equal(url.origin, "https://api.stripe.com");
    assert.equal(options.headers.Authorization, `Bearer ${modeKey}`);
    if (options.method === "POST") {
      const reference = options.headers["Idempotency-Key"];
      assert.equal(options.body.get("client_reference_id"), reference);
      assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), "2890");
      assert.equal(options.body.get("payment_method_types[0]"), "card");
      assert.match(options.body.get("success_url"), /^https:\/\/store.example.test\/track\?order=MW-\d+&payment=returned$/);
      const existing = [...sessions.values()].find((item) => item.client_reference_id === reference);
      if (existing) return Response.json(existing);
      const id = `cs_live_fixture_${sessions.size + 1}`;
      const value = { id, status: "open", payment_status: "unpaid", livemode: true,
        client_reference_id: reference, amount_total: 2890, currency: "usd", mode: "payment",
        expires_at: Number(options.body.get("expires_at")), url: `https://checkout.stripe.com/c/pay/${id}#hosted` };
      sessions.set(id, value);
      return Response.json(value);
    }
    assert.match(url.pathname, /^\/v1\/checkout\/sessions\/cs_live_/);
    return Response.json(sessions.get(url.pathname.split("/").at(-1)));
  });
  return { db, sessions, order, calls: () => calls,
    current: () => db.prepare("SELECT payment_status,version,review_status FROM orders WHERE order_number=?").get(orderNumber),
    reserved: () => db.prepare("SELECT reserved FROM products WHERE sku='PAY-01'").get().reserved,
  };
}
function pay(number = orderNumber, address = email) {
  return buyerRoute.POST(new Request(origin + "/api/v1/payments/stripe", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ orderNumber: number, email: address }),
  }));
}

function notify(session, { type = "checkout.session.completed", signed = true, old = false } = {}) {
  const body = JSON.stringify({ type, livemode: true, data: { object: { object: "checkout.session", ...session } } });
  const stamp = Math.floor(Date.now() / 1000) - (old ? 1000 : 0);
  const mac = createHmac("sha256", signed ? signatureKey : "incorrect-fixture").update(`${stamp}.${body}`).digest("hex");
  return webhookRoute.POST(new Request(origin + "/api/v1/payments/stripe/webhook", {
    method: "POST", headers: { "Stripe-Signature": `t=${stamp},v1=${mac}` }, body,
  }));
}

test("a configured live Stripe checkout reserves inventory before redirect and pays the original order exactly once", async (t) => {
  const f = await fixture(t);
  assert.equal((await (await buyerRoute.GET()).json()).available, true);
  assert.equal((await pay(orderNumber, "wrong@example.test")).status, 404);
  assert.equal(f.calls(), 0);
  const response = await pay();
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  const session = [...f.sessions.values()][0];
  assert.equal(result.checkoutUrl, session.url);
  assert.equal(f.current().payment_status, "pending");
  assert.equal(f.reserved(), 1);
  assert.equal((await pay()).status, 200);
  assert.equal(f.sessions.size, 1);
  assert.equal((await reviewOrder(owner, orderNumber, f.current().version, "cancel", "Cancel fixture")).code, "payment_in_progress");

  assert.equal((await notify(session, { signed: false })).status, 400);
  assert.equal((await notify(session, { old: true })).status, 400);
  assert.equal((await notify({ ...session, status: "complete", payment_status: "paid" })).status, 200);
  assert.equal(f.current().payment_status, "pending");

  const cfg = await getPaymentWorkspace(owner);
  await savePaymentSettings(owner, cfg.version, { ...cfg.settings, stripeLiveEnabled: false });
  Object.assign(session, { status: "complete", payment_status: "paid" });
  assert.equal((await notify(session)).status, 200);
  assert.equal((await notify(session)).status, 200);
  assert.equal(f.current().payment_status, "paid");
  assert.equal(f.reserved(), 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM admin_order_audit WHERE action='stripe_payment_confirmed'").get().n, 1);
  const review = await reviewOrder(owner, orderNumber, f.current().version, "confirm", "Fixture reviewed");
  assert.equal(review.ok, true, JSON.stringify(review));
  assert.equal(f.current().review_status, "confirmed");
  assert.equal(f.reserved(), 1);
});

test("only Stripe-confirmed expiry releases a reservation and a fresh session can be opened", async (t) => {
  const f = await fixture(t);
  assert.equal((await pay()).status, 200);
  const session = [...f.sessions.values()][0];
  assert.equal((await notify(session, { type: "checkout.session.expired" })).status, 200);
  assert.equal(f.reserved(), 1);
  session.status = "expired";
  assert.equal((await notify(session, { type: "checkout.session.expired" })).status, 200);
  assert.equal(f.reserved(), 0);
  assert.equal(f.current().payment_status, "pending");
  assert.equal((await pay()).status, 200);
  assert.equal(f.sessions.size, 2);
  assert.equal(f.reserved(), 1);
  assert.equal((await notify(session, { type: "checkout.session.expired" })).status, 200);
  assert.equal(f.reserved(), 1);
});

test("Stripe test keys, changed prices and unavailable stock cannot start a payable checkout", async (t) => {
  const f = await fixture(t, { withStock: 0 });
  env.STRIPE_LIVE_SECRET_KEY = "sk_test_fixture";
  assert.equal((await pay()).status, 503);
  assert.equal(f.calls(), 0);
  env.STRIPE_LIVE_SECRET_KEY = modeKey;
  const unavailable = await pay();
  assert.equal(unavailable.status, 409, await unavailable.clone().text());
  assert.equal((await unavailable.json()).checkoutUrl, undefined);
  assert.equal(f.reserved(), 0);
  f.db.prepare("UPDATE products SET stock=1,price_cents=2100,version=version+1").run();
  assert.equal((await pay()).status, 409);
  assert.equal(f.reserved(), 0);
  assert.equal(f.current().payment_status, "pending");
});

test("Stripe webhook refuses a processor amount mismatch and leaves the held order for reconciliation", async (t) => {
  const f = await fixture(t);
  assert.equal((await pay()).status, 200);
  const session = [...f.sessions.values()][0];
  Object.assign(session, { status: "complete", payment_status: "paid", amount_total: 2889 });
  assert.equal((await notify(session)).status, 502);
  assert.equal(f.current().payment_status, "pending");
  assert.equal(f.reserved(), 1);
});

test("Admin manual payment reconciliation releases an expired Stripe hold and unlocks order cancellation", async (t) => {
  const f = await fixture(t);
  assert.equal((await pay()).status, 200);
  const session = [...f.sessions.values()][0];
  assert.equal((await getAdminOrderDetail(owner, orderNumber)).activeCheckout?.provider, "stripe");
  assert.equal((await reviewOrder(owner, orderNumber, f.current().version, "cancel", "Blocked while open")).code, "payment_in_progress");

  // While still open at Stripe, reconciliation keeps stock held.
  const openCheck = await reconcileOrderPayment(owner, orderNumber);
  assert.equal(openCheck.ok, true);
  assert.equal(openCheck.state, "open");
  assert.equal(f.reserved(), 1);

  // Once Stripe marks the session expired, admin reconciliation releases stock and allows cancellation.
  session.status = "expired";
  const expiredCheck = await reconcileOrderPayment(owner, orderNumber);
  assert.equal(expiredCheck.ok, true);
  assert.equal(expiredCheck.state, "expired");
  assert.equal(f.reserved(), 0);
  const cancelled = await reviewOrder(owner, orderNumber, f.current().version, "cancel", "Expired checkout reconciled");
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
});
