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
  .replace("<body>", "<body data-authenticated>");
await mkdir(".generated", { recursive: true });
await writeFile(".generated/board.html", board);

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
