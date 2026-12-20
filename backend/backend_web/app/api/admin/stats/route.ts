import { requireStoreOperator } from "@backend/http/admin-access";
import { getAdminOverviewStats } from "@backend/db/admin-commerce";
import { errorResponse, json } from "@backend/http/json";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const owner = await requireStoreOperator(request);
    const stats = await getAdminOverviewStats(owner);
    return json({ ok: true, stats });
  } catch (error) {
    return errorResponse(error);
  }
}
