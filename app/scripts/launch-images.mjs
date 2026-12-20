import { readFile } from "node:fs/promises";
import sharp from "sharp";

// The OS launches before localStorage is available. Both platforms start
// with the default front pose, independently of the site and push icons.
export async function launchImages(svg, output = "public") {
  const { icons, background_color: background } = JSON.parse(
    await readFile("public/taka.webmanifest", "utf8"),
  );
  const front = sharp(Buffer.from(svg));
  for (const { sizes, src } of icons) {
    const [width, height] = sizes.split("x").map(Number);
    await front.clone().resize(width, height, { fit: "contain", background: "transparent" })
      .png().toFile(output + src);
  }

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
      const href = `/brand/launch-${width}x${height}.png`;
      await sharp({ create: { width, height, channels: 3, background } })
        .composite([{ input: bird }]).png().toFile(output + href);
      const media = `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: ${orientation})`;
      links.push(`<link rel="apple-touch-startup-image" media="${media}" href="${href}">`);
    }
  }
  return links.join("\n");
}
