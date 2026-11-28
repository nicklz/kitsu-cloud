// Node 24 standard library. Kubernetes names, UIDs, addresses and credentials never enter a snapshot.
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import https from "node:https";
import net from "node:net";
import {pathToFileURL} from "node:url";

const sec = () => Math.floor(Date.now()/1000);
const sha = value => createHash("sha256").update(value).digest("hex");
const SIX_HOURS = 21600;
const PREFIX = "studio:collector:";
const PENDING = PREFIX+"pending", RECENT = PREFIX+"recent", SAMPLE = PREFIX+"sample:";

export function quantity(value, scale=1) {
  const text=String(value);
  const match=/^\+?(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?([A-Za-z]*)$/.exec(text);
  const decimals={"":0,n:-9,u:-6,m:-3,k:3,K:3,M:6,G:9,T:12,P:15,E:18};
  const binary={Ki:10,Mi:20,Gi:30,Ti:40,Pi:50,Ei:60};
  if(!match || text.length>64 || !Number.isSafeInteger(scale) || scale<1) throw Error("Unsupported resource quantity");
  const [,digits,exponent,suffix]=match;
  if(!Object.hasOwn(decimals,suffix)&&!Object.hasOwn(binary,suffix))throw Error("Unsupported resource quantity");
  const shift=Number(exponent||0)+(decimals[suffix]||0)-(digits.split(".")[1]?.length||0);
  let units=BigInt(digits.replace(".",""))*BigInt(scale)*(1n<<BigInt(binary[suffix]||0));
  if(units===0n || shift < -100)return 0;
  if(shift>32)throw Error("Resource quantity out of range");
  if(shift<0)units/=10n**BigInt(-shift);
  else units*=10n**BigInt(shift);
  if(units>BigInt(Number.MAX_SAFE_INTEGER))throw Error("Resource quantity out of range");
  return Number(units);
}
function freshGauge(m,taken) {
  const observed=Math.floor(Date.parse(m?.timestamp)/1000);
  if(!Number.isSafeInteger(observed) || observed>taken+30 || taken-observed>300) return {};
  const result={};
  for(const [key,field,scale] of [["cpu","cpuUsed",1000],["memory","memoryUsed",1]]){
    if(m.usage?.[key]!=null){
      try {result[field]=quantity(m.usage[key],scale);}catch{/* Malformed usage is unavailable. */}
    }
  }
  if(Object.keys(result).length) result.metricsTaken=observed;
  return result;
}
export function buildSnapshot(nodeItems,podItems,gauges,observations,taken=sec()) {
  if(nodeItems.length<1 || nodeItems.length>32) throw Error("Cluster outside supported node count");
  const metrics=new Map(gauges.map(n=>[n.metadata?.name,n])), byName=new Map();
  const cluster={apiReady:observations.apiReady,kubernetesVersion:observations.kubernetesVersion,
    runningPods:0,pendingPods:0,failedPods:0,succeededPods:0,unknownPods:0,metricsTaken:null};
  const hashed=new Set();
  for(const n of nodeItems){
    const {name,uid}=n.metadata||{}, capacities=n.status?.capacity;
    if(!uid||!name||!capacities) throw Error("Incomplete Kubernetes node");
    const id="node-"+sha(uid).slice(0,8);
    if(hashed.has(id)||byName.has(name)) throw Error("Duplicate node identity");
    hashed.add(id);
    const item={id,ready:n.status.conditions?.some(c=>c.type==="Ready" && c.status==="True")===true,
      cpuCapacity:quantity(capacities.cpu,1000),memoryCapacity:quantity(capacities.memory),
      cpuUsed:null,memoryUsed:null,metricsTaken:null,pods:0,restarts:0,...freshGauge(metrics.get(name),taken)};
    if(!item.cpuCapacity||!item.memoryCapacity) throw Error("Empty node capacity");
    if(item.metricsTaken!==null) cluster.metricsTaken=Math.min(cluster.metricsTaken??Infinity,item.metricsTaken);
    byName.set(name,item);
  }
  const phases={Running:"runningPods",Pending:"pendingPods",Failed:"failedPods",Succeeded:"succeededPods"};
  for(const p of podItems){
    const st=p.status||{},phase=st.phase;
    cluster[Object.hasOwn(phases,phase)?phases[phase]:"unknownPods"]++;
    const node=byName.get(p.spec?.nodeName);
    if(!node || phase==="Failed" || phase==="Succeeded") continue;
    node.pods++;
    for(const field of ["containerStatuses","initContainerStatuses","ephemeralContainerStatuses"])
      for(const c of st[field]||[]) if(Number.isSafeInteger(c.restartCount) && c.restartCount>=0) node.restarts+=c.restartCount;
  }
  return {taken,nodes:[...byName.values()].sort((a,b)=>a.id.localeCompare(b.id)),cluster};
}
const ACCOUNT="/var/run/secrets/kubernetes.io/serviceaccount";
export async function kubernetesClient() {
  const [ca,token]=await Promise.all([readFile(ACCOUNT+"/ca.crt"),readFile(ACCOUNT+"/token","utf8")]);
  return path=>new Promise((resolve,reject)=>{
    const req=https.request(new URL(path,"https://kubernetes.default.svc"),{
      ca,headers:{Authorization:"Bearer "+token.trim(),Accept:"application/json, text/plain"},
      signal:AbortSignal.timeout(10000)
    },res=>{
      const chunks=[];let bytes=0;
      res.on("data",chunk=>{
        bytes+=chunk.length;
        if(bytes>8*1024*1024) req.destroy(Error("Kubernetes page exceeds size budget"));
        else chunks.push(chunk);
      });
      res.on("error",reject);
      res.on("end",()=>resolve({status:res.statusCode,text:Buffer.concat(chunks).toString("utf8")}));
    });
    req.on("error",reject);
    req.end();
  });
}
export async function listResources(read,path,max,project=item=>item) {
  // Kubernetes pagination keeps items in one consistent snapshot. Restart once after an expired cursor.
  for(let retry=0;retry<2;retry++){
    let continuation="",pageCount=0;
    const all=[];
    do {
      if(++pageCount>100) throw Error("Kubernetes pagination limit exceeded");
      const q=new URLSearchParams({limit:"100"});
      if(continuation) q.set("continue",continuation);
      const r=await read(path+"?"+q);
      if(r.status===410 && continuation && !retry) break;
      if(r.status!==200) throw Error("Resource list returned HTTP "+r.status);
      const page=JSON.parse(r.text);
      if(!Array.isArray(page.items)) throw Error("Invalid Kubernetes resource list");
      for(const item of page.items)all.push(project(item));
      if(all.length>max) throw Error("Cluster outside supported resource count");
      continuation=page.metadata?.continue || "";
      if(!continuation) return all;
    }while(continuation);
  }
  throw Error("Kubernetes pagination expired");
}
async function versionInfo(read,cache) {
  const key=PREFIX+"api-version";
  let warm=null;
  try {warm=await cache?.cmd("GET",key);} catch {/* Discovery still works if Redis is down. */}
  if(typeof warm==="string" && /^\d{1,3}\.\d{1,3}$/.test(warm)) return warm;
  try {
    const r=await read("/version");
    if(r.status!==200) return null;
    const v=JSON.parse(r.text),m=/^(\d{1,3})\+?$/.exec(v.minor);
    if(!/^\d{1,3}$/.test(v.major)||!m) return null;
    const ver=v.major+"."+m[1];
    try {await cache?.cmd("SET",key,ver,"EX",3600);}catch{/* Cache is optional. */}
    return ver;
  }catch{return null;}
}
async function readiness(read) {
  try {
    const r=await read("/readyz");
    if(r.status===200 && r.text.trim()==="ok") return true;
    if(r.status>=500 && r.status<600) return false;
  }catch{/* No observed health result. */}
  return null;
}
function compactPod(p) {
  const status={phase:p.status?.phase};
  for(const key of ["containerStatuses","initContainerStatuses","ephemeralContainerStatuses"])
    if(p.status?.[key])status[key]=p.status[key].map(({restartCount})=>({restartCount}));
  return {spec:{nodeName:p.spec?.nodeName},status};
}
export async function observe(read,cache,clock=sec) {
  const [nodes,pods,gauges,apiReady,kubernetesVersion]=await Promise.all([
    listResources(read,"/api/v1/nodes",32),listResources(read,"/api/v1/pods",5000,compactPod),
    listResources(read,"/apis/metrics.k8s.io/v1beta1/nodes",32).catch(()=>[]),
    readiness(read),versionInfo(read,cache)
  ]);
  return buildSnapshot(nodes,pods,gauges,{apiReady,kubernetesVersion},clock());
}

export function frameCommand(args) {
  const chunks=[Buffer.from("*"+args.length+"\r\n")];
  for(const a of args) {
    const b=Buffer.from(String(a));
    chunks.push(Buffer.from("$"+b.length+"\r\n"),b,Buffer.from("\r\n"));
  }
  return Buffer.concat(chunks);
}
// Only RESP2 types emitted by the commands below. Offsets count bytes, including UTF-8 payloads.
export function readReply(buf,start=0,depth=0) {
  if(depth>8) throw Error("Redis reply nesting limit");
  const end=buf.indexOf("\r\n",start);
  if(end<0) return null;
  const type=String.fromCharCode(buf[start]),head=buf.toString("utf8",start+1,end),base=end+2;
  if(type==="+")return {value:head,next:base};
  if(type==="-")throw Error("Redis rejected a command");
  if(!/^-?\d+$/.test(head))throw Error("Invalid Redis reply");
  const count=Number(head);
  if(!Number.isSafeInteger(count))throw Error("Redis integer exceeds range");
  if(type===":") return {value:count,next:base};
  if(type!=="$"&&type!=="*")throw Error("Unknown Redis reply");
  if(count===-1)return {value:null,next:base};
  if(count<0||count>(type==="*"?1024:1024*1024))throw Error("Redis reply exceeds size budget");
  if(type==="$"){
    if(base+count+2>buf.length)return null;
    if(buf[base+count]!==13||buf[base+count+1]!==10)throw Error("Invalid Redis bulk reply");
    return {value:buf.toString("utf8",base,base+count),next:base+count+2};
  }
  const value=[];let next=base;
  for(let i=0;i<count;i++){const item=readReply(buf,next,depth+1);if(!item)return null;value.push(item.value);next=item.next;}
  return {value,next};
}
export async function connectRedis({host,port=6379,password,timeout=2200}) {
  const socket=net.createConnection({host,port});
  let pending=null,buffer=Buffer.alloc(0),closed=false;
  function abort(){
    closed=true;
    if(pending){clearTimeout(pending.timer);pending.reject(Error("Cache connection unavailable"));pending=null;}
    socket.destroy();
  }
  socket.on("error",abort);socket.on("close",abort);
  socket.on("data",chunk=>{
    if(!pending || buffer.length+chunk.length>1024*1024){abort();return;}
    buffer=Buffer.concat([buffer,chunk]);
    try {
      const result=readReply(buffer);
      if(!result)return;
      if(result.next!==buffer.length)throw Error("Unexpected Redis reply");
      const done=pending;pending=null;buffer=Buffer.alloc(0);
      clearTimeout(done.timer);done.resolve(result.value);
    }catch{abort();}
  });
  const client={
    cmd(...args){
      if(closed||pending)return Promise.reject(Error("Cache connection unavailable"));
      return new Promise((resolve,reject)=>{
        pending={resolve,reject,timer:setTimeout(abort,timeout)};
        socket.write(frameCommand(args));
      });
    },
    close:abort
  };
  try {
    // Node buffers this command until TCP connects, so the same deadline covers DNS, connect, and AUTH.
    if(await client.cmd("AUTH",password)!=="OK")throw Error("Redis authentication failed");
    return client;
  }catch(e){client.close();throw e;}
}

const stageLua = `
local data = redis.call('GET',KEYS[3])
if not data then
  data = ARGV[2]
  redis.call('SET',KEYS[3],data,'EX',86400)
end
redis.call('ZADD',KEYS[1],ARGV[1],ARGV[1])
redis.call('ZADD',KEYS[2],ARGV[1],ARGV[1])
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',tonumber(ARGV[3])-86400)
redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf',tonumber(ARGV[3])-21600)
redis.call('ZREMRANGEBYRANK',KEYS[2],0,-25)
for _,old in ipairs(redis.call('ZRANGE',KEYS[1],0,-97)) do
  redis.call('DEL',ARGV[4]..old)
  redis.call('ZREM',KEYS[2],old)
end
redis.call('ZREMRANGEBYRANK',KEYS[1],0,-97)
redis.call('EXPIRE',KEYS[1],86400)
redis.call('EXPIRE',KEYS[2],21600)
if #KEYS==4 then redis.call('SET',KEYS[4],ARGV[1],'EX',21600) end
return data`;
export class SnapshotCache {
  constructor(client){this.client=client;}
  jobKey(job){return PREFIX+"job:"+sha(job);}
  async previous(job){
    if(!job)return null;
    const t=await this.client.cmd("GET",this.jobKey(job));
    return t?this.read(t):null;
  }
  async read(t){
    if(!/^\d{1,10}$/.test(String(t)))return null;
    const json=await this.client.cmd("GET",SAMPLE+t);
    if(!json)return null;
    const data=JSON.parse(json);
    return data.taken===Number(t)&&Array.isArray(data.nodes)?data:null;
  }
  async stage(snapshot,job,now){
    const keys=[RECENT,PENDING,SAMPLE+snapshot.taken];
    if(job)keys.push(this.jobKey(job));
    const raw=await this.client.cmd("EVAL",stageLua,keys.length,...keys,snapshot.taken,JSON.stringify(snapshot),now,SAMPLE);
    return JSON.parse(raw);
  }
  async stats(now){
    const c=this.client;
    const info=await c.cmd("INFO","stats","memory"), values=new Map();
    for(const line of info.split("\r\n")){
      const m=/^(keyspace_hits|keyspace_misses|used_memory):(\d+)$/.exec(line);
      if(m)values.set(m[1],Number(m[2]));
    }
    await c.cmd("ZREMRANGEBYSCORE",PENDING,"-inf",now-SIX_HOURS);
    const summary={state:"ready",hits:values.get("keyspace_hits"),misses:values.get("keyspace_misses"),
      usedBytes:values.get("used_memory"),keys:await c.cmd("DBSIZE"),queued:await c.cmd("ZCARD",PENDING)};
    if(!Object.entries(summary).filter(([k])=>k!=="state").every(([,v])=>Number.isSafeInteger(v)&&v>=0))throw Error("Incomplete Redis counters");
    return summary;
  }
  async queued(now){return this.client.cmd("ZRANGEBYSCORE",PENDING,"("+String(now-SIX_HOURS),now,"LIMIT",0,4);}
  async ack(t){await this.client.cmd("ZREM",PENDING,t);}
}
export function makePublisher(origin,token) {
  const url=new URL(origin);
  if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||!token)throw Error("Invalid studio publisher configuration");
  url.pathname=url.pathname.replace(/\/$/,"")+"/api/cluster";
  return async snap=>{
    const res=await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify(snap),redirect:"error",signal:AbortSignal.timeout(8000)});
    await res.body?.cancel();
    return res.status;
  };
}
async function send(publish,snapshot){try{return await publish(snapshot);}catch{return 0;}}
const accepted=status=>status>=200&&status<300;
const invalid=status=>[400,413,422].includes(status);
export async function sampleCycle({cache,collect,publish,job="",clock=sec}){
  let snap=null;
  try {snap=await cache?.previous(job);}catch{cache=null;}
  if(snap && (snap.taken>clock()+30 || clock()-snap.taken>=SIX_HOURS))snap=null;
  if(!snap){
    snap=await collect(cache?.client);
    try {
      if(cache){snap.cache=await cache.stats(clock());snap=await cache.stage(snap,job,clock());}
      else snap.cache={state:"unavailable"};
    }catch{cache=null;snap.cache={state:"unavailable"};}
  }
  const status=await send(publish,snap);
  if(accepted(status)||invalid(status)){
    try{await cache?.ack(snap.taken);}catch{cache=null;}
  }
  if(!accepted(status))throw Error("Studio sample upload failed (HTTP "+(status||"unavailable")+")");
  let replayed=0;
  try {
    if(cache)for(const t of await cache.queued(clock())){
      const old=await cache.read(t);
      if(!old||old.taken<=clock()-SIX_HOURS){await cache.ack(t);continue;}
      const result=await send(publish,old);
      if(accepted(result)||invalid(result))await cache.ack(old.taken);
      if(accepted(result))replayed++;
      else if(!invalid(result))break;
    }
  }catch{/* New reading is delivered. An unacknowledged item can be retried by the next sampler. */}
  return {taken:snap.taken,nodes:snap.nodes.length,replayed};
}
async function runCollector(){
  const read=await kubernetesClient(),publish=makePublisher(process.env.STUDIO_URL,process.env.CLUSTER_TOKEN);
  let client;
  try{
    try{
      const password=(await readFile(process.env.REDIS_PASSWORD_FILE||"/run/cache-auth/password","utf8")).trim();
      client=await connectRedis({host:process.env.REDIS_HOST||"studio-redis",password});
    }catch{/* Continue with live collection and direct publishing. */}
    const result=await sampleCycle({cache:client?new SnapshotCache(client):null,collect:c=>observe(read,c),publish,job:process.env.COLLECTOR_JOB_UID});
    console.log("Published cluster sample",JSON.stringify(result));
  }finally{client?.close();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  runCollector().catch(e=>{console.error("Collector failed:",e.message);process.exitCode=1;});
