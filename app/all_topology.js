"use strict";

let activeAllTopology;
function closeAllTopology(){
  activeAllTopology?.disconnect();
  activeAllTopology=null;
}

const atlasProtocol={cdp:"CDP",eigrp:"EIGRP",ospf:"OSPF",default:"Default route",peer:"Unknown peers"};
function atlasText(tag,value,css){
  const element=document.createElement(tag);element.textContent=value;if(css)element.className=css;
  return element;
}


function mountAllTopology(root){
  closeAllTopology();
  root.className="site-topology global-topology";
  root.innerHTML='<div class="net-panel"><div class="net-bar">'+
    '<label class="atlas-scope">Site <select data-site-scope aria-label="Topology site"></select></label><button data-all-sites>All sites</button>'+
    '<div class="net-search"><input type="search" data-find aria-label="Find site or device" placeholder="Site, hostname or IP" autocomplete="off"><div class="net-search-results" data-options hidden></div></div>'+
    '<div class="net-actions"><button data-reload>Refresh data</button><button data-fold>Collapse all</button><button data-minus aria-label="Zoom out">−</button><output></output><button data-plus aria-label="Zoom in">+</button><button data-fit>Fit to Screen</button><button data-full>Full screen</button></div></div>'+
    '<div class="net-bar atlas-tools"><div class="net-segment">'+
    '<button data-mode="combined" aria-pressed="true">Combined</button><button data-mode="physical" aria-pressed="false">Physical (CDP)</button><button data-mode="routing" aria-pressed="false">Routing</button></div>'+
    '<div class="net-actions atlas-layers">'+Object.entries(atlasProtocol).map(([key,text])=>'<label><input type="checkbox" data-layer="'+key+'" checked>'+text+'</label>').join("")+'</div>'+
    '<button class="net-primary" data-path aria-expanded="false">Trace path</button></div>'+
    '<div class="net-bar atlas-trace" hidden><label>From <select data-from></select></label><button data-swap aria-label="Swap sites">⇄</button><label>To <select data-to></select></label><button class="net-primary" data-run>Find path</button><button data-exit>Close trace</button><span>Saved adjacency only. Traffic may follow a different route.</span></div>'+
    '<div class="net-snapshot" data-total role="status"></div>'+
    '<div class="net-legend"><div class="net-key"><span><i class="line-key"></i>Both sides</span><span><i class="line-key one"></i>One side</span><span class="at-default">➜ Default next hop</span></div><button data-isolated>No matched inter-site links</button></div>'+
    '<div class="atlas-split">'+
    '<div class="atlas-stage"><div class="atlas-viewport"><div class="atlas-space"><div class="atlas-world"><svg aria-label="Site connections"></svg><div class="atlas-cards"></div></div></div></div><button class="atlas-mini" aria-label="Move diagram view"><svg></svg></button></div>'+
    '<div class="atlas-info" aria-live="polite" hidden></div></div></div>';
  const find=s=>root.querySelector(s),view=find(".atlas-viewport"),world=find(".atlas-world"),space=find(".atlas-space");
  const drawing=find(".atlas-world>svg"),cards=find(".atlas-cards"),mini=find(".atlas-mini svg"),info=find(".atlas-info");
  const search=find("[data-find]"),options=find("[data-options]"),expanded=new Set(),submaps=new Map();
  const ns="http://www.w3.org/2000/svg";
  function shape(parent,tag,attrs){
    const e=document.createElementNS(ns,tag);
    for(const key in attrs)e.setAttribute(key,attrs[key]);parent.append(e);return e;
  }
  let request=0,sites=[],bySite=new Map(),devices=new Map(),pairs=[],plan,scale=1,selected="",chosen=null,drag=null,dead=false;
  let raw=null,mode="combined",allPairs=[],visible=[],trace=null,unknown=[],ignored=[],chosenRow=null;
  let worker=null,generation=0,pending=false;
  try{worker=new Worker("/topology_layout.js");}catch{}
  const title=k=>bySite.get(k)?.label||"Unknown";
  const from=find("[data-from]"),to=find("[data-to]"),traceBar=find(".atlas-trace");
  const layer=p=>{const b=find('[data-layer="'+p+'"]');return b.checked&&!b.disabled;};
  const endpoints=p=>[p.a,p.b];
  const scope=find("[data-site-scope]");
  let siteKey=null;
  function pickSite(key,device=""){
    siteKey=key;
    if(key) rememberedTopologySite=key;
    expanded.clear();
    if(device) expanded.add(key);
    selected=key;chosen=null;trace=null;scale=device ? .8 : 1;
    traceBar.hidden=true;
    find("[data-path]").setAttribute("aria-expanded","false");
    rebuild(false,device);
  }
  scope.onchange=()=>pickSite(scope.value);
  find("[data-all-sites]").onclick=()=>pickSite("");
  function center(key){
    const b=plan?.boxes.get(key);if(!b)return;
    view.scrollLeft=(b.x+b.w/2)*scale-view.clientWidth/2;
    view.scrollTop=b.h*scale>view.clientHeight?(b.y-12)*scale:(b.y+b.h/2)*scale-view.clientHeight/2;
  }
  function viewport(){
    if(!plan)return;
    const frame=mini.querySelector(".window");
    if(!frame)return;
    frame.setAttribute("x",view.scrollLeft/scale);frame.setAttribute("y",view.scrollTop/scale);
    frame.setAttribute("width",Math.min(plan.width,view.clientWidth/scale));
    frame.setAttribute("height",Math.min(plan.height,view.clientHeight/scale));
  }
  function zoom(to,px=view.clientWidth/2,py=view.clientHeight/2){
    if(!plan)return;
    const x=(view.scrollLeft+px)/scale,y=(view.scrollTop+py)/scale;
    scale=Math.min(2.2,Math.max(.005,to));
    const mx=trace?Math.max(0,(view.clientWidth-plan.width*scale)/2):0;
    const my=trace?Math.max(0,(view.clientHeight-plan.height*scale)/2):0;
    world.style.transform="translate("+mx+"px,"+my+"px) scale("+scale+")";
    space.style.width=Math.ceil(plan.width*scale+mx*2)+"px";space.style.height=Math.ceil(plan.height*scale+my*2)+"px";
    view.scrollLeft=x*scale-px;view.scrollTop=y*scale-py;
    find("output").value=Math.round(scale*100)+"%";viewport();
  }
  function action(text,fn,css=""){
    const b=atlasText("button",text,css);b.onclick=fn;return b;
  }
  function describe(row){
    const d=atlasText("section","","atlas-evidence");
    const bilateral=Object.keys(row.seen).length===2;
    const label=atlasProtocol[row.protocol];
    d.append(atlasText("strong",label+" · "+(bilateral?"Both sides":"One side"),"at-"+row.protocol));
    const device=id=>{const d=devices.get(id);return (d?.name||d?.ip||"Unknown peer")+(d?.role?" · "+d.role:"");};
    const end=(site,id,port,ip)=>title(site)+" / "+device(id)+"  "+(port||"Interface unknown")+(ip?" · "+ip:"");
    d.append(atlasText("p",end(row.a,row.from,row.local,row.reverse?.peer)),
      atlasText("p",(row.protocol==="default"?"→ ":"↔ ")+(row.reason?row.peer+" · "+row.reason:end(row.b,row.to,row.remote,row.peer))));
    const fields=[row.asn&&"AS "+row.asn,row.state,row.vrf&&"VRF "+row.vrf,row.via&&"0.0.0.0/0 via "+row.via].filter(Boolean);
    if(fields.length)d.append(atlasText("small",fields.join(" · ")));
    const log=atlasText("details","");
    log.append(atlasText("summary","Collection evidence"));
    for(const [key,t] of Object.entries(row.seen)){
      const item=key===row.a?row:row.reverse;
      log.append(atlasText("p",title(key)+" · "+timeText(t)),
        atlasText("code",(row.commands?.[key]||item?.command||"show cdp neighbors")+(item?.line?" · line "+item.line:"")));
    }
    if(row.addressTime)log.append(atlasText("p","Peer address observed "+timeText(row.addressTime)));
    d.append(log);
    return d;
  }
  function inspect(pair,row=null){
    if(!pair)return;
    chosen=pair;chosenRow=row||pair.primary||pair.links[0];selected=pair.a;
    highlight();
  }
  function highlight(){
    const group=chosen?[chosen]:trace?trace.steps?trace.steps.map(x=>x.pair):pairs:pairs.filter(p=>p.a===selected||p.b===selected);
    const active=new Set([selected,...group.flatMap(endpoints)]);
    if(trace){active.add(trace.from);active.add(trace.to);}
    for(const el of cards.querySelectorAll(".atlas-site")){
      el.classList.toggle("active",selected===el.dataset.siteKey||!!trace&&active.has(el.dataset.siteKey));
      el.classList.toggle("muted-site",!!selected&&!active.has(el.dataset.siteKey));
    }
    for(const p of pairs){
      if(!p.el)continue;
      p.el.classList.toggle("lit",!!selected&&group.includes(p));
      p.el.classList.toggle("quiet",!!selected&&!group.includes(p));
      const evidence=p===chosen&&chosenRow?chosenRow:trace?.steps?.find(h=>h.pair===p)?.via||p.primary;
      if(evidence){
        p.el.style.setProperty("--tone","var(--at-"+evidence.protocol+")");
        p.el.classList.toggle("single",Object.keys(evidence.seen).length!==2);
      }
    }
    info.replaceChildren();
    info.hidden=!selected&&!trace;
    if(info.hidden)return;
    const clear=()=>{selected="";chosen=null;chosenRow=null;if(trace){trace=null;rebuild(false);}else highlight();};
    const heading=atlasText("div","","atlas-heading");
    heading.append(atlasText("strong",chosen?"Link details":trace?"Trace path":"Site details"),action("×",clear));
    heading.lastChild.setAttribute("aria-label","Close details");info.append(heading);
    if(trace){
      const found=trace.steps!==null;
      info.append(atlasText("h3",found?trace.steps.length+(trace.steps.length===1?" site link found":" site links found"):"Path incomplete",found?"at-eigrp":"at-default"));
      info.append(atlasText("p",found?[trace.from,...trace.steps.map(s=>s.to)].map(title).join(" → "):title(trace.from)+" → "+title(trace.to)+" · No complete path in this view."));
      if(found)for(const step of trace.steps){
        info.append(action(title(step.from)+" → "+title(step.to)+" · "+atlasProtocol[step.via.protocol],()=>inspect(step.pair,step.via),"atlas-hop"));
      }
      else for(const key of [trace.from,trace.to]){
        const rows=unknown.filter(r=>r.a===key);
        if(rows.length)info.append(atlasText("strong",title(key)+" · Unmatched peers"));
        for(const row of rows)info.append(describe(row));
      }
    }
    if(chosen){
      info.append(atlasText("h3",title(chosen.a)+" ↔ "+title(chosen.b)));
      const tabs=atlasText("div","","atlas-tabs");
      chosen.links.forEach((row,i)=>{
        const label=atlasProtocol[row.protocol]+(chosen.links.filter(l=>l.protocol===row.protocol).length>1?" "+(i+1):"");
        const b=action(label,()=>inspect(chosen,row),"at-"+row.protocol);
        b.setAttribute("aria-pressed",String(row===chosenRow));tabs.append(b);
      });
      info.append(tabs,describe(chosenRow));
      if(trace)info.append(action("Back to path",()=>{chosen=null;chosenRow=null;selected=trace.from;highlight();}));
    }else if(!trace&&bySite.has(selected)){
      const here=bySite.get(selected);
      info.append(atlasText("h3",here.label));
      if(!here.peer)info.append(atlasText("p",here.devices.length+" devices · "+group.length+(group.length===1?" connection":" connections")));
      for(const pair of group){
        const peer=pair.a===selected?pair.b:pair.a;
        info.append(action(title(peer)+" · "+[...new Set(pair.links.map(l=>atlasProtocol[l.protocol]))].join(" + "),()=>inspect(pair),"atlas-hop"));
      }
      for(const row of ignored.filter(r=>r.a===selected))info.append(describe(row));
    }
    info.scrollTop=0;
  }
  function focus(key){
    if(!bySite.get(key)?.peer)return pickSite(key);
    if(trace){trace=null;selected=key;chosen=null;rebuild(false);return;}
    selected=key;chosen=null;if(scale<.5)zoom(.85);highlight();center(key);
  }
  function expand(key,device=""){
    if(device && (trace || (siteKey && siteKey!==key)))return pickSite(key,device);
    const returnToMap=Boolean(trace);
    trace=null;
    const was=expanded.has(key);
    if(was&&!device)expanded.delete(key);else expanded.add(key);
    selected=key;chosen=null;
    if(returnToMap)rebuild(false,device);else render(key,device);
    if(expanded.has(key))zoom(Math.min(1,Math.max(.56,Math.min((view.clientWidth-45)/940,(view.clientHeight-24)/730))));
    else if(scale<.5)zoom(.85);
    center(key);
  }
  function render(key="",device=""){
    const id=++generation;
    const payload={id,startKey:trace?.from||siteKey||"",sites:visible.map(s=>({key:s.key})),pairs:pairs.map(p=>({a:p.a,b:p.b})),expanded,previous:plan?.boxes||new Map()};
    function complete(next){
      if(dead||id!==generation)return;
      const initial=!plan;pending=false;plan=next;
      draw(key,device);
      if(trace || (siteKey && !expanded.size && !device && visible.length<=8)){fit();return;}
      if(key&&plan.boxes.has(key))center(key);
      else if(initial&&plan.boxes.size){
        const hub=plan.boxes.values().next().value;
        view.scrollTop=Math.max(0,(hub.y+hub.h/2)*scale-view.clientHeight*.45);
      }
    }
    const fallback=()=>complete(arrangeSites(payload.sites,payload.pairs,expanded,payload.previous,payload.startKey));
    if(!worker||visible.length<40){if(worker)worker.onmessage=null;fallback();return;}
    pending=true;
    worker.onerror=()=>{worker?.terminate();worker=null;fallback();};
    worker.onmessage=event=>{if(event.data.id===id)complete(event.data.plan);};
    worker.postMessage(payload);
  }
  function fit(){
    if(!plan)return;
    zoom(Math.min(1,view.clientWidth/plan.width,view.clientHeight/plan.height));view.scrollTo(0,0);
  }
  function draw(key,device){
    const {width,height,boxes,adjacent,isolated,boundary}=plan;
    world.style.width=width+"px";world.style.height=height+"px";
    drawing.setAttribute("width",width);drawing.setAttribute("height",height);drawing.replaceChildren();
    mini.setAttribute("viewBox","0 0 "+width+" "+height);mini.replaceChildren();
    for(const [id,child] of submaps)if(!expanded.has(id)){child.disconnect();submaps.delete(id);}
    const old=new Map([...cards.children].map(el=>[el.dataset.siteKey,el]));
    for(const [id,el] of old)if(!boxes.has(id))el.remove();
    if(isolated.length){
      const label=document.createElement("strong");label.className="atlas-line";label.style.top=boundary+"px";label.textContent="No matched inter-site links · "+isolated.length;cards.append(label);
    }
    find("[data-isolated]").disabled=!isolated.length;
    for(const [id,b] of boxes){
      const site=bySite.get(id),open=expanded.has(id)&&!site.peer;
      let shell=old.get(id);
      if(!shell){
        shell=document.createElement("article");shell.className="atlas-site";shell.dataset.siteKey=id;
        shell.innerHTML='<button class="atlas-toggle"></button>';
        shell.firstElementChild.onclick=()=>expand(id);cards.append(shell);
      }
      Object.assign(shell.style,{left:b.x+"px",top:b.y+"px",width:b.w+"px",height:b.h+"px"});
      shell.classList.toggle("expanded",open);
      const btn=shell.firstElementChild;
      btn.setAttribute("aria-expanded",String(open));
      shell.classList.toggle("atlas-unknown",!!site.peer);
      btn.onclick=()=>site.peer?inspect(pairs.find(p=>p.a===id||p.b===id)):expand(id);
      btn.innerHTML='<strong>'+esc(site.label)+'</strong><span>'+(site.peer?"?":open?"−":"+")+'</span><small>'+
        (site.peer?"Unknown peer · "+esc(site.vrf):site.devices.length+(site.devices.length===1?' device':' devices')+' · '+site.reported+' with CDP')+
        '</small><small>'+(site.peer?esc(site.reason):adjacent.get(id).size+(adjacent.get(id).size===1?" visible connection":" visible connections"))+'</small>';
      btn.title=site.label+(site.latest?" · Latest CDP "+timeText(site.latest):"");
      if(open&&!submaps.has(id)){
        const panel=document.createElement("div");panel.className="atlas-inner";shell.append(panel);
        submaps.set(id,mountSiteTopology(panel,id,sub=>{if(device&&key===id)sub.reveal(device);}));
      }else if(open&&key===id&&device)submaps.get(id).reveal(device);
      else if(!open)shell.querySelector(".atlas-inner")?.remove();
      shape(mini,"rect",{x:b.x,y:b.y,width:b.w,height:b.h,fill:adjacent.get(id).size?"var(--accent)":"var(--muted)"});
    }
    shape(mini,"rect",{class:"window",fill:"none",stroke:"var(--text)","stroke-width":Math.max(width,height)/80});
    const slots=new Map();
    for(const pair of pairs){
      const a=boxes.get(pair.a),b=boxes.get(pair.b);
      [pair.left,pair.right]=a.x<=b.x?[a,b]:[b,a];
      for(const s of ["left","right"]){
        const host=pair[s],side=s==="left"||a.x===b.x?"out":"in",id=side+host.id;
        if(!slots.has(id))slots.set(id,[]);
        slots.get(id).push({pair,s,other:s==="left"?pair.right:pair.left});
      }
    }
    for(const slot of slots.values()){
      slot.sort((a,b)=>a.other.y-b.other.y);
      slot.forEach(({pair,s},i)=>pair[s+"Y"]=pair[s].y+12+(expanded.has(pair[s].id)?32:(pair[s].h-24))*(i+1)/(slot.length+1));
    }
    const lanes=new Map(),labels=[];
    const ordered=pairs.slice().sort((a,b)=>Math.abs(b.rightY-b.leftY)-Math.abs(a.rightY-a.leftY));
    for(const p of ordered){
      const a=p.left,b=p.right,y=p.leftY,v=p.rightY,same=a.x===b.x;
      const x=a.x+a.w,X=same?b.x+b.w:b.x,intervals=lanes.get(a.right)||[];
      lanes.set(a.right,intervals);
      const lo=Math.min(y,v),hi=Math.max(y,v);
      // For a fan-out, the most distant branch bends first. Never wrap lanes.
      let lane=intervals.findIndex(list=>list.every(([s,t])=>t+14<lo||hi+14<s));
      if(lane<0)lane=intervals.push([])-1;
      intervals[lane].push([lo,hi]);
      const mid=a.right+22+lane*16;
      const d="M"+x+" "+y+" H"+mid+" V"+v+" H"+X;
      const g=shape(drawing,"g",{class:"atlas-pair",role:"button",tabindex:"0","aria-label":title(p.a)+" to "+title(p.b)});
      shape(g,"path",{d});shape(g,"path",{d,class:"atlas-hit"});
      p.primary=p.links.find(l=>Object.keys(l.seen).length===2)||p.links.find(l=>l.protocol!=="default")||p.links[0];
      const protocols=[...new Set(p.links.map(l=>l.protocol))];
      const caption=protocols.map(t=>t==="default"?"0/0":atlasProtocol[t]).join(" · ")+(p.links.length>protocols.length?" ×"+p.links.length:"");
      const pad=caption.length*3.8+5,tx=same?mid+pad+8:X-pad-15,ty=v;
      if((same||tx-pad>mid+4)&&!labels.some(l=>Math.abs(l.y-ty)<15&&Math.abs(l.x-tx)<pad+l.pad)){
        const t=shape(g,"text",{x:tx,y:ty+4,"text-anchor":"middle"});
        t.textContent=caption;labels.push({x:tx,y:ty,pad});
      }
      for(const dest of new Set(p.links.filter(l=>l.protocol==="default").map(l=>l.b))){
        const end=dest===b.id,dir=end&&!same?-1:1,px=end?X:x,py=end?v:y;
        shape(g,"polygon",{points:[[px,py],[px+dir*11,py-5],[px+dir*11,py+5]].map(t=>t.join(",")).join(" "),fill:"var(--at-default)"});
      }
      const ports=p.links.slice(0,6).map(link=>title(link.a)+" "+(link.local||"?")+" ↔ "+title(link.b)+" "+(link.remote||"?"));
      shape(g,"title",{}).textContent=caption+"\n"+ports.join("\n");
      p.el=g;g.onclick=()=>{if(!pending)inspect(p);};
      g.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();g.onclick();}};
    }
    zoom(scale);highlight();
  }
  function rebuild(run=!!trace,device=""){
    if(!raw)return;
    bySite=new Map(sites.map(s=>[s.key,s]));
    const groups=new Map();
    function group(link){
      const [a,b]=[link.a,link.b].sort(),id=JSON.stringify([a,b]);
      if(!groups.has(id))groups.set(id,{a,b,links:[]});
      groups.get(id).links.push(link);
    }
    const records=[...raw.links,...(raw.routing||[])].filter(row=>layer(row.protocol));
    records.forEach(group);
    allPairs=[...groups.values()];
    unknown=(raw.unknown||[]).filter(r=>layer("peer")&&layer(r.protocol));
    ignored=(raw.skipped||[]).filter(r=>layer(r.protocol));
    for(const row of unknown){
      // Never join unknown addresses from different devices or routing contexts.
      const key="peer:"+JSON.stringify([row.a,row.from,row.vrf,row.peer]);
      bySite.set(key,{key,label:row.peer,peer:true,devices:[],vrf:row.vrf,reason:row.reason});
      group({...row,b:key});
    }
    pairs=[...groups.values()];
    visible=[...bySite.values()];chosen=null;chosenRow=null;
    if(!bySite.has(selected))selected="";
    const count=pairs.length-allPairs.length;
    find("[data-total]").textContent=sites.length+" sites · "+allPairs.length+(allPairs.length===1?" site pair · ":" site pairs · ")+records.length+(records.length===1?" report · ":" reports · ")+count+" unknown peers · "+raw.ambiguous+" ambiguous CDP reports · "+timeText(raw.checked);
    if(run&&from.value&&to.value){
      const steps=traceSites(allPairs,from.value,to.value);
      trace={from:from.value,to:to.value,steps};selected=trace.from;
      const ends=new Set([trace.from,trace.to]);
      pairs=steps?steps.map(h=>h.pair):pairs.filter(p=>ends.has(p.a)||ends.has(p.b));
      for(const p of pairs){ends.add(p.a);ends.add(p.b);}
      visible=visible.filter(site=>ends.has(site.key));
    }else {
      trace=null;
      if(siteKey){
        pairs=pairs.filter(p=>p.a===siteKey||p.b===siteKey);
        const nearby=new Set([siteKey,...pairs.flatMap(endpoints)]);
        visible=visible.filter(s=>nearby.has(s.key));
        find("[data-total]").textContent=title(siteKey)+" · "+pairs.length+(pairs.length===1?" direct connection · ":" direct connections · ")+find("[data-total]").textContent;
      }
    }
    scope.value=siteKey||"";
    find("[data-all-sites]").disabled=!siteKey&&!trace;
    const shown=new Set(visible.map(s=>s.key));
    for(const id of expanded)if(!shown.has(id))expanded.delete(id);
    if(run)expanded.clear();
    render(selected,device);
  }
  async function refresh(){
    const ticket=++request;find("[data-reload]").disabled=true;find("[data-total]").textContent="Reading saved topology evidence…";
    try{
      const data=await api("config/all-topology");
      if(dead||ticket!==request)return;
      raw=data;sites=data.sites;
      scope.replaceChildren(new Option("All sites",""),...sites.map(s=>new Option(s.label,s.key)));
      if(siteKey===null || (siteKey && !sites.some(s=>s.key===siteKey))){
        const preference=[state.site,rememberedTopologySite].filter(Boolean).map(fold);
        const degree=new Map();
        for(const row of [...data.links,...(data.routing||[])])for(const key of endpoints(row)){
          if(!degree.has(key))degree.set(key,new Set());
          degree.get(key).add(row.a===key?row.b:row.a);
        }
        const ranked=[...sites].sort((a,b)=>(degree.get(b.key)?.size||0)-(degree.get(a.key)?.size||0));
        siteKey=preference.map(k=>sites.find(s=>fold(s.label)===k||fold(s.key)===k)).find(Boolean)?.key||ranked[0]?.key||"";
        selected=siteKey;
      }
      devices=new Map(sites.flatMap(s=>s.devices.map(d=>[d.id,d])));
      for(const field of [from,to]){
        const last=field.value;
        field.replaceChildren(...sites.map(s=>new Option(s.label,s.key)));
        const fallback=field===from?selected:sites[1]?.key;
        if(sites.some(s=>s.key===last))field.value=last;
        else if(sites.some(s=>s.key===fallback))field.value=fallback;
      }
      find("[data-path]").disabled=sites.length<2;
      for(const sub of submaps.values())sub.refresh();
      rebuild();
      if(!sites.length)find("[data-total]").textContent="Add Location(Eng) in Inventory to group devices by site.";
    }catch(e){if(!dead)find("[data-total]").textContent=e.message;}
    finally{if(!dead&&ticket===request)find("[data-reload]").disabled=false;}
  }
  for(const b of root.querySelectorAll("[data-mode]"))b.onclick=()=>{
    mode=b.dataset.mode;
    for(const t of root.querySelectorAll("[data-mode]"))t.setAttribute("aria-pressed",String(t===b));
    for(const input of root.querySelectorAll("[data-layer]")){
      input.disabled=mode==="routing"?input.dataset.layer==="cdp":mode==="physical"&&input.dataset.layer!=="cdp";
      input.checked=!input.disabled;
    }
    rebuild();
  };
  for(const b of root.querySelectorAll("[data-layer]"))b.onchange=()=>rebuild();
  function exitTrace(){
    traceBar.hidden=true;find("[data-path]").setAttribute("aria-expanded","false");
    trace=null;chosen=null;selected=siteKey;scale=1;rebuild(false);
  }
  find("[data-path]").onclick=()=>{
    if(!traceBar.hidden){exitTrace();return;}
    traceBar.hidden=false;find("[data-path]").setAttribute("aria-expanded","true");
    if(selected&&bySite.has(selected)&&!bySite.get(selected).peer)from.value=selected;
    if(to.value===from.value)to.value=sites.find(s=>s.key!==from.value)?.key||"";
    from.focus();
  };
  find("[data-swap]").onclick=()=>{[from.value,to.value]=[to.value,from.value];rebuild(true);};
  find("[data-run]").onclick=()=>rebuild(true);
  find("[data-exit]").onclick=exitTrace;
  from.onchange=to.onchange=()=>{if(trace)rebuild(true);};

  search.oninput=()=>{
    const term=search.value.trim().toLowerCase();options.replaceChildren();options.hidden=!term;
    if(!term)return;
    function choice(label,fn){const b=document.createElement("button");b.textContent=label;b.onclick=()=>{options.hidden=true;fn();};options.append(b);}
    for(const s of bySite.values())if((!s.peer||plan?.boxes.has(s.key))&&(s.peer?s.label:s.key).toLowerCase().includes(term)&&options.childElementCount<80)choice(s.peer?"Unknown · "+s.label:s.label,()=>focus(s.key));
    for(const pair of pairs)for(const row of pair.links){
      if([row.peer,row.reverse?.peer].some(ip=>ip?.includes(term))&&options.childElementCount<80)
        choice(title(pair.a)+" ↔ "+title(pair.b)+" · "+atlasProtocol[row.protocol],()=>{inspect(pair,row);center(pair.a);});
    }
    for(const s of sites)for(const d of s.devices){
      if((d.name+" "+d.ip).toLowerCase().includes(term)&&options.childElementCount<80)
        choice(s.label+" · "+d.name+" · "+d.ip,()=>expand(s.key,d.id));
    }
    if(!options.childElementCount)options.textContent="No matching sites or devices";
  };
  search.onkeydown=e=>{if(e.key==="Escape")options.hidden=true;if(e.key==="Enter"&&!options.hidden)options.querySelector("button")?.click();};
  root.addEventListener("focusout",e=>{if(!e.relatedTarget?.closest(".net-search"))options.hidden=true;});
  find("[data-reload]").onclick=refresh;
  find("[data-fold]").onclick=()=>{
    if(!plan)return;
    expanded.clear();selected=siteKey;chosen=null;trace=null;scale=1;rebuild(false);
    const hub=plan.boxes.values().next().value;
    view.scrollTo(0,hub?Math.max(0,hub.y-view.clientHeight*.4):0);
  };
  find("[data-isolated]").onclick=()=>{if(plan?.isolated.length){zoom(.85);view.scrollTo(0,(plan.boundary-15)*scale);}};
  find("[data-minus]").onclick=()=>zoom(scale/1.25);
  find("[data-plus]").onclick=()=>zoom(scale*1.25);
  find("[data-fit]").onclick=()=>{if(plan){zoom(Math.min(1,view.clientWidth/plan.width,view.clientHeight/plan.height));view.scrollTo(0,0);}};
  view.addEventListener("scroll",viewport,{passive:true});
  view.onwheel=e=>{
    if(e.target.closest(".atlas-inner")||!e.ctrlKey)return;
    e.preventDefault();const r=view.getBoundingClientRect();zoom(scale*(e.deltaY<0?1.16:1/1.16),e.clientX-r.left,e.clientY-r.top);
  };
  view.onpointerdown=e=>{
    if(e.target===world||e.target===drawing||e.target===view){selected=trace?.from||"";chosen=null;highlight();}
    if(e.button||e.target.closest("button,.atlas-inner,.atlas-pair"))return;
    drag={x:e.clientX,y:e.clientY,l:view.scrollLeft,t:view.scrollTop};view.setPointerCapture(e.pointerId);
  };
  view.onpointermove=e=>{if(drag)view.scrollTo(drag.l+drag.x-e.clientX,drag.t+drag.y-e.clientY);};
  view.onlostpointercapture=()=>drag=null;
  mini.parentNode.onclick=e=>{
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(mini.getScreenCTM().inverse());
    view.scrollTo(p.x*scale-view.clientWidth/2,p.y*scale-view.clientHeight/2);
  };
  const full=find("[data-full]"),channel=window.chrome?.webview;
  function large(enabled){root.toggleAttribute("data-enlarged",enabled);full.textContent=enabled?"Exit full screen":"Full screen";viewport();}
  function receive(e){if(e.data?.type==="topology-fullscreen"&&e.data.id===full.dataset.request)large(e.data.enabled);}
  channel?.addEventListener("message",receive);
  full.onclick=()=>{
    const enabled=!root.hasAttribute("data-enlarged");
    if(!channel)return large(enabled);
    full.dataset.request=crypto.randomUUID();channel.postMessage({type:"topology-fullscreen",id:full.dataset.request,enabled});
  };
  function escape(e){if(e.key==="Escape"&&root.hasAttribute("data-enlarged"))full.click();}
  document.addEventListener("keydown",escape);
  const observer=new ResizeObserver(viewport);observer.observe(view);
  activeAllTopology={refresh,disconnect(){
    dead=true;worker?.terminate();observer.disconnect();document.removeEventListener("keydown",escape);channel?.removeEventListener("message",receive);
    for(const child of submaps.values())child.disconnect();
  }};
  refresh();
}
