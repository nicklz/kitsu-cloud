import test from "node:test";
import assert from "node:assert/strict";
import {database} from "../scripts/sqlite.mjs";
import {calendarSql} from "../server/calendar-d1.mjs";
import {calendarApi} from "../server/calendar.mjs";
import {handlePoll} from "../server/polls.mjs";

const day=86400,now=Date.parse("2026-11-23T12:00:00Z")/1000;
const origin="https://studio.example",base="/api/calendar/polls";
async function fixture(){
  const db=database(":memory:"),store=calendarSql(db),owner="a-private-owner-key",env={CALENDAR_ADMIN_TOKEN:owner};
  const catalog=await(await calendarApi(new Request(origin+"/api/calendar/catalog"),env,store,now)).json();
  const service=catalog.services[0].id;
  const from=now+2*day,to=now+5*day;
  const result=await calendarApi(new Request(origin+"/api/calendar/availability?"+new URLSearchParams({service,from,to})),env,store,now);
  const times=(await result.json()).slots.slice(0,4);assert.equal(times.length,4);
  const draft={title:"Butterfly painting dates",service,options:times,expiresAt:now+3600};
  async function api(path="",method="GET",body,auth,t=now){
    const headers=new Headers();if(auth)headers.set("authorization","Bearer "+auth);
    if(body)headers.set("content-type","application/json");
    const r=await handlePoll(new Request(origin+base+path,{method,headers,body:body?JSON.stringify(body):undefined}),env,store,t);
    return {status:r.status,body:await r.json()};
  }
  const create=async()=>{const r=await api("","POST",draft,owner);assert.equal(r.status,201,JSON.stringify(r.body));return r.body};
  return {db,store,env,service,times,owner,draft,api,create};
}
test("polls require organizer rights, published services, valid future slots and an unguessable ID",async()=>{
  const {db,owner,draft,api,create}=await fixture();try{
    assert.equal((await api("","POST",draft)).status,403);
    assert.equal((await api("","GET")).status,403);
    assert.equal((await api("","POST",{...draft,service:"unknown-service"},owner)).status,400);
    assert.equal((await api("","POST",{...draft,options:draft.options.slice(0,1)},owner)).status,400);
    assert.equal((await api("","POST",{...draft,options:draft.options.map(n=>n+1)},owner)).status,409);
    const p=await create();assert.match(p.id,/^[0-9a-f]{32}$/);assert.equal((await api("/"+p.id)).body.title,draft.title);
    assert.deepEqual((await api("","GET",undefined,owner)).body.polls.map(p=>p.id),[p.id]);
  }finally{db.close()}
});
test("voting capabilities are private; concurrent votes count once, updates and withdrawals replace a ballot",async()=>{
  const {db,times,api,create}=await fixture();try{
    const p=await create(),path="/"+p.id,first="1".repeat(64),second="2".repeat(64);
    assert.equal((await api(path+"/vote","POST",{choices:[times[0]]})).status,401);
    const ballots=await Promise.all([api(path+"/vote","POST",{choices:[times[0],times[1]]},first),api(path+"/vote","POST",{choices:[times[0]]},second)]);
    assert.ok(ballots.every(r=>r.status===200));
    assert.equal((await api(path+"/vote","POST",{choices:[times[1],times[0]]},first)).body.voters,2);
    let summary=(await api(path)).body;
    assert.deepEqual(summary.counts,[2,1,0,0]);assert.equal(summary.choices,undefined);assert.ok(!JSON.stringify(summary).includes(first));
    assert.deepEqual((await api(path,"GET",undefined,first)).body.choices,[times[0],times[1]]);
    await api(path+"/vote","POST",{choices:[times[3]]},first);
    assert.deepEqual((await api(path+"/vote","POST",{choices:[]},second)).body.counts,[0,0,0,1]);
    assert.equal((await api(path)).body.voters,1);
  }finally{db.close()}
});
test("poll expiry stops votes; organizer can pick a still-open winner, replay safely, and stale slots cannot be finalized",async()=>{
  const {db,store,owner,times,draft,api,create}=await fixture();try{
    const p=await create(),path="/"+p.id;
    assert.equal((await api(path,"GET",undefined,undefined,draft.expiresAt)).body.status,"expired");
    assert.equal((await api(path+"/vote","POST",{choices:[times[0]]},"a".repeat(64),draft.expiresAt)).status,409);
    assert.equal((await api(path+"/close","POST",{winner:times[1]})).status,403);
    // A passed deadline does not stop the organizer selecting a future winning time.
    const ended=await api(path+"/close","POST",{winner:times[1]},owner,draft.expiresAt);
    assert.equal(ended.body.winner,times[1]);assert.equal(ended.body.status,"closed");
    assert.equal((await api(path+"/close","POST",{winner:times[1]},owner)).status,200);
    assert.equal((await api(path+"/close","POST",{winner:times[0]},owner)).status,409);
    const fresh=await create(),a="/"+fresh.id;
    assert.equal((await api(a+"/close","POST",{winner:times[0]},owner,times[0])).status,409);
    assert.equal((await api(a,"GET",undefined,undefined,times.at(-1)+7*day+1)).status,404);
  }finally{db.close()}
});
test("a reservation made while a poll is open prevents the organizer from finalizing that slot",async()=>{
  const {db,env,store,owner,service,times,api,create}=await fixture();
  try{
    const p=await create();
    const req=new Request(origin+"/api/calendar/book",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
      serviceId:service,start:times[0],email:"test@example.invalid",key:"4".repeat(64),zone:"UTC"
    })});
    const result=await calendarApi(req,env,store,now);
    assert.equal(result.status,201);
    const reply=await api("/"+p.id+"/close","POST",{winner:times[0]},owner);
    assert.equal(reply.status,409);
    assert.equal((await api("/"+p.id)).body.status,"open");
  }finally{db.close()}
});
