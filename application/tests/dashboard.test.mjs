import test from "node:test";
import assert from "node:assert/strict";
import {
  sampleMetrics,
  cacheMetrics,
  sortedSamples,
  timelineSeries,
  exampleSystem,
} from "../web/journal.js";

const row = {
  taken: 900,
  nodes: [
    {
      id: "a",
      ready: true,
      cpuCapacity: 2000,
      cpuUsed: 0,
      memoryCapacity: 100,
      memoryUsed: 50,
      pods: 0,
      restarts: 0,
    },
    {
      id: "b",
      ready: false,
      cpuCapacity: 6000,
      cpuUsed: 4000,
      memoryCapacity: 300,
      memoryUsed: null,
      pods: 4,
      restarts: 2,
    },
  ],
};

test("weights cluster utilization by capacity and separates missing from recorded zero", () => {
  assert.deepEqual(sampleMetrics(row), {
    count: 2,
    cpu: 50,
    memory: null,
    pods: 4,
    restarts: 2,
    ready: 1,
    readiness: 50,
  });
  assert.deepEqual(sampleMetrics(row, "a"), {
    count: 1,
    cpu: 0,
    memory: 50,
    pods: 0,
    restarts: 0,
    ready: 1,
    readiness: 100,
  });
  assert.deepEqual(sampleMetrics(row, "missing"), {
    count: 0,
    cpu: null,
    memory: null,
    pods: null,
    restarts: null,
    ready: null,
    readiness: null,
  });
});
test("data gaps and missing nodes keep the selected timeline discontinuous", () => {
  const rows = sortedSamples([
    { taken: 2700, nodes: [] },
    row,
    { ...row },
    null,
  ]);
  assert.deepEqual(
    rows.map((r) => r.taken),
    [900, 2700],
  );
  assert.deepEqual(
    timelineSeries(rows, "a", "workloads").map((s) => s.values),
    [
      [0, null],
      [0, null],
    ],
  );
  assert.deepEqual(timelineSeries(rows, "b", "readiness")[0].values, [0, null]);
});
test("reports absent, unavailable and ready cache snapshots separately", () => {
  assert.equal(cacheMetrics(undefined).state, "absent");
  assert.equal(
    cacheMetrics({ state: "unavailable", hits: 3 }).state,
    "unavailable",
  );
  assert.equal(
    cacheMetrics({ state: "ready", hits: 0, misses: 0 }).hitRate,
    null,
  );
  assert.deepEqual(
    cacheMetrics({
      state: "ready",
      hits: 0,
      misses: 5,
      queued: 0,
      usedBytes: 1024,
    }),
    {
      state: "ready",
      hits: 0,
      misses: 5,
      keys: null,
      usedBytes: 1024,
      queued: 0,
      hitRate: 0,
    },
  );
});
test("demonstration contains three nodes, coverage gaps and incomplete reads", () => {
  const rows = exampleSystem();
  assert.equal(rows.length, 94);
  assert.equal(rows[0].nodes.length, 3);
  assert.ok(rows.some((r, i) => i && r.taken - rows[i - 1].taken > 900));
  assert.ok(rows.some((r) => sampleMetrics(r).memory === null));
});
