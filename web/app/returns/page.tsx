import type { Metadata } from "next";
import { brandName } from "@shared/brand";
import { PolicyPage } from "@/components/policy-page";
import { supportContactEmail } from "@/lib/site-origin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Returns & Refunds Policy — ${brandName}`,
  description: `Order cancellation, 30-day return eligibility, inspection and original-method refund policy for ${brandName}.`,
  alternates: { canonical: "/returns" },
};

export default function ReturnsPolicyRoute() {
  return <PolicyPage slug="returns" supportEmail={supportContactEmail()} />;
}
