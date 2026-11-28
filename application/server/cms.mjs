const filler =
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.";
export const initialPortfolio = Object.freeze({
  headline: "The Open",
  lettering: "Studio",
  intro:
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Curabitur a ligula vitae sem posuere ornare.",
  aboutTitle: "About Liz",
  biography: filler,
  resumeTitle: "Experience & education",
  resume:
    "Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.",
  poppyCaption: "Poppy",
  irisCaption: "Iris",
  cosmosCaption: "Cosmos",
  wallTitle: "Open Wall",
  wallText: "Paint on the shared canvas or mix a color for today’s challenge.",
  systemTitle: "System Dashboard",
  systemText:
    "Follow a Kubernetes cluster from a single node to a daily health report.",
  bookingTitle: "Face painting",
  bookingText:
    "Pick a portrait, a workshop or a party and reserve an open time.",
  seoTitle: "Liz’s Open Studio",
  seoDescription:
    "Liz’s portfolio of interactive art and cloud engineering, including a public painting wall, a Kubernetes dashboard and face-painting reservations.",
});
const key = "cms:portfolio",
  cache = new WeakMap();
const limits = {
  poppyCaption: 80,
  irisCaption: 80,
  cosmosCaption: 80,
  headline: 55,
  lettering: 55,
  intro: 350,
  aboutTitle: 80,
  biography: 3200,
  resumeTitle: 80,
  resume: 3200,
  wallTitle: 80,
  wallText: 300,
  systemTitle: 80,
  systemText: 300,
  bookingTitle: 80,
  bookingText: 300,
  seoTitle: 100,
  seoDescription: 240,
};
function snapshot(row) {
  const saved = row?.data || {};
  return {
    draft: { ...initialPortfolio, ...saved.draft },
    published: { ...initialPortfolio, ...saved.published },
    publishedAt: saved.publishedAt || 0,
    history: (saved.history || []).map((revision) => ({
      ...revision,
      content: { ...initialPortfolio, ...revision.content },
    })),
  };
}
const response = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
export async function publishedPortfolio(db, store, now = Date.now()) {
  const cached = cache.get(db);
  if (cached && cached.expires > now) return cached.value;
  try {
    const value = snapshot(await store.get(key)).published;
    cache.set(db, { value, expires: now + 60000 });
    return value;
  } catch {
    return cached?.value || initialPortfolio;
  }
}
function validate(input) {
  if (!input || Array.isArray(input)) return null;
  const content = {};
  for (const [name, limit] of Object.entries(limits)) {
    const value = input[name];
    if (
      typeof value !== "string" ||
      value.length > limit ||
      !value.trim() ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
    )
      return null;
    content[name] = value.trim();
  }
  return content;
}
async function readBody(req) {
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  let size = 0;
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 48000) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(await new Blob(chunks).text());
  } catch {
    return null;
  }
}
export async function cmsApi(req, env, store) {
  const action = new URL(req.url).pathname.split("/").at(-1);
  if (
    !env.CALENDAR_ADMIN_TOKEN ||
    req.headers.get("authorization") !== "Bearer " + env.CALENDAR_ADMIN_TOKEN
  )
    return response({ error: "Enter the studio owner key." }, 403);
  if (
    req.method !== "POST" ||
    !["editor", "save", "publish", "restore"].includes(action)
  )
    return response({ error: "Unknown editor action." }, 404);
  try {
    const row = await store.get(key),
      version = row?.version || 0,
      current = snapshot(row);
    if (action === "editor") return response({ ...current, version });
    const body = await readBody(req);
    if (!body) return response({ error: "Enter valid portfolio text." }, 400);
    if (body.version !== version)
      return response(
        {
          error:
            "The portfolio changed in another tab. Reload the editor before saving.",
        },
        409,
      );
    let next = { ...current };
    if (action === "save" || action === "publish") {
      const draft = validate(body.content);
      if (!draft)
        return response(
          { error: "Fill every field and check the character limits." },
          400,
        );
      next.draft = draft;
      if (action === "publish") {
        next.history = [
          {
            revision: version,
            at: current.publishedAt,
            content: current.published,
          },
          ...current.history,
        ].slice(0, 6);
        next.published = draft;
        next.publishedAt = Math.floor(Date.now() / 1000);
      }
    } else {
      const old = current.history.find(
        (item) => item.revision === body.revision,
      );
      if (!old)
        return response({ error: "This revision is unavailable." }, 404);
      next.draft = old.content;
    }
    if (
      !(await store.commit([
        {
          key,
          version,
          put: { kind: "cms", stamp: 0, expires: 0, data: next },
        },
      ]))
    )
      return response(
        { error: "Another edit won. Reload the editor and try again." },
        409,
      );
    if (action === "publish") cache.delete(env.DB);
    return response({ ...next, version: version + 1 });
  } catch {
    return response({ error: "The editor is temporarily unavailable." }, 503);
  }
}
