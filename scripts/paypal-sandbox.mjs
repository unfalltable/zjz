import { PayPalSandbox, PayPalSandboxError } from "../backend/api/paypal-sandbox.mts";

const [action, reference, orderOrRequestId, requestId] = process.argv.slice(2);
const usage = `PayPal Sandbox smoke test with a fixed USD 1.00 fixture.
  node --experimental-strip-types scripts/paypal-sandbox.mjs create <reference> <request-id>
  node --experimental-strip-types scripts/paypal-sandbox.mjs inspect <reference> <PayPal-order-id>
  node --experimental-strip-types scripts/paypal-sandbox.mjs authorize <reference> <PayPal-order-id> <request-id>
  node --experimental-strip-types scripts/paypal-sandbox.mjs capture <reference> <PayPal-order-id> <request-id>`;

if (action === "--help") {
  console.log(usage);
} else if (!["create", "inspect", "authorize", "capture"].includes(action) ||
    !reference || !orderOrRequestId || (["authorize", "capture"].includes(action) && !requestId)) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const paypal = new PayPalSandbox({
      clientId: process.env.PAYPAL_SANDBOX_CLIENT_ID,
      clientSecret: process.env.PAYPAL_SANDBOX_CLIENT_SECRET,
      returnOrigin: process.env.PAYPAL_SANDBOX_RETURN_ORIGIN,
    });
    const quote = { reference, amountCents: 100 };
    let result;
    if (action === "create") {
      result = await paypal.create(quote, {
        fullName: "Sandbox Buyer", street: "2211 N First Street",
        city: "San Jose", region: "CA", postal: "95131", country: "US",
      }, orderOrRequestId);
    } else if (action === "inspect") {
      result = await paypal.inspect(orderOrRequestId, quote);
    } else {
      result = await paypal[action](orderOrRequestId, quote, requestId);
    }
    console.log(JSON.stringify(result, null, 2));
    if (action === "capture" && result.capture?.status !== "COMPLETED") process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof PayPalSandboxError ? error.message : "paypal_sandbox_unavailable");
    process.exitCode = 1;
  }
}
