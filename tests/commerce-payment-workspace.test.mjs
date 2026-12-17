import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import { createDatabase } from "./commerce-db-fixture.mjs";
import { createD1Adapter } from "./commerce-d1-fixture.mjs";
import { env } from "./commerce-test-env.mjs";

register("./commerce-module-loader.mjs", import.meta.url);
const { getPaymentWorkspace, runPaymentWorkspaceTest, savePaymentSettings } =
  await import("../backend/api/db/payment-settings.ts");

const owner = "sandbox-shop";
const origin = "https://merchant.example.test";
const providers = ["stripe", "paypal", "airwallex"];

async function fixture(t) {
  const db = createDatabase();
  env.DB = createD1Adapter(db);
  env.STOREFRONT_URL = origin;
  t.after(() => {
    db.close();
    for (const name of ["DB", "STOREFRONT_URL", "MIOVA_MAINTENANCE", "STRIPE_SANDBOX_SECRET_KEY",
      "PAYPAL_SANDBOX_CLIENT_ID", "PAYPAL_SANDBOX_CLIENT_SECRET", "AIRWALLEX_SANDBOX_CLIENT_ID",
      "AIRWALLEX_SANDBOX_API_KEY", "AIRWALLEX_SANDBOX_ACCOUNT_ID"]) delete env[name];
  });
  const { settings } = await getPaymentWorkspace(owner);
  return { db, settings: {
    ...settings, merchantType: "us_company",
    channels: Object.fromEntries(providers.map((provider) => [provider, { sandboxEnabled: true, onboarding: "submitted" }])),
  } };
}

test("payment configuration is private to the owner, versioned and contains no credentials", async (t) => {
  const { settings } = await fixture(t);
  env.STRIPE_SANDBOX_SECRET_KEY = "sk_live_fixture";
  await savePaymentSettings(owner, 0, settings);
  await assert.rejects(savePaymentSettings(owner, 0, settings), (error) => error.status === 409);
  assert.equal((await getPaymentWorkspace("another-shop")).version, 0);
  assert.equal((await getPaymentWorkspace(owner)).providers.stripe.configured, false);
  await assert.rejects(runPaymentWorkspaceTest(owner, "stripe", "start"), (error) => error.status === 503);
  env.STRIPE_SANDBOX_SECRET_KEY = "sk_test_fixture";
  const result = await getPaymentWorkspace(owner);
  assert.equal(result.providers.stripe.configured, true);
  assert.equal(JSON.stringify(result).includes("sk_test_fixture"), false);
  env.MIOVA_MAINTENANCE = "true";
  await assert.rejects(savePaymentSettings(owner, result.version, settings), (error) => error.status === 503);
  await assert.rejects(runPaymentWorkspaceTest(owner, "stripe", "start"), (error) => error.status === 503);
});

test("Stripe resumes the same sandbox session and confirms only a paid test transaction", async (t) => {
  const { db, settings } = await fixture(t);
  env.STRIPE_SANDBOX_SECRET_KEY = "sk_test_fixture";
  await savePaymentSettings(owner, 0, settings);
  let requests = 0, reference, verified = false, livemode = false;
  const id = "cs_test_orderfixture";
  const url = `https://checkout.stripe.com/c/pay/${id}#fixture`;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(new URL(target).origin, "https://api.stripe.com");
    assert.equal(options.headers.Authorization, "Bearer sk_test_fixture");
    if (options.method === "POST") {
      requests++;
      assert.equal(options.body.get("line_items[0][price_data][unit_amount]"), "100");
      assert.equal(options.body.get("payment_method_types[0]"), "card");
      reference ??= options.headers["Idempotency-Key"];
      assert.equal(options.headers["Idempotency-Key"], reference);
      if (requests === 1) throw new Error("create response lost");
    } else assert.ok(target.endsWith("/" + id));
    return Response.json({ id, url, livemode, client_reference_id: reference, currency: "usd", amount_total: 100,
      status: verified ? "complete" : "open", payment_status: verified ? "paid" : "unpaid" });
  });
  await assert.rejects(runPaymentWorkspaceTest(owner, "stripe", "start"), (error) => error.status === 502);
  assert.equal((await getPaymentWorkspace(owner)).providers.stripe.test.state, "creating");
  assert.equal(await runPaymentWorkspaceTest(owner, "stripe", "start"), url);
  assert.equal(await runPaymentWorkspaceTest(owner, "stripe", "start"), url);
  assert.equal(requests, 2);
  assert.equal(await runPaymentWorkspaceTest(owner, "stripe", "check"), url);
  verified = true;
  livemode = true;
  await assert.rejects(runPaymentWorkspaceTest(owner, "stripe", "check"), (error) => error.status === 502);
  livemode = false;
  assert.equal(await runPaymentWorkspaceTest(owner, "stripe", "check"), null);
  assert.equal((await getPaymentWorkspace(owner)).providers.stripe.test.state, "passed");
  assert.equal(db.prepare("SELECT count(*) AS count FROM orders").get().count, 0);
  assert.equal(db.prepare("SELECT count(*) AS count FROM products").get().count, 0);
});

test("PayPal uses the stored approval, authorizes and captures only the same sandbox order", async (t) => {
  const { settings } = await fixture(t);
  env.PAYPAL_SANDBOX_CLIENT_ID = "fixture-id";
  env.PAYPAL_SANDBOX_CLIENT_SECRET = "fixture-secret";
  await savePaymentSettings(owner, 0, settings);
  const orderId = "5O190127TN364715T";
  const authId = "0AW2184448108334S";
  const url = `https://www.sandbox.paypal.com/checkoutnow?token=${orderId}`;
  const amount = { currency_code: "USD", value: "1.00" };
  const authorization = { id: authId, status: "CREATED", amount };
  const capture = { id: "23T524207X938445J", status: "COMPLETED", amount, final_capture: true };
  let reference, status = "CREATED", transactions, captures = 0;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    const call = new URL(target);
    assert.equal(call.origin, "https://api-m.sandbox.paypal.com");
    const path = call.pathname;
    if (path === "/v1/oauth2/token") return Response.json({ access_token: "fixture-sandbox" });
    if (path === "/v2/checkout/orders") {
      reference = JSON.parse(options.body).purchase_units[0].reference_id;
      return Response.json({ id: orderId, status, links: [{ rel: "approve", href: url }] });
    }
    if (path.endsWith("/authorize")) {
      assert.equal(status, "APPROVED");
      status = "COMPLETED";
      transactions = { authorizations: [authorization] };
    }
    if (path === `/v2/payments/authorizations/${authId}`) return Response.json(authorization);
    if (path.endsWith("/capture")) {
      assert.equal(JSON.parse(options.body).final_capture, true);
      assert.equal(++captures, 1);
      return Response.json(capture);
    }
    assert.ok(path.includes(orderId));
    return Response.json({ id: orderId, status, intent: "AUTHORIZE",
      purchase_units: [{ reference_id: reference, amount, payments: transactions }] });
  });
  assert.equal(await runPaymentWorkspaceTest(owner, "paypal", "start"), url);
  assert.equal(await runPaymentWorkspaceTest(owner, "paypal", "check"), url);
  assert.equal(captures, 0);
  status = "APPROVED";
  assert.equal(await runPaymentWorkspaceTest(owner, "paypal", "check"), null);
  assert.equal((await getPaymentWorkspace(owner)).providers.paypal.test.state, "passed");
  await runPaymentWorkspaceTest(owner, "paypal", "check");
  assert.equal(captures, 1);
});

test("Airwallex requires a successful, exact-price PaymentIntent after Checkout completion", async (t) => {
  const { settings } = await fixture(t);
  env.AIRWALLEX_SANDBOX_CLIENT_ID = "fixture-client";
  env.AIRWALLEX_SANDBOX_API_KEY = "fixture-key";
  env.AIRWALLEX_SANDBOX_ACCOUNT_ID = "acct_fixture";
  await savePaymentSettings(owner, 0, settings);
  let reference, completed = false, succeeded = false;
  const url = "https://checkout.airwallex.com/pay?s=fixture";
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(new URL(target).origin, "https://api.sandbox.airwallex.com");
    if (target.endsWith("/login")) return Response.json({ token: "fixture-token" });
    if (target.endsWith("/create")) {
      const input = JSON.parse(options.body);
      reference = input.request_id;
      assert.equal(input.line_items[0].price.unit_amount, 1);
      assert.equal(input.metadata.miova_sandbox_reference, reference);
    }
    if (target.endsWith("/int_fixture")) return Response.json({
      id: "int_fixture", amount: 1, currency: "USD", status: succeeded ? "SUCCEEDED" : "PENDING",
    });
    return Response.json({ id: "bco_fixture", account_id: "acct_fixture", mode: "PAYMENT", currency: "USD",
      metadata: { miova_sandbox_reference: reference }, status: completed ? "COMPLETED" : "ACTIVE",
      payment_intent_id: completed ? "int_fixture" : undefined, url });
  });
  assert.equal(await runPaymentWorkspaceTest(owner, "airwallex", "start"), url);
  completed = true;
  assert.equal(await runPaymentWorkspaceTest(owner, "airwallex", "check"), null);
  assert.equal((await getPaymentWorkspace(owner)).providers.airwallex.test.state, "waiting");
  succeeded = true;
  await runPaymentWorkspaceTest(owner, "airwallex", "check");
  assert.equal((await getPaymentWorkspace(owner)).providers.airwallex.test.state, "passed");
});
