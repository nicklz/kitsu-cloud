import { studioEditor } from "/studio-editor.js";
import { mountICalTools } from "/ical-tools.js";
import { renderPollOwner } from "/polls.js";
import { call } from "/calendar.js";
const elt = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const button = (text, fn) => {
  const e = elt("button", text, "small");
  e.type = "button";
  e.onclick = fn;
  return e;
};
const label = (box, title, type, value = "") => {
  const l = elt("label", undefined, "cal-field"),
    i = elt("input");
  i.type = type;
  i.value = value;
  l.append(elt("span", title), i);
  box.append(l);
  return i;
};
const minute = (v) =>
  v === "24:00" ? 1440 : Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
const hm = (n) =>
  String(Math.floor(n / 60)).padStart(2, "0") +
  ":" +
  String(n % 60).padStart(2, "0");
const line = (s) => elt("p", s, "helper");
export function organizer(box, onChange) {
  let secret = "",
    data,
    editId = null;
  const status = elt("p", "", "status");
  status.setAttribute("role", "status");
  function login() {
    box.replaceChildren();
    const f = elt("form", undefined, "cal-form"),
      key = label(f, "Studio owner key", "password");
    key.required = true;
    key.autocomplete = "off";
    f.append(elt("button", "Open organizer calendar", "btn"), status);
    box.append(f);
    f.onsubmit = async (e) => {
      e.preventDefault();
      secret = key.value;
      await refresh();
    };
  }
  async function refresh() {
    try {
      data = await call("owner", {}, secret);
      status.textContent = "";
      render();
    } catch (e) {
      status.textContent = e.message;
    }
  }
  async function persist(next) {
    try {
      await call("settings", { settings: next, version: data.version }, secret);
      editId = null;
      await refresh();
      await onChange();
      status.textContent = "Calendar settings saved.";
    } catch (e) {
      status.textContent = e.message;
    }
  }
  function section(title) {
    const d = elt("section", undefined, "owner-section");
    d.append(elt("h3", title));
    box.append(d);
    return d;
  }
  function render() {
    box.replaceChildren(status);
    box.append(
      button("Lock organizer", () => {
        data = null;
        secret = "";
        status.textContent = "";
        login();
      }),
    );
    const studioExact = section("Studio scheduling");
    studioEditor(studioExact, data.settings, persist, data.bookings);
    renderPollOwner(
      section("Find a time together"),
      secret,
      data.settings.studio.services,
    );
    mountICalTools(section("Calendar files"), secret, onChange);
    const list = section("Reservations"),
      search = label(list, "Search reservations", "search"),
      found = elt("div");
    list.append(found);
    function show() {
      found.replaceChildren();
      const term = search.value.toLowerCase();
      const items = data.bookings.filter((b) =>
        [
          b.email,
          b.phone,
          b.serviceTitle,
          b.venue,
          b.status,
          new Date(b.start * 1000).toISOString().slice(0, 10),
        ]
          .join(" ")
          .toLowerCase()
          .includes(term),
      );
      if (!items.length) found.append(line("No matching reservations."));
      for (const b of items) {
        const r = elt("div", undefined, "owner-event");
        const at = new Date(b.start * 1000).toLocaleString(undefined, {
          timeZone: data.settings.zone,
          dateStyle: "medium",
          timeStyle: "short",
        });
        r.append(
          elt("strong", at + " · " + b.status + (b.demo ? " · Sample" : "")),
          line(b.email + (b.phone ? " · " + b.phone : "")),
          line(
            b.serviceTitle +
              " · " +
              b.artists.join(", ") +
              " · " +
              b.partySize +
              " guest(s)",
          ),
          line([b.venue, b.answer].filter(Boolean).join(" · ")),
        );
        if (b.status === "booked" && b.start > Date.now() / 1000)
          r.append(
            button("Cancel booking", () => {
              r.append(
                button("Confirm cancellation", async (e) => {
                  e.currentTarget.disabled = true;
                  try {
                    await call(
                      "cancel",
                      { id: b.id, revision: b.revision },
                      secret,
                    );
                    await refresh();
                    await onChange();
                  } catch (err) {
                    status.textContent = err.message;
                  }
                }),
              );
            }),
          );
        found.append(r);
      }
    }
    search.oninput = show;
    show();
    const hours = section("Weekly availability"),
      settings = structuredClone(data.settings),
      f = elt("form", undefined, "cal-form"),
      options = elt("div", undefined, "owner-row");
    const z = label(options, "Studio time zone", "text", settings.zone),
      lead = label(options, "Minimum notice (hours)", "number", settings.lead),
      horizon = label(
        options,
        "Booking window (days)",
        "number",
        settings.horizon,
      );

    horizon.min = 1;
    horizon.max = 120;
    lead.min = 0;
    lead.max = 168;
    f.append(
      options,
      line(
        "Enter local hours in 15-minute increments. Use 24:00 for midnight at the end of a day.",
      ),
    );
    const week = settings.week.map((w, i) => {
      const l = elt("div", undefined, "owner-week"),
        ck = elt("input");
      ck.type = "checkbox";
      ck.checked = !!w;
      const name = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][i];
      ck.setAttribute("aria-label", "Open " + name);
      const a = elt("input"),
        b = elt("input");
      for (const [x, k, v] of [
        [a, "start", w?.[0] ?? 540],
        [b, "end", w?.[1] ?? 1020],
      ]) {
        x.value = hm(v);
        x.size = 5;
        x.maxLength = 5;
        x.pattern = "([01][0-9]|2[0-3]):(00|15|30|45)|24:00";
        x.disabled = !ck.checked;
        x.setAttribute("aria-label", name + " " + k);
      }
      ck.onchange = () => {
        a.disabled = b.disabled = !ck.checked;
      };
      l.append(ck, elt("span", name), a, elt("span", "to"), b);
      f.append(l);
      return [ck, a, b];
    });
    f.append(elt("button", "Save availability", "btn"));
    hours.append(f);
    f.onsubmit = (e) => {
      e.preventDefault();
      persist({
        ...settings,
        zone: z.value,
        duration: settings.duration,
        lead: Number(lead.value),
        horizon: Number(horizon.value),
        week: week.map(([ck, a, b]) =>
          ck.checked ? [minute(a.value), minute(b.value)] : null,
        ),
      });
    };
    const events = section("Private events & busy time");
    events.append(
      line(
        "Busy events close the matching slots. Existing reservations stay visible above.",
      ),
    );
    for (const b of settings.blocks) {
      const row = elt("div", undefined, "owner-event");
      row.append(
        elt("strong", b.title),
        line(
          b.day +
            " · " +
            hm(b.start) +
            "–" +
            hm(b.end) +
            " · " +
            b.repeat +
            (b.repeat === "once" ? "" : " through " + b.until),
        ),
        button("Edit", () => {
          editId = b.id;
          render();
          box.querySelector("[data-event-title]").focus();
        }),
        button("Remove", () => {
          row.append(
            button("Confirm removal", () =>
              persist({
                ...settings,
                blocks: settings.blocks.filter((x) => x.id !== b.id),
              }),
            ),
          );
        }),
      );
      events.append(row);
    }
    const existing = settings.blocks.find((b) => b.id === editId),
      form = elt("form", undefined, "cal-form"),
      row = elt("div", undefined, "owner-row");
    const title = label(form, "Event title", "text", existing?.title || "");
    title.required = true;
    title.maxLength = 100;
    title.dataset.eventTitle = "";
    const date = label(row, "Start date", "date", existing?.day || ""),
      from = label(row, "Start time", "time", hm(existing?.start ?? 540)),
      to = label(
        row,
        "End time",
        "time",
        hm(existing?.end === 1440 ? 1020 : (existing?.end ?? 600)),
      );
    date.required = true;
    from.step = to.step = 900;
    const all = label(form, "All day", "checkbox");
    all.checked = existing?.start === 0 && existing?.end === 1440;
    form.append(row);
    const repeat = elt("select");
    for (const value of ["once", "daily", "weekly", "monthly"]) {
      const o = elt("option", value);
      o.value = value;
      repeat.append(o);
    }
    repeat.value = existing?.repeat || "once";
    const repLabel = elt("label", undefined, "cal-field");
    repLabel.append(elt("span", "Repeat"), repeat);
    form.append(repLabel);
    const until = label(form, "Repeat through", "date", existing?.until || "");
    function opts() {
      until.disabled = repeat.value === "once";
      until.required = !until.disabled;
      from.disabled = to.disabled = all.checked;
      from.required = to.required = !all.checked;
    }
    all.onchange = repeat.onchange = opts;
    opts();
    form.append(
      elt("button", existing ? "Update event" : "Add busy event", "btn"),
    );
    events.append(form);
    form.onsubmit = (e) => {
      e.preventDefault();
      const block = {
        id: existing?.id || crypto.randomUUID(),
        title: title.value,
        day: date.value,
        until: repeat.value === "once" ? date.value : until.value,
        start: all.checked ? 0 : minute(from.value),
        end: all.checked ? 1440 : minute(to.value),
        repeat: repeat.value,
      };
      persist({
        ...settings,
        blocks: [...settings.blocks.filter((x) => x.id !== block.id), block],
      });
    };
  }
  login();
}
