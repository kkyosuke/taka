import LegalDocument, { type LegalPageProps } from "../legal-document";
export const metadata = { title: "利用規約 | TAKA" };
export const dynamic = "force-dynamic";
export default function Page(props: LegalPageProps) {
  return <LegalDocument kind="terms" {...props} />;
}
