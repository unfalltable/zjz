import type { Metadata } from "next";
import { brandName } from "@shared/brand";
import { PolicyPage } from "@/components/policy-page";
import { supportContactEmail } from "@/lib/site-origin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Shipping Policy — ${brandName}`,
  description: `Supported delivery countries, USD shipping quotes, order dispatch and tracking policy for ${brandName}.`,
  alternates: { canonical: "/shipping-policy" },
};

export default function ShippingPolicyRoute() {
  return <PolicyPage slug="shipping-policy" supportEmail={supportContactEmail()} />;
}
