"use strict";

const configView = {
  asset: "", snapshot: "", devices: [], snapshots: [], mode: "overview",
  section: "interfaces", sectionPage: 0, row: 0, request: 0, diffRequest: 0,
  changesOnly: true, diffPage: 0,
};
const snapshotTime = new Intl.DateTimeFormat("en-GB", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
let analysisCommands = [
  "show running-config", "show version", "show inventory", "show interfaces description",
  "show ip interface brief", "show interfaces status", "show vlan brief", "show ip route 0.0.0.0 0.0.0.0",
];
const portMapCommands = ["show power inline", "show cdp neighbors detail", "show spanning-tree detail"];
const sectionPrefs = {};
const configSections = {
  interfaces: {label: "Interfaces", columns: ["Interface", "Description", "Mode", "VLAN", "Port role", "Admin", "Status", "Protocol", "Link state", "PoE"],
    filter: port => port.linkState || port.status,
    values: (port, data) => [port.name, port.description, port.mode, portVlans(port, data),
      [...(port.routingRoles || []), ...[...new Set(port.connected || [])].map(type => "Connect to " + type),
        port.role === "Unconfirmed" ? "" : port.role].filter(Boolean).join(" · "), port.admin, port.status, port.protocol, port.linkState, port.poe]},
  addresses: {label: "IP addresses", columns: ["Interface", "Mode", "VRF", "IP addresses", "VLAN", "Status", "Protocol"],
    rows: data => data.interfaces.filter(port => port.addresses.length || ["SVI", "Routed", "Layer 3", "Routed (observed)"].includes(port.mode)),
    filter: port => port.mode,
    values: (port, data) => [port.name, port.mode, port.vrf, port.addresses.map(ip => ip.address + " (" + ip.kind + ")").join(" · "),
      portVlans(port, data), port.status, port.protocol]},
  vlans: {label: "VLANs", columns: ["VLAN ID", "Name", "Status"], filter: vlan => vlan.status, values: vlan => [vlan.id, vlan.name, vlan.status]},
  protocols: {label: "Routing protocols", columns: ["Protocol", "Process / instance"],
    filter: item => item.protocol,
    values: routing => [routing.protocol, routing.process]},
  routes: {label: "Default routes", columns: ["Source", "Family", "VRF", "Next hop", "Interface", "Protocol", "Distance", "Metric"],
    rows: data => [...data.observedRoutes.map(route => ({...route, kind: "Observed"})), ...data.routes],
    filter: route => route.vrf,
    values: route => [route.kind, route.family === "IP" ? "IPv4" : "IPv6", route.vrf, route.nextHop, route.interface,
      route.protocol, route.distance, route.metric]},
  routingNeighbors: {label: "Routing neighbors", columns: ["Neighbor IP", "Protocol", "VRF", "Interface", "State", "Role", "VLAN ports"],
    filter: row => row.protocol,
    values: row => [row.address, row.protocol, row.vrf, row.interface, row.state, row.role,
      row.vlan ? row.members.map(member => member.port + " · " + member.kind + " · " + member.scope).join("; ") || "Unconfirmed" : ""]},
  stp: {label: "BPDU Guard", columns: ["Interface", "Mode", "BPDU Guard", "BPDU Sent", "BPDU Received", "Review"],
    rows: data => data.interfaces,
    filter: port => port.bpduAssessment,
    values: port => [port.name, port.mode, port.guard, port.bpduSent, port.bpduReceived, port.bpduAssessment]},
  power: {label: "PoE", columns: ["Interface", "Admin", "Oper", "Power reported (W)", "Device", "Class", "Max (W)"],
    filter: port => port.status,
    values: port => [port.name, port.admin, port.status, port.watts, port.device, port.class, port.maximum]},
  neighbors: {label: "Port Map", filter: edge => edge.deviceType, columns: ["Device", "Local port", "Remote port", "Type", "Direction"],
    values: edge => [edge.name, edge.local, edge.remote, edge.deviceType, edge.direction, edge.ip, edge.basis]},
};

function portVlans(port, data) {
  const named = id => data.vlanNames.get(id) ? id + " " + data.vlanNames.get(id) : id;
  const svi = /^vl(?:an)?(\d+)$/i.exec(port.name);
  return [
    svi && "SVI " + named(svi[1]), port.accessVlan && "Access " + named(port.accessVlan),
    port.voiceVlan && "Voice " + named(port.voiceVlan), port.nativeVlan && "Native " + named(port.nativeVlan),
    port.trunkVlans.length && "Allowed " + port.trunkVlans.join("; "),
    port.operVlan && port.operVlan !== port.accessVlan && "Observed " + named(port.operVlan),
  ].filter(Boolean).join(" · ");
}

function configOptions(rows, selected) {
  return rows.map(([key, label]) => '<option value="' + esc(key) + '"' + (selected === key ? " selected" : "") + '>' + esc(label) + '</option>').join("");
}

function configField(label, name, rows, selected) {
  return '<label class="field">' + label + '<select aria-label="' + label + '" data-config-field="' + name + '">' +
    configOptions(rows, selected) + '</select></label>';
}

function configShell() {
  return title("Config Analysis", "Open a saved configuration and compare it with an earlier collection.") +
    '<div id="config-analysis-content" role="region" aria-label="Configuration analysis">' + configTabs() +
    '<p class="empty" role="status">Loading saved configurations…</p></div>';
}

function configTabs() {
  return '<div class="config-tabs actions" aria-label="Analysis views">' +
    [["overview", "Overview"], ["compare", "Compare"], ["topology", "Site Topology"], ["advisor","BPDU Guard Advisor"], ["hardware","Hardware Inventory"], ["review","Bulk inventory review"]].map(([mode, label]) =>
      btn(label, "config-view", configView.mode === mode ? "primary" : "",
        'data-view="' + mode + '" aria-pressed="' + (configView.mode === mode) + '"')).join("") +
    '</div>';
}

function openConfigAnalysis(asset, snapshot = "") {
  configView.assetQuery = "";
  configView.asset = asset;
  screenViewport.set("analysis",[0,0]);
  configView.snapshot = snapshot;
  configView.mode = "overview";
  go("analysis");
}

async function loadConfigAnalysis(refresh = true) {
  const target = $("#config-analysis-content");
  if (!target) return;
  const request = ++configView.request;
  if (configView.mode === "topology" || InsightUI.supports(configView.mode)) return renderConfigAnalysis();
  try {
    if (refresh) {
      const devices = await api("config/devices");
      if (!target.isConnected || request !== configView.request) return;
      configView.devices = devices;
      configView.asset ||= devices[0]?.asset || "";
    }
    const snapshots = configView.asset ? await api("config/history", {asset: configView.asset}) : [];
    if (!target.isConnected || request !== configView.request) return;
    configView.snapshots = snapshots;
    configView.snapshot = snapshots.find(row => row.id === configView.snapshot)?.id || snapshots[0]?.id || "";
    const index = snapshots.findIndex(row => row.id === configView.snapshot);
    configView.after = snapshots[index + 1] ? configView.snapshot : (snapshots[index - 1]?.id || configView.snapshot);
    configView.before = snapshots[index + 1]?.id || configView.snapshot;
    configView.diffCommand = "";
    configView.diffPage = 0;
    configView.sectionPage = 0;
    configView.row = 0;
    const overview = configView.snapshot ? await api("config/overview", {asset: configView.asset, id: configView.snapshot}) : null;
    if (!target.isConnected || request !== configView.request) return;
    if (overview) overview.vlanNames = new Map(overview.vlans.map(row => [row.id, row.name]));
    configView.overview = overview;
    renderConfigAnalysis();
  } catch (error) {
    if (target.isConnected && request === configView.request) {
      target.innerHTML = configTabs() + empty(error.message) + btn("Refresh snapshots", "config-refresh", "small");
    }
  }
}

function renderConfigAnalysis() {
  const node = $("#config-analysis-content");
  if (!node) return;
  const tab = configView.mode;
  const tabs = configTabs();
  const viewport = $("#config-panel") ? [window.scrollX, window.scrollY] : screenViewport.get("analysis");
  if (InsightUI.supports(tab)) {
    replaceScrolled(node, tabs + '<div id="config-panel"></div>', "analysis-shell", viewport);
    return InsightUI.mount(tab);
  }
  if (tab === "topology") {
    replaceScrolled(node, tabs + '<div id="config-panel"></div>', "analysis-shell", viewport);
    return mountSiteTopology($("#config-panel"));
  }
  const inventoryById = new Map(state.inventory.assets.map(item => [item.id, item]));
  const labels = configView.devices.map(device => {
    const row = inventoryById.get(device.asset);
    return [device.asset, (row?.values.Hostname || device.hostname) + " · " + device.address];
  });
  if (configView.asset && !labels.some(([key]) => key === configView.asset)) {
    const asset = inventoryById.get(configView.asset);
    labels.unshift([configView.asset, asset?.values.Hostname || asset?.values["IP Address"] || "Selected asset"]);
  }
  configView.assetLabels = labels;
  const stamps = configView.snapshots.map(row => [row.id, (row.importedAt ? "Imported" + (row.partial ? " · Partial" : "") +
    (row.timeKnown ? " · " : " · Undated · ") : "") + snapshotTime.format(new Date(row.capturedAt)) + " · " + row.address]);
  const active = configView.snapshots.find(row => row.id === configView.snapshot);
  const provenance = tab === "overview" && active?.importedAt ? '<div class="snapshot-notice">Imported on ' +
    esc(snapshotTime.format(new Date(active.importedAt))) + (active.timeKnown ? " · Capture date recorded" : " · Original capture date unknown") +
    (active.partial ? " · Partial command set" : "") + " · Stored locally for this Windows user</div>" : "";
  const selectedAsset=inventoryById.get(configView.asset);
  const failed=selectedAsset && assetCollection(selectedAsset)?.status==="Failed" && stamps.length;
  const warning=failed?'<div class="snapshot-notice" role="status">Latest collection failed. Showing previously saved configuration data.</div>':"";
  const importReport = tab === "overview" && active?.importedAt ? configImportSummary(configView.overview?.importSummary) : "";
  replaceScrolled(node, tabs + warning + provenance + importReport + '<section class="panel panel-pad config-controls">' +
    (labels.length ? '<label class="field">Find asset<input type="search" id="config-asset-search" aria-label="Find asset" placeholder="Hostname or IP" value="' +
      esc(configView.assetQuery || "") + '"></label>' + configField("Asset", "asset", matchingConfigAssets(), configView.asset) : "") +
    (tab === "overview" && stamps.length ? configField("Snapshot", "snapshot", stamps, configView.snapshot) : "") +
    (tab === "compare" && stamps.length > 1 ?
      configField("Before", "before", stamps.slice().reverse(), configView.before) +
      configField("After", "after", stamps, configView.after) : "") +
    '<div class="actions">' + btn("Refresh snapshots", "config-refresh", "small") +
    (tab === "overview" && stamps.length ? btn("Export snapshot…", "config-export", "small", 'data-which="snapshot"') +
      (inventoryById.has(configView.asset) ? btn("Review inventory updates", "config-review", "small") : "") : "") +
    (tab === "compare" && stamps.length > 1 ? btn("Compare snapshots", "config-diff", "primary small") : "") +
    '</div></section><div id="config-panel"></div>', "analysis-shell", viewport);
  const panel = $("#config-panel");
  if (!stamps.length) {
    panel.innerHTML = '<section class="panel panel-pad form-stack"><h2>No saved configurations</h2>' +
      '<p>Run Config Collector to add a snapshot. Completed captures appear here automatically.</p><div>' +
      btn("Open Config Collector", "go-collect") + '</div></section>';
  } else if (tab === "overview") renderConfigOverview();
  else if (stamps.length < 2) {
    panel.innerHTML = '<section class="panel panel-pad form-stack"><h2>One snapshot available</h2>' +
      '<p>Collect a second snapshot to compare changes. Review this device in Config Collector before starting.</p><div>' +
      btn("Collect another snapshot", "open-collector", "primary", 'data-asset="'+esc(configView.asset)+'"') + '</div></section>';
  } else loadConfigDiff();
  if (viewport) requestAnimationFrame(() => {
    if (panel.isConnected) window.scrollTo(...viewport);
  });
}

function matchingConfigAssets() {
  const query = fold(configView.assetQuery);
  const matches = configView.assetLabels.filter(([, label]) => fold(label).includes(query));
  return matches.some(([key]) => key === configView.asset) ? matches :
    [["", matches.length ? "Choose a matching asset" : "No matching assets"], ...matches];
}

function configPrefs() {
  return sectionPrefs[configView.section] ||= {query: "", filter: "", column: -1, descending: false};
}

function configTableControls(section, prefs, options, diagram) {
  return '<div class="toolbar config-table-tools"><div class="search-wrap"><input type="search" id="config-table-search" aria-label="Search analysis rows" class="search" placeholder="Search ' +
    esc(section.label) + '" value="' + esc(prefs.query) + '">' +
    '<select aria-label="Filter analysis rows" data-config-field="table-filter">' +
    configOptions([["", "All values"], ...options.map(value => [value, value])], prefs.filter) + '</select>' +
    (diagram ? '<select aria-label="Sort Port Map" data-config-field="map-sort">' +
      configOptions([["-1", "Original order"], ...section.columns.map((name, index) => [String(index), name])], String(prefs.column)) + '</select>' : "") +
    '</div></div>';
}

function configPager(start, total, size, action) {
  if (total <= size) return "";
  const page = Math.floor(start / size);
  return '<div class="table-foot"><span>' + (start + 1) + '–' + Math.min(start + size, total) + ' of ' + total +
    '</span><div class="actions">' + btn("Previous", action, "small", 'data-index="' + (page - 1) + '"' + (page ? "" : " disabled")) +
    btn("Next", action, "small", 'data-index="' + (page + 1) + '"' + (start + size < total ? "" : " disabled")) + '</div></div>';
}

function renderConfigOverview() {
  const panel = $("#config-panel");
  const data = configView.overview;
  const section = configSections[configView.section];
  const diagram = configView.section === "neighbors";
  const allRows = diagram && configView.direction ? data.neighbors.filter(link => link.direction === configView.direction) :
    section.rows ? section.rows(data) : data[configView.section];
  const prefs = configPrefs();
  const filter = section.filter || (row => section.values(row, data)[0]);
  const options = [...new Set(allRows.map(filter).filter(Boolean))].sort(rowCollator.compare);
  if (prefs.filter && !options.includes(prefs.filter)) prefs.filter = "";
  const query = fold(prefs.query);
  const filtered = allRows.filter(row => (!prefs.filter || filter(row) === prefs.filter) &&
    (!query || fold(section.values(row, data).join(" ")).includes(query)));
  const rows = prefs.column < 0 ? filtered : filtered.slice().sort((a, b) => {
    const value = rowCollator.compare(section.values(a, data)[prefs.column] ?? "", section.values(b, data)[prefs.column] ?? "");
    return prefs.descending ? -value : value;
  });
  const relevant = rows[configView.row];
  const raw = data.commands.includes(data.config) ? data.config : data.commands[0];
  if (data.message && !data.interfaces.length && !data.vlans.length && !data.routingObservations.length &&
      !data.power.length && !data.neighbors.length && !data.routingNeighbors.length) {
    panel.innerHTML = '<section class="panel panel-pad form-stack"><p>' + esc(data.message) + '</p><div>' +
      (raw ? btn("Open raw output", "config-raw", "small", 'data-command="' + esc(raw) + '"') : "") + '</div></section>';
    return;
  }
  const uplinks = data.interfaces.filter(port => port.role.startsWith("Uplink")).length;
  const downlinks = data.interfaces.filter(port => port.role.startsWith("Downlink")).length;
  const guarded = data.interfaces.filter(port => port.guard.startsWith("Enabled")).length;
  const routingRead = data.routingObservations.some(row => ["Available", "None reported"].includes(row.status));
  const metrics = [["Port roles", uplinks + " uplink / " + downlinks + " downlink"],
    ["Routing", [...new Set(data.protocols.map(item => item.protocol))].join(", ") || "None found"],
    ["Default routes", routingRead ? data.observedRoutes.length + " observed" :
      (data.routingObservations.length ? "Unavailable" : "Routing table not collected")],
    ["BPDU Guard", guarded + " ports enabled"]];
  const start = configView.sectionPage * 40;
  const body = diagram ? "" : rows.slice(start, start + 40).map((row, index) => '<tr data-selected="' + (start + index === configView.row) + '">' +
    section.values(row, data).map((value, column) => '<td>' + (column ? esc(value === "" || value == null ? "—" : value) :
      btn(esc(value), "config-evidence", "small", 'data-index="' + (start + index) + '"')) + '</td>').join("") + '</tr>').join("");
  const evidence = relevant?.evidence || [];
  const observed = configView.section === "routes" ? '<p class="config-result-count">' +
    (data.routingObservations.length ? data.routingObservations.map(row => esc(row.vrf + " · " + row.status)).join(" | ") :
      'Collect show ip route to see the observed IPv4 default route.') + '</p>' : "";
  const collectionHint = configView.section === "power" && !data.powerCollected ?
    "Collect show power inline on a supported switch to see PoE state." : "No matching statements in this capture.";
  const detail = relevant?.bpdu?.map(sample => sample.scope + " · sent " + sample.sent + " · received " + sample.received).join(" | ");
  const vlanDetails = relevant?.vlan ? relevant.members.flatMap(member => member.evidence) : [];
  const role=data.currentRole;
  const roleInfo=role?'<details class="panel current-role"><summary>Current inventory role · '+esc(role.role)+' · '+esc(role.confidence)+'</summary><p>Automatic · '+esc(role.automatic)+' · '+esc(role.automaticConfidence)+' · '+esc(role.gateway)+'</p><ul>'+role.evidence.map(s=>'<li>'+esc(s)+'</li>').join('')+'</ul></details>':'';
  replaceScrolled(panel, roleInfo+(data.message ? '<p class="config-overview-message">' + esc(data.message) + '</p>' : '') +
    '<dl class="config-metrics panel">' + metrics.map(([name, value]) =>
    '<div><dt>' + esc(name) + '</dt><dd>' + esc(value) + '</dd></div>').join("") + '</dl>' +
    '<div class="config-overview-grid"><section class="panel">' +
    '<div class="toolbar actions" aria-label="Overview sections">' + Object.entries(configSections).map(([key, entry]) =>
      btn(entry.label, "config-section", key === configView.section ? "primary small" : "small",
        'data-section="' + key + '" aria-pressed="' + (key === configView.section) + '"')).join("") + '</div>' + observed +
    configTableControls(section, prefs, options, diagram) +
    (diagram ? portMap(data, rows, start) : rows.length ? '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      section.columns.map((column, index) => '<th aria-sort="' + (prefs.column === index ? (prefs.descending ? "descending" : "ascending") : "none") + '">' +
        btn(column, "config-table-sort", "sort", 'data-config-sort="' + index + '"') + '</th>').join("") +
      '</tr></thead><tbody>' + body + '</tbody></table></div>' +
    configPager(start, rows.length, 40, "config-section-page") : empty(collectionHint)) +
    '</section><section class="panel"><div class="panel-head"><h2>Source evidence</h2>' +
    btn("Open raw output", "config-raw", "small", 'data-command="' + esc(raw) + '"') + '</div>' +
    '<div class="panel-pad form-stack"><p class="small">Values as recorded at collection time.</p>' +
    (relevant?.description ? '<p>' + esc(relevant.description) + '</p>' : "") +
    (detail ? '<p class="small">' + esc(detail) + '</p>' : "") +
    (diagram && relevant ? '<p>' + esc(relevant.local + " → " + relevant.name + " · " + relevant.remote) + '</p><p class="small">' +
      esc([relevant.platform, relevant.ip, relevant.basis].filter(Boolean).join(" · ")) + '</p>' : "") +
    (diagram && relevant?.gatewayProof ? '<p class="mono">' + esc(relevant.gatewayProof.interface + " · " + relevant.gatewayProof.text) + '</p>' +
      '<div>' + btn("Open gateway snapshot", "config-open", "small", 'data-asset="' + esc(relevant.gatewayProof.asset) +
        '" data-snapshot="' + esc(relevant.gatewayProof.snapshot) + '"') + '</div>' : "") +
    (evidence.length ? '<div class="config-code">' + [...evidence, ...vlanDetails].map((line, index, allEvidence) => {
      const command = line.command || data.config;
      const previous = allEvidence[index - 1];
      const heading = !previous || (previous.command || data.config) !== command ?
        '<div class="config-source-command">' + esc(command) + '</div>' : "";
      return heading + '<div class="config-code-line"><button type="button" class="config-line-number" data-action="config-raw" data-command="' + esc(command) +
        '" data-line="' + line.line + '" title="Jump to line ' + line.line + '">' + line.line + '</button><code>' + esc(line.text) + '</code></div>';
    }).join("") + '</div>' :
      '<p>Select an entry to review its source.</p>') + '</div></section></div>', "analysis:" + configView.section);
}

function portMap(data, rows, start) {
  const selected = configView.snapshots.find(row => row.id === configView.snapshot);
  const tabs = '<div class="toolbar"><label class="field">Link direction<select data-config-field="direction" aria-label="Link direction">' +
    configOptions([["", "All links"], ...["Uplink", "Downlink", "Unknown"].map(role => [role, role])], configView.direction || "") +
    '</select></label></div>';
  if (!rows.length) return tabs + empty(data.cdpCollected ? "No CDP neighbors match this view." : "Collect show cdp neighbors detail to build this map.");
  return tabs + '<div class="port-map" aria-label="CDP diagram"><div class="port-map-node port-map-local" data-device-type="' + esc(data.localDeviceType) + '"><strong>' +
    esc(selected?.hostname) + '</strong><small>' + esc(selected?.address) + '</small></div><div class="port-map-links">' +
    rows.slice(start, start + 40).map((edge, offset) => '<div class="port-map-link" data-direction="' + esc(edge.direction) + '">' +
      '<span class="port-map-wiring"><span class="mono">' + esc(edge.local) + '</span></span>' +
      btn('<strong>' + esc(edge.name || "Unknown neighbor") + '</strong><small>' + esc(edge.deviceType) + ' · ' + esc(edge.remote) + ' · ' +
        esc(edge.direction === "Unknown" ? edge.basis : edge.direction + " · " + edge.basis) + '</small>', "config-evidence",
        "port-map-node", 'data-device-type="' + esc(edge.deviceType) + '" data-index="' + (start + offset) + '" aria-pressed="' + (configView.row === start + offset) + '"') + '</div>').join("") +
    '</div></div>' + configPager(start, rows.length, 40, "config-section-page");
}

async function loadConfigDiff() {
  const panel = $("#config-panel");
  const request = ++configView.diffRequest;
  if (!panel.childElementCount) panel.innerHTML = '<section class="panel">' + empty("Comparing snapshots…") + '</section>';
  try {
    const data = await api("config/compare", {asset: configView.asset, before: configView.before, after: configView.after,
      command: configView.diffCommand, changesOnly: configView.changesOnly, page: configView.diffPage});
    if (!panel.isConnected || request !== configView.diffRequest) return;
    configView.diffCommand = data.command || "";
    if (!data.commands.length) {
      panel.innerHTML = '<section class="panel">' + empty("These snapshots have no collected commands in common.") + '</section>';
      return;
    }
    const side = (line, marker) => '<td class="config-diff-number">' + (line?.[0] || "") + '</td><td class="config-diff-text">' +
      (line ? '<span aria-hidden="true">' + marker + '</span><code>' + esc(line[1]) + '</code>' : '') + '</td>';
    replaceScrolled(panel, '<section class="panel"><div class="toolbar config-diff-toolbar">' +
      configField("Command", "diff-command", data.commands.map(key => [key, key]), data.command) +
      '<label class="checkline"><input type="checkbox" data-config-field="changes-only" ' + checked(configView.changesOnly) + '> Changes only</label>' +
      '<div class="actions">' + btn("Export before…", "config-export", "small", 'data-which="before"') +
      btn("Export after…", "config-export", "small", 'data-which="after"') + '</div></div>' +
      '<p class="config-result-count" role="status">' + data.changes + (data.changes === 1 ? ' changed block' : ' changed blocks') + '</p>' +
      (data.rows.length ? '<div class="table-wrap config-diff-wrap"><table class="data-table config-diff"><colgroup>' +
        '<col class="config-diff-number"><col><col class="config-diff-number"><col></colgroup><thead><tr><th colspan="2">Before</th>' +
        '<th colspan="2">After</th></tr></thead><tbody>' + data.rows.map(row => '<tr class="' + (row.changed ? "config-changed" : "") + '">' +
          side(row.before, row.changed ? "−" : "") + side(row.after, row.changed ? "+" : "") + '</tr>').join("") +
        '</tbody></table></div>' + configPager(data.start, data.total, data.size, "config-diff-page") : empty("No changes in this command output.")) + '</section>', "analysis:diff");
  } catch (error) {
    if (panel.isConnected && request === configView.diffRequest) {
      panel.innerHTML = '<section class="panel panel-pad form-stack"><p>' + esc(error.message) + '</p><div class="actions">' +
        btn("Export before…", "config-export", "small", 'data-which="before"') +
        btn("Export after…", "config-export", "small", 'data-which="after"') + '</div></section>';
    }
  }
}

async function showConfigOutput(command, page = 0, line = 0) {
  const data = await api("config/output", {asset: configView.asset, id: configView.snapshot, command, page, line});
  configView.rawCommand = command;
  openModal("Raw snapshot output", '<div class="form-stack">' +
    configField("Command", "raw-command", configView.overview.commands.map(key => [key, key]), command) +
    (data.rows.length ? '<div class="config-code">' + data.rows.map((text, index) => {
      const number = data.start + index + 1;
      return '<div class="config-code-line' + (line === number ? ' config-target-line' : '') +
        '"><span>' + number + '</span><code>' + esc(text) + '</code></div>';
    }).join("") + '</div>' + configPager(data.start, data.total, data.size, "config-raw-page") : empty("The command produced no output.")) +
    '</div>', btn("Done", "close", "primary"));
  $(".config-target-line", modal)?.scrollIntoView({block: "nearest"});
}

function addAnalysisCommands(button) {
  const form = button.closest("form");
  const target = form.elements.commands;
  const existing = target.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const keys = new Set(existing.map(line => line.toLowerCase().replace(/\s+/g, " ")));
  for (const [alias, command] of [["show run", "show running-config"], ["show ver", "show version"],
    ["show inv", "show inventory"], ["show int des", "show interfaces description"],
    ["show ip int br", "show ip interface brief"], ["show int status", "show interfaces status"]]) {
    if (keys.has(alias)) keys.add(command);
  }
  const commands = button.dataset.kind === "ports" ? portMapCommands : analysisCommands;
  const missing = commands.filter(command => !keys.has(command) &&
    !(command === "show ip route 0.0.0.0 0.0.0.0" && keys.has("show ip route")));
  if (existing.length + missing.length > 64) throw new Error("Choose up to 64 commands. Remove unused commands before adding this set.");
  target.value = [...existing, ...missing].join("\n");
  rememberCommandDraft(target.value);
  flushCommandDraft();
  target.closest("details").open = true;
  notify(missing.length ? "Added " + missing.length + " analysis commands." : "Analysis commands are already included.");
}

function updateReviewSelection() {
  const form = $("#inventory-review-form");
  if (!form) return;
  let selected = 0;
  for (const row of $$("[data-review-field]", form)) {
    const data = configView.inventoryReview.rows.find(item => item.key === row.dataset.reviewField);
    const select = $("[data-review-value]", row);
    const check = $("input[type=checkbox]", row);
    const value = $("[data-review-edit]", row).value.trim();
    const candidate = data.options.find(option => option.value === value);
    const reported = select?.value ? data.options[Number(select.value)] : null;
    const sourceLabel = reported ? reported.command + (reported.line ? " · line " + reported.line : "") : "—";
    $("[data-review-source]", row).textContent = candidate?.duplicate ? sourceLabel + " · Used by another asset" : sourceLabel;
    check.disabled = value === data.current || Boolean(candidate?.duplicate);
    if (check.disabled) check.checked = false;
    if (check.checked) selected++;
  }
  $("#inventory-apply").disabled = selected === 0;
  $("#inventory-review-count").textContent = selected + (selected === 1 ? " field selected" : " fields selected");
}

async function openAssetUpdateReview(asset, member, opener) {
  const selected = configView.snapshots.find(row => row.id === configView.snapshot);
  const review = await api("config/inventory-review", {asset, member, imported: selected?.importedAt ? selected.id : undefined});
  if (opener && (!opener.isConnected || (opener.closest("dialog") && !modal.open))) return;
  configView.inventoryReview = review;
  renderInventoryReview();
}

function renderInventoryReview(draft = {}) {
  const review = configView.inventoryReview;
  const hardware = review.members.length > 1 ? configField("Chassis / stack member", "review-member",
    [["", "Choose a chassis"], ...review.members.map(row => [row.id, row.label])], review.member) : "";
  const rows = review.rows.map(row => {
    const attributes = 'aria-label="' + esc(row.label + " candidate") + '" data-review-value';
    const explicit = row.key === "IP Address" || row.options.length !== 1;
    const items = row.options.map((choice, index) => [String(index), choice.value + (choice.detail && row.key === "IP Address" ? " · " + choice.detail : "")]);
    const previous = draft[row.key];
    const picker = row.options.length ? '<select ' + attributes + '>' +
      configOptions(explicit ? [["", "Choose a value"], ...items] : items, previous?.candidate ?? (explicit ? "" : "0")) + '</select>' : '—';
    const value = previous?.value ?? (explicit ? row.current : row.options[0].value);
    return '<tr data-review-field="' + esc(row.key) + '"><td><input type="checkbox" aria-label="' + esc("Update " + row.label) +
      '" ' + checked(previous?.checked) + '></td><td>' + esc(row.label) + '</td><td class="review-cell">' + esc(row.current || "—") +
      '</td><td class="review-cell">' + picker + '</td><td class="review-cell"><input data-review-edit aria-label="' +
      esc(row.label + " value to apply") + '" value="' + esc(value) + '" maxlength="500"></td><td class="review-cell" data-review-source></td></tr>';
  }).join("");
  openModal("Review inventory updates", '<form id="inventory-review-form" class="form-stack"><p>' +
    (review.imported ? (review.timeKnown ? "Selected imported capture" : "Undated backup imported on") : "Latest saved capture") + ' · ' +
    esc(snapshotTime.format(new Date(review.capturedAt))) + '</p>' + hardware +
    '<div class="table-wrap"><table class="data-table inventory-review-table"><thead><tr><th>Apply</th><th>Field</th>' +
    '<th>Current value</th><th>Captured value</th><th>Value to apply</th><th>Source</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<p id="inventory-review-count" class="small" role="status"></p></form>',
    btn("Cancel", "close") + '<button type="submit" form="inventory-review-form" id="inventory-apply" class="btn primary" disabled>Review changes</button>');
  updateReviewSelection();
}

function previewInventoryReview(form) {
  const review = configView.inventoryReview;
  const draft = Object.fromEntries($$("[data-review-field]", form).map(row => [row.dataset.reviewField, {
    checked: $("input[type=checkbox]", row).checked,
    value: $("[data-review-edit]", row).value.trim(),
    candidate: $("[data-review-value]", row)?.value,
  }]));
  const selected = Object.fromEntries(Object.entries(draft).filter(([, row]) => row.checked).map(([key, row]) => [key, row.value]));
  if (!Object.keys(selected).length) throw new Error("Select at least one changed field.");
  const manual = review.rows.filter(row => row.key in selected && !row.options.some(option => option.value === selected[row.key])).map(row => row.key);
  configView.pendingInventory = {asset: review.asset, member: review.member, id: review.id, revision: review.revision, selected, manual, imported:review.imported};
  configView.reviewDraft = draft;
  const rows = review.rows.filter(row => row.key in selected).map(row => '<tr><td>' + esc(row.label) + '</td><td>' + esc(row.current || "—") +
    '</td><td>' + esc(selected[row.key] || "—") + '</td><td>' + (manual.includes(row.key) ? "Manual" : "Capture") + '</td></tr>').join("");
  openModal("Confirm inventory changes", '<div class="table-wrap"><table class="data-table history-details"><thead><tr>' +
    '<th>Field</th><th>Before</th><th>After</th><th>Source</th></tr></thead><tbody>' + rows + '</tbody></table></div>',
    btn("Back", "config-review-back") + btn("Apply selected", "config-review-apply", "primary"));
}

async function applyInventoryReview() {
  const request = configView.pendingInventory;
  if (!request) return;
  updateInventory(await api("config/inventory-apply", request));
  configView.pendingInventory = null;
  modal.close();
  if (state.screen === "analysis") renderConfigAnalysis();
  notify(Object.keys(request.selected).length + " inventory values updated.");
}

function handleConfigAction(action, button) {
  const index = Number(button.dataset.index);
  if (action === "config-open") return openConfigAnalysis(button.dataset.asset, button.dataset.snapshot);
  if (action === "config-refresh") return loadConfigAnalysis();
  if (action === "config-command-set") return addAnalysisCommands(button);
  if (action === "config-default-commands") {
    const target = button.closest("form").elements.commands;
    target.value = analysisCommands.join("\n");
    rememberCommandDraft(target.value);
    flushCommandDraft();
    return notify("Default analysis commands loaded.");
  }
  if (action === "config-review") return openAssetUpdateReview(configView.asset, "", button);
  if (action === "config-review-back") return renderInventoryReview(configView.reviewDraft);
  if (action === "config-review-apply") return applyInventoryReview();
  if (action === "config-view") {
    if (configView.mode === button.dataset.view) return;
    const fromReport=InsightUI.supports(configView.mode);
    if (fromReport) InsightUI.leave();
    const fromSite = configView.mode === "topology";
    if (fromSite) activeSiteTopology?.disconnect();
    configView.mode = button.dataset.view;
    if (fromSite || fromReport || configView.mode === "topology" || InsightUI.supports(configView.mode)) return loadConfigAnalysis();
    return renderConfigAnalysis();
  }
  if (action === "config-diff") {
    configView.diffPage = 0;
    return loadConfigDiff();
  }
  if (action === "config-section") {
    configView.section = button.dataset.section;
    configView.sectionPage = configView.row = 0;
    return renderConfigOverview();
  }
  if (action === "config-table-sort") {
    const prefs = configPrefs();
    const column = Number(button.dataset.configSort);
    prefs.descending = prefs.column === column && !prefs.descending;
    prefs.column = column;
    configView.sectionPage = configView.row = 0;
    return renderConfigOverview();
  }
  if (action === "config-evidence" || action === "config-section-page") {
    if (action === "config-section-page") configView.sectionPage = index;
    configView.row = action === "config-evidence" ? index : index * 40;
    return renderConfigOverview();
  }
  if (action === "config-diff-page") {
    configView.diffPage = index;
    return loadConfigDiff();
  }
  if (action === "config-raw") return showConfigOutput(button.dataset.command, 0, Number(button.dataset.line) || 0);
  if (action === "config-raw-page") return showConfigOutput(configView.rawCommand, index);
  if (action === "config-export") return openCaptureExport("Export saved configuration", "config/export",
    {asset: configView.asset, id: configView[button.dataset.which]});
}

document.addEventListener("change", event => {
  const control = event.target;
  const reviewForm = control.closest("#inventory-review-form");
  if (reviewForm) {
    if (control.dataset.configField === "review-member") {
      reviewForm.inert = true;
      $("#inventory-apply").disabled = true;
      return openAssetUpdateReview(configView.inventoryReview.asset, control.value, control).catch(error => {
        if (reviewForm.isConnected && modal.open) {
          control.value = configView.inventoryReview.member;
          reportError(error);
        }
      }).finally(() => {
        if (reviewForm.isConnected) {
          reviewForm.inert = false;
          updateReviewSelection();
        }
      });
    }
    if (control.hasAttribute("data-review-value")) {
      const row = control.closest("[data-review-field]");
      const field = configView.inventoryReview.rows.find(item => item.key === row.dataset.reviewField);
      if (control.value !== "") $("[data-review-edit]", row).value = field.options[Number(control.value)].value;
    }
    return updateReviewSelection();
  }
  const field = control.dataset.configField;
  if (!field) return;
  if (field === "direction") {
    configView.direction = control.value;
    configView.sectionPage = configView.row = 0;
    return renderConfigOverview();
  }
  if (field === "table-filter" || field === "map-sort") {
    const prefs = configPrefs();
    if (field === "table-filter") prefs.filter = control.value;
    else { prefs.column = Number(control.value); prefs.descending = false; }
    configView.sectionPage = configView.row = 0;
    return renderConfigOverview();
  }
  if (field === "raw-command") return showConfigOutput(control.value).catch(reportError);
  if (field === "asset" || field === "snapshot") {
    configView[field] = control.value;
    if (field === "asset") configView.snapshot = "";
    return loadConfigAnalysis(false);
  }
  if (field === "changes-only") configView.changesOnly = control.checked;
  else if (field === "diff-command") configView.diffCommand = control.value;
  else configView[field] = control.value;
  configView.diffPage = 0;
  loadConfigDiff();
});

document.addEventListener("input", event => {
  if (event.target.hasAttribute("data-review-edit")) updateReviewSelection();
  if (event.target.id === "config-asset-search") {
    configView.assetQuery = event.target.value;
    $('[data-config-field="asset"]').innerHTML = configOptions(matchingConfigAssets(), configView.asset);
  }
  if (event.target.id === "config-table-search") {
    configPrefs().query = event.target.value;
    configView.sectionPage = configView.row = 0;
    renderConfigOverview();
  }
});
