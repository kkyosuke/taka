export default {
  files: {
    "adminRoute": "src/app/%5Fadmin/[[...section]]/route.ts",
    "appRoute": "src/app/app/route.ts",
    "routesShared": "src/shared/routes.ts",
  },
  cases: [
    ["routesShared", "`^\\\\/_admin(?:", "`^\\\\/admin(?:"],
    ["routesShared", "typeof next === \"string\" && adminSectionPattern.test(next)", "true"],
    ["routesShared", "if (!startup) return appPath;", "if (!startup) return \"/\";"],
    ["routesShared", "|notifications|", "|"],
    ["appRoute", "\"X-Robots-Tag\": \"noindex, nofollow\",", ""],
    ["adminRoute", "\"X-Robots-Tag\": \"noindex, nofollow\",", ""],
  ],
};
