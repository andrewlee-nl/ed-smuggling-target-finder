#!/usr/bin/env python3
"""
ED Smuggling Target Finder - Spansh Daily Dump Streaming ETL
Streams https://downloads.spansh.co.uk/galaxy_populated.json.gz without full disk decompression
and outputs:
  1) site/data/index.json           - Compact star systems + dockable stations index
  2) site/data/goods_summary.json   - Illegal goods catalog (Galactic Avg, Min Buy, Max Sell, counts)
  3) site/data/supply/<symbol>.json - On-demand per-commodity supply station lists (supply > 0)

Excluded station types:
- Odyssey Settlement / Settlement / Surface Settlement
- Installation / Surface Installation
- Drake-Class Carrier (Fleet Carrier)
- Space Construction Depot / Planetary Construction Depot
- Megaconstruction / System Colonisation Ship
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import io
import json
import os
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any, Iterator

DEFAULT_URL = "https://downloads.spansh.co.uk/galaxy_populated.json.gz"
USER_AGENT = "ed-smuggling-target-finder/2.0 (+https://github.com)"

EXCLUDED_EXACT_TYPES = {
    "odyssey settlement",
    "settlement",
    "surface settlement",
    "installation",
    "surface installation",
    "drake-class carrier",
    "fleet carrier",
    "space construction depot",
    "planetary construction depot",
}

EXCLUDED_SUBSTRINGS = (
    "settlement",
    "installation",
    "construction depot",
    "construction site",
    "drake-class carrier",
)

MIN_FULL_DUMP_SYSTEMS = 10000

# 18 Buyable Illegal / Prohibited Commodities tracked for smuggling routes
# Bit index (0..17) is used for station prohibitedMask.
ILLEGAL_GOODS_SPEC = [
    {
        "bit": 0, "symbol": "ImperialSlaves", "name": "Imperial Slaves", "category": "Slavery",
        "aliases": ("imperialslaves", "imperial slaves"),
        "fallbackAvg": 16560, "fallbackMax": 32933,
    },
    {
        "bit": 1, "symbol": "Slaves", "name": "Slaves", "category": "Slavery",
        "aliases": ("slaves",),
        "fallbackAvg": 9319, "fallbackMax": 21465,
    },
    {
        "bit": 2, "symbol": "BasicNarcotics", "name": "Narcotics", "category": "Legal Drugs",
        "aliases": ("basicnarcotics", "narcotics"),
        "fallbackAvg": 8812, "fallbackMax": 17505,
    },
    {
        "bit": 3, "symbol": "OnionHeadC", "name": "Onionhead Gamma Strain", "category": "Legal Drugs",
        "aliases": ("onionheadc", "onionhead gamma strain"),
        "fallbackAvg": 4992, "fallbackMax": 14824,
    },
    {
        "bit": 4, "symbol": "NerveAgents", "name": "Nerve Agents", "category": "Chemicals",
        "aliases": ("nerveagents", "nerve agents"),
        "fallbackAvg": 13245, "fallbackMax": 14489,
    },
    {
        "bit": 5, "symbol": "BattleWeapons", "name": "Battle Weapons", "category": "Weapons",
        "aliases": ("battleweapons", "battle weapons"),
        "fallbackAvg": 6107, "fallbackMax": 7851,
    },
    {
        "bit": 6, "symbol": "PersonalWeapons", "name": "Personal Weapons", "category": "Weapons",
        "aliases": ("personalweapons", "personal weapons"),
        "fallbackAvg": 4121, "fallbackMax": 5328,
    },
    {
        "bit": 7, "symbol": "NonLethalWeapons", "name": "Non-Lethal Weapons", "category": "Weapons",
        "aliases": ("nonlethalweapons", "non-lethal weapons"),
        "fallbackAvg": 1993, "fallbackMax": 5402,
    },
    {
        "bit": 8, "symbol": "Landmines", "name": "Landmines", "category": "Weapons",
        "aliases": ("landmines",),
        "fallbackAvg": 3990, "fallbackMax": 5223,
    },
    {
        "bit": 9, "symbol": "CombatStabilisers", "name": "Combat Stabilisers", "category": "Medicines",
        "aliases": ("combatstabilisers", "combat stabilisers"),
        "fallbackAvg": 3121, "fallbackMax": 6934,
    },
    {
        "bit": 10, "symbol": "Tobacco", "name": "Tobacco", "category": "Legal Drugs",
        "aliases": ("tobacco",),
        "fallbackAvg": 5324, "fallbackMax": 9288,
    },
    {
        "bit": 11, "symbol": "ConsumerTechnology", "name": "Consumer Technology", "category": "Technology",
        "aliases": ("consumertechnology", "consumer technology"),
        "fallbackAvg": 7131, "fallbackMax": 7851,
    },
    {
        "bit": 12, "symbol": "PerformanceEnhancers", "name": "Performance Enhancers", "category": "Medicines",
        "aliases": ("performanceenhancers", "performance enhancers"),
        "fallbackAvg": 7186, "fallbackMax": 7859,
    },
    {
        "bit": 13, "symbol": "ProgenitorCells", "name": "Progenitor Cells", "category": "Medicines",
        "aliases": ("progenitorcells", "progenitor cells"),
        "fallbackAvg": 7073, "fallbackMax": 7875,
    },
    {
        "bit": 14, "symbol": "BootlegLiquor", "name": "Bootleg Liquor", "category": "Legal Drugs",
        "aliases": ("bootlegliquor", "bootleg liquor"),
        "fallbackAvg": 650, "fallbackMax": 5363,
    },
    {
        "bit": 15, "symbol": "Liquor", "name": "Liquor", "category": "Legal Drugs",
        "aliases": ("liquor",),
        "fallbackAvg": 949, "fallbackMax": 55767,
    },
    {
        "bit": 16, "symbol": "Wine", "name": "Wine", "category": "Legal Drugs",
        "aliases": ("wine",),
        "fallbackAvg": 681, "fallbackMax": 21871,
    },
    {
        "bit": 17, "symbol": "Beer", "name": "Beer", "category": "Legal Drugs",
        "aliases": ("beer",),
        "fallbackAvg": 603, "fallbackMax": 35295,
    },
]

ALIAS_TO_GOOD: dict[str, dict[str, Any]] = {}
for _spec in ILLEGAL_GOODS_SPEC:
    for _alias in _spec["aliases"]:
        ALIAS_TO_GOOD[_alias] = _spec


def match_tracked_good(symbol: Any, name: Any) -> dict[str, Any] | None:
    if isinstance(symbol, str):
        hit = ALIAS_TO_GOOD.get(symbol.strip().lower())
        if hit:
            return hit
    if isinstance(name, str):
        hit = ALIAS_TO_GOOD.get(name.strip().lower())
        if hit:
            return hit
    return None


def is_excluded_station_type(station_type: str | None) -> bool:
    if not station_type:
        return True
    low = station_type.strip().lower()
    if low in EXCLUDED_EXACT_TYPES:
        return True
    return any(sub in low for sub in EXCLUDED_SUBSTRINGS)


def parse_iso_to_epoch(value: Any) -> int:
    if not value or not isinstance(value, str):
        return 0
    s = value.strip()
    if not s:
        return 0
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    elif s.endswith("+00"):
        s = s + ":00"
    elif " " in s and "T" not in s:
        s = s.replace(" ", "T", 1)
    try:
        parsed = dt.datetime.fromisoformat(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return int(parsed.timestamp())
    except ValueError:
        return 0


def normalize_government(gov: Any) -> str:
    if not isinstance(gov, str) or not gov.strip():
        return "None"
    val = gov.strip()
    # Post Law & Disorder update: legacy Anarchy minor faction government is Criminal
    if val.lower() == "anarchy":
        return "Criminal"
    return val


def parse_pad_code(landing_pads: Any) -> int:
    if not isinstance(landing_pads, dict):
        return 0
    if (landing_pads.get("large") or 0) > 0:
        return 3
    if (landing_pads.get("medium") or 0) > 0:
        return 2
    if (landing_pads.get("small") or 0) > 0:
        return 1
    return 0


def extract_active_states(faction_obj: dict[str, Any]) -> list[str]:
    states: list[str] = []
    seen: set[str] = set()

    active = faction_obj.get("activeStates")
    if isinstance(active, list):
        for entry in active:
            st_name = entry.get("state") if isinstance(entry, dict) else entry
            if isinstance(st_name, str) and st_name.strip() and st_name not in seen:
                seen.add(st_name)
                states.append(st_name)

    primary = faction_obj.get("state")
    if isinstance(primary, str) and primary.strip() and primary != "None" and primary not in seen:
        seen.add(primary)
        states.append(primary)

    if not states:
        states.append("None")
    return states


def get_owner_name(raw_owner: Any) -> str:
    if isinstance(raw_owner, str):
        return raw_owner.strip()
    if isinstance(raw_owner, dict):
        name = raw_owner.get("name")
        if isinstance(name, str):
            return name.strip()
    return ""


class StringTable:
    def __init__(self, initial: list[str] | None = None) -> None:
        self.values: list[str] = []
        self._index: dict[str, int] = {}
        if initial:
            for item in initial:
                self.get_id(item)

    def get_id(self, value: str | None, default: str = "None") -> int:
        key = value.strip() if isinstance(value, str) and value.strip() else default
        idx = self._index.get(key)
        if idx is None:
            idx = len(self.values)
            self.values.append(key)
            self._index[key] = idx
        return idx


def iter_json_array_stdlib(stream: io.BufferedReader, chunk_size: int = 1024 * 1024) -> Iterator[dict[str, Any]]:
    """Fallback pure-Python streaming parser for top-level JSON arrays when ijson is unavailable."""
    decoder = json.JSONDecoder()
    buf = ""
    started = False
    text_stream = io.TextIOWrapper(stream, encoding="utf-8", errors="replace")

    while True:
        chunk = text_stream.read(chunk_size)
        if not chunk:
            break
        buf += chunk
        pos = 0
        length = len(buf)

        if not started:
            idx = buf.find("[")
            if idx == -1:
                buf = ""
                continue
            pos = idx + 1
            started = True

        while pos < length:
            while pos < length and buf[pos] in " \t\r\n,":
                pos += 1
            if pos >= length:
                break
            if buf[pos] == "]":
                return
            try:
                obj, next_pos = decoder.raw_decode(buf, pos)
                if isinstance(obj, dict):
                    yield obj
                pos = next_pos
            except json.JSONDecodeError:
                break

        buf = buf[pos:]


def iter_systems(raw_binary_stream: io.BufferedReader) -> Iterator[dict[str, Any]]:
    try:
        import ijson  # type: ignore

        print("[ETL] Using ijson streaming parser.", flush=True)
        yield from ijson.items(raw_binary_stream, "item")
    except ImportError:
        print("[ETL] ijson not installed; using built-in Python streaming parser.", flush=True)
        yield from iter_json_array_stdlib(raw_binary_stream)


def open_source_stream(source: str) -> Any:
    if source.startswith("http://") or source.startswith("https://"):
        req = urllib.request.Request(source, headers={"User-Agent": USER_AGENT})
        return urllib.request.urlopen(req, timeout=60)
    return open(source, "rb")


def collect_system_stations(sys_obj: dict[str, Any]) -> list[dict[str, Any]]:
    """Collect dockable stations from both system-level stations[] and bodies[].stations[], deduplicating by id/name."""
    by_key: dict[str, dict[str, Any]] = {}

    def ingest(st_list: Any) -> None:
        if not isinstance(st_list, list):
            return
        for st in st_list:
            if not isinstance(st, dict):
                continue
            st_type = st.get("type")
            if is_excluded_station_type(st_type):
                continue
            st_gov = (st.get("government") or "").strip().lower()
            if st_gov == "megaconstruction":
                continue
            name = st.get("name")
            if not isinstance(name, str) or not name.strip():
                continue
            if name.strip().lower().startswith("system colonisation ship"):
                continue
            key = f"id:{st['id']}" if st.get("id") is not None else f"name:{name.strip().lower()}"
            prev = by_key.get(key)
            if prev is None:
                by_key[key] = st
            else:
                if parse_iso_to_epoch(st.get("updateTime")) >= parse_iso_to_epoch(prev.get("updateTime")):
                    by_key[key] = st

    ingest(sys_obj.get("stations"))
    bodies = sys_obj.get("bodies")
    if isinstance(bodies, list):
        for body in bodies:
            if isinstance(body, dict) and body.get("stations"):
                ingest(body["stations"])

    return list(by_key.values())


def write_json_atomic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, path)


def build_index(source: str, output_path: Path, limit: int = 0) -> dict[str, Any]:
    start_time = time.time()

    gov_tbl = StringTable(["None"])
    sec_tbl = StringTable(["Unknown"])
    pwr_tbl = StringTable(["Unoccupied"])
    pws_tbl = StringTable(["Unoccupied"])
    alg_tbl = StringTable(["None"])
    eco_tbl = StringTable(["None"])
    st_type_tbl = StringTable()
    state_tbl = StringTable(["None"])
    fac_tbl = StringTable(["Unknown"])

    # Per-commodity aggregation & supply station lists
    goods_stats: dict[str, dict[str, Any]] = {}
    supply_lists: dict[str, list[list[Any]]] = {}
    for spec in ILLEGAL_GOODS_SPEC:
        sym = spec["symbol"]
        goods_stats[sym] = {
            "sumSell": 0,
            "cntSell": 0,
            "maxSell": 0,
            "minBuy": 0,
            "sumBuy": 0,
            "cntBuy": 0,
        }
        supply_lists[sym] = []

    systems_out: list[list[Any]] = []
    total_seen = 0
    total_stations = 0

    print(f"[ETL] Streaming source: {source}", flush=True)
    raw_handle = open_source_stream(source)
    try:
        is_gz = source.lower().endswith(".gz")
        stream = gzip.GzipFile(fileobj=raw_handle) if is_gz else raw_handle

        for sys_obj in iter_systems(stream):
            total_seen += 1
            if limit > 0 and total_seen > limit:
                break

            name = sys_obj.get("name")
            coords = sys_obj.get("coords")
            if not isinstance(name, str) or not name.strip() or not isinstance(coords, dict):
                continue

            x = coords.get("x")
            y = coords.get("y")
            z = coords.get("z")
            if x is None or y is None or z is None:
                continue

            rx = round(float(x), 2)
            ry = round(float(y), 2)
            rz = round(float(z), 2)
            sys_name = name.strip()
            population = int(sys_obj.get("population") or 0)
            id64 = int(sys_obj.get("id64") or 0)

            # Timestamps
            sys_ts = parse_iso_to_epoch(sys_obj.get("date"))
            ts_obj = sys_obj.get("timestamps") if isinstance(sys_obj.get("timestamps"), dict) else {}
            fac_ts = (
                parse_iso_to_epoch(ts_obj.get("factions"))
                or parse_iso_to_epoch(ts_obj.get("controllingFaction"))
                or sys_ts
            )
            pwr_ts = (
                parse_iso_to_epoch(ts_obj.get("controllingPower"))
                or parse_iso_to_epoch(ts_obj.get("powerState"))
                or parse_iso_to_epoch(ts_obj.get("powers"))
                or sys_ts
            )

            # Build faction lookup map & detect if ANY Criminal faction is present in system
            has_crim_fac = 0
            faction_lookup: dict[str, tuple[str, list[str]]] = {}
            factions_raw = sys_obj.get("factions")
            if isinstance(factions_raw, list):
                for f in factions_raw:
                    if not isinstance(f, dict):
                        continue
                    fname = f.get("name")
                    if isinstance(fname, str) and fname.strip():
                        fgov = normalize_government(f.get("government"))
                        if fgov == "Criminal":
                            has_crim_fac = 1
                        fstates = extract_active_states(f)
                        faction_lookup[fname.strip().lower()] = (fgov, fstates)

            # System controlling faction
            cf_obj = sys_obj.get("controllingFaction")
            cf_name = "Unknown"
            cf_gov = normalize_government(sys_obj.get("government"))
            cf_states = ["None"]
            if isinstance(cf_obj, dict):
                if isinstance(cf_obj.get("name"), str) and cf_obj["name"].strip():
                    cf_name = cf_obj["name"].strip()
                if isinstance(cf_obj.get("government"), str) and cf_obj["government"].strip():
                    cf_gov = normalize_government(cf_obj.get("government"))
                cf_states = extract_active_states(cf_obj)
                if cf_states == ["None"] and cf_name.lower() in faction_lookup:
                    fgov, fstates = faction_lookup[cf_name.lower()]
                    if cf_gov == "None":
                        cf_gov = fgov
                    cf_states = fstates
                elif cf_name != "Unknown" and cf_name.lower() not in faction_lookup:
                    faction_lookup[cf_name.lower()] = (cf_gov, cf_states)
            elif isinstance(cf_obj, str) and cf_obj.strip():
                cf_name = cf_obj.strip()
                if cf_name.lower() in faction_lookup:
                    cf_gov, cf_states = faction_lookup[cf_name.lower()]

            if cf_gov == "Criminal":
                has_crim_fac = 1

            cf_state_mask = 0
            for st_name in cf_states:
                sid = state_tbl.get_id(st_name, "None")
                cf_state_mask |= (1 << sid)

            # Stations
            raw_stations = collect_system_stations(sys_obj)
            stations_out: list[list[Any]] = []
            for st in raw_stations:
                st_name = st["name"].strip()
                st_type_id = st_type_tbl.get_id(st.get("type"), "Unknown")
                pad_code = parse_pad_code(st.get("landingPads"))
                dist_ls = int(round(float(st.get("distanceToArrival") or 0)))

                owner_name = get_owner_name(st.get("controllingFaction"))
                if owner_name and owner_name.lower() in faction_lookup:
                    owner_gov, owner_states = faction_lookup[owner_name.lower()]
                else:
                    owner_gov = normalize_government(st.get("government"))
                    raw_st_state = st.get("controllingFactionState")
                    owner_states = (
                        [raw_st_state.strip()]
                        if isinstance(raw_st_state, str) and raw_st_state.strip()
                        else ["None"]
                    )

                if owner_gov == "Criminal":
                    has_crim_fac = 1

                owner_gov_id = gov_tbl.get_id(owner_gov, "None")

                owner_state_mask = 0
                for st_name_state in owner_states:
                    sid = state_tbl.get_id(st_name_state, "None")
                    owner_state_mask |= (1 << sid)

                st_ts = parse_iso_to_epoch(st.get("updateTime")) or sys_ts
                services = st.get("services")
                has_bm = 1 if isinstance(services, list) and any(
                    isinstance(sv, str) and sv.strip().lower() == "black market" for sv in services
                ) else 0

                # Market: aggregate illegal goods stats, supply entries, and prohibited mask
                prohib_mask = 0
                market = st.get("market")
                if isinstance(market, dict):
                    mkt_ts = parse_iso_to_epoch(market.get("updateTime")) or st_ts

                    prohib_list = market.get("prohibitedCommodities")
                    if isinstance(prohib_list, list):
                        for p_item in prohib_list:
                            spec = match_tracked_good(p_item, p_item)
                            if spec:
                                prohib_mask |= (1 << spec["bit"])

                    comms = market.get("commodities")
                    if isinstance(comms, list):
                        for c in comms:
                            if not isinstance(c, dict):
                                continue
                            spec = match_tracked_good(c.get("symbol"), c.get("name"))
                            if not spec:
                                continue
                            sym = spec["symbol"]
                            stat = goods_stats[sym]

                            sell_p = int(c.get("sellPrice") or 0)
                            buy_p = int(c.get("buyPrice") or 0)
                            supply_qty = int(c.get("supply") or 0)

                            if sell_p > 0:
                                stat["sumSell"] += sell_p
                                stat["cntSell"] += 1
                                if sell_p > stat["maxSell"]:
                                    stat["maxSell"] = sell_p

                            if supply_qty > 0 and buy_p > 0:
                                stat["sumBuy"] += buy_p
                                stat["cntBuy"] += 1
                                if stat["minBuy"] == 0 or buy_p < stat["minBuy"]:
                                    stat["minBuy"] = buy_p
                                # Compact supply tuple:
                                # [0:sysName, 1:x, 2:y, 3:z, 4:stName, 5:stTypeId, 6:padCode,
                                #  7:distLs, 8:ownerGovId, 9:buyPrice, 10:supply, 11:mktTs, 12:id64]
                                supply_lists[sym].append([
                                    sys_name, rx, ry, rz, st_name, st_type_id, pad_code,
                                    dist_ls, owner_gov_id, buy_p, supply_qty, mkt_ts, id64,
                                ])

                stations_out.append([
                    st_name,
                    st_type_id,
                    pad_code,
                    dist_ls,
                    fac_tbl.get_id(owner_name, "Unknown"),
                    owner_gov_id,
                    owner_state_mask,
                    st_ts,
                    has_bm,
                    prohib_mask,
                ])

            if population <= 0 and not stations_out:
                continue

            total_stations += len(stations_out)

            sec_id = sec_tbl.get_id(sys_obj.get("security"), "Unknown")
            pwr_id = pwr_tbl.get_id(sys_obj.get("controllingPower"), "Unoccupied")
            pws_id = pws_tbl.get_id(sys_obj.get("powerState"), "Unoccupied")
            alg_id = alg_tbl.get_id(sys_obj.get("allegiance"), "None")
            eco_id = eco_tbl.get_id(sys_obj.get("primaryEconomy"), "None")
            cf_fac_id = fac_tbl.get_id(cf_name, "Unknown")
            cf_gov_id = gov_tbl.get_id(cf_gov, "None")

            # System tuple (19 fields):
            # [0..16 same as v1, 17:stations, 18:hasCrimFac]
            systems_out.append([
                id64,
                sys_name,
                rx,
                ry,
                rz,
                population,
                sec_id,
                pwr_id,
                pws_id,
                alg_id,
                eco_id,
                cf_fac_id,
                cf_gov_id,
                cf_state_mask,
                sys_ts,
                pwr_ts,
                fac_ts,
                stations_out,
                has_crim_fac,
            ])

            if total_seen % 10000 == 0:
                elapsed = time.time() - start_time
                print(
                    f"[ETL] Processed {total_seen:,} systems -> kept {len(systems_out):,} "
                    f"({total_stations:,} stations) in {elapsed:.1f}s",
                    flush=True,
                )
    finally:
        raw_handle.close()

    if limit == 0 and len(systems_out) < MIN_FULL_DUMP_SYSTEMS:
        raise RuntimeError(
            f"Safety guard triggered: only {len(systems_out)} systems parsed "
            f"(expected >= {MIN_FULL_DUMP_SYSTEMS}). Aborting deploy to preserve previous site."
        )

    built_at = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")

    # 1. Write main index.json
    index_payload = {
        "meta": {
            "version": 2,
            "builtAt": built_at,
            "source": source,
            "systemCount": len(systems_out),
            "stationCount": total_stations,
            "excludedTypes": [
                "Odyssey Settlement / Surface Settlement",
                "Installation",
                "Drake-Class Carrier",
                "Space Construction Depot",
                "Planetary Construction Depot",
            ],
        },
        "dicts": {
            "gov": gov_tbl.values,
            "sec": sec_tbl.values,
            "pwr": pwr_tbl.values,
            "pws": pws_tbl.values,
            "alg": alg_tbl.values,
            "eco": eco_tbl.values,
            "stType": st_type_tbl.values,
            "state": state_tbl.values,
            "fac": fac_tbl.values,
        },
        "systems": systems_out,
    }
    write_json_atomic(output_path, index_payload)

    # 2. Write goods_summary.json & per-commodity supply/<symbol>.json
    data_dir = output_path.parent
    supply_dir = data_dir / "supply"
    supply_dir.mkdir(parents=True, exist_ok=True)

    summary_goods: list[dict[str, Any]] = []
    total_supply_rows = 0
    for spec in ILLEGAL_GOODS_SPEC:
        sym = spec["symbol"]
        stat = goods_stats[sym]
        rows = supply_lists[sym]
        # Sort supply rows by buyPrice ascending so top deals come first
        rows.sort(key=lambda r: (r[9], -r[10]))
        total_supply_rows += len(rows)

        avg_sell = round(stat["sumSell"] / stat["cntSell"]) if stat["cntSell"] > 0 else spec["fallbackAvg"]
        max_sell = stat["maxSell"] if stat["maxSell"] > 0 else spec["fallbackMax"]
        min_buy = stat["minBuy"] if stat["minBuy"] > 0 else round(avg_sell * 0.85)
        avg_buy = round(stat["sumBuy"] / stat["cntBuy"]) if stat["cntBuy"] > 0 else min_buy

        summary_goods.append({
            "bit": spec["bit"],
            "symbol": sym,
            "name": spec["name"],
            "category": spec["category"],
            "avgSell": avg_sell,
            "minBuy": min_buy,
            "avgBuy": avg_buy,
            "maxSell": max_sell,
            "supplyCount": len(rows),
            "marketSampleCount": stat["cntSell"],
        })

        supply_payload = {
            "symbol": sym,
            "name": spec["name"],
            "builtAt": built_at,
            "dicts": {
                "stType": st_type_tbl.values,
                "gov": gov_tbl.values,
            },
            "stations": rows,
        }
        write_json_atomic(supply_dir / f"{sym}.json", supply_payload)

    goods_summary_payload = {
        "builtAt": built_at,
        "systemCount": len(systems_out),
        "stationCount": total_stations,
        "goods": summary_goods,
    }
    write_json_atomic(data_dir / "goods_summary.json", goods_summary_payload)

    size_mb = output_path.stat().st_size / (1024 * 1024)
    elapsed = time.time() - start_time
    print(
        f"[ETL] Done! Systems: {len(systems_out):,}, Stations: {total_stations:,}, "
        f"Supply rows: {total_supply_rows:,}, Index: {size_mb:.2f} MB in {elapsed:.1f}s",
        flush=True,
    )
    return index_payload["meta"]


def main() -> int:
    parser = argparse.ArgumentParser(description="Build compact Spansh index & Illegal Goods supply files")
    parser.add_argument("--source", default=DEFAULT_URL, help="Spansh galaxy_populated.json.gz URL or local file path")
    parser.add_argument("--output", default="site/data/index.json", help="Output index JSON file path")
    parser.add_argument("--limit", type=int, default=0, help="Optional limit of systems to read (for local testing)")
    args = parser.parse_args()

    build_index(args.source, Path(args.output), limit=args.limit)
    return 0


if __name__ == "__main__":
    sys.exit(main())
