import { handlePoll } from "./polls.mjs";
import {
  handlePayment,
  depositCancellationOp,
  closeDepositForCancellation,
  retryDepositCancellations,
} from "./payments.mjs";
import { icalApi, icalRoute, externalBusy } from "./ical.mjs";
import {
  studioSettings,
  cleanStudio,
  experience,
  bookedBetween,
  openings,
  defaultStudio,
} from "./experiences.mjs";
import {
  CAL_DEFAULT,
  CAL_DAY,
  availability,
  validZone,
  cleanConfig,
} from "./calendar-time.mjs";
const seconds = () => Math.floor(Date.now() / 1000);
const reply = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
class CalendarError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (s, m) => {
  throw new CalendarError(s, m);
};
const hexKey = (k) => typeof k === "string" && /^[a-f0-9]{64}$/.test(k);
async function hash(s) {
  const data = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(s),
  );
  return Array.from(new Uint8Array(data), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
async function readJson(req) {
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    fail(415, "Use a JSON request.");
  const reader = req.body?.getReader(),
    parts = [];
  let size = 0;
  if (!reader) fail(400, "Enter the reservation details.");
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 48000) {
      await reader.cancel();
      fail(413, "Request too large.");
    }
    parts.push(value);
  }
  try {
    const v = JSON.parse(await new Blob(parts).text());
    if (!v || typeof v !== "object" || Array.isArray(v)) throw Error();
    return v;
  } catch {
    fail(400, "Invalid request.");
  }
}
const entry = (kind, stamp, expires, data) => ({ kind, stamp, expires, data });
const guard = (key, row) => ({ key, version: row?.version ?? 0 });
const put = (key, row, value) => ({ ...guard(key, row), put: value });
const remove = (row) => ({ ...guard(row.key, row), remove: true });
const auth = (req, key) =>
  !!key && req.headers.get("Authorization") === "Bearer " + key;
const fromKey = (token) => hash("booking:" + token);
async function settings(store) {
  const row = await store.get("settings");
  return { row, value: row?.data ?? CAL_DEFAULT };
}
const publicBooking = (b) => ({
  id: b.id,
  start: b.start,
  end: b.end,
  status: b.status,
  zone: b.zone,
  revision: b.revision,
  updated: b.updated ?? b.created ?? b.start,
  demo: !!b.demo,
  serviceId: b.serviceId || "portrait",
  serviceTitle: b.serviceTitle || "Face-painting portrait",
  location: b.location || "Studio appointment",
  artists: b.artistNames || ["Liz"],
  partySize: b.partySize || 1,
  seats: b.seats || 1,
  depositCents: b.depositCents || 0,
  paymentLink: b.paymentLink || "",
});
const span = (start, end) =>
  Array.from({ length: (end - start) / 900 }, (_, i) => start + i * 900);
function notification(id, revision, type, at, until) {
  return put(
    "j:" + id + ":" + revision + ":" + type,
    null,
    entry("due", at, until + CAL_DAY, {
      id,
      revision,
      type,
      until,
      attempt: 0,
    }),
  );
}
function notices(b, kind, now) {
  if (b.demo) return [];
  const items = [
    notification(
      b.id,
      b.revision,
      kind,
      now,
      kind === "cancelled" ? now + 2 * CAL_DAY : b.start,
    ),
  ];
  if (kind !== "cancelled") {
    for (const minutes of b.reminders || [1440]) {
      if (b.start - now > minutes * 60)
        items.push(
          notification(
            b.id,
            b.revision,
            minutes === 1440 ? "reminder" : "reminder1h",
            b.start - minutes * 60,
            b.start,
          ),
        );
    }
    if (b.followup)
      items.push(
        notification(
          b.id,
          b.revision,
          "followup",
          b.end + 86400,
          b.end + 3 * CAL_DAY,
        ),
      );
  }
  return items;
}
async function counter(store, key, max, now, ttl) {
  const row = await store.get(key);
  const count = row && row.expires > now ? row.data.count : 0;
  if (count >= max) fail(429, "Too many reservations. Please try again later.");
  return put(key, row, entry("limit", now, now + ttl, { count: count + 1 }));
}
async function change(req, env, store, val, action, now) {
  const owner = auth(req, env.CALENDAR_ADMIN_TOKEN);
  if (
    !hexKey(val.key) &&
    !(owner && action === "cancel" && /^[a-f0-9]{64}$/.test(val.id || ""))
  )
    fail(403, "Use the private link for this reservation.");
  const id =
    owner && action === "cancel" && val.id ? val.id : await fromKey(val.key);
  const key = "b:" + id,
    row = await store.get(key),
    prior = row?.data;
  if (action === "read") {
    if (!prior) fail(404, "Reservation not found.");
    return reply(publicBooking(prior));
  }
  if (action === "cancel" && prior?.status === "cancelled") {
    try {
      await closeDepositForCancellation(store, env, prior, { now });
    } catch {}
  }
  if (action !== "book" && !prior) fail(404, "Reservation not found.");
  const email = String(val.email || "")
      .trim()
      .toLowerCase(),
    phone = String(val.phone || "").trim();
  if (action === "book") {
    if (
      !/^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(
        email,
      ) ||
      email.length > 254
    )
      fail(400, "Enter a valid email address.");
    if (
      phone &&
      (!/^[0-9+() .-]{5,32}$/.test(phone) ||
        phone.replace(/\D/g, "").length < 5)
    )
      fail(400, "Check the optional phone number.");
    if (!validZone(val.zone)) fail(400, "Choose a valid time zone.");
    if (prior) {
      if (prior.email === email && prior.start === val.start)
        return reply(publicBooking(prior));
      fail(409, "This booking link already belongs to another reservation.");
    }
  } else {
    if (
      (action === "cancel" && prior.status === "cancelled") ||
      (action === "move" &&
        prior.status === "booked" &&
        prior.start === val.start)
    )
      return reply(publicBooking(prior));
    if (prior.status !== "booked" || prior.start <= now)
      fail(409, "This reservation can no longer be changed.");
    if (prior.revision !== val.revision)
      fail(409, "Reservation changed. Reload it before editing.");
  }
  const cancel = action === "cancel",
    start = cancel ? prior.start : val.start;
  const config = await settings(store);
  const studio = studioSettings(config.value),
    service = experience(
      config.value,
      prior?.serviceId || val.serviceId || undefined,
    );
  if (!cancel && !service) fail(409, "This experience is no longer offered.");
  const clockRow = await store.get("booking-clock");
  const seats = prior?.seats ?? val.seats ?? 1,
    partySize = prior?.partySize ?? val.partySize ?? seats;
  if (
    !cancel &&
    (!Number.isInteger(seats) ||
      seats < 1 ||
      seats > (service.mode === "group" ? service.capacity : 1) ||
      !Number.isInteger(partySize) ||
      partySize < seats ||
      partySize > 500)
  )
    fail(400, "Check your group size.");
  const answer = val.answer || "",
    venue = val.venue || "";
  if (
    typeof answer !== "string" ||
    answer.length > 500 ||
    typeof venue !== "string" ||
    venue.length > 200
  )
    fail(400, "Please shorten the booking notes.");
  let rotation,
    external,
    assigned = [],
    end = prior?.end;
  if (!cancel) {
    if (
      !Number.isSafeInteger(start) ||
      start % 900 !== 0 ||
      start < now ||
      start > now + config.value.horizon * CAL_DAY
    )
      fail(409, "Choose an available time.");
    external = await externalBusy(store, start - 86400, start + 86400);
    const records = await bookedBetween(store, start, start + 1, id);
    const options = openings(
      config.value,
      service,
      start,
      start + 1,
      now,
      records,
      seats,
      external.intervals,
    ).get(start);
    if (!options) fail(409, "That time or group size is no longer available.");
    assigned = options.map((o) => o.artist);
    if (service.mode === "round-robin") {
      rotation = await store.get("rotation:" + service.id);
      const offset = rotation?.data.next || 0;
      const ordered = service.artists.map(
        (_, i) => service.artists[(offset + i) % service.artists.length],
      );
      assigned = [ordered.find((a) => assigned.includes(a))];
    }
    end = start + service.duration * 60;
  }
  const b = prior
    ? {
        ...prior,
        start,
        end,
        status: cancel ? "cancelled" : "booked",
        revision: prior.revision + 1,
      }
    : {
        id,
        token: val.key,
        email,
        phone,
        zone: val.zone,
        start,
        end,
        status: "booked",
        revision: 1,
        created: now,
      };
  b.updated = now;
  if (!cancel)
    Object.assign(b, {
      serviceId: service.id,
      serviceTitle: service.name,
      location: service.location,
      mode: service.mode,
      capacity: service.capacity,
      artists: assigned,
      artistNames: assigned.map(
        (a) => studio.artists.find((h) => h.id === a)?.name || a,
      ),
      holdFrom: start - service.before * 60,
      holdTo: end + service.after * 60,
      seats,
      partySize,
      venue: prior?.venue ?? venue,
      answer: prior?.answer ?? answer,
      reminders: service.reminders,
      followup: service.followup,
      depositCents: prior ? prior.depositCents || 0 : service.depositCents || 0,
      paymentLink: service.paymentLink,
    });
  const ops = [
    guard("settings", config.row),
    ...(external ? [external.guard] : []),
    put("booking-clock", clockRow, entry("sequence", 0, 0, { updated: now })),
    put(
      key,
      row,
      entry("booking", start, Math.max(end, now) + 30 * CAL_DAY, b),
    ),
  ];
  if (cancel) ops.push(await depositCancellationOp(store, id, now));
  // Clear old interval locks when moving bookings created by the original single-artist version.
  if (prior && !prior.serviceId) {
    for (const t of span(prior.start, prior.end)) {
      const old = await store.get("s:" + t);
      if (old?.data.id === id) ops.push(remove(old));
    }
  }
  if (!cancel && service.mode === "round-robin")
    ops.push(
      put(
        "rotation:" + service.id,
        rotation,
        entry("sequence", 0, 0, {
          next:
            (service.artists.indexOf(assigned[0]) + 1) % service.artists.length,
        }),
      ),
    );
  if (action === "book") {
    const day = Math.floor(now / CAL_DAY),
      ip = req.headers.get("cf-connecting-ip") || "anonymous";
    ops.push(
      await counter(
        store,
        "em:" + day + ":" + (await hash(email)),
        6,
        now,
        CAL_DAY,
      ),
      await counter(
        store,
        "ip:" + day + ":" + (await hash(ip)),
        30,
        now,
        CAL_DAY,
      ),
    );
  }
  ops.push(
    ...notices(
      b,
      cancel ? "cancelled" : prior ? "rescheduled" : "confirmed",
      now,
    ),
  );
  if (!(await store.commit(ops)))
    fail(409, "The calendar changed. Refresh availability and try again.");
  if (cancel)
    try {
      await closeDepositForCancellation(store, env, b, { now });
    } catch {}
  try {
    await store.prune(now);
  } catch {}
  if (env.wakeMailer && !b.demo)
    try {
      await env.wakeMailer();
    } catch {} // Scheduled sweep retries committed outbox entries.
  return reply(publicBooking(b), prior ? 200 : 201);
}
async function jobs(store, action, v, now) {
  if (action === "dispatch") {
    const rows = await store.range("due", 0, now + 1, 24),
      list = [];
    for (const row of rows) {
      const job = row.data,
        booking = (await store.get("b:" + job.id))?.data;
      if (
        !booking ||
        booking.demo ||
        job.revision !== booking.revision ||
        job.until <= now
      ) {
        await store.commit([remove(row)]);
        continue;
      }
      const lease = crypto.randomUUID(),
        next = { ...job, lease, attempt: job.attempt + 1 };
      if (
        !(await store.commit([
          put(row.key, row, entry("due", now + 180, row.expires, next)),
        ]))
      )
        continue;
      list.push({
        job: row.key,
        lease,
        type: job.type,
        id: booking.id,
        revision: booking.revision,
        updated: booking.updated ?? booking.created ?? booking.start,
        email: booking.email,
        start: booking.start,
        end: booking.end,
        zone: booking.zone,
        token: booking.token,
        serviceTitle: booking.serviceTitle,
        location: booking.venue || booking.location,
        partySize: booking.partySize || booking.seats || 1,
      });
    }
    await store.prune(now);
    return reply({ jobs: list });
  }
  const row = await store.get(String(v.job || ""));
  if (!row || row.kind !== "due" || row.data.lease !== v.lease)
    return reply({ current: false });
  if (action === "check") {
    const b = (await store.get("b:" + row.data.id))?.data;
    return reply({
      current:
        row.stamp > now &&
        !!b &&
        !b.demo &&
        b.revision === row.data.revision &&
        row.data.until > now,
    });
  }
  const job = row.data;
  const op = v.sent
    ? remove(row)
    : put(
        row.key,
        row,
        entry(
          job.attempt >= 8 ? "failed" : "due",
          now + Math.min(3600, 60 * 2 ** job.attempt),
          row.expires,
          { ...job, lease: null },
        ),
      );
  return reply({ current: await store.commit([op]) });
}
export async function calendarApi(req, env, store, now = seconds()) {
  const url = new URL(req.url),
    name = url.pathname.split("/").at(-1);
  try {
    if (url.pathname.startsWith("/api/calendar/payments/"))
      return handlePayment(req, env, store, { now });
    if (/^\/api\/calendar\/polls(?:\/|$)/.test(url.pathname))
      return handlePoll(req, env, store, now);
    if (!/^\/api\/calendar\/[^/]+$/.test(url.pathname)) fail(404, "Calendar route not found.");
    if (icalRoute(name)) return icalApi(req, env, store, now);
    if (req.method === "GET" && name === "catalog")
      return reply({
        services: studioSettings((await settings(store)).value).services,
      });
    if (req.method === "GET" && name === "availability") {
      const from = Number(url.searchParams.get("from")),
        to = Number(url.searchParams.get("to"));
      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from < 0 ||
        to <= from ||
        to - from > 45 * CAL_DAY
      )
        fail(400, "Choose a range of up to 45 days.");
      const { value: c } = await settings(store),
        studio = studioSettings(c),
        service = experience(c, url.searchParams.get("service") || undefined);
      if (!service) fail(404, "Unknown booking experience.");
      const seats = Number(url.searchParams.get("seats") || 1);
      if (
        !Number.isInteger(seats) ||
        seats < 1 ||
        seats > (service.mode === "group" ? service.capacity : 1)
      )
        fail(400, "Check the number of places.");
      const [records, external] = await Promise.all([
        bookedBetween(store, from, to),
        externalBusy(store, from - CAL_DAY, to + CAL_DAY),
      ]);
      const options = openings(
        c,
        service,
        from,
        to,
        now,
        records,
        seats,
        external.intervals,
      );
      return reply({
        slots: [...options.keys()],
        remaining:
          service.mode === "group"
            ? Object.fromEntries(
                [...options].map(([t, hosts]) => [t, hosts[0].remaining]),
              )
            : {},
        duration: service.duration,
        service,
        services: studio.services,
        zone: c.zone,
        horizon: c.horizon,
        now,
        emailEnabled:
          !!env.CALENDAR_MAIL_ENABLED && env.CALENDAR_MAIL_ENABLED !== "false",
      });
    }
    if (req.method !== "POST") fail(405, "Use the calendar form.");
    const v = await readJson(req);
    if (["book", "read", "move", "cancel"].includes(name))
      return await change(req, env, store, v, name, now);
    if (["dispatch", "ack", "check"].includes(name)) {
      if (!auth(req, env.CALENDAR_JOB_TOKEN))
        fail(403, "Mailer credentials required.");
      if (name === "dispatch")
        await retryDepositCancellations(store, env, { now });
      return await jobs(store, name, v, now);
    }
    if (["owner", "settings"].includes(name)) {
      if (!auth(req, env.CALENDAR_ADMIN_TOKEN))
        fail(403, "Enter the studio owner key.");
      const { value, row } = await settings(store);
      if (name === "settings") {
        const next = cleanConfig(v.settings);
        if (next) {
          const st = cleanStudio(v.settings.studio || studioSettings(value));
          if (!st)
            fail(400, "Check the experience, artist, and exception settings.");
          next.studio = st;
        }
        if (!next) fail(400, "Check hours, time zone, and busy dates.");
        if (
          (row?.version ?? 0) !== v.version ||
          !(await store.commit([
            put("settings", row, entry("config", 0, 0, next)),
          ]))
        )
          fail(409, "Settings changed. Reload before saving.");
        return reply({ saved: true });
      }
      const found = await store.range(
        "booking",
        now - 30 * CAL_DAY,
        now + 121 * CAL_DAY,
        5000,
      );
      return reply({
        settings: { ...value, studio: studioSettings(value) },
        version: row?.version ?? 0,
        bookings: found.map(({ data: b }) => ({
          ...publicBooking(b),
          email: b.email,
          phone: b.phone,
          answer: b.answer || "",
          venue: b.venue || "",
        })),
      });
    }
    fail(404, "Calendar route not found.");
  } catch (e) {
    return reply(
      {
        error: e.status
          ? e.message
          : "Calendar temporarily unavailable. Please try again.",
      },
      e.status || 503,
    );
  }
}
