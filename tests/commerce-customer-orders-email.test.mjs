import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import { createDatabase, insertOrder, insertProduct } from "./commerce-db-fixture.mjs";
import { createD1Adapter } from "./commerce-d1-fixture.mjs";
import { env } from "./commerce-test-env.mjs";

register("./commerce-module-loader.mjs", import.meta.url);
const ordersHttp = await import("../backend/api/http/orders.ts");
const customerOrdersHttp = await import("../backend/api/http/customer-orders.ts");
const { createShipment, reviewOrder } = await import("../backend/api/db/admin-commerce.ts");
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
