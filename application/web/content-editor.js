const groups = [
  [
    "Front cover",
    [
      ["headline", "Headline", 55],
      ["lettering", "Calligraphy line", 55],
      ["intro", "Introduction", 350],
    ],
  ],
  [
    "About & résumé",
    [
      ["aboutTitle", "Section title", 80],
      ["biography", "Biography", 3200],
      ["resumeTitle", "Résumé heading", 80],
      ["resume", "Résumé text", 3200],
    ],
  ],
  [
    "Project cards",
    [
      ["wallTitle", "Painting project title", 80],
      ["wallText", "Painting project description", 300],
      ["systemTitle", "Dashboard title", 80],
      ["systemText", "Dashboard description", 300],
      ["bookingTitle", "Booking project title", 80],
      ["bookingText", "Booking project description", 300],
    ],
  ],
  [
    "Botanical captions",
    [
      ["poppyCaption", "Poppy study", 80],
      ["irisCaption", "Iris study", 80],
      ["cosmosCaption", "Cosmos study", 80],
    ],
  ],
  [
    "Search & sharing",
    [
      ["seoTitle", "Search / social title", 100],
      ["seoDescription", "Search / social description", 240],
    ],
  ],
];
const el = (tag, text) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  return n;
};
export function contentEditor(host) {
  let state,
    secret = "";
  const status = el("p");
  status.className = "status";
  status.setAttribute("role", "status");
  const button = (title, fn) => {
    const b = el("button", title);
    b.type = "button";
    b.className = "small";
    b.onclick = fn;
    return b;
  };
  const submit = (title) => {
    const b = el("button", title);
    b.className = "btn";
    return b;
  };
  async function call(action, body = {}) {
    const r = await fetch("/api/cms/" + action, {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + secret,
      },
      body: JSON.stringify(body),
    });
    const value = await r.json();
    if (!r.ok) throw Error(value.error || "Editor unavailable.");
    return value;
  }
  function login() {
    state = null;
    secret = "";
    host.replaceChildren();
    const f = el("form");
    f.className = "panel cal-form cms-panel";
    const label = el("label", "Studio owner key"),
      key = el("input");
    key.type = "password";
    key.required = true;
    key.autocomplete = "off";
    label.append(key);
    f.append(
      el("h1", "Portfolio editor"),
      el(
        "p",
        "For the AWS installation, use the private key from make owner-key. For a separate hosted site, use its configured studio owner key.",
      ),
      label,
      submit("Open editor"),
      status,
    );
    host.append(f);
    f.onsubmit = async (e) => {
      e.preventDefault();
      secret = key.value;
      try {
        state = await call("editor");
        status.textContent = "";
        render();
      } catch (err) {
        status.textContent = err.message;
      }
    };
  }
  function render() {
    host.replaceChildren();
    const panel = el("section");
    panel.className = "panel cms-panel";
    host.append(panel);
    panel.append(
      el("h1", "Portfolio editor"),
      el(
        "p",
        "Save a draft, preview the text, then publish it to the portfolio.",
      ),
      status,
    );
    const form = el("form");
    form.className = "cal-form";
    panel.append(form);
    const fields = {};
    for (const [name, group] of groups) {
      const fs = el("fieldset");
      fs.append(el("legend", name));
      for (const [key, title, limit] of group) {
        const label = el("label", title);
        label.className = "cal-field";
        const i = el(limit > 100 ? "textarea" : "input");
        i.required = true;
        i.maxLength = limit;
        i.value = state.draft[key];
        if (i.tagName === "TEXTAREA") i.rows = 3;
        label.append(i);
        fs.append(label);
        fields[key] = i;
      }
      form.append(fs);
    }
    const content = () =>
      Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value]));
    const actions = el("div");
    actions.className = "actions";
    const preview = el("section");
    preview.className = "cms-preview";
    preview.hidden = true;
    panel.append(preview);
    const busy = async (action, body, message) => {
      if (form.inert) return;
      form.inert = true;
      try {
        state = await call(action, { version: state.version, ...body });
        status.textContent = message;
        render();
      } catch (err) {
        status.textContent = err.message;
      } finally {
        form.inert = false;
      }
    };
    actions.append(
      submit("Save draft"),
      button("Preview text", () => {
        const c = content();
        preview.replaceChildren(
          el("h2", c.headline + " " + c.lettering),
          el("p", c.intro),
          el("h3", c.aboutTitle),
          el("p", c.biography),
          el("h3", c.resumeTitle),
          el("p", c.resume),
        );
        for (const k of ["wall", "system", "booking"])
          preview.append(el("h3", c[k + "Title"]), el("p", c[k + "Text"]));
        preview.hidden = false;
        preview.scrollIntoView({ block: "start" });
      }),
      button("Publish portfolio", () => {
        if (form.reportValidity())
          busy(
            "publish",
            { content: content() },
            "Portfolio published. Other visitors may see the previous version for up to a minute.",
          );
      }),
      button("Reload saved draft", async () => {
        try {
          state = await call("editor");
          status.textContent = "Saved draft loaded.";
          render();
        } catch (err) {
          status.textContent = err.message;
        }
      }),
      button("Lock editor", () => {
        status.textContent = "Editor locked.";
        login();
      }),
    );
    form.append(actions);
    form.onsubmit = (e) => {
      e.preventDefault();
      busy("save", { content: content() }, "Draft saved privately.");
    };
    if (state.history.length) {
      const d = el("details");
      d.append(el("summary", "Previous editions"));
      for (const item of state.history) {
        const row = el(
          "p",
          item.at
            ? new Date(item.at * 1000).toLocaleString()
            : "Original portfolio",
        );
        row.append(
          " ",
          button("Restore to draft", () =>
            busy(
              "restore",
              { revision: item.revision },
              "Edition restored as a draft.",
            ),
          ),
        );
        d.append(row);
      }
      panel.append(d);
    }
  }
  login();
}
