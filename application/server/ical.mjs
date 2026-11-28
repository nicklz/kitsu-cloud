// Private calendar interoperability. All stored clocks and API timestamps use epoch seconds.
const IC_DAY = 86400;
const IC_REGISTRY = "ical:imports";
const IC_FEED = "ical:subscription";
const IC_WEEK = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const IC_PRIVATE = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};
const icJson = (value, status = 200) =>
  Response.json(value, { status, headers: IC_PRIVATE });
function icFail(message, status = 422) {
  throw Object.assign(new Error(message), { status });
}
function icNum(s, low, high) {
  if (!/^[0-9]+$/.test(s) || +s < low || +s > high)
    icFail("Recurrence number is outside the supported range.");
  return +s;
}
function icGuard(key, row) {
  return { key, version: row?.version || 0 };
}
function icPut(key, row, kind, stamp, data) {
  return { ...icGuard(key, row), put: { kind, stamp, expires: 0, data } };
}
function icHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function icHash(s) {
  return icHex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
  );
}
// Each expansion gets its own small cache. Probe both sides of DST transitions.
// An ambiguous fall-back wall time refers to its first occurrence.
function icClock() {
  const formats = new Map(),
    offsets = new Map();
  function format(zone) {
    if (!formats.has(zone)) {
      if (typeof zone !== "string" || !zone.length || zone.length > 80)
        icFail("Use a recognized IANA time zone.");
      try {
        formats.set(
          zone,
          new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            timeZoneName: "longOffset",
          }),
        );
      } catch {
        icFail(
          "Unknown time zone. Export using UTC or a standard IANA time zone.",
        );
      }
    }
    return formats.get(zone);
  }
  function offset(zone, instant) {
    const part = format(zone)
      .formatToParts(new Date(instant * 1000))
      .find((p) => p.type === "timeZoneName").value;
    if (part === "GMT" || part === "UTC") return 0;
    const m = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(part);
    if (!m) icFail("This time zone uses an unsupported offset.");
    return (m[1] === "+" ? 1 : -1) * (+m[2] * 3600 + +m[3] * 60 + +(m[4] || 0));
  }
  function resolve(wall, zone) {
    if (zone === "UTC") return wall;
    const day = Math.floor(wall / IC_DAY),
      key = zone + "/" + day;
    if (!offsets.has(key)) {
      const midnight = day * IC_DAY;
      offsets.set(key, [
        ...new Set([-2, 0, 2].map((i) => offset(zone, midnight + i * IC_DAY))),
      ]);
    }
    const candidates = offsets
      .get(key)
      .map((off) => wall - off)
      .filter((t) => t + offset(zone, t) === wall);
    return candidates.length ? Math.min(...candidates) : null;
  }
  return { resolve, format };
}
function icStamp(value, params, localZone, clock) {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(value);
  if (!m || +m[1] < 1900 || +m[1] > 2200)
    icFail(
      "Use a four-digit date between 1900 and 2200 and time with seconds.",
    );
  const date = !m[4],
    zone = m[7] ? "UTC" : params.TZID || localZone;
  if (
    (params.VALUE &&
      params.VALUE.toUpperCase() !== (date ? "DATE" : "DATE-TIME")) ||
    (params.TZID && (date || m[7]))
  )
    icFail("Date and time parameters disagree.");
  const wall =
    Date.UTC(
      +m[1],
      +m[2] - 1,
      +m[3],
      +(m[4] || 0),
      +(m[5] || 0),
      +(m[6] || 0),
    ) / 1000;
  const check = new Date(wall * 1000).toISOString().replace(/[-:]/g, "");
  if (!check.startsWith(value.slice(0, date ? 8 : 15)))
    icFail("This calendar contains an invalid date or time.");
  const instant = clock.resolve(wall, zone);
  if (instant === null)
    icFail(
      "An event names a local time skipped by a time-zone change. Export that time in UTC.",
    );
  return { date, zone, wall, instant };
}
function icRule(text, start, clock) {
  const fields = {};
  for (const part of text.toUpperCase().split(";")) {
    const [k, v, ...extra] = part.split("=");
    if (
      ![
        "FREQ",
        "INTERVAL",
        "COUNT",
        "UNTIL",
        "BYDAY",
        "BYMONTHDAY",
        "WKST",
      ].includes(k) ||
      !v ||
      extra.length ||
      k in fields
    )
      icFail(
        "Unsupported recurrence part " +
          k.slice(0, 32) +
          ". Export expanded individual events.",
      );
    fields[k] = v;
  }
  const freq = fields.FREQ;
  if (!["DAILY", "WEEKLY", "MONTHLY"].includes(freq))
    icFail(
      "Only daily, weekly and monthly recurrence is supported. Export other series as individual events.",
    );
  if (fields.COUNT && fields.UNTIL)
    icFail("A recurrence cannot contain both COUNT and UNTIL.");
  const r = {
    freq,
    interval: icNum(fields.INTERVAL || "1", 1, 999),
    weekStart: 1,
  };
  if (fields.COUNT) r.count = icNum(fields.COUNT, 1, 5000);
  if (fields.UNTIL) {
    const until = icStamp(fields.UNTIL, {}, start.zone, clock);
    if (until.date !== start.date)
      icFail("UNTIL and DTSTART must have matching date types.");
    r.until = until.instant;
  }
  if (fields.WKST) {
    r.weekStart = IC_WEEK.indexOf(fields.WKST);
    if (r.weekStart < 0) icFail("Unsupported start of week.");
  }
  if (fields.BYDAY) {
    r.byDay = fields.BYDAY.split(",").map((part) => {
      const match = /^([+-]?[1-5])?(SU|MO|TU|WE|TH|FR|SA)$/.exec(part);
      if (!match || (match[1] && freq !== "MONTHLY"))
        icFail(
          "Unsupported BYDAY recurrence. Export this series as individual events.",
        );
      return [IC_WEEK.indexOf(match[2]), Number(match[1] || 0)];
    });
  }
  if (fields.BYMONTHDAY) {
    if (freq === "WEEKLY") icFail("A weekly recurrence cannot use BYMONTHDAY.");
    r.byMonthDay = fields.BYMONTHDAY.split(",").map((v) => {
      if (!/^[+-]?\d{1,2}$/.test(v) || +v === 0 || Math.abs(+v) > 31)
        icFail("Invalid monthly recurrence day.");
      return +v;
    });
  }
  return r;
}
function icDuration(text) {
  const m =
    /^\+?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/.exec(
      text,
    );
  if (!m || !m.slice(1).some(Boolean) || text.endsWith("T"))
    icFail("Unsupported event duration.");
  const days = +(m[1] || 0) * 7 + +(m[2] || 0);
  const seconds = +(m[3] || 0) * 3600 + +(m[4] || 0) * 60 + +(m[5] || 0);
  if (days * IC_DAY + seconds > 366 * IC_DAY)
    icFail("Event duration exceeds one year.");
  return { days, seconds };
}
function icEvent(props, zone, clock) {
  const single = (name, required = false) => {
    const a = props.filter((p) => p.name === name);
    if (a.length > 1 || (required && !a.length))
      icFail("Each event needs a single " + name + ".");
    return a[0];
  };
  if (props.some((p) => p.name === "RECURRENCE-ID"))
    icFail(
      "Detached recurrence exceptions need an export with individual events.",
    );
  if (
    single("TRANSP")?.value.toUpperCase() === "TRANSPARENT" ||
    single("STATUS")?.value.toUpperCase() === "CANCELLED"
  )
    return null;
  if (props.some((p) => ["RDATE", "EXRULE"].includes(p.name)))
    icFail("RDATE and EXRULE need an export with individual events.");
  const raw = single("DTSTART", true),
    start = icStamp(raw.value, raw.params, zone, clock);
  const end = single("DTEND"),
    duration = single("DURATION");
  if (end && duration) icFail("An event cannot use both DTEND and DURATION.");
  let length;
  if (end) {
    const finish = icStamp(end.value, end.params, zone, clock);
    if (finish.date !== start.date || finish.instant <= start.instant)
      icFail("An event has an invalid end date.");
    length = start.date
      ? { days: (finish.wall - start.wall) / IC_DAY, seconds: 0 }
      : { days: 0, seconds: finish.instant - start.instant };
  } else if (duration) {
    length = icDuration(duration.value);
    if (start.date && length.seconds)
      icFail("An all-day duration must use days or weeks.");
  } else length = { days: start.date ? 1 : 0, seconds: 0 };
  if (length.days * IC_DAY + length.seconds > 366 * IC_DAY)
    icFail("Event duration exceeds one year.");
  const rule = single("RRULE"),
    except = [];
  for (const p of props.filter((p) => p.name === "EXDATE"))
    for (const v of p.value.split(",")) {
      const excluded = icStamp(v, p.params, zone, clock);
      if (excluded.date !== start.date)
        icFail("EXDATE and DTSTART must have matching types.");
      except.push(excluded.instant);
    }
  const recurrence = rule ? icRule(rule.value, start, clock) : null;
  const anchor = Math.floor(start.wall / IC_DAY);
  if (recurrence && !icMatches(recurrence, anchor, anchor))
    icFail(
      "DTSTART disagrees with the recurrence rule. Export expanded individual events.",
    );
  return { start, length, rule: recurrence, except };
}
function icProperty(line) {
  let quoted = false,
    split = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    if (line[i] === ":" && !quoted) {
      split = i;
      break;
    }
  }
  if (split < 1) icFail("A calendar property is malformed.");
  const head = line.slice(0, split).match(/(?:[^;"]|"[^"]*")+/g);
  if (!head) icFail("A calendar property has no name.");
  const name = head.shift().toUpperCase(),
    params = Object.create(null);
  for (const part of head) {
    const eq = part.indexOf("=");
    if (eq < 1) icFail("A calendar parameter is malformed.");
    const key = part.slice(0, eq).toUpperCase();
    if (key in params) icFail("A calendar parameter is repeated.");
    params[key] = part.slice(eq + 1).replace(/^"(.*)"$/, "$1");
  }
  return { name, params, value: line.slice(split + 1) };
}
export function parseBusyIcs(ics, zone = "America/Chicago") {
  if (typeof ics !== "string" || new TextEncoder().encode(ics).length > 40000)
    icFail("Choose an .ics file smaller than 40 KB.", 413);
  const lines = ics
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
  const stack = [],
    events = [],
    clock = icClock(),
    ids = new Set();
  clock.format(zone);
  let sawCalendar = false,
    props = null,
    count = 0;
  for (const line of lines) {
    if (!line) continue;
    const p = icProperty(line),
      val = p.value.toUpperCase(),
      parent = stack.at(-1);
    if (p.name === "BEGIN") {
      if (!stack.length) {
        if (val !== "VCALENDAR" || sawCalendar)
          icFail("Choose one VCALENDAR document.");
        sawCalendar = true;
      } else if (val === "VEVENT") {
        if (parent !== "VCALENDAR") icFail("VEVENT must be inside VCALENDAR.");
        if (++count > 160)
          icFail(
            "Split calendars with more than 160 events into smaller files.",
          );
        props = [];
      } else if (
        parent === "VCALENDAR" &&
        !["VTIMEZONE", "VTODO", "VJOURNAL"].includes(val)
      )
        icFail(
          "Unsupported calendar component " +
            val.slice(0, 30) +
            ". Export VEVENTs as individual events.",
        );
      stack.push(val);
    } else if (p.name === "END") {
      if (stack.pop() !== val) icFail("Calendar components are unbalanced.");
      if (val === "VEVENT") {
        const uid = props.find((x) => x.name === "UID")?.value;
        if (uid && ids.has(uid))
          icFail("Duplicate event UIDs need an export with individual events.");
        if (uid) ids.add(uid);
        const event = icEvent(props, zone, clock);
        if (event) events.push(event);
        props = null;
      }
    } else if (!parent) icFail("Unexpected content outside VCALENDAR.");
    else if (
      parent === "VCALENDAR" &&
      p.name === "CALSCALE" &&
      val !== "GREGORIAN"
    )
      icFail("Export a Gregorian calendar.");
    else if (parent === "VCALENDAR" && p.name === "VERSION" && val !== "2.0")
      icFail("Export the calendar in iCalendar 2.0 format.");
    else if (
      parent === "VCALENDAR" &&
      p.name === "METHOD" &&
      !["PUBLISH", "REQUEST"].includes(val)
    )
      icFail(
        "Import a snapshot export of the calendar instead of a scheduling message.",
      );
    else if (parent === "VEVENT") props.push(p);
  }
  if (!sawCalendar || stack.length || !count)
    icFail("Choose a complete .ics export containing at least one event.");
  return events;
}
function icMatches(rule, index, anchor) {
  const day = new Date(index * IC_DAY * 1000),
    first = new Date(anchor * IC_DAY * 1000);
  const weekday = day.getUTCDay(),
    dom = day.getUTCDate();
  if (rule.freq === "DAILY" && (index - anchor) % rule.interval) return false;
  if (rule.freq === "WEEKLY") {
    const firstWeek = anchor - ((first.getUTCDay() - rule.weekStart + 7) % 7);
    if (Math.floor((index - firstWeek) / 7) % rule.interval) return false;
    if (!rule.byDay && weekday !== first.getUTCDay()) return false;
  }
  if (rule.freq === "MONTHLY") {
    const months =
      (day.getUTCFullYear() - first.getUTCFullYear()) * 12 +
      day.getUTCMonth() -
      first.getUTCMonth();
    if (
      months % rule.interval ||
      (!rule.byDay && !rule.byMonthDay && dom !== first.getUTCDate())
    )
      return false;
  }
  if (!rule.byDay && !rule.byMonthDay) return true;
  const last = new Date(
    Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0),
  ).getUTCDate();
  if (
    rule.byMonthDay &&
    !rule.byMonthDay.includes(dom) &&
    !rule.byMonthDay.includes(dom - last - 1)
  )
    return false;
  return (
    !rule.byDay ||
    rule.byDay.some(
      ([wd, ord]) =>
        wd === weekday &&
        (!ord ||
          ord === 1 + Math.floor((dom - 1) / 7) ||
          ord === -1 - Math.floor((last - dom) / 7)),
    )
  );
}
function icExpand(events, from, to, clock, budget) {
  const hits = [];
  for (const e of events) {
    const { start, length, rule } = e,
      anchor = Math.floor(start.wall / IC_DAY),
      except = new Set(e.except);
    if (!length.days && !length.seconds) continue;
    const maxLength = (length.days + 2) * IC_DAY + length.seconds;
    if (
      start.instant >= to ||
      (rule?.until != null && rule.until + maxLength <= from)
    )
      continue;
    function add(instant, wall) {
      if (except.has(instant) || instant >= to || instant + maxLength <= from)
        return;
      let end = instant + length.seconds;
      if (length.days) {
        const endDay = clock.resolve(wall + length.days * IC_DAY, start.zone);
        if (endDay === null)
          icFail(
            "Event duration ends in a skipped local time. Export this event in UTC.",
          );
        end = endDay + length.seconds;
      }
      if (end > from && end > instant) hits.push({ start: instant, end });
    }
    if (!rule) {
      add(start.instant, start.wall);
      continue;
    }
    const first = rule.count
      ? anchor
      : Math.max(anchor, Math.floor((from - maxLength) / IC_DAY) - 1);
    const last = Math.floor(Math.min(to, rule.until ?? to) / IC_DAY) + 1;
    let count = 0;
    for (let index = first; index <= last; index++) {
      if (--budget.days < 0)
        icFail(
          "This calendar exceeds the recurrence work limit. Use a shorter export.",
        );
      if (!icMatches(rule, index, anchor)) continue;
      const wall = start.wall + (index - anchor) * IC_DAY;
      const instant =
        index === anchor ? start.instant : clock.resolve(wall, start.zone);
      if (instant === null) continue;
      if (instant >= to || (rule.until != null && instant > rule.until)) break;
      add(instant, wall);
      if (rule.count && ++count >= rule.count) break;
    }
  }
  return hits;
}
function icMerge(hits) {
  hits.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const item of hits) {
    const prev = merged.at(-1);
    if (prev && item.start <= prev.end) prev.end = Math.max(prev.end, item.end);
    else merged.push({ ...item });
  }
  return merged;
}
export function expandBusyIcs(events, from, to) {
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    to <= from ||
    to - from > 366 * IC_DAY
  )
    icFail("Choose an interval of up to one year.", 400);
  return icMerge(icExpand(events, from, to, icClock(), { days: 200000 }));
}
async function icJournal(store, registry) {
  const src = registry?.data.sources || [];
  return Promise.all(
    src.map(async (meta) => {
      const row = await store.get("ical:source:" + meta.id);
      if (!row || row.version !== meta.revision)
        icFail(
          "Calendar imports changed. Refresh to load the current version.",
          409,
        );
      return { meta, row };
    }),
  );
}
// A change to any source invalidates the registry guard, even if it is later deleted.
// Never discard this guard when committing a booking against these intervals.
export async function externalBusy(store, from, to) {
  const registry = await store.get(IC_REGISTRY),
    journal = await icJournal(store, registry);
  return {
    intervals: expandBusyIcs(
      journal.flatMap((x) => x.row.data.events),
      from,
      to,
    ),
    guard: icGuard(IC_REGISTRY, registry),
  };
}
function icFeedDate(t) {
  return new Date(t * 1000).toISOString().replace(/\.\d{3}|[-:]/g, "");
}
async function icSubscription(req, store, now) {
  if (!["GET", "HEAD"].includes(req.method))
    icFail("Use a read-only subscription request.", 405);
  const key = new URL(req.url).searchParams.get("key");
  if (!/^[a-f0-9]{64}$/.test(key || ""))
    icFail("Calendar subscription unavailable.", 404);
  const sub = await store.get(IC_FEED);
  if (!sub?.data.digest || (await icHash(key)) !== sub.data.digest)
    icFail("Calendar subscription unavailable.", 404);
  const headers = {
    ...IC_PRIVATE,
    "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": 'inline; filename="studio-busy.ics"',
  };
  if (req.method === "HEAD") return new Response(null, { headers });
  const from = now - 30 * IC_DAY,
    to = now + 121 * IC_DAY;
  const rows = await store.range("booking", from - IC_DAY, to, 5001);
  if (rows.length > 5000)
    icFail("The subscription exceeds the export window capacity.", 503);
  const events = await Promise.all(
    rows
      .filter(
        ({ data: b }) => b.status === "booked" && b.end > from && b.start < to,
      )
      .map(async ({ key: rowKey, data: b }) => {
        const uid =
          (await icHash("studio/busy/" + rowKey)).slice(0, 40) +
          "@studio.invalid";
        return [
          "BEGIN:VEVENT",
          "UID:" + uid,
          "DTSTAMP:" + icFeedDate(b.updated || b.created || b.start),
          "DTSTART:" + icFeedDate(b.start),
          "DTEND:" + icFeedDate(b.end),
          "SEQUENCE:" + (Number.isInteger(b.revision) ? b.revision : 0),
          "SUMMARY:Busy",
          "TRANSP:OPAQUE",
          "END:VEVENT",
        ];
      }),
  );
  return new Response(
    [
      "BEGIN:VCALENDAR",
      "PRODID:-//Liz Studio//Studio Busy Time//EN",
      "VERSION:2.0",
      "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:Studio busy time",
      ...events.flat(),
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
    { headers },
  );
}
export const icalRoute = (name) =>
  [
    "ical-list",
    "ical-import",
    "ical-delete",
    "ical-token",
    "feed.ics",
  ].includes(name);
async function icBody(req) {
  if (
    !req.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  )
    icFail("Send a JSON request.", 415);
  const reader = req.body?.getReader();
  if (!reader) icFail("Enter the calendar details.", 400);
  let size = 0;
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 56000) {
      await reader.cancel();
      icFail("Calendar request is too large.", 413);
    }
    chunks.push(value);
  }
  try {
    const value = JSON.parse(await new Blob(chunks).text());
    if (!value || Array.isArray(value) || typeof value !== "object")
      throw Error();
    return value;
  } catch {
    icFail("Invalid calendar request.", 400);
  }
}
export async function icalApi(
  req,
  env,
  store,
  now = Math.floor(Date.now() / 1000),
) {
  try {
    const name = new URL(req.url).pathname.split("/").at(-1);
    if (name === "feed.ics") return await icSubscription(req, store, now);
    if (!icalRoute(name)) icFail("Unknown calendar route.", 404);
    if (req.method !== "POST") icFail("Use the organizer form.", 405);
    if (
      !env.CALENDAR_ADMIN_TOKEN ||
      req.headers.get("Authorization") !== "Bearer " + env.CALENDAR_ADMIN_TOKEN
    )
      icFail("Enter the organizer key.", 403);
    const body = await icBody(req);
    const [reg, token] = await Promise.all([
      store.get(IC_REGISTRY),
      store.get(IC_FEED),
    ]);
    const sources = reg?.data.sources || [],
      version = reg?.version || 0,
      tokenVersion = token?.version || 0;
    if (name === "ical-list")
      return icJson({
        sources,
        version,
        feedEnabled: !!token?.data.digest,
        tokenVersion,
      });
    if (name === "ical-token") {
      if (body.tokenVersion !== tokenVersion)
        icFail("The subscription changed. Refresh first.", 409);
      if (!["rotate", "revoke"].includes(body.mode))
        icFail("Choose generate or revoke.", 400);
      const key =
        body.mode === "rotate"
          ? icHex(crypto.getRandomValues(new Uint8Array(32)))
          : null;
      const digest = key ? await icHash(key) : null;
      if (
        !(await store.commit([
          icPut(IC_FEED, token, "ical-feed", now, { digest }),
        ]))
      )
        icFail("The subscription changed. Refresh first.", 409);
      return icJson({
        tokenVersion: tokenVersion + 1,
        feedEnabled: !!key,
        path: key ? "/api/calendar/feed.ics?key=" + key : null,
      });
    }
    if (body.version !== version)
      icFail("Imported calendars changed. Refresh before saving.", 409);
    if (body.id != null && !/^[a-f0-9]{24}$/.test(body.id))
      icFail("Unknown imported calendar.", 404);
    const metadata = sources.find((s) => s.id === body.id);
    if ((body.id && !metadata) || (name === "ical-delete" && !metadata))
      icFail("Unknown imported calendar.", 404);
    const id = body.id || icHex(crypto.getRandomValues(new Uint8Array(12))),
      key = "ical:source:" + id;
    const previous = await store.get(key);
    if ((previous?.version || 0) !== (metadata?.revision || 0))
      icFail("Imported calendars changed. Refresh first.", 409);
    let next = sources.filter((s) => s.id !== id),
      op,
      extra = [];
    if (name === "ical-delete")
      op = { ...icGuard(key, previous), remove: true };
    else {
      if (!metadata && sources.length >= 6)
        icFail("Replace or remove one of the six imported calendars first.");
      const title = body.title?.trim?.();
      if (!title || title.length > 80 || /[\u0000-\u001f\u007f]/.test(title))
        icFail("Name this calendar in 1–80 characters.");
      const settings = await store.get("settings"),
        zone = settings?.data.zone || "America/Chicago";
      const events = parseBusyIcs(body.ics, zone);
      if (new TextEncoder().encode(JSON.stringify(events)).length > 46000)
        icFail("Split this calendar into smaller files.", 413);
      const other = await icJournal(store, reg);
      expandBusyIcs(
        [
          ...other
            .filter((x) => x.meta.id !== id)
            .flatMap((x) => x.row.data.events),
          ...events,
        ],
        now - IC_DAY,
        now + 122 * IC_DAY,
      );
      next.push({
        id,
        title,
        updated: now,
        count: events.length,
        revision: (previous?.version || 0) + 1,
        zone,
      });
      op = icPut(key, previous, "external-busy", now, { events });
      extra = [icGuard("settings", settings)];
    }
    next.sort(
      (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
    );
    if (
      !(await store.commit([
        icPut(IC_REGISTRY, reg, "ical-registry", 0, { sources: next }),
        op,
        ...extra,
      ]))
    )
      icFail("The calendar changed. Refresh before saving.", 409);
    return icJson({ sources: next, version: version + 1, id });
  } catch (e) {
    return icJson(
      {
        error: e.status
          ? e.message
          : "Calendar temporarily unavailable. Please try again.",
      },
      e.status || 503,
    );
  }
}
