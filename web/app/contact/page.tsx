import type { Metadata } from "next";
import { brandName } from "@shared/brand";
import { PolicyPage } from "@/components/policy-page";
import { supportContactEmail } from "@/lib/site-origin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Contact & Support — ${brandName}`,
  description: `Track orders, submit return requests, or contact ${brandName} customer support.`,
  alternates: { canonical: "/contact" },
};

export default function ContactPolicyRoute() {
  return <PolicyPage slug="contact" supportEmail={supportContactEmail()} />;
}
