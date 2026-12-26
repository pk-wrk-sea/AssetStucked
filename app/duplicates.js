
async function duplicateAction(action) {
  const d=state.dupes;
  if(!d || d.busy) return;
  if(action==="dupe-next" || action==="dupe-prev") {
    d.page+=action==="dupe-next"?1:-1;
    return renderDuplicatePage();
  }
  if(action==="dupe-all" || action==="dupe-clear") {
    for(const g of d.groups) {
      g.keep=g[d.strategy][0];
      g.remove=new Set(action==="dupe-all"?g[d.strategy].slice(1):[]);
    }
    d.filter="all";d.query="";d.page=0;
    return renderDuplicates();
  }
  if(action==="dupe-back") {
    d.review=null;
    Object.assign(d,d.previous);
    return renderDuplicates();
  }
  d.busy=true;
  const block=event=>event.preventDefault();
  modal.addEventListener("cancel",block);
  modal.inert=true;
  try {
    if(action==="dupe-review" && !d.review) {
      const choices=duplicateChoices(d);
      d.review=await api("duplicates/review",{token:d.token,revision:d.revision,strategy:d.strategy,choices});
      d.previous={query:d.query,page:d.page,filter:d.filter};
      d.filter="all";d.query="";d.page=0;
      return renderDuplicates();
    }
    if(action==="dupe-apply" && d.review) {
      const updated=await api("duplicates/apply",{token:d.review.token,revision:d.revision});
      state.selected.clear();
      updateInventory(updated);
      modal.close();
      go(state.screen, false);
      notify(`Moved ${format(d.review.count)} duplicates to Change History. Inventory backup saved.`);
    }
  } finally {
    d.busy=false;
    modal.inert=false;
    modal.removeEventListener("cancel",block);
  }
}

async function duplicateDialog() {
  const ids = [...state.selected], revision = state.inventory.revision;
  const result = await api("duplicates/preview", {ids,revision});
  if (state.screen !== "assets" || modal.open || revision !== state.inventory.revision) return;
  if (!result.groups.length) return openModal("Duplicate serials",
    "<p>No repeated serial numbers among the selected assets. Blank and placeholder serials are ignored.</p>",btn("Done","close","primary"));
  const records = new Map(state.inventory.assets.map(row=>[row.id,row.values]));
  const groups = result.groups.map((group,index)=>({...group,index,keep:group.best[0],remove:new Set(),
    serial:records.get(group.best[0]).Serial}));
  state.dupes = {groups,records,facts:result.facts,token:result.token,revision,scope:ids.length,
    strategy:"best",page:0,filter:"all",query:"",review:null};
  openModal("Duplicate Serial Manager", '<div id="dupe-panel"></div>', '<div id="dupe-buttons"></div>');
  renderDuplicates();
}

function duplicateChoices(d) {
  return d.groups.filter(g=>g.remove.size).map(g=>({group:g.index,keep:g.keep,remove:[...g.remove]}));
}

function dupeDetails(d,g,plan) {
  const keys = plan ? [plan.keep,...plan.remove] : g[d.strategy];
  const fields = plan ? [...new Set([...plan.conflicts,...Object.keys(plan.fill)])] : g.conflicts;
  if (!fields.length) return "";
  return `<details class="dm-fields"><summary>Compare ${fields.length} fields</summary>
    <div class="dm-compare"><table><thead><tr><th>Field</th><th>Kept value</th><th>Other values</th></tr></thead><tbody>
    ${fields.map(k=>{
      const keep = plan?.fill[k] ?? d.records.get(g.keep)[k];
      const rest = [...new Set(keys.filter(id=>id!==g.keep).map(id=>d.records.get(id)[k]).filter(Boolean))];
      return `<tr><td>${esc(colName(k))} ${plan?.fill[k] ? badge("Fill","good"):""}</td>
        <td>${esc(keep||"—")}</td><td>${esc(rest.join(" · ")||"—")}</td></tr>`;
    }).join("")}</tbody></table></div></details>`;
}

function dupeRow(d,g,plan) {
  const ids = plan ? [plan.keep,...plan.remove] : g.best;
  const conflicts = (plan||g).conflicts;
  const fallback = d.strategy==="latest" && !d.facts[g.latest[0]].imported;
  return `<section class="dm-group" data-group="${g.index}">
    <header><strong class="mono">${esc(g.serial)}</strong>
    ${conflicts.length ? badge(format(conflicts.length)+" conflicting fields","warn") : badge("No conflicts","good")}
    ${plan && Object.keys(plan.fill).length ? badge(Object.keys(plan.fill).length+" to fill","good") : ""}
    ${g.keep!==g[d.strategy][0] ? badge("Manual choice") : fallback ? badge("No import · using A") : ""}
    </header>
    ${ids.map(key=>{
      const keep = g.keep===key, remove = plan ? !keep : g.remove.has(key);
      const v = d.records.get(key), fact = d.facts[key];
      const name = esc(v.Hostname || "Unnamed asset");
      const input = `data-dm-id="${esc(key)}" data-group="${g.index}"`;
      return `<div class="dm-line ${keep?"dm-kept":""}">
       <span class="dm-pick">${plan ? "" : `<input type="radio" name="keep-${g.index}" ${input} aria-label="Keep ${name}" ${checked(keep)}>
       <input type="checkbox" ${input} aria-label="Remove ${name}" ${checked(remove)} ${keep?"disabled":""}>`}
       ${keep ? badge("Keep","good") : remove ? badge("Remove","bad") : badge("Skip")}</span>
       <div><strong>${name}</strong><small>${esc(v["IP Address"]||"—")}</small></div>
       <div>${esc(v.Company||"—")}<small>${esc(v.Site||"—")}</small></div>
       <div>${fact.config ? badge("Config","good") : "No config"}<small>${fact.fields} fields${fact.reply ? " · Ping OK":""}</small></div>
       <div>${esc(timeText(fact.imported)||"—")}<small>Imported</small></div>
      </div>`;
    }).join("")}
    ${dupeDetails(d,g,plan)}</section>`;
}

function renderDuplicates(preserve=false) {
  const d=state.dupes, review=d.review, panel=$("#dupe-panel");
  const offset=preserve ? $("#dupe-list")?.scrollTop : 0;
  const plans = review?.groups;
  const groups = plans ? plans.map(p=>d.groups[p.group]) : d.groups;
  const count = groups.reduce((n,g)=>n+g.remove.size,0);
  const conflicts = (plans||groups).filter(g=>g.conflicts.length).length;
  const fills = plans?.reduce((n,p)=>n+Object.keys(p.fill).length,0);
  const archivedConfigs = plans?.reduce((n,p)=>n+p.remove.filter(id=>d.facts[id].config).length,0);
  const metrics = [[groups.length,"Serial groups"],[conflicts,"With conflicts"],
    plans ? [fills,"Fields to fill"] : [groups.filter(g=>g.remove.size).length,"Groups selected"],[count,"To remove"]];
  const policy = d.strategy==="best" ? "A · Best record" : "C · Latest import";
  const copy = review ? `<p><b>${policy}</b> · ${format(groups.length)} records kept. Fill empty fields in priority order. Conflicts keep the chosen value. Row numbers stay unchanged.</p>
    <p>A verified backup is saved first. Restore removed rows in <b>Change History</b>. Config and Ping history stay with their original records. ${archivedConfigs ? badge(format(archivedConfigs)+" removed rows have config","warn"):""}</p>` :
    `<div class="dm-tools"><label>Keep
    <select id="dupe-strategy"><option value="best">A · Best record</option><option value="latest" ${d.strategy==="latest"?"selected":""}>C · Latest import</option></select></label>
    ${btn("Auto Select Duplicates","dupe-all","primary small") + btn("Clear selection","dupe-clear","small")}</div>
    <p>${d.strategy==="best"?"Prefer saved config, more filled fields, a successful ping, the latest edit, then the first inventory row.":"Use import history, then the last row in that batch. Groups without import history use A."}
    Auto Select includes all pages and conflicts within ${format(d.scope)} selected assets.</p>`;
  panel.innerHTML = `<div class="dm-metrics">${metrics.map(([n,label])=>`<div><b>${format(n)}</b>${label}</div>`).join("")}</div>
    ${copy}
    <div class="dm-tools"><input id="dupe-search" type="search" placeholder="Serial, hostname or IP" aria-label="Search duplicate groups" value="${esc(d.query)}">
    <select id="dupe-filter" aria-label="Filter duplicate groups"><option value="all">All groups</option><option value="conflict">Conflicts</option><option value="clean">No conflicts</option>${review?"":'<option value="selected">Selected only</option>'}</select>
    <small>${review?"Review the exact rows below.":"Choose a row to keep with ○. Tick rows to remove. Switching strategy resets the kept row."}</small></div>
    <div id="dupe-list"></div><div class="dm-pages" id="dupe-pages"></div>`;
  $("#dupe-filter").value=d.filter;
  $("#dialog-title").textContent = review ? "Review duplicate removal" : "Duplicate Serial Manager";
  $("#dupe-buttons").innerHTML = review ? btn("Back","dupe-back")+btn("Merge & Remove "+format(count),"dupe-apply","danger") :
    btn("Cancel","close")+btn("Review changes","dupe-review","primary",count?"":"disabled");
  renderDuplicatePage();
  $("#dupe-list").scrollTop=offset||0;
}

function renderDuplicatePage() {
  const d=state.dupes, q=fold(d.query), size=15;
  const groups=(d.review?.groups||d.groups).filter(item=>{
    const g=d.review ? d.groups[item.group] : item;
    if (d.filter==="selected" && !g.remove.size || d.filter==="conflict" && !item.conflicts.length ||
        d.filter==="clean" && item.conflicts.length) return false;
    return !q || (d.review ? [item.keep,...item.remove] : g.best).some(id=>{
      const v=d.records.get(id);
      return [v.Serial,v.Hostname,v["IP Address"]].some(value=>fold(value).includes(q));
    });
  });
  const pages=Math.max(1,Math.ceil(groups.length/size));
  d.page=Math.min(pages-1,Math.max(0,d.page));
  const start=d.page*size;
  $("#dupe-list").innerHTML=groups.slice(start,start+size).map(item=>d.review ?
    dupeRow(d,d.groups[item.group],item) : dupeRow(d,item,null)).join("") || empty("No matching groups.");
  $("#dupe-list").scrollTop=0;
  $("#dupe-pages").innerHTML=`<span>${format(groups.length)} groups · Page ${d.page+1} of ${pages}</span>`+
    btn("Previous","dupe-prev","small",d.page?"":"disabled")+btn("Next","dupe-next","small",d.page+1<pages?"":"disabled");
}

document.addEventListener("input",event=>{
  if(event.target.id!=="dupe-search" || !state.dupes) return;
  state.dupes.query=event.target.value;
  state.dupes.page=0;
  renderDuplicatePage();
});

function duplicateChange(control) {
  const d=state.dupes;
  if(!d || d.busy) return;
  if(control.id==="dupe-filter") {
    d.filter=control.value;
    d.page=0;
    return renderDuplicatePage();
  }
  if(d.review) return;
  if(control.id==="dupe-strategy") {
    d.strategy=control.value;
    for(const g of d.groups) {
      const next=g[d.strategy][0];
      if(g.remove.delete(next)) g.remove.add(g.keep);
      g.keep=next;
    }
  } else if(control.dataset.dmId) {
    const g=d.groups[Number(control.dataset.group)], id=control.dataset.dmId;
    if(control.type==="radio") {
      if(g.remove.delete(id)) g.remove.add(g.keep);
      g.keep=id;
    } else if(control.checked) g.remove.add(id);
    else g.remove.delete(id);
  } else return;
  renderDuplicates(true);
}
