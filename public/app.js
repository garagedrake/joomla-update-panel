(() => {
  "use strict";

  let sites = [];
  let activeFilter = "all";
  let searchQuery = "";
  let checkingAll = false;
  const checkingIds = new Set();
  let pendingDeleteId = null;

  const $ = (id) => document.getElementById(id);

  const elStatTotal = $("stat-total");
  const elStatUpdates = $("stat-updates");
  const elStatOk = $("stat-ok");
  const elStatError = $("stat-error");
  const elBanner = $("status-banner");
  const elEmptyState = $("empty-state");
  const elTableWrapper = $("table-wrapper");
  const elTbody = $("sites-tbody");
  const elSearch = $("search-input");
  const btnCheckAll = $("btn-check-all");
  const btnDemoToggle = $("btn-demo-toggle");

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
    elBanner.className = "banner" + (type === "error" ? " is-error" : type === "ok" ? " is-ok" : "");
    elBanner.hidden = false;
  }

  function hideBanner() {
    elBanner.hidden = true;
  }

  function formatTime(iso) {
    if (!iso) return "Ej kontrollerad";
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

  function escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function getSiteStatus(site) {
    const check = site.last_check;
    if (!check) return "unchecked";
    return check.status || "error";
  }

  function adminUrl(site, query = "") {
    const base = String(site.url || "").replace(/\/+$/, "");
    const path = String(site.admin_path || "administrator").replace(/^\/+|\/+$/g, "");
    return query ? `${base}/${path}/index.php?${query}` : `${base}/${path}/`;
  }

  function updateSummary() {
    let updatesCount = 0;
    let okCount = 0;
    let errorCount = 0;

    for (const s of sites) {
      const st = getSiteStatus(s);
      if (st === "updates") updatesCount++;
      else if (st === "ok") okCount++;
      else if (st === "error") errorCount++;
    }

    elStatTotal.textContent = String(sites.length);
    elStatUpdates.textContent = String(updatesCount);
    elStatOk.textContent = String(okCount);
    elStatError.textContent = String(errorCount);
    btnCheckAll.disabled = checkingAll || sites.length === 0;

    const hasDemo = sites.some((s) => s.demo);
    btnDemoToggle.textContent = hasDemo ? "Rensa demo-data" : "Ladda demo-data";
  }

  function matchesFilters(site) {
    const status = getSiteStatus(site);
    if (activeFilter !== "all" && status !== activeFilter) {
      return false;
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const hay = [
        site.name,
        site.url,
        ...(site.last_check?.extensions || []).map((e) => `${e.name} ${e.element}`),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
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

    const visible = sites.filter(matchesFilters);

    if (visible.length === 0) {
      elTbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align:center;color:var(--muted);padding:2rem;">
            Inga sajter matchar valt filter eller sökning.
          </td>
        </tr>`;
      return;
    }

    elTbody.innerHTML = visible
      .map((site) => {
        const check = site.last_check;
        const status = getSiteStatus(site);
        const isBusy = checkingAll || checkingIds.has(site.id);
        const dotClass =
          status === "ok" ? "is-ok" : status === "updates" ? "is-updates" : status === "error" ? "is-error" : "";

        // Joomla core cell
        let coreHtml = `<span class="badge badge-muted">Ej kollad</span>`;
        if (check && check.core) {
          const cur = escapeHtml(check.core.current_version || "?");
          if (check.core.update_available) {
            const nxt = escapeHtml(check.core.new_version || "?");
            coreHtml = `<span class="badge badge-warn">Joomla ${cur} → ${nxt}</span>`;
          } else {
            coreHtml = `<span class="badge badge-ok">Joomla ${cur} ✓</span>`;
          }
        } else if (status === "error") {
          coreHtml = `<span class="badge badge-err">Fel</span>`;
        }

        // Pending updates cell
        let updatesHtml = `<span class="badge badge-muted">Klicka "Kontrollera"</span>`;
        if (status === "error") {
          updatesHtml = `<p class="error-text">${escapeHtml(check?.error || "Kunde inte hämta status.")}</p>`;
        } else if (check) {
          const items = [];
          if (check.core?.update_available) {
            items.push({
              name: "Joomla-kärnan",
              ver: `${check.core.current_version} → ${check.core.new_version}`,
            });
          }
          for (const ext of check.extensions || []) {
            items.push({
              name: ext.name || ext.element,
              ver: `${ext.current_version} → ${ext.new_version}`,
            });
          }

          if (items.length === 0) {
            updatesHtml = `<span class="badge badge-ok">Allt uppdaterat ✓</span>`;
          } else {
            updatesHtml = `<ul class="update-list">${items
              .map(
                (it) => `
                  <li class="update-item">
                    <span class="update-item-name">${escapeHtml(it.name)}</span>
                    <span class="update-item-ver">${escapeHtml(it.ver)}</span>
                  </li>`
              )
              .join("")}</ul>`;
          }

          if (check.warning) {
            updatesHtml += `<p class="warning-text">Obs: ${escapeHtml(check.warning)}</p>`;
          }
        }

        // SSL badge if expiring soon (< 21 days)
        let sslBadge = "";
        if (typeof check?.ssl_days_left === "number" && check.ssl_days_left <= 21) {
          const cls = check.ssl_days_left <= 7 ? "badge-err" : "badge-warn";
          sslBadge = `<span class="badge ${cls}">SSL: ${check.ssl_days_left} d kvar</span>`;
        }

        const hasCoreUpdate = Boolean(check?.core?.update_available);
        const extCount = (check?.extensions || []).length;

        const joomlaUpdateHref = escapeHtml(adminUrl(site, "option=com_joomlaupdate"));
        const extUpdateHref = escapeHtml(adminUrl(site, "option=com_installer&view=update"));
        const adminHref = escapeHtml(adminUrl(site));

        return `
          <tr data-site-id="${escapeHtml(site.id)}">
            <th scope="row">
              <div class="site-title">
                <span class="status-dot ${dotClass}" aria-hidden="true"></span>
                <span>${escapeHtml(site.name)}</span>
                ${site.demo ? `<span class="badge badge-demo">Demo</span>` : ""}
              </div>
              <a class="site-url" href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(site.url)}
              </a>
              <div class="site-meta">
                <span>Kollad: ${escapeHtml(formatTime(check?.checked_at))}</span>
                ${check?.php_version ? `<span>• PHP ${escapeHtml(check.php_version)}</span>` : ""}
                ${sslBadge}
              </div>
            </th>
            <td>${coreHtml}</td>
            <td>${updatesHtml}</td>
            <td>
              <div class="link-stack">
                <a class="btn btn-sm ${hasCoreUpdate ? "btn-warn-link" : "btn-ghost"}" href="${joomlaUpdateHref}" target="_blank" rel="noopener noreferrer">
                  Joomla-uppdatering
                </a>
                <a class="btn btn-sm ${extCount > 0 ? "btn-warn-link" : "btn-ghost"}" href="${extUpdateHref}" target="_blank" rel="noopener noreferrer">
                  Tillägg${extCount > 0 ? ` (${extCount})` : ""}
                </a>
                <a class="btn btn-sm btn-ghost" href="${adminHref}" target="_blank" rel="noopener noreferrer">
                  Admin
                </a>
              </div>
            </td>
            <td>
              <div class="action-stack">
                <button type="button" class="btn btn-sm btn-secondary ${isBusy ? "is-spinning" : ""}" data-action="check" data-id="${escapeHtml(site.id)}" ${isBusy ? "disabled" : ""}>
                  ${isBusy ? "Kollar…" : "Kontrollera"}
                </button>
                <button type="button" class="btn btn-sm btn-ghost" data-action="edit" data-id="${escapeHtml(site.id)}">
                  Redigera
                </button>
                <button type="button" class="btn btn-sm btn-ghost" data-action="delete" data-id="${escapeHtml(site.id)}">
                  Ta bort
                </button>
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
      const withUpdates = sites.filter((s) => getSiteStatus(s) === "updates").length;
      if (withUpdates > 0) {
        showBanner(`Kontroll klar: ${withUpdates} av ${sites.length} sajter har väntande uppdateringar.`);
      } else {
        showBanner(`Kontroll klar: alla ${sites.length} sajter kontrollerade.`, "ok");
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
      showBanner("Demo-data laddad (6 test-sajter). Du kan klicka Kontrollera, filtrera och testa helt fritt – inga riktiga sajter anropas.", "ok");
      render();
    } catch (err) {
      showBanner(`Kunde inte ladda demo-data: ${err.message}`, "error");
    }
  }

  async function clearDemoData() {
    try {
      const data = await api("/api/demo/clear", { method: "POST" });
      sites = data.sites || [];
      showBanner("Alla demo-sajter borttagna. Eventuella riktiga sajter ligger kvar.");
      render();
    } catch (err) {
      showBanner(`Kunde inte rensa demo-data: ${err.message}`, "error");
    }
  }

  // Event bindings
  $("btn-add-site").addEventListener("click", () => openSiteDialog(null));
  $("btn-empty-add").addEventListener("click", () => openSiteDialog(null));
  $("btn-empty-demo").addEventListener("click", loadDemoData);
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
      copyFeedback.textContent = "Ny nyckel skapad – glöm inte att kopiera den till Joomla-pluginen.";
    } catch {
      copyFeedback.textContent = "Kunde inte skapa nyckel.";
    }
  });

  $("btn-copy-key").addEventListener("click", async () => {
    const val = fieldKey.value.trim();
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      copyFeedback.textContent = "Nyckeln kopierad till urklipp!";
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

      // Auto-check newly added site right away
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

  document.querySelectorAll(".chip[data-filter]").forEach((chip) => {
    chip.addEventListener("click", () => {
      activeFilter = chip.dataset.filter;
      document.querySelectorAll(".chip[data-filter]").forEach((c) => c.classList.toggle("is-active", c === chip));
      render();
    });
  });

  elSearch.addEventListener("input", () => {
    searchQuery = elSearch.value.trim();
    render();
  });

  loadSites();
})();
