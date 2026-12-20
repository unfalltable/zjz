import type { MetadataRoute } from "next";
import { storefrontOrigin } from "@/lib/site-origin";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  const origin = storefrontOrigin();
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/ops", "/api/", "/account", "/checkout"],
      },
    ],
    sitemap: `${origin}/sitemap.xml`,
  };
}
