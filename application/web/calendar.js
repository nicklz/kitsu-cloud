import { appointmentFile } from "/appointment-file.js";
import { renderDeposit, restoreDepositReturn } from "/payment-widget.js";
import { renderPollGuest } from "/polls.js";
const DAY = 86400000,
  formZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const dayFmt = new Map();
const dateKey = (d) => d.toISOString().slice(0, 10);
const dateOf = (s) => new Date(s + "T12:00:00Z");
const shift = (s, n) => dateKey(new Date(dateOf(s).getTime() + n * DAY));
const readable = (
  s,
  opts = { weekday: "long", month: "long", day: "numeric" },
) => dateOf(s).toLocaleDateString(undefined, { ...opts, timeZone: "UTC" });
function localDay(t, zone) {
  if (!dayFmt.has(zone))
    dayFmt.set(
      zone,
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
    );
  const r = Object.fromEntries(
    dayFmt
      .get(zone)
      .formatToParts(t * 1000)
      .map((p) => [p.type, p.value]),
  );
  return r.year + "-" + r.month + "-" + r.day;
}
const clock = (t, zone) =>
  new Date(t * 1000).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
  });
const stamp = (t, zone) =>
  new Date(t * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
    timeZoneName: "short",
  });
const elem = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
function btn(text, fn, cls = "small") {
  const e = elem("button", text, cls);
  e.type = "button";
  e.onclick = fn;
  return e;
}
function field(parent, title, type, val = "", required = false) {
  const l = elem("label", undefined, "cal-field"),
    i = document.createElement("input");
  l.append(elem("span", title), i);
  i.type = type;
  i.value = val;
  i.required = required;
  parent.append(l);
  return i;
}
export async function call(action, body, owner) {
  const opt = body
    ? {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(owner ? { Authorization: "Bearer " + owner } : {}),
        },
        body: JSON.stringify(body),
      }
    : {};
  const r = await fetch("/api/calendar/" + action, {
    cache: "no-store",
    ...opt,
  });
  const data = await r.json();
  if (!r.ok) {
    const e = Error(data.error || "Could not load the calendar.");
    e.status = r.status;
    throw e;
  }
  return data;
}
function ics(b) {
  const file = appointmentFile(b);
  const url = URL.createObjectURL(
    new Blob([file], { type: "text/calendar;charset=utf-8" }),
  );
  const a = elem("a");
  a.href = url;
  a.download = b.status === "cancelled" ? "studio-cancellation.ics" : "studio-reservation.ics";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
const token = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
export async function reservations(host) {
  restoreDepositReturn();
  const query = new URLSearchParams(location.search);
  if (query.has("poll")) {
    await renderPollGuest(host, query.get("poll"));
    return;
  }
  host.innerHTML = `<section class="services-panel panel"><h2>Choose an experience</h2><div id="servicePicks" class="service-picks"></div><p id="serviceDescription" class="helper"></p></section><section id="manageArea" hidden class="panel cal-manage" aria-live="polite"></section>
 <div class="cal-layout"><section class="panel cal-panel"><div class="cal-controls"><div class="cal-month"><button class="small" id="prev" aria-label="Previous period">‹</button><h2 id="period">Calendar</h2><button class="small" id="next" aria-label="Next period">›</button></div><button class="small" id="today">Today</button></div><div class="cal-filters"><div class="cal-view" aria-label="Calendar view"></div><label class="cal-zone">Time zone <select id="zone"></select></label></div><div id="calgrid" aria-label="Availability calendar"></div><p id="calStatus" class="status" role="status"></p></section><aside class="panel cal-detail" id="details" aria-live="polite"></aside></div>
 <details class="panel lab-notes" id="ownerTools"><summary>Organizer calendar</summary><div id="ownerContent"></div></details>`;
  const $ = (id) => document.getElementById(id);
  let zone = formZone,
    today = () => localDay(Date.now() / 1000, zone),
    selected = today(),
    anchor = selected,
    view = "Month",
    slots = new Map(),
    meta = null,
    serial = 0,
    picked = null;
  let key = token(),
    managed = null,
    move = false,
    loading = false;
  let services = [],
    serviceId = query.get("service") || "",
    preferred = Number(query.get("at"));
  if (
    Number.isSafeInteger(preferred) &&
    preferred > Date.now() / 1000 &&
    preferred < Date.now() / 1000 + 121 * 86400
  ) {
    selected = anchor = localDay(preferred, zone);
  } else preferred = null;
  function renderServices() {
    const list = $("servicePicks");
    list.replaceChildren();
    for (const service of services) {
      const b = btn(
        service.name,
        () => {
          if (serviceId === service.id) return;
          serviceId = service.id;
          picked = null;
          preferred = null;
          renderServices();
          load(true);
        },
        "small",
      );
      b.setAttribute("aria-pressed", String(serviceId === service.id));
      b.disabled = !!managed;
      list.append(b);
    }
    const current = services.find((s) => s.id === serviceId);
    $("serviceDescription").textContent = current
      ? current.description +
        " · " +
        current.duration +
        " min · " +
        current.location
      : "";
  }
  const choices = [
    ...new Set([
      zone,
      "UTC",
      ...(Intl.supportedValuesOf?.("timeZone") || [
        "America/New_York",
        "America/Chicago",
        "America/Los_Angeles",
        "Europe/London",
        "Asia/Tokyo",
      ]),
    ]),
  ];
  for (const z of choices) {
    const opt = elem("option", z.replaceAll("_", " "));
    opt.value = z;
    $("zone").append(opt);
  }
  $("zone").value = zone;
  function range() {
    if (view === "Day") return [anchor, shift(anchor, 1)];
    if (view === "Week") {
      const start = shift(anchor, -((dateOf(anchor).getUTCDay() + 6) % 7));
      return [start, shift(start, 7)];
    }
    const first = anchor.slice(0, 7) + "-01";
    if (view === "Agenda") return [anchor, shift(anchor, 14)];
    const start = shift(first, -((dateOf(first).getUTCDay() + 6) % 7));
    return [start, shift(start, 42)];
  }
  function step(dir) {
    if (view === "Month") {
      const d = dateOf(anchor.slice(0, 7) + "-01");
      d.setUTCMonth(d.getUTCMonth() + dir);
      anchor = dateKey(d);
    } else
      anchor = shift(
        anchor,
        dir * (view === "Week" ? 7 : view === "Agenda" ? 14 : 1),
      );
    selected = anchor;
    picked = null;
    load(true);
  }
  function selectDay(day) {
    selected = day;
    picked = null;
    paint();
    if (matchMedia("(max-width:760px)").matches)
      $("details").scrollIntoView({ block: "start", behavior: "smooth" });
  }
  for (const label of ["Month", "Week", "Day", "Agenda"]) {
    const b = btn(label, () => {
      view = label;
      anchor = selected;
      picked = null;
      load(false);
    });
    b.dataset.view = label;
    host.querySelector(".cal-view").append(b);
  }
  $("prev").onclick = () => step(-1);
  $("next").onclick = () => step(1);
  $("today").onclick = () => {
    selected = anchor = today();
    picked = null;
    load(true);
  };
  $("zone").onchange = () => {
    zone = $("zone").value;
    picked = null;
    load(true);
    if (managed) showManaged();
  };
  async function load(auto) {
    const id = ++serial;
    loading = true;
    const [a, b] = range();
    $("calStatus").textContent = "Loading availability…";
    $("details").replaceChildren(elem("p", "Loading open times…"));
    $("calgrid").replaceChildren();
    const start = Math.floor(Date.parse(a + "T00:00:00Z") / 1000) - 86400,
      end = Math.floor(Date.parse(b + "T00:00:00Z") / 1000) + 86400;
    try {
      const data = await call(
        "availability?from=" +
          start +
          "&to=" +
          end +
          "&service=" +
          encodeURIComponent(serviceId) +
          (move && managed?.seats ? "&seats=" + managed.seats : ""),
      );
      if (id !== serial) return;
      meta = data;
      services = data.services;
      serviceId = data.service.id;
      renderServices();
      slots = new Map();
      for (const t of data.slots) {
        const day = localDay(t, zone);
        if (day < a || day >= b) continue;
        if (!slots.has(day)) slots.set(day, []);
        slots.get(day).push(t);
      }
      if (auto && !slots.has(selected) && view !== "Day") {
        const within = [...slots.keys()].filter(
          (d) => view !== "Month" || d.slice(0, 7) === anchor.slice(0, 7),
        );
        selected = within[0] || selected;
      }
      if (preferred !== null) {
        if (data.slots.includes(preferred)) {
          selected = localDay(preferred, zone);
          picked = preferred;
        }
        preferred = null;
      }
      loading = false;
      paint();
      $("calStatus").textContent =
        meta.duration +
        "-minute sessions · book up to " +
        meta.horizon +
        " days ahead.";
    } catch (e) {
      if (id !== serial) return;
      loading = false;
      meta = null;
      $("calStatus").textContent = e.message;
      $("details").replaceChildren(btn("Retry availability", () => load(auto)));
    }
  }
  function paint() {
    if (!meta) return;
    for (const b of host.querySelectorAll("[data-view]"))
      b.setAttribute("aria-pressed", String(b.dataset.view === view));
    const [a, b] = range(),
      grid = $("calgrid");
    grid.replaceChildren();
    $("period").textContent =
      view === "Month"
        ? readable(anchor, { month: "long", year: "numeric" })
        : view === "Day"
          ? readable(anchor, { month: "short", day: "numeric" })
          : readable(a, { month: "short", day: "numeric" }) +
            " – " +
            readable(shift(b, -1), { month: "short", day: "numeric" });
    if (view === "Month" || view === "Week") {
      const cells = elem("div", undefined, "cal-days");
      for (const wd of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])
        cells.append(elem("span", wd, "cal-wd"));
      for (let d = a; d < b; d = shift(d, 1)) {
        const day = d,
          available = slots.get(d)?.length || 0,
          cell = btn(String(+d.slice(-2)), () => selectDay(day), "cal-cell");
        cell.classList.toggle(
          "other",
          view === "Month" && d.slice(0, 7) !== anchor.slice(0, 7),
        );
        cell.classList.toggle("has", !!available);
        cell.setAttribute("aria-pressed", String(d === selected));
        cell.setAttribute(
          "aria-label",
          readable(d) + ", " + available + " open times",
        );
        if (d === today()) cell.setAttribute("aria-current", "date");
        if (available) cell.append(elem("i"));
        cells.append(cell);
      }
      grid.append(cells);
      if (view === "Week")
        grid.append(
          elem(
            "p",
            "Select a day to see its available times.",
            "helper subline",
          ),
        );
    } else {
      const list = elem("div", undefined, "cal-agenda");
      let count = 0;
      for (let d = a; d < b; d = shift(d, 1)) {
        const day = d,
          ts = slots.get(d) || [];
        if (!ts.length) continue;
        count++;
        const block = elem("div", undefined, "agenda-row");
        block.append(
          elem(
            "strong",
            readable(d, { weekday: "short", month: "short", day: "numeric" }),
          ),
        );
        const times = elem("div", undefined, "slot-list");
        for (const t of ts) {
          const chip = btn(
            clock(t, zone),
            () => {
              selected = day;
              picked = t;
              detail();
              $("details").scrollIntoView({ block: "nearest" });
            },
            "slot",
          );
          times.append(chip);
        }
        block.append(times);
        list.append(block);
      }
      if (!count)
        list.append(elem("p", "No openings in this period.", "helper"));
      grid.append(list);
    }
    detail();
  }
  function detail() {
    const panel = $("details");
    panel.replaceChildren(
      elem("div", move ? "Reschedule" : meta.service.name, "kicker"),
      elem(
        "h3",
        readable(selected, { weekday: "long", month: "short", day: "numeric" }),
      ),
    );
    if (managed && !move) {
      panel.append(
        elem(
          "p",
          "Your booking details and calendar file are above.",
          "helper",
        ),
        btn("View my reservation", () =>
          $("manageArea").scrollIntoView({ block: "start" }),
        ),
      );
      return;
    }
    const times = slots.get(selected) || [];
    if (!times.length) {
      panel.append(
        elem("p", "No open times on this date. Choose another day.", "helper"),
      );
      return;
    }
    if (!picked || !times.includes(picked)) {
      const box = elem("div", undefined, "slot-list");
      for (const t of times)
        box.append(
          btn(
            clock(t, zone),
            () => {
              picked = t;
              detail();
            },
            "slot",
          ),
        );
      panel.append(elem("p", "Available start times", "helper"), box);
      return;
    }
    panel.append(
      elem(
        "p",
        clock(picked, zone) +
          " – " +
          clock(picked + meta.duration * 60, zone) +
          " · " +
          zone,
        "cal-time",
      ),
      btn(
        "Choose a different time",
        () => {
          picked = null;
          detail();
        },
        "text-btn",
      ),
    );
    const f = elem("form", undefined, "cal-form"),
      status = elem("p", "", "status");
    status.setAttribute("role", "status");
    let email, phone, seats, partySize, answer, venue;
    if (!move) {
      email = field(f, "Email address", "email", "", true);
      email.autocomplete = "email";
      email.maxLength = 254;
      phone = field(f, "Phone number (optional)", "tel");
      phone.autocomplete = "tel";
      phone.maxLength = 32;
      if (meta.service.mode === "group") {
        const count = meta.remaining[picked] || 1;
        seats = field(
          f,
          "Places (" + count + " available)",
          "number",
          "1",
          true,
        );
        seats.min = 1;
        seats.max = count;
      }
      if (
        meta.service.mode === "round-robin" ||
        meta.service.mode === "collective"
      ) {
        partySize = field(f, "Number of guests (optional)", "number");
        partySize.min = 1;
        partySize.max = 500;
        venue = field(f, "Venue or area (optional)", "text");
        venue.maxLength = 200;
      }
      if (meta.service.question) {
        answer = field(f, meta.service.question + " (optional)", "text");
        answer.maxLength = 500;
      }
      if (meta.service.depositCents)
        f.append(
          elem(
            "p",
            "Optional deposit after booking · " +
              new Intl.NumberFormat(undefined, {
                style: "currency",
                currency: "USD",
              }).format(meta.service.depositCents / 100),
            "helper",
          ),
        );
    }
    f.append(elem("p", meta.emailEnabled
      ? "We’ll email your appointment (.ics) and a private link to reschedule or cancel."
      : "Email delivery is pending setup. Save the private link and download your .ics file after booking.",
      "helper"));
    const submit = elem(
      "button",
      move ? "Confirm new time" : "Reserve this time",
      "btn",
    );
    submit.type = "submit";
    f.append(submit, status);
    panel.append(f);
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      status.textContent = "Saving…";
      try {
        managed = await call(
          move ? "move" : "book",
          move
            ? { key, start: picked, revision: managed.revision }
            : {
                key,
                email: email.value,
                phone: phone.value,
                serviceId,
                seats: seats ? Number(seats.value) : 1,
                partySize: Number(partySize?.value || seats?.value || 1),
                venue: venue?.value || "",
                answer: answer?.value || "",
                start: picked,
                zone,
              },
        );
        move = false;
        history.replaceState(null, "", "#manage=" + key);
        picked = null;
        showManaged();
        await load(false);
        $("manageArea").scrollIntoView({ block: "start" });
      } catch (err) {
        submit.disabled = false;
        status.textContent = err.message;
        if (err.status === 409) {
          picked = null;
          await load(false);
          $("calStatus").textContent = err.message;
        }
      }
    };
  }
  function showManaged() {
    if (!managed) return;
    const box = $("manageArea");
    box.hidden = false;
    box.replaceChildren(
      elem("div", "Your reservation", "kicker"),
      elem(
        "h2",
        managed.status === "cancelled"
          ? "Reservation cancelled"
          : "You’re booked.",
      ),
      elem(
        "p",
        stamp(managed.start, zone) +
          " · " +
          Math.round((managed.end - managed.start) / 60) +
          " minutes",
      ),
    );
    serviceId = managed.serviceId;
    renderServices();
    box.append(
      elem(
        "p",
        managed.serviceTitle +
          " · " +
          managed.location +
          " · " +
          managed.artists.join(", ") +
          (managed.seats > 1 ? " · " + managed.seats + " places" : ""),
      ),
    );
    if (managed.depositCents) {
      const deposit = elem("div");
      box.append(deposit);
      renderDeposit(deposit, key);
    }
    const link = location.origin + "/reservations#manage=" + key;
    const l = field(box, "Private management link", "text", link);
    l.readOnly = true;
    l.onclick = () => l.select();
    const actions = elem("div", undefined, "actions"),
      status = elem("p", "", "status");
    status.setAttribute("role", "status");
    box.append(actions, status);
    actions.append(
      btn("Copy link", async () => {
        try {
          await navigator.clipboard.writeText(link);
          status.textContent = "Link copied.";
        } catch {
          l.select();
          status.textContent = "Select and copy the private link.";
        }
      }),
      btn(managed.status === "cancelled" ? "Download cancellation (.ics)" : "Download appointment (.ics)", () => ics(managed)),
    );
    if (managed.status === "booked" && managed.start > Date.now() / 1000) {
      actions.append(
        btn("Reschedule", () => {
          move = true;
          picked = null;
          selected = anchor = localDay(managed.start, zone);
          load(false);
          status.textContent = "Choose a new open time below.";
        }),
        btn("Cancel reservation", () => {
          status.replaceChildren(
            elem("span", "Release this time? "),
            btn("Yes, cancel", async (e) => {
              e.currentTarget.disabled = true;
              try {
                managed = await call("cancel", {
                  key,
                  revision: managed.revision,
                });
                move = false;
                showManaged();
                await load(false);
              } catch (err) {
                status.textContent = err.message;
              }
            }),
            btn("Keep reservation", () => showManaged()),
          );
        }),
      );
    }
    actions.append(
      btn("Book another session", () => {
        history.replaceState(null, "", location.pathname);
        key = token();
        managed = null;
        move = false;
        box.hidden = true;
        renderServices();
        picked = null;
        detail();
      }),
    );
  }
  const ownerPanel = $("ownerTools");
  ownerPanel.ontoggle = async () => {
    if (ownerPanel.open && !$("ownerContent").childElementCount) {
      const { organizer } = await import("/organizer.js");
      organizer($("ownerContent"), () => load(false));
    }
  };
  if (location.hash === "#ownerTools") {
    ownerPanel.open = true;
    ownerPanel.scrollIntoView();
  }
  const catalog = await call("catalog");
  services = catalog.services;
  if (!services.some((s) => s.id === serviceId))
    serviceId = services[0]?.id || "";
  renderServices();
  const incoming = new URLSearchParams(location.hash.slice(1)).get("manage");
  if (/^[0-9a-f]{64}$/.test(incoming || "")) {
    key = incoming;
    try {
      managed = await call("read", { key });
      showManaged();
    } catch (e) {
      $("manageArea").hidden = false;
      $("manageArea").textContent = e.message;
      key = token();
    }
  }
  await load(true);
}
