// High-speed browser-side search engine for both ILLEGAL GOODS and SYSTEMS (CROSS-STATION) tabs.
//
// System tuple layout (v2, 19 fields):
// [0:id64, 1:name, 2:x, 3:y, 4:z, 5:pop, 6:secId, 7:pwrId, 8:pwsId, 9:algId, 10:ecoId,
//  11:cfFacId, 12:cfGovId, 13:cfStateMask, 14:sysTs, 15:pwrTs, 16:facTs, 17:stations, 18:hasCrimFac]
//
// Station tuple layout (v2, 10 fields):
// [0:name, 1:stTypeId, 2:padCode, 3:distLs, 4:ownerFacId, 5:ownerGovId, 6:ownerStateMask,
//  7:stTs, 8:hasBM, 9:prohibMask]

import {
  PLANETARY_TYPE_NAMES,
  STARPORT_TYPE_NAMES,
  BM_SUPPRESS_POWERS,
  isCriminalGovName,
  evaluateBlackMarketSpawnRule,
  isCommodityProhibitedByRule,
  calcEstBmPrice
} from "./rules.js";

export { PLANETARY_TYPE_NAMES, STARPORT_TYPE_NAMES };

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

export function decodeStateMask(mask, stateDict) {
  const out = [];
  for (let i = 0; i < stateDict.length && i < 31; i++) {
    if ((mask & (1 << i)) !== 0) {
      out.push(stateDict[i]);
    }
  }
  return out.length > 0 ? out : ["None"];
}

// ====== TAB 1: ILLEGAL GOODS — BUY SUPPLY SEARCH ======
// Supply tuple layout:
// [0:sysName, 1:x, 2:y, 3:z, 4:stName, 5:stTypeId, 6:padCode,
//  7:distLs, 8:ownerGovId, 9:buyPrice, 10:supply, 11:mktTs, 12:id64]
export function searchBuyLocations(supplyData, refLookup, filters, radiusOverride = 0) {
  const refKey = (filters.refSystem || "").trim().toLowerCase();
  const refSys = refLookup.get(refKey);
  const rx = refSys ? refSys[2] : 0;
  const ry = refSys ? refSys[3] : 0;
  const rz = refSys ? refSys[4] : 0;

  const baseRadius = Math.max(1, Math.min(1000, Number(filters.maxRadius) || 250));
  const maxRadius = radiusOverride > 0 ? radiusOverride : baseRadius;
  const useRadiusCap = maxRadius < 99999;
  const maxRadiusSq = maxRadius * maxRadius;
  const minPadCode = Number(filters.minPadCode) || 0;
  const maxDistLs = Number(filters.maxDistLs) || 0;

  const rows = supplyData?.stations || [];
  const stTypeDict = supplyData?.dicts?.stType || [];
  const govDict = supplyData?.dicts?.gov || [];
  const out = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const dx = r[1] - rx;
    const dy = r[2] - ry;
    const dz = r[3] - rz;
    if (useRadiusCap) {
      if (dx > maxRadius || dx < -maxRadius) continue;
      if (dy > maxRadius || dy < -maxRadius) continue;
      if (dz > maxRadius || dz < -maxRadius) continue;
    }

    const distSq = dx * dx + dy * dy + dz * dz;
    if (useRadiusCap && distSq > maxRadiusSq) continue;

    if (minPadCode > 0 && r[6] < minPadCode) continue;
    if (maxDistLs > 0 && r[7] > maxDistLs) continue;

    out.push({
      buyKey: `${r[12] || r[0]}|${r[4]}`,
      sysName: r[0],
      x: r[1],
      y: r[2],
      z: r[3],
      dist: Math.sqrt(distSq),
      stName: r[4],
      stType: stTypeDict[r[5]] || "Station",
      padCode: r[6],
      distLs: r[7],
      ownerGov: govDict[r[8]] || "None",
      buyPrice: r[9],
      supply: r[10],
      mktTs: r[11],
      id64: r[12] || 0
    });
  }

  const sortBy = filters.buySort || "distance";
  out.sort((a, b) => {
    if (sortBy === "price") return a.buyPrice - b.buyPrice || a.dist - b.dist;
    if (sortBy === "supply") return b.supply - a.supply || a.dist - b.dist;
    return a.dist - b.dist || a.buyPrice - b.buyPrice;
  });

  return out;
}

// Integer spatial hash key (zero string allocations; handles coords up to ±80,000 ly safely)
function cellKey(cx, cy, cz) {
  return (cx + 8192) * 268435456 + (cy + 8192) * 16384 + (cz + 8192);
}

function insertTopNearest(topBuys, topDistSq, candidate, distSq, maxK) {
  const len = topBuys.length;
  if (len === maxK) {
    const lastDistSq = topDistSq[maxK - 1];
    if (distSq > lastDistSq) return;
    if (distSq === lastDistSq && candidate.buyPrice >= topBuys[maxK - 1].buyPrice) return;
  }
  let pos = len < maxK ? len : maxK - 1;
  while (pos > 0) {
    const prevDistSq = topDistSq[pos - 1];
    if (distSq < prevDistSq || (distSq === prevDistSq && candidate.buyPrice < topBuys[pos - 1].buyPrice)) {
      topBuys[pos] = topBuys[pos - 1];
      topDistSq[pos] = prevDistSq;
      pos--;
    } else {
      break;
    }
  }
  topBuys[pos] = candidate;
  topDistSq[pos] = distSq;
}

function insertTopCheapest(topBuys, topDistSq, candidate, distSq, maxK) {
  const len = topBuys.length;
  if (len === maxK) {
    const lastPrice = topBuys[maxK - 1].buyPrice;
    if (candidate.buyPrice > lastPrice) return;
    if (candidate.buyPrice === lastPrice && distSq >= topDistSq[maxK - 1]) return;
  }
  let pos = len < maxK ? len : maxK - 1;
  while (pos > 0) {
    const prevPrice = topBuys[pos - 1].buyPrice;
    if (candidate.buyPrice < prevPrice || (candidate.buyPrice === prevPrice && distSq < topDistSq[pos - 1])) {
      topBuys[pos] = topBuys[pos - 1];
      topDistSq[pos] = topDistSq[pos - 1];
      pos--;
    } else {
      break;
    }
  }
  topBuys[pos] = candidate;
  topDistSq[pos] = distSq;
}

// Ultra-fast zero-allocation spatial-hashed Top-K pairing of Buy sources per Sell Target
export function pairSellCentricRoutes(sellTargets, buyPool, good, buyMode = "nearest", settings, maxAltBuys = 6) {
  const pool = buyPool || [];
  const fineSize = 20;
  const coarseSize = 100;
  let fineGrid = null;
  let coarseGrid = null;
  let cheapestPool = null;

  if (pool.length > 0) {
    if (buyMode === "cheapest") {
      cheapestPool = [...pool]
        .sort((a, b) => a.buyPrice - b.buyPrice || a.dist - b.dist)
        .slice(0, 80);
    } else {
      fineGrid = new Map();
      coarseGrid = new Map();
      for (let i = 0; i < pool.length; i++) {
        const b = pool[i];
        const fk = cellKey(Math.floor(b.x / fineSize), Math.floor(b.y / fineSize), Math.floor(b.z / fineSize));
        let fb = fineGrid.get(fk);
        if (!fb) { fb = []; fineGrid.set(fk, fb); }
        fb.push(b);

        const ck = cellKey(Math.floor(b.x / coarseSize), Math.floor(b.y / coarseSize), Math.floor(b.z / coarseSize));
        let cb = coarseGrid.get(ck);
        if (!cb) { cb = []; coarseGrid.set(ck, cb); }
        cb.push(b);
      }
    }
  }

  const out = [];
  for (let i = 0; i < sellTargets.length; i++) {
    const s = sellTargets[i];
    if (settings.hideSuppressedPP && s.ppSuppressed) continue;

    const estBm = calcEstBmPrice(good.avgSell, s.tierKey, s.isDelaine, settings);
    const topBuys = [];
    const topDistSq = [];

    if (pool.length > 0) {
      const sx = s.x;
      const sy = s.y;
      const sz = s.z;

      if (buyMode === "cheapest") {
        for (let k = 0; k < cheapestPool.length; k++) {
          const b = cheapestPool[k];
          const dx = b.x - sx;
          const dy = b.y - sy;
          const dz = b.z - sz;
          insertTopCheapest(topBuys, topDistSq, b, dx * dx + dy * dy + dz * dz, maxAltBuys);
        }
      } else {
        const cx = Math.floor(sx / fineSize);
        const cy = Math.floor(sy / fineSize);
        const cz = Math.floor(sz / fineSize);

        // Expand shell by shell from r=0 (exact 20 ly cell) up to r=4 (~80-100 ly)
        // Stop immediately as soon as maxAltBuys are guaranteed closer than any outer shell
        let exactFound = false;
        for (let r = 0; r <= 4; r++) {
          for (let dx = -r; dx <= r; dx++) {
            const absDx = dx < 0 ? -dx : dx;
            for (let dy = -r; dy <= r; dy++) {
              const absDy = dy < 0 ? -dy : dy;
              for (let dz = -r; dz <= r; dz++) {
                if (r > 0 && absDx < r && absDy < r && (dz < 0 ? -dz : dz) < r) continue;
                const bucket = fineGrid.get(cellKey(cx + dx, cy + dy, cz + dz));
                if (!bucket) continue;
                for (let k = 0; k < bucket.length; k++) {
                  const b = bucket[k];
                  const ddx = b.x - sx;
                  const ddy = b.y - sy;
                  const ddz = b.z - sz;
                  insertTopNearest(topBuys, topDistSq, b, ddx * ddx + ddy * ddy + ddz * ddz, maxAltBuys);
                }
              }
            }
          }

          if (topBuys.length === maxAltBuys) {
            const minFace = Math.min(
              sx - (cx - r) * fineSize,
              (cx + r + 1) * fineSize - sx,
              sy - (cy - r) * fineSize,
              (cy + r + 1) * fineSize - sy,
              sz - (cz - r) * fineSize,
              (cz + r + 1) * fineSize - sz
            );
            if (minFace > 0 && topDistSq[maxAltBuys - 1] <= minFace * minFace) {
              exactFound = true;
              break;
            }
          }
        }

        // Coarse grid fallback for sparse commodities or fringe systems
        if (!exactFound && topBuys.length < maxAltBuys) {
          const seen = new Set(topBuys.map(b => b.buyKey));
          const gx = Math.floor(sx / coarseSize);
          const gy = Math.floor(sy / coarseSize);
          const gz = Math.floor(sz / coarseSize);
          for (let r = 0; r <= 3; r++) {
            for (let dx = -r; dx <= r; dx++) {
              const absDx = dx < 0 ? -dx : dx;
              for (let dy = -r; dy <= r; dy++) {
                const absDy = dy < 0 ? -dy : dy;
                for (let dz = -r; dz <= r; dz++) {
                  if (r > 0 && absDx < r && absDy < r && (dz < 0 ? -dz : dz) < r) continue;
                  const bucket = coarseGrid.get(cellKey(gx + dx, gy + dy, gz + dz));
                  if (!bucket) continue;
                  for (let k = 0; k < bucket.length; k++) {
                    const b = bucket[k];
                    if (seen.has(b.buyKey)) continue;
                    seen.add(b.buyKey);
                    const ddx = b.x - sx;
                    const ddy = b.y - sy;
                    const ddz = b.z - sz;
                    insertTopNearest(topBuys, topDistSq, b, ddx * ddx + ddy * ddy + ddz * ddz, maxAltBuys);
                  }
                }
              }
            }
            if (topBuys.length === maxAltBuys) break;
          }

          // Final safety fallback if pool is tiny and very far away
          if (topBuys.length === 0) {
            const step = pool.length > 2000 ? Math.ceil(pool.length / 2000) : 1;
            for (let k = 0; k < pool.length; k += step) {
              const b = pool[k];
              const ddx = b.x - sx;
              const ddy = b.y - sy;
              const ddz = b.z - sz;
              insertTopNearest(topBuys, topDistSq, b, ddx * ddx + ddy * ddy + ddz * ddz, maxAltBuys);
            }
          }
        }
      }
    }

    const rankedBuys = new Array(topBuys.length);
    for (let k = 0; k < topBuys.length; k++) {
      rankedBuys[k] = { ...topBuys[k], hopDist: Math.sqrt(topDistSq[k]) };
    }

    out.push({
      ...s,
      sellKey: `${good.symbol}|${s.id64 || s.sysName}|${s.stName}`,
      estBm,
      rankedBuys
    });
  }

  return out;
}

// ====== TAB 1: ILLEGAL GOODS — RULE-BASED BLACK MARKET SELL SEARCH ======
export function searchBlackMarketSellTargets(dataset, refLookup, good, filters, settings) {
  const systems = dataset.systems || [];
  const dicts = dataset.dicts || {};

  const refKey = (filters.refSystem || "").trim().toLowerCase();
  const refSys = refLookup.get(refKey);
  const refFound = Boolean(refSys);
  const rx = refSys ? refSys[2] : 0;
  const ry = refSys ? refSys[3] : 0;
  const rz = refSys ? refSys[4] : 0;

  const maxRadius = Math.max(1, Math.min(1000, Number(filters.maxRadius) || 250));
  const maxRadiusSq = maxRadius * maxRadius;
  const minPadCode = Number(filters.minPadCode) || 0;
  const maxDistLs = Number(filters.maxDistLs) || 0;
  const allowedSecs = filters.secs; // Set of 'High' | 'Medium' | 'Low'
  const boomFilter = filters.sellState === "boom_set";

  const planetaryTypeIds = new Set();
  (dicts.stType || []).forEach((name, idx) => {
    if (PLANETARY_TYPE_NAMES.has(name)) planetaryTypeIds.add(idx);
  });

  const crimGovIds = new Set();
  (dicts.gov || []).forEach((name, idx) => {
    if (isCriminalGovName(name)) crimGovIds.add(idx);
  });

  const lockdownIdx = (dicts.state || []).findIndex(s => s === "Lockdown");
  const lockdownBit = lockdownIdx >= 0 && lockdownIdx < 31 ? (1 << lockdownIdx) : 0;

  let boomSetMask = 0;
  ["Boom", "Investment", "Public Holiday"].forEach(stName => {
    const idx = (dicts.state || []).indexOf(stName);
    if (idx >= 0 && idx < 31) boomSetMask |= (1 << idx);
  });

  const goodBitMask = (good.bit >= 0 && good.bit < 31) ? (1 << good.bit) : 0;
  const results = [];

  for (let i = 0; i < systems.length; i++) {
    const s = systems[i];

    const dx = s[2] - rx;
    if (dx > maxRadius || dx < -maxRadius) continue;
    const dy = s[3] - ry;
    if (dy > maxRadius || dy < -maxRadius) continue;
    const dz = s[4] - rz;
    if (dz > maxRadius || dz < -maxRadius) continue;

    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > maxRadiusSq) continue;

    const secName = dicts.sec[s[6]] || "Unknown";
    if (!allowedSecs.has(secName)) continue;

    const stations = s[17] || [];
    if (stations.length === 0) continue;

    // Determine whether a Criminal faction owns >= 1 eligible dockable port in this system
    let crimOwnsPort = false;
    for (let j = 0; j < stations.length; j++) {
      if (crimGovIds.has(stations[j][5])) {
        crimOwnsPort = true;
        break;
      }
    }
    const hasCrimFaction = s[18] === 1 || crimOwnsPort || crimGovIds.has(s[12]);

    // Quick system-level skip by Law & Disorder rule
    if ((secName === "High" || secName === "Medium") && !crimOwnsPort) continue;
    if (secName === "Low" && !hasCrimFaction) continue;

    const power = dicts.pwr[s[7]] || "Unoccupied";
    const powerState = dicts.pws[s[8]] || "Unoccupied";
    const allegiance = dicts.alg[s[9]] || "None";
    const isDelaine = power === "Archon Delaine";
    const ppSuppressed = BM_SUPPRESS_POWERS.has(power) && (powerState === "Fortified" || powerState === "Stronghold");
    if (settings.hideSuppressedPP && ppSuppressed) continue;

    const dist = Math.sqrt(distSq);

    for (let j = 0; j < stations.length; j++) {
      const st = stations[j];
      if (minPadCode > 0 && st[2] < minPadCode) continue;
      if (maxDistLs > 0 && st[3] > maxDistLs) continue;

      const ownerGov = dicts.gov[st[5]] || "None";
      const isPlanetary = planetaryTypeIds.has(st[1]);
      const isLockdown = lockdownBit !== 0 && (st[6] & lockdownBit) !== 0;

      const ruleMatch = evaluateBlackMarketSpawnRule(
        secName, hasCrimFaction, crimOwnsPort, isPlanetary, ownerGov, isLockdown
      );
      if (!ruleMatch) continue;

      if (boomFilter && boomSetMask !== 0 && (st[6] & boomSetMask) === 0) continue;

      const prohibitedByRule = isCommodityProhibitedByRule(good.symbol, ownerGov, allegiance, power);
      const eddnProhib = goodBitMask !== 0 && ((st[9] || 0) & goodBitMask) !== 0;
      if (!prohibitedByRule && !eddnProhib) continue;

      const estBm = calcEstBmPrice(good.avgSell, ruleMatch.tierKey, isDelaine, settings);
      const estProfit = estBm - good.minBuy;

      results.push({
        id64: s[0],
        sysName: s[1],
        x: s[2],
        y: s[3],
        z: s[4],
        dist,
        secName,
        tierKey: ruleMatch.tierKey,
        ruleText: ruleMatch.ruleText,
        power,
        powerState,
        isDelaine,
        ppSuppressed,
        stName: st[0],
        stType: dicts.stType[st[1]] || "Station",
        padCode: st[2],
        distLs: st[3],
        ownerFac: dicts.fac[st[4]] || "Unknown",
        ownerGov,
        ownerStates: decodeStateMask(st[6], dicts.state),
        stTs: st[7],
        sysTs: s[14],
        eddnBm: st[8] === 1,
        eddnProhib,
        estBm,
        estProfit
      });
    }
  }

  const sortBy = filters.sellSort || "profit";
  results.sort((a, b) => {
    if (sortBy === "distance") return a.dist - b.dist || b.estProfit - a.estProfit;
    if (sortBy === "updated") return b.stTs - a.stTs || a.dist - b.dist;
    return b.estProfit - a.estProfit || a.dist - b.dist;
  });

  return { results, refFound };
}

// ====== TAB 2: SYSTEMS (CROSS-STATION) SEARCH ======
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

  const planetaryTypeIds = new Set();
  (dicts.stType || []).forEach((name, idx) => {
    if (PLANETARY_TYPE_NAMES.has(name)) planetaryTypeIds.add(idx);
  });

  const sysStateMask = buildMaskFromIds(filters.system.stateIds);
  const activeConds = [];
  for (const cond of filters.stationConditions) {
    if (cond.mode === "off") continue;
    activeConds.push({ cond, stateMask: buildMaskFromIds(cond.stateIds) });
  }

  const results = [];

  for (let i = 0; i < systems.length; i++) {
    const s = systems[i];

    const dx = s[2] - rx;
    if (dx > maxRadius || dx < -maxRadius) continue;
    const dy = s[3] - ry;
    if (dy > maxRadius || dy < -maxRadius) continue;
    const dz = s[4] - rz;
    if (dz > maxRadius || dz < -maxRadius) continue;

    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > maxRadiusSq) continue;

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
      if (cond.mode === "exists" && matches.length === 0) { ok = false; break; }
      if (cond.mode === "not_exists" && matches.length > 0) { ok = false; break; }
      matchedByCond[cond.id] = matches;
    }

    if (!ok) continue;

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

  const sortBy = filters.sortBy || "distance";
  results.sort((a, b) => {
    if (sortBy === "population") return b.sys[5] - a.sys[5] || a.dist - b.dist;
    if (sortBy === "updated") return b.sys[14] - a.sys[14] || a.dist - b.dist;
    if (sortBy === "station_updated") return b.latestStTs - a.latestStTs || a.dist - b.dist;
    return a.dist - b.dist;
  });

  return { results, refFound };
}
