import { calendarApi } from "./calendar.mjs";

const pollDay = 86400;
const pollBase = "/api/calendar/polls";
const pollIdPattern = /^[0-9a-f]{32}$/;
const pollServicePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const pollPut = (key, row, value) => ({
  key,
  version: row?.version ?? 0,
  put: value,
});

class PollError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function pollFail(status, message) {
  throw new PollError(status, message);
}
function pollReply(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
async function pollPayload(req) {
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    pollFail(415, "Send a JSON request.");
  const reader = req.body?.getReader();
  if (!reader) pollFail(400, "Enter the poll details.");
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 5000) {
      await reader.cancel();
      pollFail(413, "Poll details are too long.");
    }
    chunks.push(value);
  }
  try {
    const data = JSON.parse(await new Blob(chunks).text());
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
    return data;
  } catch {
    pollFail(400, "The poll details could not be read.");
  }
}
function pollOwner(req, env) {
  if (
    !env.CALENDAR_ADMIN_TOKEN ||
    req.headers.get("authorization") !== "Bearer " + env.CALENDAR_ADMIN_TOKEN
  )
    pollFail(403, "Open the organizer calendar to manage polls.");
}
async function pollVoterKey(req, id, required) {
  const header = req.headers.get("authorization");
  if (!required && !header) return null;
  const match = /^Bearer ([0-9a-f]{64})$/.exec(header || "");
  if (!match)
    pollFail(401, "Voting requires this browser’s private voting key.");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("studio-poll/v1/" + id + "/" + match[1]),
  );
  return (
    "pollvote:" +
    id +
    ":" +
    Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}
const pollPublic = (p, now) => ({
  id: p.id,
  title: p.title,
  service: p.service,
  options: p.options,
  counts: p.counts,
  voters: p.voters,
  expiresAt: p.expiresAt,
  winner: p.winner,
  status:
    p.winner !== null ? "closed" : now >= p.expiresAt ? "expired" : "open",
});
async function pollFind(store, id, now) {
  const row = await store.get("poll:" + id);
  if (!row || row.kind !== "poll" || row.expires <= now)
    pollFail(404, "This poll is unavailable.");
  return row;
}
async function pollAvailable(req, env, store, service, time, now) {
  if (time <= now) return false;
  const url = new URL("/api/calendar/availability", req.url);
  url.search = new URLSearchParams({
    service,
    from: String(time),
    to: String(time + 1),
  }).toString();
  const result = await calendarApi(new Request(url), env, store, now);
  if (!result.ok) {
    if (result.status >= 500)
      pollFail(503, "Availability could not be checked. Please try again.");
    return false;
  }
  const data = await result.json();
  return Array.isArray(data.slots) && data.slots.includes(time);
}
async function pollCreate(req, env, store, now) {
  const { title, service, options, expiresAt } = await pollPayload(req);
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.trim().length > 100 ||
    /[\u0000-\u001f]/.test(title)
  )
    pollFail(400, "Use a poll title of 1–100 characters.");
  if (typeof service !== "string" || !pollServicePattern.test(service))
    pollFail(400, "Choose a face-painting service.");
  if (
    !Array.isArray(options) ||
    options.length < 2 ||
    options.length > 12 ||
    new Set(options).size !== options.length ||
    options.some(
      (t) => !Number.isSafeInteger(t) || t <= now || t > now + 120 * pollDay,
    )
  )
    pollFail(400, "Choose two to twelve different future times.");
  const times = [...options].sort((a, b) => a - b);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > times[0]
  )
    pollFail(400, "Voting must close before the first proposed session.");
  const catalog = await calendarApi(
    new Request(new URL("/api/calendar/catalog", req.url)),
    env,
    store,
    now,
  );
  if (!catalog.ok)
    pollFail(503, "The service list could not be checked. Please try again.");
  const serviceList = await catalog.json();
  if (!serviceList.services?.some((s) => s.id === service))
    pollFail(400, "Choose a published face-painting service.");
  for (const t of times)
    if (!(await pollAvailable(req, env, store, service, t, now)))
      pollFail(409, "A proposed time is unavailable. Refresh the open times.");
  const id = crypto.randomUUID().replaceAll("-", "");
  const poll = {
    id,
    title: title.trim(),
    service,
    options: times,
    counts: times.map(() => 0),
    voters: 0,
    expiresAt,
    winner: null,
  };
  const saved = await store.commit([
    pollPut("poll:" + id, null, {
      kind: "poll",
      stamp: now,
      expires: times.at(-1) + 7 * pollDay,
      data: poll,
    }),
  ]);
  if (!saved) pollFail(409, "The poll could not be created. Try again.");
  return pollReply(pollPublic(poll, now), 201);
}
async function pollVote(req, store, id, now) {
  const key = await pollVoterKey(req, id, true);
  const { choices } = await pollPayload(req);
  if (
    !Array.isArray(choices) ||
    choices.length > 12 ||
    new Set(choices).size !== choices.length ||
    choices.some((t) => !Number.isSafeInteger(t))
  )
    pollFail(400, "Choose the times you can attend.");
  const selected = [...choices].sort((a, b) => a - b);
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await pollFind(store, id, now),
      p = row.data;
    if (p.winner !== null || now >= p.expiresAt)
      pollFail(409, "Voting has closed.");
    if (selected.some((t) => !p.options.includes(t)))
      pollFail(400, "Choose one of the proposed times.");
    const ballot = await store.get(key);
    const before = ballot?.data.choices ?? [];
    if (
      before.length === selected.length &&
      before.every((t, i) => t === selected[i])
    )
      return pollReply({ ...pollPublic(p, now), choices: selected });
    const counts = p.options.map(
      (t, i) =>
        p.counts[i] + Number(selected.includes(t)) - Number(before.includes(t)),
    );
    const next = {
      ...p,
      counts,
      voters: p.voters + Number(!!selected.length) - Number(!!before.length),
    };
    const edits = [
      pollPut(row.key, row, {
        kind: row.kind,
        stamp: row.stamp,
        expires: row.expires,
        data: next,
      }),
    ];
    if (selected.length)
      edits.push(
        pollPut(key, ballot, {
          kind: "poll-ballot",
          stamp: now,
          expires: row.expires,
          data: { choices: selected },
        }),
      );
    else if (ballot) edits.push({ key, version: ballot.version, remove: true });
    if (await store.commit(edits))
      return pollReply({ ...pollPublic(next, now), choices: selected });
  }
  pollFail(
    409,
    "Another vote arrived at the same time. Submit your choices again.",
  );
}
async function pollClose(req, env, store, id, now) {
  const { winner } = await pollPayload(req);
  for (let attempt = 0; attempt < 6; attempt++) {
    const row = await pollFind(store, id, now),
      p = row.data;
    if (p.winner === winner && winner !== null)
      return pollReply(pollPublic(p, now));
    if (p.winner !== null)
      pollFail(409, "A winning time has already been selected.");
    if (!p.options.includes(winner))
      pollFail(400, "Choose a proposed time to finalize the poll.");
    if (!(await pollAvailable(req, env, store, p.service, winner, now)))
      pollFail(
        409,
        "That time is no longer available. Choose another open time.",
      );
    const next = { ...p, winner };
    if (
      await store.commit([
        pollPut(row.key, row, {
          kind: row.kind,
          stamp: row.stamp,
          expires: row.expires,
          data: next,
        }),
      ])
    )
      return pollReply(pollPublic(next, now));
  }
  pollFail(409, "The poll changed. Please try again.");
}
export async function handlePoll(
  req,
  env,
  store,
  now = Math.floor(Date.now() / 1000),
) {
  try {
    const path = new URL(req.url).pathname;
    if (path === pollBase) {
      pollOwner(req, env);
      if (req.method === "POST") return await pollCreate(req, env, store, now);
      if (req.method === "GET") {
        const rows = await store.range("poll", now - 128 * pollDay, now + 1);
        return pollReply({
          polls: rows
            .filter((r) => r.expires > now)
            .reverse()
            .map((r) => pollPublic(r.data, now)),
        });
      }
      pollFail(405, "Use a supported poll action.");
    }
    const parts = path.slice(pollBase.length + 1).split("/"),
      [id, action] = parts;
    if (
      !path.startsWith(pollBase + "/") ||
      parts.length > 2 ||
      !pollIdPattern.test(id)
    )
      pollFail(404, "Poll not found.");
    if (!action && req.method === "GET") {
      const row = await pollFind(store, id, now),
        key = await pollVoterKey(req, id, false),
        ballot = key ? await store.get(key) : null;
      return pollReply({
        ...pollPublic(row.data, now),
        ...(key ? { choices: ballot?.data.choices ?? [] } : {}),
      });
    }
    if (action === "vote" && req.method === "POST")
      return await pollVote(req, store, id, now);
    if (action === "close" && req.method === "POST") {
      pollOwner(req, env);
      return await pollClose(req, env, store, id, now);
    }
    pollFail(405, "Use a supported poll action.");
  } catch (e) {
    return pollReply(
      { error: e.status ? e.message : "Poll service temporarily unavailable." },
      e.status || 503,
    );
  }
}
