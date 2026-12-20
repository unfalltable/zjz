import { env } from "cloudflare:workers";
import { z } from "zod";
import { getD1 } from "./index";
import { HttpError } from "@backend/http/json";
import { runSandbox, sandboxConfigured, sandboxReturnOrigin, SandboxProviderError } from "@backend/services/payment-sandbox";
import { stripeCheckoutAvailable, waffoCheckoutAvailable } from "@backend/services/stripe-order-payment";
import { merchantTypes, onboardingStages, paymentProviders,
  type PaymentProviderId, type PaymentSettings, type PaymentWorkspace, type SandboxState } from "@shared/payment-settings";

const runtime = env as unknown as Record<string, string | undefined>;
function loopbackWebOrigin() {
  try {
    const url = new URL(runtime.WEB_INTERNAL_URL?.trim() || "http://127.0.0.1:3100");
    if (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname) &&
        !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) {
      return url.origin;
    }
  } catch { /* Require strict loopback URL for admin-to-web readiness check. */ }
  return null;
}

async function probeWebProvider(origin: string, provider: "waffo" | "stripe") {
  try {
    const response = await fetch(`${origin}/api/v1/payments/${provider}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(2_500),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const body = await response.json() as { available?: unknown };
    return body?.available === true;
  } catch {
    return false;
  }
}

async function resolveLiveStatus(ownerId: string): Promise<NonNullable<PaymentWorkspace["liveStatus"]>> {
  const [localWaffo, localStripe] = await Promise.all([
    waffoCheckoutAvailable(ownerId),
    stripeCheckoutAvailable(ownerId),
  ]);
  if (runtime.MIOVA_RUNTIME === "node" && runtime.APP_SURFACE === "admin") {
    const webOrigin = loopbackWebOrigin();
    if (webOrigin) {
      const [webWaffo, webStripe] = await Promise.all([
        localWaffo ? Promise.resolve(true) : probeWebProvider(webOrigin, "waffo"),
        localStripe ? Promise.resolve(true) : probeWebProvider(webOrigin, "stripe"),
      ]);
      return { waffo: { available: webWaffo }, stripe: { available: webStripe } };
    }
  }
  return { waffo: { available: localWaffo }, stripe: { available: localStripe } };
}

const channel = z.object({ sandboxEnabled: z.boolean(), onboarding: z.enum(onboardingStages) }).strict();
const settingsSchema = z.object({
  merchantType: z.enum(merchantTypes),
  preferredProvider: z.enum(paymentProviders),
  stripeLiveEnabled: z.boolean().optional(),
  waffoLiveEnabled: z.boolean().optional(),
  channels: z.object({ stripe: channel, paypal: channel, airwallex: channel }).strict(),
}).strict();
export const paymentAdminCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), version: z.number().int().min(0).safe(), settings: settingsSchema }).strict(),
  z.object({ action: z.enum(["start", "check"]), provider: z.enum(paymentProviders) }).strict(),
]);

const blankChannel = { sandboxEnabled: false, onboarding: "not_started" } as const;
const defaultSettings: PaymentSettings = {
  merchantType: "undecided", preferredProvider: "stripe",
  channels: { stripe: blankChannel, paypal: blankChannel, airwallex: blankChannel },
};
type TestRow = {
  provider: PaymentProviderId; reference: string; providerId: string | null;
  state: SandboxState; createdAt: string; updatedAt: string;
};
const testColumns = "provider, reference, provider_session_id AS providerId, state, created_at AS createdAt, updated_at AS updatedAt";

async function readSettings(ownerId: string) {
  const row = await getD1().prepare("SELECT settings_json AS settingsJson, version FROM payment_settings WHERE owner_id=?")
    .bind(ownerId).first<{ settingsJson: string; version: number }>();
  return row
    ? { settings: settingsSchema.parse(JSON.parse(row.settingsJson)), version: row.version }
    : { settings: defaultSettings, version: 0 };
}

async function readTest(ownerId: string, provider: PaymentProviderId) {
  return getD1().prepare(`SELECT ${testColumns} FROM payment_sandbox_tests WHERE owner_id=? AND provider=?`)
    .bind(ownerId, provider).first<TestRow>();
}

export async function getPaymentWorkspace(ownerId: string): Promise<PaymentWorkspace> {
  const [settings, tests, liveStatus] = await Promise.all([
    readSettings(ownerId),
    getD1().prepare(`SELECT ${testColumns} FROM payment_sandbox_tests WHERE owner_id=?`).bind(ownerId).all<TestRow>(),
    resolveLiveStatus(ownerId),
  ]);
  const providers = {} as PaymentWorkspace["providers"];
  for (const provider of paymentProviders) {
    const test = tests.results.find((row) => row.provider === provider);
    providers[provider] = {
      configured: sandboxConfigured(provider),
      test: test ? { state: test.state, updatedAt: test.updatedAt } : null,
    };
  }
  return { ...settings, returnOriginReady: Boolean(sandboxReturnOrigin()), providers, liveStatus };
}

function requireWritable() {
  if ((env as unknown as Record<string, string | undefined>).MIOVA_MAINTENANCE === "true") {
    throw new HttpError(503, "Payment settings are paused during maintenance.");
  }
}

export async function savePaymentSettings(ownerId: string, version: number, settings: PaymentSettings) {
  requireWritable();
  const json = JSON.stringify(settingsSchema.parse(settings));
  const now = new Date().toISOString();
  const statement = version === 0
    ? getD1().prepare(`INSERT INTO payment_settings(owner_id, settings_json, version, updated_at)
        VALUES (?,?,1,?) ON CONFLICT(owner_id) DO NOTHING`).bind(ownerId, json, now)
    : getD1().prepare(`UPDATE payment_settings SET settings_json=?, version=version+1, updated_at=?
        WHERE owner_id=? AND version=?`).bind(json, now, ownerId, version);
  if (!(await statement.run()).meta.changes) {
    throw new HttpError(409, "Payment settings changed in another tab. Refresh and try again.");
  }
}

async function beginTest(ownerId: string, provider: PaymentProviderId) {
  const now = new Date().toISOString();
  // An in-progress test keeps the same request ID across reloads and retries.
  await getD1().prepare(`INSERT INTO payment_sandbox_tests
      (owner_id, provider, reference, provider_session_id, state, created_at, updated_at)
      VALUES (?,?,?,NULL,'creating',?,?)
      ON CONFLICT(owner_id,provider) DO UPDATE SET reference=excluded.reference, provider_session_id=NULL,
        state=excluded.state, created_at=excluded.created_at, updated_at=excluded.updated_at
      WHERE payment_sandbox_tests.state IN ('passed','closed')`)
    .bind(ownerId, provider, crypto.randomUUID(), now, now).run();
  return readTest(ownerId, provider);
}

export async function runPaymentWorkspaceTest(ownerId: string, provider: PaymentProviderId, action: "start" | "check") {
  requireWritable();
  const { settings } = await readSettings(ownerId);
  if (!settings.channels[provider].sandboxEnabled) throw new HttpError(409, "Enable and save the sandbox channel first.");
  const origin = sandboxReturnOrigin();
  if (!origin || !sandboxConfigured(provider)) throw new HttpError(503, "The sandbox credentials or HTTPS return origin are missing.");
  const test = action === "start" ? await beginTest(ownerId, provider) : await readTest(ownerId, provider);
  if (!test) throw new HttpError(409, "Start a sandbox test first.");
  if (test.state === "passed" || test.state === "closed") return null;
  // PayPal's create request ID is generally retained for six hours. Beyond a
  // conservative window, an unconfirmed creation is retired for reconciliation.
  if (!test.providerId && Date.now() - Date.parse(test.createdAt) >= 5 * 3_600_000) {
    await getD1().prepare(`UPDATE payment_sandbox_tests SET state='closed',updated_at=?
      WHERE owner_id=? AND provider=? AND reference=? AND state='creating'`)
      .bind(new Date().toISOString(), ownerId, provider, test.reference).run();
    return null;
  }
  let result;
  try { result = await runSandbox(provider, test.reference, origin, test.providerId ?? undefined, action === "check"); }
  catch (error) {
    if (error instanceof SandboxProviderError) throw new HttpError(502, error.message);
    throw error;
  }
  requireWritable();
  const saved = await getD1().prepare(`UPDATE payment_sandbox_tests SET state=?,provider_session_id=?,updated_at=?
    WHERE owner_id=? AND provider=? AND reference=? AND state IN ('creating','waiting')`)
    .bind(result.state, result.id, new Date().toISOString(), ownerId, provider, test.reference).run();
  if (!saved.meta.changes) {
    const latest = await readTest(ownerId, provider);
    if (latest?.reference === test.reference && (latest.state === "passed" || latest.state === "closed")) return null;
    throw new HttpError(409, "The sandbox test changed. Refresh before retrying.");
  }
  return result.url ?? null;
}
