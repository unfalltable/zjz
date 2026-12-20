import type { Metadata } from "next";
import { brandName } from "@shared/brand";
import { PolicyPage } from "@/components/policy-page";
import { supportContactEmail } from "@/lib/site-origin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Privacy Policy — ${brandName}`,
  description: `How ${brandName} collects, uses, and protects account, shipping, and order data without storing card details.`,
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPolicyRoute() {
  return <PolicyPage slug="privacy" supportEmail={supportContactEmail()} />;
}
