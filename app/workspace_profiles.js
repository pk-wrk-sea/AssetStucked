"use strict";

const collectorProfile = {draft: null, commands: [], usernames: []};
let commandTimer;
let preferenceQueue = Promise.resolve();
let commandDraft = null;
let workingDraft = null;
const historyFilters = {via:"All sources", company:"All companies", site:"All sites"};
const historyView = {via:"", company:"", site:"", since:"", until:"", tab: "history", query: "", kind: "", sort: "at", descending: true, page: 0, size: 20, request: 0};

function collectorPreference(action, value) {
  const write = preferenceQueue.then(() => api("collector-preferences", {action, value}));
  preferenceQueue = write.catch(() => {});
  return write.then(profile => { Object.assign(collectorProfile, profile); return profile; });
}

function rememberCommandDraft(text) {
  workingDraft = text;
  commandDraft = text;
  clearTimeout(commandTimer);
  commandTimer = setTimeout(flushCommandDraft, 180);
}

function flushCommandDraft() {
  clearTimeout(commandTimer);
  commandTimer = undefined;
  if (commandDraft === null) return;
  const draft = commandDraft;
  collectorProfile.draft = draft;
  commandDraft = null;
  collectorPreference("draft", draft).catch(reportError);
}

function commandControls() {
  const prior = collectorProfile.draft;
  const previousDefault = [analysisCommands.slice(0,24).join("\n"),analysisCommands.slice(0,14).join("\n"),"show running-config\nshow version",
    "show running-config\nshow version\nshow inventory\nshow interfaces description\nshow ip interface brief\nshow interfaces status\nshow vlan brief\nshow ip route 0.0.0.0 0.0.0.0"];
  const text = workingDraft ?? (prior == null || previousDefault.includes(prior) ? analysisCommands.join("\n") : prior);
  return '<div class="field"><label for="collection-commands">Custom read-only commands</label>' +
    '<textarea id="collection-commands" name="commands" class="mono" rows="5" maxlength="32768" spellcheck="false">' + esc(text) + '</textarea>' +
    '<div class="actions"><label class="small">Command history<select id="command-history" aria-label="Command history"></select></label>' +
    btn("Save command set", "profile-save-commands", "small") + btn("Replace with defaults", "config-default-commands", "small") +
    '</div><small class="muted">One Cisco show command per line. Loading history or defaults replaces the draft. Save command set adds it to history.</small></div>';
}

function renderCommandHistory() {
  const select = $("#command-history");
  if (!select) return;
  select.innerHTML = configOptions([["", "Choose a saved command set"], ...collectorProfile.commands.map(({text, savedAt}, index) => [
    String(index), text.split("\n")[0].slice(0, 65) + " · " + text.split("\n").length + " commands · " + timeText(savedAt),
  ])], "");
}

function usernameField(name, label, required = false) {
  return '<div class="field username-field"><label>' + esc(label) + '<input name="' + name + '" maxlength="250" autocomplete="off"' +
    (required ? ' required' : '') + '></label><div class="actions"><select data-saved-user="' + name + '" aria-label="Saved ' + esc(label.toLowerCase()) +
    '">' + usernameOptions() + '</select>' + btn("Save", "profile-save-user", "small", 'data-user-field="' + name +
      '" aria-label="Save ' + esc(label.toLowerCase()) + '"') + btn("Delete", "profile-delete-user", "small", 'data-user-field="' + name +
      '" aria-label="Delete saved ' + esc(label.toLowerCase()) + '"') + '</div></div>';
}

function usernameOptions(selected = "") {
  return configOptions([["", "Saved usernames…"], ...collectorProfile.usernames.map(name => [name, name])], selected);
}

async function profileAction(action, button) {
  if (action === "profile-save-commands") {
    flushCommandDraft();
    await collectorPreference("remember-commands", $("#collection-commands").value);
    renderCommandHistory();
    return notify("Command set saved.");
  }
  const form = button.closest("form");
  const name = button.dataset.userField;
  const input = form.elements[name];
  const select = $('[data-saved-user="' + name + '"]', form);
  const removing = action === "profile-delete-user";
  const value = removing ? select.value : input.value;
  if (removing && !value) throw new Error("Choose a saved username to delete.");
  await collectorPreference(removing ? "delete-username" : "add-username", value);
  for (const picker of $$("[data-saved-user]")) {
    const keep = picker === select && !removing ? value.trim() : picker.value;
    picker.innerHTML = usernameOptions(collectorProfile.usernames.includes(keep) ? keep : "");
  }
  notify(removing ? "Saved username deleted." : "Username saved.");
}

document.addEventListener("input", event => {
  if (event.target.id === "collection-commands") rememberCommandDraft(event.target.value);
  if (event.target.id === "history-search") {
    historyView.query = event.target.value;
    historyView.page = 0;
    renderDataChanges();
  }
});

document.addEventListener("focusout", event => {
  if (event.target.id === "collection-commands") flushCommandDraft();
});

document.addEventListener("change", event => {
  const control = event.target;
  if (control.dataset.savedUser && control.value) control.form.elements[control.dataset.savedUser].value = control.value;
  if (control.id === "command-history" && control.value !== "") {
    const saved = collectorProfile.commands[Number(control.value)];
    if (saved) {
      $("#collection-commands").value = saved.text;
      rememberCommandDraft(saved.text);
      flushCommandDraft();
    }
  }
  if (control.dataset.historyField) {
    historyView[control.dataset.historyField] = control.value;
    historyView.page = 0;
    return renderDataChanges();
  }
  if (control.id === "history-kind" || control.id === "history-size") {
    if (control.dataset.historyField) {
    historyView[control.dataset.historyField] = control.value;
    historyView.page = 0;
    return renderDataChanges();
  }
  if (control.id === "history-kind") historyView.kind = control.value;
    else historyView.size = Number(control.value);
    historyView.page = 0;
    renderDataChanges();
  }
});

function dataChangedPage() {
  const history = historyView.tab === "history";
  return title("Change History", "Review inventory changes and restore deleted assets.") +
    '<div class="actions config-tabs" aria-label="Inventory history views">' +
    btn("Change history", "history-tab", history ? "primary" : "", 'data-tab="history" aria-pressed="' + history + '"') +
    btn("Deleted assets", "history-tab", history ? "" : "primary", 'data-tab="deleted" aria-pressed="' + !history + '"') +
    '</div>' + (history ? '<div id="history-metrics" aria-label="All recorded changes"></div><section class="panel"><div class="toolbar history-tools"><div class="search-wrap">' +
      '<input id="history-search" type="search" aria-label="Search changes" class="search" placeholder="Search changes" value="' + esc(historyView.query) + '">' +
      '<select id="history-kind" aria-label="Change status">' + configOptions([["", "All changes"], ...["Added", "Updated", "Deleted", "Duplicate Removed", "Restored"].map(kind => [kind, kind])], historyView.kind) +
      '</select>' + Object.entries(historyFilters).map(([key,label])=>'<select aria-label="'+label+'" data-history-field="'+key+'"><option value="">'+label+'</option></select>').join("")+
      '</div><div class="actions">'+[["since","From"],["until","Through"]].map(([key,label])=>'<label class="field">'+label+'<input type="date" data-history-field="'+key+'" value="'+esc(historyView[key])+'"></label>').join("")+
      btn("Clear filters","history-clear","small")+'</div><small class="muted">Dates include the full local day. For older changes with missing location details, filters use the asset’s current company and site.</small></div><div id="history-results" role="region" aria-label="Inventory changes"></div></section>' : deletedPage());
}

function changeBadge(kind) {
  return badge(kind, {Added: "good", Updated: "warn", Deleted: "bad", "Duplicate Removed": "bad", Restored: "change-restored"}[kind] || "");
}

async function renderDataChanges() {
  if (historyView.tab === "deleted") return renderDeleted();
  const panel = $("#history-results");
  if (!panel) return;
  const current = ++historyView.request;
  try {
    const {request, tab, ...query} = historyView;
    const data = await api("data-changes", query);
    if (!panel.isConnected || current !== historyView.request) return;
    historyView.page = data.page;
    for (const [key,label] of Object.entries(historyFilters)) {
      const select = $('[data-history-field="'+key+'"]');
      const values = new Set(data.options[key]);
      if (historyView[key]) values.add(historyView[key]);
      select.innerHTML = configOptions([["",label], ...[...values].map(v=>[v,v])],historyView[key]);
    }
    const counts = data.counts || {};
    $("#history-metrics").innerHTML=WorkspaceTheme.stats([
      ["Added",counts.Added||0,"sky"],["Updated",counts.Updated||0,"lilac"],
      ["Deleted",(counts.Deleted||0)+(counts["Duplicate Removed"]||0),"rose"],["Restored",counts.Restored||0,"peach"]]);
    const columns = [["label", "Asset"], ["ip", "IP address"], ["kind", "Status"], ["at", "Changed date"], ["via", "Source"]];
    replaceScrolled(panel, '<div class="table-wrap" tabindex="0"><table class="data-table"><thead><tr>' +
      columns.map(([key, label]) => '<th aria-sort="' + (historyView.sort === key ? (historyView.descending ? "descending" : "ascending") : "none") +
        '">' + btn(label, "history-sort", "sort", 'data-key="' + key + '"') + '</th>').join("") +
      '<th>Details</th></tr></thead><tbody>' + data.rows.map(row => '<tr><td>' + esc(row.label) + '</td><td class="mono">' + esc(row.ip || "—") +
      '</td><td>' + changeBadge(row.kind) + '</td><td>' + esc(timeText(row.at) || "—") + '</td><td>' + esc(row.via) +
      '</td><td>' + btn(row.fields + (row.fields === 1 ? " field" : " fields"), "history-details", "small", 'data-id="' + esc(row.id) + '"') + '</td></tr>').join("") +
      '</tbody></table></div>' + (data.rows.length ? "" : empty("No inventory changes match.")) +
      '<footer class="table-foot"><span>' + format(data.total) + ' changes</span><div class="actions">' +
      '<label class="page-size">Rows <select id="history-size" aria-label="Changes per page">' +
      configOptions([["20", "20"], ["50", "50"], ["100", "100"]], String(historyView.size)) +
      '</select></label>' + btn("Previous", "history-page", "small", data.page ? 'data-step="-1"' : "disabled") +
      btn("Next", "history-page", "small", (data.page + 1) * historyView.size < data.total ? 'data-step="1"' : "disabled") + '</div></footer>', "change-history");
  } catch (error) {
    if (panel.isConnected && current === historyView.request) panel.innerHTML = empty(error.message);
  }
}

async function historyAction(action, button) {
  if (action === "history-clear") {
    Object.assign(historyView,{query:"",kind:"",via:"",company:"",site:"",since:"",until:"",page:0});
    return go("deleted",false);
  }
  if (action === "history-tab") {
    historyView.tab = button.dataset.tab;
    return go("deleted", false);
  }
  if (action === "history-sort") {
    historyView.descending = historyView.sort === button.dataset.key ? !historyView.descending : false;
    historyView.sort = button.dataset.key;
    historyView.page = 0;
    return renderDataChanges();
  }
  if (action === "history-page") {
    historyView.page += Number(button.dataset.step);
    return renderDataChanges();
  }
  const record = await api("data-changes", {id: button.dataset.id});
  if (!button.isConnected) return;
  const fields = new Set([...Object.keys(record.before), ...Object.keys(record.after)]);
  const rows = [...fields].map(key => '<tr><td>' + esc(colName(key)) + '</td><td>' + esc(record.before[key] || "—") +
    '</td><td>' + esc(record.after[key] || "—") + '</td></tr>').join("");
  openModal("Inventory change", '<div class="form-stack"><div class="actions">' + changeBadge(record.kind) + '<strong>' +
    esc(record.label) + '</strong><span>' + esc(timeText(record.at)) + '</span></div><div class="table-wrap"><table class="data-table history-details">' +
    '<thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>', btn("Done", "close", "primary"));
}
