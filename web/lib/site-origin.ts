import { env } from "cloudflare:workers";

export function storefrontOrigin(): string {
  const runtime = env as unknown as Record<string, string | undefined>;
  try {
    const raw = runtime.STOREFRONT_URL?.trim();
    if (raw) {
      const url = new URL(raw);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    }
  } catch { /* Fall back to canonical storefront origin. */ }
  return "https://mioboo.com";
}

export function supportContactEmail(): string | null {
  const runtime = env as unknown as Record<string, string | undefined>;
  const raw = runtime.SUPPORT_EMAIL?.trim() || runtime.ORDER_EMAIL_FROM?.trim() || "";
  if (!raw) return null;
  const match = raw.match(/<([^>\s]+@[^>\s]+)>/) ?? raw.match(/^([^\s@]+@[^\s@]+)$/);
  return match?.[1] ?? null;
}
