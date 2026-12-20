import { brandEnglish, brandName } from "@shared/brand";
import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { env } from "cloudflare:workers";
import { getStorefrontProductDetail } from "@backend/db/catalog";
import { storefrontOrigin } from "@/lib/site-origin";
import { ProductDetail } from "./product-detail";

export const dynamic = "force-dynamic";

const loadProduct = cache(async (id: string) => {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return null;
  const ownerId = (env as unknown as Record<string, string | undefined>).STORE_OWNER_ID?.trim();
  if (!ownerId) throw new Error("product_temporarily_unavailable");
  return getStorefrontProductDetail(ownerId, id);
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const product = await loadProduct(id);
  if (!product) return { title: `Product not found — ${brandName}`, robots: { index: false, follow: true } };
  return {
    title: `${product.name} — ${brandName}`,
    description: product.description.en,
    alternates: { canonical: `/product/${encodeURIComponent(product.listingId ?? product.id)}` },
    openGraph: { title: `${product.name} — ${brandName}`, description: product.description.en, type: "website" },
    twitter: { card: "summary", title: product.name, description: product.description.en },
  };
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const product = await loadProduct(id);
  if (!product) notFound();
  const origin = storefrontOrigin();
  const canonicalUrl = `${origin}/product/${encodeURIComponent(product.listingId ?? product.id)}`;
  const imageUrl = product.image.startsWith("https://") ? product.image : `${origin}${product.image.startsWith("/") ? product.image : `/${product.image}`}`;
  const inStock = product.variants?.length
    ? product.variants.some((variant) => variant.inventory > 0)
    : product.inventory > 0;
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description.en,
    sku: product.sku ?? product.id,
    image: [imageUrl],
    brand: { "@type": "Brand", name: brandEnglish },
    offers: {
      "@type": "Offer",
      url: canonicalUrl,
      priceCurrency: "USD",
      price: (product.priceCents !== undefined ? product.priceCents / 100 : product.price).toFixed(2),
      availability: inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    },
  };
  const safeJsonLd = JSON.stringify(structuredData).replace(/</g, "\\u003c");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd }} />
      <ProductDetail product={product} />
    </>
  );
}
