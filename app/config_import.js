"use strict";

// The review and saved snapshot share the same command selection record.
function configImportSummary(report) {
  if(!report) return "";
  const {selected,replaced,errors,partial,missing,run}=report;
  const multiple=new Set([...selected,...replaced,...errors].map(row=>row.file)).size>1;
  const source=row=>[multiple?"File "+(row.file+1):"",row.line?"Line "+row.line:""].filter(Boolean).join(" · ");
  const section=(heading,rows,cls,render)=>!rows.length?"":'<div class="bi-result-group"><strong class="'+cls+'">'+
    esc(heading)+'</strong>'+rows.map(row=>'<div class="bi-result-line"><code>'+esc(row.command)+'</code><span>'+esc(source(row))+
    '</span><span>'+esc(render(row))+'</span></div>').join("")+'</div>';
  const winner=old=>selected.find(current=>current.command===old.command);
  const runNote=run?(run.end?"End found":"Missing end")+" · "+format(run.interfaces)+" interfaces":"No running config";
  const counters=[
    [report.used,"used","bi-ok"],[report.repeated,"repeated",""],[report.skipped,"skipped","bi-warn"],
    [missing.length,"missing","bi-warn"],[partial.length,"possibly incomplete","bi-warn"]
  ];
  return '<details class="bi-report"><summary><strong>Import summary</strong>'+
    counters.filter(([n],i)=>n||!i).map(([n,label,cls])=>'<span class="'+cls+'">'+n+' '+label+'</span>').join("")+
    '<span class="'+(run?.end?"bi-ok":"bi-warn")+'">'+esc(runNote)+'</span></summary><div class="bi-report-body">'+
    section("Repeated output",replaced,"",row=>{
      const selectedAt=source(winner(row));
      return (row.reason?row.reason+" · ":"")+"Kept "+(selectedAt||"the best available output");
    })+
    section("Skipped attempts",errors,"bi-warn",row=>row.reason+(winner(row)?" · Other output available":""))+
    (errors.length<report.skipped||replaced.length<report.repeated?"<p>Showing the first 128 entries per issue type.</p>":"")+
    (missing.length?'<p><strong>Missing from Analysis commands</strong> · '+esc(missing.join(" · "))+'</p>':"")+
    section("Commands used",selected,"bi-ok",row=>row.reason||"Used")+
    '</div></details>';
}

const backupImport = (() => {
  const ip = "IP Address", identity = [ip,"Serial","Hostname"];
  const principal = ["Hostname",ip,"Brand","Model","Serial","Device_Type","Cisco_UDI","Cisco profile","IOS_Version","Software_Image","Site","Company"];
  let session, busy = false;
  const button = (label,id,classes="",data="") => btn(label,"backup-"+id,classes,data);
  const option = (value,label,current) => '<option value="'+esc(value)+'" '+(value===current?"selected":"")+'>'+esc(label)+'</option>';
  const send = (step,data={}) => api("config-import/"+step,{token:session.token,...data});
  const norm = v => (v||"").trim().toLowerCase();
  const cancel = () => {
    if(session?.token) api("config-import/cancel",{token:session.token}).catch(()=>{});
    session=null;
  };
  const setBusy = value => {
    busy=value;
    if(!session || !modal.open) return;
    modal.setAttribute("aria-busy",String(value));
    $(".modal-head",modal).inert=value;
    $(".modal-body",modal).inert=value;
    if($(".modal-foot",modal)) $(".modal-foot",modal).inert=value;
  };
  async function run(fn){
    if(busy) return;
    setBusy(true);
    try { await fn(); }
    catch(e){ reportError(e); }
    finally { setBusy(false); }
  }
  function present(step,html,footer){
    const steps=["Choose files","Review assets","Confirm"];
    openModal("Import from Config",'<div id="backup-import"><div class="bi-steps">'+steps.map((s,i)=>
      '<span class="'+(i===step?"active":"")+'">'+(i+1)+' &nbsp;'+s+'</span>').join("")+'</div>'+html+'</div>',footer);
    modal.scrollTop=0;
    setBusy(busy);
  }
  function open(){
    cancel();
    session={token:"",rows:[],query:"",focus:0, byId:new Map(),lookup:new Map()};
    for(const a of state.inventory.assets){
      if(a.demo) continue;
      session.byId.set(a.id,a);
      for(const key of identity){
        const value=norm(a.values[key]);
        if(!value) continue;
        const id=key+"|"+value;
        if(!session.lookup.has(id)) session.lookup.set(id,[]);
        session.lookup.get(id).push(a.id);
      }
    }
    present(0,'<div class="bi-pick"><div id="bi-drop"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 16v4h18v-4M12 16V3M6 9l6-6 6 6"/></svg>'+
      '<h3>Drop configuration backups here</h3><p>Cisco running configs, terminal logs and AssetStucked exports</p>'+
      '<input type="file" id="bi-files" multiple accept=".txt,.log,.json" hidden>'+button("Browse files…","pick","primary")+
      '<small>TXT · LOG · JSON &nbsp; / &nbsp; Up to 1,000 files, 5 MiB each, 160 MiB total</small></div>'+
      '<label class="field">Group files<select id="bi-mode"><option value="auto">Automatic · Match IP or prompt</option>'+
      '<option value="single">Combine selected commands for one device</option><option value="separate">One backup per file</option></select></label>'+
      '<p class="bi-note">For separate commands, use filenames such as 192.0.2.1_show_run.txt and 192.0.2.1_show_version.txt. Include show inventory for stack members.</p>'+
      '<div id="bi-progress" role="status">Processed locally. Nothing is saved before confirmation.</div></div>',btn("Cancel","close"));
    const drop=$("#bi-drop");
    drop.ondragover=e=>{e.preventDefault();drop.classList.add("over");};
    drop.ondragleave=()=>drop.classList.remove("over");
    drop.ondrop=e=>{e.preventDefault();drop.classList.remove("over");run(()=>ingest([...e.dataTransfer.files]));};
    $("#bi-files").onchange=e=>{const files=[...e.target.files];e.target.value="";run(()=>ingest(files));};
  }
  async function ingest(files){
    if(!files.length)return;
    if(files.length>1000 || files.reduce((n,f)=>n+f.size,0)>160*1024**2) throw Error("Choose up to 1,000 files and 160 MiB per batch.");
    const progress=$("#bi-progress"), errors=[];
    const mode=$("#bi-mode").value;
    session.token=(await api("config-import/start",{revision:state.inventory.revision})).token;
    for(const [i,file] of files.entries()){
      progress.textContent="Reading "+(i+1)+" / "+files.length+" · "+file.name;
      try{
        if(file.size>5*1024**2) throw Error("File exceeds 5 MiB.");
        const content=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result.split(",")[1]);
          reader.onerror=()=>reject(Error("Unable to read this file."));
          reader.readAsDataURL(file);
        });
        await send("file",{name:file.name,content});
      }catch(e){errors.push({files:[file.name],error:e.message});}
    }
    progress.textContent="Checking identities and command output…";
    const {results}=await send("preview",{mode});
    const valid=results.filter(r=>!r.error);
    if(Object.values(state.draft||{}).some(v=>v.trim()) && valid.length>1)
      throw Error("Save or clear the current draft before importing multiple devices.");
    session.rows=[...results,...errors].map((info,i)=>{
      const r={info,i,edit:{},use:new Set(),target:"",checked:false,member:info.member||"",stamp:info.capturedAt||""};
      if(!info.error){
        initialize(r);
        if(valid.length===1)for(const [k,v] of Object.entries(state.draft||{})){
          if(v.trim()){ r.edit[k]=v.trim();r.use.add(k); }
        }
      }
      return r;
    });
    session.focus=Math.max(0,session.rows.findIndex(r=>!r.info.error));
    sync();
    for(const r of session.rows)r.checked=r.ready||(!r.info.error&&valid.length===1);
    review();
  }
  const old = r => session.byId.get(r.target)?.values||{};
  const value = (r,k) => r.use.has(k)?r.edit[k]?.trim()||"":old(r)[k]||"";
  function matches(r){
    const set=new Set();
    for(const k of identity){
      for(const v of [r.edit[k],k===ip?r.info.ip:r.info.choices[k]?.[0]?.value]){
        for(const id of session.lookup.get(k+"|"+norm(v))||[])set.add(id);
      }
    }
    if(old(r).Hostname || session.byId.has(r.target))set.add(r.target);
    return [...set];
  }
  function initialize(r,memberChange=false){
    const fields=memberChange?["Serial","Model","Cisco_UDI","Device_Type"]:Object.keys(r.info.choices);
    for(const k of fields){
      const opts=r.info.choices[k]||[];
      r.edit[k]=k===ip&&!r.info.ip&&opts.length>1?"":opts[0]?.value||"";
    }
    const ids=matches(r);
    if(!memberChange) r.target=ids.length===1?ids[0]:ids.length?"":"new";
    for(const k of fields){
      r.use.delete(k);
      const choice=r.info.choices[k]?.[0];
      if(r.edit[k]&&!choice?.suggested&&!old(r)[k])r.use.add(k);
    }
  }
  function sync(){
    const freq=new Map();
    for(const r of session.rows){
      if(r.info.error)continue;
      for(const k of identity){
        const txt=norm(value(r,k));
        if(txt) freq.set(k+txt,(freq.get(k+txt)||0)+1);
      }
    }
    for(const r of session.rows){
      if(r.info.error)continue;
      const notes=[...r.info.warnings];
      const ids=matches(r);
      if(!r.target)notes.push("Select an existing row or add a new asset.");
      if(!value(r,ip))notes.push("Choose a management IP.");
      if(r.target==="new"&&!value(r,"Hostname"))notes.push("Select or enter a hostname.");
      if(ids.filter(id=>id!==r.target).length)notes.push("Other inventory matches found.");
      for(const k of identity){
        if((freq.get(k+norm(value(r,k)))||0)>1)notes.push(colName(k)+" repeats in this batch.");
        if(old(r)[k]&&r.edit[k]&&norm(old(r)[k])!==norm(r.edit[k]))notes.push("Different "+colName(k)+".");
      }
      if(r.target!=="new"&&session.byId.has(r.target)&&!identity.slice(0,2).some(k=>norm(old(r)[k])&&norm(old(r)[k])===norm(r.edit[k])))
        notes.push("Hostname match only. Check the target.");
      r.notes=[...new Set(notes)];
      r.ready=!notes.length;
    }
  }
  const entryLabel = r=>r.info.error?"Unreadable":!r.ready?"Review":r.target==="new"?"New":"Existing";
  function list(){
    const rows=session.rows;
    const visible=rows.filter(r=>!session.query || norm([r.edit.Hostname,r.edit[ip],...r.info.files,entryLabel(r)].join(" ")).includes(session.query));
    $("#bi-list").innerHTML=visible.map(r=>'<div class="bi-row '+(session.focus===r.i?"current":"")+'"><input type="checkbox" aria-label="Include '+esc(r.info.files[0])+'" data-include="'+r.i+'" '+(r.checked?"checked ":"")+(r.info.error?"disabled":"")+'>'+
      '<button type="button" class="bi-file" data-choose="'+r.i+'"><strong>'+esc(r.edit.Hostname||r.info.files[0])+'</strong><span>'+
      esc(r.edit[ip]||"No IP")+' · <b class="'+(r.info.error?"bi-error":r.ready?"bi-ok":"bi-warn")+'">'+entryLabel(r)+'</b></span></button></div>').join("")||empty("No matching files");
    $("#bi-count").textContent=rows.filter(r=>r.checked).length+" selected · "+rows.length+" total";
    const reviewButton=$('[data-action="backup-review"]');
    reviewButton.disabled=!rows.some(r=>r.checked);
    $("#bi-stats").innerHTML=["New","Existing","Review","Unreadable"].map(s=>'<span>'+s+' <strong>'+rows.filter(r=>entryLabel(r)===s).length+'</strong></span>').join("");
  }
  function review(){
    present(1,'<div class="bi-work"><aside class="bi-side"><div id="bi-stats"></div><input id="bi-search" type="search" placeholder="Filter IP, name or status" aria-label="Filter backups" value="'+esc(session.query)+'">'+
      '<div class="actions">'+button("Select ready","ready","small")+button("Clear","clear","small")+'</div><div id="bi-list"></div></aside>'+
      '<section id="bi-detail"></section></div>','<span id="bi-count" aria-live="polite"></span>'+button("Choose files","open")+button("Review changes","review","primary"));
    list();detail();
    $("#bi-search").oninput=e=>{session.query=norm(e.target.value);list();};
    $("#bi-list").onclick=e=>{
      const item=e.target.closest("[data-choose]");
      if(item){session.focus=Number(item.dataset.choose);list();detail();}
    };
    $("#bi-list").onchange=e=>{session.rows[+e.target.dataset.include].checked=e.target.checked;list();};
  }
  function detail(){
    const r=session.rows[session.focus], info=r.info, box=$("#bi-detail");
    const files='<details class="bi-files"><summary>'+esc(info.files[0])+(info.files.length>1?" + "+(info.files.length-1)+" more":"")+'</summary>'+
      info.files.map(f=>'<div>'+esc(f)+'</div>').join("")+'</details>';
    if(info.error){box.innerHTML=files+'<p class="bi-error">'+esc(info.error)+'</p>';return;}
    const ids=matches(r);
    const targets=ids.map(id=>{
      const v=session.byId.get(id).values;
      return option(id,"Update · "+(v.Hostname||"Unnamed")+" · "+(v[ip]||"—")+" · "+(v.Serial||v.Site||id.slice(0,7)),r.target);
    }).join("");
    const when=r.stamp?new Date(new Date(r.stamp).getTime()-new Date(r.stamp).getTimezoneOffset()*60000).toISOString().slice(0,19):"";
    const stack=info.members.length>1?'<label class="field">Stack member<select id="bi-member">'+option("","Choose chassis",r.member)+info.members.map(m=>option(m.id,m.label,r.member)).join("")+'</select></label>':"";
    const field=k=>{
      const opts=info.choices[k]||[], draft=r.edit[k]||"", selected=r.use.has(k);
      const proposal=opts.find(v=>v.value===draft);
      const conflict=old(r)[k]&&draft&&norm(old(r)[k])!==norm(draft);
      const hint=proposal?(proposal.command+(proposal.line?" · "+proposal.line:"")+(proposal.detail?" · "+proposal.detail:"")):(draft?"Manual":"—");
      const pick=opts.length>1?'<select id="bi-ip-options" aria-label="Choose interface IP">'+option("","Choose interface IP…",draft)+opts.map(o=>option(o.value,o.value+" · "+(o.detail||o.command),draft)).join("")+'</select>':"";
      return '<tr class="'+(conflict?"differs":proposal?.suggested?"guessed":"")+'"><td><input type="checkbox" aria-label="Apply '+esc(colName(k))+'" data-use="'+esc(k)+'" '+(selected?"checked":"")+'></td><td>'+esc(colName(k))+'</td><td class="bi-old">'+esc(old(r)[k]||"—")+'</td><td class="bi-new">'+
        '<input data-edit="'+esc(k)+'" maxlength="500" aria-label="'+esc(colName(k))+' value" value="'+esc(draft)+'" autocomplete="off" '+(pick?'placeholder="Choose below or enter IP"':"")+'>'+pick+'</td>'+
        '<td class="bi-source">'+(proposal?.suggested?"Suggested · ":"")+esc(hint)+'</td></tr>';
    };
    const head='<table class="bi-table"><thead><tr><th>Use</th><th>Field</th><th>Inventory</th><th>Imported / edit</th><th>Source</th></tr></thead><tbody>';
    const chassisSerial=info.choices.Serial?.[0]?.value;
    const boards=info.members.length && chassisSerial && info.boardIds?.filter(v=>norm(v)!==norm(chassisSerial));
    const hardware=boards?.length?'<span class="bi-note">Chassis S/N <b>'+esc(chassisSerial)+'</b> · Processor board ID '+
      esc(boards.join(", "))+' (reference only)</span>':"";
    box.innerHTML='<div class="bi-top">'+files+hardware+'</div>'+configImportSummary(info.importSummary)+
      '<div class="bi-meta"><label class="field">Destination<select id="bi-target">'+(!r.target?option("","Choose destination",""):"")+option("new","Add new asset",r.target)+targets+'</select></label>'+stack+
      '<label class="field">Capture time (local, optional)<input id="bi-when" type="datetime-local" step="1" value="'+esc(when)+'"></label></div>'+
      '<div class="bi-note" id="bi-flags"></div><div class="bi-scroll">'+head+principal.map(field).join("")+'</tbody></table>'+
      '<details class="bi-more"><summary>Additional inventory fields</summary>'+head+Object.keys(state.fieldNames).filter(k=>!principal.includes(k)&&allowedExtra.includes(k)).map(field).join("")+'</tbody></table></details></div>';
    flags(r);
    const ipChoices=$("#bi-ip-options");
    if(ipChoices)ipChoices.onchange=()=>{
      const input=$('[data-edit="IP Address"]',box);
      input.value=ipChoices.value;
      input.dispatchEvent(new Event("input",{bubbles:true}));
      refreshTargets(r);
    };
    $("#bi-target").onchange=e=>{
      r.target=e.target.value;
      for(const k of Object.keys(r.edit)){
        if(old(r)[k])r.use.delete(k);
        else if(r.edit[k]&&!info.choices[k]?.[0]?.suggested)r.use.add(k);
      }
      r.checked=true;
      sync();list();detail();
    };
    $("#bi-when").onchange=e=>{r.stamp=e.target.value?new Date(e.target.value).toISOString():"";};
    if(stack)$("#bi-member").onchange=e=>run(async()=>{
      const member=e.target.value;
      r.info=await send("member",{key:r.info.key,member});
      r.member=member;
      initialize(r,true);
      r.checked=true;
      sync();list();detail();
    });
    box.oninput=e=>{
      const k=e.target.dataset.edit;
      if(!k)return;
      r.edit[k]=e.target.value;
      if(k===ip&&ipChoices)ipChoices.value=e.target.value;
      r.use.add(k); r.checked=true;
      const tr=e.target.closest("tr");
      $("[data-use]",tr).checked=true;
      $(".bi-source",tr).textContent=info.choices[k]?.find(v=>v.value===e.target.value)?.command||"Manual";
      tr.classList.remove("guessed");
      tr.classList.toggle("differs",!!old(r)[k]&&norm(old(r)[k])!==norm(e.target.value));
      if(identity.includes(k))sync();
      flags(r);list();
    };
    box.onchange=e=>{
      const k=e.target.dataset.use;
      if(k){if(e.target.checked)r.use.add(k);else r.use.delete(k);r.checked=true;sync();flags(r);list();}
      if(identity.includes(e.target.dataset.edit))refreshTargets(r);
    };
  }
  function refreshTargets(r){
    const node=$("#bi-target");
    for(const id of matches(r)){
      if(Array.from(node.options).some(o=>o.value===id)) continue;
      const v=session.byId.get(id).values;
      node.add(new Option("Update · "+(v.Hostname||"Unnamed")+" · "+(v[ip]||"—")+" · "+(v.Serial||id.slice(0,7)),id));
    }
  }
  const allowedExtra=["No","Contract_Name","Location(Thai)","Vendor_Service_Center","Province","Building","Floor","Room","Rack","MA_Type","SLA_Type","PM_Status","MA Expiry","LDoS","MA_Vendor"];
  function flags(r){
    const box=$("#bi-flags");
    box.classList.toggle("bi-warn",!!r.notes.length);
    box.textContent=r.notes.join(" ")||"Only checked fields will be applied. Suggested values are optional.";
  }
  async function confirmChanges(){
    const selected=session.rows.filter(r=>r.checked);
    for(const r of selected){
      if(!r.target||!value(r,ip)||(r.target==="new"&&!value(r,"Hostname"))||(r.info.members.length>1&&!r.member)){
        session.focus=r.i;list();detail();throw Error("Check the destination, management IP, hostname or stack member for "+r.info.files[0]+".");
      }
    }
    const reply=await send("review",{items:selected.map(r=>({key:r.info.key,target:r.target,member:r.member,
      values:Object.fromEntries([...r.use].map(k=>[k,r.edit[k]||""])),stamp:r.stamp}))});
    session.plan=reply;
    const conflicts=reply.summary.some(s=>s.warnings.length);
    const html=reply.summary.map(s=>'<details class="bi-change" '+(reply.summary.length===1||s.warnings.length?"open":"")+'><summary>'+
      '<strong>'+esc(s.kind)+'</strong> · '+esc(s.ip)+' · '+esc(s.host||"Unnamed")+' · '+Object.keys(s.fields).length+' fields</summary>'+
      (s.warnings.length?'<div class="bi-warn">'+esc(s.warnings.join(" "))+'</div>':"")+
      Object.entries(s.fields).map(([key,[a,b]])=>'<div class="bi-delta"><span>'+esc(colName(key))+'</span><span class="bi-old">'+esc(a||"—")+'</span> → <span class="bi-new">'+esc(b||"—")+'</span></div>').join("")+'</details>').join("");
    present(2,'<h3>'+reply.summary.length+(reply.summary.length===1?' backup':' backups')+' selected</h3><p class="bi-note">Each selected backup is saved to Config Analysis under Imported. Backups without a capture time stay behind dated evidence. No network job will run.</p>'+
      '<div class="bi-summary">'+html+'</div>'+(conflicts?'<label class="bi-check"><input type="checkbox" id="bi-ack"> I reviewed the flagged differences and duplicate values.</label>':""),
      button("Back","back")+button("Confirm &amp; Save","apply","primary",conflicts?"disabled":""));
    if(conflicts)$("#bi-ack").onchange=e=>$('[data-action="backup-apply"]').disabled=!e.target.checked;
  }
  async function apply(){
    const plan=session.plan;
    const response=await send("apply",{review:plan.review,acknowledged:!!$("#bi-ack")?.checked});
    session.token="";
    updateInventory(response.inventory);
    savedSnapshots.clear();
    for(const record of response.saved)savedSnapshots.set(record.asset+"|"+record.address,record);
    state.draft=null;
    go("assets",false);
    const n=plan.summary.length,first=plan.summary[0];
    present(2,'<div class="bi-success"><h3>'+n+' '+(n===1?"backup":"backups")+' saved</h3><p>'+
      plan.summary.filter(r=>r.kind==="Add").length+' added · '+plan.summary.filter(r=>r.kind==="Update").length+' updated · '+
      plan.summary.filter(r=>r.kind==="Snapshot only").length+' snapshot only</p><p class="bi-note">View imported snapshots in Config Analysis. Inventory edits appear in Change History.</p></div>',
      btn("Done","close")+button(n===1?"Open Config Analysis":"Open first snapshot","analysis","primary"));
    session.saved=first;
  }
  modal.addEventListener("cancel",e=>{if(session&&busy)e.preventDefault();});
  modal.addEventListener("close",()=>{if(session&&!modal.open)cancel();});
  return {action(id){
    if(busy)return;
    if(id==="open")return open();
    if(id==="pick")return $("#bi-files").click();
    if(id==="ready"||id==="clear"){
      for(const r of session.rows)r.checked=id==="ready"&&r.ready;
      return list();
    }
    if(id==="review")return run(confirmChanges);
    if(id==="back")return review();
    if(id==="apply")return run(apply);
    if(id==="analysis"){
      const {asset,id:snapshot}=session.saved;
      modal.close();
      return openConfigAnalysis(asset,snapshot);
    }
  }};
})();
