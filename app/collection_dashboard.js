"use strict";

const dashboardCompanies = new Map([["or", "OR"], ["ptt", "PTT"]]);
const dashboardStatuses = {Collected: "Success", Failed: "Failed", Skipped: "Skipped", Never: "No Collection History"};
const dashboardColumns = {hostname: "Hostname", company: "Company", site: "Site", status: "Latest Result", time: "Date and Time", detail: "Failure reason"};
const dashboardPercent = new Intl.NumberFormat("en-US", {style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1});
let dashboardRows = [];

function collectionDashboardPage() {
  const settings = tableSettings.dashboard;
  const options = (entries, selected) => entries.map(([key, label]) =>
    `<option value="${esc(key)}"${key === selected ? " selected" : ""}>${esc(label)}</option>`).join("");
  return title("Config Collection Dashboard", "Latest configuration collection results for OR and PTT assets.") + `
    <div class="collection-dashboard">
      <section id="dashboard-summary" class="dashboard-metrics" aria-label="OR and PTT overview"></section>
      <section aria-labelledby="dashboard-companies-title">
        <div class="dashboard-section-heading"><h2 id="dashboard-companies-title">Results by Company</h2><p>Component rows are excluded from network device counts.</p></div>
        <div id="dashboard-companies" class="dashboard-companies"></div>
      </section>
      <section class="panel" aria-labelledby="dashboard-details" id="dashboard-device-panel">
        <div class="toolbar dashboard-toolbar">
          <h2 id="dashboard-details" tabindex="-1">Device Results</h2>
          <div class="dashboard-filters">
            <input type="search" data-table-search="dashboard" placeholder="Search hostname or site" aria-label="Search hostname or site" value="${esc(settings.query)}">
            <select data-result-filter="company" data-key="dashboard" aria-label="Filter by company">${options([["", "All companies"], ...[...dashboardCompanies.values()].map(name => [name, name])], settings.company)}</select>
            <select data-result-filter="status" data-key="dashboard" aria-label="Filter by latest result">${options([["", "All statuses"], ...Object.entries(dashboardStatuses)], settings.status)}</select>
          </div>
        </div>
        <div class="table-wrap dashboard-table" tabindex="0" aria-label="Scrollable device results">
          <table class="data-table" data-columns="dashboard"><thead id="dashboard-head"></thead><tbody id="dashboard-body"></tbody></table>
        </div>
        <footer id="dashboard-pager" class="table-foot"></footer>
      </section>
      <p class="small muted">Each asset is counted once by its latest result. Skipped results are recorded from version 0.6.6.</p>
    </div>`;
}

function dashboardDevice(asset, company) {
  const attempt = state.collectionById.get(asset.id);
  const skipped = state.collectionSkipsById.get(asset.id);
  const latest = skipped && (!attempt || Date.parse(skipped.time) > Date.parse(attempt.time)) ? skipped : attempt;
  const ip = (asset.values["IP Address"] ?? "").trim();
  const result = latest?.ip === ip && Object.hasOwn(dashboardStatuses, latest.status) ? latest : null;
  return {asset, detail: result?.status === "Failed" ? result.detail || "Reason unavailable for this attempt" : "",
    hostname: asset.values.Hostname || ip || "Unnamed asset", company, site: asset.values.Site || "",
    status: result?.status ?? "Never", time: result?.time ?? "", timestamp: Date.parse(result?.time) || 0};
}

function dashboardTally(rows) {
  const counts = {Collected: 0, Failed: 0, Skipped: 0, Never: 0};
  for (const row of rows) counts[row.status]++;
  return counts;
}

function dashboardRatio(count, total) {
  return total ? dashboardPercent.format(count / total) : "—";
}

function dashboardStatus(status) {
  return `<span class="dashboard-status" data-dashboard-result="${status}"><span aria-hidden="true" class="dot"></span>${dashboardStatuses[status]}</span>`;
}

function dashboardMetric(label, count, detail, status = "") {
  return `<button type="button" class="panel dashboard-metric" data-action="dashboard-filter" data-company="" data-status="${status}" data-dashboard-result="${status}">
    <span class="dashboard-label"><span aria-hidden="true" class="dot"></span>${label} <span class="metric-arrow" aria-hidden="true">↘</span></span>
    <span class="dashboard-metric-value"><strong>${format(count)}</strong><span>${detail}</span></span>
  </button>`;
}

function dashboardCompanyCard(company, rows) {
  const counts = dashboardTally(rows);
  const total = rows.length;
  const segments = Object.entries(counts).filter(([, count]) => count > 0).map(([status]) =>
    `<span data-dashboard-result="${status}" data-segment="${counts[status]}"></span>`).join("");
  return `<article class="panel dashboard-company" aria-labelledby="dashboard-company-${company}">
    <header><h3 id="dashboard-company-${company}">${company}</h3><span>${format(total)} assets</span>
      ${btn(`View ${company} devices`, "dashboard-filter", "small", `data-company="${company}" data-status=""`)}</header>
    <div class="dashboard-coverage"><span>Collected from ${format(counts.Collected)} of ${format(total)} devices</span>
      <strong data-dashboard-result="Collected">${dashboardRatio(counts.Collected, total)}</strong></div>
    <div class="dashboard-bar" aria-hidden="true">${segments}</div>
    <div class="dashboard-breakdown">${Object.entries(dashboardStatuses).map(([status, label]) => {
      const count = counts[status];
      const percent = dashboardRatio(count, total);
      return `<button type="button" data-action="dashboard-filter" data-company="${company}" data-status="${status}" data-dashboard-result="${status}"
        aria-label="View ${company} devices with ${label} (${format(count)} devices)">
        ${dashboardStatus(status)}<strong>${format(count)}</strong><span>${percent}</span>
      </button>`;
    }).join("")}</div>
  </article>`;
}

function refreshCollectionDashboard() {
  const byCompany = new Map([...dashboardCompanies.values()].map(company => [company, []]));
  for (const asset of state.inventory.assets) {
    const company = dashboardCompanies.get(fold(asset.values.Company));
    if (!asset.demo && company && !RoleUI.component(asset.id)) byCompany.get(company).push(dashboardDevice(asset, company));
  }
  dashboardRows = [...byCompany.values()].flat();
  const counts = dashboardTally(dashboardRows);
  const total = dashboardRows.length;
  const focused = document.activeElement;
  $("#dashboard-summary").innerHTML = dashboardMetric("Network devices", RoleUI.ready()?total:"—", RoleUI.ready()?"OR + PTT":"Awaiting roles") + Object.entries(dashboardStatuses).map(([status, label]) =>
    dashboardMetric(label, counts[status], dashboardRatio(counts[status], total), status)).join("");
  $("#dashboard-companies").innerHTML = [...byCompany].map(([company, rows]) => dashboardCompanyCard(company, rows)).join("");
  for (const segment of $$("[data-segment]", $("#dashboard-companies"))) segment.style.flexGrow = segment.dataset.segment;
  if (focused.dataset.action === "dashboard-filter" && !focused.isConnected) {
    $$('[data-action="dashboard-filter"]', view).find(button =>
      button.dataset.company === focused.dataset.company && button.dataset.status === focused.dataset.status)?.focus({preventScroll: true});
  }
  renderDashboardRows();
}

function renderDashboardRows() {
  const settings = tableSettings.dashboard;
  for (const control of $$('[data-action="dashboard-filter"]',view)) {
    control.setAttribute("aria-pressed",String(control.dataset.status === settings.status && control.dataset.company === settings.company));
  }
  const query = fold(settings.query);
  const rows = dashboardRows.filter(row => (!settings.company || row.company === settings.company) &&
    (!settings.status || row.status === settings.status) && (!query || fold(row.hostname).includes(query) || fold(row.site).includes(query)));
  const sort = settings.sort;
  const direction = settings.descending ? -1 : 1;
  const sortLabel = row => sort === "status" ? dashboardStatuses[row.status] : row[sort];
  rows.sort((a, b) => {
    // Keep devices without a result below dated results in either time order.
    if (sort === "time" && (!a.time || !b.time)) return Number(!a.time) - Number(!b.time) || rowCollator.compare(a.hostname, b.hostname);
    const order = sort === "time" ? a.timestamp - b.timestamp : rowCollator.compare(sortLabel(a), sortLabel(b));
    return direction * order || rowCollator.compare(a.hostname, b.hostname);
  });
  const page = pageRows(rows, "dashboard");
  const head = $("#dashboard-head");
  if (head.dataset.order !== `${sort}:${direction}`) {
    head.innerHTML = `<tr>${Object.entries(dashboardColumns).map(([key, label]) => sortHead("dashboard", key, label)).join("")}${columnHead("DashboardActions","Actions")}</tr>`;
    head.dataset.order = `${sort}:${direction}`;
    applyColumnWidths(head.closest("table"), "dashboard");
  }
  const body = $("#dashboard-body");
  const rowHtml = row => `<tr><td class="cell" title="${esc(row.hostname)}"><strong>${esc(row.hostname)}</strong></td><td>${row.company}</td>
    <td class="cell" title="${esc(row.site)}">${esc(row.site || "—")}</td><td>${dashboardStatus(row.status)}</td><td>${esc(timeText(row.time) || "—")}</td>
    <td class="cell" title="${esc(row.detail)}">${esc(row.detail || "—")}</td>
    <td><div class="dashboard-links">${row.status==="Failed"?btn("Retry","open-collector","small",'data-asset="'+esc(row.asset.id)+'" title="Review this target in Config Collector"'):""}
      ${btn("View Analysis","config-open","small",'data-asset="'+esc(row.asset.id)+'" '+
        (savedSnapshots.has(row.asset.id+"|"+row.asset.values["IP Address"])?'title="Open saved configuration"':'disabled title="No saved snapshot for this address"'))}</div></td></tr>`;
  const before = rows.length ? "" : `<tr><td colspan="7">${empty(dashboardRows.length ? "No devices match your filters." : "No OR or PTT assets in inventory.")}</td></tr>`;
  displayRows(body, page.rows, rowHtml, 7, "dashboard", before);
  const foot = $("#dashboard-pager");
  const pagination = pager("dashboard", page, "devices");
  if (foot.innerHTML !== pagination) foot.innerHTML = pagination;
}

function selectDashboardResults(company, status) {
  Object.assign(tableSettings.dashboard, {company, status, query: "", page: 0});
  $('[data-key="dashboard"][data-result-filter="company"]').value = company;
  $('[data-key="dashboard"][data-result-filter="status"]').value = status;
  $('[data-table-search="dashboard"]').value = "";
  redrawTable("dashboard", true);
  const heading = $("#dashboard-details");
  heading.focus({preventScroll: true});
  heading.scrollIntoView({block: "nearest"});
}
