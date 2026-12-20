import type { MetadataRoute } from "next";
import { env } from "cloudflare:workers";
import { getStorefrontProducts } from "@backend/db/catalog";
import { storefrontOrigin } from "@/lib/site-origin";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = storefrontOrigin();
  const staticPaths = [
    { path: "/", priority: 1.0, changeFrequency: "daily" as const },
    { path: "/shipping-policy", priority: 0.4, changeFrequency: "monthly" as const },
    { path: "/returns", priority: 0.4, changeFrequency: "monthly" as const },
    { path: "/privacy", priority: 0.4, changeFrequency: "monthly" as const },
    { path: "/terms", priority: 0.4, changeFrequency: "monthly" as const },
    { path: "/contact", priority: 0.5, changeFrequency: "monthly" as const },
  ];
  const entries: MetadataRoute.Sitemap = staticPaths.map((item) => ({
    url: `${origin}${item.path}`,
    changeFrequency: item.changeFrequency,
    priority: item.priority,
  }));

  const ownerId = (env as unknown as Record<string, string | undefined>).STORE_OWNER_ID?.trim();
  if (ownerId) {
    try {
      const products = await getStorefrontProducts(ownerId);
      for (const product of products) {
        const canonicalId = product.listingId ?? product.id;
        entries.push({
          url: `${origin}/product/${encodeURIComponent(canonicalId)}`,
          changeFrequency: "weekly",
          priority: 0.8,
        });
      }
    } catch { /* Keep static entries valid even if catalog read fails transiently. */ }
  }
  return entries;
}
