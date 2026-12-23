import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { homeScreen } from "../src/ui/home-screen.ts";

// The Android launcher supplies its own menu. Keep each glyph legible at small sizes.
const shortcutArt = {
  create: ["#1556c7", "M8 6h8m-4-4v8M7 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-2M8 14h8m-8 3.5h5"],
  reply: ["#007c6d", "M5 3.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8L5 21v-3.5a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2ZM8 10l3 3 5-5"],
  today: ["#6647bf", "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 15h2m4 0h2"],
};

async function shortcutIcons(output) {
  for (const [key, [color, path]] of Object.entries(shortcutArt)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="-5 -5 34 34">
      <circle cx="12" cy="12" r="17" fill="${color}"/>
      <path d="${path}" fill="none" stroke="white" stroke-width="1.95" stroke-linejoin="round" stroke-linecap="round"/>
    </svg>`;
    await sharp(Buffer.from(svg)).png().toFile(`${output}/brand/shortcut-${key}.png`);
  }
}

// Each manifest can be fetched by an installer without a session or cookies.
// All variants keep the default app ID, scope and start URL.
export async function launchImages(companion, output = "public") {
  const { manifest, appleIcon, launchPrefix, background } = homeScreen(companion);
  const original = homeScreen().manifest;
  const base = JSON.parse(await readFile("public" + original, "utf8"));
  const chat = base.shortcuts.find(item => item.url === "/app?launch=ask");
  if (manifest === original) {
    await shortcutIcons(output);
  } else {
    chat.name = companion.name + "に聞く";
    chat.icons[0].src = `/brand/shortcut-${companion.id}.png`;
    base.background_color = background;
    for (const icon of base.icons) icon.src = `/brand/${companion.id}-${icon.sizes.split("x")[0]}.png`;
    for (const app of base.related_applications) if (app.platform === "webapp") app.url = manifest;
    await writeFile(output + manifest, JSON.stringify(base));
  }
  const front = sharp(Buffer.from(companion.svg));
  await front.clone().resize(96, 96, { fit: "contain", background: "transparent" })
    .png().toFile(output + chat.icons[0].src);
  for (const { sizes, src } of base.icons) {
    const [width, height] = sizes.split("x").map(Number);
    await front.clone().resize(width, height, { fit: "contain", background: "transparent" })
      .png().toFile(output + src);
  }
  // Opaque, with room for the rounded home screen mask.
  await front.clone().resize(152, 152, { fit: "contain", background })
    .extend({ top: 14, bottom: 14, left: 14, right: 14, background })
    .flatten({ background }).png().toFile(output + appleIcon);

  // WebKit requires a full-screen PNG matching the device and orientation.
  // Dimensions are portrait CSS pixels, followed by the device pixel ratio.
  const phones = [
    [320, 568, 2], [375, 667, 2], [414, 736, 3], [375, 812, 3],
    [414, 896, 2], [414, 896, 3], [390, 844, 3], [393, 852, 3],
    [402, 874, 3], [420, 912, 3], [428, 926, 3], [430, 932, 3], [440, 956, 3],
  ];
  const links = [];
  for (const [w, h, dpr] of phones) {
    const side = 88 * dpr;
    const bird = await front.clone().resize(side, side, { fit: "contain", background }).png().toBuffer();
    for (const orientation of ["portrait", "landscape"]) {
      const [width, height] = orientation === "portrait" ? [w * dpr, h * dpr] : [h * dpr, w * dpr];
      const size = `${width}x${height}`;
      const href = `${launchPrefix}${size}.png`;
      await sharp({ create: { width, height, channels: 3, background } })
        .composite([{ input: bird }]).png().toFile(output + href);
      const media = `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: ${orientation})`;
      links.push(`<link rel="apple-touch-startup-image" media="${media}" data-launch-size="${size}" href="${href}">`);
    }
  }
  return links.join("\n");
}
