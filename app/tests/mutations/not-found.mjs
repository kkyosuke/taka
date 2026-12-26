export default {
  files: {
    "notFoundPage": "src/app/not-found.tsx",
    "notFoundShared": "src/shared/not-found.ts",
  },
  cases: [
    ["notFoundShared", "robots: noIndexRobots,", "robots: { index: true, follow: false },"],
    ["notFoundShared", "robots: noIndexRobots,", "robots: { index: false, follow: true },"],
    ["notFoundShared", "href: \"/\",", "href: \"/404\","],
    ["notFoundShared", "href: TOKUSHOHO_CONTACT_URL,", "href: \"https://kyosuke.dev/about#contact\","],
    ["notFoundPage", "export const metadata: Metadata = notFoundMetadata;", "const metadata: Metadata = notFoundMetadata;"],
    ["notFoundPage", "src=\"/brand/mascot.svg\"", "src=\"/brand/missing.svg\""],
  ],
};
