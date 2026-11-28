import {
  CAL_DAY,
  availability,
  localParts,
  validDay,
} from "./calendar-time.mjs";
const timeInts = (n, min, max, step = 1) =>
  Number.isInteger(n) && n >= min && n <= max && n % step === 0;
const shortText = (s, max) =>
  typeof s === "string" &&
  s.trim().length > 0 &&
  s.length <= max &&
  !/[\u0000-\u001f]/.test(s);
const slug = (s) => typeof s === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(s);
export function defaultStudio(duration = 30) {
  const base = {
    artists: ["liz"],
    before: 0,
    after: 0,
    capacity: 1,
    limit: 0,
    step: 30,
    reminders: [1440, 60],
    followup: false,
    location: "Studio appointment",
    question: "Which colors or design would you like?",
    paymentLink: "",
    depositCents: 0,
  };
  return {
    artists: [{ id: "liz", name: "Liz" }],
    overrides: [],
    services: [
      {
        ...base,
        id: "portrait",
        name: "Butterfly & bloom",
        description:
          "An individual face-painting session with butterflies, petals or a design of your choice.",
        mode: "individual",
        duration,
        step: duration,
      },
      {
        ...base,
        id: "party",
        name: "Private painting party",
        description:
          "Reserve an artist for a celebration. Share the venue and guest count when booking.",
        mode: "round-robin",
        duration: 90,
        before: 15,
        after: 15,
        location: "At your venue",
        limit: 3,
      },
      {
        ...base,
        id: "workshop",
        name: "Group paint workshop",
        description:
          "Book places in a hands-on class and learn a brushstroke design together.",
        mode: "group",
        duration: 60,
        step: 60,
        capacity: 8,
        after: 15,
        location: "Studio workshop",
      },
    ],
  };
}
export function cleanStudio(raw) {
  if (
    !raw ||
    !Array.isArray(raw.artists) ||
    raw.artists.length < 1 ||
    raw.artists.length > 12 ||
    !Array.isArray(raw.services) ||
    !raw.services.length ||
    raw.services.length > 20 ||
    !Array.isArray(raw.overrides) ||
    raw.overrides.length > 180
  )
    return null;
  const artists = raw.artists.map((a) => ({ id: a?.id, name: a?.name })),
    ids = new Set(artists.map((a) => a.id));
  if (
    ids.size !== artists.length ||
    !ids.has("liz") ||
    artists.some((a) => !slug(a.id) || !shortText(a.name, 60))
  )
    return null;
  const services = [],
    keys = new Set();
  for (const x of raw.services) {
    if (
      !x ||
      !slug(x.id) ||
      keys.has(x.id) ||
      !shortText(x.name, 90) ||
      !shortText(x.description, 300) ||
      !shortText(x.location, 160) ||
      !["individual", "group", "round-robin", "collective"].includes(x.mode)
    )
      return null;
    if (
      !Array.isArray(x.artists) ||
      !x.artists.length ||
      x.artists.some((id) => !ids.has(id)) ||
      new Set(x.artists).size !== x.artists.length
    )
      return null;
    if (
      !timeInts(x.duration, 15, 240, 15) ||
      !timeInts(x.step, 15, 240, 15) ||
      !timeInts(x.before, 0, 90, 15) ||
      !timeInts(x.after, 0, 90, 15) ||
      !timeInts(x.capacity, 1, 60) ||
      !timeInts(x.limit, 0, 60)
    )
      return null;
    if (
      !Array.isArray(x.reminders) ||
      x.reminders.some((n) => ![60, 1440].includes(n)) ||
      new Set(x.reminders).size !== x.reminders.length ||
      typeof x.followup !== "boolean" ||
      typeof x.question !== "string" ||
      x.question.length > 140
    )
      return null;
    const depositCents = x.depositCents ?? 0;
    if (depositCents !== 0 && !timeInts(depositCents, 50, 1000000)) return null;
    let paymentLink = "";
    if (x.paymentLink) {
      try {
        const u = new URL(x.paymentLink);
        if (
          u.protocol !== "https:" ||
          ![
            "buy.stripe.com",
            "checkout.stripe.com",
            "www.paypal.com",
            "paypal.me",
          ].includes(u.hostname) ||
          u.username ||
          u.password
        )
          return null;
        paymentLink = u.href;
      } catch {
        return null;
      }
    }
    const {
      id,
      name,
      description,
      mode,
      duration,
      step,
      before,
      after,
      capacity,
      limit,
      location,
      question,
      followup,
    } = x;
    services.push({
      id,
      name,
      description,
      mode,
      duration,
      step,
      before,
      after,
      capacity,
      limit,
      location,
      question,
      followup,
      paymentLink,
      depositCents,
      artists: [...x.artists],
      reminders: [...x.reminders],
    });
    keys.add(id);
  }
  const overrides = [];
  const days = new Set();
  for (const o of raw.overrides) {
    if (
      !o ||
      !validDay(o.day) ||
      days.has(o.day) ||
      (o.hours !== null &&
        (!Array.isArray(o.hours) ||
          o.hours.length !== 2 ||
          !o.hours.every((n) => timeInts(n, 0, 1440, 15)) ||
          o.hours[0] >= o.hours[1]))
    )
      return null;
    days.add(o.day);
    overrides.push({ day: o.day, hours: o.hours });
  }
  return { artists, services, overrides };
}
export const studioSettings = (c) => c.studio || defaultStudio(c.duration);
export const experience = (c, id) =>
  studioSettings(c).services.find(
    (s) => s.id === (id || studioSettings(c).services[0].id),
  );
export function bookingRecords(rows, ignored) {
  return rows
    .map((r) => r.data)
    .filter((b) => b.status === "booked" && b.id !== ignored)
    .map((b) => ({
      id: b.id,
      start: b.start,
      end: b.end,
      from: b.holdFrom ?? b.start,
      to: b.holdTo ?? b.end,
      artists: b.artists || ["liz"],
      service: b.serviceId || "portrait",
      mode: b.mode || "individual",
      seats: b.seats || 1,
      capacity: b.capacity || 1,
    }));
}
export function optionsAt(service, start, rows, requested = 1) {
  const from = start - service.before * 60,
    to = start + (service.duration + service.after) * 60;
  const available = [];
  for (const artist of service.artists) {
    const hits = rows.filter(
      (b) => b.artists.includes(artist) && b.from < to && b.to > from,
    );
    if (!hits.length) {
      available.push({
        artist,
        remaining: service.mode === "group" ? service.capacity : 1,
      });
      continue;
    }
    if (
      service.mode === "group" &&
      hits.every(
        (x) =>
          x.mode === "group" &&
          x.service === service.id &&
          x.start === start &&
          x.end === start + service.duration * 60,
      )
    ) {
      const remaining =
        Math.min(service.capacity, ...hits.map((x) => x.capacity)) -
        hits.reduce((a, b) => a + b.seats, 0);
      if (remaining >= requested) available.push({ artist, remaining });
    }
  }
  if (service.mode === "collective")
    return available.length === service.artists.length ? available : [];
  return service.mode === "individual" || service.mode === "group"
    ? available.filter((x) => x.artist === service.artists[0])
    : available;
}
export function openings(
  c,
  service,
  from,
  to,
  now,
  records,
  seats = 1,
  blocked = [],
) {
  const map = new Map(),
    days = new Map(),
    dayOf = (t) => {
      if (!days.has(t)) days.set(t, localParts(t, c.zone).day);
      return days.get(t);
    };
  const counts = new Map();
  if (service.limit)
    for (const b of records) {
      if (b.service !== service.id) continue;
      const d = dayOf(b.start);
      if (!counts.has(d)) counts.set(d, new Set());
      counts.get(d).add(b.start);
    }
  const calendar = {
    ...c,
    duration: service.duration,
    increment: service.step,
    before: service.before,
    after: service.after,
    overrides: studioSettings(c).overrides,
  };
  for (const start of availability(calendar, from, to, now)) {
    if (
      blocked.some(
        (b) =>
          b.start < start + (service.duration + service.after) * 60 &&
          b.end > start - service.before * 60,
      )
    )
      continue;
    const group = counts.get(dayOf(start));
    if (
      service.limit &&
      group?.size >= service.limit &&
      !(service.mode === "group" && group.has(start))
    )
      continue;
    const possible = optionsAt(service, start, records, seats);
    if (possible.length) map.set(start, possible);
  }
  return map;
}
export async function bookedBetween(store, from, to, exclude) {
  return bookingRecords(
    await store.range("booking", from - 2 * CAL_DAY, to + 2 * CAL_DAY, 25000),
    exclude,
  );
}
