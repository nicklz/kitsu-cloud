import { call } from "/calendar.js";

function icElement(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function icButton(text, fn) {
  const button = icElement("button", text, "small");
  button.type = "button";
  button.addEventListener("click", fn);
  return button;
}
function icField(label, input) {
  const wrap = icElement("label", null, "cal-field");
  wrap.append(icElement("span", label), input);
  return wrap;
}

export function mountICalTools(container, ownerKey, onChange = () => {}) {
  const pane = icElement("section", null, "owner-section");
  const status = icElement("p", "", "status");
  status.setAttribute("role", "status");
  const main = icElement("div");
  pane.append(icElement("h3", "Import or export busy time"), status, main);
  container.append(pane);
  let state, edit = null, link = "", pending = false;
  const request = (name, data) => call(name, data, ownerKey);
  async function attempt(action) {
    if (pending) return;
    pending = true;
    pane.setAttribute("aria-busy","true");
    status.textContent = "";
    try { await action(); }
    catch (e) {
      status.textContent = e.message;
      if (!main.childElementCount) main.append(icButton("Try again", () => attempt(refresh)));
    }
    finally { pending = false; pane.removeAttribute("aria-busy"); }
  }
  async function refresh() {
    const next = await request("ical-list", {});
    if (state && next.tokenVersion !== state.tokenVersion) link = "";
    state = next;
    render();
  }
  function render() {
    main.replaceChildren();
    const imports = icElement("div");
    imports.append(icElement("p","Import a local .ics file to add its busy times to the studio schedule. Replace the file to update those times.","helper"));
    if (!state.sources.length) imports.append(icElement("p","No busy calendars imported yet.","helper"));
    for (const src of state.sources) {
      const row = icElement("div",null,"owner-event");
      row.append(icElement("strong",src.title),icElement("p",src.count+" event series or single events · Updated "+
        new Date(src.updated*1000).toLocaleDateString(undefined,{dateStyle:"medium"}),"helper"));
      row.append(icButton("Replace file",()=>{
        edit=src;render();
        main.querySelector('input[type="file"]').focus();
      }),icButton("Remove",()=>attempt(async()=>{
        if(!window.confirm("Remove "+src.title+" and open the times it currently blocks?")) return;
        await request("ical-delete",{id:src.id,version:state.version});edit=null;
        await refresh();status.textContent="Calendar removed.";await onChange();
      })));
      imports.append(row);
    }
    const form=icElement("form",null,"cal-form"), title=icElement("input"), file=icElement("input");
    title.required=true;title.maxLength=80;title.value=edit?.title||"";
    file.type="file";file.required=true;file.accept=".ics,text/calendar";
    form.append(icElement("h4",edit?"Replace "+edit.title:"Import a busy calendar"),icField("Calendar name",title),icField("iCalendar file (.ics, up to 40 KB)",file));
    const save=icElement("button",edit?"Save replacement":"Import busy times","btn");save.type="submit";form.append(save);
    if(edit) form.append(icButton("Cancel replacement",()=>{edit=null;render();}));
    form.onsubmit=e=>{
      e.preventDefault();
      attempt(async()=>{
        const chosen=file.files[0];
        if(!chosen || chosen.size>40000) throw new Error("Choose an .ics file up to 40 KB.");
        await request("ical-import",{title:title.value,ics:await chosen.text(),id:edit?.id,version:state.version});
        edit=null;await refresh();status.textContent="Busy calendar saved.";await onChange();
      });
    };
    imports.append(form);main.append(imports);
    const feed=icElement("div");
    feed.append(icElement("h4","Studio calendar subscription"),icElement("p","Show reserved time as “Busy” in your calendar app. Anyone with the private link can view those times.","helper"));
    feed.append(icButton(state.feedEnabled?"Replace subscription link":"Create private subscription link",()=>attempt(async()=>{
      if(state.feedEnabled&&!window.confirm("Replace the link? Existing subscriptions will need the new address.")) return;
      const next=await request("ical-token",{mode:"rotate",tokenVersion:state.tokenVersion});
      Object.assign(state,{tokenVersion:next.tokenVersion,feedEnabled:true});
      link=new URL(next.path,location.origin).href;render();status.textContent="Private link created. Copy it before leaving this organizer session.";
    })));
    if(state.feedEnabled) feed.append(icButton("Revoke link",()=>attempt(async()=>{
      if(!window.confirm("Disable this subscription link for everyone using it?")) return;
      const next=await request("ical-token",{mode:"revoke",tokenVersion:state.tokenVersion});
      Object.assign(state,{tokenVersion:next.tokenVersion,feedEnabled:false});link="";render();status.textContent="Subscription revoked.";
    })));
    if(link) {
      const url=icElement("input");url.type="text";url.readOnly=true;url.value=link;
      feed.append(icField("Private calendar URL",url),icButton("Copy link",()=>attempt(async()=>{
        try { await navigator.clipboard.writeText(link);status.textContent="Subscription link copied."; }
        catch {url.select();status.textContent="Press Copy to copy the selected link.";}
      })),icElement("p","In your calendar app, choose “Subscribe from URL” or “Add calendar by URL” and paste the link.","helper"));
    }
    main.append(feed,icButton("Refresh calendar files",()=>attempt(refresh)));
  }
  attempt(refresh);
  return pane;
}
