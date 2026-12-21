import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { homeScreen } from "../src/ui/home-screen.ts";

// Each manifest can be fetched by an installer without a session or cookies.
// All variants keep the default app ID, scope and start URL.
export async function launchImages(companion, output = "public") {
  const { manifest, appleIcon, launchPrefix, background } = homeScreen(companion);
  const original = homeScreen().manifest;
  const base = JSON.parse(await readFile("public" + original, "utf8"));
  if (manifest !== original) {
    base.background_color = background;
    for (const icon of base.icons) icon.src = `/brand/${companion.id}-${icon.sizes.split("x")[0]}.png`;
    for (const app of base.related_applications) if (app.platform === "webapp") app.url = manifest;
    await writeFile(output + manifest, JSON.stringify(base));
  }
  const front = sharp(Buffer.from(companion.svg));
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
