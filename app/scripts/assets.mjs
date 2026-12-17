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
// Serve the demo document only after the server has checked the session.
const template = await readFile("../docs/mockups/index.html", "utf8");
const board = template
  .replaceAll("../../assets/brand/", "/brand/")
  .replace(/(src|href)="([a-z]+\.(?:css|js))"/g, '$1="/demo/$2"')
  .replace(
    '<span class="user">KK</span>',
    '<a href="/account" class="settings" aria-label="アカウント設定">設定</a>',
  );
await mkdir(".generated", { recursive: true });
await writeFile(".generated/board.html", board);
await writeFile(
  "public/demo/app.css",
  "\n.settings { display:grid; place-items:center; min-width:44px; height:44px; color:#0645ba; }\n",
  { flag: "a" },
);
