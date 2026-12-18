import LegalDocument, { type LegalPageProps } from "../legal-document";
export const metadata = { title: "プライバシーポリシー | TAKA" };
export const dynamic = "force-dynamic";
export default function Page(props: LegalPageProps) {
  return <LegalDocument kind="privacy" {...props} />;
}
