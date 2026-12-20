import { revalidatePath } from "next/cache";
import { requireStoreOperator } from "@backend/http/admin-access";
import { createCatalogProduct } from "@backend/db/catalog";
import { errorResponse, HttpError, json } from "@backend/http/json";

export const dynamic = "force-dynamic";

const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 200;

function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

function parseUsdCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/^\$/, "");
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  const value = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(value) && value >= 1 && value <= 100_000_000 ? value : null;
}

export async function POST(request: Request) {
  try {
    const owner = await requireStoreOperator(request);
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      throw new HttpError(415, "Use application/json.");
    }
    const origin = request.headers.get("origin");
    if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
      throw new HttpError(403, "Cross-site requests are not allowed.");
    }
    const rawText = await request.text();
    if (rawText.length > MAX_BYTES) throw new HttpError(413, "CSV payload exceeds 512 KB limit.");
    let parsedBody: unknown;
    try { parsedBody = JSON.parse(rawText); } catch { throw new HttpError(400, "Invalid JSON payload."); }
    const csv = typeof (parsedBody as { csv?: unknown })?.csv === "string" ? (parsedBody as { csv: string }).csv : "";
    if (!csv.trim()) throw new HttpError(422, "CSV content is empty.");

    const table = parseCsv(csv);
    if (table.length < 2) throw new HttpError(422, "CSV must include a header row and at least one product row.");
    const dataRows = table.slice(1);
    if (dataRows.length > MAX_ROWS) throw new HttpError(422, `Import at most ${MAX_ROWS} products per CSV upload.`);

    const headerIndex = new Map<string, number>();
    table[0].forEach((col, idx) => headerIndex.set(col.trim().toLowerCase(), idx));
    const cell = (row: string[], ...names: string[]) => {
      for (const name of names) {
        const idx = headerIndex.get(name);
        if (idx !== undefined) return (row[idx] ?? "").trim();
      }
      return "";
    };

    let created = 0;
    let skipped = 0;
    const errors: Array<{ row: number; sku: string; message: string }> = [];

    for (let i = 0; i < dataRows.length; i++) {
      const row = dataRows[i];
      const rowNum = i + 2;
      const sku = cell(row, "sku");
      const name = cell(row, "name", "product_name");
      const storefrontIdRaw = cell(row, "storefront_id", "slug") || sku.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      const priceCents = parseUsdCents(cell(row, "price_usd", "price"));
      const compareAtRaw = cell(row, "compare_at_usd", "compare_at");
      const compareAtCents = compareAtRaw ? parseUsdCents(compareAtRaw) : null;
      const category = (cell(row, "category") || "home").toLowerCase();
      const image = cell(row, "image", "image_url");
      const fulfillment = (cell(row, "fulfillment", "default_fulfillment") || "self").toLowerCase();
      const weightRaw = cell(row, "weight_grams", "shipping_weight_grams");
      const shippingWeightGrams = weightRaw ? Number(weightRaw) : 500;
      const descEn = cell(row, "description_en", "description") || name;
      const descZh = cell(row, "description_zh") || descEn;
      const detailEn = cell(row, "detail_en", "detail") || descEn;
      const detailZh = cell(row, "detail_zh") || detailEn;
      const supplierUrl = cell(row, "supplier_url", "supplier_product_url") || null;

      if (!sku || !name || priceCents === null || !image) {
        errors.push({ row: rowNum, sku: sku || "(missing)", message: "Missing or invalid required column (sku, name, price_usd, image)." });
        continue;
      }
      if (compareAtRaw && compareAtCents === null) {
        errors.push({ row: rowNum, sku, message: "Invalid compare_at_usd price." });
        continue;
      }
      if (!Number.isSafeInteger(shippingWeightGrams) || shippingWeightGrams < 1 || shippingWeightGrams > 1_000_000) {
        errors.push({ row: rowNum, sku, message: "Invalid weight_grams (must be 1..1000000)." });
        continue;
      }

      try {
        const result = await createCatalogProduct(owner, {
          sku,
          storefrontId: storefrontIdRaw,
          name,
          priceCents,
          compareAtCents,
          category: category as "home" | "tech" | "wear",
          image,
          defaultFulfillment: fulfillment as "self" | "marketplace" | "supplier",
          shippingWeightGrams,
          metadata: {
            color: "blue",
            badge: { en: "", zh: "", es: "" },
            description: { en: descEn, zh: descZh, es: descEn },
            detail: { en: detailEn, zh: detailZh, es: detailEn },
            ...(supplierUrl ? { supplierProductUrl: supplierUrl } : {}),
          },
        });
        if (result === "created") created++;
        else skipped++;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "invalid_product_update";
        errors.push({ row: rowNum, sku, message: msg });
      }
    }

    if (created > 0) {
      revalidatePath("/ops");
      revalidatePath("/");
    }
    return json({ ok: true, created, skipped, errors });
  } catch (error) {
    return errorResponse(error);
  }
}
