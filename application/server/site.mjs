import { cmsApi, publishedPortfolio } from "./cms.mjs";
import { api } from "./api.mjs";
import { calendarApi } from "./calendar.mjs";
import { calendarSql } from "./calendar-d1.mjs";
import { pageResponse } from "./pages.mjs";
import assets from "studio:assets";
import releaseParts from "studio:source";
export { seedCalendar } from "./calendar-seed.mjs";
export { calendarSql };
const template = new TextDecoder().decode(
  Uint8Array.from(atob(assets["/index.html"][1]), (c) => c.charCodeAt(0)),
);
export default {
  async fetch(request, env) {
    const source = new URL(request.url),
      path = source.pathname;
    if (path.startsWith("/api/calendar/")) {
      if (env.CALENDAR_API_ORIGIN) {
        const target = new URL(env.CALENDAR_API_ORIGIN);
        if (target.protocol !== "https:")
          return new Response("Calendar configuration error", { status: 503 });
        target.pathname = path;
        target.search = source.search;
        const headers = new Headers();
        for (const name of [
          "content-type",
          "authorization",
          "stripe-signature",
          "x-poll-voter",
        ]) {
          const value = request.headers.get(name);
          if (value) headers.set(name, value);
        }
        const options = { method: request.method, headers, redirect: "manual" };
        if (request.body)
          Object.assign(options, { body: request.body, duplex: "half" });
        return fetch(target, options);
      }
      return calendarApi(request, env, calendarSql(env.DB));
    }
    if (path.startsWith("/api/cms/"))
      return cmsApi(request, env, calendarSql(env.DB));
    if (path.startsWith("/api/")) return api(request, env);
    const content =
      path === "/" && env.DB
        ? await publishedPortfolio(env.DB, calendarSql(env.DB))
        : undefined;
    const page = pageResponse(request, template, content);
    if (page) return page;
    if (
      path === "/studio-source.zip" &&
      ["GET", "HEAD"].includes(request.method)
    ) {
      const bytes = () =>
        releaseParts.map((p) =>
          Uint8Array.from(atob(p.data ?? assets[p.path][1]), (c) =>
            c.charCodeAt(0),
          ),
        );
      return new Response(
        request.method === "HEAD" ? null : new Blob(bytes()),
        {
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": 'attachment; filename="Liz-Open-Studio.zip"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-cache",
          },
        },
      );
    }
    const asset =
      path !== "/index.html" && Object.hasOwn(assets, path)
        ? assets[path]
        : null;
    if (!asset || !["GET", "HEAD"].includes(request.method))
      return new Response("Page not found", { status: 404 });
    return new Response(
      request.method === "HEAD"
        ? null
        : Uint8Array.from(atob(asset[1]), (c) => c.charCodeAt(0)),
      {
        headers: {
          "Content-Type": asset[0],
          "Cache-Control": asset[0].startsWith("image/")
            ? "public,max-age=3600"
            : "no-cache",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "same-origin",
        },
      },
    );
  },
};
