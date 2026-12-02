/* EvolveKit dashboard UX layer (ADR-0016): first-run flow, approvals inbox, notifications, folder picker, explainers.
   Loaded BEFORE the main script, so this file only declares things; the main script calls them at run time.
   Everything here talks to the same local API and the same cost/approval gates as the rest of the dashboard. */
"use strict";

/* ───────── icons: one drawn set, 16px, 1.5 stroke (never emoji) ───────── */
const ICONS={menu:"M2.5 4.5h11M2.5 8h11M2.5 11.5h11",check:"M3 8.5l3.2 3L13 4.5",pause:"M5.5 3.5v9M10.5 3.5v9",stop:["M4.5 4.5h7v7h-7z","M4.5 4.5h7v7h-7z"],
  search:"M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM10.6 10.6L14 14",flask:"M6 2.5h4M6.8 2.5v4.2L3.6 12.4a1 1 0 0 0 .9 1.6h7a1 1 0 0 0 .9-1.6L9.2 6.7V2.5M5 10h6",
  compass:"M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM10.5 5.5L9 9l-3.5 1.5L7 7z",home:"M2.5 7.5L8 3l5.5 4.5v6h-11zM6.5 13.5v-4h3v4",up:"M8 13V3.5M4.5 7L8 3.5 11.5 7",
  folder:"M2 4.5h4.2l1.5 1.5H14v6.5H2z",lock:"M4.5 7.5h7v6h-7zM6 7.5V5.5a2 2 0 0 1 4 0v2",shield:"M8 2l5 2v4c0 3-2.2 5.2-5 6.2C5.2 13.2 3 11 3 8V4zM6 8.2l1.5 1.5 3-3.2",
  gauge:"M2.5 11.5a5.5 5.5 0 0 1 11 0M8 11.5l2.6-3.2",tool:"M10 2.5a3 3 0 0 0 3.5 3.8L8 11.8a1.6 1.6 0 1 1-2.3-2.3L11.2 4A3 3 0 0 0 10 2.5z",msg:"M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z",
  play:["M5 3.5l7 4.5-7 4.5z","M5 3.5l7 4.5-7 4.5z"],users:"M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.8 13.5a4.2 4.2 0 0 1 8.4 0M10.5 2.8a2.4 2.4 0 0 1 0 4.6M12 9.8a4 4 0 0 1 2.2 3.7",
  chevron:"M6 4l4 4-4 4",close:"M4 4l8 8M12 4l-8 8",plus:"M8 3v10M3 8h10",staff:["M6.5 2v12M9.5 2v12","M9.5 4.5h3.5v3H9.5zM3 8.5h3.5v3H3z"],fills:["M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5z","M9 9h4.5v4.5H9z"],left:"M13 8H3.5M7 4.5L3.5 8 7 11.5",
  sun:"M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M3.6 12.4l1-1M11.4 4.6l1-1M8 10.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z",
  moon:"M13 9.6A5.5 5.5 0 1 1 6.4 3a4.3 4.3 0 0 0 6.6 6.6z",auto:["M8 13.5a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11z","M8 2.5a5.5 5.5 0 0 1 0 11z"]};
function ico(name,cls){const NS="http://www.w3.org/2000/svg",s=document.createElementNS(NS,"svg"),d=ICONS[name]||"",[st,fl]=Array.isArray(d)?d:[d];
  for(const[k,v]of Object.entries({viewBox:"0 0 16 16",class:"svg"+(cls?" "+cls:""),"aria-hidden":"true",fill:"none",stroke:"currentColor","stroke-width":"1.5","stroke-linecap":"round","stroke-linejoin":"round"}))s.setAttribute(k,v);
  const p=document.createElementNS(NS,"path");p.setAttribute("d",st);s.append(p);
  if(fl){const q=document.createElementNS(NS,"path");q.setAttribute("d",fl);q.setAttribute("fill","currentColor");q.setAttribute("stroke","none");s.append(q)}return s}

/* ───────── theme ───────── */
const THEMES=["auto","light","dark"];
const themeGet=()=>{const t=localStorage.getItem("evk.theme");return THEMES.includes(t)?t:"auto"};
function themeApply(t){const r=document.documentElement;if(t==="auto")r.removeAttribute("data-theme");else r.dataset.theme=t;localStorage.setItem("evk.theme",t);
  const b=document.getElementById("theme");if(b){const next=THEMES[(THEMES.indexOf(t)+1)%3];b.replaceChildren(ico(t==="dark"?"moon":t==="light"?"sun":"auto"));b.setAttribute("aria-label",`Theme: ${t}. Switch to ${next}.`);b.title=`Theme: ${t} (click for ${next})`}}

/* ───────── small building blocks ───────── */
function help(text){const b=h("button",{class:"help",type:"button","aria-label":"What is this? "+text,onclick:e=>{e.stopPropagation();b.classList.toggle("open")},onblur:()=>b.classList.remove("open"),onkeydown:e=>{if(e.key==="Escape")b.classList.remove("open")}},"?",h("span",{class:"tipbox","aria-hidden":"true"},text));return b}
function emptyState(icon,title,text,...actions){return h("div",{class:"card state"},h("div",{class:"ico","aria-hidden":"true"},typeof icon==="string"?ico(icon,"lgx"):icon),h("h2",null,title),text&&h("p",null,text),actions.length>0&&h("div",{class:"row",style:"justify-content:center;margin-top:8px"},actions))}
function skeleton(){return h("div",{role:"status","aria-label":"Loading"},h("div",{class:"skel",style:"height:28px;width:40%;margin-bottom:12px"}),h("div",{class:"skel",style:"height:16px;width:70%;margin-bottom:20px"}),h("div",{class:"grid g4"},[1,2,3,4].map(()=>h("div",{class:"skel",style:"height:84px"}))))}
function errorBox(e,retry){const f=friendly(e&&e.message||String(e),e&&e.status);
  return h("div",{class:"errbox",role:"alert"},h("h2",null,f.title),h("p",null,f.text),f.tips.length>0&&h("div",null,h("b",null,"What to try"),h("ul",null,f.tips.map(t=>h("li",null,t)))),h("div",{class:"row"},retry&&h("button",{class:"pri",onclick:retry},"Try again"),h("a",{href:"#/start"},"Back to Start")))}

/* Plain-language errors with a next step. The raw message is always kept (it is what you would search for). */
function friendly(msg,status){
  const m=String(msg||"");const R=(title,tips)=>({title,text:m,tips});
  if(/Failed to fetch|NetworkError|Load failed/i.test(m))return R("The dashboard server is not answering",["Check the terminal where you ran `evolve ui` — it may have stopped. Start it again, then reload this page."]);
  if(status===403||/session token|Forbidden host|Cross-origin/i.test(m))return R("This page's session is no longer valid",["Reload the page: the dashboard was restarted and issued a new session token.","Open the dashboard at the address `evolve ui` printed (127.0.0.1)."]);
  if(/not a git repository|no commits yet|is not the top of a git/i.test(m))return R("Agents need a git repository with at least one commit",["In that folder run: git init && git add -A && git commit -m init","Or give the team a plain copy instead: Teams → your team → Settings → Sandbox = copy."]);
  if(/claude.*(not found|ENOENT)|spawn claude|ENOENT.*claude|claude: command not found/i.test(m))return R("The Claude CLI was not found",["Install it (https://docs.claude.com/claude-code) and run `claude` once in a terminal to sign in.","Then restart `evolve ui` from a terminal where `claude --version` works."]);
  if(/budget.*(exhaust|reached)|exhausted/i.test(m))return R("This team has used its budget",["Raise it: Teams → your team → Settings → Org budget.","Or start a fresh team on the Start page."]);
  if(/Isolation .*required|no OS isolation|cannot start/i.test(m))return R("Agents cannot start with the isolation you asked for",["Teams → your team → Settings → Isolation: choose “auto” (uses an OS sandbox when this machine has one).","Linux needs bubblewrap, macOS uses Seatbelt (built in)."]);
  if(status===428||/Confirm|confirmation/i.test(m))return R("One more confirmation needed",["Tick the box that says you approve, then press the button again."]);
  if(status===422||/own name/i.test(m))return R("Type your own name",["Approvals are human decisions: use your real name (at least 2 characters), not “ui” or “bot”."]);
  if(status===409)return R("That is already done or not possible right now",["Reload the page to see the current state."]);
  if(status===404)return R("That item no longer exists",["It may have been deleted. Go back to the list and pick again."]);
  if(/permission denied|EACCES/i.test(m))return R("EvolveKit cannot read or write that folder",["Pick a folder you own (your home folder or a project inside it)."]);
  return R("Something went wrong",["Try again. If it keeps happening, the technical message above is what to search or report."]);
}

/* ───────── notifications ───────── */
const uxNotes=(()=>{try{return JSON.parse(localStorage.getItem("evk.notes")||"[]").slice(0,40)}catch{return[]}})();
let uxUnread=0;
function notesSave(){try{localStorage.setItem("evk.notes",JSON.stringify(uxNotes.slice(0,40)))}catch{}}
function notify(msg,kind,opts={}){
  const text=String(msg);uxNotes.unshift({ts:Date.now(),text,kind:kind||"",link:opts.link||null});if(uxNotes.length>40)uxNotes.length=40;uxUnread++;notesSave();badgeUpdate();
  const box=document.getElementById("toasts");if(!box)return;
  const f=kind==="bad"?friendly(text,opts.status):null;
  const t=h("div",{class:"toast "+(kind||""),role:kind==="bad"?"alert":"status"},
    h("div",null,h("div",null,text),f&&f.tips[0]&&h("div",{class:"hint"},f.tips[0]),opts.link&&h("a",{href:opts.link,onclick:()=>t.remove()},opts.linkText||"Open")),
    h("button",{class:"x","aria-label":"Dismiss",onclick:()=>t.remove()},ico("close")));
  box.append(t);while(box.children.length>4)box.firstChild.remove();
  if(kind!=="bad"){let timer=setTimeout(()=>t.remove(),opts.sticky?60000:6000);t.addEventListener("mouseenter",()=>clearTimeout(timer));t.addEventListener("mouseleave",()=>{timer=setTimeout(()=>t.remove(),3000)})}
}
function badgeUpdate(){
  const p=(state.inbox&&state.inbox.pending||[]).length,n=p||uxUnread; /* the number is what needs YOU; with nothing pending it counts unread notes */
  const c=document.getElementById("bell-count");if(c){c.textContent=String(n);c.hidden=n===0;c.classList.toggle("quiet",!p)}
  const b=document.getElementById("bell");if(b)b.setAttribute("aria-label",n?`Notifications: ${p} waiting for your approval, ${uxUnread} new`:"Notifications: nothing new");
  const nav=document.querySelector("#nav-inbox .n");if(nav){nav.textContent=String(p);nav.hidden=p===0}
  const tab=document.getElementById("tab-inbox");if(tab){let t=tab.querySelector(".n");if(p&&!t){t=h("span",{class:"n"});tab.append(t)}if(t){t.textContent=String(p);t.hidden=p===0}}
  document.title=(p?`(${p}) `:"")+"EvolveKit — local dashboard";
}
function closeBell(){const x=document.getElementById("bell-pop");if(x)x.remove();document.getElementById("bell")?.setAttribute("aria-expanded","false")}
function openBell(){
  if(document.getElementById("bell-pop")){closeBell();return}
  const pend=(state.inbox&&state.inbox.pending)||[];uxUnread=0;badgeUpdate();
  const pop=h("div",{class:"pop",id:"bell-pop",role:"dialog","aria-label":"Notifications"},
    h("h2",null,pend.length?`Waiting for you (${pend.length})`:"Nothing is waiting for you"),
    pend.slice(0,5).map(a=>h("div",{class:"item2"},h("b",null,a.agent)," ",h("span",{class:"mut"},"wants to "+approvalPlain(a).toLowerCase()),h("div",{class:"mono mut"},oneLine(a.resource,80)))),
    pend.length>0&&h("div",{class:"row",style:"margin:8px 0"},h("a",{class:"badge b-warn",href:"#/inbox",onclick:closeBell,style:"font-size:13px;padding:5px 14px"},"Review in the approvals inbox")),
    h("h2",null,"Recent"),
    uxNotes.length?uxNotes.slice(0,12).map(n=>h("div",{class:"item2"},h("span",{class:"badge "+(n.kind==="bad"?"b-bad":n.kind==="ok"?"b-ok":n.kind==="warn"?"b-warn":"b-info")},new Date(n.ts).toLocaleTimeString())," ",n.link?h("a",{href:n.link,onclick:closeBell},n.text):n.text)):h("div",{class:"mut"},"Finished runs, failures and approvals show up here."),
    uxNotes.length>0&&h("div",{class:"row",style:"margin-top:8px"},h("button",{class:"sm",onclick:()=>{uxNotes.length=0;notesSave();closeBell()}},"Clear history")));
  document.body.append(pop);document.getElementById("bell")?.setAttribute("aria-expanded","true");
}

/* ───────── approvals ───────── */
const APPROVAL_PLAIN={push:"push code to a remote",deploy:"deploy or release something",send:"send an email or message",delete:"delete files or branches",publish:"publish something publicly",install:"install packages","team-change":"change the team (a proposal)"};
const APPROVAL_WHY={push:"Pushing shares code outside this machine, so a person decides.",deploy:"Releases affect real users, so a person decides.",send:"Messages cannot be unsent, so a person decides.",delete:"Deleting is hard to undo, so a person decides.",publish:"Public posts cannot be taken back, so a person decides.",install:"New packages run other people's code, so a person decides.","team-change":"The coach proposed adding or changing a role. It can never widen what any role may do."};
const approvalPlain=a=>APPROVAL_PLAIN[a.approvalClass]||a.approvalClass;
function waitingLine(a){
  if(a.approvalClass==="team-change")return `Proposed by the coach (supervisor). Approving applies exactly this change to the team; no role's permissions change.`;
  if(a.holdingSeconds>0)return `${a.agent} is paused on this right now (about ${a.holdingSeconds}s of waiting left). Approve and it continues; reject and it is told no.`;
  if(a.agentStatus==="running"||a.agentStatus==="starting")return `${a.agent} is still working but is not paused on this; it will be allowed once if it asks again.`;
  return `${a.agent} has stopped (${a.agentStatus}). After you approve, press “Resume run” to continue it.`;
}
/* One card for one pending approval. It still needs a typed human name and the “I decide this myself” box: nothing here is automatic. */
function approvalCard(a,{onDone,showProject}={}){
  const by=h("input",{value:localStorage.getItem("evk.by")||"",autocomplete:"name","data-apr":a.id,"aria-label":"Your name",placeholder:"Your name (a real person)",id:"by-"+a.id});
  by.addEventListener("input",()=>{localStorage.setItem("evk.by",by.value)});
  const ck=h("input",{type:"checkbox",id:"ck-"+a.id});const note=h("input",{"aria-label":"Optional note",placeholder:"Optional note",maxlength:"500"});
  const err=h("div",{class:"err",role:"alert"});const box=h("div",{class:"apr",id:"apr-"+a.id,"data-approval":a.id});
  const base2=`/api/p/${a.project?a.project.id:state.pid}/orgs/${encodeURIComponent(a.org?a.org.id:a.orgId)}`;
  const go=async what=>{err.textContent="";
    if(!by.value.trim()){err.textContent="Type your own name first: approvals are human decisions.";by.focus();return}
    if(!ck.checked){err.textContent="Tick “I decide this myself” to record this as your decision.";ck.focus();return}
    box.querySelectorAll("button").forEach(b=>b.setAttribute("aria-busy","true"));
    try{const r=await api(`${base2}/actions/${what}`,{body:{approval:a.id,by:by.value.trim(),confirm:true,note:note.value.trim()||undefined}});
      const done=await waitJob(r.job.id);
      if(done.status!=="done")throw new Error(done.output||"The decision could not be recorded.");
      notify(`${what==="approve"?"Approved":"Rejected"}: ${a.agent} — ${oneLine(a.resource,60)}`,what==="approve"?"ok":"warn");
      box.replaceChildren(h("div",null,h("span",{class:"badge "+(what==="approve"?"b-ok":"b-bad")},what==="approve"?"approved once":"rejected")," ",h("b",null,by.value.trim())," decided. ",a.agent&&what==="approve"&&a.holdingSeconds===0&&a.agentStatus!=="running"?"Open the run and press “Resume run” to continue it.":""));box.classList.add("done");
      if(onDone)onDone(what)}
    catch(e){err.textContent=(e.message||"Failed")+" — "+friendly(e.message,e.status).tips[0];box.querySelectorAll("button").forEach(b=>b.removeAttribute("aria-busy"))}};
  box.append(
    h("div",{class:"who"},h("span",{class:"badge b-warn"},approvalPlain(a)),h("b",null,a.agent),h("span",{class:"mut"},`(${a.role})`),showProject&&a.org&&h("span",{class:"mut"},`· team ${a.org.name}${a.project?" · "+a.project.name:""}`),h("span",{class:"sp"}),h("span",{class:"mut",title:a.createdAt},"asked "+ago(a.createdAt))),
    a.agentTask&&h("div",{class:"mut"},"Its task: ",oneLine(a.agentTask,160)),
    h("div",null,h("b",null,"What it wants to run")),h("pre",null,a.resource),
    h("div",{class:"mut"},APPROVAL_WHY[a.approvalClass]||a.reason),
    h("div",{class:"wait",id:"holding-"+a.id},waitingLine(a)),
    h("div",{class:"grid g2"},h("div",null,h("label",{for:"by-"+a.id},"Your name"),by),h("div",null,h("label",null,"Note (optional)"),note)),
    h("label",{class:"ck",for:"ck-"+a.id},ck,"I decide this myself (this records my name, not an automatic approval)."),
    err,h("div",{class:"row"},h("button",{class:"pri","data-act":"approve",onclick:()=>go("approve")},"Approve once"),h("button",{class:"danger","data-act":"reject",onclick:()=>go("reject")},"Reject"),h("span",{class:"mut"},"“Approve once” allows this single action only.")));
  if(a.approvalClass==="team-change")box.id="team-change-"+a.id;
  return box;
}
async function waitJob(id){for(;;){const{job}=await api(`/api/jobs/${id}`);if(job.status!=="running")return job;await new Promise(r=>setTimeout(r,500))}}
function ago(iso){const s=Math.max(0,Math.round((Date.now()-Date.parse(iso))/1000));if(s<60)return s+"s ago";if(s<3600)return Math.round(s/60)+" min ago";if(s<86400)return Math.round(s/3600)+" h ago";return Math.round(s/86400)+" d ago"}

async function inboxPoll(){
  if(document.hidden)return;
  try{const r=await api("/api/inbox");const prevIds=(state.inbox&&state.inbox.pending||[]).map(a=>a.id).join();const prev=new Set(prevIds.split(",").filter(Boolean));const first=!state.inbox;state.inbox=r;
    if(!first)for(const a of r.pending)if(!prev.has(a.id))notify(`${a.agent} is waiting for you: it wants to ${approvalPlain(a).toLowerCase()}.`,"warn",{link:"#/inbox",linkText:"Review it",sticky:true});
    badgeUpdate();
    const nav=document.querySelector("#nav-inbox");if(nav&&nav.getAttribute("aria-current")==="page"&&!first&&prevIds!==r.pending.map(a=>a.id).join())route(true);
  }catch{}
}
let uxPollTimer=null;
function startPolling(){if(uxPollTimer)return;inboxPoll();uxPollTimer=setInterval(inboxPoll,4000);document.addEventListener("visibilitychange",()=>{if(!document.hidden)inboxPoll()})}

async function vInbox(){
  if(!state.inbox)await inboxPoll();
  const {pending,recent}=state.inbox||{pending:[],recent:[]};
  return h("div",null,h("h1",null,"Approvals inbox"),
   h("p",{class:"sub"},"Some actions are never done on an agent's own say-so: pushing code, deleting, deploying, installing packages. An agent that wants one asks here and waits. Only you can say yes, by typing your own name."),
   pending.length?h("div",{class:"grid",id:"inbox-list"},pending.map(a=>approvalCard(a,{showProject:true,onDone:()=>setTimeout(inboxPoll,300)})))
    :emptyState("check","Nothing is waiting for you","When an agent wants to do something risky it will appear here, and the bell in the top bar will light up.",h("a",{class:"badge b-acc",href:"#/start",style:"font-size:13px;padding:5px 14px"},"Give a team a task")),
   recent.length>0&&h("details",{style:"margin-top:16px"},h("summary",{class:"mut"},`Recently decided (${recent.length})`),recent.map(a=>h("div",{style:"padding:6px 0;border-top:1px solid var(--line)"},h("span",{class:"badge "+(a.status==="approved"||a.status==="consumed"?"b-ok":a.status==="rejected"?"b-bad":"")},a.status)," ",h("b",null,a.agent)," ",h("span",{class:"mono"},oneLine(a.resource,90))," ",h("span",{class:"mut"},a.resolvedBy?"by "+a.resolvedBy:""),a.canResume&&h("a",{style:"margin-left:8px",class:"badge b-acc",href:`#/orgs/${a.org.id}`},"Open run to resume")))))
}

/* ───────── folder picker (no typed paths) ───────── */
async function pickFolder(){
  return new Promise(resolve=>{
    let cur=null;const body=h("div",null);let m;
    const finish=v=>{m.remove();resolve(v)};
    const load=async p=>{
      body.replaceChildren(skeleton());
      try{const r=await apiGet("/api/fs/list"+(p?"?path="+encodeURIComponent(p):""));cur=r;draw()}catch(e){body.replaceChildren(errorBox(e,()=>load(p)))}
    };
    const draw=()=>{
      const r=cur;const segs=r.path.split("/").filter(Boolean);
      const typed=h("input",{"aria-label":"Paste a folder path",placeholder:"…or paste a folder path and press Enter",onkeydown:e=>{if(e.key==="Enter"&&typed.value.trim())load(typed.value.trim())}});
      body.replaceChildren(
       h("p",{class:"mut"},"Pick the folder of the project you want help with. EvolveKit only lists folder names; it reads nothing until you choose."),
       h("nav",{"aria-label":"Folder path",class:"row",style:"gap:4px"},h("button",{class:"sm ghost",onclick:()=>load(r.home)},ico("home"),"Home"),h("button",{class:"sm ghost",disabled:!r.parent,onclick:()=>load(r.parent)},ico("up"),"Up"),
         segs.slice(-3).map((s,i,a)=>h("button",{class:"sm ghost",onclick:()=>load("/"+segs.slice(0,segs.length-a.length+i+1).join("/"))},"/"+s))),
       h("div",{class:"card",style:"padding:0;max-height:300px;overflow:auto;margin:8px 0",role:"list"},
         r.entries.length?r.entries.map(e=>h("div",{role:"listitem",style:"display:flex;gap:8px;align-items:center;border-bottom:1px solid var(--line);padding:2px 8px"},
           h("button",{class:"ghost",style:"flex:1;text-align:left;font-weight:500",onclick:()=>load(e.path),"aria-label":"Open folder "+e.name},ico("folder"),e.name),
           e.hasProject&&h("span",{class:"badge b-ok"},"EvolveKit project"),e.isGit&&h("span",{class:"badge b-info"},"git repo"),
           h("button",{class:"sm",onclick:()=>finish(e.path),"aria-label":"Use "+e.name},"Use"))):h("div",{class:"empty"},"No sub-folders here.")),
       r.truncated&&h("div",{class:"mut"},"Only the first 300 folders are shown; paste a path below to go further."),typed,
       h("div",{class:"note",style:"margin-top:10px"},h("b",null,r.path),r.isGit?" is a git repository.":" is not a git repository yet (agents will work in a plain copy of it)."),
       h("details",null,h("summary",null,"Start a brand-new project folder here"),h("div",{class:"row",style:"margin-top:8px"},(()=>{const n=h("input",{"aria-label":"New folder name",placeholder:"my-first-project",style:"max-width:240px"});return[n,h("button",{onclick:async()=>{try{const x=await api("/api/fs/new-project",{body:{parent:r.path,name:n.value}});finish(x.project.root)}catch(e){notify(e.message,"bad",{status:e.status})}}},"Create it (a git repo with one commit)")]})())),
       h("div",{class:"row",style:"justify-content:flex-end;margin-top:12px"},h("button",{onclick:()=>finish(null)},"Cancel"),h("button",{class:"pri",id:"pick-use",onclick:()=>finish(r.path)},"Use this folder")))
    };
    m=modal("Choose your project folder",body,()=>[]);
    load(null);
  });
}
async function apiGet(path){const r=await fetch(path,{headers:{"x-evolvekit-token":TOKEN}});const j=await r.json().catch(()=>({error:"Bad response"}));if(!r.ok){const e=new Error(j.error||r.statusText);e.status=r.status;throw e}return j}
async function addProjectFlow(){
  const dir=await pickFolder();if(!dir)return null;
  try{const{project}=await api("/api/projects/add",{body:{path:dir}});state.pid=project.id;localStorage.setItem("evk.pid",project.id);await loadProjects();await loadStatus().catch(()=>{});return project}
  catch(e){notify(e.message,"bad",{status:e.status});return null}
}

/* ───────── Start here: project → team → task → watch ───────── */
const ob=(()=>{try{return JSON.parse(sessionStorage.getItem("evk.ob")||"{}")}catch{return{}}})();
const obSave=()=>{try{sessionStorage.setItem("evk.ob",JSON.stringify({team:ob.team,task:ob.task,org:ob.org,agent:ob.agent,pid:ob.pid,cap:ob.cap}))}catch{}};
const OB_STEPS=["Project","Team","Task","Watch"];
const OB_EXAMPLES=["Add a README section that explains how to run the tests","Find and list every TODO in the code, grouped by file","Write a small function that reverses a string, with a test"];
function stepper(cur){return h("ol",{class:"stepper","aria-label":"First run steps"},OB_STEPS.map((l,i)=>h("li",{class:i<cur?"done":"","aria-current":i===cur?"step":null},h("b",null,i<cur?ico("check"):String(i+1)),l)))}
function startHero(){return h("div",{class:"hero"},h("h1",null,"Let an AI team work on your project — safely"),
  h("p",null,"Pick a folder, pick a small team, tell it what to do, and watch it work. It works in its own copy, risky actions wait for your OK, and you set the spending limit before anything runs."),
  h("div",{class:"row mut"},h("span",{class:"row",style:"gap:6px"},ico("lock"),"Runs on this computer"),h("span",{class:"row",style:"gap:6px"},ico("shield"),"You approve anything risky"),h("span",{class:"row",style:"gap:6px"},ico("gauge"),"Spending cap shown first")))}
async function vStart(){
  const st=state.status,have=!!state.pid;
  if(ob.pid&&ob.pid!==state.pid){ob.team=ob.org=ob.agent=null;ob.pid=state.pid}
  // Step 0: project (and set-up, which is one click and only creates a local .agentlearn/ folder)
  if(!have||!st||!st.initialized){
    const p=st&&st.project;
    return h("div",null,startHero(),stepper(0),
     h("div",{class:"card"},h("h2",null,"1 · Choose your project"),
       !have?h("p",null,"Which folder should the team work on? Pick one — you can change it any time."):h("div",null,h("p",null,h("b",null,p.name)," (",h("span",{class:"mono"},p.root),") is not set up yet."),h("p",{class:"mut"},"Setting up creates a ",h("code",null,".agentlearn/")," folder inside it for EvolveKit's notes. Nothing else in the folder is changed, nothing leaves your computer, and “Forget” undoes it in the dashboard.")),
       h("div",{class:"row"},!have&&h("button",{class:"pri lg",id:"start-choose",onclick:async()=>{const p=await addProjectFlow();if(p)route()}},"Choose a folder…"),
        have&&h("button",{class:"pri lg",id:"start-init",onclick:async e=>{e.target.setAttribute("aria-busy","true");try{const j=await runAction("init");await waitJob(j.id);await loadProjects();await loadStatus();route()}catch{e.target.removeAttribute("aria-busy")}}},"Set up this folder"),
        have&&h("button",{onclick:async()=>{const p=await addProjectFlow();if(p)route()}},"Choose a different folder…"))),
     h("p",{class:"mut",style:"margin-top:12px"},"No project yet? In the folder picker you can create a brand-new one with “Start a brand-new project folder here”."));
  }
  const info=await api(`${base()}/start-info`);
  if(ob.org){return startWatch(info)}
  const orgs=info.orgs;
  const step=ob.team?2:1;
  const team=info.starters.find(t=>t.id===ob.team);
  const cap=ob.cap||Math.min(0.10,info.defaults.agentUsd);
  const warns=[];
  if(!info.agentCli.claude)warns.push(h("div",{class:"note bad",id:"start-no-claude"},h("b",null,"The Claude CLI was not found. "),"Agents need it to run. Install it and run ",h("code",null,"claude")," once to sign in, then restart ",h("code",null,"evolve ui")," from a terminal where ",h("code",null,"claude --version")," works. You can still look around."));
  if(!info.git.atTop||!info.git.hasCommit)warns.push(h("div",{class:"note warn"},info.git.isGit&&!info.git.hasCommit?"This repository has no commits yet, so the team will work in a plain copy of the folder.":"This folder is not a git repository, so the team will work in a plain copy of it. (Fine for a first try; git gives you reviewable branches.)"));
  if(info.isolation&&!info.isolation.available)warns.push(h("div",{class:"note warn"},"This computer has no OS sandbox available, so the team is limited by its permission rules only. ",info.isolation.warning));
  const task=h("textarea",{id:"start-task",rows:3,"aria-label":"What should the team do?",placeholder:"e.g. "+OB_EXAMPLES[0],value:ob.task||"",oninput:e=>{ob.task=e.target.value;obSave()}});
  const ck=h("input",{type:"checkbox",id:"start-ck"});
  const capSel=h("select",{id:"start-cap","aria-label":"Spending limit",style:"width:auto",onchange:e=>{ob.cap=Number(e.target.value);obSave();route(true)}},[0.05,0.10,0.25].filter(x=>x<=info.defaults.orgUsd).map(v=>h("option",{value:String(v),selected:v===cap},"$"+v.toFixed(2))));
  const go=h("button",{class:"pri lg",id:"start-go",onclick:async()=>{
      if(!team){notify("Pick a team first.","warn");return}
      if(!task.value.trim()){notify("Tell the team what to do.","warn");task.focus();return}
      if(!ck.checked){notify("Tick the box to confirm the spending limit.","warn");ck.focus();return}
      go.setAttribute("aria-busy","true");
      try{const q=await api(`${base()}/quickstart`,{body:{team:team.id,task:task.value.trim()}});
        const capUsd=Math.min(Number(capSel.value),q.startCapUsd);
        const j=await api(`${orgBase(q.org)}/actions/start`,{body:{role:q.role,task:task.value.trim(),maxBudgetUsd:capUsd,confirmCost:true,confirmedCapUsd:Math.round(capUsd*1e4)/1e4}});
        trackJob(j.job);ob.org=q.org;ob.pid=state.pid;ob.agent=null;obSave();route()}
      catch(e){go.removeAttribute("aria-busy");notify(e.message,"bad",{status:e.status})}}},"Start the run");
  return h("div",null,startHero(),stepper(step),warns,
   h("div",{class:"card"},h("h2",null,"1 · Project ",h("span",{class:"badge b-ok"},"ready")),h("div",{class:"row"},h("b",null,st.project.name),h("span",{class:"mono mut"},st.project.root),h("span",{class:"sp"}),h("button",{class:"sm",onclick:async()=>{const p=await addProjectFlow();if(p)route()}},"Change…"))),
   h("div",{class:"card",style:"margin-top:14px"},h("h2",null,"2 · Pick a team ",help("A team is a few AI roles with fixed permissions. Each role can only do what its rules allow; everything else is blocked or waits for your approval.")),
     h("div",{class:"tiles",role:"radiogroup","aria-label":"Team"},info.starters.map(t=>h("button",{class:"tile",role:"radio","aria-checked":String(ob.team===t.id),"data-team":t.id,onclick:()=>{ob.team=t.id;obSave();route(true)}},h("b",null,t.title),h("span",{class:"mut"},t.blurb),h("span",{class:"badge "+(t.changesFiles?"b-warn":"b-ok")},t.changesFiles?"can change files (in its own copy)":"read-only"))))),
   h("div",{class:"card",style:"margin-top:14px"},h("h2",null,"3 · Give it a task"),
     task,h("div",{class:"chips",style:"margin-top:8px"},h("span",{class:"mut"},"Try:"),OB_EXAMPLES.map(x=>h("button",{class:"chip",onclick:()=>{task.value=x;ob.task=x;obSave();task.focus()}},x))),
     h("div",{class:"note warn",style:"margin-top:12px"},h("b",null,"This runs a real AI agent (haiku, a small low-cost model) through your Claude login."),` It can spend up to the limit you choose; the real cost is shown afterwards. A small task like this typically costs under one cent.`),
     h("div",{class:"row",style:"margin:8px 0"},h("label",{for:"start-cap",style:"margin:0"},"Spending limit for this run"),capSel,help("The run stops if it reaches this. The team's total budget is $"+info.defaults.orgUsd+".")),
     h("label",{class:"ck",for:"start-ck"},ck,`I approve spending up to $${Number(capSel.value).toFixed(2)} on this run.`),
     h("div",{class:"row",style:"margin-top:12px"},go,!team&&h("span",{class:"mut"},"Pick a team first."))),
   orgs.length>0&&h("div",{class:"card",style:"margin-top:14px"},h("h2",null,"Or continue with an existing team"),h("div",{class:"grid"},orgs.map(o=>h("div",{class:"row"},h("a",{href:"#/orgs/"+o.id},h("b",null,o.name)),h("span",{class:"badge "+(STATE_CLS[o.state]||"")},o.state),o.pendingApprovals>0&&h("a",{class:"badge b-warn",href:"#/inbox"},o.pendingApprovals+" waiting for you"))))));
}
/* Step 4: the live run, in plain words, with approvals inline. */
function plainStatus(a,pending){
  if(!a)return{text:"Getting ready…",cls:"b-info",busy:true};
  if(pending.some(p=>p.agent===a.id&&p.status==="pending"))return{text:"Waiting for you",cls:"b-warn",busy:false};
  switch(a.status){case"starting":return{text:"Starting up…",cls:"b-info",busy:true};case"running":return{text:"Working…",cls:"b-info",busy:true};case"done":return{text:"Finished",cls:"b-ok"};case"budget":return{text:"Stopped at its spending limit",cls:"b-warn"};case"timeout":return{text:"Stopped: ran out of time",cls:"b-warn"};case"killed":return{text:"Stopped by you",cls:"b-bad"};default:return{text:"Did not finish",cls:"b-bad"}}
}
function startWatch(info){
  const wrap=h("div",null);let timer=null;
  const draw=async()=>{
    if(!document.contains(wrap)){clearInterval(timer);return}
    let d;try{d=await api(orgBase(ob.org))}catch(e){wrap.replaceChildren(errorBox(e,()=>route()));return}
    const a=d.agents.slice(-1)[0];if(a&&!ob.agent){ob.agent=a.id;obSave()}
    const pend=d.approvals.filter(x=>x.status==="pending").map(x=>({...x,org:{id:d.org.id,name:d.org.name},project:{id:state.pid,name:state.status.project.name},agentTask:a?a.task:""}));
    const ps=plainStatus(a,pend);const live=a&&(a.status==="running"||a.status==="starting");const spent=a?(a.costUsd!=null?a.costUsd:(a.liveUsd||0)):0;const capUsd=a?a.reservedUsd:0;
    const finished=a&&!live;
    const sig=JSON.stringify([a&&a.status,a&&a.feed.length,a&&a.summary,a&&a.error,spent,pend.map(p=>p.id),d.summary.state]);
    if(sig===wrap.dataset.sig&&wrap.firstChild)return;
    const focusKeep=document.activeElement&&wrap.contains(document.activeElement)&&/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
    const parts=[startHero(),stepper(finished?4:3),
     h("div",{class:"card runpanel",id:"watch"},h("div",{class:"status-line","aria-live":"polite"},ps.busy&&h("span",{class:"spin","aria-hidden":"true"}),h("span",{class:"badge "+ps.cls,id:"watch-status",style:"font-size:15px;padding:4px 14px"},ps.text),h("span",{class:"mut"},a?`${a.id} · ${spent?money(spent):"$0"} of ${money(capUsd)} limit`:"")),
       a&&h("div",{class:"bar",role:"progressbar","aria-label":"Share of the spending limit used","aria-valuemin":"0","aria-valuemax":"100","aria-valuenow":String(Math.round(Math.min(100,spent/(capUsd||1)*100)))},h("i",{style:`width:${Math.min(100,spent/(capUsd||1)*100)}%`})),
       h("div",null,h("b",null,"Task: "),ob.task||(a?a.task:"")),
       a&&a.feed.length>0&&h("div",null,h("b",null,"What it is doing"),h("div",{class:"feed",id:"watch-feed",role:"log"},a.feed.slice(-12).map(f=>h("div",null,ico(f.kind==="tool"?"tool":"msg"),oneLine(f.text,160))))),
       !a&&h("div",{class:"mut"},"The agent is being set up in its own copy of your project…"),
       a&&a.error&&h("div",{class:"note bad"},h("b",null,"It stopped with an error: "),a.error,h("ul",null,friendly(a.error).tips.map(t=>h("li",null,t)))),
       live&&h("div",{class:"row"},h("button",{onclick:()=>orgAction(ob.org,"stop").catch(()=>{})},"Stop after this"),h("button",{class:"danger",onclick:()=>killDialog(ob.org,d)},"Stop everything now"))),
     pend.length>0&&h("div",{class:"card",style:"margin-top:14px"},h("h2",null,"It is waiting for you"),h("div",{class:"grid"},pend.map(p=>approvalCard(p,{onDone:()=>setTimeout(draw,400)})))),
     finished&&h("div",{class:"card",style:"margin-top:14px",id:"watch-done"},h("h2",{class:"row",style:"gap:8px"},a.status==="done"?[ico("check"),"Done"]:"Run ended"),
       a.summary&&h("div",null,h("b",null,"What the agent said"),h("pre",null,a.summary)),
       a.status==="done"&&a.branch||a.sandbox&&a.sandbox.branch?h("div",{class:"note ok"},h("b",null,"Its work is on a separate branch: "),h("code",null,(a.branch||a.sandbox.branch)),". Nothing in your project was changed. Review it with ",h("code",null,`git diff HEAD...${a.branch||a.sandbox.branch}`),a.sandbox&&a.sandbox.mode==="clone"?[" — first bring it into your project: ",h("button",{class:"sm",id:"watch-collect",title:"A git fetch only: it adds the branch to your repository and merges nothing.",onclick:async e=>{e.target.setAttribute("aria-busy","true");try{await orgAction(ob.org,"collect",{agent:a.id})}catch{}e.target.removeAttribute("aria-busy")}},"Bring it into my project (review only)")]:"."):a.sandbox&&a.sandbox.mode==="copy"?h("div",{class:"note"},"It worked in a plain copy of your folder, so your own files were not changed."):null,
       h("p",{class:"mut"},"Real cost: ",h("b",null,a.costUsd!=null?money(a.costUsd):"measuring…"),a.costKind&&a.costKind!=="actual"?` (${a.costKind})`:"",". Total spent by this team: "+money(d.spend.actualUsd)+" of $"+d.org.budget.orgUsd+"."),
       h("div",{class:"row"},h("a",{class:"badge b-acc",style:"font-size:13px;padding:5px 14px",href:"#/traces/org/"+ob.org+"/"+a.id},"See exactly what it did"),h("a",{class:"badge b-acc",style:"font-size:13px;padding:5px 14px",href:"#/orgs/"+ob.org},"Open the team page"),h("span",{class:"sp"}),h("button",{class:"pri",id:"start-again",onclick:()=>{ob.org=ob.agent=null;ob.task="";obSave();route()}},"Give it another task")))];
    if(!focusKeep){wrap.replaceChildren(...parts.filter(Boolean));wrap.dataset.sig=sig;a11yFix(wrap)}
    if(finished){clearInterval(timer);if(!ob.notified){ob.notified=a.id;notify(`${a.id} finished (${ps.text.toLowerCase()}), cost ${a.costUsd!=null?money(a.costUsd):"–"}.`,a.status==="done"?"ok":"warn",{link:"#/start",linkText:"See the result"})}}
  };
  draw();timer=setInterval(()=>{if(!document.hidden)draw()},1800);stopOrgPollHook(()=>clearInterval(timer));
  return wrap;
}
let uxCleanup=null;function stopOrgPollHook(f){uxCleanup=f}

/* ───────── plain-language explainers + one switch ───────── */
function plainPlateau(p,sv){
  if(!p)return"No score yet.";
  const r=p.reason||"";
  if(/reached/.test(r))return`Goal reached: ${sv&&sv.metric?sv.metric.name:"the score"} is at ${p.curMean!=null?(p.curMean*100).toFixed(0)+"%":"its target"}. Nothing needs fixing.`;
  if(/still improving/.test(r))return`Getting better: ${p.prevMean!=null?(p.prevMean*100).toFixed(0)+"% → "+(p.curMean*100).toFixed(0)+"%":r}.`;
  if(/need \d+ points/.test(r)){const m=r.match(/need (\d+) points since the last change, have (\d+)/);return m?`Not enough data yet: the coach needs ${m[1]} finished tasks since the last change and has ${m[2]}.`:r}
  if(p.plateau)return`Stuck: ${p.prevMean!=null?(p.prevMean*100).toFixed(0)+"% → "+(p.curMean*100).toFixed(0)+"%":"no progress"} lately. The coach may propose a change for you to approve.`;
  return r;
}
function explainRows(d){
  const v=d.vce,c=v.config,t=v.reviewTotals,cl=v.byClass,sv=c.supervisor;
  const on=b=>h("span",{class:"badge "+(b?"b-ok":"")},b?"on":"off");
  const nFault=cl.agent_fault||0,nNot=(cl.environment||0)+(cl.harness||0)+(cl.infeasible||0),nOk=cl.success||0;
  return h("div",{class:"explain",id:"vce-explain"},
   h("div",null,h("h3",null,ico("search"),"Reviewer ",on(c.verify.critic.enabled),help("Technically: an independent critic (a second model call with no tools) that only sees the task and the change, never the author's reasoning.")),
     h("p",null,"A second AI that did not write the change reads it and says “accept” or “fix these things” before the task counts as done."),
     h("div",{class:"res"},t.n?`So far: looked at ${t.n} change(s) — accepted ${t.accept}, asked for fixes ${t.revise}${t.error?`, ${t.error} could not be judged`:""}. Cost ${money(t.usd)}.`:c.verify.critic.enabled?"Nothing reviewed yet.":"Off: a task counts as done when the agent finishes without an error.")),
   h("div",null,h("h3",null,ico("flask"),"Failure sorting ",on(c.curation.enabled),help("Technically: curation. Rules (no model call) put each failed run in a class: agent fault, environment, harness, flaky, infeasible, judge noise.")),
     h("p",null,"When a task fails, EvolveKit sorts out whose fault it was, so only real mistakes are learned from, and shows the agent a few similar past successes."),
     h("div",{class:"res"},Object.keys(cl).length?`So far: ${nOk} succeeded, ${nFault} were the agent's own mistake, ${nNot} were not its fault (broken setup or an impossible task).`:c.curation.enabled?"Nothing sorted yet.":"Off: every failure is treated the same.")),
   h("div",null,h("h3",null,ico("compass"),"Coach ",on(sv.enabled),help("Technically: the supervisor. It watches one score, detects a plateau, and only PROPOSES a team change into the approval queue.")),
     h("p",null,"Watches one score (like “tasks done”). If it stops improving, the coach suggests a change to the team. It can never widen permissions and nothing happens until you approve."),
     h("div",{class:"res"},sv.enabled?plainPlateau(v.plateau,sv):"Off: the team stays as you built it.")))
}
function vceSwitchRow(id,d){
  const v=d.vce,pr=v.preview,all=pr.enabled;
  const apply=async on=>{try{await api(`${orgBase(id)}/vce-switch`,{body:{on}});notify(on?"Checks are on for this team.":"Checks are off for this team.","ok");route(true)}catch(e){notify(e.message,"bad",{status:e.status})}};
  const sw=h("button",{class:"switch",id:"vce-switch",role:"switch","aria-checked":String(all),onclick:()=>{if(all)apply(false);else vceConfirm(id,d,pr,()=>apply(true))}},h("span",{class:"track","aria-hidden":"true"}),h("span",null,all?"Quality checks are ON":"Quality checks are OFF"));
  return h("div",{class:"row",style:"margin:8px 0 4px"},sw,h("span",{class:"mut",id:"vce-cost-line"},all?`Adds up to ${money(pr.perTaskMaxUsd.on-pr.perTaskMaxUsd.off)} per task at most (typically about +${pr.typical.extraPercent}%).`:`Turning it on adds up to ${money(pr.perTaskMaxUsd.on-pr.perTaskMaxUsd.off)} per task at most (typically about +${pr.typical.extraPercent}%).`),help("One switch for Reviewer + Failure sorting + Coach. Use the details below to set each one separately."))
}
function vceConfirm(id,d,pr,go){
  modal("Turn on quality checks for this team?",h("div",{id:"vce-confirm"},
    h("p",null,"Three things switch on together: a ",h("b",null,"reviewer")," for every change, ",h("b",null,"failure sorting"),", and a ",h("b",null,"coach")," that can propose team changes (which you approve or reject)."),
    h("table",null,h("thead",null,h("tr",null,["","Checks off","Checks on"].map(x=>h("th",null,x)))),h("tbody",null,
      h("tr",null,h("td",null,"Most one task can cost"),h("td",{id:"vce-pre-off"},money(pr.perTaskMaxUsd.off)),h("td",{id:"vce-pre-on"},money(pr.perTaskMaxUsd.on))),
      h("tr",null,h("td",null,`Most the ${pr.openTasks||0} open task(s) can cost`),h("td",null,money(pr.boardMaxUsd.off)),h("td",null,money(pr.boardMaxUsd.on))))),
    h("p",{class:"mut"},`These are hard limits, also capped by what is left of the team budget (${money(pr.orgRoomUsd)}). Reviews allowed per task: up to ${pr.rounds}, each capped at ${money(pr.reviewMaxUsd)}.`),
    h("div",{class:"note"},h("b",null,"What to expect: "),pr.typical.basis," "),
    h("p",{class:"mut"},pr.free.join(" "))),
   close=>[h("button",{onclick:close},"Cancel"),h("button",{class:"pri",id:"vce-confirm-go",onclick:()=>{close();go()}},"Turn on")])
}
/* one line per agent in the run list, from what the reviewer and the sorter said about it */
function agentVceNote(a,v){
  const r=v.reviews.filter(x=>x.agent===a.id),c=v.curation.find(x=>x.agent===a.id);if(!r.length&&!c)return null;
  const last=r[0];
  return h("div",{class:"mut",style:"margin:4px 0"},last&&h("span",null,ico("search")," Reviewer: ",last.verdict==="accept"?"accepted this change":last.verdict==="revise"?"asked for fixes"+(last.issues[0]?` — “${oneLine(last.issues[0].text,90)}”`:""):"could not decide"," "),c&&h("span",null,ico("flask")," Sorted as: ",c.class.replace("_"," ")," (",c.actionable?"the agent's own mistake":"not the agent's fault",")"))
}
function branchesCard(id,d){
  const b=d.branches;if(!b||!b.total)return null;
  const run=async(includeUnmerged)=>{try{await orgAction(id,"clean",{branches:true,...(includeUnmerged?{includeUnmerged:true,confirm:true}:{})})}catch{}};
  const ck=h("input",{type:"checkbox"});
  return h("div",{class:"note",id:"branch-cleanup",style:"margin-top:10px"},h("b",null,`${b.total} leftover branch(es) from finished agents. `),`${b.merged} already merged (safe to delete)${b.unmerged?`, ${b.unmerged} with work that was never merged`:""}.`,
    h("div",{class:"row",style:"margin-top:6px"},h("button",{class:"sm",id:"btn-clean-branches",disabled:!b.merged,onclick:()=>run(false)},"Clean up merged branches"),
      b.unmerged>0&&h("button",{class:"sm danger",id:"btn-clean-unmerged",onclick:()=>modal("Delete branches with unmerged work?",h("div",null,h("p",null,"These branches hold agent work that is not in your main branch. Deleting them throws that work away for good:"),h("ul",null,b.list.filter(x=>!x.merged).map(x=>h("li",null,h("code",null,x.name)," — ",x.ahead," commit(s) only here"))),h("label",{class:"ck"},ck,"Yes, delete them; I do not need that work.")),close=>[h("button",{onclick:close},"Keep them"),h("button",{class:"danger",onclick:()=>{if(!ck.checked){notify("Tick the confirmation first.","warn");return}close();run(true)}},"Delete unmerged branches")])},"Delete the unmerged ones too…")));
}

/* ───────── page chrome: nav, top bar, announcements, accessibility fixes ───────── */
const NAV=[
  ["Learn",[["overview","Overview"],["trajectories","Sessions"],["lessons","Lessons"],["skills","Skills"],["evaluations","Tests"]]],
  ["Teams",[["start","Start a run"],["orgs","Teams"],["traces","Runs"],["inbox","Approvals"]]],
  ["Project",[["audit","Audit log"]]]];
const VIEW_TITLES={start:"Start a run",orgs:"Teams",inbox:"Approvals",traces:"Runs",lessons:"Lessons",skills:"Skills",evaluations:"Tests",trajectories:"Sessions",overview:"Overview",audit:"Audit log"};
function buildNav(counts){
  const cur=location.hash.replace(/^#\//,"").split("/")[0]||"start";const pend=(state.inbox&&state.inbox.pending||[]).length;const frag=[];
  for(const[g,items]of NAV){frag.push(h("div",{class:"group",role:"presentation"},g));
    for(const[k,l]of items){const n=k==="inbox"?pend:counts[k];frag.push(h("a",{href:"#/"+k,id:"nav-"+k,class:cur===k?"on":"","aria-current":cur===k?"page":null},l,(n!=null)&&h("span",{class:"n"+(k==="inbox"&&n?" warn":""),hidden:k==="inbox"&&!n},n)))}}
  return frag;
}
/* phones: an ink bar with the four most used places; "More" opens the drawer with everything */
const TABS=[["overview","Overview","home"],["skills","Skills","fills"],["evaluations","Tests","staff"],["inbox","Approvals","shield"]];
function buildTabbar(){
  const cur=location.hash.replace(/^#\//,"").split("/")[0]||"start";const pend=(state.inbox&&state.inbox.pending||[]).length;
  return[...TABS.map(([k,l,i])=>h("a",{href:"#/"+k,id:"tab-"+k,class:cur===k?"on":"","aria-current":cur===k?"page":null},ico(i),l,k==="inbox"&&pend?h("span",{class:"n"},pend):null)),
    h("button",{type:"button",id:"tab-more","aria-label":"More pages",onclick:()=>document.getElementById("menu")?.click()},ico("menu"),"More")];
}
function announce(view){
  const t=VIEW_TITLES[view]||view;const top=document.getElementById("crumb");if(top)top.textContent=t;
  const sr=document.getElementById("sr");if(sr)sr.textContent=t+" page loaded";
  document.title=((state.inbox&&state.inbox.pending||[]).length?`(${state.inbox.pending.length}) `:"")+t+" — EvolveKit";
  const p=document.getElementById("topproj");if(p)p.textContent=(state.projects.find(x=>x.id===state.pid)||{}).root||"";
}
/* make mouse-only rows reachable by keyboard, and name any control that only has a placeholder */
function a11yFix(root){
  root.querySelectorAll("tr.click,.item,.skill").forEach(e=>{if(e.dataset.kb)return;e.dataset.kb="1";e.tabIndex=0;e.setAttribute("role","link");
    e.addEventListener("keydown",ev=>{if((ev.key==="Enter"||ev.key===" ")&&ev.target===e){ev.preventDefault();e.click()}})});
  root.querySelectorAll("input:not([type=checkbox]):not([type=radio]),select,textarea").forEach(e=>{
    if(e.getAttribute("aria-label")||e.getAttribute("aria-labelledby")||(e.labels&&e.labels.length))return;
    const lab=e.getAttribute("placeholder")||e.getAttribute("title")||(e.previousElementSibling&&e.previousElementSibling.tagName==="LABEL"?e.previousElementSibling.textContent:"");
    if(lab)e.setAttribute("aria-label",lab)});
  root.querySelectorAll("label:not([for])").forEach(l=>{const c=l.nextElementSibling;if(c&&/^(INPUT|SELECT|TEXTAREA)$/.test(c.tagName)){if(!c.id)c.id="f"+Math.random().toString(36).slice(2,8);l.setAttribute("for",c.id)}});
  root.querySelectorAll("table").forEach(t=>{if(!t.getAttribute("role")&&!t.closest("[role=table]"))t.setAttribute("role","table")});
}
function uxInit(){
  themeApply(themeGet());
  document.getElementById("theme")?.addEventListener("click",()=>themeApply(THEMES[(THEMES.indexOf(themeGet())+1)%3]));
  document.getElementById("bell")?.addEventListener("click",e=>{e.stopPropagation();openBell()});
  document.addEventListener("click",e=>{const p=document.getElementById("bell-pop");if(p&&!p.contains(e.target)&&e.target.id!=="bell")closeBell()});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"){closeBell();document.body.classList.remove("menu-open");document.getElementById("menu")?.setAttribute("aria-expanded","false")}});
  const menu=document.getElementById("menu");const toggle=open=>{document.body.classList.toggle("menu-open",open);menu?.setAttribute("aria-expanded",String(open))};
  menu?.addEventListener("click",()=>toggle(!document.body.classList.contains("menu-open")));
  document.querySelector(".scrim")?.addEventListener("click",()=>toggle(false));
  window.addEventListener("hashchange",()=>toggle(false));
  startPolling();
}

/* a job's command line in words, for toasts */
function plainJob(cmd){
  const c=String(cmd);
  const m=[[/org collect/,"The agent's branch is now in your project for review"],[/org start/,"The agent was started"],[/org stop/,"The team will stop after its current task"],[/org kill/,"Everything was stopped"],[/org clean/,"Clean-up finished"],[/org approve/,"Approval recorded"],[/org reject/,"Rejection recorded"],[/(^|\s)init(\s|$)/,"The project is set up"]];
  for(const[r,t]of m)if(r.test(c))return t;
  return c.length>60?c.slice(0,60)+"…":c;
}
