import {strict as assert} from "node:assert";
import {test} from "node:test";
import {parseBusyIcs,expandBusyIcs,externalBusy,icalApi} from "../server/ical.mjs";

const ts=s=>Date.parse(s)/1000;
const wrap=(...events)=>["BEGIN:VCALENDAR","VERSION:2.0",...events.flatMap(lines=>["BEGIN:VEVENT",...lines,"END:VEVENT"]),"END:VCALENDAR",""].join("\r\n");
const event=(s,e,extra=[])=>["DTSTART:"+s,"DTEND:"+e,...extra];
const dates=xs=>xs.map(({start,end})=>[start,end].map(t=>new Date(t*1000).toISOString().slice(0,19)));
function storeMock() {
  const rows=new Map();
  return {
    async get(key){return structuredClone(rows.get(key)??null);},
    async range(kind,from,to,limit=4500){
      return [...rows.values()].filter(x=>x.kind===kind&&x.stamp>=from&&x.stamp<to).sort((a,b)=>a.stamp-b.stamp).slice(0,limit);
    },
    async commit(ops) {
      if(ops.some(o=>(rows.get(o.key)?.version||0)!==o.version))return false;
      for(const o of ops){
        if(o.remove)rows.delete(o.key);
        else if(o.put)rows.set(o.key,{...structuredClone(o.put),key:o.key,version:o.version+1});
      }
      return true;
    }
  };
}
const now=ts("2026-03-01T00:00:00Z"),end=ts("2026-12-01T00:00:00Z");
const owner={CALENDAR_ADMIN_TOKEN:"owner"};
const api=(store,name,body={},options={})=>icalApi(new Request("https://studio.example/api/calendar/"+name,{
  method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer owner"},body:JSON.stringify(body),...options
}),owner,store,now);

test("weekly local wall time survives DST and EXDATE still counts toward COUNT",()=>{
  const ics=wrap(["DTSTART;TZID=America/New_York:20260301T100000","DTEND;TZID=America/New_York:20260301T103000",
    "RRULE:FREQ=WEEKLY;BYDAY=SU;COUNT=4","EXDATE;TZID=America/New_York:20260315T100000","SUMMARY:secret text","DESCRIPTION:two"," folded lines"]);
  const ev=parseBusyIcs(ics);
  assert.ok(!JSON.stringify(ev).includes("secret"));
  assert.deepEqual(dates(expandBusyIcs(ev,now,end)),[
    ["2026-03-01T15:00:00","2026-03-01T15:30:00"],["2026-03-08T14:00:00","2026-03-08T14:30:00"],
    ["2026-03-22T14:00:00","2026-03-22T14:30:00"]
  ]);
});
test("fall-back selects first ambiguous instant; nonexistent recurrence is skipped without consuming COUNT",()=>{
  const daily=wrap(["DTSTART;TZID=America/New_York:20260307T021500","DURATION:PT30M","RRULE:FREQ=DAILY;COUNT=3"],
    ["DTSTART;TZID=America/New_York:20261101T013000","DURATION:PT20M"]);
  assert.deepEqual(dates(expandBusyIcs(parseBusyIcs(daily),now,end)).map(x=>x[0]),[
    "2026-03-07T07:15:00","2026-03-09T06:15:00","2026-03-10T06:15:00","2026-11-01T05:30:00"
  ]);
});
test("all-day DTEND exclusive, missing date end defaults to one local day, overlap crosses query start",()=>{
  const datesFile=wrap(["DTSTART;VALUE=DATE:20260308","DTEND;VALUE=DATE:20260310"],
    ["DTSTART;VALUE=DATE:20260322"]);
  const events=parseBusyIcs(datesFile,"America/Chicago");
  assert.deepEqual(dates(expandBusyIcs(events,ts("2026-03-09T12:00Z"),ts("2026-03-23T00:00Z"))),[
    ["2026-03-08T06:00:00","2026-03-10T05:00:00"],["2026-03-22T05:00:00","2026-03-23T05:00:00"]
  ]);
  assert.equal(expandBusyIcs(events,ts("2026-03-10T05:00Z"),ts("2026-03-22T05:00Z")).length,0);
});
test("monthly leap-month boundaries, ordinal weekdays, UTC UNTIL inclusive and folded lines",()=>{
  const ev=parseBusyIcs(wrap(event("20260131T120000Z","20260131T130000Z",["RRULE:FREQ=MONTHLY;COUNT=4"]),
    event("20260130T080000Z","20260130T090000Z",["RRULE:FREQ=MONTHLY;BYDAY=-1FR;"," UNTIL=20260327T080000Z"])));
  const starts=dates(expandBusyIcs(ev,ts("2026-01-01Z"),end)).map(x=>x[0]);
  assert.deepEqual(starts,["2026-01-30T08:00:00","2026-01-31T12:00:00","2026-02-27T08:00:00","2026-03-27T08:00:00",
    "2026-03-31T12:00:00","2026-05-31T12:00:00","2026-07-31T12:00:00"]);
});
test("ignores transparent, cancelled, zero-length and nested alarm times",()=>{
  const events=parseBusyIcs(wrap(event("20260301T100000Z","20260301T110000Z",["TRANSP:TRANSPARENT"]),
    ["STATUS:CANCELLED"],["DTSTART:20260302T110000Z"],
    ["DTSTART:20260303T100000Z","DURATION:PT1H","BEGIN:VALARM","DTSTART:20260101T000000Z","END:VALARM"]));
  assert.equal(expandBusyIcs(events,now,end).length,1);
});
test("rejects malformed files, unsupported recurrence and unidentified zones",()=>{
  for(const props of [["RRULE:FREQ=YEARLY"],["RRULE:FREQ=MONTHLY;BYSETPOS=1"],["RDATE:20260301T110000Z"],
    ["RECURRENCE-ID:20260301T110000Z"],["RRULE:FREQ=DAILY;COUNT=2;UNTIL=20260302T110000Z"]]) {
    assert.throws(()=>parseBusyIcs(wrap(event("20260301T110000Z","20260301T120000Z",props))));
  }
  assert.throws(()=>parseBusyIcs(wrap(["DTSTART;TZID=Strange/Custom:20260301T090000","DURATION:PT1H"])),/time zone/);
  assert.throws(()=>parseBusyIcs("BEGIN:VCALENDAR\nBEGIN:VFREEBUSY\nEND:VFREEBUSY\nEND:VCALENDAR"),/component/);
  assert.throws(()=>parseBusyIcs(wrap(["DTSTART:20260230T000000Z"])),/invalid date/);
});
test("journal creates, replaces, rejects unsupported replacement intact, detects stale edits and deletes",async()=>{
  const store=storeMock(), initial=await externalBusy(store,now,end);
  assert.equal(initial.guard.version,0);
  const ics=wrap(event("20260301T120000Z","20260301T160000Z"));
  const first=await api(store,"ical-import",{ics,title:"Rehearsals",version:0});
  assert.equal(first.status,200);
  const {id}=await first.json();
  assert.match(id,/^[0-9a-f]{24}$/);
  let b=await externalBusy(store,ts("2026-03-01T14:00Z"),ts("2026-03-01T15:00Z"));
  assert.equal(b.intervals.length,1);
  assert.equal(await store.commit([initial.guard]),false);
  assert.equal((await api(store,"ical-import",{ics:wrap(event("20260302T150000Z","20260302T160000Z",["RRULE:FREQ=YEARLY"])),title:"Bad",version:1,id})).status,422);
  assert.equal((await api(store,"ical-delete",{id,version:0})).status,409);
  assert.equal((await externalBusy(store,now,end)).guard.version,1);
  assert.equal((await api(store,"ical-import",{ics:wrap(event("20260402T120000Z","20260402T130000Z")),title:"Rehearsals",version:1,id})).status,200);
  b=await externalBusy(store,now,end);
  assert.deepEqual(dates(b.intervals),[["2026-04-02T12:00:00","2026-04-02T13:00:00"]]);
  assert.equal((await api(store,"ical-delete",{id,version:2})).status,200);
  const listed=await (await api(store,"ical-list")).json();
  assert.deepEqual(listed.sources,[]);
  assert.equal(listed.version,3);
  assert.deepEqual((await externalBusy(store,now,end)).intervals,[]);
});
test("feed requires private key, rotates, revokes and exports only opaque bookings",async()=>{
  const store=storeMock();
  const rows=["booked","cancelled"].map((status,i)=>({key:"b:personal-"+i,version:0,put:{kind:"booking",stamp:now,expires:0,data:{
    id:"private-id",start:now,end:now+3600,status,email:"private@example.com",token:"manage-secret",artistNames:["Private name"],revision:2
  }}}));
  await store.commit(rows);
  const get=(path,method="GET")=>icalApi(new Request("https://studio.example"+path,{method}),owner,store,now);
  assert.equal((await api(store,"ical-list",{}, {headers:{"Content-Type":"application/json"}})).status,403);
  assert.equal((await get("/api/calendar/feed.ics")).status,404);
  const first=await (await api(store,"ical-token",{mode:"rotate",tokenVersion:0})).json();
  let response=await get(first.path);
  const body=await response.text();
  assert.match(response.headers.get("Content-Type"),/text\/calendar/);
  assert.equal(response.status,200);
  assert.equal((body.match(/BEGIN:VEVENT/g)||[]).length,1);
  assert.equal(body.endsWith("END:VCALENDAR\r\n"),true);
  assert.match(body,/SUMMARY:Busy/);
  assert.doesNotMatch(body,/private|personal|secret|@example/);
  assert.ok(body.split("\r\n").every(l=>Buffer.byteLength(l)<=75));
  assert.deepEqual(dates(expandBusyIcs(parseBusyIcs(body),now,end)),[["2026-03-01T00:00:00","2026-03-01T01:00:00"]]);
  assert.equal(await (await get(first.path,"HEAD")).text(),"");
  const next=await (await api(store,"ical-token",{mode:"rotate",tokenVersion:1})).json();
  assert.equal((await get(first.path)).status,404);
  assert.equal((await get(next.path)).status,200);
  assert.equal((await api(store,"ical-token",{mode:"revoke",tokenVersion:2})).status,200);
  assert.equal((await get(next.path)).status,404);
  assert.equal((await api(store,"ical-token",{mode:"rotate",tokenVersion:1})).status,409);
});
