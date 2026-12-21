import type { Metadata } from "next";
import { PublicFooter } from "@/components/layout/public-footer";
import { PublicNavbar } from "@/components/layout/public-navbar";
import { DoneForYouInfo } from "@/features/done-for-you/components/done-for-you-info";

export const metadata: Metadata = {
  alternates: { canonical: '/done-for-you' },
  title: "Done for You — Sendora",
  description:
    "A one-time service where Sendora implements the email security fixes for a domain you choose, with a before and after report.",
};

export default function DoneForYouPage() {
  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle text-on-surface">
      <PublicNavbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 py-10 outline-none sm:py-14"
      >
        <DoneForYouInfo />
      </main>
      <PublicFooter />
    </div>
  );
}
