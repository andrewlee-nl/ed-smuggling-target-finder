import { formatRelativeTime } from "./i18n.js";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  clampNum,
  PLANETARY_TYPE_NAMES,
  STARPORT_TYPE_NAMES,
  COMMODITY_RULES,
  isCriminalGovName,
  getMultForTier,
  getEffectiveDelainePct,
  calcEstBmPrice
} from "./rules.js";
import {
  buildSystemLookup,
  searchSystemNames,
  searchBuyLocations,
  searchBlackMarketSellTargets,
  executeSearch,
  decodeStateMask
} from "./search.js";

const PAGE_SIZE = 50;
const ROUTE_PAGE_SIZE = 30;
const LANG = "en"; // KOR temporarily disabled

let dataset = null;
let goodsSummary = null;
let isSampleMode = false;
let refLookup = new Map();
const supplyCache = new Map();

let settings = loadSettings();
let draftPreviewTier = settings.previewTier;

// Active tab & independent form/results views
let activeTab = "illegal";

const igState = {
  viewMode: "form", // 'form' | 'results'
  refSystem: "Sol",
  maxRadius: 250,
  secs: new Set(["High", "Medium", "Low"]),
  minPadCode: 0,
  maxDistLs: 0,
  sellState: "any",
  category: "All",
  selectedSymbol: "ImperialSlaves",
  sortCol: "estProfit",
  sortDir: "desc",
  buySort: "distance",
  sellSort: "profit",
  lastBuys: [],
  lastSells: [],
  buyVisible: ROUTE_PAGE_SIZE,
  sellVisible: ROUTE_PAGE_SIZE
};

const sysState = {
  viewMode: "form", // 'form' | 'results'
  refSystem: "Sol",
  maxRadius: 250,
  includePlanetary: true,
  maxDataAge: "any",
  popMin: 0,
  popMax: 0,
  sortBy: "distance",
  stationConditions: [
    {
      id: 1,
      mode: "exists",
      typeIds: new Set(),
      minPadCode: 0,
      maxDistLs: 0,
      blackMarketOnly: false,
      govMode: "is",
      govIds: new Set(),
      stateMode: "any",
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
  },
  lastResults: [],
  visibleLimit: PAGE_SIZE
};

// ====== Helpers ======
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

function findDictIdsByNames(dictKey, names) {
  const wanted = new Set(names.map(n => n.toLowerCase()));
  const out = new Set();
  (dataset?.dicts?.[dictKey] || []).forEach((name, idx) => {
    if (wanted.has((name || "").toLowerCase())) out.add(idx);
  });
  return out;
}

function findGovIdsByMatcher(predicate) {
  const out = new Set();
  (dataset?.dicts?.gov || []).forEach((name, idx) => {
    if (predicate(name)) out.add(idx);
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
  toastTimer = setTimeout(() => el.classList.remove("show"), 2500);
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
  loadingText.textContent = "Loading galaxy system index & illegal goods catalog...";

  try {
    const [idxRes, goodsRes] = await Promise.all([
      fetch("./data/index.json", { cache: "no-cache" }),
      fetch("./data/goods_summary.json", { cache: "no-cache" })
    ]);
    if (!idxRes.ok) throw new Error("index.json not found");
    dataset = await idxRes.json();
    isSampleMode = false;
    if (goodsRes.ok) {
      goodsSummary = await goodsRes.json();
    } else {
      goodsSummary = await loadSampleGoodsFallback();
    }
  } catch (_) {
    try {
      const [sIdxRes, sGoodsRes] = await Promise.all([
        fetch("./data/sample.json", { cache: "no-cache" }),
        fetch("./data/sample_goods.json", { cache: "no-cache" })
      ]);
      if (!sIdxRes.ok) throw new Error("sample.json not found");
      dataset = await sIdxRes.json();
      goodsSummary = sGoodsRes.ok ? await sGoodsRes.json() : { goods: [] };
      isSampleMode = true;
    } catch (err) {
      loadingEl.textContent = `Failed to load system dataset (${err.message}).`;
      return;
    }
  }

  normalizeDatasetGovernments(dataset);
  loadingEl.style.display = "none";
  refLookup = buildSystemLookup(dataset);

  // Pick a valid default reference system
  const defaultRef = refLookup.has("naunin")
    ? "Naunin"
    : refLookup.has("sol")
      ? "Sol"
      : (dataset.systems?.[0]?.[1] || "Sol");

  igState.refSystem = defaultRef;
  sysState.refSystem = defaultRef;
  document.getElementById("igRefSystem").value = defaultRef;
  document.getElementById("refSystem").value = defaultRef;

  if (goodsSummary?.goods?.length > 0) {
    igState.selectedSymbol = goodsSummary.goods[0].symbol;
  }

  renderMetaHeader();
  applySysDefaultPreset(true);
  renderIgForm();
  renderSysForm();
}

async function loadSampleGoodsFallback() {
  const res = await fetch("./data/sample_goods.json", { cache: "no-cache" });
  return res.ok ? await res.json() : { goods: [] };
}

async function fetchSupplyForCommodity(symbol) {
  if (supplyCache.has(symbol)) return supplyCache.get(symbol);
  const url = isSampleMode ? `./data/sample_supply.json` : `./data/supply/${encodeURIComponent(symbol)}.json`;
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) return { symbol, dicts: { stType: [], gov: [] }, stations: [] };
  const raw = await res.json();
  const payload = isSampleMode ? (raw[symbol] || { symbol, dicts: { stType: [], gov: [] }, stations: [] }) : raw;
  supplyCache.set(symbol, payload);
  return payload;
}

function renderMetaHeader() {
  if (!dataset?.meta) return;
  const dot = document.getElementById("dumpDot");
  dot.className = isSampleMode ? "status-dot sample" : "status-dot";
  const builtEpoch = Math.floor(Date.parse(dataset.meta.builtAt) / 1000) || 0;
  const builtInfo = formatRelativeTime(builtEpoch, Math.floor(Date.now() / 1000), LANG);
  const label = isSampleMode ? "Sample Data Mode" : "Spansh Daily Dump";
  document.getElementById("dumpMetaText").innerHTML =
    `${escapeHtml(label)}: <strong style="color:var(--text)" title="${escapeHtml(builtInfo.local)}">${escapeHtml(builtInfo.utc)}</strong> (${(dataset.meta.systemCount || 0).toLocaleString()} systems)`;

  document.getElementById("sampleNotice").classList.toggle("visible", isSampleMode);
  document.getElementById("footerCount").textContent =
    `Indexed: ${(dataset.meta.systemCount || 0).toLocaleString()} populated systems · ${(dataset.meta.stationCount || 0).toLocaleString()} dockable stations`;
}

// ====== Tab Switching ======
function switchTab(tab) {
  activeTab = tab;
  document.getElementById("viewIllegal").style.display = tab === "illegal" ? "flex" : "none";
  document.getElementById("viewSystems").style.display = tab === "systems" ? "flex" : "none";
  document.getElementById("tabIllegalBtn").className = "tab-btn" + (tab === "illegal" ? " active" : "");
  document.getElementById("tabSystemsBtn").className = "tab-btn" + (tab === "systems" ? " active" : "");
}

// ============================================================
// TAB 1: ILLEGAL GOODS
// ============================================================
function setIgRadius(val) {
  const n = Math.max(1, Math.min(1000, Math.round(Number(val) || 1)));
  igState.maxRadius = n;
  document.getElementById("igRadiusRange").value = String(n);
  document.getElementById("igRadiusInput").value = String(n);
  document.getElementById("igRadiusLabel").textContent = `${n.toLocaleString()} ly`;
}

function toggleGoodsSort(col) {
  if (igState.sortCol === col) {
    igState.sortDir = igState.sortDir === "desc" ? "asc" : "desc";
  } else {
    igState.sortCol = col;
    igState.sortDir = (col === "name" || col === "category" || col === "minBuy") ? "asc" : "desc";
  }
  renderIgForm();
}

function renderIgForm() {
  const tierLabel = settings.previewTier === "high" ? "High" : settings.previewTier === "med" ? "Med" : "Low";
  const tierMult = getMultForTier(settings.previewTier, settings);
  const effDelaine = getEffectiveDelainePct(settings);
  const applyPreviewDelaine = settings.delaineEnabled && settings.previewDelaine;

  document.getElementById("multSummaryText").innerHTML =
    `Black Market Multipliers: <strong>Low ${settings.lowMult}×</strong> · <strong>Med ${settings.medMult}×</strong> · <strong>High ${settings.highMult}×</strong> · Delaine Bonus: <strong>${effDelaine > 0 ? `+${effDelaine}%` : "OFF (0%)"}</strong>` +
    (settings.hideSuppressedPP ? ` · <span style="color:var(--warning)">Hiding Powerplay-suppressed zones</span>` : "");

  document.getElementById("estBmColHead").textContent =
    `Est. Black Market (${tierLabel} ${tierMult}×${applyPreviewDelaine && effDelaine > 0 ? `+${effDelaine}%` : ""})`;

  // Update header sort indicators
  document.querySelectorAll("thead th.sortable").forEach(th => {
    const col = th.getAttribute("data-sort-col");
    const icon = th.querySelector(".sort-icon");
    if (col === igState.sortCol) {
      th.classList.add("sort-active");
      icon.textContent = igState.sortDir === "desc" ? "▼" : "▲";
    } else {
      th.classList.remove("sort-active");
      icon.textContent = "⇅";
    }
  });

  // Security chips
  const secHints = {
    High: "Criminal owns port → Planetary Ports/Outposts only",
    Medium: "Criminal owns port → All Non-Criminal ports",
    Low: "Criminal faction present → All Non-Criminal ports"
  };
  document.getElementById("igSecChips").innerHTML = ["High", "Medium", "Low"].map(s => `
    <button type="button" data-ig-sec="${s}" title="${secHints[s]}" class="chip ${igState.secs.has(s) ? "active" : ""}">${s} Sec</button>
  `).join("");

  // Category chips
  const goods = goodsSummary?.goods || [];
  const cats = ["All", ...Array.from(new Set(goods.map(g => g.category)))];
  document.getElementById("igCatChips").innerHTML = cats.map(c => `
    <button type="button" data-ig-cat="${escapeHtml(c)}" class="chip ${igState.category === c ? "active" : ""}">${escapeHtml(c)}</button>
  `).join("");

  // Table rows with sorting
  const rows = goods
    .filter(g => igState.category === "All" || g.category === igState.category)
    .map(g => {
      const estBm = calcEstBmPrice(g.avgSell, settings.previewTier, applyPreviewDelaine, settings);
      const estProfit = estBm - g.minBuy;
      return { ...g, estBm, estProfit };
    });

  const dir = igState.sortDir === "asc" ? 1 : -1;
  rows.sort((a, b) => {
    const col = igState.sortCol;
    if (col === "name" || col === "category") return String(a[col]).localeCompare(String(b[col])) * dir;
    return ((a[col] || 0) - (b[col] || 0)) * dir;
  });

  const tbody = document.getElementById("goodsTableBody");
  tbody.innerHTML = rows.map(g => {
    const sel = g.symbol === igState.selectedSymbol;
    return `
      <tr data-good-row="${escapeHtml(g.symbol)}" class="${sel ? "selected" : ""}">
        <td style="text-align:center;font-weight:800;color:${sel ? "var(--blue-soft)" : "var(--muted)"}">${sel ? "●" : "○"}</td>
        <td><strong>${escapeHtml(g.name)}</strong></td>
        <td><span class="badge badge-neutral">${escapeHtml(g.category)}</span></td>
        <td class="num mono tabular-nums">${g.avgSell.toLocaleString()} Cr</td>
        <td class="num mono tabular-nums" style="color:var(--blue-soft)">${g.minBuy.toLocaleString()} Cr</td>
        <td class="num mono tabular-nums">${g.maxSell.toLocaleString()} Cr</td>
        <td class="num mono tabular-nums" style="color:#fde68a;font-weight:700;">~${g.estBm.toLocaleString()} Cr</td>
        <td class="num mono tabular-nums" style="color:${g.estProfit >= 0 ? "var(--success)" : "var(--danger-text)"};font-weight:700;">${g.estProfit >= 0 ? "+" : ""}${g.estProfit.toLocaleString()} Cr</td>
        <td class="num mono tabular-nums" style="color:var(--muted)">${(g.supplyCount || 0).toLocaleString()}</td>
      </tr>`;
  }).join("");

  const cur = goods.find(g => g.symbol === igState.selectedSymbol) || goods[0];
  document.getElementById("igSearchCtaPill").textContent = cur ? cur.name : "-";
}

async function executeIllegalSearch() {
  if (!dataset || !goodsSummary?.goods?.length) return;
  const good = goodsSummary.goods.find(g => g.symbol === igState.selectedSymbol) || goodsSummary.goods[0];
  if (!good) return;

  igState.viewMode = "results";
  igState.buyVisible = ROUTE_PAGE_SIZE;
  igState.sellVisible = ROUTE_PAGE_SIZE;

  document.getElementById("illegalFormView").style.display = "none";
  document.getElementById("illegalResultsView").style.display = "flex";
  document.getElementById("igSupplyLoading").style.display = "flex";
  window.scrollTo({ top: 0, behavior: "smooth" });

  // Run rule-based Black Market sell search immediately
  const { results: sellResults, refFound } = searchBlackMarketSellTargets(dataset, refLookup, good, igState, settings);
  igState.lastSells = sellResults;

  const warn = document.getElementById("igRefWarn");
  warn.style.display = refFound || !igState.refSystem.trim() ? "none" : "block";
  warn.textContent = "Reference system not found; calculating distance from (0, 0, 0).";

  // Fetch on-demand commodity supply file
  const supplyData = await fetchSupplyForCommodity(good.symbol);
  document.getElementById("igSupplyLoading").style.display = "none";
  igState.lastBuys = searchBuyLocations(supplyData, refLookup, igState);

  renderIllegalResults();
}

function backToIllegalForm() {
  igState.viewMode = "form";
  document.getElementById("illegalResultsView").style.display = "none";
  document.getElementById("illegalFormView").style.display = "block";
  renderIgForm();
}

function renderIllegalResults() {
  const good = (goodsSummary?.goods || []).find(g => g.symbol === igState.selectedSymbol);
  if (!good) return;

  const nowSec = Math.floor(Date.now() / 1000);
  const effDelaine = getEffectiveDelainePct(settings);
  const estBmPreview = calcEstBmPrice(good.avgSell, settings.previewTier, settings.delaineEnabled && settings.previewDelaine, settings);
  const ruleInfo = COMMODITY_RULES[good.symbol]?.summary || "";

  document.getElementById("igResultsSummary").innerHTML = `
    <span class="badge badge-blue">COMMODITY</span>
    <strong style="font-size:16px;">${escapeHtml(good.name)}</strong>
    <span class="badge badge-neutral">Ref: ${escapeHtml(igState.refSystem || "(0,0,0)")} · ≤ ${igState.maxRadius.toLocaleString()} ly</span>
    <span class="badge badge-neutral">Sec: ${escapeHtml(Array.from(igState.secs).join(", "))}</span>
    <span class="mono tabular-nums" style="font-size:12px;color:#fde68a;">Avg ${good.avgSell.toLocaleString()} · Max ${good.maxSell.toLocaleString()} · Est. Black Market ~${estBmPreview.toLocaleString()} Cr</span>
    ${ruleInfo ? `<span style="font-size:12px;color:var(--muted);">(${escapeHtml(ruleInfo)})</span>` : ""}`;

  // Sort & render BUY list
  const buys = [...igState.lastBuys];
  buys.sort((a, b) => {
    if (igState.buySort === "price") return a.buyPrice - b.buyPrice || a.dist - b.dist;
    if (igState.buySort === "supply") return b.supply - a.supply || a.dist - b.dist;
    return a.dist - b.dist || a.buyPrice - b.buyPrice;
  });

  document.getElementById("buyCount").textContent = `(${buys.length.toLocaleString()})`;
  const buySlice = buys.slice(0, igState.buyVisible);
  document.getElementById("buyList").innerHTML = buySlice.length === 0
    ? `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px;">No supply stations within ${igState.maxRadius} ly. Click "← Edit Conditions" to expand radius.</div>`
    : buySlice.map(b => {
      const ago = formatRelativeTime(b.mktTs, nowSec, LANG);
      const inaraUrl = `https://inara.cz/elite/starsystem/?search=${encodeURIComponent(b.sysName)}`;
      const spanshUrl = b.id64 ? `https://spansh.co.uk/system/${b.id64}` : "https://spansh.co.uk/systems";
      return `
        <div class="station-card">
          <div class="station-row">
            <div class="station-tags">
              <button type="button" data-copy-sys="${escapeHtml(b.sysName)}" class="sys-name-btn" title="Click to copy system name">
                <span>${escapeHtml(b.sysName)}</span><span style="font-size:11px;color:var(--muted);font-weight:400;">❐</span>
              </button>
              <span class="badge badge-blue mono tabular-nums">${b.dist.toFixed(1)} ly</span>
              <span class="badge ${isCriminalGovName(b.ownerGov) ? "badge-criminal" : "badge-neutral"}">${escapeHtml(b.ownerGov)}</span>
              <a href="${inaraUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">INARA ↗</a>
              <a href="${spanshUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">Spansh ↗</a>
            </div>
            <span class="mono tabular-nums" style="font-size:14px;font-weight:800;color:var(--blue-soft);">${b.buyPrice.toLocaleString()} Cr</span>
          </div>
          <div class="station-row">
            <div class="station-tags">
              <strong style="color:var(--text)">${escapeHtml(b.stName)}</strong>
              <span class="badge badge-neutral">${escapeHtml(b.stType)}</span>
              <span class="badge badge-blue mono">${padLabel(b.padCode)}</span>
            </div>
            <div class="station-tags mono tabular-nums" style="color:var(--muted)">
              <span style="color:var(--text-soft)">Supply: <strong>${b.supply.toLocaleString()} t</strong></span>
              <span>·</span>
              <span>${b.distLs.toLocaleString()} ls</span>
              <span>·</span>
              <span class="${ago.cls}" title="${escapeHtml(ago.utc)} / ${escapeHtml(ago.local)}">${escapeHtml(ago.rel)}</span>
            </div>
          </div>
        </div>`;
    }).join("");

  const buyMoreBtn = document.getElementById("buyLoadMoreBtn");
  if (buys.length > igState.buyVisible) {
    buyMoreBtn.style.display = "block";
    buyMoreBtn.textContent = `Load more supply stations (${igState.buyVisible} / ${buys.length.toLocaleString()})`;
  } else {
    buyMoreBtn.style.display = "none";
  }

  // Re-evaluate SELL list with current settings & sort
  const sells = igState.lastSells.map(s => {
    const estBm = calcEstBmPrice(good.avgSell, s.tierKey, s.isDelaine, settings);
    return { ...s, estBm, estProfit: estBm - good.minBuy };
  }).filter(s => !settings.hideSuppressedPP || !s.ppSuppressed);

  sells.sort((a, b) => {
    if (igState.sellSort === "distance") return a.dist - b.dist || b.estProfit - a.estProfit;
    if (igState.sellSort === "updated") return b.stTs - a.stTs || a.dist - b.dist;
    return b.estProfit - a.estProfit || a.dist - b.dist;
  });

  document.getElementById("sellCount").textContent = `(${sells.length.toLocaleString()})`;
  const sellSlice = sells.slice(0, igState.sellVisible);
  document.getElementById("sellList").innerHTML = sellSlice.length === 0
    ? `<div style="padding:24px;text-align:center;color:var(--muted);font-size:12px;">No rule-eligible Black Market targets match current filters within ${igState.maxRadius} ly.</div>`
    : sellSlice.map(s => {
      const stAgo = formatRelativeTime(s.stTs, nowSec, LANG);
      const inaraUrl = `https://inara.cz/elite/starsystem/?search=${encodeURIComponent(s.sysName)}`;
      const spanshUrl = s.id64 ? `https://spansh.co.uk/system/${s.id64}` : "https://spansh.co.uk/systems";
      return `
        <div class="station-card">
          <div class="station-row">
            <div class="station-tags">
              <button type="button" data-copy-sys="${escapeHtml(s.sysName)}" class="sys-name-btn" title="Click to copy system name">
                <span>${escapeHtml(s.sysName)}</span><span style="font-size:11px;color:var(--muted);font-weight:400;">❐</span>
              </button>
              <span class="badge badge-blue mono tabular-nums">${s.dist.toFixed(1)} ly</span>
              <span class="badge badge-neutral">${escapeHtml(s.secName)} Sec (${getMultForTier(s.tierKey, settings)}×)</span>
              ${s.isDelaine && effDelaine > 0 ? `<span class="badge badge-green">Delaine +${effDelaine}%</span>` : ""}
              ${s.ppSuppressed ? `<span class="badge badge-criminal" title="Powerplay Fortified/Stronghold closes Black Market">Powerplay Black Market Closed</span>` : ""}
              <a href="${inaraUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">INARA ↗</a>
              <a href="${spanshUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">Spansh ↗</a>
            </div>
            <div style="text-align:right;" class="mono tabular-nums">
              <div style="font-size:13px;font-weight:800;color:#fde68a;">~${s.estBm.toLocaleString()} Cr</div>
              <div style="font-size:11px;color:${s.estProfit >= 0 ? "var(--success)" : "var(--danger-text)"};">${s.estProfit >= 0 ? "+" : ""}${s.estProfit.toLocaleString()} Cr/t</div>
            </div>
          </div>
          <div class="station-row">
            <div class="station-tags">
              <strong style="color:var(--text)">${escapeHtml(s.stName)}</strong>
              <span class="badge badge-neutral">${escapeHtml(s.stType)}</span>
              <span class="badge badge-blue mono">${padLabel(s.padCode)}</span>
              <span class="badge badge-bm">Black Market Rule Match</span>
              ${s.eddnBm ? `<span class="badge badge-neutral" title="Also observed in EDDN station services">EDDN Black Market ✓</span>` : ""}
              ${s.eddnProhib ? `<span class="badge badge-neutral" title="Also listed in EDDN prohibitedCommodities">EDDN Prohibited ✓</span>` : ""}
              <span class="badge ${s.isDelaine && effDelaine > 0 ? "badge-green" : "badge-neutral"}" title="System Powerplay Faction (${escapeHtml(s.powerState)})">${escapeHtml(s.power)}</span>
              <span class="badge badge-neutral">${escapeHtml(s.ownerGov)}</span>
              ${s.ownerStates.map(st => `<span class="badge badge-blue">${escapeHtml(st)}</span>`).join("")}
            </div>
            <span class="mono tabular-nums" style="color:var(--muted)">
              ${s.distLs.toLocaleString()} ls · <span class="${stAgo.cls}" title="${escapeHtml(stAgo.utc)} / ${escapeHtml(stAgo.local)}">${escapeHtml(stAgo.rel)}</span>
            </span>
          </div>
          <div style="font-size:11px;color:var(--muted);">${escapeHtml(s.ruleText)}</div>
        </div>`;
    }).join("");

  const sellMoreBtn = document.getElementById("sellLoadMoreBtn");
  if (sells.length > igState.sellVisible) {
    sellMoreBtn.style.display = "block";
    sellMoreBtn.textContent = `Load more sell targets (${igState.sellVisible} / ${sells.length.toLocaleString()})`;
  } else {
    sellMoreBtn.style.display = "none";
  }
}

// ============================================================
// TAB 2: SYSTEMS (CROSS-STATION)
// ============================================================
function setSysRadius(val) {
  const n = Math.max(1, Math.min(1000, Math.round(Number(val) || 1)));
  sysState.maxRadius = n;
  document.getElementById("maxRadiusRange").value = String(n);
  document.getElementById("maxRadiusInput").value = String(n);
  document.getElementById("radiusLabel").textContent = `${n.toLocaleString()} ly`;
}

function applySysDefaultPreset(silent = false) {
  if (!dataset) return;
  resetSysFilters(true);
  const criminalIds = findGovIdsByMatcher(isCriminalGovName);

  sysState.includePlanetary = true;
  sysState.stationConditions[0].mode = "exists";
  sysState.stationConditions[0].govMode = "is";
  sysState.stationConditions[0].govIds = new Set(criminalIds);

  sysState.stationConditions[1].mode = "exists";
  sysState.stationConditions[1].typeIds = findDictIdsByNames("stType", ["Planetary Port", "Planetary Outpost"]);
  sysState.stationConditions[1].govMode = "not";
  sysState.stationConditions[1].govIds = new Set(criminalIds);
  sysState.stationConditions[1].stateMode = "any";
  sysState.stationConditions[1].stateIds = findDictIdsByNames("state", ["Boom", "Investment", "Public Holiday"]);

  sysState.system.secIds = findDictIdsByNames("sec", ["High"]);
  setSysRadius(250);

  if (!silent) {
    renderSysForm();
    showToast("Preset applied: Criminal station + Non-Criminal Planetary Port/Outpost (Boom/Investment/Public Holiday) · High Sec");
  }
}

function resetSysFilters(silent = false) {
  sysState.stationConditions.forEach(c => {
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
  Object.values(sysState.system).forEach(v => { if (v instanceof Set) v.clear(); });
  sysState.system.govMode = "is";
  sysState.system.stateMode = "any";
  sysState.popMin = 0;
  sysState.popMax = 0;
  sysState.maxDataAge = "any";

  document.getElementById("popMin").value = "0";
  document.getElementById("popMax").value = "0";
  document.getElementById("maxDataAge").value = "any";
  setSysRadius(1000);

  if (!silent) {
    renderSysForm();
    showToast("All system filters reset");
  }
}

function renderSysForm() {
  if (!dataset) return;
  const d = dataset.dicts;

  const pBtn = document.getElementById("togglePlanetary");
  pBtn.textContent = sysState.includePlanetary ? "Included (ON)" : "Orbital Only (OFF)";
  pBtn.className = sysState.includePlanetary ? "seg-btn active" : "seg-btn";

  // Station Conditions
  const stTypes = sortedDictEntries(d.stType);
  const govs = sortedDictEntries(d.gov, true);
  const states = sortedDictEntries(d.state);

  document.getElementById("stationConditionsContainer").innerHTML = sysState.stationConditions.map((c, idx) => {
    const isOff = c.mode === "off";
    const title = idx === 0 ? "STATION CONDITION #1" : "STATION CONDITION #2";
    const sub = idx === 0 ? "e.g., Station owned by Criminal faction" : "e.g., Planetary Port / Outpost owned by Non-Criminal faction";

    return `
      <div class="sub-card ${isOff ? "is-off" : ""}">
        <div class="sub-card-head">
          <div>
            <div class="cond-title">${title}</div>
            <div class="cond-sub">${sub}</div>
          </div>
          <div class="seg-group">
            <button type="button" data-action="condMode" data-idx="${idx}" data-val="exists" class="seg-btn ${c.mode === "exists" ? "active" : ""}">Exists</button>
            <button type="button" data-action="condMode" data-idx="${idx}" data-val="not_exists" class="seg-btn ${c.mode === "not_exists" ? "active-danger" : ""}">None</button>
            <button type="button" data-action="condMode" data-idx="${idx}" data-val="off" class="seg-btn ${c.mode === "off" ? "active-neutral" : ""}">Off</button>
          </div>
        </div>

        <div class="sub-card-body condition-stack ${isOff ? "disabled" : ""}">
          <div class="field cond-group">
            <div class="field-label-row">
              <span class="field-label soft">Station type</span>
              <div style="display:flex;gap:8px;align-items:center;">
                <button type="button" data-action="condStarports" data-idx="${idx}" class="link-btn accent">Starports only</button>
                <span style="color:var(--muted)">·</span>
                <button type="button" data-action="condClear" data-idx="${idx}" data-key="typeIds" class="link-btn">All</button>
              </div>
            </div>
            <div class="chip-list">
              ${stTypes.map(item => {
                const disabled = !sysState.includePlanetary && PLANETARY_TYPE_NAMES.has(item.name);
                const active = c.typeIds.has(item.id);
                const shortName = item.name.replace(" Starport", "");
                return `<button type="button" data-action="condToggle" data-idx="${idx}" data-key="typeIds" data-id="${item.id}" ${disabled ? "disabled" : ""}
                  class="chip ${active && !disabled ? "active" : ""}">${escapeHtml(shortName)}</button>`;
              }).join("")}
            </div>
          </div>

          <div class="cond-group mini-grid-3">
            <div class="field">
              <label class="field-label soft">Min. landing pad</label>
              <select data-action="condSelect" data-idx="${idx}" data-field="minPadCode" class="input-select compact">
                <option value="0" ${c.minPadCode === 0 ? "selected" : ""}>Any</option>
                <option value="2" ${c.minPadCode === 2 ? "selected" : ""}>Medium+</option>
                <option value="3" ${c.minPadCode === 3 ? "selected" : ""}>Large</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label soft">Max. station distance</label>
              <select data-action="condSelect" data-idx="${idx}" data-field="maxDistLs" class="input-select compact">
                <option value="0" ${c.maxDistLs === 0 ? "selected" : ""}>Any</option>
                <option value="500" ${c.maxDistLs === 500 ? "selected" : ""}>≤ 500 ls</option>
                <option value="1000" ${c.maxDistLs === 1000 ? "selected" : ""}>≤ 1,000 ls</option>
                <option value="2500" ${c.maxDistLs === 2500 ? "selected" : ""}>≤ 2,500 ls</option>
                <option value="5000" ${c.maxDistLs === 5000 ? "selected" : ""}>≤ 5,000 ls</option>
                <option value="10000" ${c.maxDistLs === 10000 ? "selected" : ""}>≤ 10,000 ls</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label soft">Black Market</label>
              <select data-action="condBm" data-idx="${idx}" class="input-select compact">
                <option value="0" ${!c.blackMarketOnly ? "selected" : ""}>Any</option>
                <option value="1" ${c.blackMarketOnly ? "selected" : ""}>Has Black Market</option>
              </select>
            </div>
          </div>

          <div class="field cond-group">
            <div class="field-label-row">
              <span class="field-label soft">Owner government</span>
              <div style="display:flex;gap:8px;align-items:center;">
                <button type="button" data-action="condClear" data-idx="${idx}" data-key="govIds" class="link-btn">All</button>
                <div class="seg-group">
                  <button type="button" data-action="condField" data-idx="${idx}" data-field="govMode" data-val="is" class="seg-btn ${c.govMode === "is" ? "active" : ""}">Is</button>
                  <button type="button" data-action="condField" data-idx="${idx}" data-field="govMode" data-val="not" class="seg-btn ${c.govMode === "not" ? "active-danger" : ""}">Not</button>
                </div>
              </div>
            </div>
            <div class="chip-list">
              ${govs.map(g => {
                const active = c.govIds.has(g.id);
                const cls = active ? (c.govMode === "not" ? "exclude" : "active") : "";
                return `<button type="button" data-action="condToggle" data-idx="${idx}" data-key="govIds" data-id="${g.id}" class="chip ${cls}">${escapeHtml(g.name)}</button>`;
              }).join("")}
            </div>
          </div>

          <div class="field cond-group">
            <div class="field-label-row">
              <span class="field-label soft">Owner faction state</span>
              <div style="display:flex;gap:8px;align-items:center;">
                <button type="button" data-action="condClear" data-idx="${idx}" data-key="stateIds" class="link-btn">All</button>
                <div class="seg-group">
                  <button type="button" data-action="condField" data-idx="${idx}" data-field="stateMode" data-val="all" class="seg-btn ${c.stateMode === "all" ? "active" : ""}">All</button>
                  <button type="button" data-action="condField" data-idx="${idx}" data-field="stateMode" data-val="any" class="seg-btn ${c.stateMode === "any" ? "active" : ""}">Any</button>
                  <button type="button" data-action="condField" data-idx="${idx}" data-field="stateMode" data-val="none" class="seg-btn ${c.stateMode === "none" ? "active-danger" : ""}">None</button>
                </div>
              </div>
            </div>
            <div class="chip-list">
              ${states.map(s => {
                const active = c.stateIds.has(s.id);
                const cls = active ? (c.stateMode === "none" ? "exclude" : "active") : "";
                return `<button type="button" data-action="condToggle" data-idx="${idx}" data-key="stateIds" data-id="${s.id}" class="chip ${cls}">${escapeHtml(s.name)}</button>`;
              }).join("")}
            </div>
          </div>
        </div>
      </div>`;
  }).join("");

  renderSysChips("securityChips", sortedDictEntries(d.sec, true), "secIds");
  renderSysChips("powerChips", sortedDictEntries(d.pwr), "pwrIds");
  renderSysChips("powerStateChips", sortedDictEntries(d.pws), "pwsIds");
  renderSysChips("sysGovChips", sortedDictEntries(d.gov, true), "govIds", sysState.system.govMode === "not");
  renderSysChips("sysStateChips", sortedDictEntries(d.state), "stateIds", sysState.system.stateMode === "none");
  renderSysChips("allegianceChips", sortedDictEntries(d.alg, true), "algIds");
  renderSysChips("economyChips", sortedDictEntries(d.eco, true), "ecoIds");

  document.getElementById("sysGovIs").className = `seg-btn ${sysState.system.govMode === "is" ? "active" : ""}`;
  document.getElementById("sysGovNot").className = `seg-btn ${sysState.system.govMode === "not" ? "active-danger" : ""}`;
  document.getElementById("sysStateAll").className = `seg-btn ${sysState.system.stateMode === "all" ? "active" : ""}`;
  document.getElementById("sysStateAny").className = `seg-btn ${sysState.system.stateMode === "any" ? "active" : ""}`;
  document.getElementById("sysStateNone").className = `seg-btn ${sysState.system.stateMode === "none" ? "active-danger" : ""}`;
}

function renderSysChips(containerId, items, setKey, isDanger = false) {
  const selected = sysState.system[setKey];
  document.getElementById(containerId).innerHTML = items.map(item => {
    const active = selected.has(item.id);
    const cls = active ? (isDanger ? "exclude" : "active") : "";
    return `<button type="button" data-action="sysToggle" data-key="${setKey}" data-id="${item.id}" class="chip ${cls}">${escapeHtml(item.name)}</button>`;
  }).join("");
}

function executeSystemSearch() {
  if (!dataset) return;
  sysState.viewMode = "results";
  sysState.visibleLimit = PAGE_SIZE;

  const { results, refFound } = executeSearch(dataset, refLookup, sysState);
  sysState.lastResults = results;

  const refWarn = document.getElementById("refWarn");
  refWarn.style.display = refFound || !sysState.refSystem.trim() ? "none" : "block";
  refWarn.textContent = "Reference system not found; calculating distance from (0, 0, 0).";

  document.getElementById("sysFormView").style.display = "none";
  document.getElementById("sysResultsView").style.display = "flex";
  renderSystemResults();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function backToSystemForm() {
  sysState.viewMode = "form";
  document.getElementById("sysResultsView").style.display = "none";
  document.getElementById("sysFormView").style.display = "block";
}

function renderSystemResults() {
  const dicts = dataset.dicts;
  const nowSec = Math.floor(Date.now() / 1000);
  const results = [...sysState.lastResults];

  results.sort((a, b) => {
    if (sysState.sortBy === "population") return b.sys[5] - a.sys[5] || a.dist - b.dist;
    if (sysState.sortBy === "updated") return b.sys[14] - a.sys[14] || a.dist - b.dist;
    if (sysState.sortBy === "station_updated") return b.latestStTs - a.latestStTs || a.dist - b.dist;
    return a.dist - b.dist;
  });

  const secNames = Array.from(sysState.system.secIds).map(id => dicts.sec[id]).filter(Boolean);
  document.getElementById("sysResultsSummary").innerHTML = `
    <span class="badge badge-blue">RESULTS</span>
    <strong style="font-size:15px;" class="mono tabular-nums">${results.length.toLocaleString()} systems found</strong>
    <span class="badge badge-neutral">Ref: ${escapeHtml(sysState.refSystem || "(0,0,0)")} · ≤ ${sysState.maxRadius.toLocaleString()} ly</span>
    ${secNames.length ? `<span class="badge badge-neutral">Sec: ${escapeHtml(secNames.join(", "))}</span>` : ""}`;

  const listEl = document.getElementById("resultsList");
  const loadMoreBtn = document.getElementById("loadMoreBtn");

  if (results.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div style="font-size:14px;font-weight:700;margin-bottom:4px;">No star systems match your criteria</div>
        <div style="font-size:12px;color:var(--muted);">Click "← Edit Search Conditions" to expand radius or relax filters.</div>
      </div>`;
    loadMoreBtn.style.display = "none";
    return;
  }

  const slice = results.slice(0, sysState.visibleLimit);
  const cond1 = sysState.stationConditions[0];
  const cond2 = sysState.stationConditions[1];
  const bothOff = cond1.mode === "off" && cond2.mode === "off";

  const renderStationCard = (st) => {
    const stType = dicts.stType[st[1]] || "Station";
    const ownerName = dicts.fac[st[4]] || "Unknown";
    const ownerGov = dicts.gov[st[5]] || "None";
    const ownerStates = decodeStateMask(st[6], dicts.state);
    const stAgo = formatRelativeTime(st[7], nowSec, LANG);

    return `
      <div class="station-item">
        <div class="station-row">
          <div class="station-tags">
            <strong style="color:var(--text)">${escapeHtml(st[0])}</strong>
            <span class="badge badge-neutral">${escapeHtml(stType)}</span>
            <span class="badge badge-blue mono">${padLabel(st[2])}</span>
            ${st[8] === 1 ? `<span class="badge badge-bm" title="Black Market">Black Market</span>` : ""}
          </div>
          <span class="mono tabular-nums" style="color:var(--muted)">${st[3].toLocaleString()} ls</span>
        </div>
        <div class="station-row" style="color:var(--muted)">
          <div class="station-tags">
            <span style="color:var(--text-soft)">${escapeHtml(ownerName)}</span>
            <span class="badge ${isCriminalGovName(ownerGov) ? "badge-criminal" : "badge-neutral"}">${escapeHtml(ownerGov)}</span>
            ${ownerStates.map(s => `<span class="badge badge-blue">${escapeHtml(s)}</span>`).join("")}
          </div>
          <span class="tabular-nums ${stAgo.cls}" title="${escapeHtml(stAgo.utc)} / ${escapeHtml(stAgo.local)}">
            Updated ${escapeHtml(stAgo.rel)}
          </span>
        </div>
      </div>`;
  };

  const renderCondBlock = (cond, title, color, matchedMap) => {
    if (cond.mode === "off") return "";
    if (cond.mode === "not_exists") {
      return `
        <div class="station-group-box">
          <div class="station-group-title" style="color:${color}">${title} (Excluded condition met)</div>
          <div style="font-size:12px;color:var(--muted)">0 matching stations in this system</div>
        </div>`;
    }
    const sts = matchedMap[cond.id] || [];
    return `
      <div class="station-group-box">
        <div class="station-group-title" style="color:${color}">${title} · matched (${sts.length})</div>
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

    const sysAgo = formatRelativeTime(sys[14], nowSec, LANG);
    const pwrAgo = formatRelativeTime(sys[15], nowSec, LANG);
    const facAgo = formatRelativeTime(sys[16], nowSec, LANG);

    const inaraUrl = `https://inara.cz/elite/starsystem/?search=${encodeURIComponent(sysName)}`;
    const spanshUrl = id64 ? `https://spansh.co.uk/system/${id64}` : "https://spansh.co.uk/systems";

    const allStations = (sys[17] || []).filter(st => {
      const typeName = dicts.stType[st[1]] || "";
      return sysState.includePlanetary || !PLANETARY_TYPE_NAMES.has(typeName);
    });

    return `
      <article class="result-card">
        <div class="result-top">
          <div class="result-left">
            <button type="button" data-copy-sys="${escapeHtml(sysName)}" class="sys-name-btn" title="Click to copy system name">
              <span>${escapeHtml(sysName)}</span>
              <span style="font-size:12px;color:var(--muted);font-weight:400;">❐</span>
            </button>
            <span class="badge badge-blue mono tabular-nums">${dist.toFixed(1)} ly</span>
            <span class="badge badge-neutral">${escapeHtml(sec)} Sec</span>
            <span class="badge badge-neutral tabular-nums">Pop ${formatPop(pop)}</span>
            <a href="${inaraUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">INARA ↗</a>
            <a href="${spanshUrl}" target="_blank" rel="noopener noreferrer" class="ext-link">Spansh ↗</a>
          </div>
          <div class="result-left" style="font-size:12px;">
            <span class="badge badge-neutral" title="Power: ${escapeHtml(pwrAgo.utc)} / ${escapeHtml(pwrAgo.local)}">
              <strong style="color:var(--text)">${escapeHtml(pwr)}</strong>
              <span style="color:var(--muted)">· ${escapeHtml(pws)}</span>
              <span class="${pwrAgo.cls} tabular-nums">(${escapeHtml(pwrAgo.rel)})</span>
            </span>
            <span class="${sysAgo.cls} tabular-nums" title="System: ${escapeHtml(sysAgo.utc)} / ${escapeHtml(sysAgo.local)}">
              System: <strong>${escapeHtml(sysAgo.rel)}</strong>
            </span>
          </div>
        </div>

        <div class="result-faction-strip">
          <div class="station-tags">
            <span style="color:var(--muted)">Controlling Faction:</span>
            <strong style="color:var(--text)">${escapeHtml(cfFac)}</strong>
            <span class="badge ${pwr === "Archon Delaine" ? "badge-green" : "badge-neutral"}" title="System Powerplay Faction (${escapeHtml(pws)})">${escapeHtml(pwr)}</span>
            <span class="badge ${isCriminalGovName(cfGov) ? "badge-criminal" : "badge-neutral"}">${escapeHtml(cfGov)}</span>
            <span style="color:var(--muted)">·</span>
            ${cfStates.map(s => `<span class="badge badge-blue">${escapeHtml(s)}</span>`).join("")}
          </div>
          <div style="display:flex;gap:10px;align-items:center;color:var(--muted);">
            <span>${escapeHtml(alg)} · ${escapeHtml(eco)}</span>
            <span class="${facAgo.cls} tabular-nums" title="Factions: ${escapeHtml(facAgo.utc)} / ${escapeHtml(facAgo.local)}">
              Factions ${escapeHtml(facAgo.rel)}
            </span>
          </div>
        </div>

        <div class="result-stations">
          ${bothOff ? `
            <div class="station-group-box">
              <div class="station-group-title" style="color:var(--text-soft)">Dockable stations (${allStations.length})</div>
              <div class="grid-2">${allStations.map(renderStationCard).join("")}</div>
            </div>
          ` : `
            <div class="grid-2">
              ${renderCondBlock(cond1, "STATION CONDITION #1", "var(--blue-text)", matchedByCond)}
              ${renderCondBlock(cond2, "STATION CONDITION #2", "var(--text-soft)", matchedByCond)}
            </div>
          `}
        </div>
      </article>`;
  }).join("");

  if (results.length > sysState.visibleLimit) {
    loadMoreBtn.style.display = "block";
    loadMoreBtn.textContent = `Load more results (Showing ${sysState.visibleLimit.toLocaleString()} / ${results.length.toLocaleString()})`;
  } else {
    loadMoreBtn.style.display = "none";
  }
}

// ============================================================
// SETTINGS MODAL
// ============================================================
function syncDelaineModalInputs() {
  const on = document.getElementById("setDelaineEnabled").checked;
  const pctInput = document.getElementById("setDelainePct");
  const prevCb = document.getElementById("setPreviewDelaine");
  const prevWrap = document.getElementById("previewDelaineWrap");
  pctInput.disabled = !on;
  pctInput.style.opacity = on ? "1" : "0.45";
  prevCb.disabled = !on;
  prevWrap.style.opacity = on ? "1" : "0.45";
}

function openSettings() {
  document.getElementById("setLowMult").value = settings.lowMult;
  document.getElementById("setMedMult").value = settings.medMult;
  document.getElementById("setHighMult").value = settings.highMult;
  document.getElementById("setDelaineEnabled").checked = settings.delaineEnabled;
  document.getElementById("setDelainePct").value = settings.delainePct;
  document.getElementById("setHideSuppressed").checked = settings.hideSuppressedPP;
  document.getElementById("setPreviewDelaine").checked = settings.previewDelaine;
  pickPreviewTier(settings.previewTier);
  syncDelaineModalInputs();
  document.getElementById("settingsModal").classList.add("open");
}

function closeSettings() {
  document.getElementById("settingsModal").classList.remove("open");
}

function pickPreviewTier(tier) {
  draftPreviewTier = tier;
  document.querySelectorAll("#setPreviewTierGroup [data-tier]").forEach(btn => {
    btn.className = "seg-btn" + (btn.getAttribute("data-tier") === tier ? " active" : "");
  });
}

function applySavedSettings() {
  settings = {
    lowMult: clampNum(document.getElementById("setLowMult").value, 0.1, 10, DEFAULT_SETTINGS.lowMult),
    medMult: clampNum(document.getElementById("setMedMult").value, 0.1, 10, DEFAULT_SETTINGS.medMult),
    highMult: clampNum(document.getElementById("setHighMult").value, 0.1, 10, DEFAULT_SETTINGS.highMult),
    delaineEnabled: document.getElementById("setDelaineEnabled").checked,
    delainePct: clampNum(document.getElementById("setDelainePct").value, 0, 100, DEFAULT_SETTINGS.delainePct),
    previewTier: draftPreviewTier,
    hideSuppressedPP: document.getElementById("setHideSuppressed").checked,
    previewDelaine: document.getElementById("setPreviewDelaine").checked
  };
  saveSettings(settings);
  closeSettings();
  renderIgForm();
  if (igState.viewMode === "results") renderIllegalResults();
  showToast("Settings saved & Black Market prices updated");
}

function resetSettingsToDefaults() {
  settings = { ...DEFAULT_SETTINGS };
  saveSettings(settings);
  openSettings();
  renderIgForm();
  if (igState.viewMode === "results") renderIllegalResults();
  showToast("Reset to default multipliers");
}

// ====== Autocomplete Helper (Shared by both tabs) ======
function bindAutocomplete(inputId, boxId, onUpdate) {
  const input = document.getElementById(inputId);
  const box = document.getElementById(boxId);

  function show() {
    if (!dataset) return;
    const val = input.value;
    onUpdate(val);
    const matches = searchSystemNames(dataset, val, 10);
    if (matches.length === 0 || (matches.length === 1 && matches[0][1].toLowerCase() === val.trim().toLowerCase())) {
      box.classList.remove("open");
      return;
    }
    box.innerHTML = matches.map(s => `
      <button type="button" data-pick="${escapeHtml(s[1])}" class="autocomplete-item">
        <strong>${escapeHtml(s[1])}</strong>
        <span class="mono" style="color:var(--muted)">${s[2].toFixed(0)}, ${s[3].toFixed(0)}, ${s[4].toFixed(0)}</span>
      </button>`).join("");
    box.classList.add("open");
  }

  input.addEventListener("input", show);
  input.addEventListener("focus", show);
  box.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pick]");
    if (!btn) return;
    const picked = btn.getAttribute("data-pick");
    input.value = picked;
    onUpdate(picked);
    box.classList.remove("open");
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(`#${inputId}`) && !e.target.closest(`#${boxId}`)) {
      box.classList.remove("open");
    }
  });
}

// ====== Event Binding ======
function bindEvents() {
  // Tabs
  document.getElementById("tabIllegalBtn").addEventListener("click", () => switchTab("illegal"));
  document.getElementById("tabSystemsBtn").addEventListener("click", () => switchTab("systems"));

  // Settings Modal
  document.getElementById("openSettingsBtn").addEventListener("click", openSettings);
  document.getElementById("inlineSettingsBtn").addEventListener("click", openSettings);
  document.getElementById("closeSettingsBtn").addEventListener("click", closeSettings);
  document.getElementById("cancelSettingsBtn").addEventListener("click", closeSettings);
  document.getElementById("saveSettingsBtn").addEventListener("click", applySavedSettings);
  document.getElementById("resetSettingsBtn").addEventListener("click", resetSettingsToDefaults);
  document.getElementById("settingsModal").addEventListener("click", (e) => {
    if (e.target.id === "settingsModal") closeSettings();
  });
  document.getElementById("setDelaineEnabled").addEventListener("change", syncDelaineModalInputs);
  document.getElementById("setPreviewTierGroup").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tier]");
    if (btn) pickPreviewTier(btn.getAttribute("data-tier"));
  });

  // Sortable Illegal Goods table headers
  document.querySelectorAll("thead th.sortable").forEach(th => {
    th.addEventListener("click", () => toggleGoodsSort(th.getAttribute("data-sort-col")));
  });

  // Tab 1: Illegal Goods Form Controls
  bindAutocomplete("igRefSystem", "igRefSuggestions", (val) => { igState.refSystem = val; });
  document.getElementById("igRadiusRange").addEventListener("input", (e) => setIgRadius(e.target.value));
  document.getElementById("igRadiusInput").addEventListener("input", (e) => setIgRadius(e.target.value));
  document.getElementById("igMinPad").addEventListener("change", (e) => { igState.minPadCode = Number(e.target.value) || 0; });
  document.getElementById("igMaxLs").addEventListener("change", (e) => { igState.maxDistLs = Number(e.target.value) || 0; });
  document.getElementById("igSellState").addEventListener("change", (e) => { igState.sellState = e.target.value; });

  document.getElementById("igSecChips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ig-sec]");
    if (!btn) return;
    const s = btn.getAttribute("data-ig-sec");
    igState.secs.has(s) ? igState.secs.delete(s) : igState.secs.add(s);
    if (igState.secs.size === 0) igState.secs.add(s);
    renderIgForm();
  });

  document.getElementById("igCatChips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ig-cat]");
    if (!btn) return;
    igState.category = btn.getAttribute("data-ig-cat");
    renderIgForm();
  });

  document.getElementById("goodsTableBody").addEventListener("click", (e) => {
    const row = e.target.closest("[data-good-row]");
    if (!row) return;
    igState.selectedSymbol = row.getAttribute("data-good-row");
    renderIgForm();
  });

  document.getElementById("goodsTableBody").addEventListener("dblclick", (e) => {
    const row = e.target.closest("[data-good-row]");
    if (!row) return;
    igState.selectedSymbol = row.getAttribute("data-good-row");
    renderIgForm();
    executeIllegalSearch();
  });

  document.getElementById("igSearchBtn").addEventListener("click", executeIllegalSearch);
  document.getElementById("igEditBtn").addEventListener("click", backToIllegalForm);
  document.getElementById("buySort").addEventListener("change", (e) => { igState.buySort = e.target.value; renderIllegalResults(); });
  document.getElementById("sellSort").addEventListener("change", (e) => { igState.sellSort = e.target.value; renderIllegalResults(); });
  document.getElementById("buyLoadMoreBtn").addEventListener("click", () => { igState.buyVisible += ROUTE_PAGE_SIZE; renderIllegalResults(); });
  document.getElementById("sellLoadMoreBtn").addEventListener("click", () => { igState.sellVisible += ROUTE_PAGE_SIZE; renderIllegalResults(); });

  // Tab 2: Systems Form Controls
  bindAutocomplete("refSystem", "refSuggestions", (val) => { sysState.refSystem = val; });
  document.getElementById("presetCriminalBtn").addEventListener("click", () => applySysDefaultPreset());
  document.getElementById("resetBtn").addEventListener("click", () => resetSysFilters());
  document.getElementById("maxRadiusRange").addEventListener("input", (e) => setSysRadius(e.target.value));
  document.getElementById("maxRadiusInput").addEventListener("input", (e) => setSysRadius(e.target.value));

  document.getElementById("togglePlanetary").addEventListener("click", () => {
    sysState.includePlanetary = !sysState.includePlanetary;
    renderSysForm();
  });
  document.getElementById("maxDataAge").addEventListener("change", (e) => { sysState.maxDataAge = e.target.value; });
  document.getElementById("popMin").addEventListener("change", (e) => { sysState.popMin = Number(e.target.value) || 0; });
  document.getElementById("popMax").addEventListener("change", (e) => { sysState.popMax = Number(e.target.value) || 0; });
  document.getElementById("sortBy").addEventListener("change", (e) => { sysState.sortBy = e.target.value; renderSystemResults(); });

  document.getElementById("additionalBtn").addEventListener("click", () => {
    const open = document.getElementById("additionalOptions").classList.toggle("open");
    document.getElementById("additionalBtn").textContent = open ? "HIDE ADDITIONAL OPTIONS ▴" : "VIEW ADDITIONAL OPTIONS ▾";
  });

  document.getElementById("sysGovIs").addEventListener("click", () => { sysState.system.govMode = "is"; renderSysForm(); });
  document.getElementById("sysGovNot").addEventListener("click", () => { sysState.system.govMode = "not"; renderSysForm(); });
  document.getElementById("sysStateAll").addEventListener("click", () => { sysState.system.stateMode = "all"; renderSysForm(); });
  document.getElementById("sysStateAny").addEventListener("click", () => { sysState.system.stateMode = "any"; renderSysForm(); });
  document.getElementById("sysStateNone").addEventListener("click", () => { sysState.system.stateMode = "none"; renderSysForm(); });

  document.querySelectorAll("[data-sys-clear]").forEach(btn => {
    btn.addEventListener("click", () => {
      sysState.system[btn.getAttribute("data-sys-clear")].clear();
      renderSysForm();
    });
  });

  const scContainer = document.getElementById("stationConditionsContainer");
  scContainer.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const action = el.getAttribute("data-action");
    const idx = Number(el.getAttribute("data-idx"));
    const cond = sysState.stationConditions[idx];
    if (!cond) return;

    if (action === "condMode") cond.mode = el.getAttribute("data-val");
    else if (action === "condField") cond[el.getAttribute("data-field")] = el.getAttribute("data-val");
    else if (action === "condToggle") {
      const key = el.getAttribute("data-key");
      const id = Number(el.getAttribute("data-id"));
      cond[key].has(id) ? cond[key].delete(id) : cond[key].add(id);
    } else if (action === "condClear") cond[el.getAttribute("data-key")].clear();
    else if (action === "condStarports") cond.typeIds = findStarportTypeIds();
    else return;

    renderSysForm();
  });

  scContainer.addEventListener("change", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el) return;
    const action = el.getAttribute("data-action");
    const idx = Number(el.getAttribute("data-idx"));
    const cond = sysState.stationConditions[idx];
    if (!cond) return;
    if (action === "condSelect") cond[el.getAttribute("data-field")] = Number(el.value) || 0;
    else if (action === "condBm") cond.blackMarketOnly = el.value === "1";
  });

  document.getElementById("systemPropsPanel").addEventListener("click", (e) => {
    const el = e.target.closest("[data-action='sysToggle']");
    if (!el) return;
    const key = el.getAttribute("data-key");
    const id = Number(el.getAttribute("data-id"));
    sysState.system[key].has(id) ? sysState.system[key].delete(id) : sysState.system[key].add(id);
    renderSysForm();
  });

  document.getElementById("searchBtn").addEventListener("click", executeSystemSearch);
  document.getElementById("sysEditBtn").addEventListener("click", backToSystemForm);
  document.getElementById("loadMoreBtn").addEventListener("click", () => { sysState.visibleLimit += PAGE_SIZE; renderSystemResults(); });

  // Global copy system name handler
  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-copy-sys]");
    if (!btn) return;
    const name = btn.getAttribute("data-copy-sys");
    if (navigator.clipboard) navigator.clipboard.writeText(name).catch(() => {});
    showToast(`Copied "${name}" (paste in Galaxy Map)`);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  loadDataset();
});
