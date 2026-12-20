import { TRANSLATIONS, TERM_TOOLTIPS_KO, detectInitialLang, formatRelativeTime } from "./i18n.js";
import {
  PLANETARY_TYPE_NAMES,
  STARPORT_TYPE_NAMES,
  buildSystemLookup,
  searchSystemNames,
  executeSearch,
  decodeStateMask
} from "./search.js";

const PAGE_SIZE = 50;

let dataset = null;
let isSampleMode = false;
let refLookup = new Map();
let lastResults = [];
let visibleLimit = PAGE_SIZE;
let lang = detectInitialLang();

const filters = {
  refSystem: "Sol",
  maxRadius: 200,
  includePlanetary: true,
  maxDataAge: "any",
  popMin: 0,
  popMax: 0,
  sortBy: "distance",
  stationConditions: [
    {
      id: 1,
      mode: "exists", // 'exists' | 'not_exists' | 'off'
      typeIds: new Set(),
      minPadCode: 0, // 0=Any, 2=M+, 3=L
      maxDistLs: 0,
      blackMarketOnly: false,
      govMode: "is", // 'is' | 'not'
      govIds: new Set(),
      stateMode: "any", // 'all' | 'any' | 'none'
      stateIds: new Set()
    },
    {
      id: 2,
      mode: "exists",
      typeIds: new Set(),
      minPadCode: 0,
      maxDistLs: 0,
      blackMarketOnly: false,
      govMode: "not",
      govIds: new Set(),
      stateMode: "any",
      stateIds: new Set()
    }
  ],
  system: {
    secIds: new Set(),
    pwrIds: new Set(),
    pwsIds: new Set(),
    algIds: new Set(),
    ecoIds: new Set(),
    govMode: "is",
    govIds: new Set(),
    stateMode: "any",
    stateIds: new Set()
  }
};

// ====== Helpers ======
function t(key) {
  return TRANSLATIONS[lang][key] || TRANSLATIONS.en[key] || key;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function tipAttr(term) {
  if (lang === "ko" && TERM_TOOLTIPS_KO[term]) {
    return `title="${escapeHtml(TERM_TOOLTIPS_KO[term])}"`;
  }
  return "";
}

function formatPop(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(0) + "K";
  return String(n);
}

function padLabel(code) {
  if (code === 3) return "L";
  if (code === 2) return "M";
  if (code === 1) return "S";
  return "?";
}

function isCriminalGovName(name) {
  const low = (name || "").toLowerCase();
  return low === "criminal" || low === "anarchy";
}

function findGovIdsByMatcher(predicate) {
  const out = new Set();
  (dataset?.dicts?.gov || []).forEach((name, idx) => {
    if (predicate(name)) out.add(idx);
  });
  return out;
}

function findStateIdsByNames(names) {
  const wanted = new Set(names.map(n => n.toLowerCase()));
  const out = new Set();
  (dataset?.dicts?.state || []).forEach((name, idx) => {
    if (wanted.has(name.toLowerCase())) out.add(idx);
  });
  return out;
}

function findStarportTypeIds() {
  const out = new Set();
  (dataset?.dicts?.stType || []).forEach((name, idx) => {
    if (STARPORT_TYPE_NAMES.has(name)) out.add(idx);
  });
  return out;
}

function sortedDictEntries(arr, hideNone = false) {
  const list = [];
  (arr || []).forEach((name, idx) => {
    if (hideNone && (name === "None" || name === "Unknown")) return;
    list.push({ id: idx, name });
  });
  // Prioritize Criminal & Anarchy at top of government lists for convenience
  list.sort((a, b) => {
    const ac = isCriminalGovName(a.name) ? 0 : 1;
    const bc = isCriminalGovName(b.name) ? 0 : 1;
    if (ac !== bc) return ac - bc;
    if (a.name === "None" || a.name === "Unoccupied") return 1;
    if (b.name === "None" || b.name === "Unoccupied") return -1;
    return a.name.localeCompare(b.name);
  });
  return list;
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function normalizeDatasetGovernments(data) {
  const govs = data?.dicts?.gov;
  if (!Array.isArray(govs)) return;
  const anarchyIdx = govs.findIndex(g => (g || "").toLowerCase() === "anarchy");
  if (anarchyIdx === -1) return;
  const criminalIdx = govs.findIndex(g => (g || "").toLowerCase() === "criminal");
  if (criminalIdx === -1) {
    govs[anarchyIdx] = "Criminal";
  } else {
    // Merge any Anarchy IDs into Criminal ID
    for (const s of (data.systems || [])) {
      if (s[12] === anarchyIdx) s[12] = criminalIdx;
      for (const st of (s[17] || [])) {
        if (st[5] === anarchyIdx) st[5] = criminalIdx;
      }
    }
    govs[anarchyIdx] = "None";
  }
}

// ====== Data Loading ======
async function loadDataset() {
  const loadingEl = document.getElementById("loadingBar");
  const loadingText = document.getElementById("loadingText");
  loadingText.textContent = t("loadingData");

  try {
    const res = await fetch("./data/index.json", { cache: "no-cache" });
    if (!res.ok) throw new Error("index.json not found");
    dataset = await res.json();
    isSampleMode = false;
  } catch (_) {
    try {
      const fallback = await fetch("./data/sample.json", { cache: "no-cache" });
      if (!fallback.ok) throw new Error("sample.json not found");
      dataset = await fallback.json();
      isSampleMode = true;
    } catch (err) {
      loadingEl.textContent = `${t("loadError")} (${err.message})`;
      return;
    }
  }

  normalizeDatasetGovernments(dataset);
  loadingEl.style.display = "none";
  refLookup = buildSystemLookup(dataset);

  // Pick a valid default reference system
  if (refLookup.has("naunin")) {
    filters.refSystem = "Naunin";
  } else if (refLookup.has("sol")) {
    filters.refSystem = "Sol";
  } else if (dataset.systems && dataset.systems.length > 0) {
    filters.refSystem = dataset.systems[0][1];
  }
  document.getElementById("refSystem").value = filters.refSystem;

  applyPreset("criminal_combo", true);
  renderStaticText();
  renderAll();
}

// ====== Presets & Reset ======
function applyPreset(presetName, silent = false) {
  if (!dataset) return;
  resetFilters(true);

  const criminalIds = findGovIdsByMatcher(isCriminalGovName);
  const starportIds = findStarportTypeIds();

  if (presetName === "criminal_combo") {
    filters.stationConditions[0].mode = "exists";
    filters.stationConditions[0].govMode = "is";
    filters.stationConditions[0].govIds = new Set(criminalIds);

    filters.stationConditions[1].mode = "exists";
    filters.stationConditions[1].typeIds = new Set(starportIds);
    filters.stationConditions[1].govMode = "not";
    filters.stationConditions[1].govIds = new Set(criminalIds);

    setRadiusValue(250, true);
    if (!silent) showToast(t("toastPresetCriminal"));
  } else if (presetName === "war_boom") {
    filters.stationConditions[0].mode = "exists";
    filters.stationConditions[0].govMode = "is";
    filters.stationConditions[0].govIds = new Set(criminalIds);
    filters.stationConditions[0].stateMode = "any";
    filters.stationConditions[0].stateIds = findStateIdsByNames(["Boom", "War", "Civil War"]);

    filters.stationConditions[1].mode = "off";
    setRadiusValue(500, true);
    if (!silent) showToast(t("toastPresetWarBoom"));
  }

  if (!silent) {
    renderAll();
  }
}

function resetFilters(silent = false) {
  filters.stationConditions.forEach(c => {
    c.mode = "off";
    c.typeIds.clear();
    c.minPadCode = 0;
    c.maxDistLs = 0;
    c.blackMarketOnly = false;
    c.govMode = "is";
    c.govIds.clear();
    c.stateMode = "any";
    c.stateIds.clear();
  });
  filters.system.secIds.clear();
  filters.system.pwrIds.clear();
  filters.system.pwsIds.clear();
  filters.system.algIds.clear();
  filters.system.ecoIds.clear();
  filters.system.govMode = "is";
  filters.system.govIds.clear();
  filters.system.stateMode = "any";
  filters.system.stateIds.clear();
  filters.popMin = 0;
  filters.popMax = 0;
  filters.maxDataAge = "any";

  document.getElementById("popMin").value = "0";
  document.getElementById("popMax").value = "0";
  document.getElementById("maxDataAge").value = "any";
  setRadiusValue(1000, true);

  if (!silent) {
    renderAll();
    showToast(t("toastReset"));
  }
}

function setRadiusValue(val, skipSearch = false) {
  const n = Math.max(1, Math.min(1000, Math.round(Number(val) || 1)));
  filters.maxRadius = n;
  document.getElementById("maxRadiusRange").value = String(n);
  document.getElementById("maxRadiusInput").value = String(n);
  document.getElementById("radiusLabel").textContent = `${n.toLocaleString()} ly`;
  if (!skipSearch) runAndRenderResults();
}

// ====== Language & Static Text Rendering ======
function setLanguage(newLang) {
  lang = newLang;
  try {
    localStorage.setItem("ed_stf_lang", lang);
  } catch (_) {}
  document.documentElement.lang = lang;
  renderStaticText();
  renderAll();
}

function renderStaticText() {
  document.getElementById("langKoBtn").className = `seg-btn ${lang === "ko" ? "active" : ""}`;
  document.getElementById("langEnBtn").className = `seg-btn ${lang === "en" ? "active" : ""}`;

  document.querySelectorAll("[data-i18n]").forEach(el => {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key);
  });

  document.getElementById("refSystem").placeholder = t("placeholderRefSystem");

  // Toggle planetary button text
  const pBtn = document.getElementById("togglePlanetary");
  pBtn.textContent = filters.includePlanetary ? t("planetaryOn") : t("planetaryOff");
  pBtn.className = filters.includePlanetary ? "seg-btn active" : "seg-btn";

  // Additional options button
  const addBox = document.getElementById("additionalOptions");
  const isOpen = addBox.classList.contains("open");
  document.getElementById("additionalBtn").textContent = isOpen ? t("btnHideMore") : t("btnShowMore");

  // Meta bar & footer
  if (dataset?.meta) {
    const dot = document.getElementById("dumpDot");
    dot.className = isSampleMode ? "status-dot sample" : "status-dot";
    const builtEpoch = Math.floor(Date.parse(dataset.meta.builtAt) / 1000) || 0;
    const builtInfo = formatRelativeTime(builtEpoch, Math.floor(Date.now() / 1000), lang);
    const label = isSampleMode ? t("dumpSampleLabel") : t("dumpLabel");
    document.getElementById("dumpMetaText").innerHTML =
      `${escapeHtml(label)}: <strong style="color:var(--text)" title="${escapeHtml(builtInfo.local)}">${escapeHtml(builtInfo.utc)}</strong> (${escapeHtml(t("dumpCycle"))})`;

    document.getElementById("sampleNotice").classList.toggle("visible", isSampleMode);
    document.getElementById("footerCount").textContent = t("footerCount")
      .replace("{sys}", (dataset.meta.systemCount || 0).toLocaleString())
      .replace("{st}", (dataset.meta.stationCount || 0).toLocaleString());
  }
}

// ====== Dynamic Filter Rendering ======
function renderStationConditions() {
  const container = document.getElementById("stationConditionsContainer");
  if (!dataset) return;

  const stTypes = sortedDictEntries(dataset.dicts.stType);
  const govs = sortedDictEntries(dataset.dicts.gov, true);
  const states = sortedDictEntries(dataset.dicts.state);

  container.innerHTML = filters.stationConditions.map((c, idx) => {
    const isOff = c.mode === "off";
    const title = idx === 0 ? t("cond1Title") : t("cond2Title");
    const sub = idx === 0 ? t("cond1Sub") : t("cond2Sub");

    return `
      <div class="sub-card ${isOff ? "is-off" : ""}">
        <div class="sub-card-head">
          <div>
            <div class="cond-title">${escapeHtml(title)}</div>
            <div class="cond-sub">${escapeHtml(sub)}</div>
          </div>
          <div class="seg-group">
            <button data-action="condMode" data-idx="${idx}" data-val="exists" class="seg-btn ${c.mode === "exists" ? "active" : ""}">${escapeHtml(t("modeExists"))}</button>
            <button data-action="condMode" data-idx="${idx}" data-val="not_exists" class="seg-btn ${c.mode === "not_exists" ? "active-danger" : ""}">${escapeHtml(t("modeNotExists"))}</button>
            <button data-action="condMode" data-idx="${idx}" data-val="off" class="seg-btn ${c.mode === "off" ? "active-neutral" : ""}">${escapeHtml(t("modeOff"))}</button>
          </div>
        </div>

        <div class="sub-card-body ${isOff ? "disabled" : ""}" style="display:flex;flex-direction:column;gap:10px;">
          <!-- Station Type -->
          <div class="field">
            <div class="field-label-row">
              <span class="field-label soft">${escapeHtml(t("labelStationType"))}</span>
              <div style="display:flex;gap:8px;align-items:center;">
                <button data-action="condStarports" data-idx="${idx}" class="link-btn accent">${escapeHtml(t("btnStarportsOnly"))}</button>
                <span style="color:var(--muted)">·</span>
                <button data-action="condClear" data-idx="${idx}" data-key="typeIds" class="link-btn">${escapeHtml(t("btnAll"))}</button>
              </div>
            </div>
            <div class="chip-list">
              ${stTypes.map(item => {
                const disabled = !filters.includePlanetary && PLANETARY_TYPE_NAMES.has(item.name);
                const active = c.typeIds.has(item.id);
                const shortName = item.name.replace(" Starport", "");
                return `<button data-action="condToggle" data-idx="${idx}" data-key="typeIds" data-id="${item.id}" ${disabled ? "disabled" : ""}
                  class="chip ${active && !disabled ? "active" : ""}">${escapeHtml(shortName)}</button>`;
              }).join("")}
            </div>
          </div>

          <!-- Pad, Arrival Distance, Black Market -->
          <div class="grid-2" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;">
            <div class="field">
              <label class="field-label soft">${escapeHtml(t("labelMinPad"))}</label>
              <select data-action="condSelect" data-idx="${idx}" data-field="minPadCode" class="input-select compact">
                <option value="0" ${c.minPadCode === 0 ? "selected" : ""}>${escapeHtml(t("padAny"))}</option>
                <option value="2" ${c.minPadCode === 2 ? "selected" : ""}>${escapeHtml(t("padM"))}</option>
                <option value="3" ${c.minPadCode === 3 ? "selected" : ""}>${escapeHtml(t("padL"))}</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label soft">${escapeHtml(t("labelMaxDistLs"))}</label>
              <select data-action="condSelect" data-idx="${idx}" data-field="maxDistLs" class="input-select compact">
                <option value="0" ${c.maxDistLs === 0 ? "selected" : ""}>${escapeHtml(t("distAny"))}</option>
                <option value="500" ${c.maxDistLs === 500 ? "selected" : ""}>≤ 500 ls</option>
                <option value="1000" ${c.maxDistLs === 1000 ? "selected" : ""}>≤ 1,000 ls</option>
                <option value="2500" ${c.maxDistLs === 2500 ? "selected" : ""}>≤ 2,500 ls</option>
                <option value="5000" ${c.maxDistLs === 5000 ? "selected" : ""}>≤ 5,000 ls</option>
                <option value="10000" ${c.maxDistLs === 10000 ? "selected" : ""}>≤ 10,000 ls</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label soft">${escapeHtml(t("labelBlackMarket"))}</label>
              <select data-action="condBm" data-idx="${idx}" class="input-select compact">
                <option value="0" ${!c.blackMarketOnly ? "selected" : ""}>${escapeHtml(t("bmAny"))}</option>
                <option value="1" ${c.blackMarketOnly ? "selected" : ""}>${escapeHtml(t("bmOnly"))}</option>
              </select>
            </div>
          </div>

          <!-- Owner Government -->
          <div class="field">
            <div class="field-label-row">
              <span class="field-label soft">${escapeHtml(t("labelOwnerGov"))}</span>
              <div style="display:flex;gap:8px;align-items:center;">
                <button data-action="condClear" data-idx="${idx}" data-key="govIds" class="link-btn">${escapeHtml(t("btnAll"))}</button>
                <div class="seg-group">
                  <button data-action="condField" data-idx="${idx}" data-field="govMode" data-val="is" class="seg-btn ${c.govMode === "is" ? "active" : ""}">Is</button>
                  <button data-action="condField" data-idx="${idx}" data-field="govMode" data-val="not" class="seg-btn ${c.govMode === "not" ? "active-danger" : ""}">Not</button>
                </div>
              </div>
            </div>
            <div class="chip-list">
              ${govs.map(g => {
                const active = c.govIds.has(g.id);
                const cls = active ? (c.govMode === "not" ? "exclude" : "active") : "";
                return `<button data-action="condToggle" data-idx="${idx}" data-key="govIds" data-id="${g.id}" ${tipAttr(g.name)} class="chip ${cls}">${escapeHtml(g.name)}</button>`;
              }).join("")}
            </div>
          </div>

          <!-- Owner Faction State -->
          <div class="field">
            <div class="field-label-row">
              <span class="field-label soft">${escapeHtml(t("labelOwnerState"))}</span>
              <div style="display:flex;gap:8px;align-items:center;">
                <button data-action="condClear" data-idx="${idx}" data-key="stateIds" class="link-btn">${escapeHtml(t("btnAll"))}</button>
                <div class="seg-group">
                  <button data-action="condField" data-idx="${idx}" data-field="stateMode" data-val="all" class="seg-btn ${c.stateMode === "all" ? "active" : ""}">All</button>
                  <button data-action="condField" data-idx="${idx}" data-field="stateMode" data-val="any" class="seg-btn ${c.stateMode === "any" ? "active" : ""}">Any</button>
                  <button data-action="condField" data-idx="${idx}" data-field="stateMode" data-val="none" class="seg-btn ${c.stateMode === "none" ? "active-danger" : ""}">None</button>
                </div>
              </div>
            </div>
            <div class="chip-list">
              ${states.map(s => {
                const active = c.stateIds.has(s.id);
                const cls = active ? (c.stateMode === "none" ? "exclude" : "active") : "";
                return `<button data-action="condToggle" data-idx="${idx}" data-key="stateIds" data-id="${s.id}" ${tipAttr(s.name)} class="chip ${cls}">${escapeHtml(s.name)}</button>`;
              }).join("")}
            </div>
          </div>
        </div>
      </div>`;
  }).join("");
}

function renderSysChips(containerId, items, setKey, isDangerMode = false) {
  const el = document.getElementById(containerId);
  const selected = filters.system[setKey];
  el.innerHTML = items.map(item => {
    const active = selected.has(item.id);
    const cls = active ? (isDangerMode ? "exclude" : "active") : "";
    return `<button data-action="sysToggle" data-key="${setKey}" data-id="${item.id}" ${tipAttr(item.name)} class="chip ${cls}">${escapeHtml(item.name)}</button>`;
  }).join("");
}

function renderSystemFilters() {
  if (!dataset) return;
  const d = dataset.dicts;

  renderSysChips("securityChips", sortedDictEntries(d.sec, true), "secIds");
  renderSysChips("powerChips", sortedDictEntries(d.pwr), "pwrIds");
  renderSysChips("powerStateChips", sortedDictEntries(d.pws), "pwsIds");
  renderSysChips("sysGovChips", sortedDictEntries(d.gov, true), "govIds", filters.system.govMode === "not");
  renderSysChips("sysStateChips", sortedDictEntries(d.state), "stateIds", filters.system.stateMode === "none");
  renderSysChips("allegianceChips", sortedDictEntries(d.alg, true), "algIds");
  renderSysChips("economyChips", sortedDictEntries(d.eco, true), "ecoIds");

  document.getElementById("sysGovIs").className = `seg-btn ${filters.system.govMode === "is" ? "active" : ""}`;
  document.getElementById("sysGovNot").className = `seg-btn ${filters.system.govMode === "not" ? "active-danger" : ""}`;
  document.getElementById("sysStateAll").className = `seg-btn ${filters.system.stateMode === "all" ? "active" : ""}`;
  document.getElementById("sysStateAny").className = `seg-btn ${filters.system.stateMode === "any" ? "active" : ""}`;
  document.getElementById("sysStateNone").className = `seg-btn ${filters.system.stateMode === "none" ? "active-danger" : ""}`;
}

// ====== Search & Result Rendering ======
function runAndRenderResults(scrollToList = false) {
  if (!dataset) return;
  visibleLimit = PAGE_SIZE;
  const { results, refFound } = executeSearch(dataset, refLookup, filters);
  lastResults = results;

  const refWarn = document.getElementById("refWarn");
  refWarn.style.display = refFound || !filters.refSystem.trim() ? "none" : "block";
  refWarn.textContent = t("refNotFound");

  renderResultsList();
  if (scrollToList) {
    document.getElementById("resultsSection").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function renderResultsList() {
  const dicts = dataset.dicts;
  const total = lastResults.length;
  const nowSec = Math.floor(Date.now() / 1000);

  document.getElementById("resultCount").textContent = `${total.toLocaleString()} ${t("countUnit")}`;
  document.getElementById("searchBtnBadge").textContent = `${total.toLocaleString()} ${t("systemsUnit")}`;
  document.getElementById("activeSummary").textContent =
    `${t("summaryPrefix")}: ${filters.refSystem || "(0,0,0)"} · ${t("summaryRadius")} ≤ ${filters.maxRadius.toLocaleString()} ly`;

  const listEl = document.getElementById("resultsList");
  const loadMoreBtn = document.getElementById("loadMoreBtn");

  if (total === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div style="font-size:14px;font-weight:700;margin-bottom:4px;">${escapeHtml(t("emptyTitle"))}</div>
        <div style="font-size:12px;color:var(--muted);">${escapeHtml(t("emptyHint"))}</div>
      </div>`;
    loadMoreBtn.style.display = "none";
    return;
  }

  const slice = lastResults.slice(0, visibleLimit);
  const cond1 = filters.stationConditions[0];
  const cond2 = filters.stationConditions[1];
  const bothOff = cond1.mode === "off" && cond2.mode === "off";

  const renderStationCard = (st) => {
    const stType = dicts.stType[st[1]] || "Station";
    const ownerName = dicts.fac[st[4]] || "Unknown";
    const ownerGov = dicts.gov[st[5]] || "None";
    const ownerStates = decodeStateMask(st[6], dicts.state);
    const stAgo = formatRelativeTime(st[7], nowSec, lang);
    const isCrim = isCriminalGovName(ownerGov);

    return `
      <div class="station-item">
        <div class="station-row">
          <div class="station-tags">
            <strong style="color:var(--text)">${escapeHtml(st[0])}</strong>
            <span class="badge badge-neutral">${escapeHtml(stType)}</span>
            <span class="badge badge-blue mono">${padLabel(st[2])}</span>
            ${st[8] === 1 ? `<span class="badge badge-bm mono" title="Black Market">BM</span>` : ""}
          </div>
          <span class="mono tabular-nums" style="color:var(--muted)">${st[3].toLocaleString()} ls</span>
        </div>
        <div class="station-row" style="color:var(--muted)">
          <div class="station-tags">
            <span style="color:var(--text-soft)">${escapeHtml(ownerName)}</span>
            <span class="badge ${isCrim ? "badge-criminal" : "badge-neutral"}" ${tipAttr(ownerGov)}>${escapeHtml(ownerGov)}</span>
            ${ownerStates.map(s => `<span class="badge badge-blue" ${tipAttr(s)}>${escapeHtml(s)}</span>`).join("")}
          </div>
          <span class="tabular-nums ${stAgo.cls}" title="${escapeHtml(stAgo.utc)} / ${escapeHtml(stAgo.local)}">
            ${escapeHtml(t("stUpdated"))} ${escapeHtml(stAgo.rel)}
          </span>
        </div>
      </div>`;
  };

  const renderCondBlock = (cond, titleKey, accentColor, matchedMap) => {
    if (cond.mode === "off") return "";
    if (cond.mode === "not_exists") {
      return `
        <div class="station-group-box">
          <div class="station-group-title" style="color:${accentColor}">${escapeHtml(t(titleKey))} (${escapeHtml(t("condNotExistsMet"))})</div>
          <div style="font-size:12px;color:var(--muted)">${escapeHtml(t("condNotExistsDesc"))}</div>
        </div>`;
    }
    const sts = matchedMap[cond.id] || [];
    return `
      <div class="station-group-box">
        <div class="station-group-title" style="color:${accentColor}">${escapeHtml(t(titleKey))} · ${escapeHtml(t("matchedLabel"))} (${sts.length})</div>
        ${sts.map(renderStationCard).join("")}
      </div>`;
  };

  listEl.innerHTML = slice.map(({ sys, dist, matchedByCond }) => {
    const id64 = sys[0];
    const sysName = sys[1];
    const pop = sys[5];
    const sec = dicts.sec[sys[6]] || "Unknown";
    const pwr = dicts.pwr[sys[7]] || "Unoccupied";
    const pws = dicts.pws[sys[8]] || "Unoccupied";
    const alg = dicts.alg[sys[9]] || "None";
    const eco = dicts.eco[sys[10]] || "None";
    const cfFac = dicts.fac[sys[11]] || "Unknown";
    const cfGov = dicts.gov[sys[12]] || "None";
    const cfStates = decodeStateMask(sys[13], dicts.state);

    const sysAgo = formatRelativeTime(sys[14], nowSec, lang);
    const pwrAgo = formatRelativeTime(sys[15], nowSec, lang);
    const facAgo = formatRelativeTime(sys[16], nowSec, lang);

    const inaraUrl = `https://inara.cz/elite/starsystem/?search=${encodeURIComponent(sysName)}`;
    const spanshUrl = id64 ? `https://spansh.co.uk/system/${id64}` : `https://spansh.co.uk/systems`;

    const allStations = (sys[17] || []).filter(st => {
      const typeName = dicts.stType[st[1]] || "";
      return filters.includePlanetary || !PLANETARY_TYPE_NAMES.has(typeName);
    });

    return `
      <article class="result-card">
        <div class="result-top">
          <div class="result-left">
            <button data-action="copySys" data-name="${escapeHtml(sysName)}" class="sys-name-btn" title="${escapeHtml(t("copyTooltip"))}">
              <span>${escapeHtml(sysName)}</span>
              <span style="font-size:12px;color:var(--muted);font-weight:400;">❐</span>
            </button>
            <span class="badge badge-blue mono tabular-nums">${dist.toFixed(1)} ly</span>
            <span class="badge badge-neutral" ${tipAttr(sec)}>${escapeHtml(sec)} Sec</span>
            <span class="badge badge-neutral tabular-nums">Pop ${formatPop(pop)}</span>
            <a href="${inaraUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">INARA ↗</a>
            <a href="${spanshUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">Spansh ↗</a>
          </div>
          <div class="result-left" style="font-size:12px;">
            <span class="badge badge-neutral" title="${escapeHtml(t("pwrUpdated"))}: ${escapeHtml(pwrAgo.utc)} / ${escapeHtml(pwrAgo.local)}">
              <strong style="color:var(--text)">${escapeHtml(pwr)}</strong>
              <span style="color:var(--muted)">· ${escapeHtml(pws)}</span>
              <span class="${pwrAgo.cls} tabular-nums">(${escapeHtml(pwrAgo.rel)})</span>
            </span>
            <span class="${sysAgo.cls} tabular-nums" title="${escapeHtml(t("sysUpdated"))}: ${escapeHtml(sysAgo.utc)} / ${escapeHtml(sysAgo.local)}">
              ${escapeHtml(t("sysUpdated"))}: <strong>${escapeHtml(sysAgo.rel)}</strong>
            </span>
          </div>
        </div>

        <div class="result-faction-strip">
          <div class="station-tags">
            <span style="color:var(--muted)">${escapeHtml(t("controllingFaction"))}:</span>
            <strong style="color:var(--text)">${escapeHtml(cfFac)}</strong>
            <span class="badge ${isCriminalGovName(cfGov) ? "badge-criminal" : "badge-neutral"}" ${tipAttr(cfGov)}>${escapeHtml(cfGov)}</span>
            <span style="color:var(--muted)">·</span>
            ${cfStates.map(s => `<span class="badge badge-blue" ${tipAttr(s)}>${escapeHtml(s)}</span>`).join("")}
          </div>
          <div style="display:flex;gap:10px;align-items:center;color:var(--muted);">
            <span>${escapeHtml(alg)} · ${escapeHtml(eco)}</span>
            <span class="${facAgo.cls} tabular-nums" title="${escapeHtml(t("facUpdated"))}: ${escapeHtml(facAgo.utc)} / ${escapeHtml(facAgo.local)}">
              ${escapeHtml(t("facUpdated"))} ${escapeHtml(facAgo.rel)}
            </span>
          </div>
        </div>

        <div class="result-stations">
          ${bothOff ? `
            <div class="station-group-box">
              <div class="station-group-title" style="color:var(--text-soft)">${escapeHtml(t("allDockableStations"))} (${allStations.length})</div>
              <div class="grid-2">${allStations.map(renderStationCard).join("")}</div>
            </div>
          ` : `
            <div class="grid-2">
              ${renderCondBlock(cond1, "cond1Title", "var(--blue-text)", matchedByCond)}
              ${renderCondBlock(cond2, "cond2Title", "var(--text-soft)", matchedByCond)}
            </div>
          `}
        </div>
      </article>`;
  }).join("");

  if (total > visibleLimit) {
    loadMoreBtn.style.display = "block";
    loadMoreBtn.textContent = `${t("loadMore")} (${t("showingOf")} ${visibleLimit.toLocaleString()} / ${total.toLocaleString()})`;
  } else {
    loadMoreBtn.style.display = "none";
  }
}

function renderAll() {
  renderStationConditions();
  renderSystemFilters();
  runAndRenderResults();
}

// ====== Event Binding ======
function bindEvents() {
  document.getElementById("langKoBtn").addEventListener("click", () => setLanguage("ko"));
  document.getElementById("langEnBtn").addEventListener("click", () => setLanguage("en"));
  document.getElementById("presetCriminalBtn").addEventListener("click", () => applyPreset("criminal_combo"));
  document.getElementById("presetWarBoomBtn").addEventListener("click", () => applyPreset("war_boom"));
  document.getElementById("resetBtn").addEventListener("click", () => resetFilters());

  // Reference System Autocomplete
  const refInput = document.getElementById("refSystem");
  const refBox = document.getElementById("refSuggestions");

  function updateAutocomplete() {
    if (!dataset) return;
    const val = refInput.value;
    filters.refSystem = val;
    const matches = searchSystemNames(dataset, val, 10);
    if (matches.length === 0 || (matches.length === 1 && matches[0][1].toLowerCase() === val.trim().toLowerCase())) {
      refBox.classList.remove("open");
      runAndRenderResults();
      return;
    }
    refBox.innerHTML = matches.map(s => `
      <button type="button" data-pick="${escapeHtml(s[1])}" class="autocomplete-item">
        <strong>${escapeHtml(s[1])}</strong>
        <span class="mono" style="color:var(--muted)">${s[2].toFixed(0)}, ${s[3].toFixed(0)}, ${s[4].toFixed(0)}</span>
      </button>`).join("");
    refBox.classList.add("open");
  }

  refInput.addEventListener("input", updateAutocomplete);
  refInput.addEventListener("focus", updateAutocomplete);
  refBox.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pick]");
    if (!btn) return;
    const picked = btn.getAttribute("data-pick");
    refInput.value = picked;
    filters.refSystem = picked;
    refBox.classList.remove("open");
    runAndRenderResults();
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#refSystem") && !e.target.closest("#refSuggestions")) {
      refBox.classList.remove("open");
    }
  });

  // Radius slider & number
  document.getElementById("maxRadiusRange").addEventListener("input", (e) => setRadiusValue(e.target.value));
  document.getElementById("maxRadiusInput").addEventListener("input", (e) => setRadiusValue(e.target.value));

  // Planetary toggle & max data age
  document.getElementById("togglePlanetary").addEventListener("click", () => {
    filters.includePlanetary = !filters.includePlanetary;
    renderStaticText();
    renderStationConditions();
    runAndRenderResults();
  });

  document.getElementById("maxDataAge").addEventListener("change", (e) => {
    filters.maxDataAge = e.target.value;
    runAndRenderResults();
  });

  // Population & Sort
  document.getElementById("popMin").addEventListener("change", (e) => {
    filters.popMin = Number(e.target.value) || 0;
    runAndRenderResults();
  });
  document.getElementById("popMax").addEventListener("change", (e) => {
    filters.popMax = Number(e.target.value) || 0;
    runAndRenderResults();
  });
  document.getElementById("sortBy").addEventListener("change", (e) => {
    filters.sortBy = e.target.value;
    runAndRenderResults();
  });

  // Collapsible Additional Options
  document.getElementById("additionalBtn").addEventListener("click", () => {
    document.getElementById("additionalOptions").classList.toggle("open");
    renderStaticText();
  });

  // System mode buttons
  document.getElementById("sysGovIs").addEventListener("click", () => { filters.system.govMode = "is"; renderSystemFilters(); runAndRenderResults(); });
  document.getElementById("sysGovNot").addEventListener("click", () => { filters.system.govMode = "not"; renderSystemFilters(); runAndRenderResults(); });
  document.getElementById("sysStateAll").addEventListener("click", () => { filters.system.stateMode = "all"; renderSystemFilters(); runAndRenderResults(); });
  document.getElementById("sysStateAny").addEventListener("click", () => { filters.system.stateMode = "any"; renderSystemFilters(); runAndRenderResults(); });
  document.getElementById("sysStateNone").addEventListener("click", () => { filters.system.stateMode = "none"; renderSystemFilters(); runAndRenderResults(); });

  // Clear buttons for system filter groups
  document.querySelectorAll("[data-sys-clear]").forEach(btn => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-sys-clear");
      filters.system[key].clear();
      renderSystemFilters();
      runAndRenderResults();
    });
  });

  // Delegated clicks for station conditions
  const scContainer = document.getElementById("stationConditionsContainer");
  scContainer.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const action = el.getAttribute("data-action");
    const idx = Number(el.getAttribute("data-idx"));
    const cond = filters.stationConditions[idx];
    if (!cond) return;

    if (action === "condMode") {
      cond.mode = el.getAttribute("data-val");
    } else if (action === "condField") {
      cond[el.getAttribute("data-field")] = el.getAttribute("data-val");
    } else if (action === "condToggle") {
      const key = el.getAttribute("data-key");
      const id = Number(el.getAttribute("data-id"));
      cond[key].has(id) ? cond[key].delete(id) : cond[key].add(id);
    } else if (action === "condClear") {
      cond[el.getAttribute("data-key")].clear();
    } else if (action === "condStarports") {
      cond.typeIds = findStarportTypeIds();
    } else {
      return;
    }
    renderStationConditions();
    runAndRenderResults();
  });

  scContainer.addEventListener("change", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const action = el.getAttribute("data-action");
    const idx = Number(el.getAttribute("data-idx"));
    const cond = filters.stationConditions[idx];
    if (!cond) return;

    if (action === "condSelect") {
      cond[el.getAttribute("data-field")] = Number(el.value) || 0;
    } else if (action === "condBm") {
      cond.blackMarketOnly = el.value === "1";
    }
    runAndRenderResults();
  });

  // Delegated clicks for system chip filters
  document.getElementById("systemPropsPanel").addEventListener("click", (e) => {
    const el = e.target.closest("[data-action='sysToggle']");
    if (!el) return;
    const key = el.getAttribute("data-key");
    const id = Number(el.getAttribute("data-id"));
    filters.system[key].has(id) ? filters.system[key].delete(id) : filters.system[key].add(id);
    renderSystemFilters();
    runAndRenderResults();
  });

  // Search button & Load more
  document.getElementById("searchBtn").addEventListener("click", () => runAndRenderResults(true));
  document.getElementById("loadMoreBtn").addEventListener("click", () => {
    visibleLimit += PAGE_SIZE;
    renderResultsList();
  });

  // Copy system name in results
  document.getElementById("resultsList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action='copySys']");
    if (!btn) return;
    const name = btn.getAttribute("data-name");
    if (navigator.clipboard) navigator.clipboard.writeText(name).catch(() => {});
    showToast(t("toastCopied").replace("{name}", name));
  });
}

// ====== Init ======
document.addEventListener("DOMContentLoaded", () => {
  document.documentElement.lang = lang;
  bindEvents();
  renderStaticText();
  loadDataset();
});
