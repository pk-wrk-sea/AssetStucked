"use strict";

let activeSiteTopology;
let rememberedTopologySite = "";

function refreshVisibleSiteTopology() {
  activeAllTopology?.refresh();
  if (activeSiteTopology?.panel.isConnected) activeSiteTopology.refresh();
}

function mountSiteTopology(panel, fixedSite="", onMounted=null) {
  if(!fixedSite)activeSiteTopology?.disconnect();
  panel.innerHTML = `<section class="site-topology" aria-label="Site Topology">
  <div class="net-window">
    <div class="net-controls">
      <div class="net-site"><label for="topology-site">Site (Location(Eng))</label>
        <input id="topology-site" type="search" data-site aria-label="Search site by Location(Eng)" autocomplete="off"
          role="combobox" aria-autocomplete="list" aria-controls="topology-site-results" aria-expanded="false" placeholder="Search site" disabled>
        <div class="net-search-results" role="listbox" id="topology-site-results" data-site-results hidden></div>
      </div>
      <div class="net-search">
        <input data-search type="search" aria-label="Find device by IP, hostname or MAC" placeholder="IP, hostname or MAC" autocomplete="off">
        <div class="net-search-results" data-results hidden aria-label="Search results"></div>
      </div>
      <div class="net-actions">
        <button type="button" data-refresh>Refresh data</button>
        <button type="button" data-all-cdp>Expand all CDP</button>
        <button type="button" data-auto>Auto Layout</button><button type="button" class="net-primary" data-fit>Fit to Screen</button><button type="button" class="net-primary" data-fullscreen>Full screen</button>
      </div>
    </div>
    <p class="net-message" data-notice role="status" hidden></p>
    <section class="net-panel">
      <div class="net-bar">
        <select data-layout aria-label="Topology layout"><option value="switch">Switches first</option><option value="rooms">Rooms</option><option value="group">Grouped branches</option></select>
        <div class="net-segment" aria-label="Topology view">
          <button type="button" data-view="physical" aria-pressed="false">Physical</button><button type="button" data-view="logical" aria-pressed="true">Logical</button>
        </div>
        <div class="net-actions">
          <label><input type="checkbox" data-cross> <span data-cross-count>Cross-links</span></label>
          <button type="button" data-trace aria-pressed="false">Trace from Core</button>
          <label><input type="checkbox" data-interfaces> Interfaces</label>
          <details class="net-roles"><summary>Device roles</summary><div data-roles></div></details>
          <div class="net-zoom" aria-label="Diagram zoom">
            <button type="button" data-zoom-out aria-label="Zoom out">−</button>
            <output data-zoom-value aria-label="Zoom level">100%</output>
            <button type="button" data-zoom-in aria-label="Zoom in">+</button>
          </div>
        </div>
      </div>
      <div class="net-snapshot"><strong data-active-site aria-live="polite"></strong><span data-snapshot></span></div>
      <div class="net-legend">
        <div class="net-key" data-type-legend aria-label="Device roles"></div>
        <div class="net-key" aria-label="Link evidence"><span><i class="line-key"></i>CDP both sides</span><span><i class="line-key one"></i>CDP one side</span></div>
        <div class="net-key" aria-label="Saved Ping status"><span><i class="ping online"></i>Ping replied</span><span><i class="ping warning"></i>Ping failed</span><span><i class="ping"></i>No Ping result</span></div>
      </div>
      <div class="net-diagram-layout"><div class="net-scene">
        <div class="net-viewport" data-viewport aria-label="Site topology diagram">
          <div class="net-extent" data-extent><div class="net-world" data-world>
            <svg data-edges aria-label="Connections and interfaces"></svg>
            <div data-groups></div><div data-nodes></div>
          </div></div>
        </div>
        <div class="net-map">
          <button type="button" data-map aria-label="Minimap: move diagram view"><svg aria-hidden="true"></svg></button>
        </div>
        <p class="net-tip" data-tip role="status" hidden></p>
      </div><section class="net-inspector" data-inspector data-collapsed aria-label="Selected device details">
        <button type="button" data-inspector-toggle aria-expanded="false" aria-controls="topology-details">Device details</button>
        <div class="net-detail" id="topology-details" data-detail aria-live="polite"></div>
      </section></div>
      <details class="net-unlinked" open><summary data-unlinked-title></summary><div data-unlinked></div></details>
    </section>
  </div>
</section>`;
  const root=panel.querySelector(".site-topology");
  const at=name=>root.querySelector("[data-"+name+"]");
  const svgNS="http://www.w3.org/2000/svg";
  const CARD_W=212,CARD_H=72;
  let WIDTH=920, horizontal=false, activeGroup="", disposed=false, groupNodes=[], groupLinks=[];
  if(fixedSite){
    root.classList.add("embedded-site");
    root.querySelector(".net-site").hidden=true;
    at("fullscreen").hidden=true;
    for(const item of root.querySelectorAll("[id]")) item.removeAttribute("id");
    at("inspector-toggle").removeAttribute("aria-controls");
  }
  const date=new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Bangkok"});
  const types={core:"Core",distribution:"Distribution",access:"Access switch",transit:"Transit switch",switch:"Unclassified switch",voice:"Voice Gateway",other:"Other devices",wlc:"WLC",ap:"AP",phone:"IP Phone",unknown:"Unknown"};
  const stamp=value=>value ? date.format(new Date(value))+" ICT" : "—";
  const tidy=value=>/^(?:-|—|N\/A)$/i.test(value?.trim()) ? "" : (value?.trim() || "");
  const short=name=>name;
  const emptySnapshot={sites:[],site:"",nodes:[],links:[],discovered:[],discoveredLinks:[],inventoryRows:0,latest:""};
  let snapshot=emptySnapshot, CORE="", devices={}, places={}, tierColumns=[[],[],[]], examples=[], logical=[], initialOrder={};
  let peers=new Map(), branchSources=new Set(), distributing=[], wirelessNodes=[];
  let parents=new Map(), crossCount=0, crossSetting=false;
  const isCross=e=>parents.has(e.a)&&parents.has(e.b)&&parents.get(e.a)!==e.b&&parents.get(e.b)!==e.a;
  const open=new Set(), collapsed=new Set(), hiddenRoles=new Set();
  const peerIndex=new Map();
  const children=id=>peerIndex.get(id)||[];
  let lastFit=false, manualScale=null, request=0;

  function setData(data) {
    const siteChanged=snapshot.site!==data.site;
    snapshot=data;selectedLink=null;
    const byId=new Map([...data.nodes,...data.discovered].map(node=>[node.id,node]));
    CORE=(data.nodes.find(n=>n.linked&&n.role==="Core")||data.nodes.find(n=>n.linked&&n.switch&&n.order===0)||
      data.nodes.find(n=>n.linked&&n.switch)||data.nodes.find(n=>n.linked))?.id || "";
    const adjacent=new Map(data.nodes.map(node=>[node.id,new Set()]));
    for(const link of data.links){adjacent.get(link.a).add(link.b);adjacent.get(link.b).add(link.a);}
    const depth=new Map(CORE?[[CORE,0]]:[]), frontier=CORE?[CORE]:[];
    for(let i=0;i<frontier.length;i++) for(const peer of adjacent.get(frontier[i])){
      if(depth.has(peer))continue;
      depth.set(peer,depth.get(frontier[i])+1);frontier.push(peer);
    }
    parents=new Map([[CORE,null]]);
    for(const id of frontier.slice(1)){
      const possible=[...adjacent.get(id)].filter(k=>depth.get(k)===depth.get(id)-1);
      // This tree serves drawing order only. Non-tree links are not presumed to be backups.
      parents.set(id,possible.sort((a,b)=>adjacent.get(b).size-adjacent.get(a).size||a.localeCompare(b))[0]);
    }
    peers=new Map();
    for(const link of data.discoveredLinks) if(!peers.has(link.b))peers.set(link.b,link.a);
    devices=Object.fromEntries([...byId].map(([id,node])=>{
      const parent=peers.get(id), anchor=byId.get(parent);
      const role={Core:"core",Distribution:"distribution",Access:"access",Transit:"transit"}[node.role]||
        {Switch:"switch","Voice Gateway":"voice",WLC:"wlc",AP:"ap","IP Phone":"phone"}[node.type]||(node.type && node.type!=="Unknown"?"other":"unknown");
      return [id,{...node,role,parent,building:tidy(node.building)||tidy(anchor?.building),room:tidy(node.room),
        status:node.ping==="Reply received"?"online":node.ping?"warning":"",icmp:node.ping}];
    }));
    // A single-homed inventory phone or AP belongs with its switch as well.
    for(const host of data.nodes){
      const other=adjacent.get(host.id)||new Set();
      if(host.id!==CORE && ["phone","ap"].includes(devices[host.id].role) && other.size===1 && ![...peers.values()].includes(host.id)){
        const parent=[...other][0];
        if(!["phone","ap"].includes(devices[parent].role)){
          peers.set(host.id,parent); devices[host.id].parent=parent;
        }
      }
    }
    const previous=places;
    places={};tierColumns=[[],[],[]];
    distributing=data.nodes.filter(node=>node.linked&&node.id!==CORE&&devices[node.id].role==="distribution");
    wirelessNodes=data.nodes.filter(node=>node.linked&&node.id!==CORE&&devices[node.id].role==="wlc");
    for(const node of data.nodes){
      const host=devices[node.id];
      if(!node.linked||node.id===CORE||peers.has(node.id)||["distribution","wlc"].includes(host.role))continue;
      const key=(host.building+"|"+host.room).toLowerCase();
      places[key]??={name:host.room||"Unspecified room",building:host.building,ids:[]};
      places[key].ids.push(node.id);host.group=key;
    }
    for(const [id,parent] of peers)devices[id].group=devices[parent]?.group;
    initialOrder=Object.fromEntries(Object.entries(places).map(([key,group])=>[key,[...group.ids]]));
    if(!siteChanged)for(const [key,group] of Object.entries(places)){
      const order=previous[key]?.ids||[], present=new Set(group.ids);
      group.ids=[...order.filter(id=>present.has(id)),...group.ids.filter(id=>!order.includes(id))];
    }
    const loads=[0,0,0];
    for(const [key,room] of Object.entries(places).sort((a,b)=>b[1].ids.length-a[1].ids.length||a[1].name.localeCompare(b[1].name))){
      const rank=loads.indexOf(Math.min(...loads));tierColumns[rank].push(key);loads[rank]+=room.ids.length+1;
    }
    examples=[...data.links,...data.discoveredLinks].map((link,id)=>{
      const reversed=peers.get(link.a)===link.b||(!peers.has(link.b)&&!devices[link.b].category&&(depth.get(link.b)??999)<(depth.get(link.a)??999));
      const a=reversed?link.b:link.a,b=reversed?link.a:link.b;
      const report=link.observations.find(item=>item.from===a)||link.observations[0];
      return {a,b,id,local:report.from===a?report.local:report.remote,remote:report.from===a?report.remote:report.local,
        confidence:link.bilateral?"both":"one",captured:report.stamp,parallel:1};
    });
    const aggregate=new Map();
    for(const edge of examples){
      const key=JSON.stringify([edge.a,edge.b].sort()), entry=aggregate.get(key);
      if(entry){entry.parallel++;if(edge.confidence!=="both")entry.confidence="one";}
      else aggregate.set(key,{...edge});
    }
    logical=[...aggregate.values()];
    crossCount=logical.filter(isCross).length;
    at("cross-count").textContent="Cross-links ("+crossCount+")";
    at("cross").disabled=!crossCount||mode==="physical";
    if(siteChanged)crossSetting=false;
    peerIndex.clear();
    for(const edge of examples)if(peers.has(edge.b)){
      if(!peerIndex.has(edge.a))peerIndex.set(edge.a,[]);
      const items=peerIndex.get(edge.a);if(!items.includes(edge.b))items.push(edge.b);
    }
    branchSources=new Set(peerIndex.keys());
    for(const id of open)if(siteChanged||!branchSources.has(id))open.delete(id);
    if(siteChanged){
      collapsed.clear();
      inspected='';
      if(at("layout").value==="rooms"||data.nodes.length>100)for(const key of Object.keys(places))collapsed.add(key);
      activeGroup="";selected="";selectedLink=null;at("search").value="";at("results").hidden=true;lastFit=false;manualScale=null;
    } else if(!devices[selected]||devices[selected]?.category){selected="";selectedLink=null;activeGroup="";}
    renderUnlinked();
  }
  const world=at("world"), view=at("viewport"), canvas=at("edges");
  const map=at("map").querySelector("svg");
  let boxes=new Map(), paths=[], obstacles=[], selected="", selectedLink=null, mode="logical", trace=false;
  let drag=null, height=455, scale=1, left=0, top=0;
  let inspected="", inspectorOpen=false;

  function updateInspector() {
    at("inspector").toggleAttribute("data-collapsed", !inspectorOpen);
    root.classList.toggle("nl-inspecting",inspectorOpen);
    const toggle=at("inspector-toggle");
    toggle.setAttribute("aria-expanded", String(inspectorOpen));
    toggle.textContent=inspectorOpen ? "Hide device details" : "Show device details";
  }
  at("inspector-toggle").onclick=()=>{
    inspectorOpen=false;selected="";selectedLink=null;activeGroup="";open.clear();
    at("all-cdp").textContent="Expand all CDP";selectState();details();
  };

  function elt(tag,text,css) {
    const elem=document.createElement(tag);
    if(text) elem.textContent=text;
    if(css) elem.className=css;
    return elem;
  }
  function svg(tag,attrs) {
    const elem=document.createElementNS(svgNS,tag);
    for(const [name,value] of Object.entries(attrs)) elem.setAttribute(name,value);
    return elem;
  }
  function position(elem,x,y) {elem.style.left=x+"px";elem.style.top=y+"px";}
  function label(parent,text,x,y) {const title=elt("div",text,"net-tier-label");position(title,x,y);parent.append(title);}
  function details() {
    const host=devices[selected], target=at("detail");
    if(inspected!==selected){
      inspected=selected;
      inspectorOpen=Boolean(host);
    }
    updateInspector();
    if(!host){target.replaceChildren(elt("h3","Connections"),elt("p","Select a device or link to inspect ports. Choose a device group to view endpoints.","net-note"));showPeers(target);return;}
    const title=elt("div","","net-detail-head");
    const role=host.candidate ? (host.deviceRole||host.type&&host.role==="other"&&host.type||types[host.role])+" candidate" : (host.deviceRole||host.type&&host.role==="other"&&host.type||types[host.role]);
    title.append(elt("h3",host.name),elt("span",role+" · "+(host.icmp||"Not pinged"),"net-tag"));
    const fields=elt("dl");
    const location=host.parent ? (host.building||"Unknown building")+" (from switch) · Room unconfirmed" :
      [host.building,host.room].filter(Boolean).join(" · ")||"Location not recorded";
    const records=[["IP",host.ip||"—"],["Model",host.model||"—"],["Location",location],
      ["Discovery",host.category||"Inventory"],["CDP",stamp(host.cdp)],["Ping",stamp(host.pingTime)]];
    if(host.mac)records.push(["MAC",host.mac+" · "+host.macNote]);
    if(host.uptime)records.push(["Uptime",host.uptime+" · "+stamp(host.uptimeCapturedAt)]);
    if(host.roleSource||host.source)records.push(["Role evidence",host.roleSource||host.source]);
    const line=(mode==="physical"?examples:logical).find(edge=>edge.id===selectedLink);
    const summary=paths.find(p=>p.edge.id===selectedLink)?.edge;
    if(line&&summary&&(summary.a.startsWith("room-")||summary.b.startsWith("room-"))){
      const room=id=>collapsed.has(devices[id]?.group)?"room-"+devices[id].group:id;
      const reports=examples.filter(e=>[summary.a,summary.b].includes(room(e.a))&&[summary.a,summary.b].includes(room(e.b))&&room(e.a)!==room(e.b)&&
        (!isCross(e)||mode==="physical"||at("cross").checked));
      target.replaceChildren(elt("h3","Room connections · "+reports.length));
      for(const r of reports){
        const b=elt("button","","nl-port");
        b.append(elt("strong",devices[r.a].name+" · "+r.local),elt("small",devices[r.b].name+" · "+r.remote+" · "+stamp(r.captured)));
        b.onclick=()=>reveal(r.b);target.append(b);
      }
      return;
    }
    if(line) {
      records.push(["Link",short(devices[line.a].name)+" "+line.local+" ↔ "+short(devices[line.b].name)+" "+line.remote]);
      records.push(["Evidence",(line.confidence==="both"?"CDP both sides":"CDP one side")+" · "+stamp(line.captured)]);
      if(mode==="logical")records.push(["Parallel links",line.parallel]);
      const port=line.a===selected?line.local:line.remote;
      const aliases={gi:"gigabitethernet",gig:"gigabitethernet",te:"tengigabitethernet",fa:"fastethernet",po:"port-channel",eth:"ethernet"};
      const key=port.trim().toLowerCase().replace(/^([a-z-]+)(?=\d)/,prefix=>aliases[prefix]||prefix);
      const count=host.ports?.[key];
      if(count)records.push(["Port",count.mac+" MAC · "+count.arp+" IP from ARP"]);
    } else {
      const connections=examples.filter(edge=>edge.a===selected||edge.b===selected);
      const ports=[...new Set(connections.map(edge=>edge.a===selected?edge.local:edge.remote))];
      if(ports.length) records.push(["Interfaces",ports.slice(0,6).join(", ")+(ports.length>6?" +"+(ports.length-6):"")]);
    }
    for(const [key,value] of records){const row=elt("div");row.append(elt("dt",key),elt("dd",String(value)));fields.append(row);}
    target.replaceChildren(title,fields);
    if(host.parent){
      const back=elt("button","Back to "+devices[host.parent].name);
      back.onclick=()=>showBranch(host.parent,groupKey(host));target.append(back);
    }
    const connections=examples.filter(e=>e.a===selected||e.b===selected);
    for(const e of connections){
      const peer=devices[e.a===selected?e.b:e.a];
      if(peer.parent && !host.parent)continue;
      if(line && ![e.a,e.b].includes(line.a===selected?line.b:line.a))continue;
      const other=e.a===selected?e.b:e.a;
      const pair=elt("button","","nl-port");
      pair.append(elt("strong",peer.name),elt("small",(e.a===selected?e.local:e.remote)+" ↔ "+(e.a===selected?e.remote:e.local)+" · "+(e.confidence==="both"?"Both sides":"One side")));
      pair.onclick=()=>reveal(other);target.append(pair);
    }
    showPeers(target);
  }
  function reveal(id) {
    const device=devices[id];
    if(!device)return;
    activeGroup="";
    if(device.parent) {open.add(device.parent);hiddenRoles.delete(devices[device.parent].role);}
    if(device.group) collapsed.delete(device.group);
    hiddenRoles.delete(device.role);
    for(const input of at("roles").querySelectorAll("input")) input.checked=!hiddenRoles.has(input.value);
    selected=id;selectedLink=null;
    render();
    const pos=boxes.get(device.parent||id);
    if(pos) {
      view.scrollLeft=Math.max(0,left+scale*(pos.x+CARD_W/2)-view.clientWidth/2);
      view.scrollTop=Math.max(0,top+scale*(pos.y+CARD_H/2)-view.clientHeight/2);
      at("nodes").querySelector('[data-id="'+id+'"] .net-device')?.focus({preventScroll:true});
    }
  }
  function pick(id) {
    activeGroup="";selected=selected===id ? "" : id;selectedLink=null;open.clear();
    at("all-cdp").textContent="Expand all CDP";
    selectState();details();
  }
  function selectState() {
    const activeEdges=new Set(), activeNodes=new Set();
    const target=devices[selected]?.parent||selected;
    const focus=collapsed.has(devices[target]?.group)?"room-"+devices[target].group:target;
    if(focus&&boxes.has(focus)) {
      activeNodes.add(focus);
      if(trace) {
        const queue=[CORE], prev=new Map([[CORE,null]]);
        for(let i=0;i<queue.length;i++) for(const path of paths) {
          const other=path.edge.a===queue[i]?path.edge.b:path.edge.b===queue[i]?path.edge.a:null;
          if(!other||prev.has(other))continue;
          prev.set(other,{path,from:queue[i]});queue.push(other);
        }
        for(let id=focus;prev.get(id);) {
          const {path,from}=prev.get(id);
          activeEdges.add(path.edge.id);activeNodes.add(from);id=from;
        }
      } else for(const path of paths) if((!activeGroup||path.edge.confidence!=="group"||path.edge.local===activeGroup)&&(selectedLink===null||path.edge.id===selectedLink)&&(path.edge.a===focus||path.edge.b===focus)) {
        activeEdges.add(path.edge.id);activeNodes.add(path.edge.a);activeNodes.add(path.edge.b);
      }
    }
    for(const box of at("nodes").children) {
      const id=box.dataset.id;
      box.toggleAttribute("data-selected",id===focus);
      box.toggleAttribute("data-muted",Boolean(focus)&&boxes.has(focus)&&!activeNodes.has(id));
      box.querySelector(".net-device")?.setAttribute("aria-pressed",String(id===selected));
    }
    if(horizontal&&focus&&(activeGroup||devices[selected]?.parent)){
      const role=activeGroup||groupKey(devices[selected]),key="group:"+focus+":"+role;
      activeEdges.add(key);boxes.get(key)?.shell.removeAttribute("data-muted");
    }
    for(const b of root.querySelectorAll("[data-branch]"))b.setAttribute("aria-pressed",String(open.has(b.dataset.parent)&&(!activeGroup||activeGroup===b.dataset.branch)));
    paint(activeEdges);
  }
  function toggleRoom(id) {
    if(!collapsed.delete(id)) collapsed.add(id);
    if(devices[selected]?.group===id && collapsed.has(id)) selected="";
    render();
    [...at("groups").querySelectorAll("[data-room]")].find(button=>button.dataset.room===id)?.focus({preventScroll:true});
  }
  function groupKey(device){return device.role==="phone"?"Phones":device.role==="ap"?"APs":"Other";}
  function peerGroups(id){
    const groups=new Map();
    for(const child of children(id)){
      if(hiddenRoles.has(devices[child].role))continue;
      const name=groupKey(devices[child]);
      if(!groups.has(name))groups.set(name,[]);
      groups.get(name).push(child);
    }
    return groups;
  }
  function showBranch(id,name){
    const close=selected===id&&activeGroup===name&&open.has(id);
    open.clear(); if(!close)open.add(id);
    selected=id;selectedLink=null;activeGroup=close?"":name;
    inspectorOpen=true;selectState();details();at("inspector").scrollTop=0;
    at("all-cdp").textContent=open.size===branchSources.size?"Collapse all CDP":"Expand all CDP";
  }
  function showPeers(target){
    for(const id of open){
      if(selected&&selected!==id)continue;
      for(const [name,items] of peerGroups(id)){
        if(activeGroup&&activeGroup!==name)continue;
        const group=elt("section","","nl-peer-group");
        group.append(elt("h3",devices[id].name+" · "+name+" ("+items.length+")"));
        for(const key of items){
          const peer=devices[key],button=elt("button","","nl-port");
          button.dataset.role=peer.role;
          button.append(elt("strong",peer.name),elt("small",peer.ip||peer.category||"—"));
          for(const e of examples.filter(e=>e.b===key&&e.a===id))
            button.append(elt("small",e.local+" ↔ "+e.remote+" · "+(e.confidence==="both"?"Both sides":"One side")));
          button.onclick=()=>{selected=key;selectedLink=null;selectState();details();at("inspector").scrollTop=0;};
          group.append(button);
        }
        target.prepend(group);
      }
    }
  }
  function node(id,x,y,group=null) {
    const host=devices[id];
    if(hiddenRoles.has(host.role)) return;
    const shell=elt("article","","net-node");
    shell.dataset.id=id;shell.dataset.role=host.role;
    position(shell,x,y);
    const primary=elt("button","","net-device");
    primary.type="button";primary.title=host.name+" · "+(host.deviceRole||host.type&&host.role==="other"&&host.type||types[host.role])+" · "+(host.icmp||"Not pinged");
    const ip=elt("small");
    const ping=elt("i","","ping "+host.status);ping.setAttribute("aria-label",host.icmp||"Not pinged");
    ip.append(ping,host.ip||host.category||"No IP");
    primary.append(elt("strong",short(host.name)),ip);primary.onclick=()=>pick(id);shell.append(primary);
    const row=elt("div","","nl-chips");
    row.append(elt("span",(host.deviceRole||host.type&&host.role==="other"&&host.type||types[host.role])+(host.candidate?" ?":""),"nl-type"));
    if(!horizontal)for(const [name,items] of peerGroups(id)){
      const badge=elt("button",items.length+" "+name,"net-badge");
      badge.type="button";badge.dataset.branch=name;badge.dataset.parent=id;
      badge.title=host.name+" · "+name;
      badge.onclick=()=>showBranch(id,name);row.append(badge);
    }
    shell.append(row);
    if(group && places[group].ids.length>1) {
      const handle=elt("button","↕","net-grab");
      handle.type="button";handle.dataset.grab=id;handle.setAttribute("aria-label","Move "+host.name+" within room");
      handle.onkeydown=event=>{
        if(event.key!=="ArrowUp"&&event.key!=="ArrowDown") return;
        event.preventDefault();move(id,places[group].ids.indexOf(id)+(event.key==="ArrowUp"?-1:1));
        at("nodes").querySelector('[data-grab="'+id+'"]')?.focus({preventScroll:true});
      };
      shell.append(handle);
    }
    boxes.set(id,{x,y,w:CARD_W,h:CARD_H,shell});
    at("nodes").append(shell);
  }
  function layout(){
    boxes.clear();at("groups").replaceChildren();at("nodes").replaceChildren();
    for(const key of groupNodes)delete devices[key];
    groupNodes=[];groupLinks=[];
    const groups=at("groups");
    WIDTH=920;height=390;
    if(!CORE){
      world.style.width=WIDTH+"px";world.style.height=height+"px";
      canvas.setAttribute("viewBox","0 0 "+WIDTH+" "+height);
      label(groups,"No matched CDP links within this site.",24,45);return;
    }
    const rooms=[];
    for(const key of tierColumns.flat()){
      const r=places[key],ids=r.ids.filter(id=>!hiddenRoles.has(devices[id].role));
      if(!ids.length)continue;
      rooms.push({key,ids,name:[r.name,r.building].filter(Boolean).join(" · ")});
    }
    const dist=distributing.filter(()=>!hiddenRoles.has("distribution"));
    const wlc=wirelessNodes.filter(()=>!hiddenRoles.has("wlc"));
    function roomBox(room,x,y,w,h){
      const frame=elt("section","","net-group");position(frame,x,y);frame.style.width=w+"px";frame.style.height=h+"px";
      const heading=elt("h3",room.name);heading.title=room.name;frame.append(heading);
      const folded=collapsed.has(room.key);
      const button=elt("button",folded?"Expand":"Collapse");button.type="button";button.dataset.room=room.key;
      button.setAttribute("aria-label",button.textContent+" "+room.name);button.setAttribute("aria-expanded",String(!folded));
      button.onclick=()=>toggleRoom(room.key);frame.append(button);groups.append(frame);
      if(folded){
        const stub=elt("span",room.ids.length+(room.ids.length===1?" device":" devices"),"net-tier-label");position(stub,x+18,y+39);groups.append(stub);
        boxes.set("room-"+room.key,{x:x+18,y:y+39,w:110,h:24,shell:stub});
      }
    }
    if(!horizontal){
      // Order rooms by their upstream switches, then keep each room in a dedicated column.
      // A controller attached below an access switch stays below that switch.
      const wings=wlc.filter(h=>parents.get(h.id)===CORE).slice(0,2);
      const downstream=wlc.filter(h=>!wings.includes(h));
      const index=new Map(dist.map((h,i)=>[h.id,i]));
      const order=room=>{
        const ranks=room.ids.map(id=>index.get(parents.get(id))).filter(n=>n!=null);
        return ranks.length?ranks.reduce((a,b)=>a+b,0)/ranks.length:-1;
      };
      rooms.sort((a,b)=>order(a)-order(b)||a.name.localeCompare(b.name));
      const gap=30;
      const blocks=rooms.map(room=>{
        const folded=collapsed.has(room.key),ids=folded?[]:room.ids;
        const pad=folded?18:Math.max(28,12+16*(ids.length-1));
        return {room,ids,w:CARD_W+2*pad,h:folded?120:ids.length*106+36,pad};
      });
      const span=blocks.reduce((n,b)=>n+b.w+gap,0)-gap;
      WIDTH=Math.max(920,span+52,dist.length*272+48,downstream.length*260+48);
      const cx=Math.round(WIDTH/2-CARD_W/2);
      node(CORE,cx,24);
      wings.forEach((h,i)=>node(h.id,cx+(i?306:-306),24));
      const exits=(mode==="physical"?examples:logical).filter(l=>l.a===CORE&&!peers.has(l.b)).length;
      let y=175+Math.ceil(exits/2)*16;
      if(dist.length){
        dist.forEach((h,i)=>node(h.id,Math.round((i+.5)*WIDTH/dist.length-CARD_W/2),y));
        y+=168+14*Math.ceil(rooms.length/2);
      }
      let x=Math.round((WIDTH-span)/2),bottom=y;
      for(const b of blocks){
        const {room,ids,w,h,pad}=b;
        roomBox(room,x,y,w,h);
        if(ids.length)ids.forEach((id,i)=>node(id,x+pad,y+16+i*106,room.key));
        else{
          const box=boxes.get("room-"+room.key);
          box.x=x+18;box.y=y+15;box.w=w-36;box.h=54;
          box.shell.classList.add("nl-room-anchor");
          box.shell.style.width=box.w+"px";position(box.shell,box.x,box.y);
        }
        x+=w+gap;bottom=Math.max(bottom,y+h);
      }
      const slots=[];
      for(const h of downstream){
        const parent=parents.get(h.id),p=boxes.get(parent)||boxes.get("room-"+devices[parent]?.group);
        let candidate=p?Math.round(p.x+p.w/2-CARD_W/2):cx;
        let row=0;
        while(slots.some(o=>o.row===row&&Math.abs(o.x-candidate)<CARD_W+24))row++;
        node(h.id,candidate,bottom+48+row*132);slots.push({row,x:candidate});
      }
      height=Math.max(305,bottom+38,...[...boxes.values()].map(b=>b.y+b.h+56))+Math.min(crossCount,12)*16;
    }else{
      const lanes=new Map(),placed=new Set();
      function put(rank,block){
        if(!lanes.has(rank))lanes.set(rank,[]);
        lanes.get(rank).push(block);
      }
      const tier=id=>id===CORE?0:Math.max(1,devices[id]?.tier||1);
      for(const id of [CORE,...dist.map(h=>h.id),...wlc.map(h=>h.id)]){
        put(tier(id),{ids:[id],h:CARD_H});placed.add(id);
      }
      for(const room of rooms){
        put(Math.min(...room.ids.map(tier)),{...room,h:collapsed.has(room.key)?74:30+room.ids.length*100});
        if(!collapsed.has(room.key))room.ids.forEach(id=>placed.add(id));
      }
      for(const parent of placed)for(const [name,items] of peerGroups(parent)){
        const id="group:"+parent+":"+name;
        devices[id]={role:devices[items[0]].role,name,category:"Group"};
        groupNodes.push(id);
        groupLinks.push({a:parent,b:id,id,confidence:"group",local:name,remote:String(items.length),parallel:1});
        put(tier(parent)+1,{id,parent,name,items,h:56});
      }
      const columns=[...lanes.keys()].sort((a,b)=>a-b).map(i=>lanes.get(i));
      const heights=columns.map(list=>list.reduce((sum,item)=>sum+item.h+38,0));
      height=Math.max(height,...heights.map(v=>v+30));WIDTH=Math.max(670,columns.length*360-45);
      columns.forEach((list,i)=>{
        const x=24+360*i;
        let y=(height-heights[i])/2+19;
        for(const item of list){
          if(item.parent){
            const button=elt("button","","net-node nl-group-leaf");
            button.dataset.id=item.id;button.dataset.role=devices[item.id].role;
            button.dataset.branch=item.name;button.dataset.parent=item.parent;
            button.append(elt("strong",item.items.length+" "+item.name),elt("small",devices[item.parent].name));
            button.onclick=()=>showBranch(item.parent,item.name);
            position(button,x+28,y);at("nodes").append(button);
            boxes.set(item.id,{x:x+28,y,w:CARD_W,h:item.h,shell:button});
          }else if(item.key){
            roomBox(item,x,y,268,item.h);
            if(!collapsed.has(item.key))item.ids.forEach((id,j)=>node(id,x+28,y+42+100*j,item.key));
          }else node(item.ids[0],x+28,y);
          y+=item.h+38;
        }
      });
    }
    world.style.width=WIDTH+"px";world.style.height=height+"px";
    canvas.setAttribute("viewBox","0 0 "+WIDTH+" "+height);canvas.setAttribute("width",WIDTH);canvas.setAttribute("height",height);
  }
  function move(id,to) {
    const room=places[devices[id].group], from=room.ids.indexOf(id);
    if(to<0||to>=room.ids.length||from===to) return;
    room.ids.splice(from,1);room.ids.splice(to,0,id);render();
  }
  world.addEventListener("pointerdown",event=>{
    const id=event.target.closest("[data-grab]")?.dataset.grab;
    if(!id||event.button!==0)return;
    drag={id,pointer:event.pointerId};world.setPointerCapture(event.pointerId);world.setAttribute("data-dragging","");
  });
  world.addEventListener("pointermove",event=>{
    if(!drag||drag.pointer!==event.pointerId)return;
    const {id}=drag, room=places[devices[id].group], from=room.ids.indexOf(id);
    const next=room.ids.findIndex((key,index)=>{
      const rect=boxes.get(key)?.shell.getBoundingClientRect();
      return index!==from&&rect&&event.clientY>=rect.top&&event.clientY<=rect.bottom&&
        (index>from?event.clientY>rect.top+rect.height/2:event.clientY<rect.top+rect.height/2);
    });
    if(next>=0)move(id,next);
  });
  for(const name of ["pointerup","pointercancel","lostpointercapture"])world.addEventListener(name,()=>{drag=null;world.removeAttribute("data-dragging");});

  function zoomTo(fit=false) {
    const widthFit=(view.clientWidth-20)/WIDTH, heightFit=(view.clientHeight-20)/height;
    scale=manualScale ?? (fit ? Math.max(.05,Math.min(1.1,widthFit,heightFit)) : inspectorOpen?scale:Math.max(.76,Math.min(1.03,widthFit)));
    left=Math.max(8,(view.clientWidth-WIDTH*scale)/2);top=7;
    world.style.transform="translate("+left+"px,"+top+"px) scale("+scale+")";
    at("extent").style.width=Math.max(view.clientWidth,WIDTH*scale+left+8)+"px";
    at("extent").style.height=Math.max(view.clientHeight,height*scale+top+8)+"px";
    at("zoom-value").value=Math.round(scale*100)+"%";
    at("zoom-out").disabled=scale<=.2;
    at("zoom-in").disabled=scale>=2;
    mini();
  }
  function zoomBy(factor) {
    const x=(view.scrollLeft+view.clientWidth/2-left)/scale;
    const y=(view.scrollTop+view.clientHeight/2-top)/scale;
    manualScale=Math.max(.2,Math.min(2,scale*factor));
    lastFit=false;zoomTo();
    view.scrollTo(left+x*scale-view.clientWidth/2, top+y*scale-view.clientHeight/2);
  }
  function mini() {
    map.setAttribute("viewBox","0 0 "+WIDTH+" "+height);
    const dots=[...boxes.values()].map(box=>svg("rect",{x:box.x,y:box.y,width:box.w,height:box.h,rx:4,fill:"var(--edge)"}));
    const x=Math.max(0,(view.scrollLeft-left)/scale), y=Math.max(0,(view.scrollTop-top)/scale);
    dots.push(svg("rect",{x,y,width:Math.min(WIDTH-x,view.clientWidth/scale),height:Math.min(height-y,view.clientHeight/scale),
      rx:5,fill:"none",stroke:"var(--accent)","stroke-width":8}));
    map.replaceChildren(...dots);
  }
  at("map").onclick=event=>{
    const rect=map.getBoundingClientRect();
    view.scrollLeft=(event.clientX-rect.left)/rect.width*WIDTH*scale+left-view.clientWidth/2;
    view.scrollTop=(event.clientY-rect.top)/rect.height*height*scale+top-view.clientHeight/2;
  };
  view.addEventListener("scroll",mini,{passive:true});
  at("fit").onclick=()=>{manualScale=null;lastFit=true;zoomTo(true);view.scrollTo(0,0);};
  at("zoom-out").onclick=()=>zoomBy(1/1.25);
  at("zoom-in").onclick=()=>zoomBy(1.25);
  at("auto").onclick=()=>{for(const [id,order] of Object.entries(initialOrder)) places[id].ids=[...order];render();};
  at("layout").onchange=()=>{
    horizontal=at("layout").value==="group";manualScale=null;lastFit=false;
    collapsed.clear();
    if(at("layout").value==="rooms")for(const id of Object.keys(places))collapsed.add(id);
    if(at("layout").value==="rooms"){selected="";selectedLink=null;inspectorOpen=false;open.clear();}
    render();view.scrollTo(0,0);
  };
  at("all-cdp").onclick=()=>{
    if(open.size===branchSources.size){open.clear();if(devices[selected]?.parent)selected=devices[selected].parent;}
    else branchSources.forEach(id=>open.add(id));
    activeGroup="";selected="";selectedLink=null;inspected="";inspectorOpen=open.size>0;
    selectState();details();at("inspector").scrollTop=0;
    at("all-cdp").textContent=open.size===branchSources.size?"Collapse all CDP":"Expand all CDP";
  };
  at("trace").onclick=()=>{trace=!trace;at("trace").setAttribute("aria-pressed",String(trace));selectState();};
  at("interfaces").onchange=selectState;
  at("cross").onchange=()=>{crossSetting=at("cross").checked;selectedLink=null;render();};
  for(const button of root.querySelectorAll("[data-view]")) button.onclick=()=>{
    mode=button.dataset.view;selectedLink=null;
    at("cross").disabled=!crossCount||mode==="physical";
    for(const option of root.querySelectorAll("[data-view]")) option.setAttribute("aria-pressed",String(option===button));
    render();
  };
  for(const [key,value] of Object.entries(types)) {
    const mark=elt("span");const dot=elt("i","","role-key");dot.dataset.role=key;mark.append(dot,value);
    at("type-legend").append(mark);
    if(key==="core") continue;
    const label=elt("label");const input=elt("input");input.type="checkbox";input.value=key;input.checked=true;
    input.onchange=()=>{
      if(input.checked)hiddenRoles.delete(key);else hiddenRoles.add(key);
      if(hiddenRoles.has(devices[selected]?.role))selected="";
      render();
    };
    label.append(input,value);at("roles").append(label);
  }
  const search=at("search"), results=at("results");
  function matches() {
    const value=search.value.trim().toLowerCase(), compact=value.replace(/[:-]/g,"");
    return value ? Object.keys(devices).filter(id=>{
      if(groupNodes.includes(id))return false;
      const node=devices[id];
      return (node.name+" "+node.ip).toLowerCase().includes(value)||Boolean(compact&&[node.arpMac,node.baseMac].some(mac=>mac?.replace(/:/g,"").includes(compact)));
    }) : [];
  }
  search.oninput=()=>{
    results.hidden=!search.value.trim();
    const choices=matches();
    results.replaceChildren(...choices.map(id=>{
      const button=elt("button",devices[id].name+" · "+devices[id].ip);button.type="button";
      button.onclick=()=>{results.hidden=true;reveal(id);};return button;
    }));
    if(!choices.length)results.append(elt("p","No matching devices","net-note"));
  };
  search.onkeydown=event=>{
    if(event.key==="Escape")results.hidden=true;
    if(event.key==="Enter"&&matches().length){event.preventDefault();results.hidden=true;reveal(matches()[0]);}
  };
  root.addEventListener("focusout",event=>{if(!event.relatedTarget?.closest(".net-search"))results.hidden=true;});

  const round=n=>Math.round(n*100)/100;
  let routeWorker=null;
  function route() {
    routeWorker?.terminate();routeWorker=null;
    at("edges").removeAttribute("aria-busy");
    if(at("notice").textContent.includes("connections could not be drawn"))at("notice").hidden=true;
    const initial=mode==="physical"?examples:logical;
    const byRoom=id=>collapsed.has(devices[id]?.group) ? "room-"+devices[id].group : id;
    const output=[], seen=new Map();
    const includeCross=mode==="physical"||crossSetting;
    for(const example of [...initial,...groupLinks]) {
      if(hiddenRoles.has(devices[example.a].role)||hiddenRoles.has(devices[example.b].role))continue;
      if(peers.has(example.b)||peers.has(example.a))continue;
      if(isCross(example)&&!includeCross)continue;
      const edge={...example,a:byRoom(example.a),b:byRoom(example.b)};
      const key=JSON.stringify([...([edge.a,edge.b].sort()),mode==="physical"&&edge.a===example.a&&edge.b===example.b?edge.id:""]);
      if(edge.a===edge.b||!boxes.has(edge.a)||!boxes.has(edge.b))continue;
      if(seen.has(key)){
        const group=seen.get(key);group.parallel+=edge.parallel;
        if(edge.confidence==="one")group.confidence="one";
        continue;
      }
      seen.set(key,edge);output.push(edge);
    }
    paths=[];
    const xs=new Set([6,WIDTH-6]),ys=new Set([5,height-5]),slots=new Map(),anchors=new Map();
    obstacles=[...boxes.values()].map(({x,y,w,h})=>({l:x-4,r:x+w+4,t:y-4,b:y+h+4}));
    const bounds=world.getBoundingClientRect(), ratio=bounds.width/WIDTH;
    for(const label of at("groups").querySelectorAll(".net-tier-label:not(span), .net-group h3, .net-group button, .net-building")) {
      const range=document.createRange();
      range.selectNodeContents(label);
      const rect=label.matches("button, h3")?label.getBoundingClientRect():range.getBoundingClientRect();
      obstacles.push({l:(rect.left-bounds.left)/ratio,r:(rect.right-bounds.left)/ratio,
        t:(rect.top-bounds.top)/ratio,b:(rect.bottom-bounds.top)/ratio});
    }
    for(const rect of obstacles)for(const gap of [2,15,29]){
      if(rect.l-gap>0)xs.add(rect.l-gap);
      if(rect.r+gap<WIDTH)xs.add(rect.r+gap);
      if(rect.t-gap>0)ys.add(rect.t-gap);
      if(rect.b+gap<height)ys.add(rect.b+gap);
    }
    // Reserve the center fan before routing remaining lateral or cross-room edges.
    const direct=new Set();
    function reserve(edge,raw){
      const points=simplify(raw);
      for(let i=1;i<points.length;i++){
        const [x,y]=points[i-1],[u,v]=points[i];
        if(obstacles.some((o,j)=>{
          if(j<boxes.size&&(o.l===boxes.get(edge.a).x-4&&o.t===boxes.get(edge.a).y-4||
             o.l===boxes.get(edge.b).x-4&&o.t===boxes.get(edge.b).y-4))return false;
          return Math.min(x,u)<o.r&&Math.max(x,u)>o.l&&Math.min(y,v)<o.b&&Math.max(y,v)>o.t;
        }))return;
      }
      paths.push({edge,points,segments:points.slice(1).map((end,i)=>({start:points[i],end,jumps:[]}))});
      direct.add(edge);
    }
    if(!horizontal&&boxes.has(CORE)){
      const hub=boxes.get(CORE),fan=[],attached=new Map(),outlets=new Map();
      for(const edge of output){
        if(edge.a!==CORE)continue;
        const box=boxes.get(edge.b);
        if(!attached.has(box))attached.set(box,[]);
        attached.get(box).push(edge);
      }
      for(const [box,list] of attached){
        const side=box.x+box.w/2<hub.x+hub.w/2?-1:1;
        const room=devices[list[0].b]?.group;
        const group=room&&places[room];
        const slot=group?group.ids.filter(id=>boxes.has(id)).indexOf(list[0].b):-1;
        for(const [i,edge] of list.entries()){
          const offset=(i-(list.length-1)/2)*16;
          if(box.y===hub.y){
            const y=hub.y+hub.h/2+offset;
            if(Math.abs(offset)<hub.h/2-4)reserve(edge,[[hub.x+(side>0?hub.w:0),y],[box.x+(side>0?0:box.w),y]]);
          }else if(slot>0){
            const lane=(outlets.get(room)||0)+1;outlets.set(room,lane);
            const end=box.x+(side>0?box.w:0),y=box.y+box.h/2+offset;
            if(Math.abs(offset)<box.h/2-4)fan.push({edge,x:end+side*lane*16,y,end});
          }else if(Math.abs(offset)<box.w/2-4)fan.push({edge,x:box.x+box.w/2+offset,y:box.y});
        }
      }
      fan.sort((a,b)=>a.x-b.x);
      const stride=Math.min(16,(hub.w-16)/Math.max(1,fan.length-1));
      fan.forEach(({edge,x,y,end},i)=>{
        const a=round(hub.x+hub.w/2+(i-(fan.length-1)/2)*stride);
        const mid=hub.y+hub.h+28+Math.min(i,fan.length-1-i)*16;
        if(mid>y-9)return;
        const pts=[[a,hub.y+hub.h],[a,mid],[x,mid],[x,y]];
        if(end!==undefined)pts.push([end,y]);
        reserve(edge,pts);
      });
      for(const edge of output){
        if(direct.has(edge)||devices[edge.b]?.role!=="wlc")continue;
        const a=boxes.get(edge.a),b=boxes.get(edge.b);
        if(b.y>a.y+a.h&&output.filter(e=>e.a===edge.a&&e.b===edge.b).length===1){
          const x=a.x+a.w/2,y=a.y+a.h,dst=b.x+b.w/2;
          const gap=16+(a.w===CARD_W?26:18);
          for(const side of [a.x>hub.x?-1:1,a.x>hub.x?1:-1]){
            const lane=x+side*(a.w/2+gap);
            reserve(edge,[[x,y],[x,y+12],[lane,y+12],[lane,b.y-24],[dst,b.y-24],[dst,b.y]]);
            if(direct.has(edge))break;
          }
        }
      }
    }
    // Reserve an outside lane for cross-room links before falling back to the obstacle grid.
    let gutter=0;
    if(!horizontal)for(const edge of output){
      if(!isCross(edge)||direct.has(edge))continue;
      const a=boxes.get(edge.a),b=boxes.get(edge.b);
      const y=height-20-16*gutter;
      if(y<Math.max(a.y+a.h,b.y+b.h)+10)continue;
      const sign=a.x<=b.x?-1:1;
      const x1=sign<0?a.x:a.x+a.w,x2=sign<0?b.x+b.w:b.x;
      const roomEdge=(box,id,side)=>{
        const frame=box.shell.closest(".net-group")||[...at("groups").querySelectorAll(".net-group")].find(r=>r.querySelector("button")?.dataset.room===devices[id]?.group);
        return frame?(side===-1?frame.offsetLeft-12:frame.offsetLeft+frame.offsetWidth+12):box.x+(side===-1?-18:box.w+18);
      };
      const l=roomEdge(a,edge.a,sign),r=roomEdge(b,edge.b,-sign);
      const v=a.y+a.h*.72,u=b.y+b.h*.72;
      reserve(edge,[[x1,v],[l,v],[l,y],[r,y],[r,u],[x2,u]]);
      if(direct.has(edge))gutter++;
    }
    if(direct.size===output.length)return;
    function register(edge,end,side) {
      const key=edge[end]+side;
      if(!slots.has(key))slots.set(key,[]);
      slots.get(key).push({edge,end,side});
    }
    for(const edge of output) {
      if(direct.has(edge))continue;
      const a=boxes.get(edge.a),b=boxes.get(edge.b);
      const across=horizontal||(!(a.y+a.h<b.y||b.y+b.h<a.y)&&Math.abs(a.x-b.x)>a.w);
      const downward=a.y+a.h<b.y;
      if(across&&Math.abs(a.x-b.x)>=Math.min(a.w,b.w)){
        register(edge,"a",a.x<b.x?"r":"l");register(edge,"b",a.x<b.x?"l":"r");continue;
      }
      register(edge,"a",downward?"b":"r");
      register(edge,"b",downward?"t":"r");
    }
    for(const list of slots.values()){
      const axis=["l","r"].includes(list[0].side)?"y":"x";
      list.sort((a,b)=>boxes.get(a.edge[a.end==="a"?"b":"a"])[axis]-boxes.get(b.edge[b.end==="a"?"b":"a"])[axis]);
      list.forEach(({edge,end,side},i)=>{
        const box=boxes.get(edge[end]);
        const span=(axis==="y"?box.h:box.w)-16;
        const ratio=.5+(i-(list.length-1)/2)*Math.min(1/Math.max(1,list.length-1),Math.max(14/span,1/(list.length+1)));
        const pin=side==="r"||side==="l" ? [side==="l"?box.x:box.x+box.w,round(box.y+8+(box.h-16)*ratio)] :
          [round(box.x+8+(box.w-16)*ratio),side==="t"?box.y:box.y+box.h];
        const outer=side==="r"||side==="l" ? [pin[0]+(side==="l"?-6:6),pin[1]] : [pin[0],pin[1]+(side==="t"?-6:6)];
        anchors.set(edge.id+end,{pin,outer,side,offset:i-(list.length-1)/2});
        xs.add(outer[0]);ys.add(outer[1]);
      });
    }
    // Give each branch a separate bend near the middle of the gap. Use the
    // obstacle grid when this simple path hits a device, caption or previous lane.
    const bends=new Map();
    for(const edge of output){
      if(direct.has(edge))continue;
      const a=anchors.get(edge.id+"a"),b=anchors.get(edge.id+"b");
      if(!(a.side==="r"&&b.side==="l"||a.side==="b"&&b.side==="t"))continue;
      const axis=a.side==="r"?0:1,offset=Math.abs(a.offset)>Math.abs(b.offset)?a.offset:b.offset;
      const gap=b.outer[axis]-a.outer[axis];
      if(gap<34)continue;
      const sign=b.outer[1-axis]>a.outer[1-axis]?-1:1;
      const mid=round((a.outer[axis]+b.outer[axis])/2+Math.max(-gap/2+14,Math.min(gap/2-14,sign*offset*14)));
      const one=[...a.outer],two=[...b.outer];
      one[axis]=two[axis]=mid;
      (axis?ys:xs).add(mid);bends.set(edge.id,[one,two]);
    }
    const booked=paths.flatMap(p=>p.segments);
    const job={site:true,xs,ys,obstacles,booked,output:output.filter(e=>!direct.has(e)),anchors,bends};
    const commit=result=>{
      paths.push(...result);
      if(result.length<job.output.length){
        at("notice").textContent=(job.output.length-result.length)+" connections could not be drawn. Expand rooms or switch layout to inspect them.";
        at("notice").hidden=false;
      }
    };
    if(output.length<32&&xs.size*ys.size<35000){commit(routeRemaining(job));return;}
    try{routeWorker=new Worker("/topology_layout.js");}catch{commit(routeRemaining(job));return;}
    const current=routeWorker;
    at("edges").setAttribute("aria-busy","true");
    const finish=result=>{
      if(current!==routeWorker||disposed)return;
      current.terminate();routeWorker=null;at("edges").removeAttribute("aria-busy");
      commit(result);intersections();selectState();
    };
    current.onmessage=e=>finish(e.data);
    current.onerror=()=>{if(current===routeWorker&&!disposed)finish(routeRemaining(job));};
    current.postMessage(job);
  }
  function intersections() {
    const horizontal=[],vertical=[];
    for(const p of paths) for(const part of p.segments) {
      part.jumps=[];(part.start[1]===part.end[1]?horizontal:vertical).push({part,p});
    }
    for(const {part:h,p:own} of horizontal) {
      const y=h.start[1],lo=Math.min(h.start[0],h.end[0]),hi=Math.max(h.start[0],h.end[0]);
      const breaks=[...new Set(vertical.filter(({part:v,p})=>p!==own&&v.start[0]>lo+6&&v.start[0]<hi-6&&
        y>Math.min(v.start[1],v.end[1])+3&&y<Math.max(v.start[1],v.end[1])-3).map(({part})=>part.start[0]))].sort((a,b)=>a-b);
      for(const [i,x] of breaks.entries()){
        const r=Math.min(5,(x-(breaks[i-1]??-Infinity))/2-1,((breaks[i+1]??Infinity)-x)/2-1);
        if(r>=2&&!obstacles.some(o=>x+r>o.l&&x-r<o.r&&y>o.t&&y-r<o.b))h.jumps.push({x,r});
      }
      if(h.start[0]>h.end[0])h.jumps.reverse();
    }
  }
  function paint(active) {
    const base=document.createDocumentFragment(),hits=document.createDocumentFragment(),arches=document.createDocumentFragment();
    const tip=at("tip"),labels=[];
    for(const {edge,points,segments} of paths){
      let line="M "+points[0].join(" ");
      const css="net-wire "+edge.confidence+(active.has(edge.id)?" matched":selected?" faded":"");
      const description=edge.confidence==="group"?edge.remote+" "+edge.local:edge.local+" ↔ "+edge.remote+(edge.parallel>1?" · ×"+edge.parallel:"");
      for(const segment of segments){
        const step=Math.sign(segment.end[0]-segment.start[0]),y=segment.start[1];
        for(const {x,r} of segment.jumps){
          const from=x-step*r,to=x+step*r,d="A "+r+" "+r+" 0 0 "+(step>0?1:0)+" "+to+" "+y;
          line+=" L "+from+" "+y+" "+d;
          const jump="M "+from+" "+y+" "+d;
          arches.append(svg("path",{d:jump,class:"net-wire net-mask"}),svg("path",{d:jump,class:css}));
        }
        line+=" L "+segment.end.join(" ");
      }
      const stroke=svg("path",{d:line,class:css,"data-link":edge.id});
      base.append(stroke);
      const text=edge.parallel>1?"×"+edge.parallel:at("interfaces").checked&&edge.confidence!=="group"?description:"";
      if(text){
        const best=segments.reduce((a,b)=>Math.abs(a.end[0]-a.start[0])+Math.abs(a.end[1]-a.start[1])>=Math.abs(b.end[0]-b.start[0])+Math.abs(b.end[1]-b.start[1])?a:b);
        const tag=svg("text",{x:(best.start[0]+best.end[0])/2+4,y:(best.start[1]+best.end[1])/2-5,opacity:selected&&!active.has(edge.id) ? .18 : 1});
        const x=(best.start[0]+best.end[0])/2,y=(best.start[1]+best.end[1])/2;
        const w=text.length*6.3+10;
        const rect={l:x-w/2,r:x+w/2,t:y-11,b:y+9};
        if(![...obstacles,...labels].some(o=>rect.l<o.r&&rect.r>o.l&&rect.t<o.b&&rect.b>o.t)){
          labels.push(rect);tag.setAttribute("x",x);tag.setAttribute("y",y+3);tag.setAttribute("text-anchor","middle");
          tag.textContent=text;base.append(tag);
        }
      }
      const hit=svg("path",{d:line,class:"net-hit"});
      hit.onpointermove=event=>{
        const r=root.querySelector(".net-scene").getBoundingClientRect();
        tip.hidden=false;tip.textContent=description+" · "+({both:"CDP both sides",one:"CDP one side",group:"Endpoint group"}[edge.confidence]);
        tip.style.left=Math.max(3,Math.min(r.width-tip.offsetWidth-5,event.clientX-r.left+8))+"px";
        tip.style.top=Math.max(2,event.clientY-r.top-tip.offsetHeight-7)+"px";
      };
      hit.onpointerleave=()=>{tip.hidden=true;};
      hit.onclick=()=>{
        if(edge.confidence==="group"){showBranch(edge.a,edge.local);return;}
        activeGroup="";
        const original=(mode==="physical"?examples:logical).find(link=>link.id===edge.id);
        selected=devices[edge.b]?edge.b:original.b;selectedLink=edge.id;details();selectState();
      };
      hits.append(hit);
    }
    canvas.replaceChildren(base,arches,hits);
  }
  function render(){
    layout();route();intersections();zoomTo(lastFit);selectState();details();
    at("all-cdp").textContent=open.size===branchSources.size?"Collapse all CDP":"Expand all CDP";
    at("all-cdp").disabled=!branchSources.size;
    at("trace").disabled=!CORE;
    at("trace").textContent=devices[CORE]?.role==="core"?"Trace from Core":"Trace from layout root";
    const visibleCDP=snapshot.discovered.filter(n=>!hiddenRoles.has(devices[n.id].role)).length;
    at("cross-count").textContent="Cross-links ("+crossCount+(mode!=="physical"&&!crossSetting&&crossCount?" hidden":"")+")";
    at("cross").checked=mode==="physical"||crossSetting;
    at("snapshot").textContent=snapshot.inventoryRows+" inventory rows · "+snapshot.nodes.length+" devices · "+snapshot.links.length+
      " site links · CDP peers grouped "+visibleCDP+"/"+snapshot.discovered.length+" · Latest CDP "+stamp(snapshot.latest)+
      (mode==="logical"?" · Parallel links grouped by device pair":"");
  }
  function renderUnlinked(){
    const items=snapshot.nodes.filter(node=>!node.linked);
    at("unlinked-title").textContent="Inventory without matched CDP links · "+items.length;
    at("unlinked").replaceChildren(...items.map(host=>{
      const button=elt("button",host.name);button.type="button";button.onclick=()=>pick(host.id);return button;
    }));
  }
  const picker=at("site"), siteResults=at("site-results");
  let siteOptions=[], activeOption=-1, pendingSite="";
  const siteLabel=()=>snapshot.sites.find(site=>site.key===snapshot.site)?.label||"";
  function selectOption(index){
    activeOption=index;
    [...siteResults.querySelectorAll('[role="option"]')].forEach((option,i)=>{
      option.toggleAttribute("data-highlighted",i===index);
      option.setAttribute("aria-selected",String(i===index));
    });
    if(index<0){picker.removeAttribute("aria-activedescendant");return;}
    const selected=siteResults.querySelectorAll('[role="option"]')[index];
    picker.setAttribute("aria-activedescendant",selected.id);
    selected.scrollIntoView({block:"nearest",container:"nearest"});
  }
  function showSites(query=picker.value){
    const term=query.trim().toLowerCase();
    siteOptions=snapshot.sites.filter(item=>item.label.toLowerCase().includes(term));
    const buttons=siteOptions.map((site,index)=>{
      const button=elt("button",site.label);button.type="button";button.setAttribute("role","option");
      button.id="topology-site-option-"+index;button.tabIndex=-1;
      button.onmousedown=event=>event.preventDefault();
      button.onclick=()=>chooseSite(site.key);
      return button;
    });
    siteResults.replaceChildren(...(buttons.length?buttons:[elt("p","No matching sites","net-note")]));
    siteResults.hidden=false;picker.setAttribute("aria-expanded","true");
    selectOption(-1);
  }
  function closeSites(){
    siteResults.hidden=true;picker.setAttribute("aria-expanded","false");
    picker.removeAttribute("aria-activedescendant");
    picker.value=siteLabel();
    activeOption=-1;
  }
  function chooseSite(key){
    pendingSite=key;closeSites();refresh();
  }
  picker.onfocus=()=>{picker.select();showSites("");};
  picker.oninput=()=>showSites();
  picker.onkeydown=event=>{
    if(event.key==="Escape"&&!siteResults.hidden){event.preventDefault();event.stopPropagation();closeSites();}
    if(event.key==="ArrowDown"||event.key==="ArrowUp"){
      event.preventDefault();
      if(siteResults.hidden)showSites("");
      const step=event.key==="ArrowDown"?1:-1;
      if(siteOptions.length)selectOption(activeOption<0?(step===1?0:siteOptions.length-1):
        (activeOption+step+siteOptions.length)%siteOptions.length);
    }
    if(event.key==="Enter"&&!siteResults.hidden&&siteOptions.length){
      event.preventDefault();chooseSite(siteOptions[Math.max(0,activeOption)].key);
    }
  };
  root.addEventListener("focusout",event=>{
    if(event.target.closest(".net-site")&&!event.relatedTarget?.closest(".net-site"))closeSites();
  });
  async function refresh(){
    if(disposed||!panel.isConnected)return;
    const active=++request;
    at("refresh").disabled=true;at("notice").hidden=true;
    try{
      const data=await api("config/site-topology",{site:fixedSite||pendingSite||rememberedTopologySite||fold(state.site || "")});
      if(disposed||!panel.isConnected||active!==request)return;
      if(fixedSite&&fixedSite!==data.site)throw new Error("Site is no longer available.");
      if(!fixedSite)rememberedTopologySite=data.site;
      picker.disabled=!data.sites.length;
      setData(data);
      at("active-site").textContent=siteLabel() ? "Site: "+siteLabel() : "No site selected";
      if(siteResults.hidden)picker.value=siteLabel();
      render();
      if(!data.nodes.length){at("notice").textContent="Add a Location(Eng) value to an asset in Inventory, then refresh.";at("notice").hidden=false;}
    }catch(error){
      if(panel.isConnected&&active===request){at("notice").textContent=error.message;at("notice").hidden=false;}
    }finally{
      if(panel.isConnected&&active===request){pendingSite="";at("refresh").disabled=false;}
    }
  }
  const full=at("fullscreen");
  const webview=window.chrome?.webview;
  function updateFullScreen(){
    const enabled=document.fullscreenElement===root||root.hasAttribute("data-enlarged");
    full.textContent=enabled?"Exit full screen":"Full screen";
    full.setAttribute("aria-pressed",String(enabled));
    requestAnimationFrame(()=>zoomTo(lastFit));
  }
  async function setFullScreen() {
    if(webview){
      const id=crypto.randomUUID(), enabled=!root.hasAttribute("data-enlarged");
      full.disabled=true;
      const receive=event=>{
        if(event.data?.type!=="topology-fullscreen"||event.data.id!==id)return;
        window.clearTimeout(timeout);webview.removeEventListener("message",receive);
        full.disabled=false;
        root.toggleAttribute("data-enlarged",event.data.enabled===true);updateFullScreen();
        if(root.isConnected)full.focus({preventScroll:true});
      };
      const timeout=window.setTimeout(()=>{
        webview.removeEventListener("message",receive);full.disabled=false;
        at("notice").textContent="Windows did not confirm the full-screen change.";at("notice").hidden=false;
      },4000);
      webview.addEventListener("message",receive);
      webview.postMessage({type:"topology-fullscreen",id,enabled});
      return;
    }
    if(document.fullscreenElement===root){await document.exitFullscreen();return;}
    if(root.hasAttribute("data-enlarged")){root.removeAttribute("data-enlarged");updateFullScreen();return;}
    try{await root.requestFullscreen();}
    catch{root.setAttribute("data-enlarged","");updateFullScreen();}
  }
  full.onclick=setFullScreen;
  root.addEventListener("fullscreenchange",updateFullScreen);
  function exitOnEscape(event){
    if(event.key==="Escape"&&root.hasAttribute("data-enlarged")&&!full.disabled){event.preventDefault();setFullScreen();}
  }
  document.addEventListener("keydown",exitOnEscape);
  at("refresh").onclick=refresh;
  const observer=new ResizeObserver(()=>zoomTo(lastFit));
  observer.observe(view);
  const instance={panel,refresh,reveal,disconnect(){
    disposed=true;request++;routeWorker?.terminate();routeWorker=null;
    observer.disconnect();document.removeEventListener("keydown",exitOnEscape);
  }};
  if(!fixedSite)activeSiteTopology=instance;
  refresh().then(()=>{if(!disposed)onMounted?.(instance);});
  return instance;
}
