"use strict";

// The desktop shell, both mode previews and every page use the same line icons.
const WorkspaceTheme = (() => {
  const icons = {
    dashboard:"M3 13a9 9 0 1 1 18 0v2a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z M12 13l4-5 M7 12h.01 M12 8h.01 M17 13h.01",
    assets:"M3 4h18v7H3zM3 14h18v6H3zM6 7.5h.1M9 7.5h.1M6 17h.1M9 17h.1",
    deleted:"M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2",
    ping:"M2 12h5l3-8 4 16 3-8h5",
    collect:"M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2 M6 9l3 3-3 3 M12 15h5",
    analysis:"M5 3h10l4 4v5M14 3v5h5M5 3v18h7M8 8h2M8 12h4M20 17a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M19 20l3 2",
    topology:"M9 3h6v5H9zM2 16h6v5H2zM16 16h6v5h-6zM12 8v4M5 16v-4h14v4",
    appearance:"M3 6h4m4 0h10M3 12h10m4 0h4M3 18h5m4 0h9M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
    updates:"M3 10a9 9 0 0 1 15-5l3 3M21 3v5h-5M21 14a9 9 0 0 1-15 5l-3-3M3 21v-5h5",
    light:"M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2M12 20v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
    dark:"M21 14A9 9 0 0 1 10 3a9.2 9.2 0 1 0 11 11Z",
    upload:"M4 15v4q0 1 1 1h14q1 0 1-1v-4M12 15V3m-5 5 5-5 5 5",
    download:"M4 15v4q0 1 1 1h14q1 0 1-1v-4M12 3v12m-5-5 5 5 5-5",
    check:"M5 12l4 4L19 6"
  };
  const icon=key=>'<svg class="ws-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[key]+'"/></svg>';
  function refresh(mode) {
    document.querySelectorAll(".nav-item[data-go] .glyph").forEach(node=>{
      const name=node.closest("button").dataset.go;
      if(icons[name])node.outerHTML=icon(name);
    });
    const toggle=document.getElementById("mode");
    toggle.innerHTML=icon(mode==="light"?"dark":"light");
    toggle.setAttribute("aria-label",toggle.title);
    if(window.chrome?.webview) window.chrome.webview.postMessage({type:"display-mode",id:crypto.randomUUID(),mode});
  }
  function settings(mode) {
    const choices=["light","dark"].map(value=>{
      const label=value==="light"?"Light":"Dark";
      return '<button type="button" data-action="'+value+'" aria-pressed="'+(value===mode)+'" class="ws-choice '+value+'">'+
        '<span class="ws-demo" aria-hidden="true"><span></span><span></span><span></span><span></span></span>'+
        '<span class="ws-caption">'+icon(value)+label+'<span class="ws-check">'+icon("check")+'</span></span></button>';
    });
    return '<section class="panel panel-pad form-stack ws-settings"><h2>Display mode</h2><div class="ws-choices">'+choices.join("")+'</div></section>';
  }
  function stats(items) {
    return '<dl class="ws-summary">'+items.map(([label,value,tone])=>'<div data-tone="'+tone+'"><dt>'+esc(label)+'</dt><dd>'+format(value)+'</dd></div>').join("")+'</dl>';
  }
  function results(job){
    if(!job.done||!job.results.length)return "";
    const counts=new Map();
    for(const r of job.results) counts.set(r.status,(counts.get(r.status)||0)+1);
    const entries=[["Total results",job.results.length,"lilac"]];
    const order=["Reply received","Collected","Unreachable","No reply","Failed","Skipped","Cancelled"];
    for(const [status,n] of [...counts].sort((a,b)=>order.indexOf(a[0])-order.indexOf(b[0]))){
      const tone=["Reply received","Collected"].includes(status)?"sky":["Failed","Unreachable","No reply"].includes(status)?"rose":"peach";
      entries.push([status,n,tone]);
    }
    return stats(entries);
  }
  return {refresh,settings,icon,stats,results};
})();
