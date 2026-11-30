const json = (value,status=200) => Response.json(value,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
const today = () => new Date().toISOString().slice(0,10);
const limit = (n,min,max) => Number.isInteger(n) && n>=min && n<=max;
const uuid = s => typeof s==="string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
async function digest(text) {
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), x=>x.toString(16).padStart(2,"0")).join("");
}
async function body(request) {
  if(!request.headers.get("content-type")?.startsWith("application/json")) throw Error("JSON expected");
  const reader=request.body?.getReader();
  if(!reader) throw Error("Missing body");
  const chunks=[];let length=0;
  while(true) {
    const {done,value}=await reader.read();if(done)break;
    length+=value.byteLength;
    if(length>24000){await reader.cancel();throw Error("Request too large")}
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks).text());
}
function drawing(input) {
  if(!input || !/^#[0-9a-f]{6}$/i.test(input.color) || !limit(input.size,1,36) || !Array.isArray(input.points) || input.points.length<1 || input.points.length>320) return null;
  if(!input.points.every(p=>Array.isArray(p)&&p.length===2&&limit(p[0],0,1000)&&limit(p[1],0,600))) return null;
  const stroke={color:input.color,size:input.size,points:input.points};
  if(input.brush!==undefined){
    if(!["round","flat","angled"].includes(input.brush))return null;
    stroke.brush=input.brush;
  }
  if(input.palette!==undefined){
    const palette=input.palette;
    if(!["flat","angled"].includes(stroke.brush)||!Array.isArray(palette)||palette.length<2||palette.length>6)return null;
    if(!palette.every(color=>typeof color==="string"&&/^#[0-9a-f]{6}$/i.test(color)))return null;
    stroke.palette=palette;
  }
  return stroke;
}
export function cleanSnapshot(raw) {
  if(!raw || !Array.isArray(raw.nodes) || raw.nodes.length<1 || raw.nodes.length>32 || !limit(raw.taken,1,4102444800)) return null;
  const nodes=[], ids=new Set();
  for(const item of raw.nodes){
    if(!item || !/^node-[a-f0-9]{8}$/.test(item.id) || ids.has(item.id) || typeof item.ready!=="boolean")return null;
    ids.add(item.id);
    const node={id:item.id,ready:item.ready};
    for(const key of ["cpuCapacity","memoryCapacity","cpuUsed","memoryUsed","pods","restarts"]){
      const val=item[key];
      if(val===null && ["cpuUsed","memoryUsed"].includes(key)){node[key]=null;continue}
      if(!Number.isSafeInteger(val)||val<0 || (key.endsWith("Capacity")&&val===0))return null;
      node[key]=val;
    }
    if(item.metricsTaken!==undefined){
      if(item.metricsTaken!==null&&!limit(item.metricsTaken,1,raw.taken+120))return null;
      node.metricsTaken=item.metricsTaken;
    }
    nodes.push(node);
  }
  const out={taken:raw.taken,nodes};
  if(raw.cache!=null){
    if(!["ready","unavailable"].includes(raw.cache.state))return null;
    out.cache={state:raw.cache.state};
    if(raw.cache.state==="ready")for(const field of ["hits","misses","keys","usedBytes","queued"]){
      if(!limit(raw.cache[field],0,Number.MAX_SAFE_INTEGER))return null;
      out.cache[field]=raw.cache[field];
    }
  }
  if(raw.cluster!=null){
    const c=raw.cluster;
    if(c.apiReady!==null&&typeof c.apiReady!=="boolean")return null;
    out.cluster={apiReady:c.apiReady};
    for(const field of ["runningPods","pendingPods","failedPods","succeededPods","unknownPods"]){
      if(!limit(c[field],0,1000000))return null;
      out.cluster[field]=c[field];
    }
    if(c.metricsTaken!=null&&!limit(c.metricsTaken,1,raw.taken+120))return null;
    out.cluster.metricsTaken=c.metricsTaken??null;
    out.cluster.kubernetesVersion=typeof c.kubernetesVersion==="string"&&/^\d{1,2}\.\d{1,3}$/.test(c.kubernetesVersion)?c.kubernetesVersion:null;
  }
  return out;
}
async function writeMark(request,env,day) {
  const val=await body(request);
  if(!val || !uuid(val.mark) || !uuid(val.key) || val.day!==day || !["add","undo"].includes(val.action))return json({error:"This canvas or stroke is invalid. Refresh to join today’s wall."},400);
  const origin=request.headers.get("origin");
  if(origin && new URL(request.url).origin!==origin)return json({error:"Open this wall to paint."},403);
  const owner=await digest(val.key), now=Math.floor(Date.now()/1000);
  const client=await digest(day+":"+(request.headers.get("cf-connecting-ip")||"local"));
  const db=env.DB;
  const old=await db.prepare("SELECT owner FROM marks WHERE day=? AND mark=? AND action=?").bind(day,val.mark,val.action).first();
  if(old) return old.owner===owner ? json({saved:true}) : json({error:"Stroke already exists."},409);
  const ink=val.action==="add"?drawing(val.drawing):null;
  if(val.action==="add"&&!ink)return json({error:"Invalid stroke."},400);
  if(val.action==="undo"){
    const mark=await db.prepare("SELECT owner FROM marks WHERE day=? AND mark=? AND action='add'").bind(day,val.mark).first();
    if(mark?.owner!==owner)return json({error:"Only the painter can undo this stroke."},403);
  }
  // Both limits are evaluated by the same SQLite write that appends the event.
  const result=await db.prepare(`INSERT OR IGNORE INTO marks(day,mark,action,drawing,owner,client,created)
    SELECT ?,?,?,?,?,?,? WHERE
    (SELECT count(*) FROM marks WHERE client=? AND created>?) < 60 AND
    (?='undo' OR (SELECT count(*) FROM marks WHERE day=? AND action='add') < 2400)`)
    .bind(day,val.mark,val.action,ink?JSON.stringify(ink):null,owner,client,now,client,now-60,val.action,day).run();
  if(!result.meta.changes) {
    const duplicate=await db.prepare("SELECT owner FROM marks WHERE day=? AND mark=? AND action=?").bind(day,val.mark,val.action).first();
    if(duplicate?.owner===owner)return json({saved:true});
    return json({error:"Canvas limit reached. Wait a minute or return for the next daily wall."},429);
  }
  if(Math.random()<0.02)await db.prepare("DELETE FROM marks WHERE day < ?").bind(new Date(Date.now()-7*86400000).toISOString().slice(0,10)).run();
  return json({saved:true},201);
}
export async function api(request,env) {
  const url=new URL(request.url), day=today();
  try {
    if(url.pathname==="/api/wall"&&request.method==="GET"){
      const after=Number(url.searchParams.get("after")||0);
      if(!Number.isSafeInteger(after)||after<0)return json({error:"Invalid cursor."},400);
      const rows=await env.DB.prepare("SELECT seq,mark,action,drawing FROM marks WHERE day=? AND seq>? ORDER BY seq LIMIT 120").bind(day,after).all();
      const events=rows.results.map(r=>({...r,drawing:r.drawing?JSON.parse(r.drawing):null}));
      return json({day,events,more:events.length===120});
    }
    if(url.pathname==="/api/wall"&&request.method==="POST")return await writeMark(request,env,day);
    if(url.pathname==="/api/cluster/history"&&request.method==="GET"){
      if(!env.REPORT_TOKEN || request.headers.get("Authorization")!=="Bearer "+env.REPORT_TOKEN)return json({error:"Report credentials required."},403);
      const date=url.searchParams.get("day")||"";
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return json({error:"Invalid date."},400);
      const start=Date.parse(date+"T00:00:00Z")/1000;
      if(!Number.isFinite(start))return json({error:"Invalid date."},400);
      const rows=await env.DB.prepare("SELECT snapshot FROM samples WHERE taken>=? AND taken<? ORDER BY taken").bind(start,start+86400).all();
      return json({samples:rows.results.map(r=>JSON.parse(r.snapshot))});
    }
    if(url.pathname==="/api/reports"&&request.method==="GET"){
      const rows=await env.DB.prepare("SELECT report FROM reports ORDER BY day DESC LIMIT 7").all();
      return json({reports:rows.results.map(r=>JSON.parse(r.report))});
    }
    if(url.pathname==="/api/reports"&&request.method==="POST"){
      if(!env.REPORT_TOKEN || request.headers.get("Authorization")!=="Bearer "+env.REPORT_TOKEN)return json({error:"Report credentials required."},403);
      const raw=await body(request);
      if(!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.day)||!limit(raw.sampleCount,0,100000)||!limit(raw.coveredSlots,0,96)||raw.missingSlots!==96-raw.coveredSlots||raw.expectedSlots!==96||!limit(raw.unreadySamples,0,raw.sampleCount))return json({error:"Invalid report."},400);
      const clean={day:raw.day,sampleCount:raw.sampleCount,expectedSlots:96,coveredSlots:raw.coveredSlots,missingSlots:raw.missingSlots,unreadySamples:raw.unreadySamples};
      for(const field of ["cpuPeak","memoryPeak"]){
        const p=raw[field];if(p!==null && (!p || !Number.isFinite(p.percent)||p.percent<0||!limit(p.at,1,4102444800)))return json({error:"Invalid peak."},400);
        clean[field]=p && {percent:p.percent,at:p.at};
      }
      await env.DB.prepare("INSERT INTO reports(day,report) VALUES(?,?) ON CONFLICT(day) DO UPDATE SET report=excluded.report").bind(clean.day,JSON.stringify(clean)).run();
      return json({saved:true});
    }
    if(url.pathname==="/api/cluster"&&request.method==="GET"){
      const rows=await env.DB.prepare("SELECT snapshot FROM samples ORDER BY taken DESC LIMIT 96").all();
      return json({samples:rows.results.map(r=>JSON.parse(r.snapshot)).reverse()});
    }
    if(url.pathname==="/api/cluster"&&request.method==="POST"){
      if(!env.CLUSTER_TOKEN || request.headers.get("Authorization")!=="Bearer "+env.CLUSTER_TOKEN)return json({error:"Collector credentials required."},403);
      const snap=cleanSnapshot(await body(request)), now=Math.floor(Date.now()/1000);
      if(!snap || snap.taken>now+120 || snap.taken<now-86400)return json({error:"Invalid or expired sample."},400);
      await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO samples(taken,snapshot) VALUES(?,?)").bind(snap.taken,JSON.stringify(snap)),
        env.DB.prepare("DELETE FROM samples WHERE taken < ?").bind(now-8*86400)
      ]);
      return json({saved:true});
    }
    return json({error:"Unknown route."},404);
  }catch(e){
    if(e instanceof SyntaxError || ["JSON expected","Missing body","Request too large"].includes(e.message))return json({error:"Invalid request body."},400);
    return json({error:"The data service is temporarily unavailable."},503);
  }
}

