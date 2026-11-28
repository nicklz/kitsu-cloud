import test from "node:test";
import assert from "node:assert/strict";
import {
  gatewayRequest,
  gatewayResponse,
} from "../lambdas/web/aws-gateway.mjs";

test("v2 requests use the configured origin and reconstruct browser cookies", () => {
  const req = gatewayRequest(
    {
      requestContext: { http: { method: "GET", sourceIp: "192.0.2.1" } },
      rawPath: "/reservations",
      rawQueryString: "service=a%2Bb",
      headers: { host: "another.example", "cf-connecting-ip": "fake" },
      cookies: ["prefs=light", "__Host-studio=bound"],
    },
    "https://studio.example",
  );
  assert.equal(new URL(req.url).origin, "https://studio.example");
  assert.equal(new URL(req.url).searchParams.get("service"), "a+b");
  assert.equal(req.headers.get("cookie"), "prefs=light; __Host-studio=bound");
  assert.equal(req.headers.get("cf-connecting-ip"), "192.0.2.1");
});

test("v2 response emits individual Set-Cookie values and preserves redirects", async () => {
  const headers = new Headers({ location: "/reservations" });
  headers.append(
    "Set-Cookie",
    "__Host-studio=; Max-Age=0; Secure; Path=/; HttpOnly; SameSite=Lax",
  );
  headers.append(
    "Set-Cookie",
    "prefs=light; Expires=Sat, 01 Dec 2035 12:00:00 GMT",
  );
  const result = await gatewayResponse(
    new Response(null, { status: 303, headers }),
  );
  assert.equal(result.statusCode, 303);
  assert.equal(result.headers.location, "/reservations");
  assert.equal(result.headers["set-cookie"], undefined);
  assert.deepEqual(result.cookies, headers.getSetCookie());
});

test("v2 preserves binary assets, request bodies and plain responses", async () => {
  const req = gatewayRequest(
    {
      requestContext: { http: { method: "POST" } },
      rawPath: "/api/test",
      isBase64Encoded: true,
      body: "e30=",
    },
    "https://studio.example",
  );
  assert.equal(await req.text(), "{}");
  const binary = await gatewayResponse(
    new Response(Uint8Array.of(0, 255), {
      headers: { "Content-Type": "image/png" },
    }),
  );
  assert.equal(binary.isBase64Encoded, true);
  assert.equal(binary.body, "AP8=");
  const plain = await gatewayResponse(Response.json({ ok: true }));
  assert.equal(plain.cookies, undefined);
  assert.equal(plain.isBase64Encoded, false);
});
