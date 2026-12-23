import type { Metadata } from "next";
import { legalPageMetadata } from "@/shared/seo";
import LegalDocument, { type LegalPageProps } from "../legal-document";

export async function generateMetadata({ searchParams }: LegalPageProps): Promise<Metadata> {
  const { v } = await searchParams;
  return legalPageMetadata("terms", v !== undefined);
}
export const dynamic = "force-dynamic";
export default function Page(props: LegalPageProps) {
  return <LegalDocument kind="terms" {...props} />;
}
