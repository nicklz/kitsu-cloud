const sampleInterval = 900;
const missing = "Unavailable";
const numberFormat = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
});
const svgNS = "http://www.w3.org/2000/svg";
const metricColors = ["#346851", "#ac5039"];
const positive = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const amount = (n) => (positive(n) ? numberFormat.format(n) : missing);
const percent = (n) => (positive(n) ? amount(n) + "%" : missing);
const utcClock = (t) => new Date(t * 1000).toISOString().slice(11, 16);
const utcStamp = (t) =>
  new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const total = (nodes, key) =>
  nodes.length && nodes.every((n) => positive(n[key]))
    ? nodes.reduce((sum, n) => sum + n[key], 0)
    : null;
function bytes(value) {
  if (!positive(value)) return missing;
  if (value === 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const i = Math.min(
    units.length - 1,
    Math.max(0, Math.floor(Math.log(value) / Math.log(1024))),
  );
  return amount(value / 1024 ** i) + " " + units[i];
}
function utilization(nodes, kind) {
  const used = total(nodes, kind + "Used"),
    capacity = total(nodes, kind + "Capacity");
  return used === null || !capacity ? null : (100 * used) / capacity;
}
export function sampleMetrics(sample, nodeID = "") {
  const nodes = (sample?.nodes || []).filter((n) => !nodeID || n.id === nodeID);
  const ready =
    nodes.length && nodes.every((n) => typeof n.ready === "boolean")
      ? nodes.filter((n) => n.ready).length
      : null;
  return {
    count: nodes.length,
    cpu: utilization(nodes, "cpu"),
    memory: utilization(nodes, "memory"),
    pods: total(nodes, "pods"),
    restarts: total(nodes, "restarts"),
    ready,
    readiness: ready === null ? null : (100 * ready) / nodes.length,
  };
}
export function cacheMetrics(cache) {
  if (!cache || !["ready", "unavailable"].includes(cache.state))
    return { state: "absent", hitRate: null };
  if (cache.state === "unavailable")
    return { state: "unavailable", hitRate: null };
  const result = { state: "ready" };
  for (const key of ["hits", "misses", "keys", "usedBytes", "queued"])
    result[key] = positive(cache[key]) ? cache[key] : null;
  const lookups =
    result.hits !== null && result.misses !== null
      ? result.hits + result.misses
      : 0;
  result.hitRate = lookups > 0 ? (100 * result.hits) / lookups : null;
  return result;
}
export function sortedSamples(raw) {
  const rows = new Map();
  for (const row of raw || [])
    if (positive(row?.taken) && Array.isArray(row.nodes))
      rows.set(row.taken, row);
  return [...rows.values()].sort((a, b) => a.taken - b.taken);
}
export function timelineSeries(rows, nodeID, mode) {
  const specs =
    mode === "workloads"
      ? [
          ["pods", "Active pods"],
          ["restarts", "Restarts"],
        ]
      : mode === "readiness"
        ? [["readiness", "Ready nodes"]]
        : [
            ["cpu", "CPU"],
            ["memory", "Memory"],
          ];
  const metrics = rows.map((row) => sampleMetrics(row, nodeID));
  return specs.map(([key, label], i) => ({
    key,
    label,
    color: metricColors[i],
    values: metrics.map((m) => m[key]),
  }));
}
export function exampleSystem() {
  const start = Date.parse("2026-11-20T00:00:00Z") / 1000;
  const ids = ["node-54f1af50", "node-86c06bd2", "node-d34f170a"];
  return Array.from({ length: 96 }, (_, i) => {
    const peak = Math.exp(-((i - 54) ** 2) / 50);
    const nodes = ids.map((id, j) => {
      const cpuCapacity = [2000, 4000, 2000][j],
        memoryCapacity = [4, 8, 4][j] * 1024 ** 3;
      return {
        id,
        cpuCapacity,
        memoryCapacity,
        ready: !(i >= 56 && i <= 58 && j === 1),
        cpuUsed: Math.round(
          cpuCapacity *
            (0.19 +
              0.055 * Math.sin(i / 4 + j * 1.4) +
              0.38 * peak +
              0.042 * j),
        ),
        memoryUsed:
          i === 41 && j === 1
            ? null
            : Math.round(
                memoryCapacity *
                  (0.35 +
                    0.041 * Math.sin(i / 10 + j) +
                    0.2 * peak +
                    0.041 * j),
              ),
        pods: [5, 10, 7][j] + (i > 53 ? j : 0),
        restarts: i < 55 ? 0 : [0, 2, 1][j],
      };
    });
    const cache =
      i === 33
        ? { state: "unavailable" }
        : {
            state: "ready",
            hits: 14000 + i * 212,
            misses: 680 + i * 9,
            keys: 96 + i,
            usedBytes: Math.round((12 + i * 0.08) * 1024 ** 2),
            queued: Math.max(0, Math.round(5 * peak) - 1),
          };
    return { taken: start + i * sampleInterval, nodes, cache };
  }).filter((_, i) => i !== 28 && i !== 29);
}
function exampleReport(rows) {
  function peak(kind) {
    let result = null;
    for (const row of rows) {
      const p = sampleMetrics(row)[kind];
      if (p !== null && (!result || result.percent < p))
        result = { percent: Math.round(p * 10) / 10, at: row.taken };
    }
    return result;
  }
  return {
    day: "2026-11-20",
    expectedSlots: 96,
    coveredSlots: rows.length,
    missingSlots: 96 - rows.length,
    unreadySamples: rows.filter((row) => row.nodes.some((n) => !n.ready))
      .length,
    cpuPeak: peak("cpu"),
    memoryPeak: peak("memory"),
  };
}
function el(name, text, cls) {
  const node = document.createElement(name);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, action) {
  const b = el("button", text, "sd-button");
  b.type = "button";
  b.onclick = action;
  return b;
}
function svg(name, props, text) {
  const node = document.createElementNS(svgNS, name);
  for (const [key, val] of Object.entries(props))
    node.setAttribute(key, String(val));
  if (text !== undefined) node.textContent = text;
  return node;
}
function drawChart(canvas, rows, series, index, asPercent) {
  const width = Math.max(
      240,
      Math.round(canvas.getBoundingClientRect().width || 640),
    ),
    height = 200;
  const left = 42,
    right = 12,
    top = 15,
    bottom = 31,
    chartWidth = width - left - right,
    chartHeight = height - top - bottom;
  const start = rows[0].taken,
    end = rows.at(-1).taken,
    selected = rows[index];
  const maximum = Math.max(
    asPercent ? 100 : 1,
    ...series.flatMap((s) => s.values.filter(positive)),
  );
  const ceil = asPercent
    ? Math.ceil(maximum / 25) * 25
    : maximum <= 4
      ? Math.ceil(maximum)
      : Math.ceil(maximum / 4) * 4;
  const x = (t) =>
    start === end
      ? left + chartWidth / 2
      : left + (chartWidth * (t - start)) / (end - start);
  const y = (v) => top + chartHeight * (1 - v / ceil);
  canvas.setAttribute("viewBox", "0 0 " + width + " " + height);
  const children = [
    svg(
      "title",
      {},
      "Sample history from " + utcStamp(start) + " to " + utcStamp(end),
    ),
  ];
  const ticks = asPercent
    ? [0, ceil / 2, ceil]
    : [...new Set([0, Math.ceil(ceil / 2), ceil])];
  for (const t of ticks) {
    children.push(
      svg("line", {
        x1: left,
        y1: y(t),
        x2: width - right,
        y2: y(t),
        class: "sd-grid-line",
      }),
    );
    children.push(
      svg(
        "text",
        { x: left - 7, y: y(t) + 4, "text-anchor": "end", class: "sd-axis" },
        amount(t) + (asPercent ? "%" : ""),
      ),
    );
  }
  if (start !== end) {
    children.push(
      svg(
        "text",
        { x: left, y: height - 5, class: "sd-axis" },
        utcClock(start),
      ),
    );
    children.push(
      svg(
        "text",
        {
          x: width - right,
          y: height - 5,
          "text-anchor": "end",
          class: "sd-axis",
        },
        utcClock(end) + " UTC",
      ),
    );
  } else
    children.push(
      svg(
        "text",
        {
          x: x(start),
          y: height - 5,
          "text-anchor": "middle",
          class: "sd-axis",
        },
        utcClock(start) + " UTC",
      ),
    );
  children.push(
    svg("line", {
      x1: x(selected.taken),
      y1: top - 2,
      x2: x(selected.taken),
      y2: height - bottom,
      class: "sd-cursor-line",
    }),
  );
  series.forEach((line, j) => {
    let segment = [];
    function flush() {
      if (segment.length === 1)
        children.push(
          svg("circle", {
            cx: segment[0][0],
            cy: segment[0][1],
            r: 2,
            fill: line.color,
          }),
        );
      if (segment.length > 1)
        children.push(
          svg("path", {
            d: segment
              .map(
                ([px, py], i) =>
                  (i ? "L" : "M") + px.toFixed(2) + " " + py.toFixed(2),
              )
              .join(" "),
            fill: "none",
            stroke: line.color,
            "stroke-width": 2.5,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            ...(j ? { "stroke-dasharray": "6 3" } : {}),
          }),
        );
      segment = [];
    }
    rows.forEach((r, i) => {
      const value = line.values[i];
      if (i > 0 && r.taken - rows[i - 1].taken > 1.5 * sampleInterval) flush();
      if (value === null) {
        flush();
        return;
      }
      segment.push([x(r.taken), y(value)]);
    });
    flush();
    if (line.values[index] !== null)
      children.push(
        svg("circle", {
          cx: x(selected.taken),
          cy: y(line.values[index]),
          r: 4,
          fill: "#fffdf7",
          stroke: line.color,
          "stroke-width": 2.5,
        }),
      );
  });
  canvas.replaceChildren(...children);
}
function nodeTable(container, sample, nodeID, onSelect) {
  const table = el("table", undefined, "sd-node-table"),
    head = el("thead"),
    h = el("tr");
  for (const title of [
    "Node",
    "Readiness",
    "CPU",
    "Memory",
    "Pods",
    "Restarts",
  ]) {
    const th = el("th", title);
    th.scope = "col";
    h.append(th);
  }
  head.append(h);
  table.append(head);
  const body = el("tbody");
  for (const n of sample.nodes) {
    const row = el("tr");
    if (n.id === nodeID) row.className = "sd-node-selected";
    const th = el("th");
    th.scope = "row";
    const choose = button(n.id, () => onSelect(n.id));
    choose.className = "sd-node-link";
    choose.dataset.nodeId = n.id;
    choose.title = "Inspect " + n.id + " history";
    choose.setAttribute("aria-pressed", String(n.id === nodeID));
    th.append(choose);
    row.append(th);
    const status = el("td"),
      state =
        n.ready === true ? "Ready" : n.ready === false ? "Unready" : missing;
    status.append(
      el(
        "span",
        state,
        n.ready === true ? "sd-state sd-ready" : "sd-state sd-unknown",
      ),
    );
    row.append(status);
    const m = sampleMetrics({ nodes: [n] });
    const entries = [
      [
        percent(m.cpu),
        positive(n.cpuUsed) && positive(n.cpuCapacity)
          ? amount(n.cpuUsed / 1000) +
            " / " +
            amount(n.cpuCapacity / 1000) +
            " cores"
          : null,
      ],
      [
        percent(m.memory),
        positive(n.memoryUsed) && positive(n.memoryCapacity)
          ? bytes(n.memoryUsed) + " / " + bytes(n.memoryCapacity)
          : null,
      ],
      [amount(m.pods), null],
      [amount(m.restarts), null],
    ];
    for (const [primary, secondary] of entries) {
      const cell = el("td");
      cell.append(el("span", primary));
      if (secondary) cell.append(el("small", secondary));
      row.append(cell);
    }
    body.append(row);
  }
  table.append(body);
  container.replaceChildren(table);
}
function reportList(container, reports, problem) {
  if (!reports.length) {
    container.replaceChildren(
      el(
        "p",
        problem
          ? "The reporting service could not be reached."
          : "No daily report has been published yet.",
        "sd-note",
      ),
    );
    return;
  }
  const openDays = Array.from(container.querySelectorAll("details[open]")).map(
    (d) => d.dataset.day,
  );
  const placeholderEmpty = !container.querySelector("details");
  container.replaceChildren();
  if (problem)
    container.append(
      el(
        "p",
        "Showing the previously retrieved reports. The reporting service could not be reached.",
        "sd-note",
      ),
    );
  for (const [i, r] of reports.entries()) {
    const detail = el("details", undefined, "sd-report");
    detail.dataset.day = r.day;
    detail.open = openDays.includes(r.day) || (i === 0 && placeholderEmpty);
    detail.append(
      el(
        "summary",
        r.day +
          " · " +
          r.coveredSlots +
          "/" +
          (r.expectedSlots ?? 96) +
          " intervals captured",
      ),
    );
    const values = el("dl", undefined, "sd-report-values");
    for (const [title, value] of [
      [
        "Peak CPU",
        r.cpuPeak
          ? percent(r.cpuPeak.percent) +
            " at " +
            utcClock(r.cpuPeak.at) +
            " UTC"
          : missing,
      ],
      [
        "Peak memory",
        r.memoryPeak
          ? percent(r.memoryPeak.percent) +
            " at " +
            utcClock(r.memoryPeak.at) +
            " UTC"
          : missing,
      ],
      ["Missing intervals", amount(r.missingSlots)],
      ["Samples with an unready node", amount(r.unreadySamples)],
    ]) {
      const pair = el("div");
      pair.append(el("dt", title), el("dd", value));
      values.append(pair);
    }
    detail.append(values);
    container.append(detail);
  }
}
export function journal(host) {
  host.innerHTML = `<section class="sd" aria-label="Cluster monitoring">
    <div class="sd-sourcebar">
      <div class="sd-modes" role="group" aria-label="Data source">
        <button type="button" data-sd="demo" aria-pressed="true">Example cluster</button>
        <button type="button" data-sd="live" aria-pressed="false">Connected cluster</button>
      </div>
      <button type="button" class="sd-button" data-sd="refresh" hidden>Refresh data</button>
    </div>
    <p class="sd-source" data-sd="source" role="status"></p>
    <div class="sd-empty" data-sd="empty" hidden></div>
    <div data-sd="telemetry">
      <section class="sd-panel sd-timeline" aria-label="Metric history">
        <div class="sd-panel-top"><div><h2>Cluster timeline</h2><p class="sd-note">Inspect a reading to compare nodes and cache activity at the same moment.</p></div></div>
        <div class="sd-controls">
          <label>View<select data-sd="scope"></select></label>
          <label>Metrics<select data-sd="metrics"><option value="resources">CPU &amp; memory</option><option value="workloads">Pods &amp; restarts</option><option value="readiness">Node readiness</option></select></label>
          <label>Time window<select data-sd="window"><option value="1">Last hour</option><option value="6">Last 6 hours</option><option value="24" selected>Last 24 hours</option></select></label>
        </div>
        <div class="sd-cards" data-sd="cards"></div>
        <div class="sd-plot">
          <svg role="img" data-sd="chart" aria-label="Metric history. Use the sample slider below for exact readings."></svg>
        </div>
        <div class="sd-legend" data-sd="legend"></div>
        <div class="sd-scrub"><label>Inspect a sample <output data-sd="when"></output>
          <input type="range" min="0" step="1" data-sd="slider" aria-label="Inspected sample, oldest to newest">
        </label><div class="sd-stepper"><button type="button" data-sd="previous" aria-label="Previous sample">←</button><button type="button" data-sd="next" aria-label="Next sample">→</button><button type="button" data-sd="latest">Latest</button></div></div>
        <p class="sd-note sd-caption">Gaps indicate missing measurements. CPU and memory show the percentage of capacity in use.</p>
      </section>
      <section class="sd-panel"><h2>Node comparison</h2><p class="sd-note">Choose a node to inspect its history. Restarts count containers on the pods present at that reading.</p><div class="sd-scroll" tabindex="0" aria-label="Scrollable node metrics" data-sd="nodes"></div></section>
      <section class="sd-panel"><div class="sd-panel-top"><div><h2>Cluster cache</h2><p class="sd-note">Cache counters and write queue at the inspected sample.</p></div><span data-sd="cacheState"></span></div><div data-sd="cache"></div></section>
    </div>
    <section class="sd-panel"><h2>Daily health reports</h2><p class="sd-note">The scheduled reporting job summarizes UTC days and counts missing 15-minute intervals.</p><div data-sd="reports"></div></section>
    <details class="sd-panel sd-how"><summary>How monitoring works</summary><p>A read-only collector samples Kubernetes every 15 minutes. It records node aliases, readiness, active pods and restart counts. CPU and memory readings require the Kubernetes resource metrics API.</p><p>At 00:10 UTC, EventBridge Scheduler invokes an AWS Lambda to calculate the previous day’s peak resource use and coverage. A retry updates the report for the same date.</p></details>
  </section>`;
  const root = host.firstElementChild;
  const ui = Object.fromEntries(
    [...root.querySelectorAll("[data-sd]")].map((node) => [
      node.dataset.sd,
      node,
    ]),
  );
  const demo = exampleSystem(),
    demoReports = [exampleReport(demo)];
  let mode = "demo",
    rows = demo,
    reports = demoReports,
    liveRows = [],
    liveReports = [];
  let scope = "",
    sampleTime = null,
    visible = [],
    series = [],
    index = 0,
    generation = 0,
    loading = false;
  let readError = false,
    reportError = false,
    loaded = false,
    hasRenderedReports = null,
    lastReportIssue = null;
  const metrics = [
    ["CPU in use", "cpu", percent],
    ["Memory in use", "memory", percent],
    [
      "Ready nodes",
      "ready",
      (n, m) => (n === null ? missing : n + " / " + m.count),
    ],
    ["Active pods", "pods", amount],
    ["Restarts", "restarts", amount],
  ];
  function dataPairs(container, list, css) {
    const dl = el("dl", undefined, css);
    for (const [name, value] of list) {
      const item = el("div");
      item.append(el("dt", name), el("dd", value));
      dl.append(item);
    }
    container.replaceChildren(dl);
  }
  function populateScope() {
    const ids = [
      ...new Set(rows.flatMap((r) => r.nodes.map((n) => n.id))),
    ].sort();
    if (!ids.includes(scope)) scope = "";
    ui.scope.replaceChildren(
      new Option("Entire cluster", ""),
      ...ids.map((id) => new Option(id, id)),
    );
    ui.scope.value = scope;
  }
  function showStatus() {
    const newest = rows.at(-1);
    if (mode === "demo")
      ui.source.textContent =
        "Example data · simulated 24-hour history of a three-node cluster.";
    else if (readError)
      ui.source.textContent = newest
        ? "Connection interrupted. Showing the last retrieved sample from " +
          utcStamp(newest.taken) +
          "."
        : "The cluster data service could not be reached.";
    else if (loading && !loaded)
      ui.source.textContent = "Checking the connected cluster…";
    else if (!newest)
      ui.source.textContent = "No connected server has reported samples.";
    else {
      const age = Math.max(
        0,
        Math.floor((Date.now() / 1000 - newest.taken) / 60),
      );
      ui.source.textContent =
        (age > 30 ? "Stale reading" : "Connected cluster") +
        " · last sample " +
        utcStamp(newest.taken) +
        " (" +
        age +
        " min ago).";
    }
    ui.refresh.hidden = mode === "demo";
    ui.refresh.disabled = loading;
    ui.refresh.textContent = loading ? "Refreshing…" : "Refresh data";
  }
  function changeScope(value) {
    scope = value;
    ui.scope.value = value;
    renderSeries();
  }
  function paintCache(cache) {
    const c = cacheMetrics(cache),
      state = ui.cacheState;
    state.className =
      "sd-state " + (c.state === "ready" ? "sd-ready" : "sd-unknown");
    state.textContent =
      c.state === "ready"
        ? "Ready"
        : c.state === "absent"
          ? "No reading"
          : "Unavailable";
    if (c.state !== "ready") {
      ui.cache.replaceChildren(
        el(
          "p",
          c.state === "absent"
            ? "This sample does not contain cache telemetry."
            : "The collector could not read the cache at this time.",
          "sd-note",
        ),
      );
      return;
    }
    dataPairs(
      ui.cache,
      [
        ["Hits", amount(c.hits)],
        ["Misses", amount(c.misses)],
        ["Hit rate", percent(c.hitRate)],
        ["Keys", amount(c.keys)],
        ["Memory used", bytes(c.usedBytes)],
        ["Queued writes", amount(c.queued)],
      ],
      "sd-cache-values",
    );
  }
  function repaintChart() {
    if (visible.length)
      drawChart(
        ui.chart,
        visible,
        series,
        index,
        ui.metrics.value !== "workloads",
      );
  }
  function paintSample() {
    if (!visible.length) return;
    const sample = visible[index],
      m = sampleMetrics(sample, scope),
      stamp = utcStamp(sample.taken);
    dataPairs(
      ui.cards,
      metrics.map(([name, key, format]) => [name, format(m[key], m)]),
      "sd-metric-values",
    );
    ui.slider.value = String(index);
    ui.slider.setAttribute("aria-valuetext", stamp);
    ui.when.textContent = stamp;
    ui.previous.disabled = index === 0;
    ui.next.disabled = index === visible.length - 1;
    ui.latest.disabled = sampleTime === null;
    ui.slider.disabled = visible.length < 2;
    const legend = series.map((s) => {
      const l = el("span"),
        swatch = el("i", undefined, "sd-swatch sd-" + s.key);
      swatch.setAttribute("aria-hidden", "true");
      l.append(
        swatch,
        document.createTextNode(
          s.label +
            " " +
            (ui.metrics.value === "workloads" ? amount : percent)(
              s.values[index],
            ),
        ),
      );
      return l;
    });
    ui.legend.replaceChildren(...legend);
    const activeID = ui.nodes.contains(document.activeElement)
      ? document.activeElement?.dataset.nodeId
      : null;
    if (sample.nodes.length)
      nodeTable(ui.nodes, sample, scope, (id) => {
        changeScope(id);
        ui.scope.focus();
      });
    else
      ui.nodes.replaceChildren(
        el("p", "No nodes were reported in this sample.", "sd-note"),
      );
    if (activeID)
      Array.from(ui.nodes.querySelectorAll("button"))
        .find((b) => b.dataset.nodeId === activeID)
        ?.focus();
    paintCache(sample.cache);
    repaintChart();
  }
  function renderSeries() {
    if (!rows.length) {
      visible = [];
      series = [];
      return;
    }
    const threshold = rows.at(-1).taken - Number(ui.window.value) * 3600;
    visible = rows.filter((row) => row.taken >= threshold);
    series = timelineSeries(visible, scope, ui.metrics.value);
    index =
      sampleTime === null
        ? visible.length - 1
        : visible.reduce(
            (best, r, i) =>
              Math.abs(r.taken - sampleTime) <
              Math.abs(visible[best].taken - sampleTime)
                ? i
                : best,
            0,
          );
    if (sampleTime !== null) sampleTime = visible[index].taken;
    ui.slider.max = String(visible.length - 1);
    paintSample();
  }
  function render() {
    showStatus();
    populateScope();
    ui.telemetry.hidden = !rows.length;
    ui.empty.hidden = !!rows.length;
    if (!rows.length)
      ui.empty.textContent = loading
        ? "Waiting for cluster data…"
        : readError
          ? "Retry the connection with Refresh data."
          : "Awaiting the first sample from Liz’s server.";
    if (reports !== hasRenderedReports || reportError !== lastReportIssue) {
      if (loading && !loaded && !reports.length)
        ui.reports.replaceChildren(
          el("p", "Checking for daily reports…", "sd-note"),
        );
      else {
        reportList(ui.reports, reports, reportError);
        hasRenderedReports = reports;
        lastReportIssue = reportError;
      }
    }
    renderSeries();
  }
  async function read(path, key) {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) throw Error("Data service error");
    const data = await response.json();
    if (!Array.isArray(data?.[key])) throw Error("Unexpected response");
    return data[key];
  }
  async function reload() {
    if (mode !== "live" || loading) return;
    const ticket = ++generation;
    loading = true;
    showStatus();
    const [a, b] = await Promise.allSettled([
      read("/api/cluster", "samples"),
      read("/api/reports", "reports"),
    ]);
    if (ticket !== generation || !root.isConnected) return;
    loading = false;
    loaded = true;
    readError = a.status !== "fulfilled";
    reportError = b.status !== "fulfilled";
    if (!readError) liveRows = sortedSamples(a.value);
    if (!reportError) liveReports = b.value;
    rows = liveRows;
    reports = liveReports;
    render();
  }
  function setMode(nextMode) {
    if (nextMode === mode) return;
    mode = nextMode;
    generation++;
    loading = false;
    readError = false;
    reportError = false;
    loaded = false;
    sampleTime = null;
    scope = "";
    ui.demo.setAttribute("aria-pressed", String(mode === "demo"));
    ui.live.setAttribute("aria-pressed", String(mode === "live"));
    rows = mode === "demo" ? demo : liveRows;
    reports = mode === "demo" ? demoReports : liveReports;
    hasRenderedReports = null;
    ui.reports.replaceChildren();
    if (mode === "live") {
      reload();
      render();
    } else render();
  }
  function go(i, follow = false) {
    if (!visible.length) return;
    index = Math.max(0, Math.min(visible.length - 1, i));
    sampleTime = follow ? null : visible[index].taken;
    paintSample();
  }
  ui.demo.onclick = () => setMode("demo");
  ui.live.onclick = () => setMode("live");
  ui.refresh.onclick = reload;
  ui.scope.onchange = () => changeScope(ui.scope.value);
  ui.metrics.onchange = renderSeries;
  ui.window.onchange = renderSeries;
  ui.slider.oninput = () => go(Number(ui.slider.value));
  ui.previous.onclick = () => go(index - 1);
  ui.next.onclick = () => go(index + 1);
  ui.latest.onclick = () => go(visible.length - 1, true);
  ui.chart.onclick = (event) => {
    if (!visible.length) return;
    const rect = ui.chart.getBoundingClientRect(),
      fraction = Math.max(
        0,
        Math.min(
          1,
          (event.clientX - rect.left - 42) / Math.max(1, rect.width - 54),
        ),
      );
    const wanted =
      visible[0].taken + fraction * (visible.at(-1).taken - visible[0].taken);
    go(
      visible.reduce(
        (best, r, i) =>
          Math.abs(r.taken - wanted) < Math.abs(visible[best].taken - wanted)
            ? i
            : best,
        0,
      ),
    );
  };
  const observer =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(repaintChart)
      : null;
  observer?.observe(ui.chart);
  render();
  const interval = setInterval(() => {
    if (!root.isConnected) {
      clearInterval(interval);
      observer?.disconnect();
      return;
    }
    if (mode === "live" && !document.hidden) reload();
  }, 60000);
}
