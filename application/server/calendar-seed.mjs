import { CAL_DEFAULT, CAL_DAY } from "./calendar-time.mjs";
import { studioSettings, bookedBetween, openings } from "./experiences.mjs";
import { externalBusy } from "./ical.mjs";

export async function seedCalendar(store, now = Math.floor(Date.now() / 1000)) {
  if (await store.get("seed:v1"))
    return { seeded: false, reason: "already initialized" };
  const settings = await store.get("settings"),
    clock = await store.get("booking-clock");
  const config = settings?.data || CAL_DEFAULT,
    studio = studioSettings(config);
  const service =
    studio.services.find((s) => s.mode === "individual") || studio.services[0];
  const from = now + 2 * CAL_DAY,
    to = now + 14 * CAL_DAY;
  const [occupied, external] = await Promise.all([
    bookedBetween(store, from, to),
    externalBusy(store, from - CAL_DAY, to + CAL_DAY),
  ]);
  const slots = openings(
    config,
    service,
    from,
    to,
    now,
    occupied,
    1,
    external.intervals,
  );
  const ops = [
    {
      key: "seed:v1",
      version: 0,
      put: { kind: "seed", stamp: now, expires: 0, data: { version: 1 } },
    },
    {
      key: "settings",
      version: settings?.version || 0,
      ...(!settings
        ? { put: { kind: "config", stamp: 0, expires: 0, data: config } }
        : {}),
    },
    {
      key: "booking-clock",
      version: clock?.version || 0,
      put: { kind: "sequence", stamp: 0, expires: 0, data: { updated: now } },
    },
    external.guard,
  ];
  const starts = [...slots.keys()];
  let count = 0,
    lastEnd = -Infinity;
  for (const n of [2, 21, 40]) {
    const start = starts[n];
    if (!start || start - service.before * 60 < lastEnd) continue;
    const hosts = slots.get(start),
      artists = (service.mode === "collective" ? hosts : hosts.slice(0, 1)).map(
        (o) => o.artist,
      );
    const end = start + service.duration * 60,
      id = ("d" + (n + 1)).padEnd(64, "0");
    const data = {
      id,
      email: "demo-" + (count + 1) + "@example.invalid",
      phone: "",
      zone: config.zone,
      start,
      end,
      status: "booked",
      revision: 1,
      created: now,
      demo: true,
      serviceId: service.id,
      serviceTitle: service.name,
      location: service.location,
      mode: service.mode,
      artists,
      artistNames: artists.map(
        (id) => studio.artists.find((a) => a.id === id)?.name || id,
      ),
      capacity: service.capacity,
      seats: 1,
      partySize: 1,
      holdFrom: start - service.before * 60,
      holdTo: end + service.after * 60,
      depositCents: 0,
    };
    ops.push({
      key: "b:" + id,
      version: 0,
      put: { kind: "booking", stamp: start, expires: end + 30 * CAL_DAY, data },
    });
    lastEnd = data.holdTo;
    count++;
  }
  if (!(await store.commit(ops))) {
    if (await store.get("seed:v1")) return { seeded: false };
    throw Error(
      "Calendar changed during initialization. Run make seed to retry.",
    );
  }
  return { seeded: true, demoReservations: count };
}
