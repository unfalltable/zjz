import assert from "node:assert/strict";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { register } from "node:module";
import { test } from "node:test";
import { createDatabase, insertOrder, insertProduct } from "./commerce-db-fixture.mjs";
import { createD1Adapter } from "./commerce-d1-fixture.mjs";
import { env } from "./commerce-test-env.mjs";

register("./commerce-module-loader.mjs", import.meta.url);
const { savePaymentSettings, getPaymentWorkspace } = await import("../backend/api/db/payment-settings.ts");
const { getAdminOrderDetail, reviewOrder } = await import("../backend/api/db/admin-commerce.ts");
const { reconcileExpiredCheckouts, reconcileOrderPayment } = await import("../backend/api/services/stripe-order-payment.ts");
const trackingRoute = await import("../backend/api/http/tracking.ts");
const stripeRoute = await import("../web/app/api/v1/payments/stripe/route.ts");
const buyerRoute = await import("../web/app/api/v1/payments/waffo/route.ts");
const webhookRoute = await import("../web/app/api/v1/payments/waffo/webhook/route.ts");

const owner = "live-waffo-fixture";
const email = "buyer@example.test";
const orderNumber = "MW-13579";
const modeKey = "sk_live_fixture";
const signatureKey = "whsec_fixture";
const origin = "https://store.example.test";

async function fixture(t, { withStock = 3, enable = true } = {}) {
  const db = createDatabase();
  const merchant = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const gateway = generateKeyPairSync("rsa", { modulusLength: 2048 });
  Object.assign(env, { WAFFO_ENVIRONMENT: "PRODUCTION", WAFFO_API_KEY: "fixture", WAFFO_MERCHANT_ID: "shop",
    WAFFO_PRIVATE_KEY: merchant.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    WAFFO_PUBLIC_KEY: gateway.publicKey.export({ type: "spki", format: "der" }).toString("base64") });
  Object.assign(env, { DB: createD1Adapter(db), STORE_OWNER_ID: owner, STOREFRONT_URL: origin,
    STRIPE_LIVE_SECRET_KEY: modeKey, STRIPE_LIVE_WEBHOOK_SECRET: signatureKey });
  t.after(() => {
    db.close();
    for (const key of Object.keys(env)) if (key.startsWith("WAFFO_")) delete env[key];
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
  await savePaymentSettings(owner, config.version, { ...config.settings, stripeLiveEnabled: true, waffoLiveEnabled: enable });
  const payment = { acquiringOrderId: "waffoFixture", orderStatus: "PAY_IN_PROGRESS",
    orderAction: JSON.stringify({ webUrl: "https://checkout.waffo.com/pay/fixture" }) };
  const requests = [];
  const options = { unsigned: false, timeout: false };
  const signature = raw => sign("sha256", Buffer.from(raw), gateway.privateKey).toString("base64");
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(new URL(url).origin, "https://api.waffo.com");
    const params = JSON.parse(request.body);
    assert.ok(verify("sha256", Buffer.from(request.body), merchant.publicKey, Buffer.from(new Headers(request.headers).get("x-signature"), "base64")));
    if (url.endsWith("/create")) {
      requests.push(params);
      assert.equal(params.orderAmount, "28.90");
      assert.equal(params.orderCurrency, "USD");
      assert.equal(params.merchantInfo.merchantId, "shop");
      assert.equal(params.notifyUrl, origin + "/api/v1/payments/waffo/webhook");
      assert.match(params.paymentRequestId, /^w[0-9a-f]{31}$/);
      Object.assign(payment, { paymentRequestId: params.paymentRequestId, merchantOrderId: params.merchantOrderId,
        orderAmount: params.orderAmount, orderCurrency: params.orderCurrency });
      if (options.timeout) throw new Error("simulated timeout");
    } else {
      assert.ok(url.endsWith("/inquiry"));
      assert.equal(params.acquiringOrderId, payment.acquiringOrderId);
    }
    const raw = JSON.stringify({ code: "0", data: payment });
    return new Response(raw, { headers: options.unsigned ? {} : { "x-signature": signature(raw) } });
  });
  return { db, requests, options, payment, merchant,
    status: () => db.prepare("SELECT payment_status FROM orders").get().payment_status,
    reserved: () => db.prepare("SELECT reserved FROM products WHERE sku='PAY-01'").get().reserved,
    notify: (valid = true) => {
      const body = JSON.stringify({ eventType: "PAYMENT_NOTIFICATION", result: { ...payment, orderStatus: "PAY_SUCCESS" } });
      return webhookRoute.POST(new Request(origin + "/api/v1/payments/waffo/webhook",
        { method: "POST", headers: { "x-signature": signature(valid ? body : "invalid") }, body }));
    },
  };
}

function pay(route = buyerRoute) {
  return route.POST(new Request(origin + "/api/v1/payments/waffo", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ orderNumber, email }),
  }));
}

test("Waffo validates signed inquiry, locks inventory once and reconciles repeated notices after checkout is disabled", async t => {
  const f = await fixture(t);
  assert.equal((await (await buyerRoute.GET()).json()).available, true);
  assert.equal((await (await pay()).json()).checkoutUrl, "https://checkout.waffo.com/pay/fixture");
  assert.equal((await pay()).status, 200);
  assert.equal((await pay(stripeRoute)).status, 409);
  assert.equal(f.requests.length, 1);
  assert.equal(f.reserved(), 1);
  assert.equal((await f.notify(false)).status, 400);
  assert.equal((await f.notify()).status, 503);
  assert.equal(f.status(), "pending");
  const workspace = await getPaymentWorkspace(owner);
  await savePaymentSettings(owner, workspace.version, { ...workspace.settings, waffoLiveEnabled: false });
  f.payment.orderStatus = "PAY_SUCCESS";
  for (const change of [{ orderAmount: "28.91" }, { orderCurrency: "CAD" }, { merchantOrderId: "MW-12345" }]) {
    const old = { ...f.payment };
    Object.assign(f.payment, change);
    assert.equal((await f.notify()).status, 502);
    assert.equal(f.status(), "pending");
    Object.assign(f.payment, old);
  }
  const ack = await f.notify();
  assert.equal(ack.status, 200);
  assert.ok(verify("sha256", Buffer.from(await ack.text()), f.merchant.publicKey, Buffer.from(ack.headers.get("x-signature"), "base64")));
  assert.equal((await f.notify()).status, 200);
  assert.equal(f.status(), "paid");
  assert.equal(f.reserved(), 1);
});

test("Waffo reuses the same reference after timeout, rejects unsigned responses and releases confirmed closures", async t => {
  const f = await fixture(t);
  f.options.timeout = true;
  assert.equal((await pay()).status, 502);
  f.options.timeout = false;
  f.options.unsigned = true;
  assert.equal((await pay()).status, 502);
  assert.equal(f.reserved(), 0);
  f.options.unsigned = false;
  assert.equal((await pay()).status, 200);
  assert.equal(new Set(f.requests.map(r => r.paymentRequestId)).size, 1);
  f.payment.orderStatus = "ORDER_CLOSE";
  assert.equal((await f.notify()).status, 200);
  assert.equal(f.reserved(), 0);
  assert.equal(f.status(), "pending");
});

test("Waffo blocks disabled or sandbox credentials, foreign URLs and low stock", async t => {
  const f = await fixture(t, { withStock: 0 });
  env.WAFFO_ENVIRONMENT = "SANDBOX";
  assert.equal((await pay()).status, 503);
  env.WAFFO_ENVIRONMENT = "PRODUCTION";
  f.payment.orderAction = JSON.stringify({ webUrl: "https://checkout.waffo.com.example.test/pay" });
  assert.equal((await pay()).status, 409);
  f.payment.orderAction = JSON.stringify({ webUrl: "https://checkout.waffo.com/pay" });
  assert.equal((await pay()).status, 409);
  assert.equal(f.reserved(), 0);
});

test("Waffo exposes active checkout to admin, reconciles expired holds and syncs via public track API", async t => {
  const f = await fixture(t);
  assert.equal((await pay()).status, 200);
  const detail = await getAdminOrderDetail(owner, orderNumber);
  assert.equal(detail.activeCheckout?.provider, "waffo");
  assert.equal(detail.activeCheckout?.state, "open");
  assert.equal((await reviewOrder(owner, orderNumber, detail.version, "cancel", "Cannot cancel while open")).code, "payment_in_progress");

  // Backdate expiry so the background sweeper picks up this open attempt and releases stock on ORDER_CLOSE.
  f.db.prepare("UPDATE stripe_checkout_attempts SET expires_at = ? WHERE owner_id = ?").run(Math.floor(Date.now() / 1000) - 60, owner);
  f.payment.orderStatus = "ORDER_CLOSE";
  const swept = await reconcileExpiredCheckouts(owner, 5);
  assert.equal(swept.checked, 1);
  assert.equal(swept.expired, 1);
  assert.equal(f.reserved(), 0);
  const afterSweep = await getAdminOrderDetail(owner, orderNumber);
  assert.equal(afterSweep.activeCheckout, null);

  // Open a new session, pay on Waffo without webhook, and confirm /api/v1/orders/track syncs paid status.
  f.payment.orderStatus = "PAY_IN_PROGRESS";
  f.payment.acquiringOrderId = "waffoFixture2";
  assert.equal((await pay()).status, 200);
  assert.equal(f.reserved(), 1);
  f.payment.orderStatus = "PAY_SUCCESS";
  const tracked = await trackingRoute.POST(new Request(origin + "/api/v1/orders/track", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderNumber, email }),
  }));
  assert.equal(tracked.status, 200);
  assert.equal((await tracked.json()).order.paymentStatus, "paid");
  assert.equal(f.status(), "paid");
  const manual = await reconcileOrderPayment(owner, orderNumber);
  assert.equal(manual.ok, true);
  assert.equal(manual.state, "paid");
});
