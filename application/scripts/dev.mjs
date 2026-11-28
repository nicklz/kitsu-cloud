import {createServer} from "node:http";
import os from "node:os";
import {localOwner} from "./local-owner.mjs";
import path from "node:path";
import {database} from "./sqlite.mjs";
import "./build.mjs";
const {default:worker,seedCalendar,calendarSql}=await import("../../dist/server/index.js");
const db=database(process.env.STUDIO_DB||path.join(os.tmpdir(),"liz-open-studio.sqlite"));
await seedCalendar(calendarSql(db));
const arg=(name)=>{const index=process.argv.indexOf(name);return index<0?null:process.argv[index+1]};
const localAdmin=localOwner();
console.log("For the private editor and organizer, use make local-key in this checkout.");
const port=Number(arg("--port")||process.env.PORT||5173);
createServer(async(req,res)=>{
  try{
    const init={method:req.method,headers:{...req.headers,"cf-connecting-ip":req.socket.remoteAddress||"local"}};
    if(!["GET","HEAD"].includes(req.method)){init.body=req;init.duplex="half"}
    const r=await worker.fetch(new Request("http://"+req.headers.host+req.url,init),{DB:db,CLUSTER_TOKEN:process.env.CLUSTER_TOKEN,REPORT_TOKEN:process.env.REPORT_TOKEN,CALENDAR_ADMIN_TOKEN:localAdmin,CALENDAR_JOB_TOKEN:process.env.CALENDAR_JOB_TOKEN,PUBLIC_URL:"http://localhost:"+port,STRIPE_PUBLIC_ORIGIN:process.env.STRIPE_PUBLIC_ORIGIN,STRIPE_SECRET_KEY:process.env.STRIPE_SECRET_KEY,STRIPE_WEBHOOK_SECRET:process.env.STRIPE_WEBHOOK_SECRET,CALENDAR_MAIL_ENABLED:process.env.CALENDAR_MAIL_ENABLED});
    res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));
  }catch{res.writeHead(500);res.end("Request failed")}
}).listen(port,arg("--host")||"0.0.0.0");

