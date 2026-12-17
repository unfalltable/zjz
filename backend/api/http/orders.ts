import { env } from "cloudflare:workers";
import { z } from "zod";
import { findCheckoutReceipt } from "@backend/db/storefront";
import { createPendingOrder } from "@backend/services/checkout";
import { errorResponse, HttpError, json, readJson } from "./json";
export async function POST(request: Request) {
  try {
    const result = await createPendingOrder(await readJson(request));
    return json(result, result.ok ? 200 : result.status);
  } catch (error) { return errorResponse(error); }
}

const recoveryInput = z.object({
  idempotencyKey: z.string().uuid(),
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
});

export async function recoverCheckout(request: Request) {
  try {
    const parsed = recoveryInput.safeParse(await readJson(request));
    if (!parsed.success) throw new HttpError(422, "Enter the email used at checkout.");
    const ownerId = (env as unknown as Record<string, string | undefined>).STORE_OWNER_ID?.trim();
    if (!ownerId) throw new HttpError(503, "Checkout recovery is temporarily unavailable.");
    const receipt = await findCheckoutReceipt(ownerId, parsed.data.idempotencyKey, parsed.data.email);
    if (!receipt) throw new HttpError(404, "No saved request matched this checkout and email.");
    return json({ ok: true, ...receipt });
  } catch (error) { return errorResponse(error); }
}
