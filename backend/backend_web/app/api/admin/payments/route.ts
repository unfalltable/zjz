import { requireStoreOperator } from "@backend/http/admin-access";
import { getPaymentWorkspace, paymentAdminCommand, runPaymentWorkspaceTest, savePaymentSettings } from "@backend/db/payment-settings";
import { errorResponse, HttpError, json, readJson } from "@backend/http/json";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const ownerId = await requireStoreOperator(request);
    return json({ ok: true, workspace: await getPaymentWorkspace(ownerId) });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const ownerId = await requireStoreOperator(request);
    const command = paymentAdminCommand.safeParse(await readJson(request));
    if (!command.success) throw new HttpError(422, "Invalid payment settings or sandbox command.");
    const input = command.data;
    let checkoutUrl: string | null = null;
    if (input.action === "save") await savePaymentSettings(ownerId, input.version, input.settings);
    else checkoutUrl = await runPaymentWorkspaceTest(ownerId, input.provider, input.action);
    return json({ ok: true, workspace: await getPaymentWorkspace(ownerId), checkoutUrl });
  } catch (error) { return errorResponse(error); }
}
