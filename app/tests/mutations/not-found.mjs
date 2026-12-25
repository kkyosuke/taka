export default {
  files: {
    "notFoundPage": "src/app/not-found.tsx",
    "notFoundShared": "src/shared/not-found.ts",
  },
  cases: [
    ["notFoundShared", "index: false,", "index: true,"],
    ["notFoundShared", "follow: false,", "follow: true,"],
    ["notFoundShared", "href: \"/\",", "href: \"/404\","],
    ["notFoundShared", "href: \"https://kyosuke.dev/about?service=taka#contact\",", "href: \"https://kyosuke.dev/about#contact\","],
    ["notFoundPage", "export const metadata: Metadata = notFoundMetadata;", "const metadata: Metadata = notFoundMetadata;"],
    ["notFoundPage", "src=\"/brand/mascot.svg\"", "src=\"/brand/missing.svg\""],
  ],
};
