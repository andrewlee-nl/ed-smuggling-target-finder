// Law & Disorder Black Market Spawn Rules, Prohibition Matrix, and Settings Persistence

export const SETTINGS_STORAGE_KEY = "ed_stf_settings_v3";

export const DEFAULT_SETTINGS = {
  lowMult: 1.3,
  medMult: 1.7,
  highMult: 2.1,
  delaineEnabled: false,
  delainePct: 30,
  previewTier: "high", // 'low' | 'med' | 'high'
  previewDelaine: false,
  hideSuppressedPP: false,
  buyPairing: "nearest", // 'nearest' | 'cheapest'
  cargoCap: 256,
  pageSize: 10
};

const VALID_PAGE_SIZES = new Set([10, 50, 100]);

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const parsedPageSize = Number(parsed.pageSize);
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        lowMult: clampNum(parsed.lowMult, 0.1, 10, DEFAULT_SETTINGS.lowMult),
        medMult: clampNum(parsed.medMult, 0.1, 10, DEFAULT_SETTINGS.medMult),
        highMult: clampNum(parsed.highMult, 0.1, 10, DEFAULT_SETTINGS.highMult),
        delaineEnabled: Boolean(parsed.delaineEnabled),
        delainePct: clampNum(parsed.delainePct, 0, 100, DEFAULT_SETTINGS.delainePct),
        buyPairing: parsed.buyPairing === "cheapest" ? "cheapest" : "nearest",
        cargoCap: Math.round(clampNum(parsed.cargoCap, 1, 2000, DEFAULT_SETTINGS.cargoCap)),
        pageSize: VALID_PAGE_SIZES.has(parsedPageSize) ? parsedPageSize : DEFAULT_SETTINGS.pageSize
      };
    }
  } catch (_) {}
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch (_) {}
}

export function clampNum(val, min, max, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export const BM_SUPPRESS_POWERS = new Set([
  "A. Lavigny-Duval",
  "Jerome Archer",
  "Pranav Antal",
  "Yuri Grom"
]);

export const PLANETARY_TYPE_NAMES = new Set([
  "Planetary Port",
  "Planetary Outpost",
  "Dockable Planet Station"
]);

export const STARPORT_TYPE_NAMES = new Set([
  "Coriolis Starport",
  "Ocellus Starport",
  "Orbis Starport",
  "Asteroid base",
  "Dodec Starport"
]);

const ALL_LAWFUL_GOVS = [
  "Democracy", "Corporate", "Dictatorship", "Feudal", "Patronage",
  "Communism", "Cooperative", "Confederacy", "Theocracy", "Prison Colony", "Prison"
];

export const COMMODITY_RULES = {
  ImperialSlaves: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Communism", "Cooperative", "Confederacy", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set(["Aisling Duval", "Felicia Winters", "Jerome Archer", "Edmund Mahon", "Nakato Kaine"]),
    prohibitedAllegiances: new Set(["Federation", "Alliance"]),
    empireException: true,
    summary: "Fed / Alliance / Aisling Duval / Democracy / Corp"
  },
  Slaves: {
    prohibitedGovs: new Set(ALL_LAWFUL_GOVS),
    prohibitedPowers: new Set(["Aisling Duval"]),
    summary: "All Non-Criminal Governments"
  },
  BasicNarcotics: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Feudal", "Patronage", "Communism", "Cooperative", "Confederacy", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set(["Aisling Duval", "Pranav Antal"]),
    summary: "Most Lawful Govs / Aisling / Antal"
  },
  OnionHeadC: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Feudal", "Patronage", "Communism", "Cooperative", "Confederacy", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set(["Aisling Duval", "Pranav Antal"]),
    summary: "Most Lawful Govs (Narcotic Class)"
  },
  NerveAgents: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Communism", "Cooperative", "Confederacy", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set(["Pranav Antal"]),
    summary: "Democracy / Corp / Communism / Theocracy"
  },
  BattleWeapons: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Feudal", "Patronage", "Cooperative", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Democracy / Corp / Feudal / Patronage / Theocracy"
  },
  PersonalWeapons: {
    prohibitedGovs: new Set(["Democracy", "Patronage", "Confederacy", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Democracy / Patronage / Confederacy / Theocracy"
  },
  NonLethalWeapons: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Theocracy / Prison Colony"
  },
  Landmines: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Confederacy", "Cooperative", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Democracy / Corp / Confederacy / Theocracy"
  },
  CombatStabilisers: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Communism", "Cooperative", "Confederacy", "Feudal", "Patronage", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set(["Pranav Antal"]),
    summary: "Most Lawful Govs / Pranav Antal"
  },
  Tobacco: {
    prohibitedGovs: new Set(["Democracy", "Corporate", "Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Democracy / Corporate / Theocracy / Prison Colony"
  },
  ConsumerTechnology: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Theocracy / Prison Colony"
  },
  PerformanceEnhancers: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set(["Pranav Antal"]),
    summary: "Pranav Antal / Theocracy / Prison Colony"
  },
  ProgenitorCells: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set(["Pranav Antal"]),
    summary: "Pranav Antal / Theocracy / Prison Colony"
  },
  BootlegLiquor: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison", "Democracy", "Corporate"]),
    prohibitedPowers: new Set([]),
    summary: "Democracy / Corp / Theocracy / Prison Colony"
  },
  Liquor: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Theocracy / Prison Colony"
  },
  Wine: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Theocracy / Prison Colony"
  },
  Beer: {
    prohibitedGovs: new Set(["Theocracy", "Prison Colony", "Prison"]),
    prohibitedPowers: new Set([]),
    summary: "Theocracy / Prison Colony"
  }
};

export function isCriminalGovName(name) {
  const low = (name || "").toLowerCase();
  return low === "criminal" || low === "anarchy";
}

export function getSecurityTierKey(secName) {
  if (secName === "High") return "high";
  if (secName === "Medium") return "med";
  if (secName === "Low") return "low";
  return null;
}

export function getMultForTier(tierKey, settings) {
  if (tierKey === "high") return settings.highMult;
  if (tierKey === "med") return settings.medMult;
  return settings.lowMult;
}

export function getEffectiveDelainePct(settings) {
  return settings.delaineEnabled ? (settings.delainePct || 0) : 0;
}

export function calcEstBmPrice(avgSell, tierKey, applyDelaine, settings) {
  const base = (avgSell || 0) * getMultForTier(tierKey, settings);
  const pct = applyDelaine ? getEffectiveDelainePct(settings) : 0;
  return Math.round(pct > 0 ? base * (1 + pct / 100) : base);
}

/**
 * Evaluates Law & Disorder Black Market spawn eligibility for a Non-Criminal station.
 * Returns { tierKey, ruleText } or null if ineligible.
 */
export function evaluateBlackMarketSpawnRule(secName, hasCrimFaction, crimOwnsPort, isPlanetary, ownerGov, isLockdown) {
  if (isCriminalGovName(ownerGov)) return null;
  if (ownerGov === "Engineer" || ownerGov === "Private Ownership" || ownerGov === "None") return null;
  if (isLockdown) return null;

  if (secName === "High") {
    if (crimOwnsPort && isPlanetary) {
      return { tierKey: "high", ruleText: "Rule: High Sec + Criminal owns dockable port → Planetary Port/Outpost" };
    }
    return null;
  }
  if (secName === "Medium") {
    if (crimOwnsPort) {
      return { tierKey: "med", ruleText: "Rule: Medium Sec + Criminal owns dockable port → All Non-Criminal ports" };
    }
    return null;
  }
  if (secName === "Low") {
    if (hasCrimFaction || crimOwnsPort) {
      return { tierKey: "low", ruleText: "Rule: Low Sec + Criminal faction present → All Non-Criminal ports" };
    }
    return null;
  }
  return null;
}

export function isCommodityProhibitedByRule(symbol, ownerGov, allegiance, power) {
  if (isCriminalGovName(ownerGov)) return false;
  const rule = COMMODITY_RULES[symbol];
  if (!rule) return false;

  if (rule.prohibitedPowers && rule.prohibitedPowers.has(power)) return true;
  if (rule.prohibitedAllegiances && rule.prohibitedAllegiances.has(allegiance)) return true;

  // Imperial Slaves are legal in Empire space unless prohibited by Power (Aisling Duval)
  if (rule.empireException && allegiance === "Empire") {
    return false;
  }
  return rule.prohibitedGovs.has(ownerGov);
}
