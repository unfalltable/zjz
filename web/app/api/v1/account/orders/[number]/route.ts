import { handleCustomerOrderAction } from "@backend/http/customer-orders";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ number: string }> }) {
  const { number } = await context.params;
  return handleCustomerOrderAction(request, number);
}
