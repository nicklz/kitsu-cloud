import {after,before,test} from "node:test";
import assert from "node:assert/strict";
import {api} from "../server/api.mjs";
import {database} from "../scripts/sqlite.mjs";
let env;
before(()=>env={DB:database(":memory:"),CLUSTER_TOKEN:"test-cluster",REPORT_TOKEN:"test-report"});
after(()=>env.DB.close());
const day=new Date().toISOString().slice(0,10);
function req(path,payload,token){
 const headers={"content-type":"application/json"};if(token)headers.authorization="Bearer "+token;
 return api(new Request("https://studio.example"+path,{method:payload?"POST":"GET",headers,body:payload?JSON.stringify(payload):undefined}),env);
}
test("two visitors share a persistent stroke, retries deduplicate, undo is owner-only",async()=>{
 const mark=crypto.randomUUID(),key=crypto.randomUUID();
 const op={mark,key,day,action:"add",drawing:{color:"#aabbcc",size:5,points:[[12,34],[55,40]]}};
 assert.equal((await req("/api/wall",op)).status,201);
 assert.equal((await req("/api/wall",op)).status,200);
 const board=await (await req("/api/wall?after=0")).json();
 assert.equal(board.events.length,1);assert.deepEqual(board.events[0].drawing,op.drawing);
 assert.equal(board.events[0].owner,undefined);
 assert.equal((await req("/api/wall",{...op,action:"undo",key:crypto.randomUUID()})).status,403);
 assert.equal((await req("/api/wall",{...op,action:"undo"})).status,201);
 const delta=await (await req("/api/wall?after="+board.events[0].seq)).json();assert.equal(delta.events.length,1);assert.equal(delta.events[0].action,"undo");
});
test("invalid colors, coordinates and stale day are rejected",async()=>{
 const op={mark:crypto.randomUUID(),key:crypto.randomUUID(),action:"add",day,drawing:{color:"#123456",size:5,points:[[99999,200]]}};
 assert.equal((await req("/api/wall",op)).status,400);
 assert.equal((await req("/api/wall",{...op,day:"2000-01-01"})).status,400);
});
test("cluster ingestion needs its own key and strips identifiers from the public data",async()=>{
 const snap={taken:Math.floor(Date.now()/1000), nodes:[{id:"node-12ab34cd",ready:true,cpuCapacity:4000,cpuUsed:null,memoryCapacity:5000000,memoryUsed:20000,pods:4,restarts:3,hostname:"private"}]};
 assert.equal((await req("/api/cluster",snap)).status,403);
 assert.equal((await req("/api/cluster",snap,"test-report")).status,403);
 assert.equal((await req("/api/cluster",snap,"test-cluster")).status,200);
 assert.equal((await req("/api/cluster",snap,"test-cluster")).status,200);
 const {samples}=await(await req("/api/cluster")).json();assert.equal(samples.length,1);assert.equal(samples[0].nodes[0].hostname,undefined);
 assert.equal((await req("/api/cluster/history?day="+day)).status,403);
 const history=await(await req("/api/cluster/history?day="+day,null,"test-report")).json();assert.equal(history.samples.length,1);
});
test("report retries update one UTC date and missing data stays explicit",async()=>{
 const report={day,sampleCount:0,expectedSlots:96,coveredSlots:0,missingSlots:96,unreadySamples:0,cpuPeak:null,memoryPeak:null};
 assert.equal((await req("/api/reports",report)).status,403);
 for(let i=0;i<2;i++)assert.equal((await req("/api/reports",report,"test-report")).status,200);
 assert.deepEqual((await(await req("/api/reports")).json()).reports,[report]);
});


test("public monitoring snapshots keep only supported Redis and Kubernetes readings",async()=>{
 const {cleanSnapshot}=await import("../server/api.mjs");
 const now=Math.floor(Date.now()/1000);
 const base={taken:now,nodes:[{id:"node-abcdef12",ready:true,cpuCapacity:2000,cpuUsed:160,memoryCapacity:100000,memoryUsed:null,pods:4,restarts:0,metricsTaken:now-10,privateHostname:"should-not-appear"}]};
 const cluster={apiReady:true,runningPods:4,pendingPods:0,failedPods:0,succeededPods:1,unknownPods:0,metricsTaken:now-10,kubernetesVersion:"1.37"};
 const cache={state:"ready",hits:3,misses:1,keys:3,usedBytes:30240,queued:1,host:"private-cache"};
 const result=cleanSnapshot({...base,cluster,cache});
 assert.equal(result.cache.hits,3);assert.equal(result.cluster.kubernetesVersion,"1.37");
 assert.ok(!JSON.stringify(result).includes("private"));
 assert.equal(cleanSnapshot({...base,cache:{...cache,hits:-1}}),null);
 assert.deepEqual(cleanSnapshot({...base,cache:{state:"unavailable",hits:0}}).cache,{state:"unavailable"});
 assert.ok(!("cache" in cleanSnapshot(base)));
});

test("wide brushes keep their colors when another painter reads the wall",async()=>{
 const base={key:crypto.randomUUID(),day,action:"add"};
 for(const brush of ["flat","angled"]){
  const drawing={brush,color:"#123456",palette:["#ba463a","#edc64c","#4b7fa5"],size:24,points:[[34,20],[60,55]]};
  const mark=crypto.randomUUID();
  assert.equal((await req("/api/wall",{...base,mark,drawing})).status,201);
  const board=await (await req("/api/wall?after=0")).json();
  assert.deepEqual(board.events.find(e=>e.mark===mark).drawing,drawing);
  for(const invalid of [{brush:"round"},{palette:["red","blue"]}]){
   assert.equal((await req("/api/wall",{...base,mark:crypto.randomUUID(),drawing:{...drawing,...invalid}})).status,400);
  }
 }
});
