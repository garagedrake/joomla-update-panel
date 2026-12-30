(() => {
  "use strict";

  const SEVERITY_META = {
    4: { key: "critical", label: "Kritisk", cls: "sev-critical" },
    3: { key: "high", label: "Hög", cls: "sev-high" },
    2: { key: "moderate", label: "Medel", cls: "sev-moderate" },
    1: { key: "low", label: "Låg", cls: "sev-low" },
    0: { key: "none", label: "Normal", cls: "sev-none" },
  };

  let sites = [];
  let activeFilter = "all";
  let activeSort = "priority";
  let searchQuery = "";
  let checkingAll = false;
  const checkingIds = new Set();
  let pendingDeleteId = null;

  const $ = (id) => document.getElementById(id);

  const elAppVersion = $("app-version");
  const elHeaderMeta = $("header-meta");
  const elSecurityAlert = $("security-alert");
  const elSecurityAlertTitle = $("security-alert-title");
  const elSecurityAlertDetail = $("security-alert-detail");
  const elBanner = $("status-banner");
  const elEmptyState = $("empty-state");
  const elTableWrapper = $("table-wrapper");
  const elTbody = $("sites-tbody");
  const elSearch = $("search-input");
  const elSort = $("sort-select");
  const btnCheckAll = $("btn-check-all");
  const btnDemoToggle = $("btn-demo-toggle");
  const btnThemeToggle = $("btn-theme-toggle");

  const themeMeta = document.querySelector('meta[name="color-scheme"]');
  const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");

  function getSystemScheme() {
    return darkMedia.matches ? "dark" : "light";
  }

  function getStoredScheme() {
    try {
      const val = localStorage.getItem("color-scheme");
      return val === "light" || val === "dark" ? val : null;
    } catch {
      return null;
    }
  }

  function applySchemeToMeta(scheme) {
    if (themeMeta) {
      themeMeta.content = scheme === "light" || scheme === "dark" ? scheme : "light dark";
    }
  }

  function toggleTheme() {
    const metaVal = themeMeta?.content;
    const currentRendered =
      getStoredScheme() ??
      (metaVal === "light" || metaVal === "dark" ? metaVal : getSystemScheme());
    const target = currentRendered === "dark" ? "light" : "dark";
    const system = getSystemScheme();

    if (target === system) {
      try {
        localStorage.removeItem("color-scheme");
      } catch {}
      applySchemeToMeta(null);
    } else {
      try {
        localStorage.setItem("color-scheme", target);
      } catch {}
      applySchemeToMeta(target);
    }
  }

  window.addEventListener("storage", (e) => {
    if (e.key === "color-scheme") {
      applySchemeToMeta(e.newValue === "light" || e.newValue === "dark" ? e.newValue : null);
    }
  });

  const elCountAll = $("count-all");
  const elCountSecurity = $("count-security");
  const elCountUpdates = $("count-updates");
  const elCountError = $("count-error");
  const elCountOk = $("count-ok");

  const siteDialog = $("site-dialog");
  const siteDialogTitle = $("site-dialog-title");
  const siteForm = $("site-form");
  const fieldId = $("field-id");
  const fieldName = $("field-name");
  const fieldUrl = $("field-url");
  const fieldKey = $("field-key");
  const fieldAdminPath = $("field-admin-path");
  const formError = $("form-error");
  const copyFeedback = $("copy-feedback");

  const guideDialog = $("guide-dialog");
  const deleteDialog = $("delete-dialog");
  const deleteDialogText = $("delete-dialog-text");

  // Light-dismiss fallback for browsers without <dialog closedby="any">
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener("pointerup", (e) => {
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    }
  }

  function showBanner(text, type = "info") {
    elBanner.textContent = text;
    elBanner.className = "status-line" + (type === "error" ? " is-error" : type === "ok" ? " is-ok" : "");
    elBanner.hidden = false;
  }

  function hideBanner() {
    elBanner.hidden = true;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatTime(iso) {
    if (!iso) return "ej kollad";
    try {
      const d = new Date(iso);
      return d.toLocaleString("sv-SE", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  }

  function normalizeSec(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(4, Math.trunc(n)));
  }

  function getSiteStatus(site) {
    const check = site.last_check;
    if (!check) return "unchecked";
    return check.status || "error";
  }

  function getSiteMaxSeverity(site) {
    const check = site.last_check;
    if (!check || check.status !== "updates") return 0;
    if (typeof check.max_security_level === "number") {
      return normalizeSec(check.max_security_level);
    }
    let max = check.core?.update_available ? normalizeSec(check.core.security_level) : 0;
    for (const ext of check.extensions || []) {
      const lvl = normalizeSec(ext.security_level);
      if (lvl > max) max = lvl;
    }
    return max;
  }

  function getSiteUpdateItems(site) {
    const check = site.last_check;
    if (!check) return [];
    const items = [];
    if (check.core?.update_available) {
      items.push({
        isCore: true,
        name: "Joomla-kärnan",
        ver: `${check.core.current_version || "?"} → ${check.core.new_version || "?"}`,
        infourl: check.core.infourl || null,
        security_level: normalizeSec(check.core.security_level),
      });
    }
    for (const ext of check.extensions || []) {
      items.push({
        isCore: false,
        name: ext.name || ext.element || "Tillägg",
        ver: `${ext.current_version || "?"} → ${ext.new_version || "?"}`,
        infourl: ext.infourl || null,
        security_level: normalizeSec(ext.security_level),
      });
    }
    items.sort((a, b) => b.security_level - a.security_level || a.name.localeCompare(b.name, "sv"));
    return items;
  }

  function adminUrl(site, query = "") {
    const base = String(site.url || "").replace(/\/+$/, "");
    const path = String(site.admin_path || "administrator").replace(/^\/+|\/+$/g, "");
    return query ? `${base}/${path}/index.php?${query}` : `${base}/${path}/`;
  }

  function renderSeverityTag(level) {
    const meta = SEVERITY_META[normalizeSec(level)] || SEVERITY_META[0];
    return `<span class="sev ${meta.cls}">${meta.label}</span>`;
  }

  function renderAutoUpdateState(check) {
    if (!check || check.status === "error") return "";
    const auto = check.auto_update;
    if (!auto) {
      return `<span class="auto-update-state is-unknown" title="Uppdatera pluginen på sajten för att läsa status för automatiska uppdateringar">Auto: –</span>`;
    }
    const state = auto.state || (auto.enabled === true ? "active" : auto.enabled === false ? "disabled" : "unknown");
    if (state === "active") {
      return `<span class="auto-update-state is-active" title="Automatiska kärnuppdateringar är aktiverade och registrerade i Joomla">Auto: På</span>`;
    }
    if (state === "pending") {
      return `<span class="auto-update-state is-pending" title="Automatiska kärnuppdateringar är påslagna men väntar på registrering i Joomla">Auto: Väntar</span>`;
    }
    if (state === "blocked") {
      return `<span class="auto-update-state is-blocked" title="Automatiska kärnuppdateringar är påslagna men kräver standardkanal (Default) och stabil nivå (Stable)">Auto: Spärrad</span>`;
    }
    if (state === "disabled") {
      return `<span class="auto-update-state is-disabled" title="Automatiska kärnuppdateringar är avstängda i Joomla Update">Auto: Av</span>`;
    }
    return `<span class="auto-update-state is-unknown" title="Kunde inte läsa status för automatiska uppdateringar">Auto: ?</span>`;
  }

  function renderRowStatusBadge(site) {
    const status = getSiteStatus(site);
    if (status === "error") {
      return `<span class="sev sev-err">Fel</span>`;
    }
    if (status === "ok") {
      return `<span class="sev sev-ok">OK</span>`;
    }
    if (status === "updates") {
      return renderSeverityTag(getSiteMaxSeverity(site));
    }
    return `<span class="sev sev-none">Ej kollad</span>`;
  }

  function updateSummary() {
    let securitySites = 0;
    let criticalSites = 0;
    let highSites = 0;
    let updatesCount = 0;
    let okCount = 0;
    let errorCount = 0;
    let totalPending = 0;

    for (const s of sites) {
      const st = getSiteStatus(s);
      const sev = getSiteMaxSeverity(s);
      if (st === "updates") {
        updatesCount++;
        totalPending += getSiteUpdateItems(s).length;
        if (sev >= 3) securitySites++;
        if (sev === 4) criticalSites++;
        if (sev === 3) highSites++;
      } else if (st === "ok") {
        okCount++;
      } else if (st === "error") {
        errorCount++;
      }
    }

    elCountAll.textContent = String(sites.length);
    elCountSecurity.textContent = String(securitySites);
    elCountUpdates.textContent = String(updatesCount);
    elCountError.textContent = String(errorCount);
    elCountOk.textContent = String(okCount);

    const securityTab = document.querySelector('.tab[data-filter="security"]');
    if (securityTab) {
      securityTab.classList.toggle("has-items", securitySites > 0);
    }

    if (sites.length === 0) {
      elHeaderMeta.textContent = "Inga sajter registrerade";
    } else {
      elHeaderMeta.textContent = `${sites.length} sajter · ${totalPending} väntande uppdateringar`;
    }

    if (securitySites > 0) {
      const parts = [];
      if (criticalSites > 0) parts.push(`${criticalSites} kritisk`);
      if (highSites > 0) parts.push(`${highSites} hög`);
      elSecurityAlertTitle.textContent = `Säkerhetsvarning (${parts.join(", ")})`;
      elSecurityAlertDetail.textContent =
        securitySites === 1
          ? "1 sajt har en säkerhetsuppdatering som bör åtgärdas snarast."
          : `${securitySites} sajter har säkerhetsuppdateringar med hög eller kritisk nivå.`;
      elSecurityAlert.hidden = false;
    } else {
      elSecurityAlert.hidden = true;
    }

    btnCheckAll.disabled = checkingAll || sites.length === 0;

    const hasDemo = sites.some((s) => s.demo);
    btnDemoToggle.textContent = hasDemo ? "Rensa demo" : "Ladda demo";
  }

  function matchesFilters(site) {
    const status = getSiteStatus(site);
    const maxSev = getSiteMaxSeverity(site);

    if (activeFilter === "security") {
      if (status !== "updates" || maxSev < 3) return false;
    } else if (activeFilter !== "all" && status !== activeFilter) {
      return false;
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const hay = [
        site.name,
        site.url,
        site.last_check?.core?.current_version || "",
        site.last_check?.yootheme?.current_version ? `yootheme ${site.last_check.yootheme.current_version}` : "",
        ...(site.last_check?.extensions || []).map((e) => `${e.name} ${e.element}`),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function priorityRank(site) {
    const st = getSiteStatus(site);
    if (st === "updates") {
      const sev = getSiteMaxSeverity(site);
      // Higher severity first: 4 -> 0, 3 -> 1, 2 -> 2, 1 -> 3, 0 -> 4
      return 4 - sev;
    }
    if (st === "error") return 5;
    if (st === "unchecked") return 6;
    return 7; // ok
  }

  function sortSites(list) {
    const copy = [...list];
    if (activeSort === "name") {
      copy.sort((a, b) => a.name.localeCompare(b.name, "sv"));
    } else if (activeSort === "updates") {
      copy.sort((a, b) => {
        const diff = getSiteUpdateItems(b).length - getSiteUpdateItems(a).length;
        if (diff !== 0) return diff;
        return priorityRank(a) - priorityRank(b) || a.name.localeCompare(b.name, "sv");
      });
    } else {
      // priority: critical -> high -> moderate -> low -> normal update -> error -> unchecked -> ok
      copy.sort((a, b) => {
        const pDiff = priorityRank(a) - priorityRank(b);
        if (pDiff !== 0) return pDiff;
        const uDiff = getSiteUpdateItems(b).length - getSiteUpdateItems(a).length;
        if (uDiff !== 0) return uDiff;
        return a.name.localeCompare(b.name, "sv");
      });
    }
    return copy;
  }

  function setFilter(filterName) {
    activeFilter = filterName;
    document.querySelectorAll(".tab[data-filter]").forEach((t) => {
      const active = t.dataset.filter === filterName;
      t.classList.toggle("is-active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    render();
  }

  function render() {
    updateSummary();

    if (sites.length === 0) {
      elEmptyState.hidden = false;
      elTableWrapper.hidden = true;
      return;
    }

    elEmptyState.hidden = true;
    elTableWrapper.hidden = false;

    const visible = sortSites(sites.filter(matchesFilters));

    if (visible.length === 0) {
      elTbody.innerHTML = `
        <tr>
          <td colspan="7" style="text-align:center;color:var(--muted);padding:2rem;">
            Inga sajter matchar valt filter eller sökning.
          </td>
        </tr>`;
      return;
    }

    elTbody.innerHTML = visible
      .map((site) => {
        const check = site.last_check;
        const status = getSiteStatus(site);
        const maxSev = getSiteMaxSeverity(site);
        const isBusy = checkingAll || checkingIds.has(site.id);

        let rowClass = "row-unchecked";
        if (status === "updates") rowClass = `row-sev-${maxSev}`;
        else if (status === "error") rowClass = "row-error";
        else if (status === "ok") rowClass = "row-ok";

        // Core cell
        let coreHtml = `<span class="ver-diff is-ok">–</span>`;
        if (check?.core) {
          const cur = escapeHtml(check.core.current_version || "?");
          const autoHtml = renderAutoUpdateState(check);
          if (check.core.update_available) {
            const nxt = escapeHtml(check.core.new_version || "?");
            const coreSev = normalizeSec(check.core.security_level);
            coreHtml = `
              <div class="core-cell">
                <span class="ver-diff is-update">${cur} → ${nxt}</span>
                ${coreSev > 0 ? renderSeverityTag(coreSev) : ""}
                ${autoHtml}
              </div>`;
          } else {
            coreHtml = `
              <div class="core-cell">
                <span class="ver-diff is-ok">${cur}</span>
                ${autoHtml}
              </div>`;
          }
        }

        // YOOtheme cell
        let yoothemeHtml = `<span class="ver-diff is-ok" title="Ej kontrollerad ännu">–</span>`;
        if (check && status !== "error") {
          const yt = check.yootheme;
          if (yt && yt.installed) {
            const cur = escapeHtml(yt.current_version || "?");
            const srcHint = yt.source === "fallback"
              ? ` title="Läste YOOtheme från sajten (uppdatera pluginen för direkt avläsning från Joomla)"`
              : "";
            if (yt.update_available && yt.new_version) {
              const nxt = escapeHtml(yt.new_version);
              const ytSev = normalizeSec(yt.security_level);
              yoothemeHtml = `
                <div class="core-cell"${srcHint}>
                  <span class="ver-diff is-update">${cur} → ${nxt}</span>
                  ${ytSev > 0 ? renderSeverityTag(ytSev) : ""}
                </div>`;
            } else {
              yoothemeHtml = `
                <div class="core-cell"${srcHint}>
                  <span class="ver-diff is-ok">${cur}</span>
                </div>`;
            }
          } else if (yt && yt.installed === false) {
            yoothemeHtml = `<span class="ver-diff is-ok" title="YOOtheme Pro är inte installerat på sajten">–</span>`;
          } else {
            yoothemeHtml = `<span class="ver-diff is-ok" title="Kör en ny kontroll för att läsa YOOtheme-version">–</span>`;
          }
        }

        // Updates ledger cell
        let updatesHtml = `<span class="all-clear">Inte kontrollerad ännu</span>`;
        if (status === "error") {
          updatesHtml = `<p class="error-text">${escapeHtml(check?.error || "Kunde inte hämta status.")}</p>`;
        } else if (check) {
          const items = getSiteUpdateItems(site);
          if (items.length === 0) {
            updatesHtml = `<span class="all-clear">Inga väntande uppdateringar</span>`;
          } else {
            updatesHtml = `<ul class="update-ledger">${items
              .map((it) => {
                const isPriority = it.security_level >= 3;
                const infoAnchor = it.infourl
                  ? `<a class="info-link" href="${escapeHtml(it.infourl)}" target="_blank" rel="noopener noreferrer">info ↗</a>`
                  : "";
                return `
                  <li class="update-row${isPriority ? " is-priority" : ""}">
                    <span>${renderSeverityTag(it.security_level)}</span>
                    <span class="update-name-wrap">
                      <span class="update-name">${escapeHtml(it.name)}</span>
                      ${infoAnchor}
                    </span>
                    <span class="update-ver">${escapeHtml(it.ver)}</span>
                  </li>`;
              })
              .join("")}</ul>`;
          }

          if (check.warning) {
            updatesHtml += `<p class="warning-text">Obs: ${escapeHtml(check.warning)}</p>`;
          }
        }

        // SSL warning inline in metadata line
        let sslHtml = "";
        if (typeof check?.ssl_days_left === "number" && check.ssl_days_left <= 21) {
          const sslCls = check.ssl_days_left <= 7 ? "ssl-crit" : "ssl-warn";
          sslHtml = `<span class="${sslCls}">SSL: ${check.ssl_days_left} d kvar</span>`;
        }

        const hasCoreUpdate = Boolean(check?.core?.update_available);
        const coreSev = normalizeSec(check?.core?.security_level);
        const extItems = check?.extensions || [];
        const extMaxSev = extItems.reduce((m, e) => Math.max(m, normalizeSec(e.security_level)), 0);

        const coreBtnClass = !hasCoreUpdate
          ? "btn-text"
          : coreSev >= 4
            ? "btn-link-critical"
            : coreSev === 3
              ? "btn-link-high"
              : "btn-link-emphasis";

        const extBtnClass =
          extItems.length === 0
            ? "btn-text"
            : extMaxSev >= 4
              ? "btn-link-critical"
              : extMaxSev === 3
                ? "btn-link-high"
                : "btn-link-emphasis";

        const joomlaUpdateHref = escapeHtml(adminUrl(site, "option=com_joomlaupdate"));
        const extUpdateHref = escapeHtml(adminUrl(site, "option=com_installer&view=update"));
        const adminHref = escapeHtml(adminUrl(site));

        return `
          <tr class="${rowClass}" data-site-id="${escapeHtml(site.id)}">
            <td class="col-severity">${renderRowStatusBadge(site)}</td>
            <th scope="row" class="col-site">
              <div class="site-name-row">
                <span class="site-name">${escapeHtml(site.name)}</span>
                ${site.demo ? `<span class="demo-tag">[demo]</span>` : ""}
              </div>
              <a class="site-url" href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(site.url)}
              </a>
              <div class="site-meta">
                <span>${escapeHtml(formatTime(check?.checked_at))}</span>
                ${check?.php_version ? `<span>PHP ${escapeHtml(check.php_version)}</span>` : ""}
                ${sslHtml}
              </div>
            </th>
            <td class="col-core">${coreHtml}</td>
            <td class="col-yootheme">${yoothemeHtml}</td>
            <td class="col-updates">${updatesHtml}</td>
            <td class="col-links">
              <div class="link-group">
                <a class="btn btn-sm ${coreBtnClass}" href="${joomlaUpdateHref}" target="_blank" rel="noopener noreferrer">Joomla</a>
                <a class="btn btn-sm ${extBtnClass}" href="${extUpdateHref}" target="_blank" rel="noopener noreferrer">Tillägg${extItems.length > 0 ? ` (${extItems.length})` : ""}</a>
                <a class="btn btn-sm btn-text" href="${adminHref}" target="_blank" rel="noopener noreferrer">Admin</a>
              </div>
            </td>
            <td class="col-actions">
              <div class="action-group">
                <button type="button" class="btn btn-sm btn-secondary ${isBusy ? "is-spinning" : ""}" data-action="check" data-id="${escapeHtml(site.id)}" ${isBusy ? "disabled" : ""}>
                  ${isBusy ? "Kollar" : "Kolla"}
                </button>
                <button type="button" class="btn btn-sm btn-text" data-action="edit" data-id="${escapeHtml(site.id)}">Redigera</button>
                <button type="button" class="btn btn-sm btn-text" data-action="delete" data-id="${escapeHtml(site.id)}">Ta bort</button>
              </div>
            </td>
          </tr>`;
      })
      .join("");
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Fel (${res.status})`);
    }
    return data;
  }

  async function loadSites() {
    try {
      const data = await api("/api/sites");
      if (data.version && elAppVersion) {
        elAppVersion.textContent = `v${data.version}`;
      }
      sites = data.sites || [];
      render();
    } catch (err) {
      showBanner(`Kunde inte läsa sajtlistan: ${err.message}`, "error");
    }
  }

  async function checkAllSites() {
    if (checkingAll || sites.length === 0) return;
    checkingAll = true;
    btnCheckAll.classList.add("is-spinning");
    btnCheckAll.querySelector(".btn-label").textContent = "Kontrollerar…";
    hideBanner();
    render();

    try {
      const data = await api("/api/check", { method: "POST" });
      sites = data.sites || [];
      const secCount = sites.filter((s) => getSiteStatus(s) === "updates" && getSiteMaxSeverity(s) >= 3).length;
      const updCount = sites.filter((s) => getSiteStatus(s) === "updates").length;
      if (secCount > 0) {
        showBanner(`Kontroll klar: ${secCount} sajt(er) har säkerhetsuppdateringar med hög eller kritisk nivå.`, "error");
      } else if (updCount > 0) {
        showBanner(`Kontroll klar: ${updCount} av ${sites.length} sajter har väntande uppdateringar.`);
      } else {
        showBanner(`Kontroll klar: samtliga ${sites.length} sajter är uppdaterade.`, "ok");
      }
    } catch (err) {
      showBanner(`Kunde inte kontrollera sajterna: ${err.message}`, "error");
    } finally {
      checkingAll = false;
      btnCheckAll.classList.remove("is-spinning");
      btnCheckAll.querySelector(".btn-label").textContent = "Kontrollera alla";
      render();
    }
  }

  async function checkOneSite(id) {
    if (checkingIds.has(id)) return;
    checkingIds.add(id);
    hideBanner();
    render();
    try {
      const data = await api(`/api/check/${encodeURIComponent(id)}`, { method: "POST" });
      sites = data.sites || [];
    } catch (err) {
      showBanner(`Kunde inte kontrollera sajten: ${err.message}`, "error");
    } finally {
      checkingIds.delete(id);
      render();
    }
  }

  async function openSiteDialog(site = null) {
    formError.hidden = true;
    copyFeedback.textContent = "Klistra in samma nyckel i pluginen Ajax - Update Panel i Joomla.";

    if (site) {
      siteDialogTitle.textContent = "Redigera sajt";
      fieldId.value = site.id;
      fieldName.value = site.name || "";
      fieldUrl.value = site.url || "";
      fieldKey.value = site.key || "";
      fieldAdminPath.value = site.admin_path || "administrator";
    } else {
      siteDialogTitle.textContent = "Lägg till sajt";
      fieldId.value = "";
      fieldName.value = "";
      fieldUrl.value = "";
      fieldAdminPath.value = "administrator";
      try {
        const gen = await api("/api/generate-key");
        fieldKey.value = gen.key || "";
      } catch {
        fieldKey.value = "";
      }
    }

    siteDialog.showModal();
  }

  async function loadDemoData() {
    try {
      const data = await api("/api/demo/load", { method: "POST" });
      sites = data.sites || [];
      showBanner("Demo-data laddad (6 test-sajter med kritisk, hög, medel, låg och normal uppdateringsnivå).", "ok");
      render();
    } catch (err) {
      showBanner(`Kunde inte ladda demo-data: ${err.message}`, "error");
    }
  }

  async function clearDemoData() {
    try {
      const data = await api("/api/demo/clear", { method: "POST" });
      sites = data.sites || [];
      showBanner("Demo-sajter borttagna. Eventuella riktiga sajter ligger kvar.");
      render();
    } catch (err) {
      showBanner(`Kunde inte rensa demo-data: ${err.message}`, "error");
    }
  }

  // Event bindings
  $("btn-add-site").addEventListener("click", () => openSiteDialog(null));
  if (btnThemeToggle) {
    btnThemeToggle.addEventListener("click", toggleTheme);
  }
  $("btn-empty-add").addEventListener("click", () => openSiteDialog(null));
  $("btn-empty-demo").addEventListener("click", loadDemoData);
  $("btn-open-guide").addEventListener("click", () => guideDialog.showModal());
  $("btn-empty-guide").addEventListener("click", () => guideDialog.showModal());
  $("btn-filter-security").addEventListener("click", () => setFilter("security"));

  btnDemoToggle.addEventListener("click", () => {
    if (sites.some((s) => s.demo)) {
      clearDemoData();
    } else {
      loadDemoData();
    }
  });
  btnCheckAll.addEventListener("click", checkAllSites);

  $("btn-close-site-dialog").addEventListener("click", () => siteDialog.close());
  $("btn-cancel-site").addEventListener("click", () => siteDialog.close());

  $("btn-gen-key").addEventListener("click", async () => {
    try {
      const gen = await api("/api/generate-key");
      fieldKey.value = gen.key || "";
      copyFeedback.textContent = "Ny nyckel skapad. Kopiera den till Joomla-pluginen.";
    } catch {
      copyFeedback.textContent = "Kunde inte skapa nyckel.";
    }
  });

  $("btn-copy-key").addEventListener("click", async () => {
    const val = fieldKey.value.trim();
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      copyFeedback.textContent = "Nyckeln kopierad till urklipp.";
    } catch {
      fieldKey.select();
      copyFeedback.textContent = "Markera och tryck Ctrl+C för att kopiera nyckeln.";
    }
  });

  siteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    formError.hidden = true;

    const id = fieldId.value.trim();
    const payload = {
      name: fieldName.value.trim(),
      url: fieldUrl.value.trim(),
      key: fieldKey.value.trim(),
      admin_path: fieldAdminPath.value.trim() || "administrator",
    };

    try {
      const data = id
        ? await api(`/api/sites/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(payload) })
        : await api("/api/sites", { method: "POST", body: JSON.stringify(payload) });

      sites = data.sites || [];
      siteDialog.close();
      render();

      if (!id && data.site?.id) {
        checkOneSite(data.site.id);
      }
    } catch (err) {
      formError.textContent = err.message;
      formError.hidden = false;
    }
  });

  deleteDialog.addEventListener("close", async () => {
    const choice = deleteDialog.returnValue;
    deleteDialog.returnValue = "";
    const targetId = pendingDeleteId;
    pendingDeleteId = null;

    if (choice !== "confirm" || !targetId) return;

    try {
      const data = await api(`/api/sites/${encodeURIComponent(targetId)}`, { method: "DELETE" });
      sites = data.sites || [];
      render();
    } catch (err) {
      showBanner(`Kunde inte ta bort sajten: ${err.message}`, "error");
    }
  });

  elTbody.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    const site = sites.find((s) => s.id === id);
    if (!site) return;

    if (action === "check") {
      checkOneSite(id);
    } else if (action === "edit") {
      openSiteDialog(site);
    } else if (action === "delete") {
      pendingDeleteId = id;
      deleteDialogText.textContent = `Vill du ta bort "${site.name}" ur din lokala lista? Själva webbplatsen påverkas inte.`;
      deleteDialog.showModal();
    }
  });

  document.querySelectorAll(".tab[data-filter]").forEach((tab) => {
    tab.addEventListener("click", () => setFilter(tab.dataset.filter));
  });

  elSort.addEventListener("change", () => {
    activeSort = elSort.value;
    render();
  });

  elSearch.addEventListener("input", () => {
    searchQuery = elSearch.value.trim();
    render();
  });

  loadSites();
})();
