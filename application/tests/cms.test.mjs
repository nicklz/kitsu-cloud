import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { database } from "../scripts/sqlite.mjs";
import { calendarSql } from "../server/calendar-d1.mjs";
import {
  cmsApi,
  initialPortfolio,
  publishedPortfolio,
} from "../server/cms.mjs";
import { pageResponse } from "../server/pages.mjs";

test("owner drafts stay private, publish is atomic, cached public content refreshes and previous editions restore into drafts", async () => {
  const db = database(":memory:"),
    store = calendarSql(db),
    env = { DB: db, CALENDAR_ADMIN_TOKEN: "fixture-owner" };
  const call = async (action, input = {}, auth = env.CALENDAR_ADMIN_TOKEN) => {
    const r = await cmsApi(
      new Request("https://studio.test/api/cms/" + action, {
        method: "POST",
        headers: {
          authorization: "Bearer " + auth,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      }),
      env,
      store,
    );
    return { status: r.status, data: await r.json() };
  };
  assert.equal((await call("editor", {}, "guest")).status, 403);
  const start = await call("editor");
  assert.ok(start.data.published.biography.startsWith("Lorem ipsum"));
  assert.equal(start.data.version, 0);
  const changed = {
    ...initialPortfolio,
    biography: "Liz’s new biography",
    intro: "A test <tag> & dollar $&",
    seoTitle: "New portfolio edition",
  };
  const draft = await call("save", { version: 0, content: changed });
  assert.equal(draft.status, 200);
  assert.deepEqual(await publishedPortfolio(db, store), initialPortfolio);
  assert.equal(
    (await call("publish", { version: 0, content: changed })).status,
    409,
  );
  assert.equal(
    (
      await call("publish", {
        version: 1,
        content: { ...changed, biography: "" },
      })
    ).status,
    400,
  );
  const published = await call("publish", { version: 1, content: changed });
  assert.equal(published.data.version, 2);
  const publicContent = await publishedPortfolio(db, store);
  const html = await pageResponse(
    new Request("https://studio.test"),
    readFileSync("application/web/index.html", "utf8"),
    publicContent,
  ).text();
  assert.ok(html.includes("A test &lt;tag&gt; &amp; dollar $&amp;"));
  assert.ok(html.includes(changed.biography));
  assert.ok(html.includes("<title>New portfolio edition</title>"));
  assert.equal(
    (
      await call("restore", {
        version: 2,
        revision: published.data.history[0].revision,
      })
    ).data.draft.biography,
    initialPortfolio.biography,
  );
  assert.equal(
    (await publishedPortfolio(db, store)).biography,
    changed.biography,
  );
});
