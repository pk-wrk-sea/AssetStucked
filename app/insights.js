"use strict";
const InsightUI = (() => {
  const groups={advisor:["advisor","history"],hardware:["stack","parts","changes","missing"],review:["review"]};
  const names={advisor:"BPDU Guard Advisor",history:"Historical Analysis",stack:"Stack Overview",parts:"Hardware Components",
    changes:"Hardware Changes",missing:"Add missing members",review:"Bulk inventory review"};
  const columns={
    advisor:"Device IP Interface Status History RX TX Guard PortFast VLAN Link Mode Operational Neighbor MACs Samples Reason Site Company Captured Instances",
    history:"Device IP Interface Captured Status RX Delta TX Instances Guard PortFast VLAN Mode Neighbor MACs Site Company",
    stack:"Device IP Status Members Assets Matched Inventory Components Roles Site Company Captured",
    parts:"Device IP Member Component Location PID VID Serial Role State Description Line Site Company Captured",
    changes:"Device IP Status Location Previous PID OldSerial Serial From Captured Site Company",
    missing:"Device IP Member PID VID Serial Status Site Company Captured",
    review:"Device IP AssetSerial Field Existing Collected Status Source Line Site Company Captured"
  };
  const tips={
    advisor:"Only confirmed access edges with one learned client MAC and sufficient evidence qualify. Verify the endpoint before generating text.",
    history:"Compare up to five saved observations per IP. Delta is unavailable after resets, identity changes or missing counters.",
    stack:"Select a device to inspect its hardware. A stack candidate needs show switch to verify live member states.",
    parts:"Inventory from show inventory. Empty member numbers indicate that the parent could not be confirmed.",
    changes:"Compare consecutive hardware inventories across the five latest captures. Incomplete captures cannot confirm removal.",
    missing:"Review each member before adding it. New members share the management IP. Components remain separate.",
    review:"Changed and empty fields are selected by default. Review identity fields individually. No changes are written until confirmation."
  };
  let job, scope, report, data, cols, selected, filtered, prefs, session=0;
  const supports=m=>Object.hasOwn(groups,m);
  const call=(path,params={})=>api("insights/"+path,params);
  const b=(label,action,extra="",cls="small")=>btn(label,"insight-"+action,cls,extra);
  const attr=n=>' data-i="'+n+'"';
  const panel=()=>$("#config-panel");
  const incoming=r=>r._manual || r._locked;
  const string=v=>v==null?"":typeof v==="object"?Object.entries(v).map(([k,n])=>k+" = "+n).join(" · "):String(v);
  const statusKey=()=>report==="parts"?"Component":"Status";
  const options=(list,placeholder,value="")=>'<option value="">'+esc(placeholder)+'</option>'+[...new Set(list.filter(Boolean))].sort().map(x=>'<option '+(value===x?'selected':'')+' value="'+esc(x)+'">'+esc(x)+'</option>').join("");
  const visible=(r)=>!r._locked;
  const bulk=(r)=>visible(r)&&!r._manual;
  const choose=(rows,on)=>rows.forEach(r=>on?selected.add(r._i):selected.delete(r._i));
  const leave=()=>{
    session++;
    if(job?.token && !job.finished) call("cancel",{token:job.token}).catch(()=>{});
    job=data=filtered=null;
  };
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  async function mount(mode) {
    leave();
    const local=session, target=panel();
    const run=job={mode,scope:scope||{},token:null,finished:false};
    scope=null;
    try{
      target.innerHTML='<section class="panel panel-pad form-stack"><h2>'+esc(names[groups[mode][0]])+'</h2><div id="ix-progress" role="status">Reading the snapshot index…</div><progress class="progress"></progress><div>'+b("Cancel","cancel")+'</div></section>';
      run.token=(await call("start",{mode,scope:run.scope})).token;
      while(local===session){
        const stat=await call("status",{token:run.token});
        if(local!==session)return;
        if(stat.error)throw new Error(stat.error);
        if(stat.finished){
          Object.assign(run,stat);
          return await show(groups[mode][0]);
        }
        $("#ix-progress").textContent=format(stat.done)+" of "+format(stat.total)+" devices analyzed";
        $("progress",target).max=stat.total||1;
        $("progress",target).value=stat.done;
        await pause(300);
      }
    }catch(error){ if(local===session) target.innerHTML=empty(error.message)+b("Try again","refresh"); }
  }
  async function show(table,focus={}) {
    const run=job, local=++session;
    report=table;
    panel().innerHTML='<p class="empty" role="status">Loading '+esc(names[table])+'…</p>';
    const items=[];
    while(items.length<run.counts[table]){
      const chunk=await call("rows",{token:run.token,table,offset:items.length});
      if(local!==session)return;
      if(!chunk.rows.length)break;
      items.push(...chunk.rows);
    }
    if(local!==session)return;
    data=items;
    data.forEach((r,i)=>{r._i=i;});
    cols=columns[table].split(" ");
    prefs={page:0,size:20,sort:"",desc:false,search:"",field:"",company:"",site:"",status:"",...focus};
    selected=new Set();
    if(table==="review")choose(data.filter(bulk),true);
    const pick=(key,label,values)=>'<select aria-label="'+label+'" data-ix="'+key+'">'+options(values,label,prefs[key])+'</select>';
    const n=x=>data.filter(x).length;
    const stats=table==="advisor"?[["Ports analyzed",data.length],["Recommended",n(r=>r.Status==="Recommended")],["Protected",n(r=>r.Status==="Protected")],["Review / conflicts",n(r=>["Review","Policy conflict","BPDU detected"].includes(r.Status))]]:
      table==="stack"?[["Devices",data.length],["Stacks / candidates",n(r=>["Switch stack","Stack candidate"].includes(r.Status))],["Virtual pairs",n(r=>["StackWise Virtual","VSS"].includes(r.Status))],["Inventory mismatch",n(r=>r.Inventory==="Mismatch")]]:
      table==="review"?[["Assets",new Set(data.map(r=>r._asset)).size],["Ready fields",n(bulk)],["Manual fields",n(r=>r._manual&&!r._locked)],["Blocked fields",n(r=>r._locked&&r.Status!=="No changes")]]:[];
    const scoped=Object.keys(run.scope).length;
    panel().innerHTML='<div class="ix-shell form-stack"><div class="ix-line"><div class="actions">'+groups[run.mode].map(k=>b(names[k]+' · '+format(run.counts[k]),"tab",' data-k="'+k+'"',k===table?'small primary':'small')).join("")+'</div><div class="actions">'+
      (scoped?b("All saved devices","alljobs"):'')+b("Refresh data","refresh")+'</div></div>'+
      (stats.length?'<div class="ix-metrics">'+stats.map(([k,v])=>'<div><strong>'+format(v)+'</strong><span>'+esc(k)+'</span></div>').join("")+'</div>':'')+
      '<div class="ix-note">'+(scoped?'Current collection · ':'Latest saved captures · ')+format(run.total)+' IPs · '+esc(tips[table])+'</div>'+
      (run.skipped.length?'<details><summary>'+format(run.skipped.length)+' skipped or unavailable</summary>'+esc(run.skipped.join(", "))+'</details>':'')+
      '<section class="panel ix-panel"><div class="toolbar"><div class="actions"><input type="search" data-ix="search" aria-label="Search report" placeholder="Search report" value="'+esc(prefs.search)+'">'+
      pick("field","All columns",cols)+pick("company","All companies",data.map(r=>r.Company))+pick("site","All sites",data.map(r=>r.Site))+
      pick("status",table==="parts"?"All components":"All statuses",data.map(r=>r[statusKey()]))+
      (table==="review"?pick("which","All fields",data.map(r=>r.Field))+pick("device","All devices",data.map(r=>r.Device+" · "+r.IP)):'')+b("Reset filters","reset")+'</div>'+
      '<div class="actions"><select id="ix-export" aria-label="CSV scope"><option value="filtered">Filtered rows</option><option value="selected">Selected rows</option><option value="all">All rows</option></select>'+b("Export CSV","export")+'</div></div>'+
      '<div class="toolbar"><div class="actions"><strong id="ix-count"></strong>'+b(table==="review"?"Select eligible fields":"Select all filtered","all")+
      (table==="review"?b("Only filtered","only")+b("Empty only","empty")+b("Changed only","changed"):"")+b("Clear selection","clear")+'</div>'+
      (table==="parts"?b("Member tree","tree"):table==="advisor"?b("Generate config","generate","","primary small"):table==="review"||table==="missing"?b(table==="review"?"Review changes":"Review members","confirm","","primary small"):"")+'</div>'+
      '<div id="ix-grid" class="table-wrap" tabindex="0"></div><div class="table-foot" id="ix-page"></div></section></div>';
    for(const input of $$("[data-ix]")){
      let timer;
      input.addEventListener(input.tagName==="SELECT"?"change":"input",()=>{
        if(local!==session)return;
        if(input.dataset.ix==="search"){prefs.ip="";prefs.port="";}
        prefs[input.dataset.ix]=input.value;
        prefs.page=0;
        clearTimeout(timer);
        if(input.tagName==="SELECT")filter();
        else timer=setTimeout(()=>{if(local===session)filter();},110);
      });
    }
    filter();
  }
  function filter(){
    const p=prefs, q=p.search.trim().toLowerCase();
    filtered=data.filter(r=>(!p.company||r.Company===p.company)&&(!p.site||r.Site===p.site)&&(!p.which||r.Field===p.which)&&(!p.device||p.device===r.Device+" · "+r.IP)&&(!p.status||r[statusKey()]===p.status)&&
      (!p.ip||r.IP===p.ip)&&(!p.port||r.Interface===p.port)&&(!q||(p.field?[p.field]:cols).some(k=>string(r[k]).toLowerCase().includes(q))));
    if(p.sort){
      const cmp=new Intl.Collator("en",{numeric:true,sensitivity:"base"});
      filtered.sort((a,b)=>cmp.compare(string(a[p.sort]),string(b[p.sort]))*(p.desc?-1:1));
    }
    grid();
  }
  function detail(r,k){
    if(!r)return "";
    const s=string(r[k]);
    if(k==="Status"||k==="Inventory"){
      const tone=/Protected|Matched|Stable|Recommended|Ready|Added|Empty|Consistent/.test(s)?"good":/conflict|Mismatch|BPDU detected|Removed|Duplicate/.test(s)?"bad":"";
      return '<span class="ix-status '+tone+'">'+esc(s)+'</span>';
    }
    if(report==="advisor"&&k==="Interface")return b(esc(s),"details",attr(r._i),"ix-link");
    if((report==="stack"||report==="advisor")&&k==="Device")return b(esc(s),"details",attr(r._i),"ix-link");
    return esc(s)||"—";
  }
  function grid(keep=false){
    const p=prefs, wrap=$("#ix-grid"), scroll=[wrap.scrollLeft,keep?wrap.scrollTop:0];
    const size=p.size||Math.max(1,filtered.length), pages=Math.max(1,Math.ceil(filtered.length/size));
    p.page=Math.max(0,Math.min(p.page,pages-1));
    const start=p.page*size,rows=filtered.slice(start,start+size);
    const widths=JSON.parse(localStorage.getItem("ix-width-"+report)||"{}");
    const w=cols.map(k=>widths[k]||({Device:220,Interface:172,Status:188,Reason:390,Captured:190,Description:250,Existing:200,Collected:200,Location:240,Roles:245,Source:205,Line:70,RX:84,TX:84,Delta:80,History:202,IP:136,Site:113,Company:110}[k]||144));
    const line=r=>'<tr data-selected="'+selected.has(r._i)+'"><td><input type="checkbox" aria-label="Select row '+(r._i+1)+'" data-row="'+r._i+'" '+(selected.has(r._i)?'checked ':'')+(!visible(r)?'disabled':'')+'></td>'+cols.map(k=>'<td class="ix-'+k+'" title="'+esc(string(r[k]))+'">'+detail(r,k)+'</td>').join("")+'</tr>';
    const html='<table class="ix-table" ><colgroup><col >'+w.map(x=>'<col >').join("")+'</colgroup><thead><tr><th><input type="checkbox" aria-label="Select eligible rows on page" id="ix-page-all"></th>'+cols.map(k=>'<th>'+b(k+(k===p.sort?p.desc?" ↓":" ↑":""),"sort",' data-k="'+k+'"',"ix-head")+'<span class="ix-grip" data-grip="'+k+'"></span></th>').join("")+'</tr></thead><tbody></tbody></table>';
    wrap.innerHTML=rows.length?html:empty("No matching rows. Check the filters or collect the analysis commands.");
    if(rows.length){
      $("table",wrap).style.width=(40+w.reduce((a,v)=>a+v,0))+"px";
      $$("col",wrap).forEach((el,i)=>el.style.width=(i?w[i-1]:40)+"px");
    }
    function fill(){
      const body=$("tbody",wrap);
      if(!body)return;
      const skip=rows.length>180?Math.max(0,Math.floor(wrap.scrollTop/38)-12):0;
      const end=rows.length>180?Math.min(rows.length,skip+70):rows.length;
      const spacer=n=>n?'<tr data-space="'+38*n+'"><td colspan="'+(cols.length+1)+'"></td></tr>':"";
      body.innerHTML=spacer(skip)+rows.slice(skip,end).map(line).join("")+spacer(rows.length-end);
      for(const pad of $$("[data-space]",body))pad.style.height=pad.dataset.space+"px";
    }
    fill();
    wrap.scrollLeft=scroll[0];wrap.scrollTop=scroll[1];
    wrap.onscroll=rows.length>180?()=>{if(Math.abs(wrap.scrollTop-(wrap._pos||0))>200){wrap._pos=wrap.scrollTop;fill();}}:null;
    if(scroll[1]&&rows.length>180)fill();
    const eligible=rows.filter(bulk);
    function counter(){
      const hidden=selected.size-filtered.reduce((n,r)=>n+Number(selected.has(r._i)),0);
      $("#ix-count").textContent=format(selected.size)+" selected · "+format(filtered.length)+" matching"+(hidden?" · "+format(hidden)+" outside filter":"");
      const all=$("#ix-page-all");
      if(all){
        const n=eligible.filter(r=>selected.has(r._i)).length;
        all.disabled=!eligible.length;
        all.indeterminate=n>0&&n<eligible.length;
        all.checked=n>0&&n===eligible.length;
      }
    }
    counter();
    wrap.onchange=e=>{
      const x=e.target;
      if(x.id==="ix-page-all"){choose(eligible,x.checked);fill();}
      else if(x.dataset.row!==undefined){choose([data[+x.dataset.row]],x.checked);x.closest("tr").dataset.selected=x.checked;}
      counter();
    };
    wrap.onpointerdown=e=>{
      const k=e.target.dataset.grip;
      if(!k)return;
      e.preventDefault();
      const table=$("table",wrap),col=$$("col",table)[cols.indexOf(k)+1];
      const initial=col.getBoundingClientRect().width,total=table.offsetWidth;
      const move=ev=>{
        const px=Math.round(Math.min(820,Math.max(74,initial+ev.clientX-e.clientX)));
        widths[k]=px;col.style.width=px+"px";table.style.width=total+px-initial+"px";
      };
      const finish=()=>{
        window.removeEventListener("pointermove",move);
        window.removeEventListener("pointerup",finish);
        window.removeEventListener("pointercancel",finish);
        localStorage.setItem("ix-width-"+report,JSON.stringify(widths));
      };
      window.addEventListener("pointermove",move);window.addEventListener("pointerup",finish);window.addEventListener("pointercancel",finish);
    };
    const pageButton=(text,n)=>b(text,"page",attr(n)+(n===p.page?' disabled':''),typeof text==="number"&&n===p.page?"small primary":"small");
    const base=Math.floor(p.page/3)*3;
    $("#ix-page").innerHTML='<span>'+format(rows.length?start+1:0)+'–'+format(start+rows.length)+' of '+format(filtered.length)+'</span><div class="actions">Rows <select id="ix-size" aria-label="Rows per page">'+[20,50,100,0].map(v=>'<option value="'+v+'" '+(p.size===v?'selected':'')+'>'+(v||'All')+'</option>').join("")+'</select>'+pageButton("«",0)+pageButton("‹",Math.max(0,p.page-1))+[base,base+1,base+2].filter(i=>i<pages).map(i=>pageButton(i+1,i)).join("")+pageButton("›",Math.min(pages-1,p.page+1))+pageButton("»",pages-1)+'</div>';
    $("#ix-size").onchange=e=>{p.size=+e.target.value;p.page=0;grid();};
  }


  function csv(list){
    if(!list.length)throw new Error("No rows to export.");
    const cell=x=>{
      let s=string(x);
      if(/^\s*[=+@-]|^[\t\r\n]/.test(s))s="'"+s;
      return '"'+s.replace(/"/g,'""')+'"';
    };
    const fields=cols.concat("Snapshot");
    const chunks=["\ufeff",fields.join(","),"\r\n"];
    for(const r of list)chunks.push(fields.map(k=>cell(r[k])).join(",")+"\r\n");
    saveDownload(new Blob(chunks,{type:"text/csv;charset=utf-8"}),"AssetStucked-"+report+".csv");
  }
  function picked(){return data.filter(r=>selected.has(r._i));}
  let pending;
  function confirmRows(){
    const rows=picked();
    if(!rows.length)throw new Error("Select rows first.");
    pending={selected:rows.map(r=>r._i),manual:rows.filter(r=>r._manual).map(r=>r._i),token:job.token,confirm:true};
    const add=report==="missing";
    const count=new Set(rows.map(r=>r._asset)).size;
    const summary=add?"Add "+format(rows.length)+" members with shared management IPs?":"Apply "+format(rows.length)+" fields across "+format(count)+" assets?";
    openModal("Confirm inventory changes",'<div class="form-stack"><h3>'+summary+'</h3><p>Includes selected rows outside the current filter. Changes will be recorded in Change History.</p><div class="ix-confirm">'+rows.map(r=>'<div><strong>'+esc(r.Device)+' · '+esc(r.IP)+'</strong><br>'+(add?'Member '+esc(r.Member)+' · '+esc(r.PID)+' · '+esc(r.Serial):esc(r.AssetSerial)+' · '+esc(r.Field)+' <del>'+esc(r.Existing||"—")+'</del> → <ins>'+esc(r.Collected)+'</ins>')+'</div>').join("")+'</div></div>',btn("Cancel","close")+b(add?"Add members":"Apply selected changes","apply","","primary"));
  }
  let output;
  function generate(){
    const rows=picked();
    if(!rows.length||rows.some(r=>r.Status!=="Recommended"||! /^(?:fa(?:stethernet)?|gi(?:g(?:abitethernet)?)?|te(?:ngigabitethernet)?|tw(?:e|entyfivegige)?|fo(?:rtygigabitethernet)?|hu(?:ndredgige)?|eth(?:ernet)?|et)\d+(?:\/\d+){1,3}$/i.test(r.Interface)))
      throw new Error("Select only Recommended access interfaces.");
    if(new Set(rows.map(r=>r.IP)).size!==1)throw new Error("Select ports from one switch per configuration file.");
    output={ip:rows[0].IP,text:rows.map(r=>"interface "+r.Interface+"\r\n spanning-tree bpduguard enable\r\n exit").join("\r\n")+"\r\n"};
    openModal("Review BPDU Guard configuration",'<div class="form-stack"><strong>'+esc(rows[0].Device)+' · '+esc(output.ip)+' · '+rows.length+' interfaces</strong><p>Confirm every port connects to a client. A received BPDU can disable the port. This preview never connects to a switch.</p><pre class="ix-confirm">'+esc(output.text)+'</pre><label class="checkline"><input type="checkbox" id="ix-verified">I verified these are client ports.</label></div>',b("Copy","copy")+b("Download TXT","txt","","primary"));
  }
  async function act(action,button){
    const k=button.dataset.k,i=Number(button.dataset.i);
    if(action==="collector"){
      scope={};
      for(const r of state.jobs.collect.results)if(r.status==="Collected"&&r.snapshotId)for(const id of r.assetIds)scope[id]=r.snapshotId;
      if(!Object.keys(scope).length)throw new Error("No saved successes to review.");
      configView.mode="review";go("analysis");return;
    }
    if(action==="cancel"){leave();panel().innerHTML=empty("Analysis cancelled.")+b("Refresh data","refresh");return;}
    if(action==="refresh"||action==="alljobs"){scope=action==="refresh"?job?.scope:null;return mount(configView.mode);}
    if(action==="tab")return show(k);
    if(action==="details"){
      const row=data[i];
      if(report==="stack")return show("parts",{ip:row.IP,field:"IP",search:row.IP});
      return show("history",{ip:row.IP,port:row.Interface,field:"Interface",search:row.Interface});
    }
    if(action==="reset"){
      prefs.device=prefs.ip=prefs.port=prefs.status=prefs.search=prefs.company=prefs.field=prefs.which=prefs.site="";
      for(const input of $$("[data-ix]"))input.value="";
      prefs.page=0;return filter();
    }
    if(action==="tree"){
      if(!filtered.length)throw new Error("Filter to one device first.");
      const buckets=new Map();
      for(const r of filtered){
        if(r.IP!==filtered[0].IP)throw new Error("Open a device from Stack Overview or filter to one IP first.");
        const key=r.Member?"Member "+r.Member:"Unassigned";
        if(!buckets.has(key))buckets.set(key,[]);
        buckets.get(key).push(r);
      }
      openModal("Hardware tree",'<div class="form-stack"><h3>'+esc(filtered[0].Device)+" · "+esc(filtered[0].IP)+'</h3>'+Array.from(buckets).map(([key,list])=>'<details class="ix-branch" open><summary>'+esc(key)+' · '+list.length+'</summary>'+list.map(r=>'<div><strong>'+esc(r.Component)+'</strong> · '+esc(r.Location)+'<br>'+esc(r.PID||"—")+' · '+esc(r.Serial||"Unknown serial")+'</div>').join("")+'</details>').join("")+'</div>');
      return;
    }
    if(action==="page"){prefs.page=i;return grid();}
    if(action==="sort"){prefs.desc=prefs.sort===k&&!prefs.desc;prefs.sort=k;prefs.page=0;return filter();}
    if(action==="export")return csv(({filtered,selected:picked(),all:data})[$("#ix-export").value]);
    if(action==="confirm")return confirmRows();
    if(action==="generate")return generate();
    if(action==="copy"||action==="txt"){
      if(!$("#ix-verified").checked)throw new Error("Verify the client ports before exporting.");
      if(action==="copy"){await navigator.clipboard.writeText(output.text);notify("Configuration copied.");}
      else saveDownload(new Blob([output.text],{type:"text/plain"}),"BPDU-Guard-"+output.ip+".txt");
      return;
    }
    if(action==="apply"){
      if(pending.token!==job.token)throw new Error("Refresh the review first.");
      const result=await call("apply",pending);
      updateInventory(result);modal.close();notify("Saved to Asset Inventory and Change History.");
      scope=job.scope;return mount(job.mode);
    }
    if(action==="clear")selected.clear();
    if(action==="only"){selected.clear();choose(filtered.filter(bulk),true);}
    if(action==="all")choose(filtered.filter(bulk),true);
    if(action==="empty"||action==="changed"){selected.clear();choose(filtered.filter(r=>bulk(r)&&r.Status.toLowerCase()===action),true);}
    grid(true);
  }
  return {supports,leave,mount,act};
})();
