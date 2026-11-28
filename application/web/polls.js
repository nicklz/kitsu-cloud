const pollEndpoint="/api/calendar/polls";
const localZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";
const when=t=>new Date(t*1000).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short",timeZone:localZone()});
const clock=t=>new Date(t*1000).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit",timeZone:localZone()});
function localDate(date){
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}
function element(name,text,cls){const e=document.createElement(name);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e}
function button(text,onClick,cls="small"){const e=element("button",text,cls);e.type="button";e.onclick=onClick;return e}
function inputField(parent,label,type,value=""){
  const field=element("label",undefined,"cal-field");const i=element("input");i.type=type;i.value=value;field.append(element("span",label),i);parent.append(field);return i;
}
function message(){const e=element("p","","status");e.setAttribute("role","status");return e}
async function pollRequest(path,body,key){
  const headers=new Headers();if(key)headers.set("Authorization","Bearer "+key);
  const opts={cache:"no-store",headers};
  if(body!==undefined){opts.method="POST";headers.set("Content-Type","application/json");opts.body=JSON.stringify(body)}
  const r=await fetch(path,opts);const value=await r.json();if(!r.ok)throw Error(value.error||"Unable to load the poll.");return value;
}
function guestLink(id){const url=new URL("/reservations",location.origin);url.searchParams.set("poll",id);return url.href}
const ephemeral=new Map();
function voterSecret(id){
  const name="studio/poll/"+id+"/v1";
  let secret;try{secret=localStorage.getItem(name)}catch{}
  if(/^[a-f0-9]{64}$/.test(secret||""))return secret;
  if(ephemeral.has(name))return ephemeral.get(name);
  secret=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
  ephemeral.set(name,secret);try{localStorage.setItem(name,secret)}catch{}
  return secret;
}
function renderSummary(parent,poll){
  const zone=element("p","Times shown in "+localZone()+".","helper");
  const legend=element("p",poll.voters+" "+(poll.voters===1?"person has":"people have")+" voted. Voting deadline: "+when(poll.expiresAt)+".","helper");parent.append(zone,legend);
}
export async function renderPollGuest(container,id){
  container.replaceChildren();const status=message();container.append(status);
  if(!/^[a-f0-9]{32}$/.test(id)){status.textContent="This poll link is invalid.";return}
  const secret=voterSecret(id);
  async function load(){
    status.textContent="Loading the poll…";
    try{draw(await pollRequest(pollEndpoint+"/"+id,undefined,secret))}catch(e){container.replaceChildren(status,button("Retry",load));status.textContent=e.message}
  }
  function draw(poll,feedback=""){
    container.replaceChildren(element("h2",poll.title));renderSummary(container,poll);
    if(poll.status==="open"){
      const form=element("form",undefined,"cal-form"),set=element("fieldset");set.append(element("legend","Select every time you can attend"));
      const inputs=poll.options.map((time,i)=>{
        const label=element("label",undefined,"owner-week"),input=element("input");input.type="checkbox";input.checked=poll.choices.includes(time);
        label.append(input,element("span",when(time)+" · "+poll.counts[i]+" "+(poll.counts[i]===1?"vote":"votes")));set.append(label);return input;
      });
      const submit=element("button","Save my vote","btn");submit.type="submit";form.append(set,submit);container.append(form);
      form.onsubmit=async e=>{
        e.preventDefault();submit.disabled=true;
        try{
          const p=await pollRequest(pollEndpoint+"/"+id+"/vote",{choices:poll.options.filter((_,i)=>inputs[i].checked)},secret);
          draw(p,p.choices.length?"Your choices are saved. You can update them in this browser.":"Your vote was withdrawn.");
        }catch(err){submit.disabled=false;status.textContent=err.message}
      };
    }else{
      const list=element("ul");poll.options.forEach((time,i)=>list.append(element("li",when(time)+" · "+poll.counts[i]+" "+(poll.counts[i]===1?"vote":"votes"))));container.append(list);
      if(poll.status==="closed"){
        container.append(element("h3","Selected time"),element("p",when(poll.winner)));
        if(poll.winner>Date.now()/1000){
          const link=element("a","Check availability & book","btn");
          const params=new URLSearchParams({service:poll.service,at:String(poll.winner)});link.href="/reservations?"+params;
          container.append(element("p","Complete the booking to reserve this time.","helper"),link);
        }else container.append(element("p","The selected time has passed.","helper"));
      }else container.append(element("p","Voting has ended. Check back for the organizer’s selected time.","helper"));
    }
    container.append(button("Refresh results",load),status);status.textContent=feedback;
  }
  await load();
}
export async function renderPollOwner(container,ownerKey,services){
  container.replaceChildren();const status=message(),section=element("section",undefined,"owner-section");
  const head=element("h3","Scheduling polls");section.append(head,status);container.append(section);
  let serviceList=services;
  if(!Array.isArray(serviceList)){try{serviceList=(await pollRequest("/api/calendar/catalog")).services}catch(e){status.textContent=e.message;return}}
  if(!serviceList?.length){status.textContent="Publish a service before creating a poll.";return}
  const form=element("form",undefined,"cal-form"),title=inputField(form,"Poll title","text");title.required=true;title.maxLength=100;
  const sl=element("label",undefined,"cal-field"),select=element("select");sl.append(element("span","Service"),select);form.append(sl);
  for(const service of serviceList){const opt=element("option",service.name);opt.value=service.id;select.append(opt)}
  const tomorrow=new Date();tomorrow.setDate(tomorrow.getDate()+1);const date=inputField(form,"Find open times","date",localDate(tomorrow));
  const times=element("div",undefined,"slot-list"),selectedList=element("ul"),selected=new Set();form.append(times,selectedList);
  const deadline=inputField(form,"Voting deadline ("+localZone()+")","datetime-local");deadline.required=true;
  const submit=element("button","Create poll","btn");submit.type="submit";form.append(submit);section.append(form);
  const recent=element("div");section.append(recent);
  let epoch=0;
  function selectedTimes(){
    selectedList.replaceChildren();
    for(const t of Array.from(selected).sort((a,b)=>a-b)){
      const li=element("li");li.append(element("span",when(t)+" "),button("Remove",()=>{selected.delete(t);selectedTimes();loadTimes()}));selectedList.append(li);
    }
    submit.disabled=selected.size<2;
    if(selected.size&&!deadline.value){
      const first=Math.min(...selected),now=Date.now()/1000;
      const halfway=new Date(Math.floor((now+(first-now)/2)/60)*60000);
      deadline.value=localDate(halfway)+"T"+String(halfway.getHours()).padStart(2,"0")+":"+String(halfway.getMinutes()).padStart(2,"0");
    }
  }
  async function loadTimes(){
    const request=++epoch;times.replaceChildren();
    if(!date.value)return;
    const from=new Date(date.value+"T00:00:00"),to=new Date(from);to.setDate(to.getDate()+1);
    if(!Number.isFinite(from.valueOf()))return;
    try{
      const r=await pollRequest("/api/calendar/availability?"+new URLSearchParams({service:select.value,from:String(from.valueOf()/1000),to:String(to.valueOf()/1000)}));
      if(request!==epoch)return;
      if(!r.slots.length){times.append(element("p","No open times for this service on this date.","helper"));return}
      for(const t of r.slots){
        const b=button(clock(t),()=>{if(selected.size>=12){status.textContent="A poll can offer up to twelve times.";return}selected.add(t);b.disabled=true;selectedTimes()},"slot");
        b.disabled=selected.has(t);times.append(b);
      }
    }catch(e){if(request===epoch)status.textContent=e.message}
  }
  select.onchange=()=>{selected.clear();deadline.value="";selectedTimes();loadTimes()};
  date.onchange=loadTimes;selectedTimes();
  async function refresh(){
    try{
      const {polls}=await pollRequest(pollEndpoint,undefined,ownerKey);recent.replaceChildren(element("h3","Your polls"));
      if(!polls.length)recent.append(element("p","No polls yet.","helper"));
      for(const p of polls){
        const row=element("details",undefined,"lab-notes"),summary=element("summary",p.title+" · "+p.status);row.append(summary);renderSummary(row,p);
        const a=element("a","Open guest poll");a.href=guestLink(p.id);row.append(a,button("Copy guest link",async()=>{try{await navigator.clipboard.writeText(a.href);status.textContent="Poll link copied."}catch{const i=inputField(row,"Guest link","text",a.href);i.readOnly=true;i.select()}}));
        if(p.status==="closed"){row.append(element("p","Selected time: "+when(p.winner),"helper"));recent.append(row);continue}
        const candidates=p.options.filter(t=>t>Date.now()/1000);
        if(candidates.length){
          const chooser=element("select");chooser.setAttribute("aria-label","Winning time");const best=[...candidates].sort((a,b)=>p.counts[p.options.indexOf(b)]-p.counts[p.options.indexOf(a)])[0];
          for(const t of candidates){const o=element("option",when(t)+" · "+p.counts[p.options.indexOf(t)]+" votes");o.value=t;chooser.append(o)}chooser.value=best;
          const finalize=button("Close poll & select time",async()=>{finalize.disabled=true;try{await pollRequest(pollEndpoint+"/"+p.id+"/close",{winner:Number(chooser.value)},ownerKey);await refresh();status.textContent="Winning time published on the guest link."}catch(e){status.textContent=e.message;finalize.disabled=false}});
          const choices=element("div",undefined,"actions");choices.append(chooser,finalize);row.append(choices);
        }
        recent.append(row);
      }
    }catch(e){status.textContent=e.message}
  }
  form.onsubmit=async e=>{
    e.preventDefault();if(selected.size<2)return;
    submit.disabled=true;
    try{
      await pollRequest(pollEndpoint,{title:title.value,service:select.value,options:Array.from(selected),expiresAt:Math.floor(new Date(deadline.value).getTime()/1000)},ownerKey);
      title.value="";deadline.value="";selected.clear();await Promise.all([loadTimes(),refresh()]);status.textContent="Poll created. Open it below to copy the guest link.";
    }catch(err){status.textContent=err.message}finally{selectedTimes()}
  };
  await Promise.all([loadTimes(),refresh()]);
}
