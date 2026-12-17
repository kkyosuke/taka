import type { publicNews } from "./read.ts";
const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export function renderNews(items: Awaited<ReturnType<typeof publicNews>>) {
  const labels = {
    maintenance: "メンテナンス",
    feature: "新機能",
    news: "お知らせ",
  };
  return (
    items
      .map((n) => {
        const date = new Date(n.publishedAt!.getTime() + 9 * 3600000)
          .toISOString()
          .slice(0, 10);
        return `<details><summary><time datetime="${date}">${date.replaceAll("-", ".")}</time><small>${labels[n.category]}</small><b>${escape(n.title)}</b></summary><p>${escape(n.body).replaceAll("\n", "<br>")}</p></details>`;
      })
      .join("") || "<p>現在、お知らせはありません。</p>"
  );
}
