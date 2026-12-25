// Single source of truth for public OGP, canonical URLs, and crawl directives.
// Keep this module free of ORM/SDK dependencies.

import { adminPath, appPath } from "./routes.ts";

export const siteOrigin = "https://taka.kyosuke.dev";
export const siteName = "taka（鷹）";
export const siteTitle = "taka（鷹）｜散らばるAIの仕事を、ひとつの流れに。";
export const siteDescription =
  "散らばるAIの仕事を、ひとつの流れに。TAKAは、AIへの依頼から担当・成果の確認・次の作業まで、ひとつのボードで進められるタスク管理サービスです。";
export const ogDescription =
  "AIへの依頼から担当・成果の確認・次の作業まで、ひとつのボードで。";

export const ogImage = Object.freeze({
  url: "/ogp.png",
  width: 1200,
  height: 630,
  alt: "taka（鷹）｜散らばるAIの仕事を、ひとつの流れに。人とAIのタスク管理ボード",
});

export const indexablePaths = ["/", "/terms", "/privacy", "/tokushoho"] as const;

export const disallowedPaths = [
  "/api/",
  appPath,
  adminPath,
  "/account",
  "/consent",
  "/login",
  "/register",
  "/invite/",
  "/oauth/",
  "/mcp",
  "/demo",
] as const;

export const noIndexRobots = Object.freeze({
  index: false,
  follow: false,
});

const legalMeta = {
  terms: {
    path: "/terms",
    title: "利用規約 | TAKA",
    description: "人とAIのタスク管理ボード「TAKA」の利用規約です。",
  },
  privacy: {
    path: "/privacy",
    title: "プライバシーポリシー | TAKA",
    description: "人とAIのタスク管理ボード「TAKA」のプライバシーポリシーです。",
  },
  tokushoho: {
    path: "/tokushoho",
    title: "特定商取引法に基づく表記 | TAKA",
    description:
      "タスク管理サービス TAKA の有料プランに関する特定商取引法に基づく表記です。",
  },
} as const;

export function legalPageMetadata(kind: keyof typeof legalMeta, historicalVersion: boolean) {
  const info = legalMeta[kind];
  return {
    title: info.title,
    description: info.description,
    alternates: { canonical: info.path },
    openGraph: {
      type: "website" as const,
      siteName,
      locale: "ja_JP",
      title: info.title,
      description: info.description,
      url: info.path,
      images: [ogImage],
    },
    twitter: {
      card: "summary_large_image" as const,
      title: info.title,
      description: info.description,
      images: [ogImage.url],
    },
    ...(historicalVersion ? { robots: noIndexRobots } : {}),
  };
}
