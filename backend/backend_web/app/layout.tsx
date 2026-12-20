import { brandName } from "@shared/brand";
import type { Metadata } from "next";
import "../../../web/app/globals.css";
import "./admin.css";
import "./admin-console.css";

export const metadata: Metadata = {
  title: `${brandName} · 管理后台`,
  robots: { index: false, follow: false },
  icons: { icon: "/favicon.svg" },
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
