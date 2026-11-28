import {strict as assert} from "node:assert";
import {test} from "node:test";
import net from "node:net";
import {once} from "node:events";
import {spawn,spawnSync} from "node:child_process";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {quantity,buildSnapshot,listResources,observe,frameCommand,readReply,connectRedis,SnapshotCache,sampleCycle} from "../collector/collector.mjs";

const at=1800000000;
const node={metadata:{name:"private-node",uid:"private-uid"},status:{capacity:{cpu:"2",memory:"4Gi"},conditions:[{type:"Ready",status:"True"}]}};
const pod=(phase,restarts=1,pinned=true)=>({spec:{nodeName:pinned?"private-node":undefined},status:{phase,containerStatuses:[{restartCount:restarts}]}});
const usage=(delay=10)=>({metadata:{name:"private-node"},timestamp:new Date((at-delay)*1000).toISOString(),usage:{cpu:"53000000n",memory:"240Mi"}});
const result=items=>({status:200,text:JSON.stringify({items})});

test("quantities retain precision, scale and safe bounds",()=>{
  assert.equal(quantity("1001m",1000),1001);assert.equal(quantity("1.37Gi"),1471026298);
  assert.equal(quantity("1500u",1000),1);assert.equal(quantity("2e3"),2000);
  assert.equal(quantity(".125",1000),125);assert.equal(quantity("1E-3",1000),1);
  assert.throws(()=>quantity("8Ei"));assert.throws(()=>quantity("3dogs"));
});
test("node/pod phases, actual gauge timestamps, unknown metrics and privacy",()=>{
  const rows=[pod("Running",3),pod("Pending",0,false),pod("Failed",99),pod("Succeeded",5),pod("Unknown",0)];
  rows[0].status.initContainerStatuses=[{restartCount:2}];rows[0].status.ephemeralContainerStatuses=[{restartCount:1}];
  const snap=buildSnapshot([node],rows,[usage()],{apiReady:true,kubernetesVersion:"1.34"},at);
  assert.deepEqual(snap.cluster,{apiReady:true,kubernetesVersion:"1.34",runningPods:1,pendingPods:1,failedPods:1,succeededPods:1,unknownPods:1,metricsTaken:at-10});
  const n=snap.nodes[0];assert.match(n.id,/^node-[a-f0-9]{8}$/);
  assert.equal(n.ready,true);assert.equal(n.pods,2);assert.equal(n.restarts,6);assert.equal(n.cpuUsed,53);assert.equal(n.memoryUsed,240*1024**2);
  assert.equal(n.cpuCapacity,2000);assert.equal(n.memoryCapacity,4*1024**3);
  assert.doesNotMatch(JSON.stringify(snap),/private|token/);
  for(const g of [[],[usage(400)],[usage(-60)],[{...usage(),timestamp:null}]]){
    const empty=buildSnapshot([node],[],g,{apiReady:null,kubernetesVersion:null},at);
    assert.equal(empty.nodes[0].cpuUsed,null);assert.equal(empty.nodes[0].metricsTaken,null);assert.equal(empty.cluster.metricsTaken,null);
  }
});
test("Kubernetes continuation restarts once and never publishes truncated required lists",async()=>{
  let calls=0;
  const read=async path=>{
    calls++;
    if(calls===2){assert.match(path,/continue=next/);return {status:410,text:"expired"};}
    if(calls===4)return result([4]);
    return {status:200,text:JSON.stringify({items:[calls],metadata:{continue:"next"}})};
  };
  assert.deepEqual(await listResources(read,"/api/v1/pods",5),[3,4]);
  await assert.rejects(listResources(async()=>result([1,2]),"/pods",1),/resource count/);
  await assert.rejects(listResources(async()=>({status:403}),"/pods",10),/403/);
});
test("discovery uses Redis across jobs and optional checks never replace missing usage with zero",async()=>{
  const warm=new Map();let versions=0,health=500;
  const cache={async cmd(action,key,val,flag,ttl){if(action==="GET")return warm.get(key);assert.equal(ttl,3600);warm.set(key,val);}};
  const read=async path=>{
    if(path==="/readyz")return {status:health,text:health===200?"ok":"unknown"};
    if(path==="/version"){versions++;return {status:200,text:'{"major":"1","minor":"34+"}'};}
    if(path.startsWith("/api/v1/nodes"))return result([node]);
    if(path.startsWith("/api/v1/pods"))return result([pod("Running")]);
    return {status:503};
  };
  let snap=await observe(read,cache,()=>at);
  assert.equal(snap.cluster.apiReady,false);assert.equal(snap.cluster.kubernetesVersion,"1.34");
  health=403;snap=await observe(read,cache,()=>at+20);assert.equal(snap.cluster.apiReady,null);
  assert.equal(snap.nodes[0].memoryUsed,null);assert.equal(versions,1);
});
test("RESP encoding is byte-based and tolerates fragmented nested and null replies",()=>{
  assert.equal(frameCommand(["SET","k","café"]).toString(),"*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$5\r\ncafé\r\n");
  const reply=Buffer.from("*3\r\n:5\r\n$5\r\ncafé\r\n$-1\r\n");
  for(let n=0;n<reply.length;n++)assert.equal(readReply(reply.subarray(0,n)),null);
  assert.deepEqual(readReply(reply),{value:[5,"café",null],next:reply.length});
  assert.throws(()=>readReply(Buffer.from("-ERR secret should never be logged\r\n")),/^Error: Redis rejected a command$/);
});
test("TCP transport AUTHs, reads chunked responses, closes on timeout",async t=>{
  const server=net.createServer(s=>{
    s.on("data",buf=>{
      const req=readReply(buf).value;
      if(req[0]==="AUTH"){assert.equal(req[1],"local-only");s.write("+OK\r\n");}
      if(req[0]==="GET"){s.write("$5\r\nc");setImmediate(()=>s.write("afé\r\n"));}
    });
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const client=await connectRedis({host:"127.0.0.1",port:server.address().port,password:"local-only",timeout:120});
  t.after(()=>client.close());
  assert.equal(await client.cmd("GET","key"),"café");
  await assert.rejects(client.cmd("NO_REPLY"),/unavailable/);
});
const sample=taken=>({taken,nodes:[{id:"node-12345678"}]});
class CacheFixture {
  rows=new Map(); jobs=new Map(); pending=new Set();
  read(t){return this.rows.get(+t);}
  previous(job){return this.read(this.jobs.get(job));}
  stats(){return {state:"ready",hits:4,misses:2,usedBytes:2048,keys:this.rows.size,queued:this.pending.size};}
  stage(s,j){this.rows.set(s.taken,structuredClone(s));this.jobs.set(j,s.taken);this.pending.add(s.taken);return structuredClone(s);}
  queued(now){return [...this.pending].filter(k=>k>now-21600).sort().slice(0,4);}
  ack(t){this.pending.delete(+t);}
}
test("a failed upload retains its original reading; retry is deduplicated by Kubernetes Job UID",async()=>{
  const cache=new CacheFixture(),calls=[];let now=at,fresh=0,fail=true;
  const run=job=>sampleCycle({cache,job,clock:()=>now,collect:async()=>{fresh++;return sample(now);},
    publish:async s=>{calls.push(structuredClone(s));return fail?503:201;}});
  await assert.rejects(run("job1"),/503/);
  now+=60;fail=false;await run("job1");
  assert.equal(fresh,1);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[1].taken,at);assert.equal(cache.pending.size,0);
  now+=900;fail=true;await assert.rejects(run("job2"));
  now+=900;fail=false;const done=await run("job3");
  assert.equal(done.replayed,1);assert.equal(calls.at(-1).taken,at+960);
  assert.equal(calls.at(-2).taken,now);assert.equal(cache.pending.size,0);
});
test("when Redis is unavailable the fresh sample still uploads and contains no pretend cache counters",async()=>{
  const cache={previous(){throw Error("down");}},sent=[];
  const done=await sampleCycle({cache,clock:()=>at,job:"test",collect:async()=>sample(at),publish:async s=>{sent.push(s);return 200;}});
  assert.equal(done.replayed,0);assert.deepEqual(sent[0].cache,{state:"unavailable"});
});
test("cache summary comes from INFO, DBSIZE and ZCARD; missing counters fail closed",async()=>{
  const replies={INFO:"keyspace_hits:12\r\nkeyspace_misses:4\r\nused_memory:14100\r\n",DBSIZE:6,ZCARD:2,ZREMRANGEBYSCORE:0};
  const c=new SnapshotCache({cmd:async k=>replies[k]});
  assert.deepEqual(await c.stats(at),{state:"ready",hits:12,misses:4,usedBytes:14100,keys:6,queued:2});
  replies.INFO="used_memory:1\r\n";await assert.rejects(c.stats(at),/Incomplete/);
});
test("manifests agree with bootstrap and restrict Redis to labeled sampler pods",async()=>{
  const [cache,kube]=await Promise.all(["cache","kubernetes"].map(n=>readFile(new URL("../../infra/kubernetes/"+n+".yaml",import.meta.url),"utf8")));
  assert.match(cache,/type: ClusterIP/);assert.doesNotMatch(cache,/LoadBalancer|NodePort|hostPort/);
  assert.match(cache,/kind: NetworkPolicy[\s\S]+from:[\s\S]+app\.kubernetes\.io\/name: studio-sampler/);
  for(const text of [cache,kube])assert.match(text,/secretName: studio-cache-auth/);
  assert.match(kube,/studio-node-collector[\s\S]*collector\.mjs/);
  assert.match(kube,/name: studio-sampler/);
});

const hasRedis=spawnSync("redis-server",["--version"],{encoding:"utf8"}).status===0;
test("Redis executable integration: authenticates, deduplicates, bounds and expires the actual cache", {skip:!hasRedis},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"studio-redis-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const alloc=net.createServer();await new Promise(r=>alloc.listen(0,"127.0.0.1",r));
  const port=alloc.address().port;await new Promise(r=>alloc.close(r));
  const proc=spawn("redis-server",["--bind","127.0.0.1","--port",String(port),"--save","","--appendonly","no","--dir",dir,"--requirepass","fixture-local"],{stdio:"ignore"});
  t.after(async()=>{if(proc.exitCode===null && proc.signalCode===null){const exit=once(proc,"exit");proc.kill();await exit;}});
  let client;
  for(let i=0;i<30&&!client;i++)try{client=await connectRedis({host:"127.0.0.1",port,password:"fixture-local",timeout:300});}catch{await delay(35);}
  assert.ok(client);t.after(()=>client.close());const cache=new SnapshotCache(client);
  for(let i=0;i<101;i++)await cache.stage(sample(at+i),"job-"+i,at+i);
  assert.equal((await cache.previous("job-100")).taken,at+100);
  const first=await cache.stage({...sample(at+100),changed:true},"job-100",at+100);
  assert.equal(first.changed,undefined);
  assert.equal(await client.cmd("ZCARD","studio:collector:recent"),96);
  assert.equal((await cache.stats(at+100)).queued,24);
  assert.equal((await cache.queued(at+100)).length,4);assert.equal(await cache.read(at),null);
  assert.ok(await client.cmd("TTL","studio:collector:sample:"+(at+100))>0);
  assert.deepEqual(await cache.queued(at+23000),[]);
});
