import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { encodeReply } from "react-server-dom-webpack/client.node";
import { openSqliteD1 } from "../../backend/api/runtime/selfhost/db.mjs";
import { migrateSelfhostDatabase } from "../../backend/api/runtime/selfhost/migrate.mjs";
import { insertOrder, insertProduct } from "../../tests/commerce-db-fixture.mjs";

// Run after build:selfhost. This tests the real production Flight/Server Action
// boundary, not mocks or a public deployment. It creates its own temporary DB.
const root = fileURLToPath(new URL("../../", import.meta.url));
const directory = mkdtempSync(path.join(tmpdir(), "miova-admin-wire-"));
const filename = path.join(directory, "commerce.sqlite");
const built = path.join(root, "backend/backend_web/dist-node/server/_next/static");
const owner = "production-wire-fixture-owner";
const username = "wire-fixture-admin";
const password = randomBytes(32).toString("hex");
const auth = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
const idle = { kind: "idle", message: "", eventId: 0 };
const supplierUrl = "https://www.amazon.com/dp/MIOVA-FIXTURE";
const buyerEmail = "wire-buyer@example.com";
const children = new Map();
let reader;
let logs = "";
const deadline = new AbortController();
const overallTimeout = setTimeout(() => deadline.abort(new Error("Production administration workflow verification exceeded its 120-second deadline.")), 120_000);

function withinDeadline(promise) {
  deadline.signal.throwIfAborted();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(deadline.signal.reason);
    deadline.signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => deadline.signal.removeEventListener("abort", onAbort));
}
async function request(url, options = {}, timeoutMs = 15_000) {
  deadline.signal.throwIfAborted();
  // Keep the same signal active until the entire body is read, not just headers.
  const signal = AbortSignal.any([deadline.signal, AbortSignal.timeout(timeoutMs)]);
  const response = await fetch(url, { ...options, signal });
  const body = await response.text();
  return { status: response.status, headers: response.headers, body };
}

function data(values) {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) value.forEach((item) => form.append(key, String(item)));
    else form.set(key, String(value));
  }
  return form;
}
async function unusedPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolve); });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
async function startSurface(surface, extraEnv = {}, preload) {
  const port = await unusedPort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR)$/i.test(name)));
  Object.assign(env, {
    PORT: String(port), STORE_OWNER_ID: owner, MIOVA_SQLITE_PATH: filename,
    STOREFRONT_URL: "https://store.example.test", MIOVA_ADMIN_USERNAME: username,
    MIOVA_ADMIN_EMAIL: "wire-admin@example.test", MIOVA_ADMIN_PASSWORD_SHA256: createHash("sha256").update(password).digest("hex"),
  }, extraEnv);
  const args = preload ? ["--import", pathToFileURL(preload).href] : [];
  const child = spawn(process.execPath, [...args, path.join(root, "scripts/selfhost/start.mjs"), "--surface", surface], {
    cwd: directory, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env,
  });
  children.set(child, new Promise((resolve) => child.once("close", resolve)));
  child.once("error", (error) => deadline.abort(error));
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => {
    logs = (logs + String(chunk)).slice(-20_000);
  });
  return { base: `http://127.0.0.1:${port}`, child };
}

async function stopSurface(child) {
  if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  const stopped = children.get(child);
  const force = setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  try { await stopped; } finally { clearTimeout(force); }
  children.delete(child);
}

async function waitFor(child, check, description) {
  for (let attempt = 0; attempt < 75; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Production fixture exited: ${logs}`);
    if (await check()) return;
    await delay(200, undefined, { signal: deadline.signal });
  }
  throw new Error(`${description}: ${logs}`);
}

async function responds(url, options) {
  try { return (await request(url, options, 1000)).status === 200; }
  catch { deadline.signal.throwIfAborted(); return false; }
}

function setup() {
  const adapter = openSqliteD1(filename);
  try {
    migrateSelfhostDatabase(adapter);
    insertProduct(adapter.database, { owner_id: owner, id: "wire-product", sku: "WIRE-01", name: "Wire desk organizer",
      storefront_id: "wire-organizer", category: "home", image: "/products/kumo.webp", price_cents: 2000,
      stock: 20, reserved: 0, shipping_weight_grams: 1250, status: "active" });
    const words = { en: "Wire travel pouch", zh: "测试旅行收纳袋", es: "Bolsa de viaje de prueba" };
    insertProduct(adapter.database, { owner_id: owner, id: "wire-pouch-group", sku: "WIRE-GROUP",
      storefront_id: "wire-pouch-group", name: words.en, category: "wear", image: "/products/loop.webp", price_cents: 1000,
      stock: 0, reserved: 0, default_fulfillment: "supplier", status: "active",
      variant_attributes_json: '{"Color":"Blue"}', variant_signature: '[["Color","Blue"]]',
      metadata_json: JSON.stringify({ color: "blue", badge: words, description: words, detail: words,
        shippingDestinations: ["US"], supplierProductUrl: supplierUrl }) });
    insertProduct(adapter.database, { owner_id: owner, id: "wire-product-two", sku: "WIRE-02", name: words.en,
      storefront_id: "wire-pouch", category: "wear", image: "/products/loop.webp", price_cents: 1000,
      stock: 30, reserved: 0, shipping_weight_grams: 300, default_fulfillment: "supplier", status: "active",
      product_group_id: "wire-pouch-group", variant_attributes_json: '{"Color":"Red"}', variant_signature: '[["Color","Red"]]' });
    insertOrder(adapter.database, {
      owner_id: owner, id: "wire-unpaid-order", order_number: "MW-00001", idempotency_key: "wire-unpaid",
      customer_email: buyerEmail, phone: "+15555550123", postal_code: "10001",
      shipping_address: "1 Fixture Street, New York, NY, 10001, US", payment_status: "pending", status: "payment_pending",
      line_items_json: JSON.stringify([{ sku: "WIRE-02", name: words.en, quantity: 2, priceCents: 1000, fulfillmentMode: "supplier" }]),
    });
  } finally { adapter.close(); }
}

try {
  await withinDeadline((async () => {
  assert.ok(existsSync(built), "Build the standalone administration surface before this wire test.");
  const actionFile = readdirSync(built).find((name) => /^admin-actions-[^/]+\.js$/.test(name));
  assert.ok(actionFile, "The production bundle must include its own Server Action references.");
  const source = readFileSync(path.join(built, actionFile), "utf8");
  const moduleId = source.match(/,\s*[`"]([a-f0-9]+)[`"],\s*[`"]reviewOrderAction[`"]/)?.[1];
  assert.ok(moduleId, "Read the Server Action module ID from the current built references, never hardcode it.");
  setup();
  const { base, child } = await startSurface("admin");
  const origin = base;
  const trustedHost = new URL(base).host;
  const headers = { Host: trustedHost, Authorization: auth };
  await waitFor(child, () => responds(`${base}/ops`, { headers }), "Production administration did not become ready");

  const stripeFixture = path.join(directory, "stripe-fixture.mjs");
  const stripeReceived = path.join(directory, "stripe-payment-received");
  writeFileSync(stripeFixture, `
    import { existsSync } from "node:fs";
    const fetchReal = globalThis.fetch;
    const endpoint = "https://api.stripe.com/v1/checkout/sessions";
    let session;
    globalThis.fetch = async (url, init) => {
      const target = String(url);
      if (!target.startsWith("https://api.stripe.com/")) return fetchReal(url, init);
      if (target === endpoint && init?.method === "POST") {
        const payload = new URLSearchParams(init.body);
        session = {
          id: "cs_live_wire", livemode: true, mode: "payment", currency: "usd",
          client_reference_id: payload.get("client_reference_id"), expires_at: Number(payload.get("expires_at")),
          amount_total: Number(payload.get("line_items[0][price_data][unit_amount]")),
          status: "open", payment_status: "unpaid", url: "https://checkout.stripe.com/c/pay/cs_live_wire",
        };
        return Response.json(session);
      }
      if (target === endpoint + "/cs_live_wire" && session) {
        return Response.json(existsSync(${JSON.stringify(stripeReceived)})
          ? { ...session, status: "complete", payment_status: "paid" } : session);
      }
      return new Response(null, { status: 404 });
    };
  `);
  const stripeSigningFixture = "whsec_production_workflow_fixture";
  const web = await startSurface("web", {
    STRIPE_LIVE_SECRET_KEY: "sk_live_production_workflow_fixture",
    STRIPE_LIVE_WEBHOOK_SECRET: stripeSigningFixture,
  }, stripeFixture);
  await waitFor(web.child, () => responds(`${web.base}/api/v1/catalog`), "Production storefront did not become ready");
  async function liveStripeAvailable() {
    const response = await request(`${web.base}/api/v1/payments/stripe`);
    assert.equal(response.status, 200);
    return JSON.parse(response.body).available;
  }
  assert.equal(await liveStripeAvailable(), false);
  async function submit(endpoint, input) {
    const response = await request(`${web.base}/api/v1/${endpoint}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    });
    return { status: response.status, body: JSON.parse(response.body) };
  }
  async function adminOrder(number) {
    const response = await request(`${base}/api/admin/orders/${number}`, { headers });
    assert.equal(response.status, 200);
    return JSON.parse(response.body).order;
  }
  const payments = `${base}/api/admin/payments`;
  assert.equal((await request(`${web.base}/api/admin/payments`, { headers })).status, 404);
  assert.equal((await request(payments)).status, 401);
  const initialPayments = await request(payments, { headers });
  assert.equal(initialPayments.status, 200);
  const available = JSON.parse(initialPayments.body).workspace;
  assert.equal(available.version, 0);
  assert.ok(Object.values(available.providers).every((provider) => !provider.configured && provider.test === null));
  const paymentSettings = { ...available.settings, merchantType: "us_individual", stripeLiveEnabled: true,
    channels: { ...available.settings.channels, stripe: { sandboxEnabled: true, onboarding: "submitted" } },
  };
  const updatePayments = (payload, source = origin) => request(payments, { method: "POST", headers: {
    ...headers, "Content-Type": "application/json", Origin: source,
  }, body: JSON.stringify(payload) });
  const save = { action: "save", version: 0, settings: paymentSettings };
  assert.equal((await updatePayments(save, "https://cross-origin.example")).status, 403);
  const savedPayments = await updatePayments(save);
  assert.equal(savedPayments.status, 200, savedPayments.body);
  assert.deepEqual(JSON.parse(savedPayments.body).workspace.settings, paymentSettings);
  assert.equal(await liveStripeAvailable(), true);
  assert.equal((await updatePayments(save)).status, 409, "An older settings form must not overwrite the saved settings.");
  assert.equal((await updatePayments({ action: "start", provider: "stripe" })).status, 503, "No credentials means no provider request.");
  assert.equal(JSON.parse((await request(payments, { headers })).body).workspace.version, 1);

  reader = new DatabaseSync(filename, { readOnly: true });
  const row = (number) => reader.prepare("SELECT * FROM orders WHERE owner_id=? AND order_number=?").get(owner, number);
  const stock = () => reader.prepare("SELECT stock,reserved FROM products WHERE owner_id=? AND sku='WIRE-01'").get(owner);
  const auditCount = () => reader.prepare("SELECT count(*) AS n FROM admin_order_audit").get().n;
  async function action(name, form, expectedKind = "success", additionalHeaders = {}) {
    const response = await request(`${base}/ops`, { method: "POST", headers: {
      ...headers, Origin: origin, Accept: "text/x-component", "Next-Action": `${moduleId}#${name}`, ...additionalHeaders,
    }, body: await encodeReply([idle, form]) });
    const text = response.body;
    assert.equal(response.status, 200, `${name}: ${text.slice(0, 1500)}`);
    assert.match(response.headers.get("content-type") ?? "", /text\/x-component/);
    assert.doesNotMatch(text, /(?:^|\n)[0-9a-f]+:E\{/, `${name} must not serialize an RSC error/digest`);
    const rootRow = text.split("\n").find((line) => line.startsWith("0:{"));
    assert.ok(rootRow, `${name} must return a Flight root model`);
    const model = JSON.parse(rootRow.slice(2));
    assert.equal(model.returnValue?.ok, true, `${name}: ${rootRow}`);
    assert.equal(model.returnValue.data.kind, expectedKind, `${name}: ${JSON.stringify(model.returnValue.data)}`);
    const reload = await request(`${base}/ops`, { headers });
    assert.equal(reload.status, 200, `${name}: a real HTML reload must remain healthy after audit rows are written`);
    return model.returnValue.data;
  }
  const ruleId = randomUUID();
  await action("saveCarrierAction", data({ code: "postal", name: "Fixture Postal", trackingUrlTemplate: "https://tracking.example.com/{trackingNumber}", expectedVersion: -1, enabled: "on" }));
  await action("saveShippingRuleAction", data({ id: ruleId, name: "Fixture North America", method: "standard", countries: ["US", "CA"],
    baseCents: 700, includedWeightGrams: 500, stepWeightGrams: 500, stepCents: 250, freeAboveCents: 7500,
    minDays: 7, maxDays: 14, carrierCode: "postal", enabled: "on", expectedVersion: -1 }));
  assert.equal(reader.prepare("SELECT count(*) AS n FROM shipping_rule_countries").get().n, 2);
  const initialAudit = auditCount();
  const forbidden = await request(`${base}/ops`, { method: "POST", headers: {
    ...headers, Origin: "https://untrusted.example", "Next-Action": `${moduleId}#reviewOrderAction`,
  }, body: await encodeReply([idle, data({ orderNumber: "MW-00001", expectedVersion: 0, decision: "cancel", note: "CSRF must fail" })]) });
  assert.equal(forbidden.status, 403);
  assert.equal(auditCount(), initialAudit);
  await action("reviewOrderAction", data({ orderNumber: "MW-00001", expectedVersion: 0, decision: "cancel", note: "Authentication must fail" }), "error", { Authorization: "" });
  assert.equal(auditCount(), initialAudit); assert.equal(row("MW-00001").version, 0);
  assert.equal((await request(`${base}/api/admin/orders`, { headers: { Host: trustedHost } })).status, 401);

  await action("reviewOrderAction", data({ orderNumber: "MW-00001", expectedVersion: 0, decision: "confirm", note: "Pending recipient checked" }));
  assert.equal(row("MW-00001").review_status, "confirmed"); assert.equal(stock().reserved, 0);
  assert.equal((await adminOrder("MW-00001")).lines[0].supplierProductUrl, undefined);
  await action("createShipmentAction", data({ orderNumber: "MW-00001", expectedVersion: 1, fulfillmentMode: "self", carrierCode: "postal", trackingNumber: "UNPAID-MUST-NOT-SHIP", items: JSON.stringify([{ sku: "WIRE-01", quantity: 1 }]) }), "error");
  await action("reviewOrderAction", data({ orderNumber: "MW-00001", expectedVersion: 1, decision: "cancel", note: "Pending request cancelled" }));
  assert.equal(row("MW-00001").review_status, "cancelled"); assert.equal(row("MW-00001").payment_status, "pending");

  const draft = {
    idempotencyKey: randomUUID(), email: buyerEmail, firstName: "Test", lastName: "Buyer",
    address: "1 Fixture Street", apartment: "", city: "New York", region: "NY", postal: "10001",
    phone: "+15555550123", destination: "US", deliveryMethod: "standard", marketingOptIn: false, website: "",
    items: [{ id: "wire-organizer", quantity: 3 }, { id: "wire-pouch", quantity: 2 }],
    expectedSubtotalCents: 8000, expectedShippingCents: 0,
  };
  const catalog = await request(`${web.base}/api/v1/catalog`);
  assert.equal(catalog.status, 200);
  assert.ok(!catalog.body.includes(supplierUrl));
  const rejected = await submit("orders", { ...draft, destination: "CA" });
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.code, "shipping_unavailable");
  const saved = await submit("orders", draft);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.paymentStatus, "pending");
  const { orderNumber } = saved.body;
  const recovery = { idempotencyKey: draft.idempotencyKey, email: buyerEmail.toUpperCase() };
  const beforeRecovery = reader.prepare("SELECT count(*) AS count FROM orders").get().count;
  assert.equal((await submit("orders/recover", { ...recovery, email: "other@example.com" })).status, 404);
  assert.equal((await submit("orders/recover", { ...recovery, idempotencyKey: randomUUID() })).status, 404);
  assert.deepEqual(await submit("orders/recover", recovery), {
    status: 200, body: { ok: true, orderNumber, totalCents: 8000 },
  });
  assert.equal(reader.prepare("SELECT count(*) AS count FROM orders").get().count, beforeRecovery);
  assert.equal((await submit("orders", draft)).body.orderNumber, orderNumber);
  const lookup = { orderNumber, email: buyerEmail };
  assert.equal((await submit("orders/track", lookup)).body.order.status, "payment_pending");
  assert.equal((await adminOrder(orderNumber)).lines.find((line) => line.sku === "WIRE-02").supplierProductUrl, undefined);
  assert.equal((await submit("payments/stripe", { ...lookup, email: "other@example.com" })).status, 404);
  const checkout = await submit("payments/stripe", lookup);
  assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
  assert.equal(checkout.body.checkoutUrl, "https://checkout.stripe.com/c/pay/cs_live_wire");
  assert.deepEqual(await submit("payments/stripe", lookup), checkout);
  assert.equal(row(orderNumber).payment_status, "pending");
  assert.equal(stock().reserved, 3);
  const { id: reference } = reader.prepare("SELECT id FROM stripe_checkout_attempts WHERE order_id=? AND state='open'").get(row(orderNumber).id);
  const event = JSON.stringify({ type: "checkout.session.completed", livemode: true, data: {
    object: { object: "checkout.session", id: "cs_live_wire", client_reference_id: reference },
  } });
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", stripeSigningFixture).update(`${timestamp}.${event}`).digest("hex");
  const webhook = (signature) => request(`${web.base}/api/v1/payments/stripe/webhook`, {
    method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": signature }, body: event,
  });
  writeFileSync(stripeReceived, "");
  assert.equal((await webhook(`t=${timestamp},v1=${"0".repeat(64)}`)).status, 400);
  assert.equal(row(orderNumber).payment_status, "pending");
  const signature = `t=${timestamp},v1=${digest}`;
  const confirmedPayment = await webhook(signature);
  assert.equal(confirmedPayment.status, 200, confirmedPayment.body);
  assert.equal(row(orderNumber).payment_status, "paid");
  assert.equal((await submit("orders/track", lookup)).body.order.status, "purchase");
  const paidAudit = auditCount();
  assert.equal((await webhook(signature)).status, 200);
  assert.equal(auditCount(), paidAudit);
  await action("reviewOrderAction", data({ orderNumber, expectedVersion: row(orderNumber).version, decision: "confirm", note: "Verified mocked Stripe payment" }));
  assert.equal((await adminOrder(orderNumber)).lines.find((line) => line.sku === "WIRE-02").supplierProductUrl, supplierUrl);
  assert.equal(stock().reserved, 3);
  for (const [index, [mode, sku, quantity]] of [["self", "WIRE-01", 2], ["self", "WIRE-01", 1], ["supplier", "WIRE-02", 2]].entries()) {
    await action("createShipmentAction", data({ orderNumber, expectedVersion: row(orderNumber).version, fulfillmentMode: mode, carrierCode: "postal", trackingNumber: `WIRE-PARCEL-${index}`, items: JSON.stringify([{ sku, quantity }]), note: "Actual fixture carrier handoff" }));
  }
  assert.equal(stock().stock, 17); assert.equal(stock().reserved, 0);
  const packages = reader.prepare("SELECT * FROM shipments ORDER BY tracking_number").all();
  assert.equal(packages.length, 3);
  for (const item of packages.slice(0, 2)) {
    await action("updateShipmentAction", data({ shipmentId: item.id, expectedVersion: 0, status: "transit", note: "Manually verified in transit" }));
    await action("updateShipmentAction", data({ shipmentId: item.id, expectedVersion: 1, status: "delivered", note: "Manually verified delivery" }));
  }
  assert.equal((await adminOrder(orderNumber)).lines.find((line) => line.sku === "WIRE-02").supplierProductUrl, undefined);
  assert.equal(row(orderNumber).status, "handoff");
  await action("createAfterSaleAction", data({ orderNumber, expectedVersion: row(orderNumber).version, kind: "return", reason: "Fixture color mismatch", items: JSON.stringify([{ sku: "WIRE-01", quantity: 1 }]), amountCents: 2000 }));
  const claim = reader.prepare("SELECT * FROM after_sales").get();
  await action("updateAfterSaleAction", data({ caseId: claim.id, expectedVersion: 0, action: "approve", note: "Return approved" }));
  await action("updateAfterSaleAction", data({ caseId: claim.id, expectedVersion: 1, action: "receive", restock: "on", note: "One physically received fixture item" }));
  await action("updateAfterSaleAction", data({ caseId: claim.id, expectedVersion: 2, action: "queue_refund", note: "Payment integration remains disabled" }));
  await action("updateAfterSaleAction", data({ caseId: claim.id, expectedVersion: 3, action: "close", note: "Must not claim refund completed" }), "error");
  assert.equal(stock().stock, 18); assert.equal(row(orderNumber).payment_status, "paid");
  const afterSale = reader.prepare("SELECT * FROM after_sales").get();
  assert.equal(afterSale.status, "refund_pending"); assert.equal(afterSale.restocked, 1); assert.equal(afterSale.amount_cents, 2000);
  assert.equal(row(orderNumber).shipping_address, "1 Fixture Street, New York, NY, 10001, United States");
  assert.equal((await adminOrder(orderNumber)).shipments.length, 3);

  await stopSurface(child);
  const mock = path.join(directory, "mock-carrier.mjs");
  writeFileSync(mock, `
    import assert from "node:assert/strict";
    globalThis.fetch = async (url, options) => {
      assert.equal(String(url), "https://api.goshippo.com/tracks/usps/WIRE-PARCEL-2");
      assert.equal(options.method, "GET");
      return Response.json({ carrier: "usps", tracking_number: "WIRE-PARCEL-2",
        tracking_status: { status: "DELIVERED", status_date: new Date().toISOString() } });
    };
  `, { flag: "wx" });
  const automated = await startSurface("admin", {
    LOGISTICS_POLL_ENABLED: "true", LOGISTICS_CARRIER_MAP: '{"postal":"usps"}',
    SHIPPO_API_TOKEN: `shippo_live_${"a".repeat(20)}`,
  }, mock);
  // No requests to the restarted admin. Its background worker must advance the order by itself.
  await waitFor(automated.child, () => row(orderNumber).status === "delivered", "The background tracking worker did not deliver the order");
  const automaticAudit = reader.prepare("SELECT count(*) AS n FROM admin_order_audit WHERE action='shipment_tracking_automatic'").get();
  assert.equal(automaticAudit.n, 1);
  assert.equal(reader.prepare("SELECT note FROM shipments WHERE id=?").get(packages[2].id).note, packages[2].note);
  assert.equal(stock().stock, 18);
  const tracked = await submit("orders/track", lookup);
  assert.equal(tracked.status, 200);
  assert.equal(tracked.body.order.status, "delivered");
  assert.equal(tracked.body.order.shipments.find((parcel) => parcel.trackingNumber === "WIRE-PARCEL-2").status, "delivered");
  assert.ok(!JSON.stringify(tracked.body).includes(supplierUrl));
  assert.equal((await submit("orders/track", { ...lookup, email: "other@example.com" })).status, 404);
  })());
} catch (error) {
  console.error("Production administration workflow verification failed.");
  if (logs) console.error(logs);
  throw error;
} finally {
  clearTimeout(overallTimeout);
  reader?.close();
  await Promise.all([...children.keys()].map(stopSurface));
  // Only this exact, freshly created fixture directory may be removed.
  assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
  assert.ok(path.basename(directory).startsWith("miova-admin-wire-"));
  rmSync(directory, { recursive: true, force: true });
}
console.log("Production storefront/admin workflow checks passed: destination validation, checkout and replay, private supplier links, split dispatch, automatic tracking and customer lookup, return and pending refund.");
