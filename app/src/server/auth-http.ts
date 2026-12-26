export const MAX_AUTH_BODY_BYTES = 64 * 1024;
const noStoreHeaders = { "Cache-Control": "private, no-store" } as const;

export async function boundAuthRequest(
  request: Request,
  maxBytes = MAX_AUTH_BODY_BYTES,
): Promise<Request | Response> {
  if (request.method === "GET" || request.method === "HEAD") return request;
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) {
      return Response.json(
        { error: "入力内容を確認してください。" },
        { status: 400, headers: noStoreHeaders },
      );
    }
    if (Number(length) > maxBytes) {
      return Response.json(
        { error: "リクエストのサイズが大きすぎます。" },
        { status: 413, headers: noStoreHeaders },
      );
    }
  }
  if (!request.body) return request;
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return Response.json(
          { error: "リクエストのサイズが大きすぎます。" },
          { status: 413, headers: noStoreHeaders },
        );
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: merged,
  });
}

export function withNoStoreAuthHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
