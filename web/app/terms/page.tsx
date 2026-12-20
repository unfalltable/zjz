import type { Metadata } from "next";
import { brandName } from "@shared/brand";
import { PolicyPage } from "@/components/policy-page";
import { supportContactEmail } from "@/lib/site-origin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Terms of Service — ${brandName}`,
  description: `Terms governing browsing, customer accounts, orders, pricing and payments on ${brandName}.`,
  alternates: { canonical: "/terms" },
};

export default function TermsPolicyRoute() {
  return <PolicyPage slug="terms" supportEmail={supportContactEmail()} />;
}
