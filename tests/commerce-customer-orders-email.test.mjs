import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import { createDatabase, insertOrder, insertProduct } from "./commerce-db-fixture.mjs";
import { createD1Adapter } from "./commerce-d1-fixture.mjs";
import { env } from "./commerce-test-env.mjs";

register("./commerce-module-loader.mjs", import.meta.url);
const ordersHttp = await import("../backend/api/http/orders.ts");
const customerOrdersHttp = await import("../backend/api/http/customer-orders.ts");
const customerAddressHttp = await import("../backend/api/http/customer-address.ts");
const { createShipment, getAdminOverviewStats, reviewOrder, updateAfterSale } = await import("../backend/api/db/admin-commerce.ts");
const { saveCarrier } = await import("../backend/api/db/shipping.ts");
const { orderEmailConfigured, sendOrderPaidEmail } = await import("../backend/api/services/order-email.ts");

const owner = "member-orders-owner";
const origin = "https://store.example.test";
const sessionA = "a".repeat(64);
const sessionB = "b".repeat(64);

function setup(t) {
  const db = createDatabase();
  Object.assign(env, {
    DB: createD1Adapter(db),
    STORE_OWNER_ID: owner,
    STOREFRONT_URL: origin,
    APP_SURFACE: "web",
    MIOVA_RUNTIME: "node",
    ACCOUNT_API_URL: "http://127.0.0.1:3202",
    MIOVA_MAINTENANCE: "false",
  });
  t.after(() => {
    db.close();
    for (const key of [
      "DB", "STORE_OWNER_ID", "STOREFRONT_URL", "APP_SURFACE", "MIOVA_RUNTIME",
      "ACCOUNT_API_URL", "MIOVA_MAINTENANCE", "ACCOUNT_EMAIL_PROVIDER",
      "ACCOUNT_EMAIL_FROM", "RESEND_API_KEY", "ORDER_EMAIL_PROVIDER", "ORDER_EMAIL_FROM",
      "STRIPE_LIVE_SECRET_KEY", "STRIPE_LIVE_WEBHOOK_SECRET",
    ]) delete env[key];
  });
  insertProduct(db, {
    owner_id: owner, sku: "MEM-01", storefront_id: "mem-item", name: "Member Desk Lamp",
    category: "home", image: "/products/kumo.webp", price_cents: 2500, stock: 5, reserved: 0,
    shipping_weight_grams: 500, status: "active",
  });
  return db;
}

function checkoutBody(email) {
  return {
    idempotencyKey: crypto.randomUUID(),
    email,
    firstName: "Alice",
    lastName: "Buyer",
    address: "100 Main St",
    apartment: "",
    city: "Austin",
    region: "TX",
    postal: "78701",
    phone: "+15125550100",
    destination: "US",
    deliveryMethod: "standard",
    marketingOptIn: false,
    website: "",
    items: [{ id: "mem-item", quantity: 1 }],
  };
}

test("logged-in orders bind customer_user_id from HttpOnly session and never expose guest or other users' orders", async (t) => {
  const db = setup(t);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(url).href, "http://127.0.0.1:3202/api/account/me");
    const cookie = new Headers(options.headers).get("cookie");
    if (cookie === `token=${sessionA}`) {
      return Response.json({ success: true, data: { user_id: "1001", email: "alice@example.test", nickname: "Alice" } });
    }
    if (cookie === `token=${sessionB}`) {
      return Response.json({ success: true, data: { user_id: "2002", email: "bob@example.test", nickname: "Bob" } });
    }
    return Response.json({ success: false }, { status: 401 });
  });

  // Unauthenticated access to /api/v1/account/orders is rejected with 401.
  const anonList = await customerOrdersHttp.GET(new Request(`${origin}/api/v1/account/orders`));
  assert.equal(anonList.status, 401);

  // Guest order with alice@example.test must NOT be attached to user 1001.
  const guestRes = await ordersHttp.POST(new Request(`${origin}/api/v1/orders`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(checkoutBody("alice@example.test")),
  }));
  assert.equal(guestRes.status, 200);

  // Authenticated order by user 1001 IS attached to customer_user_id = "1001".
  const memberRes = await ordersHttp.POST(new Request(`${origin}/api/v1/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `miova_customer_session=${sessionA}` },
    body: JSON.stringify(checkoutBody("alice@example.test")),
  }));
  assert.equal(memberRes.status, 200);
  const memberReceipt = await memberRes.json();

  // User 1001 sees ONLY their authenticated order, never the guest order sharing the same email.
  const listA = await customerOrdersHttp.GET(new Request(`${origin}/api/v1/account/orders`, {
    headers: { Cookie: `miova_customer_session=${sessionA}` },
  }));
  assert.equal(listA.status, 200);
  const ordersA = (await listA.json()).orders;
  assert.equal(ordersA.length, 1);
  assert.equal(ordersA[0].orderNumber, memberReceipt.orderNumber);

  // User 2002 sees zero orders.
  const listB = await customerOrdersHttp.GET(new Request(`${origin}/api/v1/account/orders`, {
    headers: { Cookie: `miova_customer_session=${sessionB}` },
  }));
  assert.equal(listB.status, 200);
  assert.deepEqual((await listB.json()).orders, []);
  assert.equal(db.prepare("SELECT count(*) AS n FROM orders").get().n, 2);
});

test("transactional order/paid/shipped emails use Resend when configured and stay non-blocking on failure", async (t) => {
  const db = setup(t);
  assert.equal(orderEmailConfigured(), false);
  Object.assign(env, {
    ACCOUNT_EMAIL_PROVIDER: "resend",
    ACCOUNT_EMAIL_FROM: "orders@pnfall.com",
    RESEND_API_KEY: "re_" + "fixture1234567890",
  });
  assert.equal(orderEmailConfigured(), true);

  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url) === "https://api.resend.com/emails") {
      sent.push(JSON.parse(options.body));
      return Response.json({ id: crypto.randomUUID() });
    }
    return Response.json({ success: false }, { status: 401 });
  });

  // 1. Order saved email
  const saved = await ordersHttp.POST(new Request(`${origin}/api/v1/orders`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(checkoutBody("notify@example.test")),
  }));
  assert.equal(saved.status, 200);
  const receipt = await saved.json();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["notify@example.test"]);
  assert.match(sent[0].subject, new RegExp(receipt.orderNumber));

  // 2. Payment confirmed email
  const paidOk = await sendOrderPaidEmail({
    to: "notify@example.test", orderNumber: receipt.orderNumber, productName: "Member Desk Lamp", amountCents: 3390,
  });
  assert.equal(paidOk, true);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /confirmed your payment/i);

  // 3. Shipment dispatched email
  await saveCarrier(owner, {
    code: "usps", name: "USPS", trackingUrlTemplate: "https://tools.usps.com/go/TrackConfirmAction?tLabels={trackingNumber}",
    enabled: true, expectedVersion: -1,
  });
  insertOrder(db, {
    id: "ship-email-order", owner_id: owner, order_number: "MW-99887766", customer_email: "ship@example.test",
    payment_status: "paid", status: "purchase", review_status: "unreviewed", progress: 22,
    phone: "+15125550100", shipping_address: "100 Main St, Austin, US",
    line_items_json: JSON.stringify([{ sku: "MEM-01", name: "Member Desk Lamp", quantity: 1, priceCents: 2500, fulfillmentMode: "self" }]),
    amount_cents: 3390, shipping_cents: 890,
  });
  assert.equal((await reviewOrder(owner, "MW-99887766", 0, "confirm", "Ready")).ok, true);
  const shipRes = await createShipment(owner, "MW-99887766", 1, {
    fulfillmentMode: "self", carrierCode: "usps", trackingNumber: "9400111899223344556677",
    lines: [{ sku: "MEM-01", quantity: 1 }], note: "Packed",
  });
  assert.equal(shipRes.ok, true, JSON.stringify(shipRes));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].to, ["ship@example.test"]);
  assert.match(sent[2].text, /9400111899223344556677/);
});

test("customer address book isolates saved addresses per user and validates input", async (t) => {
  setup(t);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(url).href, "http://127.0.0.1:3202/api/account/me");
    const cookie = new Headers(options.headers).get("cookie");
    if (cookie === `token=${sessionA}`) return Response.json({ success: true, data: { user_id: "1001", email: "alice@example.test" } });
    if (cookie === `token=${sessionB}`) return Response.json({ success: true, data: { user_id: "2002", email: "bob@example.test" } });
    return Response.json({ success: false }, { status: 401 });
  });

  const anon = await customerAddressHttp.GET(new Request(`${origin}/api/v1/account/address`));
  assert.equal(anon.status, 401);

  const invalidPut = await customerAddressHttp.PUT(new Request(`${origin}/api/v1/account/address`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: `miova_customer_session=${sessionA}` },
    body: JSON.stringify({ firstName: "Alice" }),
  }));
  assert.equal(invalidPut.status, 422);

  const validPut = await customerAddressHttp.PUT(new Request(`${origin}/api/v1/account/address`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: `miova_customer_session=${sessionA}` },
    body: JSON.stringify({
      firstName: "Alice", lastName: "Buyer", destination: "US", address: "100 Main St",
      apartment: "Apt 4B", city: "Austin", region: "TX", postal: "78701", phone: "+15125550100",
    }),
  }));
  assert.equal(validPut.status, 200);

  const getA = await customerAddressHttp.GET(new Request(`${origin}/api/v1/account/address`, {
    headers: { Cookie: `miova_customer_session=${sessionA}` },
  }));
  assert.equal(getA.status, 200);
  const dataA = await getA.json();
  assert.equal(dataA.address.city, "Austin");
  assert.equal(dataA.address.apartment, "Apt 4B");

  const getB = await customerAddressHttp.GET(new Request(`${origin}/api/v1/account/address`, {
    headers: { Cookie: `miova_customer_session=${sessionB}` },
  }));
  assert.equal(getB.status, 200);
  assert.equal((await getB.json()).address, null);
});

test("member self-service cancel, after-sale request, refund closure (external & Stripe API), and overview stats", async (t) => {
  const db = setup(t);
  Object.assign(env, {
    ACCOUNT_EMAIL_PROVIDER: "resend",
    ACCOUNT_EMAIL_FROM: "orders@pnfall.com",
    RESEND_API_KEY: "re_" + "fixture1234567890",
    STRIPE_LIVE_SECRET_KEY: "sk_live_testkey1234567890",
    STRIPE_LIVE_WEBHOOK_SECRET: "whsec_testsecret1234567890",
  });
  const sentEmails = [];
  const stripeRefunds = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const href = String(url);
    if (href === "http://127.0.0.1:3202/api/account/me") {
      const cookie = new Headers(options.headers).get("cookie");
      if (cookie === `token=${sessionA}`) return Response.json({ success: true, data: { user_id: "1001", email: "alice@example.test" } });
      if (cookie === `token=${sessionB}`) return Response.json({ success: true, data: { user_id: "2002", email: "bob@example.test" } });
      return Response.json({ success: false }, { status: 401 });
    }
    if (href === "https://api.resend.com/emails") {
      sentEmails.push(JSON.parse(options.body));
      return Response.json({ id: crypto.randomUUID() });
    }
    if (href === "https://api.stripe.com/v1/checkout/sessions/cs_live_paid_session_1") {
      return Response.json({ id: "cs_live_paid_session_1", livemode: true, payment_intent: "pi_live_123456" });
    }
    if (href === "https://api.stripe.com/v1/refunds") {
      stripeRefunds.push({ body: String(options.body), key: new Headers(options.headers).get("Idempotency-Key") });
      return Response.json({ id: "re_live_987654", status: "succeeded" });
    }
    throw new Error(`Unexpected fetch: ${href}`);
  });

  // 1. Member places unpaid order, other user cannot cancel (404), owner cancels successfully.
  const pendingRes = await ordersHttp.POST(new Request(`${origin}/api/v1/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `miova_customer_session=${sessionA}` },
    body: JSON.stringify(checkoutBody("alice@example.test")),
  }));
  const pendingOrder = await pendingRes.json();

  const wrongUserCancel = await customerOrdersHttp.handleCustomerOrderAction(
    new Request(`${origin}/api/v1/account/orders/${pendingOrder.orderNumber}`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: `miova_customer_session=${sessionB}` },
      body: JSON.stringify({ action: "cancel" }),
    }),
    pendingOrder.orderNumber,
  );
  assert.equal(wrongUserCancel.status, 404);

  const ownerCancel = await customerOrdersHttp.handleCustomerOrderAction(
    new Request(`${origin}/api/v1/account/orders/${pendingOrder.orderNumber}`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: `miova_customer_session=${sessionA}` },
      body: JSON.stringify({ action: "cancel", reason: "Changed mind" }),
    }),
    pendingOrder.orderNumber,
  );
  assert.equal(ownerCancel.status, 200);
  assert.equal(db.prepare("SELECT review_status FROM orders WHERE order_number=?").get(pendingOrder.orderNumber).review_status, "cancelled");

  // 2. Paid & shipped member order -> member requests after-sale -> admin queues refund -> Stripe API execute_refund settles & emails buyer.
  await saveCarrier(owner, {
    code: "usps", name: "USPS", trackingUrlTemplate: "https://tools.usps.com/go/TrackConfirmAction?tLabels={trackingNumber}",
    enabled: true, expectedVersion: -1,
  });
  insertOrder(db, {
    id: "paid-member-ord", owner_id: owner, order_number: "MW-55443322", customer_email: "alice@example.test",
    customer_user_id: "1001", payment_status: "paid", status: "purchase", review_status: "unreviewed", progress: 22,
    phone: "+15125550100", shipping_address: "100 Main St, Austin, US",
    line_items_json: JSON.stringify([{ sku: "MEM-01", name: "Member Desk Lamp", quantity: 1, priceCents: 2500, fulfillmentMode: "self" }]),
    amount_cents: 2500, shipping_cents: 0,
  });
  db.prepare(`INSERT INTO stripe_checkout_attempts(id,owner_id,order_id,amount_cents,state,session_id,expires_at,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    crypto.randomUUID(), owner, "paid-member-ord", 2500, "paid", "cs_live_paid_session_1",
    Math.floor(Date.now() / 1000) + 1800, new Date().toISOString(),
  );
  assert.equal((await reviewOrder(owner, "MW-55443322", 0, "confirm", "OK")).ok, true);
  assert.equal((await createShipment(owner, "MW-55443322", 1, {
    fulfillmentMode: "self", carrierCode: "usps", trackingNumber: "9400111899223344556688",
    lines: [{ sku: "MEM-01", quantity: 1 }], note: "Dispatched",
  })).ok, true);

  // Member submits refund request via self-service API
  const asRes = await customerOrdersHttp.handleCustomerOrderAction(
    new Request(`${origin}/api/v1/account/orders/MW-55443322`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: `miova_customer_session=${sessionA}` },
      body: JSON.stringify({ action: "after_sale", kind: "refund", reason: "Arrived damaged", lines: [{ sku: "MEM-01", quantity: 1 }], amountCents: 2500 }),
    }),
    "MW-55443322",
  );
  assert.equal(asRes.status, 200);
  const caseRow = db.prepare("SELECT id, version FROM after_sales WHERE order_id='paid-member-ord'").get();
  assert.ok(caseRow);
  assert.equal((await updateAfterSale(owner, caseRow.id, caseRow.version, { action: "approve", note: "Approved" })).ok, true);
  assert.equal((await updateAfterSale(owner, caseRow.id, caseRow.version + 1, { action: "queue_refund", note: "Queued" })).ok, true);

  // Plain "close" is still rejected on refund_pending
  const fakeClose = await updateAfterSale(owner, caseRow.id, caseRow.version + 2, { action: "close", note: "Try bypass" });
  assert.equal(fakeClose.ok, false);

  // Stats show 1 pending refund case & 1 paid order & 1 low-stock active product (stock=4 <= 5)
  const statsBefore = await getAdminOverviewStats(owner);
  assert.equal(statsBefore.pendingRefundCases, 1);
  assert.equal(statsBefore.paidOrders, 1);
  assert.equal(statsBefore.activeProducts, 1);
  assert.equal(statsBefore.lowStockProducts, 1);

  // Execute live refund via Stripe API
  const refunded = await updateAfterSale(owner, caseRow.id, caseRow.version + 2, { action: "execute_refund", note: "Stripe API refund" });
  assert.equal(refunded.ok, true, JSON.stringify(refunded));
  assert.equal(stripeRefunds.length, 1);
  assert.match(stripeRefunds[0].key, /^r[a-f0-9]{31}$/);
  assert.equal(db.prepare("SELECT payment_status FROM orders WHERE id='paid-member-ord'").get().payment_status, "refunded");
  const closedCase = db.prepare("SELECT status, provider_refund_id, refund_provider FROM after_sales WHERE id=?").get(caseRow.id);
  assert.equal(closedCase.status, "closed");
  assert.equal(closedCase.provider_refund_id, "re_live_987654");
  assert.equal(closedCase.refund_provider, "stripe");
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(sentEmails.some((e) => e.to[0] === "alice@example.test" && /re_live_987654/.test(e.text)));
});
