import { env } from "cloudflare:workers";
import { ZodError } from "zod";
import { customerAddressSchema, getCustomerAddress, saveCustomerAddress } from "@backend/db/customer-addresses";
import { resolveCustomerSession } from "./customer-account";
import { errorResponse, HttpError, json, readJson } from "./json";

function storeOwnerId(): string {
  const ownerId = (env as unknown as Record<string, string | undefined>).STORE_OWNER_ID?.trim();
  if (!ownerId) throw new HttpError(503, "Address service is temporarily unavailable.");
  return ownerId;
}

function requestOrigin(request: Request): string | null {
  try { return new URL(request.url).origin; } catch { return null; }
}

export async function GET(request: Request) {
  try {
    const ownerId = storeOwnerId();
    const session = await resolveCustomerSession(request.headers.get("cookie"), { origin: requestOrigin(request) });
    if (!session) throw new HttpError(401, "Sign in to access your saved shipping address.");
    const address = await getCustomerAddress(ownerId, session.userId);
    return json({ ok: true, address });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const ownerId = storeOwnerId();
    const session = await resolveCustomerSession(request.headers.get("cookie"), { origin: requestOrigin(request) });
    if (!session) throw new HttpError(401, "Sign in to save your shipping address.");
    const body = await readJson(request);
    let parsed;
    try {
      parsed = customerAddressSchema.parse(body);
    } catch (error) {
      if (error instanceof ZodError) throw new HttpError(422, "Please check all required shipping address fields.");
      throw error;
    }
    const address = await saveCustomerAddress(ownerId, session.userId, parsed);
    return json({ ok: true, address });
  } catch (error) {
    return errorResponse(error);
  }
}
