export const CAL_DAY = 86400;
export const CAL_DEFAULT = {
  zone: "America/Chicago",
  duration: 30,
  lead: 2,
  horizon: 60,
  week: [
    null,
    [540, 1020],
    [540, 1020],
    [540, 1020],
    [540, 1020],
    [540, 1020],
    null,
  ],
  blocks: [],
};
const dateFormat = new Map();
function formatter(zone) {
  if (!dateFormat.has(zone))
    dateFormat.set(
      zone,
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
    );
  return dateFormat.get(zone);
}
export function validZone(zone) {
  try {
    return typeof zone === "string" && zone.length <= 60 && !!formatter(zone);
  } catch {
    return false;
  }
}
export const isoDay = (t) => new Date(t * 1000).toISOString().slice(0, 10);
export function validDay(str) {
  return (
    typeof str === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(str) &&
    isoDay(Date.parse(str + "T00:00:00Z") / 1000) === str
  );
}
export function localParts(time, zone) {
  const parts = Object.fromEntries(
    formatter(zone)
      .formatToParts(time * 1000)
      .map((p) => [p.type, p.value]),
  );
  return {
    day: parts.year + "-" + parts.month + "-" + parts.day,
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}
function fromLocal(day, minute, zone) {
  const target = Date.parse(day + "T00:00:00Z") / 1000 + minute * 60;
  let candidate = target;
  for (let i = 0; i < 4; i++) {
    const p = localParts(candidate, zone);
    const actual = Date.parse(p.day + "T00:00:00Z") / 1000 + p.minute * 60;
    if (target === actual) return candidate;
    candidate += target - actual;
  }
  return null;
}
function blocksTime(block, day, start, end) {
  if (day < block.day || day > block.until) return false;
  const gap = (Date.parse(day) - Date.parse(block.day)) / 86400000;
  if (block.repeat === "weekly" && gap % 7 !== 0) return false;
  if (block.repeat === "monthly" && day.slice(-2) !== block.day.slice(-2))
    return false;
  return start < block.end && end > block.start;
}
export function availability(config, from, to, now, busy = []) {
  const start = Math.max(from, now + config.lead * 3600),
    end = Math.min(to, now + config.horizon * CAL_DAY);
  if (end <= start) return [];
  const first =
    Date.parse(localParts(start, config.zone).day + "T00:00:00Z") / 1000;
  const last =
    Date.parse(localParts(end, config.zone).day + "T00:00:00Z") / 1000;
  const reserved = busy
    .map((b) => [b.stamp, b.data.end])
    .sort((a, b) => a[0] - b[0]);
  const slots = [];
  let ri = 0;
  for (let unix = first; unix <= last; unix += CAL_DAY) {
    const weekday = new Date(unix * 1000).getUTCDay(),
      day = isoDay(unix),
      rule = config.overrides?.find((o) => o.day === day),
      hours = rule ? rule.hours : config.week[weekday];
    if (!hours) continue;
    for (
      let minute = hours[0] + (config.before || 0);
      minute + config.duration + (config.after || 0) <= hours[1];
      minute += config.increment || config.duration
    ) {
      if (
        config.blocks.some((b) =>
          blocksTime(
            b,
            day,
            minute - (config.before || 0),
            minute + config.duration + (config.after || 0),
          ),
        )
      )
        continue;
      const t = fromLocal(day, minute, config.zone);
      if (t === null || t < start || t >= end) continue;
      const finish = t + config.duration * 60,
        wallEnd = localParts(finish - 60, config.zone);
      if (
        wallEnd.day !== day ||
        wallEnd.minute !== minute + config.duration - 1
      )
        continue;
      while (ri < reserved.length && reserved[ri][1] <= t) ri++;
      if (ri < reserved.length && reserved[ri][0] < finish) continue;
      slots.push(t);
    }
  }
  return slots;
}
export function cleanConfig(input) {
  if (
    !input ||
    !validZone(input.zone) ||
    ![15, 30, 45, 60, 90, 120].includes(input.duration) ||
    !Number.isInteger(input.horizon) ||
    input.horizon < 1 ||
    input.horizon > 120 ||
    !Number.isInteger(input.lead) ||
    input.lead < 0 ||
    input.lead > 168
  )
    return null;
  const slotMinute = (n) =>
    Number.isInteger(n) && n >= 0 && n <= 1440 && n % 15 === 0;
  if (
    !Array.isArray(input.week) ||
    input.week.length !== 7 ||
    input.week.some(
      (w) =>
        w !== null &&
        (!Array.isArray(w) ||
          w.length !== 2 ||
          !w.every(slotMinute) ||
          w[1] <= w[0]),
    )
  )
    return null;
  if (!Array.isArray(input.blocks) || input.blocks.length > 120) return null;
  const ids = new Set(),
    blocks = [];
  try {
    for (const b of input.blocks) {
      if (
        !b ||
        typeof b.title !== "string" ||
        !b.title.trim() ||
        b.title.length > 100 ||
        typeof b.id !== "string" ||
        !/^[a-zA-Z0-9-]{1,64}$/.test(b.id) ||
        ids.has(b.id) ||
        !validDay(b.day) ||
        !validDay(b.until) ||
        b.until < b.day ||
        !["once", "daily", "weekly", "monthly"].includes(b.repeat) ||
        (b.repeat === "once" && b.day !== b.until) ||
        !slotMinute(b.start) ||
        !slotMinute(b.end) ||
        b.end <= b.start
      )
        return null;
      ids.add(b.id);
      blocks.push({
        id: b.id,
        title: b.title.trim(),
        day: b.day,
        until: b.until,
        start: b.start,
        end: b.end,
        repeat: b.repeat,
      });
    }
  } catch {
    return null;
  }
  return {
    zone: input.zone,
    duration: input.duration,
    lead: input.lead,
    horizon: input.horizon,
    week: input.week,
    blocks,
  };
}
