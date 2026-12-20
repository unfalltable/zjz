import { getD1 } from "./index";
import { quoteShipping, resolveCarrierTracking } from "./shipping";
import { getStorefrontProduct } from "./catalog";
import { destinations } from "@shared/catalog";
import { shippingCountries, shippingMethods, shipsToCountry, type ShippingMethod } from "@shared/shipping";
import { isSupplierProductUrl } from "@shared/shipping";
import type { FulfillmentMode } from "@shared/ops-types";
import type { AdminAfterSale, AdminAfterSalesPage, AdminOrderDetail, AdminOrderLine, AdminOrderSummary, AdminOrdersPage, AdminOverviewStats, AdminShipment, CreateAfterSaleInput, CreateShipmentInput, OperationResult, ShipmentLineInput, UpdateAfterSaleInput, UpdateShipmentInput } from "@shared/admin-commerce";
import { HttpError } from "@backend/http/json";
import { sendOrderPaidEmail, sendOrderRefundedEmail, sendOrderShippedEmail } from "@backend/services/order-email";
import { refundWaffoOrder, waffoConfigured } from "@backend/services/waffo-live";
import { refundStripeSession, stripeLiveConfigured } from "@backend/services/stripe-live";

type Statement = ReturnType<ReturnType<typeof getD1>["prepare"]>;
type RawOrder = AdminOrderSummary & { id: string; source: string; lineItemsJson: string | null; phone: string | null; postalCode: string | null; shippingAddress: string | null; deliveryMethod: string | null; shippingCents: number; fulfillmentMode: FulfillmentMode; reviewNote: string | null };
type Product = { id: string; sku: string; storefrontId: string | null; stock: number; reserved: number; version: number };
type Reservation = { id: string; productId: string; sku: string; quantity: number; remaining: number; shipped: number };
type RawShipment = Omit<AdminShipment, "lines"> & { orderId: string; linesJson: string };
type RawAfterSale = Omit<AdminAfterSale, "lines" | "restocked"> & { orderId: string; linesJson: string; restocked: number };
const orderColumns = `id, order_number AS orderNumber, customer_name AS customerName, customer_email AS customerEmail,
  source, destination, product_name AS productName, amount_cents AS amountCents, currency, payment_status AS paymentStatus,
  status, review_status AS reviewStatus, review_note AS reviewNote, version, created_at AS createdAt, updated_at AS updatedAt,
  phone, postal_code AS postalCode, shipping_address AS shippingAddress, delivery_method AS deliveryMethod,
  shipping_cents AS shippingCents, fulfillment_mode AS fulfillmentMode, line_items_json AS lineItemsJson`;
const shipmentColumns = `s.id,s.order_id AS orderId,o.order_number AS orderNumber,s.fulfillment_mode AS fulfillmentMode,
  s.carrier_code AS carrierCode,s.tracking_number AS trackingNumber,s.tracking_url AS trackingUrl,s.lines_json AS linesJson,
  s.status,s.note,s.version,s.created_at AS createdAt,s.updated_at AS updatedAt`;
const afterSaleColumns = `a.id,a.order_id AS orderId,o.order_number AS orderNumber,a.kind,a.reason,a.lines_json AS linesJson,
  a.amount_cents AS amountCents,a.status,a.restocked,a.note,a.provider_refund_id AS providerRefundId,
  a.refund_provider AS refundProvider,a.refunded_at AS refundedAt,a.version,a.created_at AS createdAt,a.updated_at AS updatedAt`;
const modes = new Set(["marketplace", "self", "supplier"]);
const ok = (message?: string): OperationResult => ({ ok: true, message });
const fail = (code: string, message: string): OperationResult => ({ ok: false, code, message });
const invalid = () => fail("invalid_input", "Please check the required details and quantities.");
const conflict = () => fail("conflict", "The record or inventory changed. Reload and try again.");
const validVersion = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const text = (value: unknown, max: number, required = false): value is string => typeof value === "string" && value.trim().length <= max && (!required || value.trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
const quantities = (input: unknown): input is ShipmentLineInput[] => Array.isArray(input) && input.length > 0 && input.length <= 20 && input.every((line) => line && text(line.sku, 100, true) && Number.isSafeInteger(line.quantity) && line.quantity > 0 && line.quantity <= 1000) && new Set(input.map((line) => line.sku)).size === input.length;

function orderLines(json: string | null): AdminOrderLine[] | null {
  try {
    const lines = JSON.parse(json ?? "null");
    if (!quantities(lines)) return null;
    const snapshots = lines as AdminOrderLine[];
    if (!snapshots.every((line) => text(line.name, 300, true) && Number.isSafeInteger(line.priceCents) && line.priceCents >= 0 && line.priceCents <= 100_000_000 && modes.has(line.fulfillmentMode))) return null;
    return snapshots.map((line) => ({ sku: line.sku, name: line.name, quantity: line.quantity, priceCents: line.priceCents, fulfillmentMode: line.fulfillmentMode, reservedQuantity: 0, shippedQuantity: 0, afterSaleQuantity: 0 }));
  } catch { return null; }
}
function safeLines(json: string): ShipmentLineInput[] {
  try { const value = JSON.parse(json); return quantities(value) ? value.map(({ sku, quantity }) => ({ sku, quantity })) : []; } catch { return []; }
}
const canonicalLines = (lines: ShipmentLineInput[]) => lines.map(({ sku, quantity }) => ({ sku, quantity }));
function summary(row: RawOrder): AdminOrderSummary {
  const { orderNumber, customerName, customerEmail, destination, productName, amountCents, currency, paymentStatus, status, reviewStatus, version, createdAt, updatedAt } = row;
  return { orderNumber, customerName, customerEmail, destination, productName, amountCents, currency, paymentStatus, status, reviewStatus, version, createdAt, updatedAt };
}
function shipment(row: RawShipment): AdminShipment { const { linesJson, orderId: _id, ...rest } = row; return { ...rest, lines: safeLines(linesJson) }; }
function afterSale(row: RawAfterSale): AdminAfterSale { const { linesJson, orderId: _id, ...rest } = row; return { ...rest, restocked: Boolean(rest.restocked), lines: safeLines(linesJson) }; }
function pageNumber(page: number) { return Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1; }
function searchPattern(query: string) { return `%${String(query ?? "").trim().slice(0, 100).replace(/[\\%_]/g, "\\$&")}%`; }

async function readOrder(ownerId: string, number: string): Promise<RawOrder | null> {
  return getD1().prepare(`SELECT ${orderColumns} FROM orders WHERE owner_id=? AND order_number=?`).bind(ownerId, number).first<RawOrder>();
}
async function readReservations(ownerId: string, orderId: string): Promise<Reservation[]> {
  return (await getD1().prepare(`SELECT id,product_id AS productId,sku,quantity,remaining,shipped FROM order_reservations WHERE owner_id=? AND order_id=?`).bind(ownerId, orderId).all<Reservation>()).results;
}
async function readProducts(ownerId: string, lines: ShipmentLineInput[]): Promise<Product[]> {
  return Promise.all(lines.map(async (line) => getD1().prepare(`SELECT id,sku,stock,reserved,version,storefront_id AS storefrontId FROM products WHERE owner_id=? AND sku=?`).bind(ownerId, line.sku).first<Product>())).then((rows) => rows.filter((row): row is Product => row !== null));
}
async function readCases(ownerId: string, orderId: string): Promise<RawAfterSale[]> {
  return (await getD1().prepare(`SELECT ${afterSaleColumns} FROM after_sales a JOIN orders o ON o.id=a.order_id AND o.owner_id=a.owner_id WHERE a.owner_id=? AND a.order_id=?`).bind(ownerId, orderId).all<RawAfterSale>()).results;
}

export async function getAdminOverviewStats(ownerId: string): Promise<AdminOverviewStats> {
  const db = getD1();
  const [orderStats, refundStats, productStats] = await Promise.all([
    db.prepare(`SELECT
        COUNT(*) AS totalOrders,
        COALESCE(SUM(CASE WHEN payment_status='paid' THEN 1 ELSE 0 END), 0) AS paidOrders,
        COALESCE(SUM(CASE WHEN payment_status='pending' AND review_status!='cancelled' THEN 1 ELSE 0 END), 0) AS pendingOrders,
        COALESCE(SUM(CASE WHEN payment_status='paid' AND review_status='unreviewed' THEN 1 ELSE 0 END), 0) AS unreviewedPaidOrders,
        COALESCE(SUM(CASE WHEN payment_status='paid' THEN amount_cents ELSE 0 END), 0) AS paidRevenueCents
      FROM orders WHERE owner_id=?`).bind(ownerId).first<{
        totalOrders: number; paidOrders: number; pendingOrders: number; unreviewedPaidOrders: number; paidRevenueCents: number;
      }>(),
    db.prepare(`SELECT COUNT(*) AS pendingRefundCases FROM after_sales WHERE owner_id=? AND status='refund_pending'`)
      .bind(ownerId).first<{ pendingRefundCases: number }>(),
    db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN p.status='active' AND NOT EXISTS(SELECT 1 FROM products c WHERE c.owner_id=p.owner_id AND c.product_group_id=p.id) THEN 1 ELSE 0 END), 0) AS activeProducts,
        COALESCE(SUM(CASE WHEN p.status='active' AND NOT EXISTS(SELECT 1 FROM products c WHERE c.owner_id=p.owner_id AND c.product_group_id=p.id) AND (p.stock - p.reserved) <= 5 THEN 1 ELSE 0 END), 0) AS lowStockProducts
      FROM products p WHERE p.owner_id=?`).bind(ownerId).first<{ activeProducts: number; lowStockProducts: number }>(),
  ]);
  return {
    totalOrders: Number(orderStats?.totalOrders ?? 0),
    paidOrders: Number(orderStats?.paidOrders ?? 0),
    pendingOrders: Number(orderStats?.pendingOrders ?? 0),
    unreviewedPaidOrders: Number(orderStats?.unreviewedPaidOrders ?? 0),
    paidRevenueCents: Number(orderStats?.paidRevenueCents ?? 0),
    pendingRefundCases: Number(refundStats?.pendingRefundCases ?? 0),
    activeProducts: Number(productStats?.activeProducts ?? 0),
    lowStockProducts: Number(productStats?.lowStockProducts ?? 0),
  };
}

export async function listAdminOrdersForExport(
  ownerId: string,
  query = "",
  review: "all" | "unreviewed" | "confirmed" | "cancelled" = "all",
  limit = 5000,
) {
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
  const pattern = searchPattern(query);
  const where = `owner_id=? AND (order_number LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR customer_email LIKE ? ESCAPE '\\' OR product_name LIKE ? ESCAPE '\\' OR review_status LIKE ? ESCAPE '\\' OR payment_status LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\')${review === "all" ? "" : " AND review_status=?"}`;
  const args: unknown[] = [ownerId, pattern, pattern, pattern, pattern, pattern, pattern, pattern];
  if (review !== "all") args.push(review);
  const result = await getD1().prepare(`SELECT ${orderColumns} FROM orders WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ?`).bind(...args, safeLimit).all<RawOrder>();
  return result.results;
}

export async function getAdminOrders(ownerId: string, query = "", page = 1, review: "all" | "unreviewed" | "confirmed" | "cancelled" = "all"): Promise<AdminOrdersPage> {
  const pattern = searchPattern(query); const pageSize = 20; page = pageNumber(page);
  const where = `owner_id=? AND (order_number LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR customer_email LIKE ? ESCAPE '\\' OR product_name LIKE ? ESCAPE '\\' OR review_status LIKE ? ESCAPE '\\' OR payment_status LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\')${review === "all" ? "" : " AND review_status=?"}`;
  const args = [ownerId, pattern, pattern, pattern, pattern, pattern, pattern, pattern];
  if (review !== "all") args.push(review);
  const count = await getD1().prepare(`SELECT count(*) AS total FROM orders WHERE ${where}`).bind(...args).first<{ total: number }>();
  const result = await getD1().prepare(`SELECT ${orderColumns} FROM orders WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`).bind(...args, pageSize, (page - 1) * pageSize).all<RawOrder>();
  return { orders: result.results.map(summary), total: count?.total ?? 0, page, pageSize };
}

export async function getAdminAfterSales(ownerId: string, query = "", page = 1): Promise<AdminAfterSalesPage> {
  const pattern = searchPattern(query); const pageSize = 20; page = pageNumber(page);
  const where = `a.owner_id=? AND (o.order_number LIKE ? ESCAPE '\\' OR a.reason LIKE ? ESCAPE '\\' OR a.status LIKE ? ESCAPE '\\' OR a.kind LIKE ? ESCAPE '\\')`;
  const args = [ownerId, pattern, pattern, pattern, pattern]; const from = `FROM after_sales a JOIN orders o ON o.id=a.order_id AND o.owner_id=a.owner_id`;
  const count = await getD1().prepare(`SELECT count(*) AS total ${from} WHERE ${where}`).bind(...args).first<{ total: number }>();
  const result = await getD1().prepare(`SELECT ${afterSaleColumns} ${from} WHERE ${where} ORDER BY a.created_at DESC,a.id DESC LIMIT ? OFFSET ?`).bind(...args, pageSize, (page - 1) * pageSize).all<RawAfterSale>();
  return { cases: result.results.map(afterSale), total: count?.total ?? 0, page, pageSize };
}

export async function getAdminOrderDetail(ownerId: string, number: string): Promise<AdminOrderDetail | null> {
  const order = await readOrder(ownerId, number); if (!order) return null;
  const [reservations, packages, cases, audit, activeLink] = await Promise.all([
    readReservations(ownerId, order.id),
    getD1().prepare(`SELECT ${shipmentColumns} FROM shipments s JOIN orders o ON o.id=s.order_id AND o.owner_id=s.owner_id WHERE s.owner_id=? AND s.order_id=? ORDER BY s.created_at,s.id`).bind(ownerId, order.id).all<RawShipment>(),
    readCases(ownerId, order.id),
    getD1().prepare(`SELECT id,action,note,details_json AS details,actor_id AS actorId,created_at AS createdAt FROM admin_order_audit WHERE owner_id=? AND order_id=? ORDER BY created_at DESC,id DESC LIMIT 200`).bind(ownerId, order.id).all<AdminOrderDetail["auditEvents"][number]>(),
    activeStripeOrderLink(ownerId, order.id),
  ]);
  const lines = orderLines(order.lineItemsJson) ?? [];
  for (const line of lines) {
    const reservation = reservations.find((item) => item.sku === line.sku);
    line.reservedQuantity = reservation?.remaining ?? 0; line.shippedQuantity = reservation?.shipped ?? 0;
    line.afterSaleQuantity = cases.filter((item) => item.status !== "rejected").reduce((sum, item) => sum + (safeLines(item.linesJson).find((entry) => entry.sku === line.sku)?.quantity ?? 0), 0);
  }
  const toSource = lines.filter((line) => line.fulfillmentMode !== "self" && line.reservedQuantity > 0);
  if (order.paymentStatus === "paid" && order.reviewStatus === "confirmed" && toSource.length) {
    const products = await getD1().prepare(`SELECT p.sku,
      CASE WHEN json_valid(p.metadata_json) THEN json_extract(p.metadata_json, '$.supplierProductUrl') END AS variantUrl,
      CASE WHEN json_valid(g.metadata_json) THEN json_extract(g.metadata_json, '$.supplierProductUrl') END AS groupUrl
      FROM products p LEFT JOIN products g ON g.id=p.product_group_id AND g.owner_id=p.owner_id
      WHERE p.owner_id=? AND p.sku IN (${toSource.map(() => "?").join(",")})`)
      .bind(ownerId, ...toSource.map((line) => line.sku)).all<{ sku: string; variantUrl: unknown; groupUrl: unknown }>();
    for (const line of toSource) {
      const product = products.results.find(({ sku }) => sku === line.sku);
      const link = [product?.variantUrl, product?.groupUrl].find((value): value is string =>
        typeof value === "string" && value.length <= 2048 && isSupplierProductUrl(value));
      if (link) line.supplierProductUrl = link;
    }
  }
  const activeCheckout = activeLink && (activeLink.state === "creating" || activeLink.state === "open")
    ? { id: activeLink.id, provider: checkoutProvider(activeLink), state: activeLink.state, expiresAt: activeLink.expiresAt, createdAt: activeLink.createdAt }
    : null;
  return { ...summary(order), phone: order.phone, postalCode: order.postalCode, shippingAddress: order.shippingAddress, deliveryMethod: order.deliveryMethod, shippingCents: order.shippingCents, fulfillmentMode: order.fulfillmentMode, reviewNote: order.reviewNote, lines, shipments: packages.results.map(shipment), afterSales: cases.map(afterSale), auditEvents: audit.results, activeCheckout };
}

// Every mutation is one atomic D1/SQLite batch. The CHECK gate verifies the complete
// read snapshot INSIDE the transaction, including payment/version and stock guards.
function orderGuard(ownerId: string, order: RawOrder, extra = "1=1", values: unknown[] = []): { sql: string; values: unknown[] } {
  return { sql: `EXISTS(SELECT 1 FROM orders WHERE owner_id=? AND id=? AND version=? AND payment_status=? AND review_status=? AND ${extra})`, values: [ownerId, order.id, order.version, order.paymentStatus, order.reviewStatus, ...values] };
}
function productGuard(ownerId: string, product: Product, extra = "1=1", values: unknown[] = []) {
  return { sql: `EXISTS(SELECT 1 FROM products WHERE owner_id=? AND id=? AND version=? AND ${extra})`, values: [ownerId, product.id, product.version, ...values] };
}
async function atomic(ownerId: string, order: RawOrder, action: string, note: string | null, details: unknown, guards: { sql: string; values: unknown[] }[], statements: Statement[]): Promise<OperationResult> {
  const db = getD1(); const id = crypto.randomUUID(); const now = new Date().toISOString();
  const gate = db.prepare(`INSERT INTO admin_operation_guards(id,allowed) SELECT ?,CASE WHEN ${guards.map((guard) => `(${guard.sql})`).join(" AND ")} THEN 1 ELSE 0 END`).bind(id, ...guards.flatMap((guard) => guard.values));
  try {
    await db.batch([gate, ...statements,
      db.prepare(`INSERT INTO admin_order_audit(id,owner_id,order_id,action,note,details_json,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), ownerId, order.id, action, note, JSON.stringify(details), ownerId, now),
      db.prepare(`DELETE FROM admin_operation_guards WHERE id=?`).bind(id),
    ]);
    return ok();
  } catch (error) {
    if (error instanceof Error && /constraint|CHECK|UNIQUE/i.test(error.message)) return conflict();
    throw error;
  }
}
function advanceOrder(ownerId: string, order: RawOrder, now: string): Statement {
  return getD1().prepare(`UPDATE orders SET version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(now, ownerId, order.id, order.version);
}
function inventoryAudit(ownerId: string, product: Product, quantity: number, now: string, note: string): Statement {
  return getD1().prepare(`INSERT INTO inventory_events(id,owner_id,product_id,quantity,resulting_stock,note,actor_id,created_at) SELECT ?,?,?,?,stock,?,?,? FROM products WHERE owner_id=? AND id=?`).bind(crypto.randomUUID(), ownerId, product.id, quantity, note, ownerId, now, ownerId, product.id);
}

export async function reviewOrder(ownerId: string, number: string, expectedVersion: number, decision: "confirm" | "cancel", note = ""): Promise<OperationResult> {
  if (!validVersion(expectedVersion) || !["confirm", "cancel"].includes(decision) || !text(note, 1000, decision === "cancel")) return invalid();
  const order = await readOrder(ownerId, number); if (!order) return fail("not_found", "Order not found.");
  if (order.version !== expectedVersion) return conflict();
  if (order.reviewStatus === "cancelled") return decision === "cancel" ? ok("Already cancelled.") : fail("cancelled", "A cancelled order cannot be confirmed.");
  const reservations = await readReservations(ownerId, order.id);
  const now = new Date().toISOString(); const guards = [orderGuard(ownerId, order)]; const statements: Statement[] = [];
  if (decision === "cancel") {
    const paymentOpen = await getD1().prepare("SELECT 1 FROM stripe_checkout_attempts WHERE owner_id=? AND order_id=? AND state='open'")
      .bind(ownerId, order.id).first();
    if (paymentOpen) return fail("payment_in_progress", "The customer has an open checkout. Confirm its outcome before cancelling this order.");
    guards.push({ sql: "NOT EXISTS(SELECT 1 FROM stripe_checkout_attempts WHERE owner_id=? AND order_id=? AND state='open')", values: [ownerId, order.id] });
    const shipped = await getD1().prepare(`SELECT count(*) AS count FROM shipments WHERE owner_id=? AND order_id=?`).bind(ownerId, order.id).first<{ count: number }>();
    if (shipped?.count) return fail("already_shipped", "Dispatched orders require an after-sale case, not cancellation.");
    guards.push({ sql: `NOT EXISTS(SELECT 1 FROM shipments WHERE owner_id=? AND order_id=?)`, values: [ownerId, order.id] });
    for (const reservation of reservations.filter((item) => item.remaining > 0)) {
      const products = await readProducts(ownerId, [{ sku: reservation.sku, quantity: reservation.remaining }]); const product = products[0];
      if (!product || product.reserved < reservation.remaining) return fail("inventory_inconsistent", "Reserved stock requires reconciliation before cancellation.");
      guards.push(productGuard(ownerId, product, "reserved>=?", [reservation.remaining]));
      statements.push(getD1().prepare(`UPDATE products SET reserved=reserved-?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(reservation.remaining, now, ownerId, product.id, product.version));
    }
    statements.push(getD1().prepare(`UPDATE order_reservations SET remaining=0 WHERE owner_id=? AND order_id=?`).bind(ownerId, order.id));
    // Cancellation never claims a refund happened. A paid cancellation enters a manual
    // refund queue; external payment/refund execution remains disabled.
    if (order.paymentStatus === "paid") {
      const lines = orderLines(order.lineItemsJson); if (!lines) return fail("invalid_order_lines", "Legacy order lines require reconciliation before a paid cancellation.");
      statements.push(getD1().prepare(`INSERT INTO after_sales(id,owner_id,order_id,kind,reason,lines_json,amount_cents,status,created_at,updated_at) VALUES(?,?,?,'refund',?,?,?,'refund_pending',?,?)`).bind(crypto.randomUUID(), ownerId, order.id, `Cancelled order: ${note.trim()}`, JSON.stringify(lines.map(({ sku, quantity }) => ({ sku, quantity }))), order.amountCents, now, now));
    }
    statements.push(getD1().prepare(`UPDATE orders SET review_status='cancelled',review_note=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(note.trim(), now, ownerId, order.id, order.version));
  } else {
    if (!order.shippingAddress?.trim() || !order.customerEmail?.trim() || !order.phone?.trim()) return fail("incomplete_address", "Confirm the recipient address, phone and email before approving the order.");
    const validatedLines = orderLines(order.lineItemsJson);
    if (!validatedLines) return fail("invalid_order_lines", "Order item snapshots are incomplete; do not confirm this order.");
    if (order.paymentStatus === "paid") {
      const lines = validatedLines;
      if (reservations.length) {
        const matching = reservations.length === lines.length && lines.every((line) =>
          reservations.find((item) => item.sku === line.sku)?.quantity === line.quantity);
        if (!matching) return fail("inventory_inconsistent", "Existing reservations require reconciliation.");
        if (order.reviewStatus === "confirmed") return ok("Already confirmed and reserved.");
        if (reservations.some((item) => item.shipped || item.remaining !== item.quantity)) {
          return fail("inventory_inconsistent", "Existing reservations require reconciliation.");
        }
      } else {
        if (["handoff", "transit", "delivered"].includes(order.status)) return fail("legacy_fulfillment", "This legacy order already reports dispatch. Reconcile historical shipments before adding reservations.");
        const products = await readProducts(ownerId, lines); if (products.length !== lines.length) return fail("product_missing", "An ordered SKU no longer exists.");
        for (const line of lines) {
          const product = products.find((item) => item.sku === line.sku)!;
          if (product.stock - product.reserved < line.quantity) return fail("insufficient_stock", `Insufficient available stock for ${line.sku}.`);
          guards.push(productGuard(ownerId, product, "stock-reserved>=?", [line.quantity]));
          statements.push(getD1().prepare(`UPDATE products SET reserved=reserved+?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(line.quantity, now, ownerId, product.id, product.version));
          statements.push(getD1().prepare(`INSERT INTO order_reservations(id,owner_id,order_id,product_id,sku,quantity,remaining,created_at) VALUES(?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), ownerId, order.id, product.id, line.sku, line.quantity, line.quantity, now));
        }
      }
    } else if (order.paymentStatus !== "pending") return fail("payment_ineligible", "Only pending or paid orders can be confirmed.");
    else if (order.reviewStatus === "confirmed") return ok("Recipient details already confirmed; payment is still pending.");
    statements.push(getD1().prepare(`UPDATE orders SET review_status='confirmed',review_note=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(note.trim() || null, now, ownerId, order.id, order.version));
  }
  return atomic(ownerId, order, decision === "confirm" ? "order_confirmed" : "order_cancelled", note.trim() || null, { paymentStatus: order.paymentStatus, inventoryReserved: decision === "confirm" && order.paymentStatus === "paid", lines: (orderLines(order.lineItemsJson) ?? []).map(({ sku, quantity }) => ({ sku, quantity })), releasedReservations: decision === "cancel" ? reservations.map(({ sku, remaining }) => ({ sku, quantity: remaining })) : [], refundExecuted: false }, guards, statements);
}

export async function createShipment(ownerId: string, number: string, expectedVersion: number, input: CreateShipmentInput): Promise<OperationResult> {
  if (!validVersion(expectedVersion) || !input || !modes.has(input.fulfillmentMode) || !quantities(input.lines) || !text(input.carrierCode, 40, true) || !text(input.trackingNumber, 100, true) || (input.note !== undefined && !text(input.note, 1000))) return invalid();
  const order = await readOrder(ownerId, number); if (!order) return fail("not_found", "Order not found.");
  if (order.version !== expectedVersion) return conflict();
  if (order.paymentStatus !== "paid") return fail("payment_required", "Payment must be completed before dispatch. Pending requests are not paid orders.");
  if (order.reviewStatus !== "confirmed") return fail("confirmation_required", "Confirm this order and reserve stock before dispatch.");
  const carrier = await resolveCarrierTracking(ownerId, input.carrierCode.trim(), input.trackingNumber.trim());
  if (!carrier) return fail("carrier_unavailable", "Choose an enabled carrier and a valid tracking number.");
  const lines = orderLines(order.lineItemsJson); if (!lines) return fail("invalid_order_lines", "Order item snapshots are incomplete.");
  const reservations = await readReservations(ownerId, order.id); const products = await readProducts(ownerId, input.lines);
  const now = new Date().toISOString(); const guards = [orderGuard(ownerId, order, "payment_status='paid' AND review_status='confirmed'")]; const statements: Statement[] = [];
  guards.push({ sql: `EXISTS(SELECT 1 FROM shipping_carriers WHERE owner_id=? AND code=? AND enabled=1)`, values: [ownerId, carrier.code] });
  for (const line of input.lines) {
    const original = lines.find((item) => item.sku === line.sku); const reservation = reservations.find((item) => item.sku === line.sku); const product = products.find((item) => item.sku === line.sku);
    if (!original || original.fulfillmentMode !== input.fulfillmentMode) return fail("invalid_route", "Each package must contain only ordered SKUs using the selected fulfillment route.");
    if (!reservation || reservation.remaining < line.quantity || !product || product.stock < line.quantity || product.reserved < line.quantity) return fail("insufficient_reserved_stock", `Not enough reserved, unshipped stock for ${line.sku}.`);
    guards.push(productGuard(ownerId, product, "stock>=? AND reserved>=?", [line.quantity, line.quantity]));
    guards.push({ sql: `EXISTS(SELECT 1 FROM order_reservations WHERE owner_id=? AND id=? AND remaining>=?)`, values: [ownerId, reservation.id, line.quantity] });
    statements.push(getD1().prepare(`UPDATE products SET stock=stock-?,reserved=reserved-?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(line.quantity, line.quantity, now, ownerId, product.id, product.version));
    statements.push(getD1().prepare(`UPDATE order_reservations SET remaining=remaining-?,shipped=shipped+? WHERE owner_id=? AND id=?`).bind(line.quantity, line.quantity, ownerId, reservation.id));
    statements.push(inventoryAudit(ownerId, product, -line.quantity, now, `Dispatch ${number}: ${carrier.code} ${input.trackingNumber.trim()}`));
  }
  statements.push(getD1().prepare(`INSERT INTO shipments(id,owner_id,order_id,fulfillment_mode,carrier_code,tracking_number,tracking_url,lines_json,status,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'shipped',?,?,?)`).bind(crypto.randomUUID(), ownerId, order.id, input.fulfillmentMode, carrier.code, input.trackingNumber.trim(), carrier.trackingUrl, JSON.stringify(canonicalLines(input.lines)), input.note?.trim() || null, now, now));
  statements.push(getD1().prepare(`UPDATE orders SET status='handoff',progress=64,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=? AND payment_status='paid' AND review_status='confirmed'`).bind(now, ownerId, order.id, order.version));
  const result = await atomic(ownerId, order, "shipment_dispatched", input.note?.trim() || null, { carrierCode: carrier.code, trackingNumber: input.trackingNumber.trim(), lines: canonicalLines(input.lines), source: "manual", stockDeducted: true }, guards, statements);
  if (result.ok && order.customerEmail) {
    void sendOrderShippedEmail({
      to: order.customerEmail, orderNumber: order.orderNumber, productName: order.productName,
      carrierCode: carrier.code, trackingNumber: input.trackingNumber.trim(), trackingUrl: carrier.trackingUrl,
    });
  }
  return result;
}

export async function updateShipment(ownerId: string, id: string, expectedVersion: number, input: UpdateShipmentInput): Promise<OperationResult> {
  if (!validVersion(expectedVersion) || !input || !["shipped", "transit", "delivered"].includes(input.status) || !text(input.note, 1000, true) || (input.trackingNumber !== undefined && !text(input.trackingNumber, 100, true))) return invalid();
  const row = await getD1().prepare(`SELECT ${shipmentColumns} FROM shipments s JOIN orders o ON o.id=s.order_id AND o.owner_id=s.owner_id WHERE s.owner_id=? AND s.id=?`).bind(ownerId, id).first<RawShipment>();
  if (!row) return fail("not_found", "Shipment not found."); if (row.version !== expectedVersion) return conflict();
  const rank = { shipped: 0, transit: 1, delivered: 2 };
  if (rank[input.status] < rank[row.status] || rank[input.status] > rank[row.status] + 1) return fail("invalid_transition", "Record tracking milestones in order: dispatched, in transit, delivered.");
  const order = await readOrder(ownerId, row.orderNumber); if (!order) return fail("not_found", "Order not found.");
  let trackingNumber = row.trackingNumber; let trackingUrl = row.trackingUrl;
  if (input.trackingNumber !== undefined && input.trackingNumber.trim() !== row.trackingNumber) {
    const carrier = await resolveCarrierTracking(ownerId, row.carrierCode, input.trackingNumber.trim()); if (!carrier) return fail("carrier_unavailable", "The carrier is disabled or the tracking number is invalid.");
    trackingNumber = input.trackingNumber.trim(); trackingUrl = carrier.trackingUrl;
  }
  const now = new Date().toISOString();
  const guards = [orderGuard(ownerId, order), { sql: `EXISTS(SELECT 1 FROM shipments WHERE owner_id=? AND id=? AND version=? AND status=?)`, values: [ownerId, id, row.version, row.status] }];
  const statements = [getD1().prepare(`UPDATE shipments SET status=?,tracking_number=?,tracking_url=?,note=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(input.status, trackingNumber, trackingUrl, input.note.trim(), now, ownerId, id, row.version),
    getD1().prepare(`UPDATE orders SET status=CASE WHEN NOT EXISTS(SELECT 1 FROM order_reservations WHERE owner_id=? AND order_id=? AND remaining>0) AND NOT EXISTS(SELECT 1 FROM shipments WHERE owner_id=? AND order_id=? AND status!='delivered') THEN 'delivered' WHEN NOT EXISTS(SELECT 1 FROM order_reservations WHERE owner_id=? AND order_id=? AND remaining>0) AND NOT EXISTS(SELECT 1 FROM shipments WHERE owner_id=? AND order_id=? AND status='shipped') THEN 'transit' ELSE 'handoff' END,
      progress=CASE WHEN NOT EXISTS(SELECT 1 FROM order_reservations WHERE owner_id=? AND order_id=? AND remaining>0) AND NOT EXISTS(SELECT 1 FROM shipments WHERE owner_id=? AND order_id=? AND status!='delivered') THEN 100 WHEN NOT EXISTS(SELECT 1 FROM order_reservations WHERE owner_id=? AND order_id=? AND remaining>0) AND NOT EXISTS(SELECT 1 FROM shipments WHERE owner_id=? AND order_id=? AND status='shipped') THEN 84 ELSE 64 END,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(ownerId, order.id, ownerId, order.id, ownerId, order.id, ownerId, order.id, ownerId, order.id, ownerId, order.id, ownerId, order.id, ownerId, order.id, now, ownerId, order.id, order.version)];
  return atomic(ownerId, order, "shipment_tracking_manual", input.note.trim(), { shipmentId: id, from: row.status, to: input.status, trackingNumber, source: "manual", stockDeducted: false }, guards, statements);
}

export async function createAfterSale(ownerId: string, number: string, expectedVersion: number, input: CreateAfterSaleInput): Promise<OperationResult> {
  if (!validVersion(expectedVersion) || !input || !["return", "refund"].includes(input.kind) || !quantities(input.lines) || !text(input.reason, 1000, true) || !Number.isSafeInteger(input.amountCents) || input.amountCents < 0) return invalid();
  const order = await readOrder(ownerId, number); if (!order) return fail("not_found", "Order not found."); if (order.version !== expectedVersion) return conflict();
  if (order.paymentStatus !== "paid" || order.reviewStatus === "cancelled") return fail("payment_required", "After-sales require a paid, non-cancelled order. Cancel unpaid requests instead.");
  const lines = orderLines(order.lineItemsJson); if (!lines) return fail("invalid_order_lines", "Order item snapshots are incomplete.");
  const reservations = await readReservations(ownerId, order.id); const cases = (await readCases(ownerId, order.id)).filter((item) => item.status !== "rejected");
  let itemAmount = 0;
  for (const line of input.lines) {
    const original = lines.find((item) => item.sku === line.sku); const shipped = reservations.find((item) => item.sku === line.sku)?.shipped ?? 0;
    const claimed = cases.reduce((sum, item) => sum + (safeLines(item.linesJson).find((entry) => entry.sku === line.sku)?.quantity ?? 0), 0);
    if (!original || line.quantity > shipped - claimed) return fail("quantity_exceeded", "After-sale quantities cannot exceed unclaimed dispatched items. Cancel unshipped orders instead.");
    itemAmount += original.priceCents * line.quantity;
  }
  if (input.amountCents > itemAmount || input.amountCents + cases.reduce((sum, item) => sum + item.amountCents, 0) > order.amountCents) return fail("amount_exceeded", "The requested refund exceeds the selected item value or order balance.");
  const now = new Date().toISOString();
  return atomic(ownerId, order, "after_sale_requested", input.reason.trim(), { kind: input.kind, lines: canonicalLines(input.lines), amountCents: input.amountCents, refundExecuted: false }, [orderGuard(ownerId, order, "payment_status='paid' AND review_status!='cancelled'")], [
    getD1().prepare(`INSERT INTO after_sales(id,owner_id,order_id,kind,reason,lines_json,amount_cents,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'requested',?,?)`).bind(crypto.randomUUID(), ownerId, order.id, input.kind, input.reason.trim(), JSON.stringify(canonicalLines(input.lines)), input.amountCents, now, now),
    advanceOrder(ownerId, order, now),
  ]);
}

export async function updateAfterSale(ownerId: string, id: string, expectedVersion: number, input: UpdateAfterSaleInput): Promise<OperationResult> {
  if (input?.action === "execute_refund") {
    return executeAfterSaleRefund(ownerId, id, expectedVersion, input.note);
  }
  if (!validVersion(expectedVersion) || !input || !["approve", "reject", "receive", "queue_refund", "close", "record_refund"].includes(input.action) || !text(input.note, 1000, true) || (input.restock !== undefined && typeof input.restock !== "boolean") || (input.restock && input.action !== "receive")) return invalid();
  const row = await getD1().prepare(`SELECT ${afterSaleColumns} FROM after_sales a JOIN orders o ON o.id=a.order_id AND o.owner_id=a.owner_id WHERE a.owner_id=? AND a.id=?`).bind(ownerId, id).first<RawAfterSale>();
  if (!row) return fail("not_found", "After-sale case not found."); if (row.version !== expectedVersion) return conflict();
  const order = await readOrder(ownerId, row.orderNumber); if (!order) return fail("not_found", "Order not found.");
  if (input.action === "record_refund") {
    if (row.status !== "refund_pending") return fail("invalid_transition", "Only refund-pending cases can record an external refund reference.");
    if (row.providerRefundId) return fail("already_refunded", "A refund reference has already been recorded for this case.");
    if (!text(input.providerRefundId, 120, true) || input.providerRefundId.trim().length < 4) {
      return fail("invalid_input", "Provide the provider refund reference ID (at least 4 characters).");
    }
    const refundRef = input.providerRefundId.trim();
    const now = new Date().toISOString();
    const guards = [
      orderGuard(ownerId, order),
      { sql: `EXISTS(SELECT 1 FROM after_sales WHERE owner_id=? AND id=? AND version=? AND status='refund_pending' AND provider_refund_id IS NULL)`, values: [ownerId, id, row.version] },
    ];
    const statements: Statement[] = [
      getD1().prepare(`UPDATE after_sales SET status='closed',note=?,provider_refund_id=?,refund_provider='external',refunded_at=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`)
        .bind(input.note.trim(), refundRef, now, now, ownerId, id, row.version),
      getD1().prepare(`UPDATE orders SET
        payment_status=CASE WHEN payment_status='paid' AND amount_cents>0 AND (
          SELECT COALESCE(SUM(amount_cents),0) FROM after_sales WHERE owner_id=? AND order_id=? AND status='closed' AND provider_refund_id IS NOT NULL
        )>=amount_cents THEN 'refunded' ELSE payment_status END,
        version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`)
        .bind(ownerId, order.id, now, ownerId, order.id, order.version),
    ];
    const result = await atomic(ownerId, order, "after_sale_record_refund", input.note.trim(),
      { caseId: id, from: row.status, to: "closed", restocked: false, refundExecuted: true, refundProvider: "external", providerRefundId: refundRef, amountCents: row.amountCents },
      guards, statements);
    if (result.ok && order.customerEmail && row.amountCents > 0) {
      void sendOrderRefundedEmail({
        to: order.customerEmail, orderNumber: order.orderNumber, productName: order.productName,
        amountCents: row.amountCents, currency: order.currency, refundReference: refundRef,
      });
    }
    return result;
  }
  const target = { approve: "approved", reject: "rejected", receive: "received", queue_refund: "refund_pending", close: "closed" } as const;
  const allowed = input.action === "approve" ? row.status === "requested" : input.action === "reject" ? row.status === "requested" : input.action === "receive" ? row.kind === "return" && row.status === "approved" : input.action === "queue_refund" ? (row.kind === "refund" && row.status === "approved") || (row.kind === "return" && row.status === "received") : row.status === "received" && row.amountCents === 0;
  // Plain "close" can never bypass refund settlement on a refund_pending case.
  if (!allowed) return fail("invalid_transition", row.status === "refund_pending" && input.action === "close" ? "Refund execution is disabled. Keep this case in the pending-refund queue; do not mark it completed." : "This action is not allowed for the current case state.");
  const now = new Date().toISOString(); const guards = [orderGuard(ownerId, order), { sql: `EXISTS(SELECT 1 FROM after_sales WHERE owner_id=? AND id=? AND version=? AND status=? AND restocked=?)`, values: [ownerId, id, row.version, row.status, row.restocked] }]; const statements: Statement[] = [];
  if (input.action === "receive" && input.restock) {
    const lines = safeLines(row.linesJson); if (!lines.length || row.restocked) return fail("invalid_return", "Returned quantities cannot be restocked twice.");
    const products = await readProducts(ownerId, lines); if (products.length !== lines.length) return fail("product_missing", "An original SKU is missing; reconcile it before restocking.");
    for (const line of lines) {
      const product = products.find((item) => item.sku === line.sku)!;
      if (!Number.isSafeInteger(product.stock + line.quantity) || product.stock + line.quantity > 1_000_000) return fail("stock_limit", "Inventory exceeds the supported limit.");
      guards.push(productGuard(ownerId, product));
      statements.push(getD1().prepare(`UPDATE products SET stock=stock+?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(line.quantity, now, ownerId, product.id, product.version));
      statements.push(inventoryAudit(ownerId, product, line.quantity, now, `Verified return ${id}: ${input.note.trim()}`));
    }
  }
  statements.push(getD1().prepare(`UPDATE after_sales SET status=?,note=?,restocked=CASE WHEN ?=1 THEN 1 ELSE restocked END,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`).bind(target[input.action], input.note.trim(), input.action === "receive" && input.restock ? 1 : 0, now, ownerId, id, row.version));
  statements.push(advanceOrder(ownerId, order, now));
  return atomic(ownerId, order, `after_sale_${input.action}`, input.note.trim(), { caseId: id, from: row.status, to: target[input.action], restocked: Boolean(input.restock), refundExecuted: false, paymentStatusUnchanged: true }, guards, statements);
}

export async function executeAfterSaleRefund(ownerId: string, id: string, expectedVersion: number, note: string): Promise<OperationResult> {
  if (!validVersion(expectedVersion) || !text(note, 1000, true)) return invalid();
  const row = await getD1().prepare(`SELECT ${afterSaleColumns} FROM after_sales a JOIN orders o ON o.id=a.order_id AND o.owner_id=a.owner_id WHERE a.owner_id=? AND a.id=?`).bind(ownerId, id).first<RawAfterSale>();
  if (!row) return fail("not_found", "After-sale case not found.");
  if (row.version !== expectedVersion) return conflict();
  if (row.status !== "refund_pending") return fail("invalid_transition", "Only refund-pending cases can execute a provider refund.");
  if (row.providerRefundId) return fail("already_refunded", "A refund has already been recorded for this case.");
  if (row.amountCents <= 0) return fail("invalid_input", "Refund amount must be positive.");
  const order = await readOrder(ownerId, row.orderNumber);
  if (!order) return fail("not_found", "Order not found.");
  if (order.paymentStatus !== "paid") return fail("payment_ineligible", "Only paid orders can be refunded through the payment provider.");

  const paidLink = await getD1().prepare(`SELECT ${stripeColumns} FROM stripe_checkout_attempts a
    JOIN orders o ON o.owner_id=a.owner_id AND o.id=a.order_id
    WHERE a.owner_id=? AND a.order_id=? AND a.state='paid' AND a.session_id IS NOT NULL
    ORDER BY a.created_at DESC LIMIT 1`).bind(ownerId, order.id).first<StripeOrderLink>();
  if (!paidLink?.sessionId) {
    return fail("payment_reference_missing", "未找到该订单的在线支付流水，请在原收款渠道退款后使用「登记外部退款并结案」。");
  }
  const provider = checkoutProvider(paidLink);
  const configured = provider === "waffo" ? waffoConfigured() : stripeLiveConfigured();
  if (!configured) {
    return fail("provider_unconfigured", "当前管理服务未配置该渠道正式支付密钥，请在支付商后台退款后使用「登记外部退款并结案」。");
  }

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`miova-refund:${ownerId}:${row.id}`));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const refundRequestId = "r" + hex.slice(0, 31);

  let refund: { refundId: string; status: string };
  try {
    refund = provider === "waffo"
      ? await refundWaffoOrder({ acquiringOrderId: paidLink.sessionId, refundRequestId, amountCents: row.amountCents, reason: note })
      : await refundStripeSession({ sessionId: paidLink.sessionId, refundRequestId, amountCents: row.amountCents, reason: note });
  } catch (error) {
    return fail("refund_provider_error", error instanceof HttpError ? error.message : "支付渠道退款接口调用失败，请核对渠道后台状态后重试。");
  }

  const now = new Date().toISOString();
  const guards = [
    orderGuard(ownerId, order),
    { sql: `EXISTS(SELECT 1 FROM after_sales WHERE owner_id=? AND id=? AND version=? AND status='refund_pending' AND provider_refund_id IS NULL)`, values: [ownerId, id, row.version] },
  ];
  const statements: Statement[] = [
    getD1().prepare(`UPDATE after_sales SET status='closed',note=?,provider_refund_id=?,refund_provider=?,refunded_at=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`)
      .bind(note.trim(), refund.refundId, provider, now, now, ownerId, id, row.version),
    getD1().prepare(`UPDATE orders SET
      payment_status=CASE WHEN payment_status='paid' AND amount_cents>0 AND (
        SELECT COALESCE(SUM(amount_cents),0) FROM after_sales WHERE owner_id=? AND order_id=? AND status='closed' AND provider_refund_id IS NOT NULL
      )>=amount_cents THEN 'refunded' ELSE payment_status END,
      version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`)
      .bind(ownerId, order.id, now, ownerId, order.id, order.version),
  ];
  const result = await atomic(ownerId, order, "after_sale_execute_refund", note.trim(),
    { caseId: id, from: row.status, to: "closed", restocked: false, refundExecuted: true, refundProvider: provider, providerRefundId: refund.refundId, providerStatus: refund.status, amountCents: row.amountCents },
    guards, statements);
  if (result.ok && order.customerEmail) {
    void sendOrderRefundedEmail({
      to: order.customerEmail, orderNumber: order.orderNumber, productName: order.productName,
      amountCents: row.amountCents, currency: order.currency, refundReference: refund.refundId,
    });
  }
  return result;
}

export async function cancelCustomerUnpaidOrder(ownerId: string, customerUserId: string, orderNumber: string, reason = ""): Promise<OperationResult> {
  if (!text(customerUserId, 128, true) || !text(orderNumber, 32, true) || !text(reason, 500)) return invalid();
  const order = await getD1().prepare(`SELECT ${orderColumns}, customer_user_id AS customerUserId FROM orders WHERE owner_id=? AND order_number=? AND customer_user_id=?`)
    .bind(ownerId, orderNumber.trim().toUpperCase(), customerUserId.trim()).first<RawOrder & { customerUserId: string | null }>();
  if (!order) return fail("not_found", "Order not found.");
  if (order.reviewStatus === "cancelled") return ok("Order is already cancelled.");
  if (order.paymentStatus !== "pending") return fail("payment_already_settled", "Paid orders cannot be cancelled directly. Submit an after-sale request instead.");
  const openCheckout = await getD1().prepare(`SELECT 1 FROM stripe_checkout_attempts WHERE owner_id=? AND order_id=? AND state='open'`)
    .bind(ownerId, order.id).first();
  if (openCheckout) return fail("payment_in_progress", "There is an active payment session for this order. Wait for it to finish or expire before cancelling.");
  const shipped = await getD1().prepare(`SELECT 1 FROM shipments WHERE owner_id=? AND order_id=?`).bind(ownerId, order.id).first();
  if (shipped) return fail("already_shipped", "Dispatched orders cannot be cancelled.");
  const reserved = await getD1().prepare(`SELECT 1 FROM order_reservations WHERE owner_id=? AND order_id=? AND remaining>0`).bind(ownerId, order.id).first();
  if (reserved) return fail("payment_in_progress", "Stock is temporarily held for an active checkout session.");

  const now = new Date().toISOString();
  const note = reason.trim() ? `Buyer cancelled: ${reason.trim()}` : "Buyer cancelled unpaid order";
  const guards = [
    orderGuard(ownerId, order, "payment_status='pending' AND review_status!='cancelled'"),
    { sql: `NOT EXISTS(SELECT 1 FROM stripe_checkout_attempts WHERE owner_id=? AND order_id=? AND state='open')`, values: [ownerId, order.id] },
    { sql: `NOT EXISTS(SELECT 1 FROM shipments WHERE owner_id=? AND order_id=?)`, values: [ownerId, order.id] },
    { sql: `NOT EXISTS(SELECT 1 FROM order_reservations WHERE owner_id=? AND order_id=? AND remaining>0)`, values: [ownerId, order.id] },
  ];
  const statements = [
    getD1().prepare(`UPDATE orders SET review_status='cancelled',review_note=?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?`)
      .bind(note, now, ownerId, order.id, order.version),
  ];
  return atomic(ownerId, order, "customer_order_cancelled", note, { customerUserId: customerUserId.trim(), refundExecuted: false }, guards, statements);
}

export async function createCustomerAfterSale(ownerId: string, customerUserId: string, orderNumber: string, input: CreateAfterSaleInput): Promise<OperationResult> {
  if (!text(customerUserId, 128, true) || !text(orderNumber, 32, true)) return invalid();
  const order = await getD1().prepare(`SELECT id, order_number AS orderNumber, version FROM orders WHERE owner_id=? AND order_number=? AND customer_user_id=?`)
    .bind(ownerId, orderNumber.trim().toUpperCase(), customerUserId.trim()).first<{ id: string; orderNumber: string; version: number }>();
  if (!order) return fail("not_found", "Order not found.");
  return createAfterSale(ownerId, order.orderNumber, order.version, input);
}

export type StripeOrderLink = {
  id: string; orderId: string; orderNumber: string; amountCents: number; expiresAt: number;
  sessionId: string | null; state: "creating" | "open" | "paid" | "expired"; createdAt: string;
};
const stripeColumns = `a.id,a.order_id AS orderId,o.order_number AS orderNumber,a.amount_cents AS amountCents,
  a.expires_at AS expiresAt,a.session_id AS sessionId,a.state,a.created_at AS createdAt`;
async function readStripeLink(ownerId: string, where: "id" | "order_id", value: string) {
  return getD1().prepare(`SELECT ${stripeColumns} FROM stripe_checkout_attempts a
    JOIN orders o ON o.owner_id=a.owner_id AND o.id=a.order_id WHERE a.owner_id=? AND a.${where}=?
    ${where === "order_id" ? "AND a.state IN ('creating','open')" : ""} LIMIT 1`)
    .bind(ownerId, value).first<StripeOrderLink>();
}
export function lookupStripeLink(ownerId: string, reference: string) {
  return readStripeLink(ownerId, "id", reference);
}

export function activeStripeOrderLink(ownerId: string, orderId: string) {
  return readStripeLink(ownerId, "order_id", orderId);
}

export async function listExpiredCheckoutLinks(ownerId: string, limit = 5): Promise<StripeOrderLink[]> {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
  const now = Math.floor(Date.now() / 1000);
  const rows = await getD1().prepare(`SELECT ${stripeColumns} FROM stripe_checkout_attempts a
    JOIN orders o ON o.owner_id=a.owner_id AND o.id=a.order_id
    WHERE a.owner_id=? AND a.state='open' AND a.expires_at<=? AND o.payment_status='pending' AND o.review_status!='cancelled'
    ORDER BY a.expires_at ASC LIMIT ?`).bind(ownerId, now, safeLimit).all<StripeOrderLink>();
  return rows.results;
}

export async function expireStaleCreatingLinks(ownerId: string, orderId?: string): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const statement = orderId
    ? getD1().prepare(`UPDATE stripe_checkout_attempts SET state='expired' WHERE owner_id=? AND order_id=? AND state='creating' AND expires_at<=?`).bind(ownerId, orderId, now)
    : getD1().prepare(`UPDATE stripe_checkout_attempts SET state='expired' WHERE owner_id=? AND state='creating' AND expires_at<=?`).bind(ownerId, now);
  return (await statement.run()).meta.changes ?? 0;
}

export async function readOrderPaymentTarget(ownerId: string, number: string) {
  const order = await readOrder(ownerId, number);
  return order ? { id: order.id, orderNumber: order.orderNumber, customerEmail: order.customerEmail, paymentStatus: order.paymentStatus, reviewStatus: order.reviewStatus } : null;
}

export async function stripeBuyerOrder(ownerId: string, number: string, email: string) {
  const order = await readOrder(ownerId, number);
  return order?.source === "storefront" && order.customerEmail?.toLowerCase() === email ? order : null;
}

// Keep the original table and its unique active-order index for both gateways.
// Stripe references are UUIDs. Waffo requires at most 32 characters.
export function checkoutProvider(link: Pick<StripeOrderLink, "id">): "waffo" | "stripe" {
  return /^w[a-f0-9]{31}$/.test(link.id) ? "waffo" : "stripe";
}
export async function prepareStripeLink(ownerId: string, order: RawOrder, provider: "stripe" | "waffo" = "stripe") {
  const db = getD1();
  const now = Math.floor(Date.now() / 1000);
  // A failed creation has never exposed a checkout URL and holds no inventory.
  await db.prepare(`UPDATE stripe_checkout_attempts SET state='expired'
    WHERE owner_id=? AND order_id=? AND state='creating' AND expires_at<=?`).bind(ownerId, order.id, now).run();
  const existing = await readStripeLink(ownerId, "order_id", order.id);
  if (existing) return existing;
  await db.prepare(`INSERT INTO stripe_checkout_attempts(id,owner_id,order_id,amount_cents,state,expires_at,created_at)
    SELECT ?,owner_id,id,amount_cents,'creating',?,? FROM orders
    WHERE owner_id=? AND id=? AND version=? AND source='storefront' AND payment_status='pending'
      AND review_status!='cancelled' ON CONFLICT DO NOTHING`)
    .bind(provider === "waffo" ? "w" + crypto.randomUUID().replaceAll("-", "").slice(1) : crypto.randomUUID(), now + 45 * 60, new Date().toISOString(), ownerId, order.id, order.version).run();
  return readStripeLink(ownerId, "order_id", order.id);
}

export async function reserveStripeCheckout(ownerId: string, link: StripeOrderLink, sessionId: string) {
  const order = await readOrder(ownerId, link.orderNumber);
  if (!order || order.id !== link.orderId || order.paymentStatus !== "pending" || order.reviewStatus === "cancelled" ||
      order.currency !== "USD" || order.amountCents !== link.amountCents) return conflict();
  const lines = orderLines(order.lineItemsJson);
  const country = shippingCountries.find((value) => order.destination.endsWith(`, ${destinations[value].en}`));
  const method = shippingMethods.find((value) => value === order.deliveryMethod) as ShippingMethod | undefined;
  if (!lines || !country || !method) return fail("order_changed", "Review the items and delivery again before paying.");

  const db = getD1();
  const now = new Date().toISOString();
  const guards = [orderGuard(ownerId, order), {
    sql: `EXISTS(SELECT 1 FROM stripe_checkout_attempts WHERE owner_id=? AND id=? AND state='creating' AND expires_at>?)
      AND NOT EXISTS(SELECT 1 FROM order_reservations WHERE owner_id=? AND order_id=?)
      AND EXISTS(SELECT 1 FROM payment_settings WHERE owner_id=? AND json_extract(settings_json,?)=1)`,
    values: [ownerId, link.id, Math.floor(Date.now() / 1000), ownerId, order.id, ownerId, `$.${checkoutProvider(link)}LiveEnabled`],
  }];
  const products = await readProducts(ownerId, lines);
  const statements: Statement[] = [];
  let weightGrams = 0, subtotalCents = 0;
  for (const line of lines) {
    const product = products.find((item) => item.sku === line.sku);
    const item = product?.storefrontId ? await getStorefrontProduct(ownerId, product.storefrontId) : null;
    if (!product || !item || item.inventory < line.quantity || product.stock - product.reserved < line.quantity) {
      return fail("stock_changed", "Stock changed. Review your items before paying.");
    }
    if (item.priceCents !== line.priceCents || !shipsToCountry(item.shippingDestinations, country) ||
        item.fulfillmentMode !== line.fulfillmentMode) return fail("order_changed", "The price or delivery changed. Review a new checkout before paying.");
    weightGrams += (item.shippingWeightGrams ?? 500) * line.quantity;
    subtotalCents += line.priceCents * line.quantity;
    guards.push(productGuard(ownerId, product,
      `status='active' AND stock-reserved>=? AND (product_group_id IS NULL OR EXISTS(
        SELECT 1 FROM products root WHERE root.id=products.product_group_id AND root.owner_id=products.owner_id AND root.status='active'))`,
      [line.quantity]));
    statements.push(
      db.prepare("UPDATE products SET reserved=reserved+?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?")
        .bind(line.quantity, now, ownerId, product.id, product.version),
      db.prepare("INSERT INTO order_reservations(id,owner_id,order_id,product_id,sku,quantity,remaining,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(), ownerId, order.id, product.id, line.sku, line.quantity, line.quantity, now),
    );
  }
  const quote = await quoteShipping(ownerId, { country, method, subtotalCents, weightGrams });
  if (!quote.available || quote.shippingCents !== order.shippingCents ||
      subtotalCents + order.shippingCents !== order.amountCents) {
    return fail("order_changed", "The shipping quote changed. Review a new checkout before paying.");
  }
  statements.push(
    db.prepare("UPDATE stripe_checkout_attempts SET state='open',session_id=? WHERE owner_id=? AND id=? AND state='creating'")
      .bind(sessionId, ownerId, link.id),
    advanceOrder(ownerId, order, now),
  );
  return atomic(ownerId, order, `${checkoutProvider(link)}_checkout_opened`, null, { reference: link.id, amountCents: link.amountCents }, guards, statements);
}

export async function settleStripeCheckout(ownerId: string, link: StripeOrderLink, state: "paid" | "expired") {
  if (link.state === state || link.state === "paid" || link.state === "expired") return ok();
  if (link.state !== "open" || !link.sessionId) return conflict();
  const order = await readOrder(ownerId, link.orderNumber);
  if (!order || order.id !== link.orderId || order.paymentStatus !== "pending" || order.reviewStatus === "cancelled" ||
      order.amountCents !== link.amountCents || order.currency !== "USD") return conflict();
  const db = getD1();
  const now = new Date().toISOString();
  const guards = [orderGuard(ownerId, order), {
    sql: "EXISTS(SELECT 1 FROM stripe_checkout_attempts WHERE owner_id=? AND id=? AND session_id=? AND state='open')",
    values: [ownerId, link.id, link.sessionId],
  }];
  const statements: Statement[] = [
    db.prepare("UPDATE stripe_checkout_attempts SET state=? WHERE owner_id=? AND id=? AND state='open'")
      .bind(state, ownerId, link.id),
  ];
  if (state === "expired") {
    const holds = await readReservations(ownerId, order.id);
    const products = await readProducts(ownerId, holds);
    for (const hold of holds) {
      const product = products.find((item) => item.id === hold.productId);
      if (!product || hold.shipped || product.reserved < hold.remaining) return conflict();
      guards.push(productGuard(ownerId, product, "reserved>=?", [hold.remaining]));
      statements.push(db.prepare("UPDATE products SET reserved=reserved-?,version=version+1,updated_at=? WHERE owner_id=? AND id=? AND version=?")
        .bind(hold.remaining, now, ownerId, product.id, product.version));
    }
    statements.push(db.prepare("DELETE FROM order_reservations WHERE owner_id=? AND order_id=?").bind(ownerId, order.id),
      advanceOrder(ownerId, order, now));
  } else {
    statements.push(db.prepare(`UPDATE orders SET payment_status='paid',status='purchase',progress=22,version=version+1,updated_at=?
        WHERE owner_id=? AND id=? AND version=?`).bind(now, ownerId, order.id, order.version));
  }
  const result = await atomic(ownerId, order, `${checkoutProvider(link)}_${state === "paid" ? "payment_confirmed" : "checkout_expired"}`,
    null, { reference: link.id, sessionId: link.sessionId, amountCents: link.amountCents }, guards, statements);
  if (result.ok && state === "paid" && order.customerEmail) {
    void sendOrderPaidEmail({
      to: order.customerEmail, orderNumber: order.orderNumber, productName: order.productName,
      amountCents: order.amountCents, currency: order.currency,
    });
  }
  if (!result.ok && (await lookupStripeLink(ownerId, link.id))?.state === state) return ok();
  return result;
}
