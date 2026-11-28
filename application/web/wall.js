import {colors} from "/shared.js";
const $=id=>document.getElementById(id);
const names=["Vermilion","Apricot","Leaf","Iris","Ochre","Charcoal"];
const pigments=[[218,69,50],[239,193,70],[62,106,157]];
const pigmentNames=["Coral","Ochre","Cobalt"];
const currentDay=()=>new Date().toISOString().slice(0,10);
function mix(parts){
 const sum=parts.reduce((a,b)=>a+b,0);
 if(!sum)return "#fffdf5";
 return "#"+[0,1,2].map(i=>Math.round(255*Math.exp(parts.reduce((a,w,j)=>a+w*Math.log(pigments[j][i]/255),0)/sum)).toString(16).padStart(2,"0")).join("");
}
function rgb(hex){return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16))}
function pencil(ctx,d){
 ctx.lineWidth=d.size;ctx.lineJoin="round";ctx.lineCap="round";ctx.strokeStyle=d.color;ctx.fillStyle=d.color;
 const [x,y]=d.points[0];ctx.beginPath();
 if(d.points.length===1){ctx.arc(x,y,d.size/2,0,Math.PI*2);ctx.fill();return}
 ctx.moveTo(x,y);for(const [a,b] of d.points.slice(1))ctx.lineTo(a,b);ctx.stroke();
}
function memory(key,fallback){try{return localStorage.getItem(key)||fallback}catch{return fallback}}
function save(key,value){try{localStorage.setItem(key,value)}catch{}}
export function wall(host){
 host.innerHTML=`<div class="tabs"><button id="canvasTab" aria-pressed="true">Shared wall</button><button id="mixTab" aria-pressed="false">Color challenge</button></div>
 <section id="canvasPanel"><div class="board-layout"><div class="board-frame"><canvas class="board-surface" id="board" width="1000" height="600" tabindex="0" aria-label="Shared drawing canvas. Draw with a pointer, or use arrow keys and press Space to place a dot."></canvas><div class="board-info"><span id="stamp"></span><span id="count">Loading wall…</span></div></div><aside class="panel tool-rail"><div><strong>Brush color</strong><div id="swatches" class="swatches"></div></div><label><span class="control-label">Brush size · <output id="weight">8</output></span><input id="width" type="range" min="2" max="32" value="8"></label><div><button class="small" id="undo" disabled>Undo my stroke</button><button class="small" id="download">Save canvas PNG</button></div><p class="helper">A fresh wall opens each day at midnight UTC.</p></aside></div><p id="sync" class="status" role="status">Connecting to the shared wall…</p><button class="small" hidden id="retry">Retry saving</button></section>
 <section class="panel challenge" id="challenge" hidden><h2>Mix today’s color</h2><p class="helper">Adjust three digital pigments to match the target. Use your mix on the shared wall.</p><div class="color-pair"><div>Target<div class="paint-chip" id="target"></div></div><div>Your mix<div class="paint-chip" id="mixture"></div></div></div><div id="sliders"></div><div class="actions"><button id="score" class="btn">Check my mix</button><button class="secondary" id="use">Paint with this color</button></div><p class="status" id="result" role="status"></p></section>`;
 const canvas=$("board"),ctx=canvas.getContext("2d");
 let day=currentDay(),cursor=0,ready=false,reading=false,writing=false,current=null,pointer=null,ink=colors[0],thickness=8,failedRetry=false,notice="";
 let key=memory("studio-owner","");if(!key){key=crypto.randomUUID();save("studio-owner",key)}
 const marks=new Map(),pending=[],keyboard={x:500,y:300};let keyboardActive=false;
 let myMarks=[];try{myMarks=JSON.parse(memory("studio-marks-"+day,"[]"))}catch{}
 if(!Array.isArray(myMarks))myMarks=[];
 function status(msg){$("sync").textContent=msg}
 function remember(){save("studio-marks-"+day,JSON.stringify(myMarks.slice(-2400)))}
 function setColor(color){ink=color;document.querySelectorAll(".swatch").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.color===color)))}
 function swatch(color,label){const b=document.createElement("button");b.className="swatch";b.style.setProperty("--swatch",color);b.dataset.color=color;b.title=label;b.setAttribute("aria-label",label);b.onclick=()=>setColor(color);$("swatches").append(b)}
 colors.forEach((c,i)=>swatch(c,names[i]));setColor(ink);
 function render(showCursor=true){
  ctx.fillStyle="#fffdf5";ctx.fillRect(0,0,1000,600);
  const visible=new Map(marks);for(const op of pending){if(op.action==="add")visible.set(op.mark,op.drawing);else visible.delete(op.mark)}
  for(const d of visible.values())pencil(ctx,d);
  if(current)pencil(ctx,current);
  if(showCursor&&keyboardActive){ctx.strokeStyle="#383d39";ctx.lineWidth=2;ctx.strokeRect(keyboard.x-6,keyboard.y-6,12,12)}
  $("count").textContent=ready?(visible.size+" "+(visible.size===1?"stroke":"strokes")):"Loading wall…";
  $("undo").disabled=!ready||!myMarks.some(id=>visible.has(id));
  $("stamp").textContent=day+" · UTC";
 }
 function resetDay(next){
   if(next===day)return;day=next;cursor=0;marks.clear();pending.length=0;myMarks=[];ready=false;current=null;pointer=null;notice="A new daily wall is open.";challengeSetup();render();
 }
 async function poll(){
  if(reading||document.hidden||$("canvasPanel").hidden)return;reading=true;
  try{
    let more=true;
    while(more){
     const r=await fetch("/api/wall?after="+cursor,{cache:"no-store"});if(!r.ok)throw Error();
     const data=await r.json();if(data.day!==day){resetDay(data.day);continue}
     for(const e of data.events){if(e.action==="add")marks.set(e.mark,e.drawing);else marks.delete(e.mark);cursor=e.seq}
     more=data.more;
    }
    ready=true;render();if(!pending.length)status(notice||"Connected · changes appear here every few seconds.");
  }catch{if(!failedRetry)status("Connection interrupted. Reconnecting to the shared wall…")}
  finally{reading=false}
 }
 async function flush(){
   if(writing||!pending.length)return;writing=true;failedRetry=false;$("retry").hidden=true;
   try{while(pending.length){
     const op=pending[0];status("Saving your brushwork…");
     const r=await fetch("/api/wall",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...op,key})});
     if(!r.ok){const data=await r.json().catch(()=>({}));
      if(r.status===400||r.status===403||r.status===409){pending.shift();notice=data.error||"This stroke could not be saved.";await poll();continue}
      throw Error(data.error||"Could not reach the wall.")}
     if(op.day!==day)continue;
     if(op.action==="add"){marks.set(op.mark,op.drawing);if(!myMarks.includes(op.mark))myMarks.push(op.mark)}else{marks.delete(op.mark);myMarks=myMarks.filter(id=>id!==op.mark)}
     if(pending[0]===op)pending.shift();remember();
   }await poll();status(notice||"Saved to the shared wall.");render()}
   catch(e){failedRetry=true;$("retry").hidden=false;status(e.message+" Your pending strokes are still on this page.");render()}
   finally{writing=false}
 }
 $("retry").onclick=flush;
 function submit(d){notice="";pending.push({day,mark:crypto.randomUUID(),action:"add",drawing:d});render();if(!failedRetry)flush()}
 function pos(ev){const box=canvas.getBoundingClientRect();return [Math.max(0,Math.min(1000,Math.round((ev.clientX-box.left)*1000/box.width))),Math.max(0,Math.min(600,Math.round((ev.clientY-box.top)*600/box.height)))]}
 canvas.onpointerdown=e=>{if(!ready||pointer!==null||e.button!==0)return;keyboardActive=false;pointer=e.pointerId;canvas.setPointerCapture(pointer);current={color:ink,size:thickness,points:[pos(e)]};render()};
 canvas.onpointermove=e=>{if(pointer!==e.pointerId||!current)return;const p=pos(e),last=current.points.at(-1);if(Math.hypot(last[0]-p[0],last[1]-p[1])<2)return;current.points.push(p);
  if(current.points.length>=320)current.points=current.points.filter((_,i)=>i%2===0||i===current.points.length-1);render()};
 canvas.onpointerup=e=>{if(e.pointerId!==pointer||!current)return;const d=current;current=null;pointer=null;submit(d)};
 canvas.onpointercancel=()=>{current=null;pointer=null;render()};
 canvas.onkeydown=e=>{if(!ready||!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"," "].includes(e.key))return;e.preventDefault();keyboardActive=true;
  const step=e.shiftKey?25:5;if(e.key==="ArrowLeft")keyboard.x=Math.max(0,keyboard.x-step);if(e.key==="ArrowRight")keyboard.x=Math.min(1000,keyboard.x+step);if(e.key==="ArrowUp")keyboard.y=Math.max(0,keyboard.y-step);if(e.key==="ArrowDown")keyboard.y=Math.min(600,keyboard.y+step);
  if(e.key===" ")submit({color:ink,size:thickness,points:[[keyboard.x,keyboard.y]]});render()};
 canvas.onblur=()=>{keyboardActive=false;render()};
 $("width").oninput=e=>{$("weight").value=e.target.value;thickness=Number(e.target.value)};
 $("undo").onclick=()=>{const id=[...myMarks].reverse().find(id=>marks.has(id)&&!pending.some(op=>op.mark===id&&op.action==="undo"));if(!id)return;pending.push({day,mark:id,action:"undo"});render();flush()};
 $("download").onclick=()=>{render(false);const a=document.createElement("a");a.href=canvas.toDataURL("image/png");a.download="open-wall-"+day+".png";a.click();render()};
 function tab(isWall){$("canvasTab").setAttribute("aria-pressed",isWall);$("mixTab").setAttribute("aria-pressed",!isWall);$("canvasPanel").hidden=!isWall;$("challenge").hidden=isWall;if(isWall)poll()}
 $("canvasTab").onclick=()=>tab(true);$("mixTab").onclick=()=>tab(false);
 let target,parts;
 function challengeSetup(){
   let seed=Date.parse(day)/86400000;const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
   target=mix([0,1,2].map(()=>1+Math.floor(rnd()*9)));parts=[5,5,5];
   $("target").style.background=target;$("mixture").style.background=mix(parts);$("sliders").replaceChildren();
   parts.forEach((v,i)=>{const l=document.createElement("label");l.className="mix";l.innerHTML='<span>'+pigmentNames[i]+'</span><input type="range" min="0" max="10" value="5"><output>5</output>';l.querySelector("input").oninput=e=>{parts[i]=Number(e.target.value);l.querySelector("output").value=e.target.value;$("mixture").style.background=mix(parts);$("result").textContent=""};$("sliders").append(l)});
   const best=memory("studio-best-"+day,"");$("result").textContent=best?"Your best match today: "+best+"%.":"";
 }
 $("score").onclick=()=>{const guess=rgb(mix(parts)),truth=rgb(target);const diff=Math.hypot(...guess.map((v,i)=>v-truth[i]));const score=Math.max(0,100-Math.round(diff/2.5)),best=Math.max(score,Number(memory("studio-best-"+day,"0")));save("studio-best-"+day,best);$("result").textContent="Match: "+score+"%. Your best today: "+best+"%."};
 $("use").onclick=()=>{const color=mix(parts);if(!document.querySelector('.swatch[data-color="'+color+'"]'))swatch(color,"Mixed "+color);setColor(color);tab(true)};
 challengeSetup();render();poll();setInterval(poll,4000);document.addEventListener("visibilitychange",()=>{if(!document.hidden){if(currentDay()!==day)resetDay(currentDay());poll()}});setInterval(()=>{if(currentDay()!==day){resetDay(currentDay());poll()}},10000);
}

