// API Gateway HTTP API payload format 2.0 carries multiple cookies separately.
export function gatewayRequest(event, origin) {
  const http = event.requestContext.http;
  const headers = new Headers(event.headers);
  if (event.cookies?.length) headers.set("cookie", event.cookies.join("; "));
  headers.set("cf-connecting-ip", http.sourceIp || "unknown");
  const url =
    origin +
    (event.rawPath || "/") +
    (event.rawQueryString ? "?" + event.rawQueryString : "");
  const init = { method: http.method, headers };
  if (!["GET", "HEAD"].includes(http.method))
    init.body = event.isBase64Encoded
      ? Buffer.from(event.body || "", "base64")
      : event.body || "";
  return new Request(url, init);
}

export async function gatewayResponse(response) {
  const headers = Object.fromEntries(response.headers);
  const cookies = response.headers.getSetCookie();
  delete headers["set-cookie"];
  const type = headers["content-type"] || "";
  const binary =
    type.startsWith("image/") ||
    type.startsWith("font/") ||
    type === "application/zip";
  return {
    statusCode: response.status,
    headers,
    ...(cookies.length ? { cookies } : {}),
    isBase64Encoded: binary,
    body: binary
      ? Buffer.from(await response.arrayBuffer()).toString("base64")
      : await response.text(),
  };
}
