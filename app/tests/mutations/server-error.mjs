export default {
  files: {
    "globalErrorPage": "src/app/global-error.tsx",
    "serverErrorPage": "src/app/error.tsx",
    "serverErrorShared": "src/shared/server-error.ts",
    "serverErrorView": "src/app/error-view.tsx",
  },
  cases: [
    ["serverErrorShared", "/^[A-Za-z0-9_-]{1,64}$/", "/^[A-Za-z0-9_-]{1,100}$/"],
    ["serverErrorShared", "typeof digest === \"string\" && safeDigestPattern.test(digest)", "typeof digest === \"string\""],
    ["serverErrorShared", "code: \"500\",", "code: \"200\","],
    ["serverErrorShared", "href: \"https://kyosuke.dev/about?service=taka#contact\",", "href: \"https://kyosuke.dev/about#contact\","],
    ["serverErrorPage", "<meta name=\"robots\" content=\"noindex, nofollow\" />", ""],
    ["serverErrorPage", "router.refresh();", ""],
    ["globalErrorPage", "<meta name=\"robots\" content=\"noindex, nofollow\" />", ""],
    ["globalErrorPage", "import \"./style.css\";", ""],
    ["serverErrorView", "src=\"/brand/mascot.svg\"", "src=\"/brand/missing.svg\""],
  ],
};
