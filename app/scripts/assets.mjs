// Share the reviewed UI and artwork without committing generated copies.
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
await mkdir("public/brand", { recursive: true });
await mkdir("public/demo", { recursive: true });
for (const asset of ["icon.svg", "wordmark.svg", "mascot.svg"]) {
  await copyFile("../assets/brand/" + asset, "public/brand/" + asset);
}
for (const file of await readdir("../docs/mockups")) {
  if (!/\.(css|js)$/.test(file)) continue;
  const source = await readFile("../docs/mockups/" + file, "utf8");
  await writeFile(
    "public/demo/" + file,
    source.replaceAll("../../assets/brand/", "/brand/"),
  );
}
// The public sample uses the local mock settings and never enters authenticated mode.
const template = await readFile("../docs/mockups/index.html", "utf8");
const demo = template
  .replaceAll("../../assets/brand/", "/brand/")
  .replace(/(src|href)="([a-z]+\.(?:css|js))"/g, '$1="/demo/$2"');
await writeFile("public/demo/preview.html", demo);
const board = demo
  .replace("<body>", "<body data-authenticated>")
  .replace("</head>", '<link rel="stylesheet" href="/live/board.css"></head>')
  .replace("/demo/data.js", "/live/model.js")
  .replace("/demo/detail.js", "/live/detail.js")
  .replace(/<small class="demo">デモ<\/small\s*>/, "")
  .replace(/<time>6月16日（月）<\/time>/g, "<time></time>")
  .replace(
    /<select aria-label="担当 AI">[\s\S]*?<\/select>/,
    '<select aria-label="担当 AI"></select><select id="project-filter" aria-label="プロジェクト"></select>',
  )
  .replace(
    "<main>",
    '<main><div id="load-state" role="status">タスクを読み込んでいます…</div>',
  );
await mkdir(".generated", { recursive: true });
await writeFile(".generated/board.html", board);

// Keep the standalone landing page usable from docs/ without an app server.
await mkdir("public/site", { recursive: true });
for (const file of ["site.css", "site.js", "courier.svg"]) {
  await copyFile("../docs/site/" + file, "public/site/" + file);
}
const site = (await readFile("../docs/site/index.html", "utf8"))
  .replaceAll("../../assets/brand/", "/brand/")
  .replace('"site.css"', '"/site/site.css"')
  .replace('"site.js"', '"/site/site.js"')
  .replace('"./courier.svg"', '"/site/courier.svg"')
  .replace('"../mockups/index.html"', '"/demo/preview.html"')
  .replace("<!-- account-links -->", '<a href="/login">ログイン</a>');
await writeFile(".generated/site.html", site);

// The PC console uses fictional data only. Serve its HTML behind the admin route.
const adminDir = "../docs/admin";
await mkdir("public/demo/admin", { recursive: true });
for (const file of ["admin.css", "data.js", "admin.js"]) {
  await copyFile(adminDir + "/" + file, "public/demo/admin/" + file);
}
const admin = (await readFile(adminDir + "/index.html", "utf8"))
  .replaceAll("../../assets/brand/", "/brand/")
  .replace(/(src|href)="([a-z]+\.(?:css|js))"/g, '$1="/demo/admin/$2"')
  .replace("<body>", "<body data-hosted>");
await writeFile(".generated/admin.html", admin);
