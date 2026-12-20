import { z } from "zod";
import { requireStoreOperator } from "@backend/http/admin-access";
import { listAdminOrdersForExport } from "@backend/db/admin-commerce";
import { errorResponse, HttpError } from "@backend/http/json";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  const raw = value == null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function GET(request: Request) {
  try {
    const owner = await requireStoreOperator(request);
    const url = new URL(request.url);
    const parsed = z.object({
      search: z.string().trim().max(120),
      review: z.enum(["all", "unreviewed", "confirmed", "cancelled"]),
    }).safeParse({
      search: url.searchParams.get("search") ?? "",
      review: url.searchParams.get("review") ?? "all",
    });
    if (!parsed.success) throw new HttpError(422, "Invalid export filter.");

    const orders = await listAdminOrdersForExport(owner, parsed.data.search, parsed.data.review, 5000);
    const headers = [
      "Order Number", "Created At", "Customer Name", "Customer Email", "Phone",
      "Destination", "Shipping Address", "Postal Code", "Product Summary",
      "Total (USD)", "Shipping (USD)", "Currency", "Payment Status",
      "Review Status", "Fulfillment Status", "Delivery Method", "Fulfillment Mode",
    ];
    const rows = [
      headers.map(csvCell).join(","),
      ...orders.map((order) => [
        order.orderNumber,
        order.createdAt,
        order.customerName,
        order.customerEmail ?? "",
        order.phone ?? "",
        order.destination,
        order.shippingAddress ?? "",
        order.postalCode ?? "",
        order.productName,
        (order.amountCents / 100).toFixed(2),
        (order.shippingCents / 100).toFixed(2),
        order.currency,
        order.paymentStatus,
        order.reviewStatus,
        order.status,
        order.deliveryMethod ?? "",
        order.fulfillmentMode,
      ].map(csvCell).join(",")),
    ];

    const dateTag = new Date().toISOString().slice(0, 10);
    return new Response(`\uFEFF${rows.join("\r\n")}\r\n`, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="mioboo-orders-${dateTag}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
