"use strict";

const WorkspaceDisplay = (() => {
  const root = document.documentElement;
  const channel = window.chrome?.webview;
  const levels = [80, 90, 100, 110, 120, 130, 140, 150];
  let saved = window.assetDisplay;
  if (!channel) {
    try { saved = JSON.parse(localStorage.getItem("asset-display")); } catch {}
  }
  let zoom = levels.includes(saved?.zoom) ? saved.zoom : 90;
  let compact = saved?.compact !== false;
  const rowHeight = () => compact ? 40 : 52;

  const presets = [["Compact",90,true],["Comfortable",100,false],["Large",110,false]];
  function repaint() {
    for (const button of document.querySelectorAll("[data-preset]")) {
      const [,level,dense] = presets[Number(button.dataset.preset)];
      button.setAttribute("aria-pressed",String(level === zoom && dense === compact));
    }
    root.dataset.density = compact ? "compact" : "standard";
    const reset = document.getElementById("zoom-reset");
    reset.textContent = zoom + "%";
    reset.setAttribute("aria-label", "Zoom " + zoom + "% · Reset to 100%");
    document.getElementById("zoom-out").disabled = zoom <= levels[0];
    document.getElementById("zoom-in").disabled = zoom >= levels.at(-1);
    const scale = document.getElementById("display-zoom");
    if (scale) scale.value = String(zoom);
    const density = document.getElementById("display-density");
    if (density) density.value = root.dataset.density;
    if (!channel) root.style.zoom = String(zoom / 100);
  }

  function change(nextZoom, nextCompact = compact) {
    nextZoom = Math.min(150, Math.max(80, nextZoom));
    if (!levels.includes(nextZoom) || (nextZoom === zoom && nextCompact === compact)) return;
    const prior = rowHeight();
    const anchors = [...document.querySelectorAll(".virtual-rows")].map(w => [w, w.scrollTop / prior]);
    zoom = nextZoom;
    compact = nextCompact;
    repaint();
    if (channel) channel.postMessage({type:"display-options", id:crypto.randomUUID(), zoom, compact});
    else {
      try { localStorage.setItem("asset-display", JSON.stringify({zoom,compact})); } catch {}
    }
    for (const [wrap, row] of anchors) {
      wrap.onscroll?.();
      wrap.scrollTop = row * rowHeight();
      wrap.onscroll?.();
    }
  }

  function settings() {
    const options = levels.map(n => '<option value="'+n+'"'+(n === zoom ? " selected" : "")+'>'+n+'%</option>').join("");
    return '<section class="panel panel-pad form-stack display-panel"><h2>Workspace size</h2>' +
      '<div class="actions display-presets" role="group" aria-label="Display presets">' +
      presets.map(([label,level,dense],i)=>'<button type="button" class="btn" data-preset="'+i+'" aria-pressed="'+
        (level===zoom && dense===compact)+'">'+label+' · '+level+'%</button>').join("")+'</div>' +
      '<div class="display-fields"><label class="field">App zoom<select id="display-zoom">'+options+'</select></label>' +
      '<label class="field">Table density<select id="display-density"><option value="compact"'+(compact?" selected":"")+'>Compact</option>' +
      '<option value="standard"'+(compact?"":" selected")+'>Standard</option></select></label>' +
      '<button class="btn" type="button" id="display-defaults">Restore defaults</button></div>' +
      '<p>Use Ctrl + / − or Ctrl + mouse wheel to zoom. Ctrl + 0 resets zoom to 100%. Default is 90% with Compact rows.</p></section>';
  }

  document.getElementById("zoom-out").onclick = () => change(zoom - 10);
  document.getElementById("zoom-in").onclick = () => change(zoom + 10);
  document.getElementById("zoom-reset").onclick = () => change(100);
  document.addEventListener("click", e => {
    if (e.target.hasAttribute("data-preset")) {
      const [,level,dense] = presets[Number(e.target.dataset.preset)];
      change(level,dense);
    }
    if (e.target.id === "display-defaults") change(90, true);
  });
  document.addEventListener("change", e => {
    if (e.target.id === "display-zoom") change(Number(e.target.value));
    if (e.target.id === "display-density") change(zoom, e.target.value === "compact");
  });
  document.addEventListener("keydown", e => {
    if (!e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    const delta = {Equal:10, NumpadAdd:10, Minus:-10, NumpadSubtract:-10, Digit0:0, Numpad0:0}[e.code]
      ?? {"+":10,"=":10,"-":-10,"0":0}[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    change(delta ? zoom + delta : 100);
  }, true);
  let lastWheel = -Infinity;
  window.addEventListener("wheel", e => {
    if (!e.ctrlKey || !e.deltaY || e.defaultPrevented) return;
    e.preventDefault();
    if (e.timeStamp - lastWheel < 65) return;
    lastWheel = e.timeStamp;
    change(zoom + (e.deltaY < 0 ? 10 : -10));
  }, {passive:false});
  channel?.addEventListener("message", e => {
    if (e.data?.type === "current-display") change(e.data.zoom, e.data.compact);
    if (e.data?.type === "display-save-error") notify("Couldn't save workspace size. Check available disk space and permissions.", true);
  });
  window.addEventListener("resize", () => {
    document.querySelectorAll(".virtual-rows").forEach(wrap => wrap.onscroll?.());
  });
  repaint();
  return {settings, rowHeight};
})();
