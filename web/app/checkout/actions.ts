"use server";

import { headers } from "next/headers";
import { createPendingOrder, type CreateOrderResult } from "@backend/services/checkout";
import { resolveCustomerSession } from "@backend/http/customer-account";

export type { CreateOrderResult } from "@backend/services/checkout";

export async function createPendingOrderAction(input: unknown): Promise<CreateOrderResult> {
  let customerUserId: string | null = null;
  try {
    const reqHeaders = await headers();
    const session = await resolveCustomerSession(reqHeaders.get("cookie"));
    customerUserId = session?.userId ?? null;
  } catch { /* Proceed as guest checkout when headers/account service are unavailable. */ }
  return createPendingOrder(input, { customerUserId });
}
