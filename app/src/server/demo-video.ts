// Workers Static Assets may return the whole file even for Range requests.
// Only the small, bundled demo recordings use this path.
export async function demoVideo(
  request: Request,
  assets: { fetch(request: Request): Promise<Response> },
) {
  const url = new URL(request.url);
  url.pathname = "/recordings" + url.pathname;
  const asset = await assets.fetch(new Request(url, { method: request.method }));
  if (asset.status !== 200) return asset;

  const headers = new Headers(asset.headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "public, max-age=86400");
  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("range") ?? "");
  if (
    request.method !== "GET" ||
    request.headers.has("if-range") ||
    !range ||
    (!range[1] && !range[2])
  )
    return new Response(asset.body, { headers });

  const bytes = await asset.arrayBuffer();
  const size = bytes.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${size}` },
    });
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}
