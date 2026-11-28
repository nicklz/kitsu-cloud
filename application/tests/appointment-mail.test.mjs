import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { database } from "../scripts/sqlite.mjs";
import { calendarApi } from "../server/calendar.mjs";
import { calendarSql } from "../server/calendar-d1.mjs";
import { appointmentFile } from "../web/appointment-file.js";

function decodedInvite(job) {
  // Exercise the production email formatter and actual MIME serialization without a transport.
  const script = `
import sys, json
from email.parser import BytesParser
from email.policy import default
sys.path.insert(0, "application/lambdas/mail")
import mailer
job = json.load(sys.stdin)
sender = "liz@example.test"
attachment = mailer.invitation(mailer.appointment_details(job), sender, job["email"])
raw = mailer.build_email(sender, job["email"], *mailer.render(job, "https://studio.example"), attachment)
message = BytesParser(policy=default).parsebytes(raw)
part, = message.iter_attachments()
assert part.get_content_type() == "text/calendar"
assert message["To"] == job["email"]
print(json.dumps({"method": part.get_param("method"), "calendar": part.get_content(),
                  "filename": part.get_filename()}))
`;
  const result = spawnSync(process.env.PYTHON || "python3", ["-c", script], {
    encoding: "utf8", input: JSON.stringify(job),
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const unfold = file => file.replace(/\r\n /g, "");
const property = (file, name) => unfold(file).split("\r\n").find(s => s.startsWith(name + ":"));
test("studio bookings, moves, reminders and cancellations produce matching downloadable and emailed appointments", async () => {
  const db = database(":memory:"), store = calendarSql(db);
  const env = {CALENDAR_JOB_TOKEN:"mailer",CALENDAR_MAIL_ENABLED:true};
  const now = Date.parse("2026-11-23T12:00:00Z") / 1000, from = now + 3*86400;
  const key = "38".repeat(32);
  async function api(path, time, body, job=false) {
    const options = body ? {method:"POST",body:JSON.stringify(body),
      headers:{"Content-Type":"application/json",...(job ? {Authorization:"Bearer mailer"}:{})}} : {};
    const r = await calendarApi(new Request("https://studio.example/api/calendar/"+path, options),env,store,time);
    const json = await r.json();
    assert.ok(r.ok,JSON.stringify(json));
    return json;
  }
  const slots = (await api("availability?from="+from+"&to="+(from+86400),now)).slots;
  let uid;
  async function checkEmail(booking,at,kind,method) {
    const jobs = (await api("dispatch",at,{},true)).jobs;
    assert.equal(jobs.length,1);
    const job = jobs[0];
    assert.equal(job.type,kind);
    assert.equal(job.id,booking.id);
    assert.equal(job.revision,booking.revision);
    assert.equal(job.updated,booking.updated);
    const invite=decodedInvite(job), download=appointmentFile(booking);
    assert.equal(invite.method,method);
    assert.equal(property(invite.calendar,"METHOD"),"METHOD:"+method);
    assert.equal(invite.filename, method === "CANCEL" ? "studio-cancellation.ics" : "studio-reservation.ics");
    uid ??= "UID:"+booking.id+"@liz-open-studio";
    assert.equal(property(invite.calendar,"UID"),uid);
    for (const field of ["UID","DTSTAMP","DTSTART","DTEND","SEQUENCE","SUMMARY","STATUS"])
      assert.equal(property(invite.calendar,field),property(download,field));
    assert.ok(!invite.calendar.includes(key));
    assert.equal((await api("ack",at,{job:job.job,lease:job.lease,sent:true},true)).current,true);
  }
  const first = await api("book", now, {key,start:slots[0],email:"guest+paint@example.test",zone:"America/Chicago"});
  await checkEmail(first,now,"confirmed","REQUEST");
  const moved = await api("move",now+20,{key,start:slots[1],revision:first.revision});
  await checkEmail(moved,now+20,"rescheduled","REQUEST");
  await checkEmail(moved,moved.start-86400,"reminder","REQUEST");
  const cancelled = await api("cancel",moved.start-86390,{key,revision:moved.revision});
  await checkEmail(cancelled,moved.start-86390,"cancelled","CANCEL");
  assert.equal(cancelled.revision,3);
  db.close();
});
test("upgrading retires provider-specific data while preserving studio bookings, settings and mail jobs",async()=>{
  const db=database(":memory:"), store=calendarSql(db);
  const retired=["native:registry","native:account:provider:id","native-due:g:b"];
  const studio=["settings","b:guest","j:guest:1:confirmed","ical:sources"];
  for (const k of [...retired,...studio]) await store.commit([{key:k,version:0,put:{kind:"fixture",stamp:0,expires:0,data:{k}}}]);
  const migration=readFileSync(new URL("../drizzle/0002_retire_calendar_links.sql",import.meta.url),"utf8");
  db.prepare(migration).run();
  db.prepare(migration).run();
  for(const k of studio) assert.equal((await store.get(k)).data.k,k);
  for(const k of retired) assert.equal(await store.get(k),null);
  const res= await calendarApi(new Request("https://studio.example/api/calendar/native/google/start",{method:"POST"}),{},store);
  assert.equal(res.status,404);
  db.close();
});
test("portable downloads fold by UTF-8 byte length and escape text from the organizer",()=>{
  const title="桜🌸".repeat(50)+"\nLOCATION:unwanted";
  const file=appointmentFile({id:"7".repeat(64),updated:1,start:2,end:3,revision:2,status:"booked",serviceTitle:title,location:"A; B, C"});
  assert.ok(file.split("\r\n").every(line=>Buffer.byteLength(line)<=75));
  assert.equal(unfold(file).split("\r\n").filter(l=>l.startsWith("LOCATION:")).length,1);
  assert.match(unfold(file),/A\\; B\\, C/);
});
