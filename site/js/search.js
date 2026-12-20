// High-speed browser-side search engine for compact Spansh system index
// System tuple layout:
// [0:id64, 1:name, 2:x, 3:y, 4:z, 5:pop, 6:secId, 7:pwrId, 8:pwsId, 9:algId, 10:ecoId,
//  11:cfFacId, 12:cfGovId, 13:cfStateMask, 14:sysTs, 15:pwrTs, 16:facTs, 17:stations]
//
// Station tuple layout:
// [0:name, 1:stTypeId, 2:padCode, 3:distLs, 4:ownerFacId, 5:ownerGovId, 6:ownerStateMask, 7:stTs, 8:hasBM]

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

export function buildSystemLookup(dataset) {
  const byLowerName = new Map();
  const systems = dataset.systems || [];
  for (let i = 0; i < systems.length; i++) {
    const s = systems[i];
    byLowerName.set(s[1].toLowerCase(), s);
  }
  return byLowerName;
}

export function searchSystemNames(dataset, query, limit = 12) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const prefixMatches = [];
  const containsMatches = [];
  const systems = dataset.systems || [];

  for (let i = 0; i < systems.length; i++) {
    const s = systems[i];
    const low = s[1].toLowerCase();
    if (low.startsWith(q)) {
      prefixMatches.push(s);
      if (prefixMatches.length >= limit) break;
    } else if (containsMatches.length < limit && low.includes(q)) {
      containsMatches.push(s);
    }
  }
  return prefixMatches.concat(containsMatches).slice(0, limit);
}

function buildMaskFromIds(idSet) {
  let mask = 0;
  for (const id of idSet) {
    if (id >= 0 && id < 31) {
      mask |= (1 << id);
    }
  }
  return mask;
}

function matchStateMask(entityMask, filterMask, mode) {
  if (filterMask === 0) return true;
  if (mode === "all") return (entityMask & filterMask) === filterMask;
  if (mode === "any") return (entityMask & filterMask) !== 0;
  if (mode === "none") return (entityMask & filterMask) === 0;
  return true;
}

function matchStationTuple(st, cond, planetaryTypeIds, includePlanetary, stateFilterMask) {
  if (!includePlanetary && planetaryTypeIds.has(st[1])) return false;
  if (cond.typeIds.size > 0 && !cond.typeIds.has(st[1])) return false;
  if (cond.minPadCode > 0 && st[2] < cond.minPadCode) return false;
  if (cond.maxDistLs > 0 && st[3] > cond.maxDistLs) return false;
  if (cond.blackMarketOnly && st[8] !== 1) return false;

  if (cond.govIds.size > 0) {
    const inSet = cond.govIds.has(st[5]);
    if (cond.govMode === "is" && !inSet) return false;
    if (cond.govMode === "not" && inSet) return false;
  }

  if (!matchStateMask(st[6], stateFilterMask, cond.stateMode)) return false;
  return true;
}

export function executeSearch(dataset, refLookup, filters) {
  const systems = dataset.systems || [];
  const dicts = dataset.dicts || {};

  // Resolve reference coordinates
  const refKey = (filters.refSystem || "").trim().toLowerCase();
  const refSys = refLookup.get(refKey);
  const refFound = Boolean(refSys);
  const rx = refSys ? refSys[2] : 0;
  const ry = refSys ? refSys[3] : 0;
  const rz = refSys ? refSys[4] : 0;

  const maxRadius = Math.max(1, Math.min(1000, Number(filters.maxRadius) || 1000));
  const maxRadiusSq = maxRadius * maxRadius;

  const popMin = Number(filters.popMin) || 0;
  const popMax = Number(filters.popMax) || 0;

  const nowSec = Math.floor(Date.now() / 1000);
  const maxAgeDays = filters.maxDataAge === "any" ? 0 : Number(filters.maxDataAge) || 0;
  const minTs = maxAgeDays > 0 ? nowSec - maxAgeDays * 86400 : 0;

  // Precompute planetary type IDs
  const planetaryTypeIds = new Set();
  (dicts.stType || []).forEach((name, idx) => {
    if (PLANETARY_TYPE_NAMES.has(name)) planetaryTypeIds.add(idx);
  });

  // Precompute system state mask
  const sysStateMask = buildMaskFromIds(filters.system.stateIds);

  // Precompute active station conditions
  const activeConds = [];
  for (const cond of filters.stationConditions) {
    if (cond.mode === "off") continue;
    activeConds.push({
      cond,
      stateMask: buildMaskFromIds(cond.stateIds)
    });
  }

  const results = [];

  for (let i = 0; i < systems.length; i++) {
    const s = systems[i];

    // 1. Fast 3D bounding-box check
    const dx = s[2] - rx;
    if (dx > maxRadius || dx < -maxRadius) continue;
    const dy = s[3] - ry;
    if (dy > maxRadius || dy < -maxRadius) continue;
    const dz = s[4] - rz;
    if (dz > maxRadius || dz < -maxRadius) continue;

    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > maxRadiusSq) continue;

    // 2. System scalar filters
    if (popMin > 0 && s[5] < popMin) continue;
    if (popMax > 0 && s[5] > popMax) continue;
    if (minTs > 0 && s[14] < minTs) continue;

    if (filters.system.secIds.size > 0 && !filters.system.secIds.has(s[6])) continue;
    if (filters.system.pwrIds.size > 0 && !filters.system.pwrIds.has(s[7])) continue;
    if (filters.system.pwsIds.size > 0 && !filters.system.pwsIds.has(s[8])) continue;
    if (filters.system.algIds.size > 0 && !filters.system.algIds.has(s[9])) continue;
    if (filters.system.ecoIds.size > 0 && !filters.system.ecoIds.has(s[10])) continue;

    if (filters.system.govIds.size > 0) {
      const hasGov = filters.system.govIds.has(s[12]);
      if (filters.system.govMode === "is" && !hasGov) continue;
      if (filters.system.govMode === "not" && hasGov) continue;
    }

    if (!matchStateMask(s[13], sysStateMask, filters.system.stateMode)) continue;

    // 3. Cross-station conditions (AND across all active slots)
    const stations = s[17] || [];
    let ok = true;
    const matchedByCond = {};
    let latestMatchedStTs = 0;

    for (let c = 0; c < activeConds.length; c++) {
      const { cond, stateMask } = activeConds[c];
      const matches = [];
      for (let j = 0; j < stations.length; j++) {
        const st = stations[j];
        if (matchStationTuple(st, cond, planetaryTypeIds, filters.includePlanetary, stateMask)) {
          matches.push(st);
          if (st[7] > latestMatchedStTs) latestMatchedStTs = st[7];
        }
      }
      if (cond.mode === "exists" && matches.length === 0) {
        ok = false;
        break;
      }
      if (cond.mode === "not_exists" && matches.length > 0) {
        ok = false;
        break;
      }
      matchedByCond[cond.id] = matches;
    }

    if (!ok) continue;

    // If no active station conditions, compute latest dockable station ts for sorting
    if (activeConds.length === 0) {
      for (let j = 0; j < stations.length; j++) {
        const st = stations[j];
        if (!filters.includePlanetary && planetaryTypeIds.has(st[1])) continue;
        if (st[7] > latestMatchedStTs) latestMatchedStTs = st[7];
      }
    }

    results.push({
      sys: s,
      dist: Math.sqrt(distSq),
      matchedByCond,
      latestStTs: latestMatchedStTs
    });
  }

  // 4. Sort
  const sortBy = filters.sortBy || "distance";
  results.sort((a, b) => {
    if (sortBy === "population") return b.sys[5] - a.sys[5] || a.dist - b.dist;
    if (sortBy === "updated") return b.sys[14] - a.sys[14] || a.dist - b.dist;
    if (sortBy === "station_updated") return b.latestStTs - a.latestStTs || a.dist - b.dist;
    return a.dist - b.dist;
  });

  return { results, refFound };
}

export function decodeStateMask(mask, stateDict) {
  const out = [];
  for (let i = 0; i < stateDict.length && i < 31; i++) {
    if ((mask & (1 << i)) !== 0) {
      out.push(stateDict[i]);
    }
  }
  return out.length > 0 ? out : ["None"];
}
