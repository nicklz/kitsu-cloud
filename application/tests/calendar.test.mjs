import test from "node:test";
import assert from "node:assert/strict";
import { database } from "../scripts/sqlite.mjs";
import { calendarSql } from "../server/calendar-d1.mjs";
import { calendarApi } from "../server/calendar.mjs";
import {
  availability,
  CAL_DEFAULT,
  localParts,
  CAL_DAY,
} from "../server/calendar-time.mjs";
import { seedCalendar } from "../server/calendar-seed.mjs";
const t = Date.parse("2026-11-23T12:00:00Z") / 1000;
function fixture() {
  const db = database(":memory:"),
    store = calendarSql(db),
    env = {
      CALENDAR_ADMIN_TOKEN: "owner",
      CALENDAR_JOB_TOKEN: "job",
      CALENDAR_MAIL_ENABLED: true,
    };
  const request = async (path, v, cred, now = t) => {
    const init = { headers: { "cf-connecting-ip": "test" } };
    if (v) {
      init.method = "POST";
      init.body = JSON.stringify(v);
      init.headers["content-type"] = "application/json";
    }
    if (cred) init.headers.authorization = "Bearer " + cred;
    const r = await calendarApi(
      new Request("https://studio.test/api/calendar/" + path, init),
      env,
      store,
      now,
    );
    return { status: r.status, data: await r.json() };
  };
  return { db, store, request };
}
const k = (i) => String(i).padStart(64, "a");
test("overlapping requests have exactly one winner; retry, move and cancel preserve availability and private fields", async () => {
  const { request } = fixture(),
    from = t + 2 * CAL_DAY;
  const list = await request(
      "availability?from=" + from + "&to=" + (from + CAL_DAY),
    ),
    [start, next] = list.data.slots;
  const one = {
    start,
    email: "guest@example.com",
    key: k(1),
    zone: "Europe/Riga",
  };
  const attempts = await Promise.all([
    request("book", one),
    request("book", { ...one, key: k(2) }),
  ]);
  assert.deepEqual(attempts.map((x) => x.status).sort(), [201, 409]);
  const key = attempts[0].status === 201 ? k(1) : k(2);
  assert.equal((await request("book", { ...one, key })).status, 200);
  assert.equal((await request("read", { key: k(3) })).status, 404);
  let slots = await request(
    "availability?from=" + from + "&to=" + (from + CAL_DAY),
  );
  assert.ok(!slots.data.slots.includes(start));
  assert.ok(!JSON.stringify(slots).includes(one.email));
  const moved = await request("move", { start: next, key, revision: 1 });
  assert.equal(moved.status, 200);
  assert.equal((await request("cancel", { key, revision: 1 })).status, 409);
  assert.equal((await request("cancel", { key, revision: 2 })).status, 200);
  assert.equal((await request("cancel", { key, revision: 2 })).status, 200);
  slots = await request(
    "availability?from=" + from + "&to=" + (from + CAL_DAY),
  );
  assert.ok(
    slots.data.slots.includes(start) && slots.data.slots.includes(next),
  );
  const sent = await request("dispatch", {}, "job");
  assert.deepEqual(
    sent.data.jobs.map((j) => j.type),
    ["cancelled"],
  );
});
test("private organizer events, duration changes, weekly rules, admin auth and DST", async () => {
  const { request } = fixture();
  assert.equal((await request("owner", {})).status, 403);
  const day = "2026-11-25",
    c = {
      ...CAL_DEFAULT,
      blocks: [
        {
          id: "art",
          day,
          until: "2026-12-30",
          repeat: "weekly",
          start: 0,
          end: 1440,
          title: "Private exhibition",
        },
      ],
    };
  assert.equal(
    (await request("settings", { settings: c, version: 0 }, "owner")).status,
    200,
  );
  assert.equal(
    (await request("settings", { settings: c, version: 0 }, "owner")).status,
    409,
  );
  const from = Date.parse(day + "T06:00:00Z") / 1000;
  const v = await request(
    "availability?from=" + from + "&to=" + (from + CAL_DAY),
  );
  assert.deepEqual(v.data.slots, []);
  assert.ok(!JSON.stringify(v).includes("Private exhibition"));
  const nov = Date.parse("2026-10-29T00:00:00Z") / 1000,
    slots = availability(
      CAL_DEFAULT,
      nov,
      nov + 8 * CAL_DAY,
      nov - 7 * CAL_DAY,
    );
  assert.ok(slots.includes(Date.parse("2026-10-30T14:00:00Z") / 1000));
  assert.ok(slots.includes(Date.parse("2026-11-02T15:00:00Z") / 1000));
  assert.equal(localParts(slots[0], "America/Chicago").minute, 540);
});
test("confirmation and reminder jobs are leased, acknowledged and retried; demo seeds never email", async () => {
  const { request, store } = fixture();
  assert.equal((await seedCalendar(store, t)).demoReservations, 3);
  assert.equal((await seedCalendar(store, t)).seeded, false);
  assert.deepEqual((await request("dispatch", {}, "job")).data.jobs, []);
  const start = (
    await request(
      "availability?from=" + (t + 3 * CAL_DAY) + "&to=" + (t + 4 * CAL_DAY),
    )
  ).data.slots[0];
  assert.equal(
    (
      await request("book", {
        start,
        email: "user@example.org",
        key: k(7),
        zone: "UTC",
        phone: "+1 555 0100",
      })
    ).status,
    201,
  );
  assert.equal((await request("dispatch", {}, "owner")).status, 403);
  const r = (await request("dispatch", {}, "job")).data.jobs[0];
  assert.equal(r.type, "confirmed");
  const receipt = { job: r.job, lease: r.lease };
  assert.equal((await request("check", receipt, "job")).data.current, true);
  assert.deepEqual((await request("dispatch", {}, "job")).data.jobs, []);
  await request("ack", { ...receipt, sent: false }, "job");
  assert.deepEqual((await request("dispatch", {}, "job")).data.jobs, []);
  const b = (await request("dispatch", {}, "job", t + 130)).data.jobs[0];
  assert.notEqual(b.lease, r.lease);
  assert.equal(
    (await request("ack", { ...receipt, sent: true }, "job", t + 130)).data
      .current,
    false,
  );
  await request(
    "ack",
    { job: b.job, lease: b.lease, sent: true },
    "job",
    t + 130,
  );
  assert.equal(
    (await request("dispatch", {}, "job", start - CAL_DAY)).data.jobs[0].type,
    "reminder",
  );
});

test("class capacity persists across bookings; cancellation releases only the cancelled places",async()=>{
  const {request}=fixture(),from=t+2*CAL_DAY,route="availability?service=workshop&from="+from+"&to="+(from+CAL_DAY);
  const available=await request(route),start=available.data.slots[0];
  const reserve=(i,seats)=>request("book",{serviceId:"workshop",key:k(i),start,seats,email:"guest"+i+"@example.test",zone:"UTC"});
  assert.equal((await reserve(30,5)).status,201);
  assert.equal((await request(route)).data.remaining[start],3);
  assert.equal((await reserve(31,4)).status,409);
  assert.equal((await reserve(32,3)).status,201);
  assert.ok(!(await request(route)).data.slots.includes(start));
  await request("cancel",{key:k(30),revision:1});
  assert.equal((await request(route)).data.remaining[start],5);
});

test("round-robin alternates eligible artists, collective needs all hosts, and caps and exceptions affect bookings",async()=>{
 const {request}=fixture(),res=await request("owner",{},"owner"),settings=res.data.settings;
 settings.studio.artists.push({id:"ren",name:"Ren"});
 const party=settings.studio.services.find(s=>s.id==="party");party.artists=["liz","ren"];party.limit=2;
 const pair={...party,id:"duet",name:"Two artist portrait",mode:"collective",limit:0};settings.studio.services.push(pair);
 assert.equal((await request("settings",{settings,version:res.data.version},"owner")).status,200);
 const from=t+2*CAL_DAY,route=id=>"availability?service="+id+"&from="+from+"&to="+(from+CAL_DAY);
 const starts=(await request(route("party"))).data.slots;
 const book=(id,start,serviceId)=>request("book",{key:k(id),email:"person"+id+"@example.test",start,serviceId,zone:"UTC"});
 const one=await book(40,starts[0],"party");assert.deepEqual(one.data.artists,["Liz"]);
 assert.ok(!(await request(route("duet"))).data.slots.includes(starts[0]));
 const two=await book(41,starts.at(-1),"party");assert.deepEqual(two.data.artists,["Ren"]);
 assert.deepEqual((await request(route("party"))).data.slots,[]);
 const day=localParts(starts[0],settings.zone).day;
 settings.studio.overrides=[{day,hours:null}];
 assert.equal((await request("settings",{settings,version:res.data.version+1},"owner")).status,200);
 assert.deepEqual((await request(route("portrait"))).data.slots,[]);
});

test("service workflow queues two reminders and an optional follow-up at the requested times",async()=>{
 const {request,store}=fixture(),owner=await request("owner",{},"owner");
 owner.data.settings.studio.services[0].followup=true;
 await request("settings",{settings:owner.data.settings,version:owner.data.version},"owner");
 const from=t+4*CAL_DAY,start=(await request("availability?from="+from+"&to="+(from+4*CAL_DAY))).data.slots[0];
 const book=await request("book",{key:k(62),email:"art@example.test",zone:"UTC",start});
 assert.equal(book.status,201);
 const jobs=await store.range("due",0,start+4*CAL_DAY);
 assert.deepEqual(jobs.map(j=>[j.data.type,j.stamp]),[["confirmed",t],["reminder",start-CAL_DAY],["reminder1h",start-3600],["followup",book.data.end+CAL_DAY]]);
});
