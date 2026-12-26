"use strict";
const RoleUI = (() => {
  const labels=["Site Core","Distribution Switch","Access Switch","Unclassified Switch","WLC","AP","Router","IP Phone","Dedicated Core","Transit Switch","Voice Gateway","Security & SD-WAN","Cellular Gateway","Firewall","Serial Device Server","Component","Unknown"];
  const columns=[["DetectedRole","Detected Role"],["RoleConfidence","Confidence"]];
  const active={assets:new Set(),scope:new Set(),ping:new Set(),collect:new Set()};
  let result=null, sequence=0, loading=false, error="", timer;
  const color=role=>Math.max(0,labels.indexOf(role)+1);
  const ids=row=>Array.isArray(row.assetIds) ? row.assetIds : [row.id];
  function facts(row) {
    const list=ids(row).map(id=>result?.roles[id]).filter(Boolean);
    if(!list.length) return {role:loading?"Analyzing…":"Unknown",confidence:"Unknown"};
    const kinds=new Set(list.map(f=>f.role)), scores=new Set(list.map(f=>f.confidence));
    return {role:kinds.size===1 ? list[0].role : "Multiple roles",confidence:scores.size===1?list[0].confidence:"Mixed"};
  }
  function fields(row) {
    const value=facts(row);
    return {DetectedRole:value.role,RoleConfidence:value.confidence};
  }
  function matches(key,row) {
    const selected=active[key];
    if(!selected?.size) return true;
    if(!result) return false;
    return ids(row).some(id=>selected.has(result.roles[id]?.role||"Unknown"));
  }
  function cells(row) {
    const f=facts(row);
    const link=result ? btn(esc(f.role),"role-inspect","role-chip role-"+color(f.role),
      'title="'+esc([row.values?.Hostname || row.label,row.values?.["IP Address"] || row.ip,"View role evidence"].filter(Boolean).join(" · "))+'" data-role-ids="'+esc(JSON.stringify(ids(row)))+'"') : esc(f.role);
    return `<td class="cell">${link}</td><td class="cell"><span class="role-confidence">${esc(f.confidence)}</span></td>`;
  }
  const heads=key=>columns.map(([name,label])=>sortHead(key,name,label)).join("");
  const caption=key=>active[key].size===1 ? [...active[key]][0] : active[key].size ? active[key].size+" roles" : "All roles";
  function options(key) {
    const counts=new Map();
    const rows=key==="ping"||key==="collect" ? state.jobs[key]?.results||[] : state.inventory.assets;
    for(const row of rows) {
      for(const role of new Set(ids(row).map(id=>result?.roles[id]?.role||"Unknown"))) counts.set(role,(counts.get(role)||0)+1);
    }
    return labels.map(role=>`<label><input type="checkbox" data-role-key="${key}" value="${role}" ${checked(active[key].has(role))}>
      <span class="role-dot role-${color(role)}"></span>${role}<small>${result ? format(counts.get(role)||0) : "—"}</small></label>`).join("");
  }
  function controls(key) {
    if (!active[key]) return "";
    return `<div class="role-tools" data-role-tools="${key}">
      ${btn(esc(caption(key))+" ▾","role-menu","small","aria-label=\"Filter device roles\" aria-haspopup=\"dialog\" data-role-open=\""+key+"\"")}
      <div popover="auto" class="role-menu" id="role-menu-${key}" role="dialog" aria-label="Device roles">
        <div class="role-head"><strong>Device roles</strong>${btn("Clear","role-clear","small")}</div>
        <div class="role-checks">${options(key)}</div>
        <div class="role-head">${btn("Refresh analysis","role-refresh","small")}${btn("Done","role-close","primary small")}</div>
        <small data-role-status></small>
      </div></div>`;
  }
  function sync() {
    for(const box of $$("[data-role-tools]")) {
      const key=box.dataset.roleTools;
      const trigger=$("[data-role-open]",box);
      trigger.textContent=caption(key)+" ▾";
      trigger.classList.toggle("role-active",!!active[key].size);
      $(".role-checks",box).innerHTML=options(key);
      $("[data-role-status]",box).textContent=error|| (loading?"Analyzing saved configurations…":result?format(result.networkCount)+" non-component rows · "+timeText(result.analyzedAt):"No results");
    }
    for(const button of $$('[data-action="role-export"]')) button.disabled=!result||loading;
    for(const button of $$('[data-action="role-refresh"]')) {
      button.disabled=loading;
      button.textContent=loading?"Analyzing…":"Refresh analysis";
    }
  }
  function schedule(force=false) {
    const current=++sequence, revision=state.inventory.revision;
    clearTimeout(timer);
    if(result?.revision!==revision) result=null;
    loading=true;
    error="";
    timer=setTimeout(async()=>{
      sync();
      try {
        const next=await api("device-roles",{revision,refresh:force});
        if(current!==sequence || next.revision!==state.inventory.revision) return;
        result=next;
      } catch(e) {
        if(current!==sequence) return;
        error=e.message;
        notify("Role analysis failed. "+error,true);
      } finally {
        if(current===sequence) {
          loading=false;
          sync();
          if($("#dashboard-summary"))refreshCollectionDashboard();
          if($("#asset-body")) renderAssetRows();
          if($("#job-body")) renderJobTable();
          if(modal.open && $("#scope-body")) renderScope();
        }
      }
    },60);
  }
  function inspect(keys) {
    const snapshot=result;
    const dialog=document.createElement("dialog");
    dialog.className="role-evidence";
    dialog.setAttribute("aria-label","Role evidence");
    const assets=new Map(state.inventory.assets.map(a=>[a.id,a.values]));
    dialog.innerHTML=`<div class="modal-head"><h2>Role evidence</h2><button type="button" class="btn small">Close</button></div>
      <div class="modal-body form-stack">${keys.map(id=>{
        const f=result?.roles[id], v=assets.get(id);
        if(!f || !v) return "<p>This asset is no longer in Inventory.</p>";
        return `<section><h3>${esc(v.Hostname||"Unnamed asset")} · ${esc(v["IP Address"]||"No IP")}</h3>
          <strong>${esc(f.role)} · ${esc(f.confidence)}</strong>
          <p>Family · ${esc(f.deviceFamily)} &nbsp; Gateway · ${esc(f.gateway)}</p>
          <p>Automatic assessment · ${esc(f.automatic)} · ${esc(f.automaticConfidence)}</p>
          <div class="role-override">
            <select aria-label="Override role">${["",...snapshot.choices].map(r=>`<option value="${esc(r)}" ${r===f.role?"selected":""}>${esc(r||"Choose a role")}</option>`).join("")}</select>
            <button type="button" data-lock="${esc(id)}" class="btn primary small">${f.lockedAt?"Change lock":"Lock role"}</button>
            ${f.lockedAt?`<button type="button" data-lock="${esc(id)}" data-unlock class="btn small">Unlock</button>`:""}
          </div>
          <small>${f.lockedAt?"Locked "+esc(timeText(f.lockedAt))+" · ":""}A lock stays on this asset after collection. Unlock to use automatic results.</small>
          <ul>${f.evidence.map(line=>"<li>"+esc(line)+"</li>").join("")}</ul>
          <small>Capture · ${esc(timeText(f.captured)||"None")} &nbsp; CDP · ${esc(timeText(f.cdp)||"None")}</small></section>`;
      }).join("")}<p>Estimates use saved observations and inventory fields. Device_Type is unchanged.</p></div>`;
    document.body.append(dialog);
    $("button",dialog).onclick=()=>dialog.close();
    dialog.addEventListener("close",()=>dialog.remove(),{once:true});
    for(const button of dialog.querySelectorAll("[data-lock]")) button.onclick=async()=>{
      if(loading || snapshot!==result) return notify("Refresh role evidence before editing.",true);
      const role=button.hasAttribute("data-unlock")?"":button.parentElement.querySelector("select").value;
      if(!role&&!button.hasAttribute("data-unlock"))return;
      const id=button.dataset.lock;
      const name=assets.get(id)?.Hostname || assets.get(id)?.["IP Address"] || "this asset";
      if(!confirm(role?"Lock "+name+" as "+role+"?":"Use the automatic role for "+name+"?"))return;
      for(const b of dialog.querySelectorAll("[data-lock]"))b.disabled=true;
      try{
        const updated=await api("device-roles/override",{asset:id,role,revision:snapshot.revision,analyzedAt:snapshot.analyzedAt});
        dialog.close();
        if(state.inventory.revision===updated.revision)result=updated;
        schedule();
        notify(role?"Role locked. Automatic analysis remains visible.":"Role unlocked.");
      } catch(e){
        for(const b of dialog.querySelectorAll("[data-lock]"))b.disabled=false;
        const warning=document.createElement("p");
        warning.textContent=e.message;
        button.parentElement.after(warning);
      }
    };
    dialog.showModal();
  }
  function apply(key) {
    tableSettings[key].page=0;
    const trigger=$('[data-role-open="'+key+'"]');
    trigger.textContent=caption(key)+" ▾";
    trigger.classList.toggle("role-active",!!active[key].size);
    redrawTable(key,true);
  }
  function open(key) {
    sync();
    const menu=$("#role-menu-"+key);
    if(menu.matches(":popover-open")) return menu.hidePopover();
    const r=$('[data-role-open="'+key+'"]').getBoundingClientRect();
    menu.showPopover();
    menu.style.left=Math.max(8,Math.min(r.left,innerWidth-menu.offsetWidth-10))+"px";
    menu.style.top=Math.max(8,Math.min(r.bottom+5,innerHeight-menu.offsetHeight-10))+"px";
  }
  async function action(name,button) {
    if(name==="role-refresh") return schedule(true);
    if(name==="role-menu") return open(button.dataset.roleOpen);
    if(name==="role-targets") {
      reviewScope(state.screen);
      return open("scope");
    }
    if(name==="role-inspect") return inspect(JSON.parse(button.dataset.roleIds));
    if(name==="role-export") {
      if(!result||loading) throw new Error("Wait for role analysis to finish.");
      const keys=filteredAssets().map(a=>a.id);
      if(!keys.length) throw new Error("No matching assets to export.");
      const blob=await api("device-roles/export",{revision:state.inventory.revision,ids:keys,analyzedAt:result.analyzedAt},true);
      return saveDownload(blob,"AssetStucked-Device-Roles.xlsx");
    }
    const menu=button.closest(".role-menu");
    if(name==="role-close") return menu.hidePopover();
    if(name==="role-clear") {
      const key=menu.closest("[data-role-tools]").dataset.roleTools;
      active[key].clear();
      apply(key);
      sync();
    }
  }
  function change(input) {
    const key=input.dataset.roleKey;
    if(input.checked) active[key].add(input.value); else active[key].delete(input.value);
    apply(key);
  }
  return {columns,heads,cells,fields,matches,controls,schedule,sync,action,change,
    component(id){return result?.roles[id]?.role==="Component";},ready(){return !!result;},
    selectedRoles(key){return [...active[key]];}, resetScope(){active.scope.clear();}, filtered(key){return !!active[key]?.size;}};
})();
