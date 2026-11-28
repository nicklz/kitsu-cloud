// Owner-only forms use DOM text nodes for every editable string.
export function studioEditor(box, settings, persist, bookings) {
  const studio = structuredClone(settings.studio);
  const el = (tag, text) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const field = (parent, title, type, value) => {
    const l = el("label");
    l.className = "cal-field";
    const i = el(type === "select" ? "select" : "input");
    if (type !== "select") i.type = type;
    if (type === "checkbox") i.checked = !!value;
    else if (value !== undefined) i.value = value;
    l.append(el("span", title), i);
    parent.append(l);
    return i;
  };
  const button = (title, fn) => {
    const b = el("button", title);
    b.type = "button";
    b.className = "small";
    b.onclick = fn;
    return b;
  };
  const panel = (title) => {
    const d = el("details");
    d.className = "panel lab-notes";
    d.append(el("summary", title));
    box.append(d);
    return d;
  };
  const save = () => persist({ ...settings, studio });
  const services = panel("Experiences, hosts & reminders"),
    picker = el("select"),
    editor = el("div");
  picker.setAttribute("aria-label", "Experience to edit");
  const refreshPicker = () => {
    picker.replaceChildren();
    for (const x of studio.services) {
      const o = el("option", x.name);
      o.value = x.id;
      picker.append(o);
    }
  };
  refreshPicker();
  services.append(
    picker,
    button("New experience", () => {
      if (studio.services.length >= 20) return;
      const x = structuredClone(studio.services[0]);
      Object.assign(x, {
        id: "event-" + crypto.randomUUID().slice(0, 8),
        name: "New experience",
      });
      studio.services.push(x);
      refreshPicker();
      picker.value = x.id;
      render();
    }),
    editor,
  );
  function render() {
    editor.replaceChildren();
    const x = studio.services.find((item) => item.id === picker.value);
    if (!x) return;
    const form = el("form");
    form.className = "cal-form";
    editor.append(form);
    const vals = {};
    for (const [k, title] of [
      ["name", "Experience name"],
      ["description", "Guest description"],
      ["location", "Location"],
      ["question", "Optional intake question"],
    ]) {
      vals[k] = field(form, title, "text", x[k]);
      vals[k].required = k !== "question";
      vals[k].maxLength = {
        name: 90,
        description: 300,
        location: 160,
        question: 140,
      }[k];
    }
    vals.mode = field(form, "Scheduling type", "select");
    for (const [id, title] of [
      ["individual", "One guest / one artist"],
      ["group", "Group class with places"],
      ["round-robin", "Rotate available artists"],
      ["collective", "All listed artists together"],
    ]) {
      const opt = el("option", title);
      opt.value = id;
      vals.mode.append(opt);
    }
    vals.mode.value = x.mode;
    const numeric = el("div");
    numeric.className = "owner-row";
    form.append(numeric);
    for (const [k, title, min, max, step] of [
      ["duration", "Session minutes", 15, 240, 15],
      ["step", "Start interval (min)", 15, 240, 15],
      ["before", "Buffer before (min)", 0, 90, 15],
      ["after", "Buffer after (min)", 0, 90, 15],
      ["capacity", "Places per class", 1, 60, 1],
      ["limit", "Sessions per day (0 = unlimited)", 0, 60, 1],
      ["depositCents", "Optional deposit (US cents, 0 = off)", 0, 1000000, 1],
    ]) {
      const input = field(numeric, title, "number", x[k] || 0);
      Object.assign(input, { min, max, step, required: true });
      vals[k] = input;
    }
    const hosts = el("fieldset");
    hosts.append(el("legend", "Assigned artists"));
    form.append(hosts);
    const chosen = studio.artists.map((a) => [
      a.id,
      field(hosts, a.name, "checkbox", x.artists.includes(a.id)),
    ]);
    const mails = el("fieldset");
    mails.append(el("legend", "Email workflow"));
    form.append(mails);
    const day = field(
        mails,
        "24-hour reminder",
        "checkbox",
        x.reminders.includes(1440),
      ),
      hour = field(
        mails,
        "1-hour reminder",
        "checkbox",
        x.reminders.includes(60),
      ),
      follow = field(mails, "Follow up the next day", "checkbox", x.followup);
    const submit = el("button", "Save experience");
    submit.className = "btn";
    form.append(submit);
    form.onsubmit = (e) => {
      e.preventDefault();
      const hosts = chosen.filter(([, i]) => i.checked).map(([id]) => id);
      if (!hosts.length) {
        chosen[0][1].focus();
        return;
      }
      for (const [k, input] of Object.entries(vals))
        x[k] =
          input.type === "number" ? Number(input.value) : input.value.trim();
      Object.assign(x, {
        artists: hosts,
        reminders: [
          ...(day.checked ? [1440] : []),
          ...(hour.checked ? [60] : []),
        ],
        followup: follow.checked,
      });
      save();
    };
    const share = el("div");
    share.className = "studio-export";
    editor.append(share);
    const u = new URL("/reservations", location.origin);
    u.searchParams.set("service", x.id);
    const link = field(share, "Guest booking link", "text", u.href);
    link.readOnly = true;
    link.onfocus = () => link.select();
    u.searchParams.set("embed", "1");
    const code = field(
      share,
      "Embed code",
      "text",
      '<iframe title="Book face painting" loading="lazy" style="width:100%;height:800px;border:0" src="' +
        u.href.replaceAll("&", "&amp;") +
        '"></iframe>',
    );
    code.readOnly = true;
    code.onfocus = () => code.select();
    if (studio.services.length > 1)
      editor.append(
        button("Remove this experience", () => {
          if (confirm("Remove this experience from new bookings?")) {
            studio.services = studio.services.filter(
              (item) => item.id !== x.id,
            );
            save();
          }
        }),
      );
  }
  picker.onchange = render;
  render();
  const artists = panel("Artist roster"),
    list = el("ul");
  artists.append(list);
  for (const a of studio.artists) list.append(el("li", a.name));
  const af = el("form");
  af.className = "cal-form";
  artists.append(af);
  const name = field(af, "New artist’s name", "text");
  name.maxLength = 60;
  name.required = true;
  af.append(el("button", "Add artist"));
  af.onsubmit = (e) => {
    e.preventDefault();
    studio.artists.push({
      id: "artist-" + crypto.randomUUID().slice(0, 8),
      name: name.value.trim(),
    });
    save();
  };
  const dates = panel("Date-specific hours"),
    f = el("form");
  f.className = "cal-form";
  dates.append(f);
  for (const o of studio.overrides) {
    const row = el(
      "p",
      o.day +
        " · " +
        (o.hours
          ? o.hours
              .map(
                (n) =>
                  String(Math.floor(n / 60)).padStart(2, "0") +
                  ":" +
                  String(n % 60).padStart(2, "0"),
              )
              .join(" – ")
          : "Closed"),
    );
    row.append(
      " ",
      button("Remove", () => {
        studio.overrides = studio.overrides.filter((v) => v.day !== o.day);
        save();
      }),
    );
    dates.append(row);
  }
  const date = field(f, "Date in studio time zone", "date");
  date.required = true;
  const closed = field(f, "Closed all day", "checkbox", true),
    from = field(f, "Opening time", "time", "09:00"),
    to = field(f, "Closing time", "time", "17:00");
  from.step = to.step = 900;
  const toggle = () => {
    from.disabled = to.disabled = closed.checked;
    from.required = to.required = !closed.checked;
  };
  closed.onchange = toggle;
  toggle();
  f.append(el("button", "Save date override"));
  f.onsubmit = (e) => {
    e.preventDefault();
    const minutes = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
    studio.overrides = studio.overrides.filter((o) => o.day !== date.value);
    studio.overrides.push({
      day: date.value,
      hours: closed.checked ? null : [minutes(from.value), minutes(to.value)],
    });
    save();
  };
  const overview = panel("Booking totals & export"),
    real = bookings.filter((b) => !b.demo),
    upcoming = real.filter(
      (b) => b.status === "booked" && b.start > Date.now() / 1000,
    );
  overview.append(
    el(
      "p",
      upcoming.length +
        " upcoming reservations · " +
        upcoming.reduce((sum, b) => sum + b.seats, 0) +
        " places · " +
        real.filter((b) => b.status === "cancelled").length +
        " cancellations in the displayed period.",
    ),
  );
  overview.append(
    button("Download bookings CSV", () => {
      const columns = [
        "start",
        "serviceTitle",
        "status",
        "email",
        "phone",
        "partySize",
        "seats",
        "venue",
        "answer",
        "demo",
      ];
      const csv = (v) => {
        let s = String(v ?? "");
        if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
        return '"' + s.replaceAll('"', '""') + '"';
      };
      const rows = bookings.map((b) =>
        columns
          .map((k) =>
            csv(k === "start" ? new Date(b.start * 1000).toISOString() : b[k]),
          )
          .join(","),
      );
      const url = URL.createObjectURL(
        new Blob([[columns.join(","), ...rows].join("\r\n")], {
          type: "text/csv",
        }),
      );
      const a = el("a");
      a.href = url;
      a.download = "studio-bookings.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }),
  );
}
