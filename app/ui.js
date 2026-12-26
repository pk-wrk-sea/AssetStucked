"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const view = $("#view");
const modal = $("#dialog");
const toast = $("#toast");
modal.addEventListener("cancel", event => {
  if (!state.columnDraft) return;
  event.preventDefault();
  closeColumnSettings();
});
const token = $('meta[name="assetdeck-token"]').content;
const routeNames = {dashboard: "Dashboard", assets: "Assets", deleted: "Change History", ping: "Batch Ping", collect: "Config Collector", analysis: "Config Analysis", topology: "All Topology", updates: "Updates & Recovery", appearance: "Settings"};
const brandOptions = [
  {name: "AssetStucked", mark: "deck", theme: "teal", palette: "Teal / Mist", color: "#0F766E", desc: "Stacked cards · asset register"},
  {name: "AssetStucked", mark: "nodes", theme: "blue", palette: "Cobalt / Ice", color: "#235BC5", desc: "Three connected nodes · product family"},
  {name: "AssetStucked", mark: "beacon", theme: "orange", palette: "Copper / Sand", color: "#9C421E", desc: "Locator diamond · site and rack"},
  {name: "AssetStucked", mark: "ledger", theme: "violet", palette: "Indigo / Lilac", color: "#6543B6", desc: "Register page · catalog and records"},
];
const state = {screen: "assets", inventory: null, jobs: {}, pingById: new Map(), collectionById: new Map(), collectionSkipsById: new Map(), selected: new Set(), filter: "", modeFilter: "all", site: "", importPage: 0, importExcluded: new Set(), folder: "", extension: "txt"};
const pageSize = 20;
const keyFields = {duplicates: "Serial", "duplicates-ip": "IP Address", "duplicates-hostname": "Hostname"};
const rowCollator = new Intl.Collator(undefined, {numeric: true, sensitivity: "base"});
const tableSettings = Object.fromEntries(["assets", "deleted", "ping", "collect", "scope", "dashboard"].map(key => [key, {page: 0, size: 20, query: "", searchColumn: "", site: "", sort: "", descending: false}]));
tableSettings.deleted.sort = "deletedAt";
tableSettings.deleted.descending = true;
Object.assign(tableSettings.dashboard, {sort: "time", descending: true, company: "", status: ""});
const editIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m4 16 11.5-11.5 4 4L8 20H4zM14 6l4 4"/></svg>';
const deleteIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7"/></svg>';
const colName = key => state.fieldNames[key] ?? key;
const fold = value => String(value ?? "").trim().toLowerCase();
const timeText = value => {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23"}).format(date).replace(", ", " ");
};

function duplicateGroups(rows, key) {
  const groups = new Map();
  for (const asset of rows) {
    let value = fold(asset.values[key]);
    if (!value || (key === "Serial" && ["-", "--", "—", "n/a", "na", "unknown", "none", "null", "0"].includes(value))) continue;
    if (key === "IP Address" && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) value = value.split(".").map(Number).join(".");
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(asset);
  }
  return [...groups.values()].filter(group => group.length > 1);
}

function pageRows(rows, key) {
  const table = tableSettings[key];
  const pages = table.size === 0 ? 1 : Math.max(1, Math.ceil(rows.length / table.size));
  table.page = Math.min(table.page, pages - 1);
  const start = table.page * table.size;
  return {rows: table.size ? rows.slice(start, start + table.size) : rows, start, pages, total: rows.length};
}

function pager(key, page, noun) {
  const {size, page: current} = tableSettings[key];
  const group = Math.floor(current / 3) * 3;
  const pageButton = (label, index, description) => btn(label, "table-page", "small", 'data-table-key="' + key + '" data-page="' + index + '" aria-label="' + description + '"' + (index === current ? ' aria-current="page" disabled' : ""));
  const numberButtons = Array.from({length: Math.min(3, page.pages - group)}, (_, offset) => {
    const index = group + offset;
    return pageButton(index + 1, index, "Page " + (index + 1));
  }).join("");
  return '<span>' + (page.total ? format(page.start + 1) + '–' + format(page.start + page.rows.length) + ' of ' : '') + format(page.total) + ' ' + noun + '</span><div class="actions"><label class="page-size">Rows <select data-page-size="' + key + '" aria-label="Rows per page">' + [20,50,100,0].map(value => '<option value="' + value + '"' + (size === value ? " selected" : "") + '>' + (value || "All") + '</option>').join("") + '</select></label>' + (page.pages > 1 ? pageButton("«", 0, "First page") + (current > 0 ? pageButton("‹", current - 1, "Previous page") : "") + numberButtons + (current + 1 < page.pages ? pageButton("›", current + 1, "Next page") : "") + pageButton("»", page.pages - 1, "Last page") : '') + '</div>';
}

function searchColumns(key) {
  if (key === "ping" || key === "collect") return jobColumns(key);
  const fields = visibleColumns().filter(name => key !== "scope" || name !== "Cisco profile").map(name => [name, colName(name)]);
  if (key === "scope" || key === "assets") fields.unshift(...RoleUI.columns);
  if (key === "assets") return [...fields, ["LastPing", "Last Ping"], ["LastCollection", "Last Config Collection"], ["InfoUpdated", "Info Updated"]];
  return key === "deleted" ? [["deletedAt", "Deleted at"], ...fields] : [...fields, ["LastPing", "Last Ping"]];
}

function searchColumnOptions(key) {
  const columns = searchColumns(key);
  const table = tableSettings[key];
  if (!columns.some(([name]) => name === table.searchColumn)) table.searchColumn = "";
  return '<option value="">Search all columns</option>' + columns.map(([name, label]) =>
    '<option value="' + esc(name) + '"' + (name === table.searchColumn ? " selected" : "") + '>' + esc(label) + '</option>').join("");
}

function searchColumnSelect(key) {
  return '<select class="search-column" data-search-column="' + key + '" aria-label="Search column">' + searchColumnOptions(key) + '</select>';
}

function tableFilters(key, sites, placeholder, actions = "") {
  const table = tableSettings[key];
  return '<div class="toolbar"><div class="search-wrap"><input class="search" type="search" data-table-search="' + key + '" aria-label="' + placeholder + '" placeholder="' + placeholder + '" value="' + esc(table.query) + '">' + searchColumnSelect(key) +
    '<select data-table-site="' + key + '" aria-label="Filter site"><option value="">All sites</option>' + sites.map(site => '<option' + (table.site === site ? " selected" : "") + '>' + esc(site) + '</option>').join("") + '</select>' + RoleUI.controls(key) + actions + '</div></div>';
}

function columnHead(name, content, attributes = "") {
  return '<th data-width-key="' + esc(name) + '" ' + attributes + '>' + content +
    '<span class="column-grip" data-column-grip="' + esc(name) + '" title="Drag to resize"></span></th>';
}

function sortHead(key, name, label=name) {
  const settings = tableSettings[key];
  const active = settings.sort === name;
  return columnHead(name, '<button class="sort" type="button" data-sort-table="' + key + '" data-column="' + esc(name) + '">' + esc(label) + (active ? settings.descending ? " ↓" : " ↑" : "") + '</button>',
    'aria-sort="' + (active ? settings.descending ? "descending" : "ascending" : "none") + '"');
}

function matchRows(rows, key, values) {
  const table = tableSettings[key];
  const query = fold(table.query);
  if (RoleUI.filtered(key)) rows = rows.filter(row => RoleUI.matches(key,row));
  if (!query && !table.site && !table.sort) return rows;
  const visible = query ? searchColumns(key).map(([name]) => name) : [];
  const search = visible.includes(table.searchColumn) ? [table.searchColumn] : visible;
  const list = [];
  for (const row of rows) {
    const fields = values(row);
    if (table.site && fields.Site !== table.site) continue;
    if (query && !search.some(name => fold(fields[name]).includes(query)
        || (["Time", "deletedAt"].includes(name) && fold(timeText(fields[name])).includes(query)))) continue;
    const order = {LastCollection: "CollectionTime", InfoUpdated: "InfoUpdatedTime"}[table.sort] || table.sort;
    list.push({row, sortValue: fields[order] ?? ""});
  }
  if (table.sort) {
    const direction = table.descending ? -1 : 1;
    list.sort((first, second) => direction * rowCollator.compare(first.sortValue, second.sortValue));
  }
  return list.map(item => item.row);
}

function displayRows(body, rows, cells, span, key, before = "") {
  const wrap = body.closest(".table-wrap");
  const virtual = tableSettings[key].size === 0 && rows.length > 100;
  wrap.classList.toggle("virtual-rows", virtual);
  if (!virtual) {
    wrap.onscroll = null;
    body.innerHTML = before + rows.map(cells).join("");
    return;
  }
  let previous = "";
  const render = () => {
    const virtualHeight = WorkspaceDisplay.rowHeight();
    const start = Math.min(rows.length - 1, Math.max(0, Math.floor(wrap.scrollTop / virtualHeight) - 7));
    const end = Math.min(rows.length, start + Math.ceil(wrap.clientHeight / virtualHeight) + 16);
    const range = `${start}/${end}/${virtualHeight}`;
    if (previous === range) return;
    previous = range;
    body.innerHTML = before + '<tr class="virtual-spacer" aria-hidden="true"><td colspan="' + span + '"></td></tr>' + rows.slice(start, end).map(cells).join("") + '<tr class="virtual-spacer" aria-hidden="true"><td colspan="' + span + '"></td></tr>';
    const spacers = body.querySelectorAll(".virtual-spacer");
    spacers[0].firstChild.style.height = start * virtualHeight + "px";
    spacers[1].firstChild.style.height = (rows.length - end) * virtualHeight + "px";
  };
  wrap.onscroll = render;
  render();
  requestAnimationFrame(() => { if (wrap.onscroll === render) render(); });
}

function redrawTable(key, reset = false) {
  if (reset) {
    const body = $("#" + ({assets: "asset", deleted: "deleted", ping: "job", collect: "job", scope: "scope", dashboard: "dashboard"})[key] + "-body");
    if (body) body.closest(".table-wrap").scrollTop = 0;
  }
  if (key === "assets") return renderAssetRows();
  if (key === "deleted") return renderDeleted();
  if (key === "scope") return renderScope();
  if (key === "dashboard") return renderDashboardRows();
  return renderJobTable();
}

function assetPing(asset) {
  const value = state.pingById.get(asset.id);
  const ip = (asset.values["IP Address"] || "").trim();
  return value && (value.ip === ip || (value.status === "Skipped" && (!ip || asset.demo))) ? value : null;
}

function pingSearchText(asset) {
  const result = assetPing(asset);
  return result ? [result.time, result.status, timeText(result.time)].join(" ") : "Not run";
}

function pingCell(item) {
  return item ? resultBadge(item.status) + (item.time ? '<small class="cell-time">' + esc(timeText(item.time)) + '</small>' : "") : badge("Not run");
}

const savedSnapshots = new Map();
function analysisShortcut(asset, label) {
  const record = savedSnapshots.get(asset.id + "|" + asset.values["IP Address"]);
  const previous = record && assetCollection(asset)?.status === "Failed";
  const hint = !record ? "No saved configuration for this asset and IP" :
    (previous ? "Latest collection failed. Open earlier configuration" : "Open Config Analysis") + " · " + timeText(record.capturedAt);
  const icon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h12l3 3v5M4 3v18h7M8 8h7M8 12h3"/><circle cx="16" cy="16" r="4"/><path d="m19 19 3 3"/></svg>';
  return btn(icon,"config-open","icon-btn snapshot-button"+(previous?" earlier":""),
    'title="'+esc(hint)+'" aria-label="'+esc(hint+" · "+label)+'" data-asset="'+esc(asset.id)+'" '+
    (record?'data-snapshot="'+esc(record.snapshot)+'"':'disabled'))+" ";
}

function assetCollection(asset) {
  const result = state.collectionById.get(asset.id);
  return result?.ip === asset.values["IP Address"] ? result : null;
}


let noticeTimer, pollTimer, lastResult = "", loadError = false;
const product = document.documentElement.dataset.product === "nodeledger" ? "nodeledger" : "assetdeck";
const initialBrand = product === "nodeledger" ? 3 : 0;
let brand = product === "nodeledger" ? initialBrand : Number(localStorage.getItem(`${product}-brand`) ?? initialBrand);
let theme = product === "nodeledger" ? "violet" : localStorage.getItem(`${product}-theme`) || brandOptions[initialBrand].theme;
let mode = localStorage.getItem(`${product}-mode`) || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
const updater = {info: null, source: null, busy: "", error: "", cancelRequested: false, stoppingJob: false};
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[char]);
const format = (number) => number.toLocaleString("en-US");
const mark = (type) => `<span class="mark ${type}" aria-hidden="true"><i></i><i></i><i></i></span>`;
const badge = (label, tone = "") => `<span class="badge ${tone}">${esc(label)}</span>`;
const empty = (label) => `<p class="empty">${esc(label)}</p>`;
const btn = (label, action, classes = "", data = "") => `<button type="button" class="btn ${classes}" data-action="${action}" ${data}>${label}</button>`;
const title = (heading, sub, actions = "", section = "") => `<div class="page-head"><div>${section ? `<div class="eyeline">${section}</div>` : ""}<h1>${heading}</h1><p>${sub}</p></div>${actions ? `<div class="actions">${actions}</div>` : ""}</div>`;
const checked = (test) => test ? "checked" : "";

async function api(endpoint, data = {}, binary = false) {
  const res = await fetch(`/api/${endpoint}`, {method: "POST", headers: {"Content-Type": "application/json", "X-AssetDeck-Token": token}, body: JSON.stringify(data)});
  if (!res.ok) throw new Error((await res.json()).error || "Request failed.");
  return binary ? res.blob() : res.json();
}

function notify(message, bad = false) {
  clearTimeout(noticeTimer);
  toast.textContent = message;
  toast.classList.toggle("error", bad);
  toast.hidden = false;
  noticeTimer = setTimeout(() => toast.hidden = true, 6200);
}

function updateInventory(data) {
  state.inventory = data;
  RoleUI.schedule();
  if (!loadPreference("vendor-layout-092", false)) {
    const saved = loadPreference("table-columns", null);
    if (Array.isArray(saved)) {
      const keys = new Set(data.fields.map(field => field.key));
      const valid = [...new Set(saved)].filter(key => keys.has(key));
      if (!valid.includes("MA_Vendor") && data.columns.every(key => key === "MA_Vendor" || valid.includes(key))) {
        valid.splice(valid.indexOf("Software_Image") + 1, 0, "MA_Vendor");
      }
      savePreference("table-columns", valid);
    }
    savePreference("vendor-layout-092", true);
  }
  state.fieldNames = Object.fromEntries(data.fields.map(field => [field.key, field.name]));
  state.duplicateSets = Object.fromEntries(Object.entries(keyFields).map(([mode, key]) =>
    [mode, new Set(duplicateGroups(data.assets, key).flatMap(group => group.map(asset => asset.id)))]));
  const all = new Set(data.assets.map(asset => asset.id));
  const archived = new Set(data.deleted.map(asset => asset.id));
  state.selected = new Set([...state.selected].filter(key => all.has(key)));
  state.deletedSelected = new Set([...(state.deletedSelected || [])].filter(key => archived.has(key)));
  state.siteList = siteOptions(data.assets.map(asset => asset.values.Site));
  state.companies = new Map();
  for (const asset of data.assets) {
    const company = asset.values.Company?.trim();
    if (company && !asset.demo) state.companies.set(company, (state.companies.get(company) || 0) + 1);
  }
  if (!state.companies.has(state.company)) state.company = "";
  if (!state.siteList.includes(state.site)) state.site = "";
}

function siteOptions(values) {
  return [...new Set(values.filter(Boolean))].sort(rowCollator.compare);
}

function applyAppearance() {
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.mode = mode;
  const brandButton = $(".brand");
  if (product === "nodeledger") {
    if (brandButton) {
      brandButton.className = "product-name";
      brandButton.innerHTML = '<img class="product-symbol" src="/signal.svg" alt="">Asset<span>Stucked</span>';
      brandButton.setAttribute("aria-label", "AssetStucked");
      brandButton.hidden = false;
    }
    document.title = "AssetStucked";
  } else {
    const entry = brandOptions[brand] || brandOptions[0];
    brandButton.innerHTML = `${mark(entry.mark)}<span>${entry.name}<small>Network inventory</small></span>`;
    brandButton.setAttribute("aria-label", `${entry.name} inventory`);
    brandButton.hidden = false;
    document.title = `${entry.name} · Network inventory`;
  }
  $("#mode").setAttribute("aria-pressed", mode === "dark");
  $("#mode").title = mode === "dark" ? "Switch to light mode" : "Switch to dark mode";
  if(product==="nodeledger")WorkspaceTheme.refresh(mode);
}

const screenViewport = new Map();
const menuToggle = $("#workspace-menu-toggle");
function setWorkspaceMenu(open) {
  menuToggle.setAttribute("aria-expanded", String(open));
}
menuToggle.onclick = () => setWorkspaceMenu(menuToggle.getAttribute("aria-expanded") !== "true");
document.addEventListener("click", event => {
  if (!event.target.closest(".sidebar")) setWorkspaceMenu(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && menuToggle.getAttribute("aria-expanded") === "true") {
    event.preventDefault();
    setWorkspaceMenu(false);
    menuToggle.focus();
  }
});
function go(screen, focus = true) {
  if (!(screen in routeNames) || !state.inventory) return;
  setWorkspaceMenu(false);
  flushCommandDraft();
  screenViewport.set(state.screen, [window.scrollX, window.scrollY]);
  if (state.screen === "topology") closeAllTopology();
  if (state.screen === "analysis") { activeSiteTopology?.disconnect(); InsightUI.leave(); }
  state.screen = screen;
  view.dataset.screen=screen;
  $("#crumb").textContent = routeNames[screen];
  for (const item of $$(".nav-item")) {
    const active = item.dataset.go === screen;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  replaceScrolled(view, ({dashboard: collectionDashboardPage, assets, deleted: dataChangedPage, ping: () => jobPage("ping"), collect: () => jobPage("collect"),
    analysis: configShell, topology: () => title("All Topology", "Beta · CDP and routing evidence by Location(Eng)") + '<section id="all-map"></section>', updates, appearance})[screen](), "screen:" + screen, screenViewport.get(screen) || [0, 0]);
  if (screen === "dashboard") refreshCollectionDashboard();
  if (screen === "assets") {
    renderAssetRowTools();
    renderAssetRows();
  }
  if (screen === "deleted") renderDataChanges();
  if (screen === "topology") mountAllTopology($("#all-map"));
  if (screen === "analysis") loadConfigAnalysis();
  if (screen === "ping" || screen === "collect") {
    lastResult = "";
    renderJob();
    if (screen === "collect") renderCommandHistory();
  }
  if (screen === "updates") {
    renderUpdateWork();
    if (!updater.busy) updateAction("info");
  }
  if (focus) view.focus({preventScroll: true});
}

function assets() {
  const companies = [...state.companies.entries()].sort((a, b) => rowCollator.compare(a[0], b[0]));
  return title("Asset Inventory", "Manage your device register and run checks across your inventory.",
    btn(WorkspaceTheme.icon("ping")+"Run Ping", "go-ping"))
    + (companies.length ? '<div class="company-cards" aria-label="Filter by company">' +
      btn('<span>All assets</span><strong>'+format(state.inventory.assets.length)+'</strong>', "company-filter", "company-card", 'data-company="" aria-pressed="'+!state.company+'"') + companies.map(([company, count]) =>
      btn('<span>' + esc(company) + '</span><strong>' + format(count) + '</strong>', "company-filter", "company-card", 'data-company="' + esc(company) + '" aria-pressed="' + (state.company === company) + '"')).join("") + '</div>' : '')
    + '<section class="panel" aria-label="Inventory table"><div class="toolbar inventory-toolbar"><div class="search-wrap" role="group" aria-label="Search and filter"><span class="tool-title">Search &amp; filter</span>'
    + '<input type="search" id="asset-search" class="search" aria-label="Search assets" placeholder="Search assets" value="' + esc(state.filter) + '">'
    + btn("Filters &amp; table options", "toggle-inventory-options", "small inventory-options-toggle",
      'aria-controls="inventory-options" aria-expanded="' + Boolean(state.inventoryOptionsOpen) + '"')
    + '<div id="inventory-options" class="inventory-options"' + (state.inventoryOptionsOpen ? ' data-expanded' : '') + '>' + searchColumnSelect("assets")
    + '<select id="site-filter" aria-label="Filter site"><option value="">All sites</option>' + state.siteList.map(site => '<option' + (site === state.site ? " selected" : "") + '>' + esc(site) + '</option>').join("") + '</select>'
    + RoleUI.controls("assets")
    + '<select id="status-filter" aria-label="Filter duplicates">' + Object.entries({all:"All assets", duplicates:"Duplicate serials", "duplicates-ip":"Duplicate IP", "duplicates-hostname":"Duplicate hostname"}).map(([value, label]) => '<option value="' + value + '"' + (state.modeFilter === value ? " selected" : "") + '>' + label + '</option>').join("") + '</select>'
    + '<div class="inventory-groups"><div class="actions" role="group" aria-label="Table settings"><span class="tool-title">Table settings</span>' +
      btn("Fit columns", "columns-fit", "small") + btn("Compact columns", "columns-compact", "small") + btn("Table Configuration", "columns-config", "small") + btn("Refresh analysis","role-refresh","small") +
      '</div><div class="actions" role="group" aria-label="Import and export"><span class="tool-title">Import &amp; export</span>' +
      btn(WorkspaceTheme.icon("upload")+"Import workbook","show-import","small primary") + btn(WorkspaceTheme.icon("download")+"Export list","export-list","small") +
      btn("Export filtered roles","role-export","small") + '</div></div></div></div></div>'
    + '<div class="asset-row-tools" id="asset-row-tools" aria-label="Asset row actions"></div><div id="selection" class="selection-strip"></div>'
    + '<div class="table-wrap inventory-wrap" tabindex="0" aria-label="Scrollable asset rows"><table class="data-table"><thead id="asset-head"></thead><tbody id="asset-body"></tbody></table></div><footer id="asset-foot" class="table-foot"></footer></section>';
}

function filteredAssets() {
  const list = state.inventory.assets.filter(asset => (!state.company || asset.values.Company?.trim() === state.company)
    && (state.modeFilter === "all" || state.duplicateSets[state.modeFilter]?.has(asset.id)));
  tableSettings.assets.site = state.site;
  tableSettings.assets.query = state.filter;
  return matchRows(list, "assets", asset => {
    const result = assetCollection(asset);
    return {...asset.values,...RoleUI.fields(asset), LastPing: pingSearchText(asset), CollectionTime: result?.time,
      InfoUpdated: timeText(asset.infoUpdated), InfoUpdatedTime: asset.infoUpdated,
      LastCollection: result ? result.status + " " + timeText(result.time) : "Not run"};
  });
}

function resultBadge(status) {
  return badge(status, ["Reply received", "Collected"].includes(status) ? "good" : ["Failed","Unreachable","No reply"].includes(status) ? "bad" : ["Skipped","Cancelled"].includes(status) ? "warn" : "");
}

const quickAssetFields = ["Hostname", "IP Address", "Site"];
function renderAssetRowTools() {
  const tools = $("#asset-row-tools");
  if (!state.draft) {
    tools.innerHTML = btn("Add asset", "add-row", "primary small", 'aria-label="Add asset row"');
    return;
  }
  const field = (key, label = colName(key)) =>
    `<label class="field">${esc(label)}<input data-new-field="${esc(key)}" aria-label="New asset ${esc(label)}" maxlength="500" value="${esc(state.draft[key])}"></label>`;
  const additional = tableFields().filter(item => !quickAssetFields.includes(item.key) && !item.hidden);
  tools.innerHTML = '<section class="asset-quick-add" aria-label="New asset"><div class="asset-quick-fields">'
    + field("Hostname") + field("IP Address") + field("Site", "Site (Location(Eng))") + '</div>'
    + '<div class="actions">' + btn("Import from Config", "backup-open", "small") + '<span class="small">TXT, LOG or JSON · Single or multiple devices</span></div>'
    + (additional.length ? '<details class="asset-extra-fields"><summary>Additional fields</summary><div class="form-grid">'
      + additional.map(item => field(item.key)).join("") + '</div></details>' : "")
    + '<div class="form-actions">' + btn("Save row", "save-row", "primary small") + btn("Cancel", "cancel-row", "small") + '</div></section>';
}

async function saveDraft() {
  if (!state.draft || state.savingDraft) return;
  if (!Object.values(state.draft).some(value => value.trim())) {
    $("[data-new-field='Hostname']")?.focus();
    throw new Error("Enter at least one asset field.");
  }
  state.savingDraft = true;
  try {
    updateInventory(await api("asset", {revision: state.inventory.revision, values: state.draft}));
    state.draft = null;
    const created = state.inventory.assets.at(-1);
    const index = filteredAssets().findIndex(asset => asset.id === created.id);
    if (index >= 0) tableSettings.assets.page = Math.floor(index / (tableSettings.assets.size || Infinity));
    if (state.screen === "assets") {
      go("assets", false);
      $(`[data-action="edit"][data-id="${created.id}"]`)?.focus({preventScroll: false});
    }
    notify(index >= 0 ? "Asset row saved." : "Asset row saved. Your current filters hide it.");
  } finally { state.savingDraft = false; }
}

function renderAssetRows() {
  const body = $("#asset-body");
  if (!body) return;
  const cols = visibleColumns();
  const filtered = filteredAssets();
  const page = pageRows(filtered, "assets");
  const shown = page.rows;
  const focus = document.activeElement;
  const focusId = focus?.dataset.select;
  const head = $("#asset-head");
  head.innerHTML = '<tr><th><input type="checkbox" id="select-page" aria-label="Select assets on this page" ' + checked(shown.length && shown.every(a => state.selected.has(a.id))) + (shown.length ? '' : ' disabled') + '></th>'
    + RoleUI.heads("assets") + cols.map(col => sortHead("assets", col, colName(col))).join("") + sortHead("assets", "LastPing", "Last Ping") +
    sortHead("assets", "LastCollection", "Last Config Collection") + sortHead("assets", "InfoUpdated", "Info Updated") + '<th class="sticky-actions">Actions</th></tr>';
  $("#select-page").indeterminate = shown.some(asset => state.selected.has(asset.id)) && !$("#select-page").checked;
  applyColumnWidths(body.closest("table"), "assets");
  const render = asset => {
    const label = asset.values.Hostname || asset.values.Serial || "Unnamed asset";
    const result = assetPing(asset);
    const data = 'data-id="' + asset.id + '"';
    return '<tr data-selected="' + state.selected.has(asset.id) + '"><td><input type="checkbox" data-select="' + asset.id + '" aria-label="Select ' + esc(label) + '" ' + checked(state.selected.has(asset.id)) + '></td>' + RoleUI.cells(asset) + cols.map(col => {
      const value = asset.values[col];
      const className = col === "Serial" || col === "IP Address" ? "mono" : "";
      return '<td class="cell" title="' + esc(value) + '"><span class="' + className + '">' + esc(value || "—") + '</span>' + (col === "Serial" && state.duplicateSets.duplicates.has(asset.id) ? " " + badge("Duplicate", "warn") : "") + '</td>';
    }).join("") + '<td title="' + esc(result?.detail) + '">' + pingCell(result) + '</td><td data-last-collection>' + pingCell(assetCollection(asset)) +
      '</td><td>' + esc(timeText(asset.infoUpdated) || "—") + '</td><td class="sticky-actions">' +
      analysisShortcut(asset,label) + btn(editIcon, "edit", "icon-btn", data + ' aria-label="Edit ' + esc(label) + '" title="Edit"') + ' ' +
      btn(deleteIcon, "delete-one", "icon-btn icon-danger", data + ' aria-label="Delete ' + esc(label) + '" title="Delete"') + '</td></tr>';
  };
  const before = shown.length ? "" : '<tr><td colspan="' + (cols.length + 7) + '">' + empty("No matching assets.") + '</td></tr>';
  displayRows(body, shown, render, cols.length + 7, "assets", before);
  $("#asset-foot").innerHTML = pager("assets", page, "assets");
  const select = $("#selection");
  const outsideRoles = RoleUI.filtered("assets") ? state.inventory.assets.filter(a=>state.selected.has(a.id) && !RoleUI.matches("assets",a)).length : 0;
  const allSelected = filtered.length > 0 && (!RoleUI.filtered("assets") || state.selected.size===filtered.length) && filtered.every(asset => state.selected.has(asset.id));
  select.innerHTML = '<div class="selection-actions">' + btn(RoleUI.filtered("assets") ? "Select only matching" : filtered.length === state.inventory.assets.length ? "Select all assets" : "Select all matching", "select-all-assets", "small", !filtered.length || allSelected ? "disabled" : "") + (state.selected.size ? '<strong>' + format(state.selected.size) + ' selected' + (outsideRoles ? ' · '+format(outsideRoles)+' outside roles' : '') + '</strong>' +
    btn("Batch Ping", "go-ping", "small") + btn("Collect config", "go-collect", "small") +
    (state.selected.size === 1 ? btn("Analyze config", "config-open", "small", 'data-asset="' + esc([...state.selected][0]) + '"') : "") +
    btn("Check duplicates", "duplicates", "small") +
    btn("Export selected", "export-selected", "small") + btn("Delete selected", "delete-selected", "danger small") + btn("Clear selection", "clear-selection", "small") : "") + '</div>';
  if (focusId) $('[data-select="' + focusId + '"]')?.focus({preventScroll: true});
  if (focus?.id === "select-page") $("#select-page").focus({preventScroll: true});
}

function loadPreference(key, fallback) {
  try { return JSON.parse(localStorage.getItem(product + "-" + key)) ?? fallback; }
  catch { return fallback; }
}

function savePreference(key, value) {
  localStorage.setItem(product + "-" + key, JSON.stringify(value));
}

function tableFields() {
  return state.inventory.fields;
}

function visibleColumns() {
  const fields = tableFields().map(field => field.key);
  const saved = loadPreference("table-columns", state.inventory.columns);
  const valid = Array.isArray(saved) ? [...new Set(saved)].filter(key => fields.includes(key)) : [];
  return valid.length ? valid : state.inventory.columns.filter(key => fields.includes(key));
}

function tableConfiguration() {
  state.columnOrigin = state.screen === "ping" || state.screen === "collect" ? state.screen : null;
  state.columnDraft = [...visibleColumns()];
  renderColumnSettings();
}

function renderColumnSettings() {
  const chosen = state.columnDraft;
  const available = tableFields().filter(field => !chosen.includes(field.key));
  const opts = fields => fields.map(key => '<option value="' + esc(key) + '">' + esc(colName(key)) + '</option>').join("");
  const buttons = '<div class="form-actions">' + btn("Add →", "columns-add", "small") + btn("← Remove", "columns-remove", "small") + '</div>';
  openModal("Table Configuration",
    '<div id="columns-form" class="columns-config"><label class="field">Available Columns<select size="11" id="available-columns" aria-label="Available Columns" multiple>' + opts(available.map(field => field.key)) + '</select></label>'
    + buttons + '<div class="form-stack"><label class="field">Selected Columns<select size="11" id="selected-columns" aria-label="Selected Columns" multiple>' + opts(chosen) + '</select></label>'
    + '<div class="actions">' + btn("Move Up", "columns-up", "small") + btn("Move Down", "columns-down", "small") + '</div></div></div>',
    btn("Reset", "columns-reset") + btn("Cancel", "close") + btn("Apply", "columns-apply", "primary"));
}

function closeColumnSettings() {
  const origin = state.columnOrigin;
  state.columnDraft = null;
  state.columnOrigin = null;
  if (origin) return reviewScope(origin, true);
  modal.close();
  $('[data-search-column="assets"]').innerHTML = searchColumnOptions("assets");
  renderAssetRows();
}

const columnWidth = key => ({DashboardActions:195,detail:210,hostname:160,status:152,time:150,company:99,site:90})[key] || standardWidth(key);
const standardWidth = key => key === "DetectedRole" ? 180 : key === "RoleConfidence" ? 130 : key === "No" ? 66 : key === "Hostname" || key === "Device" ? 205 : key === "LastPing" ? 146 :
  key === "Details" ? 280 : key === "Time" ? 172 : Math.min(205, Math.max(125, colName(key).length * 8 + 25));
const clampColumnWidth = width => Math.round(Math.min(760, Math.max(55, width)));

// Persist only deliberate width changes. Recalculate spare space on each viewport change.
function fillColumns(table) {
  if (!table?.isConnected || state.resizeTable === table) return;
  const wrap = table.closest(".table-wrap");
  if (!wrap?.clientWidth) return;
  const cols = [...table.querySelector("colgroup").children];
  const total = cols.reduce((n,col)=>n+Number(col.dataset.base),0);
  const spare = Math.max(0,wrap.clientWidth-total);
  const free = cols.filter(c=>c.dataset.weight && !c.dataset.fixed);
  const flexible = free.length ? free : cols.filter(c=>c.dataset.weight);
  let weight = flexible.reduce((n,c)=>n+Number(c.dataset.weight),0), left = spare;
  for (const col of cols) {
    const w = flexible.includes(col) ? Number(col.dataset.weight) : 0;
    const extra = w ? Math.round(left*w/weight) : 0;
    left -= extra; weight -= w;
    col.style.width = (Number(col.dataset.base)+extra)+"px";
  }
  table.style.width = table.style.minWidth = (total+spare)+"px";
}
const tableSizeObserver = new ResizeObserver(entries=>{
  for(const entry of entries)fillColumns(entry.target.querySelector("table.resizable-table"));
});
function applyColumnWidths(table, key) {
  const preference = key === "assets" || key === "scope" ? "column-widths" : "column-widths-" + key;
  const sizes = loadPreference(preference, {});
  const group = document.createElement("colgroup");
  const headers = [...table.tHead.rows[0].cells];
  let total = 0;
  for (let index = 0; index < headers.length; index++) {
    const header = headers[index];
    const name = header.dataset.widthKey;
    const width = name ? clampColumnWidth(Number(sizes[name]) || columnWidth(name)) : header.classList.contains("sticky-actions") ? 136 : 44;
    const col = document.createElement("col");
    col.dataset.base = width;
    if (name) col.dataset.weight = ["Device","Hostname","Details","Description","detail","hostname"].includes(name) ? 5 : name==="Time" ? 2 : 1;
    if (sizes[name]) col.dataset.fixed="1";
    col.style.width = width + "px";
    group.append(col);
    total += width;
  }
  table.querySelector("colgroup")?.remove();
  table.prepend(group);
  table.dataset.widthPreference = preference;
  table.classList.add("resizable-table");
  table.style.width = total + "px";
  table.style.minWidth = total + "px";
  const wrap=table.closest(".table-wrap");
  if (wrap) {tableSizeObserver.observe(wrap);fillColumns(table);}
}

function sizeColumns(fit) {
  const ctx = document.createElement("canvas").getContext("2d");
  ctx.font = '13px "Segoe UI"';
  const values = state.inventory.assets;
  const widths = {};
  const sample = values.slice(0, 120);
  for (const key of visibleColumns()) {
    const header = Math.ceil(ctx.measureText(colName(key)).width) + 40;
    widths[key] = fit
      ? Math.max(70, Math.min(420, Math.ceil(Math.max(header, ...sample.map(asset => ctx.measureText(asset.values[key] || "").width + 26)))))
      : Math.min(135, Math.max(76, header));
  }
  savePreference("column-widths", widths);
  if (state.screen === "assets") renderAssetRows();
  else renderScope();
}

document.addEventListener("pointerdown", event => {
  const grip = event.target.closest("[data-column-grip]");
  if (!grip || event.button !== 0 || state.resizeTable) return;
  const header = grip.parentElement;
  const table = header.closest("table");
  const wrap = table.closest(".table-wrap");
  const column = table.querySelector("colgroup").children[header.cellIndex];
  event.preventDefault();
  state.resizeTable = table;
  grip.setPointerCapture(event.pointerId);
  const start = event.clientX;
  const initial = Number.parseFloat(column.style.width);
  const originalTableWidth = Number.parseFloat(table.style.width);
  const line = Object.assign(document.createElement("div"), {className: "resize-guide"});
  wrap.append(line);
  let width = initial;
  const apply = value => {
    column.style.width = value + "px";
    table.style.width = originalTableWidth + value - initial + "px";
    table.style.minWidth = table.style.width;
  };
  const move = e => {
    if (event.pointerId !== e.pointerId) return;
    width = clampColumnWidth(initial + e.clientX - start);
    apply(width);
    const rect = wrap.getBoundingClientRect();
    const edge = header.getBoundingClientRect().right - rect.left - wrap.clientLeft;
    line.style.left = wrap.scrollLeft + Math.max(0, Math.min(wrap.clientWidth - 1, edge)) + "px";
    line.style.top = wrap.scrollTop + "px";
    line.style.height = wrap.clientHeight + "px";
  };
  function done(e) {
    if (event.pointerId !== e.pointerId) return;
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", done);
    grip.removeEventListener("pointercancel", done);
    grip.removeEventListener("lostpointercapture", done);
    line.remove();
    state.resizeTable = null;
    if (e.type === "pointerup") {
      const preference = table.dataset.widthPreference;
      const sizes = loadPreference(preference, {});
      column.dataset.base = width;
      column.dataset.fixed = "1";
      sizes[grip.dataset.columnGrip] = width;
      savePreference(preference, sizes);
    } else apply(initial);
    fillColumns(table);
    if ($("#job-result")?.contains(table)) renderJob();
  }
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", done);
  grip.addEventListener("pointercancel", done);
  grip.addEventListener("lostpointercapture", done);
  move(event);
});

function deletedPage() {
  return '<section class="panel">' + tableFilters("deleted", siteOptions(state.inventory.deleted.map(asset => asset.values.Site)), "Search deleted assets")
    + '<div id="deleted-actions" class="selection-strip"></div><div class="table-wrap inventory-wrap" tabindex="0" aria-label="Deleted assets"><table class="data-table"><thead id="deleted-head"></thead><tbody id="deleted-body"></tbody></table></div><footer class="table-foot" id="deleted-foot"></footer></section>';
}

function renderDeleted() {
  const rows = matchRows(state.inventory.deleted, "deleted", asset => ({...asset.values, deletedAt: asset.deletedAt}));
  const page = pageRows(rows, "deleted");
  state.deletedPageRows = page.rows;
  const cols = visibleColumns();
  const head = $("#deleted-head");
  const all = page.rows.length > 0 && page.rows.every(asset => state.deletedSelected.has(asset.id));
  head.innerHTML = '<tr><th><input id="deleted-select-page" type="checkbox" aria-label="Select deleted assets on this page" ' + checked(all) + (page.rows.length ? "" : " disabled") + '></th>'
    + sortHead("deleted", "deletedAt", "Deleted at") + cols.map(key => sortHead("deleted", key, colName(key))).join("") + '</tr>';
  $("#deleted-select-page").indeterminate = !all && page.rows.some(asset => state.deletedSelected.has(asset.id));
  applyColumnWidths(head.closest("table"), "deleted");
  displayRows($("#deleted-body"), page.rows, asset => '<tr data-selected="' + state.deletedSelected.has(asset.id) + '"><td><input type="checkbox" data-deleted-select="' + asset.id + '" aria-label="Select ' + esc(asset.values.Hostname || asset.values.Serial || "asset") + '" ' + checked(state.deletedSelected.has(asset.id)) + '></td><td><time datetime="' + esc(asset.deletedAt) + '">' + esc(timeText(asset.deletedAt)) + '</time></td>' + cols.map(col => '<td class="cell" title="' + esc(asset.values[col]) + '">' + esc(asset.values[col] || "—") + '</td>').join("") + '</tr>', cols.length + 2, "deleted", page.rows.length ? "" : '<tr><td colspan="' + (cols.length + 2) + '">' + empty("No deleted assets match.") + '</td></tr>');
  $("#deleted-foot").innerHTML = pager("deleted", page, "assets");
  const count = state.deletedSelected.size;
  $("#deleted-actions").innerHTML = count ? '<div class="selection-actions"><strong>' + format(count) + ' selected</strong>' + btn("Restore selected", "restore-selected", "small") + btn("Delete permanently", "purge-selected", "danger small") + btn("Clear selection", "deleted-clear", "small") + '</div>' : "";
}

function reviewDeleted(action) {
  const chosen = state.inventory.deleted.filter(asset => state.deletedSelected.has(asset.id));
  if (!chosen.length) return;
  const restore = action === "restore";
  const active = state.inventory.assets;
  const conflicts = restore ? Object.values(keyFields).filter(key => duplicateGroups([...active, ...chosen], key).some(group => group.some(asset => state.deletedSelected.has(asset.id)))) : [];
  state.pendingArchive = {action, ids: chosen.map(asset => asset.id), revision: state.inventory.revision};
  openModal(restore ? "Restore assets" : "Delete permanently", '<p>' + (restore ? 'Restore ' : 'Permanently delete ') + format(chosen.length) + ' selected asset(s)?</p>' +
    (conflicts.length ? '<p class="warn-text">Matching values in ' + esc(conflicts.join(", ")) + '. Restoring keeps both rows.</p>' : '') +
    '<ul class="deletion-preview">' + chosen.slice(0, 6).map(asset => '<li>' + esc(asset.values.Hostname || asset.values.Serial || asset.values["IP Address"] || "Unnamed asset") + '</li>').join("") + '</ul>' +
    (chosen.length > 6 ? '<p>And ' + format(chosen.length - 6) + ' more.</p>' : ''), btn("Cancel", "close", "", "autofocus") + btn(restore ? "Restore assets" : "Delete permanently", "commit-archive", restore ? "primary" : "danger"));
}

function openModal(heading, body, footer = "") {
  const page = [window.scrollX, window.scrollY];
  replaceScrolled(modal, `<div class="modal-head"><h2 id="dialog-title">${heading}</h2>${btn("Close", "close", "small")}</div><div class="modal-body">${body}</div>${footer ? `<div class="modal-foot">${footer}</div>` : ""}<div class="modal-error" role="alert" hidden></div>`, "dialog:" + heading, page);
  if (!modal.open) {
    modalReturn = {screen: state.screen, page};
    modal.showModal();
    restoreScroll(modal, "dialog:" + heading);
    window.scrollTo(...page);
  }
}

let modalReturn;
modal.addEventListener("close", () => {
  if (!modal.open) state.dupes = null;
  if (!modalReturn) return;
  const prior = modalReturn;
  modalReturn = null;
  if (state.screen === prior.screen) window.scrollTo(...prior.page);
});

function editAsset(asset = null) {
  const fields = tableFields().filter(field => !field.hidden || asset?.values[field.key]);
  const rows = fields.map((field, i) => '<label>' + esc(field.name) + '<input name="f' + i + '" maxlength="500" value="' + esc(asset?.values[field.key]) + '"></label>').join("");
  state.editFields = fields;
  openModal(asset ? "Edit asset" : "Add asset", '<form id="asset-form" class="form-grid" data-id="' + esc(asset?.id) + '">' + rows + '</form>',
    '<button type="submit" class="btn primary" form="asset-form">Save asset</button>');
}

function confirmAssetRemoval(ids, fromSelection) {
  const assets = state.inventory.assets.filter(asset => ids.has(asset.id));
  if (!assets.length) return;
  state.pendingRemoval = {ids: assets.map(asset => asset.id), revision: state.inventory.revision};
  const otherRows = fromSelection ? assets.length - pageRows(filteredAssets(), "assets").rows.filter(asset => ids.has(asset.id)).length : 0;
  const preview = assets.slice(0, 5).map(({values}) => {
    const label = values.Hostname || values.Serial || values["IP Address"] || "Unnamed asset";
    const details = [values["IP Address"], values.Serial, values.Site].filter(value => value && value !== label).join(" · ");
    return `<li class="break-anywhere"><strong>${esc(label)}</strong>${details ? ` <span class="muted">${esc(details)}</span>` : ""}</li>`;
  }).join("");
  const other = otherRows ? `<p class="warn-text">${format(otherRows)} selected ${otherRows === 1 ? "row is" : "rows are"} on another page or hidden by a filter.</p>` : "";
  const remaining = assets.length > 5 ? `<p class="small">And ${format(assets.length - 5)} more selected.</p>` : "";
  openModal(fromSelection ? "Delete selected assets" : "Confirm asset removal", `<div class="form-stack">
    <p>Move ${format(assets.length)} selected ${assets.length === 1 ? "asset" : "assets"} to Change History? You can restore them from Deleted assets.</p>
    ${other}<ul class="deletion-preview">${preview}</ul>${remaining}</div>`,
    `${btn("Cancel", "close", "", "autofocus")}${btn(fromSelection ? "Delete assets" : "Remove assets", "remove", "danger")}`);
  $("[autofocus]", modal)?.focus();
}

function importDialog() {
  state.importPage = 0;
  state.importExcluded.clear();
  state.importPreview = null;
  openModal("Import workbook", `<div class="form-stack"><div class="actions">${btn("Download template", "export-template")}</div><label class="field">Excel or CSV file<input class="file-input" id="import-file" type="file" accept=".xlsx,.csv"></label><p>Choose the workbook you filled in. You can review duplicate serials and exclude individual rows before applying the import.</p><div id="import-content"></div></div>`, `${btn("Cancel", "close")}${btn("Import selected rows", "import-apply", "primary", 'id="import-apply" disabled')}`);
}

function renderImport() {
  const content = $("#import-content");
  const preview = state.importPreview;
  if (!content || !preview) return;
  const offset = state.importPage * pageSize;
  const rows = preview.rows.slice(offset, offset + pageSize);
  content.innerHTML = `<div class="form-stack"><p>${format(preview.rows.length)} row(s) · ${format(preview.rows.filter(row => row.duplicate).length)} duplicate serial match(es). Review before importing.</p>${preview.unmapped.length ? `<p class="danger">Unmapped columns will be skipped · ${esc(preview.unmapped.join(", "))}</p>` : ""}<div class="table-wrap compact-wrap" tabindex="0" aria-label="Incoming rows"><table class="data-table"><thead><tr><th>Include</th>${["File row", "Hostname", "IP Address", "Serial", "Duplicate"].map(label => columnHead(label, label)).join("")}</tr></thead><tbody>${rows.map(item => `<tr><td><input type="checkbox" data-import="${item.id}" aria-label="Include file row ${item.source}" ${checked(!state.importExcluded.has(item.id))}></td><td>${item.source}</td><td>${esc(item.values.Hostname || "—")}</td><td class="mono">${esc(item.values["IP Address"] || "—")}</td><td class="mono">${esc(item.values.Serial || "—")}</td><td>${item.duplicate ? badge("Review", "warn") : "—"}</td></tr>`).join("")}</tbody></table></div><div class="table-foot"><span id="import-count"></span><div class="actions">${btn("Previous", "import-prev", "small", offset === 0 ? "disabled" : "")}${btn("Next", "import-next", "small", offset + pageSize >= preview.rows.length ? "disabled" : "")}</div></div></div>`;
  applyColumnWidths($("#import-content").querySelector("table"), "import");
  updateImportCount();
}

function updateImportCount() {
  const count = state.importPreview.rows.length - state.importExcluded.size;
  $("#import-count").textContent = `${format(count)} included`;
  $("#import-apply").disabled = count === 0;
}

const scopes = {ping: null, collect: null};

function collectionCredentials() {
  return usernameField("username", "Username", true) +
    '<label class="field">Password<input name="password" type="password" autocomplete="off" required maxlength="250"></label>' +
    usernameField("backupUsername", "Backup username") +
    '<label class="field">Backup password<input name="backupPassword" type="password" autocomplete="off" maxlength="250"></label>' +
    '<small class="span muted">The optional backup account is tried only if the primary login is rejected. Save stores the username on this PC. Passwords are never saved.</small>';
}

function sshAuthenticationField() {
  return '<label class="field">SSH authentication<select name="sshAuth" aria-label="SSH authentication">' +
    '<option value="auto">Auto (password first)</option><option value="interactive">Keyboard-interactive</option></select></label>';
}

function jobPage(kind) {
  const ping = kind === "ping";
  const scope = '<div class="field span"><span>Target scope</span><div class="actions">' + btn("Review targets", "review-scope") + btn("Filter by role", "role-targets", "small") + '<span id="scope-summary" role="status"></span></div><div id="target-preview" aria-live="polite"></div></div>';
  const savedSessions = loadPreference("collection-sessions", 8);
  const sessions = Array.from({length: 16}, (_, i) => i + 1);
  const fields = ping ? '<label class="field">Ping count per IP<input name="count" type="number" min="1" max="20" value="4" required></label><p class="small">IPv4 only · 900 ms timeout · up to 16 in flight. Shared IPs are tested once per run.</p>'
    : collectionCredentials()
      + '<div class="field"><label for="collection-sessions">Parallel sessions</label><select id="collection-sessions" name="sessions" aria-describedby="collection-limit">' + sessions.map(n => '<option value="' + n + '"' + (n === savedSessions ? " selected" : "") + '>' + n + '</option>').join("") + '</select><small id="collection-limit" class="muted">Up to 1,000 distinct IPs per run.</small></div>'
      + '<label class="checkline span" id="telnet-warning" hidden><input type="checkbox" name="cleartext">I understand Telnet sends credentials and output in plaintext.</label>';
  const authorization = ping
    ? '<label class="checkline span"><input type="checkbox" name="authorized" required>I am authorized to connect to the devices in this scope.</label>'
    : "";
  return title(ping ? "Batch Ping" : "Config Collector", ping ? "Send a fixed number of ICMP requests to each IPv4 address." : "Collect Cisco show command output.")
    + '<div class="form-stack"><form id="job-form" class="panel panel-pad form-stack" autocomplete="off"><h2>' + (ping ? "Ping settings" : "Connection settings") + '</h2><div class="form-grid">' + scope + fields + authorization + '</div>'
    + (ping ? "" : collectorAdvanced())
    + (ping ? "" : '<div class="form-actions">' + btn("Add missing analysis commands", "config-command-set") +
      btn("Add missing PoE / CDP commands", "config-command-set", "", 'data-kind="ports"') +
      '<small class="muted">Both buttons keep your current commands. The draft is saved locally. Review it under Advanced.</small></div>')
    + '<div class="form-actions job-primary-action"><button type="submit" class="btn primary" id="start-job">'
    + (ping ? "Start Ping" : "Collect config") + '</button></div></form><section class="panel" id="job-result" aria-label="Job results"></section></div>';
}

function countsFor(ids) {
  const selected = new Set(ids);
  const counts = new Map();
  for (const asset of state.inventory.assets) {
    if (!selected.has(asset.id)) continue;
    const status = assetPing(asset)?.status || "Not tested";
    counts.set(status, (counts.get(status) || 0) + 1);
  }
  return ["Reply received", "Unreachable", "No reply", "Skipped", "Not tested", "Failed", "Cancelled"]
    .filter(key => counts.has(key)).map(key => badge(format(counts.get(key)) + " " + key, key === "Reply received" ? "good" : "")).join(" ");
}

function selectionContext(key, ids) {
  const table = tableSettings[key];
  const labels = [table.site, ...RoleUI.selectedRoles(key)];
  if (table.query) labels.push((table.searchColumn ? colName(table.searchColumn) : "All columns")+" · "+table.query);
  if (key === "assets") labels.push(state.company, $("#status-filter")?.value !== "all" && $("#status-filter")?.selectedOptions[0]?.text);
  const visible = new Set((key==="assets" ? filteredAssets() : scopeRows()).map(row=>row.id));
  const outside = ids.filter(id=>!visible.has(id)).length;
  if (outside) labels.push(format(outside)+" selected outside these filters");
  return labels.filter(Boolean).join(" · ") || "No filters";
}

function openCollectorForAsset(id) {
  const asset = state.inventory.assets.find(a=>a.id===id);
  if (!asset) throw new Error("Asset unavailable. Refresh inventory and try again.");
  scopes.collect = {ids:[id],revision:state.inventory.revision, context:routeNames[state.screen]};
  go("collect");
  $("#scope-summary").scrollIntoView({block:"center"});
  $("input[name=username]")?.focus({preventScroll:true});
}

function scopeSummary() {
  const summary = $("#scope-summary"), panel = $("#target-preview");
  if (!summary || !panel) return;
  const kind = state.screen, scope = scopes[kind];
  const current = scope?.revision === state.inventory.revision && scope.ids.length;
  const suffix = kind === "collect" ? " selected" : " submitted";
  summary.innerHTML = current ? '<strong>' + format(scope.ids.length) + (scope.ids.length === 1 ? " asset" : " assets") + suffix + '</strong> ' + countsFor(scope.ids)
    : "Choose the assets for this run.";
  if (!current) { panel.replaceChildren(); return; }
  if (scope.pending) return;
  if (!scope.preview && !scope.error) {
    panel.textContent = "Checking addresses…";
    scope.pending = true;
    api("target-summary",{ids:scope.ids, revision:scope.revision})
      .then(data=>scope.preview=data).catch(error=>scope.error=error.message)
      .finally(()=>{
        scope.pending=false;
        if (state.screen===kind && scope===scopes[kind]) renderJob();
      });
    return;
  }
  if (scope.error) { panel.textContent=scope.error; return; }
  const {ready,duplicates,repeated,examples,skips} = scope.preview;
  const skipped = Object.values(skips).reduce((a,b)=>a+b,0);
  const address = scope.ids.length===1 ? state.inventory.assets.find(a=>a.id===scope.ids[0])?.values : null;
  const parallel = Math.min(ready, Number($("#collection-sessions")?.value || 16));
  const stats = [["Selected",scope.ids.length],["Unique IPs",ready],["Duplicate rows",repeated],["Skipped",skipped],["Ready",ready],["Max parallel",parallel]];
  const reasons = Object.entries(skips).map(([label,n])=>label+" ("+format(n)+")");
  if (duplicates) reasons.unshift(format(duplicates)+(duplicates===1?" shared IP runs once · ":" shared IPs run once · ")+examples.join(", ")+(duplicates>examples.length?" …":""));
  if (!ready) reasons.push("Select a device with a usable address.");
  if (kind==="collect" && ready>1000) reasons.push("Limit each collection to 1,000 unique IPs.");
  const context = [address?.Hostname,address?.["IP Address"],scope.context].filter(Boolean).join(" · ");
  panel.innerHTML = '<div class="target-stats">'+stats.map(([label,value])=>'<div><span>'+label+'</span><strong>'+format(value)+'</strong></div>').join("")+
    '</div><small class="muted">Selection · '+esc(context || "No filters")+'</small>'+
    (reasons.length?'<div class="target-reasons">'+esc(reasons.join(" · "))+'</div>':"");
}

function scopeReady(kind) {
  const scope = scopes[kind];
  return scope?.revision === state.inventory.revision && scope.preview?.ready > 0 &&
    (kind === "ping" || scope.preview.ready <= 1000);
}

function reviewScope(kind = state.screen, keepDraft = false) {
  if (!keepDraft) {
    const submitted = scopes[kind];
    const current = submitted?.revision === state.inventory.revision;
    const ids = current ? submitted.ids : state.selected;
    RoleUI.resetScope();
    state.scopeDraft = {ids: new Set(ids), revision: state.inventory.revision};
  }
  const selectReplies = kind === "collect" ? btn("Select all Reply received", "scope-replies", "small",
    'title="Select matching assets whose latest Ping received a reply"') : "";
  openModal("Review targets · " + routeNames[kind], '<div class="form-stack"><p>Select assets and review their latest Ping results.</p>' +
    tableFilters("scope", state.siteList, "Search targets", btn("Fit columns", "columns-fit", "small") + btn("Compact columns", "columns-compact", "small") + btn("Table Configuration", "columns-config", "small")) +
    '<div class="selection-strip"><div class="selection-actions">' + btn("Select all matching", "scope-all", "small") + selectReplies + btn("Clear selection", "scope-clear", "small") + '<strong id="scope-count" aria-live="polite"></strong></div></div><div id="scope-status" class="label-grid"></div>' +
    '<div class="table-wrap inventory-wrap compact-wrap" tabindex="0" aria-label="Targets"><table class="data-table"><thead id="scope-head"></thead><tbody id="scope-body"></tbody></table></div><div class="table-foot" id="scope-foot"></div></div>',
    btn("Cancel", "close") + btn(kind === "collect" ? "Use selected targets" : "Submit targets", "submit-scope", "primary", 'id="submit-scope"'));
  renderScope();
}

function scopeRows() {
  return matchRows(state.inventory.assets, "scope", asset => ({...asset.values,...RoleUI.fields(asset), LastPing: pingSearchText(asset)}));
}

function replyTargets(rows) {
  return rows.filter(asset => assetPing(asset)?.status === "Reply received");
}

function renderScope() {
  const body = $("#scope-body");
  if (!body) return;
  const rows = scopeRows();
  const selectReplies = $('[data-action="scope-replies"]', modal);
  if (selectReplies) selectReplies.disabled = !replyTargets(rows).length;
  const page = pageRows(rows, "scope");
  state.scopePage = page.rows;
  const draft = state.scopeDraft;
  const all = page.rows.length && page.rows.every(asset => draft.ids.has(asset.id));
  const keys = visibleColumns().filter(key => key !== "Cisco profile");
  const span = keys.length + 4;
  $("#scope-head").innerHTML = '<tr><th><input type="checkbox" id="scope-select-page" aria-label="Select targets on this page" ' + checked(all) + (page.rows.length ? "" : " disabled") + '></th>'
    + RoleUI.heads("scope") + keys.map(key => sortHead("scope", key, colName(key))).join("") + sortHead("scope", "LastPing", "Last Ping") + '</tr>';
  $("#scope-select-page").indeterminate = !all && page.rows.some(asset => draft.ids.has(asset.id));
  applyColumnWidths(body.closest("table"), "scope");
  displayRows(body, page.rows, asset => {
    const label = esc(asset.values.Hostname || asset.values["IP Address"] || "asset");
    return '<tr data-selected="' + draft.ids.has(asset.id) + '"><td><input type="checkbox" data-scope-select="' + asset.id + '" aria-label="Select ' + label + '" ' + checked(draft.ids.has(asset.id)) + '></td>'
      + RoleUI.cells(asset) + keys.map(key => '<td class="cell" title="' + esc(asset.values[key]) + '">' + esc(asset.values[key] || "—") + '</td>').join("") +
      '<td>' + pingCell(assetPing(asset)) + '</td></tr>';
  }, span, "scope", page.rows.length ? "" : '<tr><td colspan="' + span + '">' + empty("No matching assets.") + '</td></tr>');
  $("#scope-foot").innerHTML = pager("scope", page, "assets");
  const outside = RoleUI.filtered("scope") ? state.inventory.assets.filter(a=>draft.ids.has(a.id) && !RoleUI.matches("scope",a)).length : 0;
  $('[data-action="scope-all"]',modal).textContent=RoleUI.filtered("scope") ? "Select only matching" : "Select all matching";
  $("#scope-count").textContent = format(draft.ids.size) + " selected" + (outside ? " · "+format(outside)+" outside the role filter. Select only matching or clear the filter." : "");
  $("#scope-status").innerHTML = countsFor(draft.ids);
  $("#submit-scope").disabled = draft.ids.size === 0 || outside > 0;
}

function currentKex() {
  const picked = loadPreference("ssh-kex", state.kex);
  const supported = Array.isArray(picked) ? state.kex.filter(value => picked.includes(value)) : [];
  return supported.length ? supported : state.kex;
}

function collectorAdvanced() {
  const selected = currentKex();
  const lines = state.kex.map(value => '<label class="checkline"><input type="checkbox" name="kex" value="' + esc(value) + '" ' + checked(selected.includes(value)) + '><span class="mono">' + esc(value) + '</span>' +
    (value.endsWith("-sha1") ? badge("Legacy", "warn") : "") + '</label>').join("");
  return '<details class="collector-advanced"><summary>Advanced</summary><div class="form-stack">' +
    '<div class="form-grid"><label class="field">Transport<select name="protocol"><option value="Ssh">SSH</option><option value="Telnet">Telnet</option></select></label>' +
    '<label class="field">Port<input name="port" type="number" min="1" max="65535" value="22" required></label></div>' +
    commandControls() +
    '<div id="ssh-tools" data-ssh-tools class="form-stack">' + sshAuthenticationField() + '<label class="checkline"><input type="checkbox" name="sshCompatibility" ' +
    checked(loadPreference("ssh-compatibility", true)) + '>Compatibility for older Cisco devices</label>' +
    '<p class="small muted">Tries modern algorithms first. Compatibility can use AES-CBC, hmac-sha1, or ssh-rsa when negotiation requires it. The first host key is remembered for each IP and port. If it changes, collection waits for review.</p>' +
    '<div class="actions">' + btn("Import trusted SecureCRT keys…", "import-ssh-keys", "small") +
    '<input type="file" id="ssh-key-files" accept=".pub" multiple hidden></div>' +
    '<details class="collector-advanced"><summary>Key exchange algorithms</summary><div class="form-stack"><p class="small muted">Group Exchange requires at least 2048 bits.</p>' + lines + '</div></details>' +
    '</div></div></details>';
}

function updateJobs(jobs) {
  const before = state.jobs.ping;
  const beforeCollection = state.jobs.collect;
  state.jobs = jobs;
  const ping = jobs.ping;
  if (ping?.done && (!before?.done || before.id !== ping.id)) {
    for (const item of ping.results) {
      if (item.status !== "Cancelled") for (const id of item.assetIds) state.pingById.set(id, item);
    }
    if (state.screen === "assets") renderAssetRows();
    if (ping.historyError) notify("The latest Ping run could not be saved to history.", true);
  }
  const collector = jobs.collect;
  if (collector?.done && (!beforeCollection?.done || beforeCollection.id !== collector.id) &&
      collector.results.some(item => item.snapshotId)) { RoleUI.schedule(true); refreshVisibleSiteTopology(); }
  let collectionChanged = false;
  let skipsChanged = false;
  for (const item of collector?.results ?? []) {
    const skipped = item.status === "Skipped";
    if (!skipped && (!item.ip || !["Collected", "Failed"].includes(item.status))) continue;
    const results = skipped ? state.collectionSkipsById : state.collectionById;
    const current = {ip: skipped ? item.inventoryIp : item.ip, status: item.status, time: item.time, detail:item.detail};
    for (const id of item.assetIds) {
      if (item.snapshotId) {
        const key = id + "|" + item.ip;
        if (!savedSnapshots.has(key) || Date.parse(item.time) >= Date.parse(savedSnapshots.get(key).capturedAt))
          savedSnapshots.set(key,{snapshot:item.snapshotId,capturedAt:item.time});
      }
      const previous = results.get(id);
      if (previous && (Date.parse(previous.time) > Date.parse(item.time) ||
          (previous.time === current.time && previous.status === current.status && previous.ip === current.ip))) continue;
      results.set(id, current);
      if (skipped) skipsChanged = true;
      else collectionChanged = true;
    }
  }
  if (collectionChanged && state.screen === "assets" && !state.draft) renderAssetRows();
  if ((collectionChanged || skipsChanged) && state.screen === "dashboard") refreshCollectionDashboard();
  if (collector?.historyError && state.historyNotice !== collector.id) {
    state.historyNotice = collector.id;
    notify("Some collection results could not be saved to history.", true);
  }
  renderJob();
  renderUpdateWork();
}

function pendingHostKeys(job, panel) {
  const list = job.trust;
  if (!list.length) return "";
  if (state.trustJob !== job.id) {
    state.trustJob = job.id;
    state.trustIndex = 0;
  }
  state.trustIndex = Math.min(state.trustIndex, list.length - 1);
  const index = state.trustIndex;
  const item = list[index];
  const id = item.ip + "/" + item.fingerprint;
  const verified = $("[data-verified]:checked", panel)?.dataset.verified === id;
  const previous = item.previous ? '<p class="danger">Saved fingerprint changed. Verify the new key before replacing it.</p><div class="mono">Saved · ' + esc(item.previous) + '</div>' : "";
  return '<div class="form-stack"><div class="actions"><strong>' + format(list.length) + ' waiting for SSH host key review</strong>' +
    btn("Skip pending", "skip-keys", "small") + '</div><article class="trust"><h3>Verify SSH host key · ' + esc(item.ip + ":" + item.port) + '</h3>' +
    '<p>Compare the fingerprint with a trusted source before continuing.</p>' + previous + '<div class="mono">' + esc(item.algorithm) + ' · ' + esc(item.fingerprint) + '</div>' +
    '<label class="checkline"><input type="checkbox" data-verified="' + esc(id) + '" ' + checked(verified) + '>Fingerprint verified</label>' +
    '<div class="actions">' + btn("Skip device", "reject-key", "small", 'data-ip="' + esc(item.ip) + '"') +
    btn(item.previous ? "Replace saved key and continue" : "Trust and remember", "accept-key", "primary small", 'data-ip="' + esc(item.ip) + '" ' + (verified ? "" : "disabled")) +
    '</div></article>' +
    (list.length > 1 ? '<div class="actions">' + btn("Previous key", "previous-key", "small", index ? "" : "disabled") +
      '<span class="small">' + format(index + 1) + ' / ' + format(list.length) + '</span>' +
      btn("Next key", "next-key", "small", index + 1 < list.length ? "" : "disabled") + '</div>' : "") + '</div>';
}

function renderJob(force = false) {
  const panel = $("#job-result");
  if (!panel || (state.resizeTable && panel.contains(state.resizeTable))) return;
  const kind = state.screen;
  const isPing = kind === "ping";
  const job = state.jobs[kind];
  const running = Boolean(Object.values(state.jobs).some(item => !item.done));
  const scope = scopes[kind];
  const selected = scope?.revision === state.inventory.revision ? scope.ids.length : 0;
  const start = $("#start-job");
  start.disabled = Boolean(state.jobStarting || running || !scopeReady(kind));
  if (!isPing) start.textContent = selected && scope.preview ? "Collect config (" + format(scope.preview.ready) + ")" : "Collect config";
  scopeSummary();
  const signature = job ? [job.id, job.finished, job.done, job.cancelled, ...job.trust.map(item => item.ip + "/" + item.fingerprint)].join("|") : "none";
  if (!force && lastResult === signature) return;
  lastResult = signature;
  if (!job) {
    panel.innerHTML = '<div class="panel-head"><h2>' + (isPing ? "Ping results" : "Collection results") + '</h2></div>' + empty(isPing ? "Start Ping to see measured replies." : "Collected configurations and connection results appear here.");
    return;
  }
  if (state.captureJob !== job.id && !isPing) {
    state.captureJob = job.id;
    state.captureSelection = new Set();
    state.retrySelection = new Set();
  }
  const message = job.done ? job.cancelled ? "Stopped" : "Finished" : job.cancelled ? "Stopping…" : "Running";
  const trust = pendingHostKeys(job, panel);
  const filter = $("[data-table-search]", panel);
  const caret = filter?.selectionStart;
  const focused = filter === document.activeElement;
  const wrap = $(".table-wrap", panel);
  const scroll = [wrap?.scrollTop || 0, wrap?.scrollLeft || 0];
  const viewport = [window.scrollX, window.scrollY];
  const action = job.done
    ? (job.results.length ? '<div class="actions">' + (!isPing && job.results.some(r => r.snapshotId && r.status === "Collected") ? btn("Review inventory updates","insight-collector","small primary") : "") + btn(WorkspaceTheme.icon("download")+"Export report", "export-report", "small") + '</div>'  : "")
    : btn("Cancel job", "stop-job", "danger", job.cancelled ? "disabled" : "");
  panel.innerHTML = '<div class="panel-head"><div><h2>' + (isPing ? "Ping results" : "Collection results") + '</h2><p>' + message + " · " + format(job.finished) + "/" + format(job.total) + ' targets and skipped rows' +
    (!isPing && job.workers ? ' · ' + format(job.workers) + ' parallel sessions' : '') + '</p></div>' + action + '</div>'
    + (job.done ? "" : '<div class="panel-pad form-stack"><progress class="progress" aria-label="Job progress" value="' + job.finished + '" max="' + job.total + '"></progress>' + trust + '</div>')
    + WorkspaceTheme.results(job)
    + (job.results.length ? tableFilters(kind, siteOptions(job.results.map(item => item.site)), "Search results", resultFilters(kind, job.results)) + '<div id="job-actions" class="selection-strip"' + (!isPing && job.done ? "" : " hidden") + '></div><div class="table-wrap compact-wrap" tabindex="0" aria-label="Device results"><table class="data-table"><thead id="job-head"></thead><tbody id="job-body"></tbody></table></div><footer class="table-foot" id="job-foot"></footer>' : "");
  renderJobTable();
  const newWrap = $(".table-wrap", panel);
  if (newWrap) [newWrap.scrollTop, newWrap.scrollLeft] = scroll;
  window.scrollTo(...viewport);
  if (focused) {
    const next = $("[data-table-search]", panel);
    next?.focus({preventScroll: true});
    if (next && caret !== null) next.setSelectionRange(caret, caret);
  }
}

function detailKey(item) {
  return item.code || (item.status === "Collected" ? "Commands captured" : item.detail);
}

function resultFilters(kind, results) {
  const settings = tableSettings[kind];
  const selector = (label, field, choices) => '<label class="page-size">' + label + ' <select aria-label="Filter ' + label.toLowerCase() + '" data-result-filter="' + field + '" data-key="' + kind + '"><option value="">All</option>' +
    [...choices].sort((a,b) => rowCollator.compare(a[1], b[1])).map(([key, name]) => '<option value="' + esc(key) + '"' + (key === settings[field] ? " selected" : "") + '>' + esc(name) + '</option>').join("") + '</select></label>';
  const statuses = new Map(results.map(item => [item.status, item.status]));
  const details = new Map(results.map(item => [detailKey(item), item.status === "Collected" ? "Commands captured" : item.detail.split(". ")[0]]));
  return selector(kind === "ping" ? "Status" : "Result", "result", statuses) + (kind === "collect" ? selector("Details", "detail", details) : "");
}

function jobColumns(key) {
  const fields = [["Device", "Device"], ["IP", "IP Address"], ["Site", "Site"], ["Company", "Company"], ...RoleUI.columns];
  if (key === "collect") fields.push(["KeyExchange", "Key Exchange"]);
  return [...fields, ["Result", "Result"], ["Details", "Details"], ["Time", "Time"]];
}

function renderJobTable() {
  const body = $("#job-body");
  const job = state.jobs[state.screen];
  if (!body || !job) return;
  const key = job.kind;
  const successful = key === "collect" && job.done ? job.results.filter(item => item.status === "Collected") : [];
  const failed = key === "collect" && job.done && job.results.some(item => item.status === "Failed");
  const filter = tableSettings[key];
  const matches = job.results.filter(item => (!filter.result || item.status === filter.result) && (!filter.detail || detailKey(item) === filter.detail));
  const page = pageRows(matchRows(matches, key, item => ({...RoleUI.fields(item), Device:item.label, IP:item.ip, Site:item.site, Company:item.company, KeyExchange:item.algorithms?.kex, Result:item.status, Details:item.detail, Time:item.time})), key);
  const picks = state.captureSelection;
  const selectionColumn = Boolean(successful.length || failed);
  const extra = key === "collect";
  const columns = jobColumns(key);
  $("#job-head").innerHTML = '<tr>' + (selectionColumn ? '<th>Select</th>' : "") + columns.map(([name, label]) => sortHead(key, name, label)).join("") + '</tr>';
  applyColumnWidths(body.closest("table"), key);
  const selectionCell = item => {
    if (!selectionColumn) return "";
    if (item.status === "Failed") return '<td><input type="checkbox" data-retry-select="' + esc(item.key) + '" aria-label="Select failed ' + esc(item.label) + '" ' + checked(state.retrySelection.has(item.key)) + '></td>';
    if (item.status === "Collected") return '<td><input type="checkbox" data-capture-select="' + esc(item.key) + '" aria-label="Select capture ' + esc(item.label) + '" ' + checked(picks.has(item.key)) + '></td>';
    return "<td></td>";
  };
  displayRows(body, page.rows, item => '<tr>' + selectionCell(item) +
    '<td class="cell" title="' + esc(item.label) + '">' + (item.snapshotId ?
      btn(esc(item.label), "config-open", "row-name", 'data-asset="' + esc(item.assetIds[0]) + '" data-snapshot="' + esc(item.snapshotId) + '" title="Analyze this snapshot"') :
      esc(item.label)) + '</td><td class="mono">' + esc(item.ip || "—") + '</td><td>' + esc(item.site || "—") + '</td><td>' + esc(item.company || "—") + '</td>' +
    RoleUI.cells(item) + (extra ? '<td title="' + esc([item.algorithms?.mac, item.algorithms?.hostKey].filter(Boolean).join(' · ')) + '">' + esc(item.algorithms?.kex || "—") + '</td>' : "") + '<td>' + resultBadge(item.status) + '</td><td class="cell" title="' + esc(item.detail) + '">' + esc(item.detail) + '</td><td>' + esc(timeText(item.time)) + '</td></tr>',
    columns.length + selectionColumn, key, page.rows.length ? "" : '<tr><td colspan="' + (columns.length + selectionColumn) + '">' + empty("No matching results.") + '</td></tr>');
  $("#job-foot").innerHTML = pager(key, page, "results");
  const captures = successful.length ? '<div class="selection-actions"><strong>' + picks.size + ' captures selected</strong>' +
    btn("Select all captures", "capture-all", "small") + btn("Clear selection", "capture-clear", "small") +
    btn("Save selected", "save-dialog", "primary small", picks.size ? "" : "disabled") + btn("Save all captures", "save-all", "small") + '</div>' : "";
  const retries = failed ? '<div class="selection-actions"><strong>' + state.retrySelection.size + ' failed selected</strong>' +
    btn("Retry selected", "retry-collect", "primary small", state.retrySelection.size ? "" : "disabled") + '</div>' : "";
  $("#job-actions").innerHTML = captures + retries;
}

function appearance() {
  if (product === "nodeledger") return title("Settings", "Choose how the workspace looks across all pages.") + WorkspaceDisplay.settings() + WorkspaceTheme.settings(mode);
  return title("Appearance", "Preview four name and logo concepts. Choose a color palette and mode independently.")
    + `<div class="grid-two equal"><section class="panel panel-pad form-stack"><h2>Name and logo</h2><div class="concepts">${brandOptions.map((item, i) => `<button type="button" class="concept" data-action="brand" data-index="${i}" aria-pressed="${brand === i}">${mark(item.mark)}<span><strong>${item.name}</strong><p>${item.desc}</p></span></button>`).join("")}</div></section>
    <section class="panel panel-pad form-stack"><h2>Color and mode</h2><div class="concepts">${brandOptions.map(item => `<button type="button" class="concept" data-action="theme" data-theme="${item.theme}" aria-pressed="${theme === item.theme}"><span><strong>${item.palette}</strong><span class="swatch-row" aria-hidden="true"><i class="swatch ${item.theme}"></i><i class="swatch ${item.theme}-bg"></i></span><span class="mono muted">${item.color}</span></span></button>`).join("")}</div><div class="actions" aria-label="Display mode">${btn("Light", "light", mode === "light" ? "primary" : "", `aria-pressed="${mode === "light"}"`)}${btn("Dark", "dark", mode === "dark" ? "primary" : "", `aria-pressed="${mode === "dark"}"`)}</div></section></div>`;
}

function updateWork() {
  return {
    active: Object.values(state.jobs).find(job => !job.done),
    unsaved: state.jobs.collect?.unsavedCaptures ?? [],
  };
}

function renderUpdateWork() {
  const panel = $("#update-work");
  if (!panel) return;
  const {active, unsaved} = updateWork();
  const blocked = Boolean(active || unsaved.length);
  const stopping = Boolean(updater.stoppingJob || active?.cancelled);
  const stop = $('[data-action="update-stop-job"]', panel);
  const save = $('[data-action="update-save-captures"]', panel);
  panel.hidden = !blocked;
  stop.hidden = !active;
  stop.disabled = stopping;
  save.hidden = Boolean(active || !unsaved.length);
  const jobName = active?.kind === "ping" ? "Batch Ping" : "Config Collector";
  const pending = format(unsaved.length) + (unsaved.length === 1 ? " config capture needs saving." : " config captures need saving.");
  const message = active
    ? (stopping ? "Stopping " + jobName + "…" : jobName + " is running.") + (unsaved.length ? " " + pending : "")
    : blocked ? pending : "";
  const status = $("#update-work-status", panel);
  if (status.textContent !== message) status.textContent = message;
  $('[data-action="update-install"]').disabled = Boolean(updater.busy || blocked || !$("#update-build").value);
}

const fileMB = size => (Number(size)/1e6).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+" MB";
function storageDetails(info) {
  const usage=info?.storage;
  if(!usage) return "";
  const rows=[["Application","app"],["Inventory","inventory"],["Config captures","captures"],["History & settings","history"],
    ["WebView2","browser"],["Update files","updates"],["Recovery backups","backups"]];
  const total=rows.reduce((sum,[,key])=>sum+usage[key],0);
  const unused=usage.eligible.reduce((sum,row)=>sum+row.bytes,0);
  return '<section class="panel panel-pad form-stack"><header class="update-heading"><h2>Storage usage</h2>'+
    btn("Refresh","update-storage","small",updater.busy?"disabled":"")+'</header><div class="space-grid">'+
    [["Total",total],...rows.map(([name,key])=>[name,usage[key]])].map(([name,size])=>'<div><small>'+name+'</small><strong>'+fileMB(size)+'</strong></div>').join("")+
    '</div><div class="update-heading"><p>'+usage.eligible.length+' old installers · '+fileMB(unused)+(usage.skipped?' · Some files could not be read.':'')+'</p>'+
    btn("Clear Update Cache","update-clean","",!unused||updater.busy||info.prepared?"disabled":"")+'</div></section>';
}
function chooseCache() {
  const files=updater.info.storage.eligible;
  openModal("Clear Update Cache",'<p>Only selected old installers will be removed. Inventory, saved configs, backups, logs and active builds are kept.</p>'+
    '<label class="checkline section-gap"><input type="checkbox" id="cache-all">Select all old installers</label><hr class="rule">'+
    '<div class="form-stack">'+files.map(f=>'<label class="checkline"><input type="checkbox" data-msi value="'+esc(f.id)+'">v'+esc(f.version)+' · '+fileMB(f.bytes)+' · '+esc(timeText(f.saved))+'</label>').join("")+'</div>',
    btn("Cancel","close","", "autofocus")+btn("Remove selected","clean-selected","danger","disabled"));
  const check=$("#cache-all"), inputs=$$("[data-msi]",modal);
  function sync(){
    const chosen=inputs.filter(c=>c.checked);
    check.checked=chosen.length===inputs.length; check.indeterminate=chosen.length>0&&!check.checked;
    const remove=$('[data-action="clean-selected"]',modal);remove.disabled=!chosen.length;
    remove.textContent="Remove "+chosen.length+" · "+fileMB(files.reduce((n,f,i)=>n+(inputs[i].checked?f.bytes:0),0));
  }
  check.onchange=()=>{inputs.forEach(c=>c.checked=check.checked);sync();};
  inputs.forEach(c=>c.onchange=sync);
}
function updates() {
  const info = updater.info;
  const catalog = info?.catalog ?? [];
  const selected = catalog.find(item => item.version === updater.version);
  const result = info?.result;
  const saved = info?.rollback;
  const retention = '<section class="panel panel-pad form-stack"><h2>Automatic cache cleanup</h2>' +
    '<p>After a verified upgrade, keep one previous installer for recovery and remove completed installer and helper copies. Inventory, captures, backups and logs stay on disk.</p>' +
    '<p>Preparing a GitHub upgrade may download the current installer again to keep recovery available.</p>' +
    (saved ? '<div class="update-heading"><span>Kept v'+esc(saved.version)+' · '+fileMB(saved.bytes)+' · Freed '+fileMB(saved.removed)+
        (saved.skipped?' · Busy files will be retried.':'')+'</span>'+btn('Use cached build','update-rollback','small',updater.busy||info.prepared?'disabled':'')+'</div>'
      : '<p>No verified previous installer available. Cleanup waits for a recovery copy.</p>') +
    (info?.maintenanceNotice ? '<p role="status">'+esc(info.maintenanceNotice)+'</p>' : '') + '</section>';
  const disabled = updater.busy ? "disabled" : "";
  const progress = {storage:"Measuring file sizes…", clean:"Removing selected installers…", info: "Reading update details…", pick: "Choose a release catalog…", check: "Checking release catalog…", github: "Checking GitHub Releases…", rollback: "Selecting cached installer…", stage: "Downloading and verifying the Windows installer…", apply: "Backing up inventory and preparing installation…"};
  const label = selected?.action === "Recover" ? "Recover selected build" : selected?.action === "Reinstall" ? "Reinstall selected build" : "Install selected build";
  return title("Updates &amp; Recovery", "Manage application versions")
    + '<div class="updates-stack"><section class="panel panel-pad form-stack"><header class="update-heading"><div><p>Current Version</p><h2>' + (info ? "v" + esc(info.running) : "—") + '</h2>' + (info?.installed && info.installed !== info.running ? '<p>Installed v' + esc(info.installed) + '</p>' : '') + '</div>' + (info ? badge("Running", "good") : "") + '</header><hr class="rule">'
    + '<div class="update-heading"><div><h2>Check for new versions</h2><p>Check public AssetStucked releases on GitHub. No sign-in required.</p></div>' + btn("Check for Updates", "update-github", selected ? "" : "primary", disabled) + '</div>'
    + '<label class="field">Choose build<select id="update-build" ' + (disabled || (!catalog.length ? "disabled" : "")) + '><option value="">Choose a build</option>' + catalog.map(item => '<option value="' + esc(item.version) + '"' + (item === selected ? " selected" : "") + '>v' + esc(item.version) + ' · ' + esc(item.action) + ' · ' + fileMB(item.bytes) + '</option>').join("") + '</select></label>'
    + '<div class="update-note"><h3>Release Notes</h3><p>' + esc(selected?.notes || "Check for updates to load releases.") + '</p></div>'
    + '<label class="checkline"><input id="update-unsigned" type="checkbox" ' + checked(updater.unsigned) + ' ' + disabled + '>Allow hash-verified unsigned installers from this project</label>'
    + '<div class="update-work" id="update-work" hidden><p role="status" id="update-work-status"></p><div class="actions">'
    + btn("Force stop job", "update-stop-job", "danger") + btn("Save completed configs…", "update-save-captures") + '</div></div>'
    + '<div class="actions">' + btn(label, "update-install", "primary", !selected || disabled ? "disabled" : "") + '</div>'
    + (updater.busy ? '<p role="status">' + progress[updater.busy] + '</p>' + (["check", "github", "stage"].includes(updater.busy) ? btn("Cancel preparation", "update-cancel", "small", updater.cancelRequested ? "disabled" : "") : '') : '')
    + (updater.error ? '<p class="danger" role="alert">' + esc(updater.error) + '</p>' : '')
    + (result ? '<p>' + badge(result.status, result.status === "Installed" ? "good" : "warn") + ' v' + esc(result.version) + ' · ' + esc(result.details) + '</p>' : '')
    + (selected && info?.github ? '<div class="actions">' + btn("Open selected release ↗", "update-open", "small", disabled) + '</div>' : '')
    + '<p class="small muted">' + (updater.checkedAt ? "Last checked " + esc(timeText(updater.checkedAt)) : "Not checked yet") + '</p>'
    + '</section>' + storageDetails(info) + '<section class="panel panel-pad form-stack"><div class="update-heading"><div><h2>Version Recovery</h2><p>' + (info?.backupCount ? format(info.backupCount) + " inventory backup(s) · Latest " + esc(timeText(info.latestBackup)) : "No inventory backups yet.") + '</p></div>' + btn("Recovery details", "update-recovery", "", disabled) + '</div><p>Select an older build above to recover. Checks and installation run on demand.</p></section>'
    + retention
    + '<section class="panel panel-pad form-stack"><h2>Version History</h2>' + (catalog.length ? catalog.map(item => '<details><summary>v' + esc(item.version) + ' · ' + fileMB(item.bytes) + '</summary><p class="release-text">' + esc(item.notes || "Release notes are unavailable.") + '</p></details>').join("") : '<p>' + (info ? "v" + esc(info.running) + " · Current version. " : "") + 'Check GitHub to load version history.</p>') + '</section>'
    + '<details class="panel panel-pad"' + (updater.advanced ? " open" : "") + ' id="update-advanced"><summary>Advanced update options</summary><form id="update-check-form" class="form-stack section-gap"><label class="field">Release catalog<input name="source" id="update-source" maxlength="2048" value="' + esc(updater.source ?? info?.source ?? "") + '" placeholder="Local JSON file or HTTPS URL" ' + disabled + ' required></label><div class="actions">' + btn("Choose catalog…", "update-pick", "", disabled) + '<button class="btn" type="submit" ' + disabled + '>Check catalog</button>' + '</div></form></details></div>';
}

function nativeUpdate(action, fields = {}) {
  const channel = window.chrome?.webview;
  if (!channel) throw new Error("Open the Windows app to manage updates.");
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const receive = event => {
      if (event.data?.type !== "update" || event.data.id !== id) return;
      channel.removeEventListener("message", receive);
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data);
    };
    channel.addEventListener("message", receive);
    channel.postMessage({type: `update-${action}`, id, ...fields});
  });
}

async function updateAction(action, fields = {}) {
  if (updater.busy) return null;
  updater.advanced = $("#update-advanced")?.open ?? updater.advanced;
  updater.busy = action;
  updater.error = "";
  updater.cancelRequested = false;
  const checking = ["check", "github", "rollback"].includes(action);
  if (checking && updater.info) updater.info = {...updater.info, github: null, catalog: [], prepared: null};
  if (action === "stage" && updater.info) updater.info = {...updater.info, prepared: null};
  if (state.screen === "updates") {
    replaceScrolled(view, updates(), "screen:updates");
    renderUpdateWork();
  }
  let reply = null;
  try {
    reply = await nativeUpdate(action, fields);
    if (reply.snapshot) updater.info = reply.snapshot;
    if (reply.chosen) updater.source = reply.chosen;
    if (checking) {
      if (action !== "rollback") updater.checkedAt = new Date().toISOString();
      const list = updater.info?.catalog ?? [];
      updater.version = list.find(item => item.action === "Update")?.version ?? list[0]?.version ?? "";
    }
  } catch (error) { updater.error = error.message; }
  finally {
    if (!reply?.closing) {
      updater.busy = "";
      if (state.screen === "updates") {
        replaceScrolled(view, updates(), "screen:updates");
        renderUpdateWork();
        if (action === "pick") $("#update-source")?.focus();
      }
    }
  }
  return reply;
}

async function prepareUpdate() {
  if (!updater.version) return;
  const {active, unsaved} = updateWork();
  if (active || unsaved.length) {
    renderUpdateWork();
    return;
  }
  if (state.draft) throw new Error("Save or cancel your inventory changes before installing an update.");
  const version = updater.version;
  const operation = updater.info.catalog.find(item => item.version === version)?.action || "Install";
  const reply = await updateAction("stage", {version});
  const staged = reply?.snapshot?.prepared;
  if (!staged || state.screen !== "updates") return;
  const needsAck = !staged.signed && !updater.unsigned;
  openModal(operation + " v" + esc(version), '<form id="update-apply-form" class="form-stack"><p>The installer was verified. The app will back up inventory and close before Windows Installer starts.</p>' +
    (operation === "Recover" ? '<p>If the older build cannot read this inventory, recovery will stop before installation.</p>' : '') +
    (needsAck ? '<label class="checkline"><input type="checkbox" name="unsigned" required>I acknowledge this hash-verified installer is unsigned.</label>' : '') +
    '</form>', btn("Cancel", "close", "", "autofocus") + '<button type="submit" form="update-apply-form" class="btn primary">' + operation + '</button>');
}

function showRecovery() {
  const info = updater.info;
  openModal("Version Recovery", '<div class="form-stack"><p>Choose an older build and select Recover. An inventory backup is made before installation starts.</p><p>If that build cannot read the current inventory format, recovery stops before installation. Export the inventory and keep a compatible backup before going back.</p>' +
    (info?.backupCount ? '<p>' + format(info.backupCount) + ' backup(s) · Latest ' + esc(timeText(info.latestBackup)) + '</p><p class="break-anywhere">' + esc(info.backups) + '</p>' : '<p>No inventory backups have been created.</p>') + '</div>', btn("Done", "close"));
}

function saveDialog(scope) {
  const job = state.jobs.collect;
  if (!job?.done) return;
  const heading = {all: "Save all captures", unsaved: "Save completed configs", selected: "Save selected captures"}[scope];
  const keys = scope === "all" ? null : scope === "unsaved" ? job.unsavedCaptures : [...state.captureSelection];
  openCaptureExport(heading, "save", {id: job.id, keys});
}

function openCaptureExport(heading, endpoint, args) {
  state.captureExportRequest = {endpoint, args};
  openModal(heading, `<form id="save-form" class="form-stack"><label class="field">Output folder<input name="folder" required value="${esc(state.folder)}"></label><div class="form-actions">${btn("Browse folders…", "browse")}</div><label class="field">File format<select name="extension"><option value="txt">TXT · command text</option><option value="json" ${state.extension === "json" ? "selected" : ""}>JSON · metadata and commands</option></select></label><p class="mono">&lt;IP&gt;_&lt;Hostname&gt;_&lt;YYYY-MM-DD_HHMMSS&gt;.${state.extension}</p><p>Choose a folder appropriate for device configurations, which can contain sensitive data.</p></form>`, `<button type="submit" class="btn primary" form="save-form">Save files</button>`);
}

function retryDialog() {
  const job = state.jobs.collect;
  if (!job?.done || !state.retrySelection.size) return;
  if (updateWork().active) throw new Error("Finish or stop the running job before retrying.");
  state.retryRequest = {id:job.id, keys:[...state.retrySelection]};
  const telnet = job.connection.protocol === "Telnet";
  openModal("Retry failed collection", '<form id="retry-collect-form" class="form-stack" autocomplete="off"><p>' +
    format(state.retryRequest.keys.length) + ' failed devices selected</p><div class="form-grid">' +
    '<label class="field">Transport<select name="protocol"><option value="Ssh">SSH</option><option value="Telnet"' +
    (telnet ? ' selected' : '') + '>Telnet</option></select></label>' +
    '<label class="field">Port<input name="port" type="number" min="1" max="65535" value="' + job.connection.port + '" required></label>' +
    collectionCredentials() + '<div data-ssh-tools' + (telnet ? ' hidden' : '') + '>' + sshAuthenticationField() + '</div>' +
    '<label class="checkline span" data-telnet-warning' + (telnet ? '' : ' hidden') +
    '><input type="checkbox" name="cleartext"' + (telnet ? ' required' : '') +
    '>I understand Telnet sends credentials and output in plaintext.</label></div></form>',
    btn("Cancel", "close") + '<button type="submit" class="btn primary" form="retry-collect-form">Retry collection</button>');
}

function showCapture(file, folder) {
  const channel = window.chrome.webview;
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const receive = event => {
      if (event.data?.type !== "show-capture" || event.data?.id !== id) return;
      channel.removeEventListener("message", receive);
      if (event.data.error) reject(new Error(event.data.error));
      else resolve();
    };
    channel.addEventListener("message", receive);
    channel.postMessage({type: "show-capture", id, folder, file});
  });
}

async function browseFolder(folder) {
  const channel = window.chrome?.webview;
  if (!channel) return api("folder", {folder});
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    const receive = event => {
      if (event.data?.type !== "folder" || event.data?.id !== id) return;
      channel.removeEventListener("message", receive);
      resolve({folder: event.data.folder || ""});
    };
    channel.addEventListener("message", receive);
    channel.postMessage({type: "browse", id, folder});
  });
}

async function inventoryMutation(action, body) {
  updateInventory(await api(action, {revision: state.inventory.revision, ...body}));
  if (modal.open) modal.close();
  go(state.screen, false);
}

async function download(filled, ids) {
  const blob = await api("templates", {filled, ids}, true);
  const name = brandOptions[brand]?.name.replace(/\s+/g, "-") || "AssetStucked";
  saveDownload(blob, `${name}-${ids ? "selected" : filled ? "inventory" : "template"}.xlsx`);
}

function saveDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function reportError(error) {
  if (modal.open) {
    const line = $(".modal-error", modal);
    line.textContent = error.message;
    line.hidden = false;
  } else notify(error.message, true);
}

function captureMode(value) {
  mode = value;
  localStorage.setItem(`${product}-mode`, mode);
  applyAppearance();
  if (state.screen === "appearance") go("appearance", false);
}

function selectKeys(set, keys, checked) {
  for (const key of keys) {
    if (checked) set.add(key);
    else set.delete(key);
  }
}

async function doAction(action, button) {
  if (action.startsWith("role-")) return RoleUI.action(action,button);
  if (action.startsWith("insight-")) return InsightUI.act(action.slice(8),button);
  if (action === "open-collector") return openCollectorForAsset(button.dataset.asset);
  if (action === "dashboard-filter") return selectDashboardResults(button.dataset.company, button.dataset.status);
  if (action.startsWith("profile-")) return profileAction(action, button);
  if (action.startsWith("history-")) return historyAction(action, button);
  if (action.startsWith("config-")) return handleConfigAction(action, button);
  if (action === "update-storage") return updateAction("storage");
  if (action === "update-clean") return chooseCache();
  if (action === "clean-selected") {
    const jobs=$$("[data-msi]:checked",modal).map(input=>input.value);
    if (!jobs.length) return;
    modal.close();
    const result=(await updateAction("clean",{jobs}))?.snapshot?.storage;
    if(result)notify("Removed "+result.deleted+" of "+jobs.length+" installers · "+fileMB(result.removed),result.deleted!==jobs.length);
    return;
  }
  if (action === "update-rollback") {
    const reply = await updateAction("rollback");
    if (reply?.snapshot) $("#update-build")?.scrollIntoView({block:"center"});
    return;
  }
  if (action === "update-github") return updateAction("github");
  if (action === "update-pick") return updateAction("pick");
  if (action === "update-install") return prepareUpdate();
  if (action === "update-stop-job") {
    const {active} = updateWork();
    if (!active || active.cancelled || updater.stoppingJob) return;
    updater.stoppingJob = true;
    renderUpdateWork();
    try {
      const job = await api("stop", {id: active.id, wait: true});
      updateJobs({...state.jobs, [job.kind]: job});
      if (!job.done) poll();
    } finally {
      updater.stoppingJob = false;
      renderUpdateWork();
    }
    return;
  }
  if (action === "update-save-captures") return saveDialog("unsaved");
  if (action === "retry-collect") return retryDialog();
  if (action === "show-capture") {
    const record = state.captureExport;
    return showCapture(record.records[Number(button.dataset.index)].file, record.folder);
  }
  if (action === "update-recovery") return showRecovery();
  if (action === "update-open") return nativeUpdate("open-release", {version: updater.version});
  if (action === "update-cancel") {
    updater.cancelRequested = true;
    return nativeUpdate("cancel");
  }
  if (action === "export-list" || action === "export-template") return download(action === "export-list");
  if (action === "export-selected") return download(true, [...state.selected]);
  if (action === "go-ping" || action === "go-collect") {
    const kind = action.slice(3);
    if(RoleUI.filtered("assets") && state.inventory.assets.some(a=>state.selected.has(a.id) && !RoleUI.matches("assets",a)))
      throw new Error("Some selected assets are outside the role filter. Select only matching or clear the filter.");
    scopes[kind] = kind === "collect" ? {ids:[...state.selected], revision:state.inventory.revision, context:selectionContext("assets",[...state.selected])} : null;
    go(kind);
    if (kind === "ping" || !state.selected.size) return reviewScope(kind);
    $("input[name=username]")?.focus();
    return;
  }
  if (action === "table-page") {
    const key = button.dataset.tableKey;
    tableSettings[key].page = Number(button.dataset.page);
    redrawTable(key);
    $('[data-table-key="' + key + '"][data-page="' + button.dataset.page + '"]')?.focus({preventScroll: true});
    return;
  }
  if (action === "company-filter") {
    state.company = state.company === button.dataset.company ? "" : button.dataset.company;
    tableSettings.assets.page = 0;
    $$("[data-company]").forEach(card => card.setAttribute("aria-pressed", String(card.dataset.company === state.company)));
    return redrawTable("assets");
  }
  if (action === "delete-one") return confirmAssetRemoval(new Set([button.dataset.id]), false);
  if (action === "restore-selected" || action === "purge-selected") return reviewDeleted(action.split("-")[0]);
  if (action === "deleted-clear") {
    state.deletedSelected.clear();
    return renderDeleted();
  }
  if (action === "commit-archive") {
    const {action: operation, ids, revision} = state.pendingArchive;
    await inventoryMutation(operation, {ids, revision});
    return notify(format(ids.length) + (operation === "restore" ? " restored." : " permanently deleted."));
  }
  if (action === "select-all-assets") {
    if (RoleUI.filtered("assets")) state.selected.clear();
    selectKeys(state.selected, filteredAssets().map(asset => asset.id), true);
    return renderAssetRows();
  }
  if (action === "columns-config") return tableConfiguration();
  if (action === "columns-fit" || action === "columns-compact") return sizeColumns(action === "columns-fit");
  if (action === "columns-apply") {
    if (!state.columnDraft.length) throw new Error("Select at least one visible column.");
    savePreference("table-columns", state.columnDraft);
    return closeColumnSettings();
  }
  if (action === "columns-reset") {
    state.columnDraft = [...state.inventory.columns];
    return renderColumnSettings();
  }
  if (action.startsWith("columns-")) {
    const isAdd = action === "columns-add";
    const control = $(isAdd ? "#available-columns" : "#selected-columns");
    const keys = new Set([...control.selectedOptions].map(option => option.value));
    const next = state.columnDraft;
    if (isAdd) next.push(...keys);
    else if (action === "columns-remove") state.columnDraft = next.filter(key => !keys.has(key));
    else if (action === "columns-up") {
      for (let i = 1; i < next.length; i++) {
        if (keys.has(next[i]) && !keys.has(next[i-1])) [next[i-1], next[i]] = [next[i], next[i-1]];
      }
    } else if (action === "columns-down") {
      for (let i = next.length - 2; i >= 0; i--) {
        if (keys.has(next[i]) && !keys.has(next[i+1])) [next[i+1], next[i]] = [next[i], next[i+1]];
      }
    }
    renderColumnSettings();
    for (const option of $("#selected-columns").options) option.selected = keys.has(option.value);
    return;
  }
  if (action === "review-scope") return reviewScope();
  if (action === "import-ssh-keys") return $("#ssh-key-files").click();
  if (action === "export-report") {
    const job = state.jobs[state.screen];
    if (!job?.done) return;
    const type = job.kind === "ping" ? "ping" : "collection";
    return saveDownload(await api("report", {id: job.id}, true), brandOptions[initialBrand].name + "-" + type + "-report.xlsx");
  }
  if (action === "scope-replies") {
    state.scopeDraft.ids = new Set(replyTargets(scopeRows()).map(asset => asset.id));
    return renderScope();
  }
  if (action === "scope-all" || action === "scope-clear") {
    if (action === "scope-all") {
      if (RoleUI.filtered("scope")) state.scopeDraft.ids.clear();
      selectKeys(state.scopeDraft.ids, scopeRows().map(asset => asset.id), true);
    }
    else state.scopeDraft.ids.clear();
    return renderScope();
  }
  if (action === "submit-scope") {
    const draft = state.scopeDraft;
    const kind = state.screen;
    const scope = {ids: [...draft.ids], revision: draft.revision, context:selectionContext("scope",[...draft.ids])};
    scopes[kind] = scope;
    modal.close();
    return renderJob();
  }
  if (action === "clear-selection") {
    state.selected.clear();
    return renderAssetRows();
  }
  if (action.startsWith("backup-")) return backupImport.action(action.slice(7), button);
  if (action === "close") return state.columnDraft ? closeColumnSettings() : modal.close();
  if (action === "delete-selected") return confirmAssetRemoval(state.selected, true);
  if (action === "edit") return editAsset(state.inventory.assets.find(asset => asset.id === button.dataset.id));
  if (action === "toggle-inventory-options") {
    state.inventoryOptionsOpen = !state.inventoryOptionsOpen;
    button.setAttribute("aria-expanded", String(state.inventoryOptionsOpen));
    $("#inventory-options").toggleAttribute("data-expanded", state.inventoryOptionsOpen);
    return;
  }
  if (action === "add-row") {
    state.draft = Object.create(null);
    renderAssetRowTools();
    $("[data-new-field='Hostname']")?.focus();
    return;
  }
  if (action === "save-row") return saveDraft();
  if (action === "cancel-row" && !state.savingDraft) {
    state.draft = null;
    renderAssetRowTools();
    $("[data-action='add-row']")?.focus();
    return;
  }
  if (action === "duplicates") return duplicateDialog();
  if (action.startsWith("dupe-")) return duplicateAction(action, button);
  if (action === "remove") {
    const pending = state.pendingRemoval;
    if (!pending) return;
    await inventoryMutation("delete", pending);
    state.pendingRemoval = null;
    return notify(`Moved ${format(pending.ids.length)} ${pending.ids.length === 1 ? "asset" : "assets"} to Change History.`);
  }
  if (action === "show-import") return importDialog();
  if (action === "import-prev" || action === "import-next") {
    state.importPage += action === "import-next" ? 1 : -1;
    return renderImport();
  }
  if (action === "import-apply") {
    const count = state.importPreview.rows.length - state.importExcluded.size;
    await inventoryMutation("import", {token: state.importPreview.token, excluded: [...state.importExcluded]});
    state.importPreview = null;
    notify(`Imported ${format(count)} asset row(s).`);
    return go("assets");
  }
  if (action === "stop-job") {
    const job = await api("stop", {id: state.jobs[state.screen].id});
    return updateJobs({...state.jobs, [job.kind]: job});
  }

  if (action === "previous-key" || action === "next-key") {
    state.trustIndex += action === "next-key" ? 1 : -1;
    return renderJob(true);
  }
  if (action === "skip-keys") {
    const value = await api("trust-skip", {id:state.jobs.collect.id});
    return updateJobs({...state.jobs, collect:value});
  }
  if (action === "accept-key" || action === "reject-key") {
    const job = state.jobs.collect;
    const key = job.trust.find(item => item.ip === button.dataset.ip);
    if (!key) throw new Error("This SSH verification request has expired.");
    const value = await api("trust", {id: job.id, ip: key.ip, fingerprint: key.fingerprint, accept: action === "accept-key"});
    return updateJobs({...state.jobs, collect: value});
  }
  if (action === "save-dialog" || action === "save-all") return saveDialog(action === "save-all" ? "all" : "selected");
  if (action === "capture-all" || action === "capture-clear") {
    state.captureSelection = action === "capture-all" ? new Set(state.jobs.collect.results.filter(item => item.status === "Collected").map(item => item.key)) : new Set();
    return renderJobTable();
  }
  if (action === "browse") {
    const control = $('#save-form [name="folder"]');
    const data = await browseFolder(control.value);
    if (data.folder) control.value = data.folder;
  }
  if (action === "brand") {
    brand = Number(button.dataset.index);
    localStorage.setItem(`${product}-brand`, brand);
    applyAppearance();
    go("appearance", false);
  }
  if (action === "theme") {
    theme = button.dataset.theme;
    localStorage.setItem(`${product}-theme`, theme);
    applyAppearance();
    go("appearance", false);
  }
  if (action === "light" || action === "dark") captureMode(action);
}

document.addEventListener("click", async event => {
  const target = event.target.closest("button");
  if (!target) return;
  if (target.id === "mode") return captureMode(mode === "dark" ? "light" : "dark");
  if (target.dataset.go) return go(target.dataset.go);
  if (target.dataset.sortTable) {
    const key = target.dataset.sortTable;
    const column = target.dataset.column;
    const settings = tableSettings[key];
    settings.descending = settings.sort === column && !settings.descending;
    settings.sort = column;
    settings.page = 0;
    redrawTable(key);
    const root = key === "scope" ? modal : view;
    $$("[data-sort-table]", root).find(node => node.dataset.sortTable === key && node.dataset.column === column)?.focus({preventScroll: true});
    return;
  }
  if (!target.dataset.action) return;
  target.disabled = true;
  try { await doAction(target.dataset.action, target); }
  catch (error) { reportError(error); }
  finally {
    if (target.isConnected) target.disabled = false;
    if (target.dataset.action === "update-stop-job") renderUpdateWork();
  }
});

document.addEventListener("input", event => {
  const key = event.target.dataset.tableSearch;
  if (!key) return;
  tableSettings[key].query = event.target.value;
  tableSettings[key].page = 0;
  redrawTable(key);
});

view.addEventListener("input", event => {
  if (event.target.id === "update-source") updater.source = event.target.value;
  if (event.target.dataset.newField !== undefined && state.draft) {
    state.draft[event.target.dataset.newField] = event.target.value;
    if (!toast.hidden && toast.classList.contains("error")) toast.hidden = true;
    return;
  }
  if (event.target.id !== "asset-search") return;
  state.filter = event.target.value;
  tableSettings.assets.page = 0;
  redrawTable("assets");
});

view.addEventListener("keydown", event => {
  if (event.target.dataset.newField === undefined || event.isComposing) return;
  if (event.key === "Enter") {
    event.preventDefault();
    saveDraft().catch(reportError);
  }
  if (event.key === "Escape") {
    event.preventDefault();
    $("[data-action='cancel-row']")?.click();
  }
});

document.addEventListener("change", async event => {
  const control = event.target;
  if (control.dataset.roleKey) return RoleUI.change(control);
  if (control.id === "ssh-key-files" && control.files.length) {
    const files = [...control.files];
    control.value = "";
    if (files.length > 1000 || files.some(file => file.size > 16384)) return notify("Choose up to 1,000 .pub files, 16 KiB each.", true);
    const totals = {added:0, alreadyTrusted:0, conflicts:[], invalid:[]};
    try {
      for (let i = 0; i < files.length; i += 100) {
        const batch = await Promise.all(files.slice(i, i + 100).map(async file => ({name:file.name, content:await file.text()})));
        const result = await api("trust-import", {files:batch});
        totals.added += result.added;
        totals.alreadyTrusted += result.alreadyTrusted;
        totals.conflicts.push(...result.conflicts);
        totals.invalid.push(...result.invalid);
      }
      const list = (keys, label) => keys.length ? '<h3>' + esc(label) + '</h3><ul>' + keys.map(key => '<li>' + esc(key) + '</li>').join("") + '</ul>' : "";
      openModal("Imported SSH host keys", '<div class="form-stack"><p>' + format(totals.added) + ' added · ' + format(totals.alreadyTrusted) + ' already trusted</p>' +
        list(totals.conflicts, "Conflicting saved keys") + list(totals.invalid, "Unrecognized public key files") + '</div>', btn("Done", "close", "primary"));
    } catch (error) {
      notify(error.message, true);
    }
    return;
  }
  if (control.name === "sessions") { savePreference("collection-sessions", Number(control.value)); return scopeSummary(); }
  if (control.id === "update-build") {
    updater.version = control.value;
    replaceScrolled(view, updates(), "screen:updates");
    renderUpdateWork();
    $("#update-build").focus();
    return;
  }
  if (control.id === "update-unsigned") updater.unsigned = control.checked;
  if (control.dataset.resultFilter) {
    const settings = tableSettings[control.dataset.key];
    settings[control.dataset.resultFilter] = control.value;
    settings.page = 0;
    return redrawTable(control.dataset.key);
  }
  const tableKey = control.dataset.pageSize || control.dataset.tableSite || control.dataset.searchColumn;
  if (tableKey) {
    const settings = tableSettings[tableKey];
    if (control.dataset.pageSize) settings.size = Number(control.value);
    else if (control.dataset.searchColumn) settings.searchColumn = control.value;
    else settings.site = control.value;
    settings.page = 0;
    redrawTable(tableKey);
    if (control.dataset.pageSize) $('[data-page-size="' + tableKey + '"]')?.focus({preventScroll: true});
    return;
  }
  if (control.dataset.deletedSelect || control.id === "deleted-select-page") {
    selectKeys(state.deletedSelected, control.dataset.deletedSelect ? [control.dataset.deletedSelect] : state.deletedPageRows.map(item => item.id), control.checked);
    renderDeleted();
    if (control.id) $("#deleted-select-page")?.focus({preventScroll: true});
    else $('[data-deleted-select="' + control.dataset.deletedSelect + '"]')?.focus({preventScroll: true});
    return;
  }
  if (control.dataset.scopeSelect || control.id === "scope-select-page") {
    selectKeys(state.scopeDraft.ids, control.dataset.scopeSelect ? [control.dataset.scopeSelect] : state.scopePage.map(item => item.id), control.checked);
    renderScope();
    if (control.id) $("#scope-select-page")?.focus({preventScroll: true});
    else $('[data-scope-select="' + control.dataset.scopeSelect + '"]')?.focus({preventScroll: true});
    return;
  }
  if (control.dataset.captureSelect) {
    selectKeys(state.captureSelection, [control.dataset.captureSelect], control.checked);
    renderJobTable();
    $('[data-capture-select="' + control.dataset.captureSelect + '"]')?.focus({preventScroll: true});
    return;
  }
  if (control.dataset.retrySelect) {
    selectKeys(state.retrySelection, [control.dataset.retrySelect], control.checked);
    renderJobTable();
    $('[data-retry-select="' + control.dataset.retrySelect + '"]')?.focus({preventScroll: true});
    return;
  }
  if (control.id === "site-filter" || control.id === "status-filter") {
    if (control.id === "site-filter") state.site = control.value;
    else state.modeFilter = control.value;
    tableSettings.assets.page = 0;
    return redrawTable("assets");
  }
  if (control.dataset.select || control.id === "select-page") {
    const keys = control.dataset.select ? [control.dataset.select] : pageRows(filteredAssets(), "assets").rows.map(item => item.id);
    for (const key of keys) {
      if (control.checked) state.selected.add(key);
      else state.selected.delete(key);
    }
    return renderAssetRows();
  }
  if (control.closest("#dupe-panel")) return duplicateChange(control);
  if (control.dataset.import) {
    if (control.checked) state.importExcluded.delete(control.dataset.import);
    else state.importExcluded.add(control.dataset.import);
    return updateImportCount();
  }
  if (control.dataset.verified) {
    $("[data-action=accept-key]", control.closest(".trust")).disabled = !control.checked;
  }
  if (control.name === "protocol") {
    const form = control.form;
    const telnet = control.value === "Telnet";
    form.elements.port.value = telnet ? 23 : 22;
    form.elements.cleartext.required = telnet;
    form.elements.cleartext.closest("label").hidden = !telnet;
    const sshTools = $("[data-ssh-tools]", form);
    if (sshTools) sshTools.hidden = telnet;
  }
  if (control.name === "extension") {
    state.extension = control.value;
    $("#save-form .mono").textContent = `<IP>_<Hostname>_<YYYY-MM-DD_HHMMSS>.${state.extension}`;
  }
  if (control.id === "import-file" && control.files[0]) {
    const file = control.files[0];
    control.disabled = true;
    $("#import-apply").disabled = true;
    $("#import-content").textContent = "Reading workbook…";
    $(".modal-error", modal).hidden = true;
    try {
      if (file.size > 5 * 1024**2) throw new Error("Choose a workbook up to 5 MiB.");
      const encoded = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const result = await api("preview", {file: file.name, data: encoded});
      if (control.isConnected && modal.open) {
        state.importPreview = result;
        state.importPage = 0;
        state.importExcluded.clear();
        renderImport();
      }
    } catch (error) {
      if (control.isConnected && modal.open) {
        $("#import-content").textContent = "";
        reportError(error);
      }
    } finally { control.disabled = false; }
  }
});

document.addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.target;
  const button = event.submitter;
  if (button) button.disabled = true;
  const values = new FormData(form);
  try {
    if (form.id === "inventory-review-form") return previewInventoryReview(form);
    if (form.id === "update-check-form") return await updateAction("check", {source: values.get("source")});
    if (form.id === "update-apply-form") {
      modal.close();
      return await updateAction("apply", {version: updater.info.prepared.version, unsigned: Boolean(updater.unsigned || values.has("unsigned"))});
    }
    if (form.id === "asset-form") {
      const fields = Object.fromEntries(state.editFields.map((col, i) => [col.key, values.get(`f${i}`)]));
      await inventoryMutation("asset", {id: form.dataset.id, values: fields});
      notify("Asset saved.");
    }
    if (form.id === "job-form" || form.id === "retry-collect-form") {
      if (state.jobStarting) return;
      const retry = form.id === "retry-collect-form";
      const kind = retry ? "collect" : state.screen;
      const data = Object.fromEntries(values);
      if (retry) {
        Object.assign(data, state.retryRequest);
      } else {
        const scope = scopes[kind];
        if (!scopeReady(kind)) throw new Error("Review the targets first.");
        data.ids = scope.ids;
        data.revision = scope.revision;
      }
      data.authorized = kind === "collect" || values.has("authorized");
      if (kind === "ping") {
        data.count = Number(data.count);
      } else {
        data.sessions = Number(data.sessions);
        data.port = Number(data.port);
        data.cleartext = values.has("cleartext");
        data.sshCompatibility = retry ? loadPreference("ssh-compatibility", true) : values.has("sshCompatibility");
        data.kex = retry ? currentKex() : values.getAll("kex");
        if (data.protocol === "Ssh" && !data.kex.length) throw new Error("Select at least one key exchange algorithm.");
        if (data.protocol === "Telnet") delete data.kex;
      }
      state.jobStarting = true;
      renderJob();
      try {
        if (!retry && kind === "collect") flushCommandDraft();
        const job = await api(retry ? "collect-retry" : kind, data);
        if (job.collectorPreferences) {
          Object.assign(collectorProfile, job.collectorPreferences);
          delete job.collectorPreferences;
          renderCommandHistory();
        }
        if (form.elements.password) form.elements.password.value = "";
        if (form.elements.backupPassword) form.elements.backupPassword.value = "";
        if (form.elements.authorized) form.elements.authorized.checked = false;
        if (retry) modal.close();
        if (!retry && data.protocol === "Ssh") {
          savePreference("ssh-kex", data.kex);
          savePreference("ssh-compatibility", data.sshCompatibility);
        }
        updateJobs({...state.jobs, [kind]: job});
        poll();
      } finally {
        state.jobStarting = false;
        renderJob();
      }
    }
    if (form.id === "save-form") {
      state.folder = values.get("folder");
      state.extension = values.get("extension");
      const {endpoint, args} = state.captureExportRequest;
      const saved = await api(endpoint, {...args, folder: state.folder, extension: state.extension});
      if (saved.job) updateJobs({...state.jobs, collect: saved.job});
      state.captureExport = saved;
      const records = saved.records.map((record, index) => {
        const reveal = record.file && window.chrome?.webview
          ? btn('<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
            "show-capture", "icon-btn", 'data-index="' + index + '" title="Show in folder" aria-label="Show in folder ' + esc(record.file) + '"') : "";
        return '<li class="capture-export-row' + (record.error ? ' danger' : '') + '"><span>' + esc(record.file || record.error) + '</span>' + reveal + '</li>';
      }).join("");
      openModal("Capture export", '<div class="form-stack"><p class="break-anywhere">' + esc(saved.folder) +
        '</p><ul class="capture-export-list">' + records + '</ul></div>', btn("Done", "close", "primary"));
    }
  } catch (error) { reportError(error); }
  finally {
    if (button?.isConnected) {
      if (form.id === "inventory-review-form" && form.isConnected) updateReviewSelection();
      else button.disabled = form.id === "job-form" && (Object.values(state.jobs).some(job => !job.done) || !scopeReady(state.screen));
    }
  }
});

async function poll() {
  clearTimeout(pollTimer);
  try {
    updateJobs(await api("jobs"));
    loadError = false;
  } catch (error) {
    if (!loadError) notify(error.message, true);
    loadError = true;
  }
  if (Object.values(state.jobs).some(job => !job.done)) pollTimer = setTimeout(poll, 420);
}

async function boot() {
  const sidebarVersion = $("#app-version");
  sidebarVersion.textContent = sidebarVersion.textContent ? "v" + sidebarVersion.textContent : "Preview";
  applyAppearance();
  $('[data-go="dashboard"]').hidden = product !== "nodeledger";
  $("#updates-nav").hidden = !(product === "nodeledger" && window.chrome?.webview);
  try {
    const data = await api("state");
    updateInventory(data.inventory);
    Object.assign(collectorProfile, data.collectorPreferences);
    analysisCommands = data.analysisCommands;
    state.pingById = new Map(Object.entries(data.pingHistory ?? {}));
    for (const row of data.savedSnapshots || []) savedSnapshots.set(row.asset + "|" + row.address,row);
    state.collectionById = new Map(Object.entries(data.collectionHistory ?? {}));
    state.collectionSkipsById = new Map(Object.entries(data.collectionSkips ?? {}));
    state.folder = data.folder;
    state.kex = data.kex;
    updateJobs(data.jobs);
    go("assets", false);
    window.chrome?.webview?.postMessage({type:"workspace-ready",id:crypto.randomUUID()});
    if (Object.values(state.jobs).some(job => !job.done)) poll();
  } catch (error) { view.innerHTML = empty(error.message); }
}

boot();
