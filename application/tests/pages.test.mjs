import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { pageResponse } from "../server/pages.mjs";
const template = readFileSync("application/web/index.html", "utf8");
const view = (path) =>
  pageResponse(new Request("https://studio.example" + path), template);
test("each page has one visible heading, a captioned hero, unique share art and canonical URL in its initial HTML", async () => {
  const art = new Set();
  for (const route of ["/", "/wall", "/system-dashboard", "/reservations"]) {
    const html = await view(route).text();
    assert.equal((html.match(/<h1>/g) || []).length, 1);
    assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
    assert.match(html, /class="hero-img"[^>]+alt="[^"]+"/);
    const og = html.match(
      /property="og:image" content="https:\/\/studio.example(\/[^"]+)"/,
    )[1];
    assert.ok(existsSync("application/web" + og));
    art.add(og);
    assert.ok(
      html.includes(
        'rel="canonical" href="https://studio.example' + route + '"',
      ),
    );
    assert.ok(!html.includes("<!--META-->"));
    assert.match(html, /application\/ld\+json/);
  }
  assert.equal(art.size, 4);
  assert.equal(view("/journal").status, 308);
  assert.match(await view("/sitemap.xml").text(), /system-dashboard/);
  assert.ok(!(await view("/?tracking=prv").text()).includes("tracking=prv"));
});
