# ED Smuggling Target Finder

**Live Web App:** [https://andrewlee-nl.github.io/ed-smuggling-target-finder/](https://andrewlee-nl.github.io/ed-smuggling-target-finder/)

An *Elite Dangerous* smuggling and Black Market target search tool powered by daily **Spansh / EDDN** community galaxy dumps and **Law & Disorder** Black Market spawn rules — hosted 100% statically on GitHub Pages with zero backend infrastructure.

---

## Features

### 1. Illegal Goods Tab (Default)
- **Live Illegal Goods Catalog**: Displays 18 tradeable illegal/prohibited commodities with Galactic Average Sell Price, Minimum Supply Buy Price, Maximum Market Sell Price, and Estimated Black Market Price / Profit per ton.
- **Customizable Black Market Multipliers (`⚙` Settings)**: Adjust Low / Medium / High Security multipliers, optional Archon Delaine pledged rank bonus (disabled by default), table preview tier, and Powerplay Black Market suppression filtering. Settings persist automatically in your browser (`localStorage`).
- **On-Demand Buy & Sell Route Search**:
  - **Where to Buy (Supply)**: Finds stations with active stock (`supply > 0`) near your current star system (up to `1,000 ly`), sortable by distance, lowest buy price, or highest supply.
  - **Where to Sell (Black Market · Rule-Based)**: Evaluates **Law & Disorder** Black Market spawning rules directly (independent of stale pre-update EDDN flags) and flags Powerplay Black Market-closing zones (`A. Lavigny-Duval`, `Jerome Archer`, `Pranav Antal`, `Yuri Grom` Fortified/Stronghold).

### 2. Black Market (Cross-Station) Tab
- **2-Slot Cross-Station Conditions (`AND`)**: Search star systems that simultaneously satisfy multiple distinct station ownership conditions (e.g., Condition #1: Criminal-owned dockable port + Condition #2: Non-Criminal Planetary Port/Outpost in `Boom` / `Investment` / `Public Holiday` in a `High Security` system).
- **Full System & Faction Filtering**: Reference system autocomplete across 160,000+ populated systems, configurable search radius (`1–1,000 ly`), population range, security level, controlling Power & Powerplay state, controlling faction government (`Is` / `Not`) & active states (`All` / `Any` / `None`), allegiance, and primary economy.
- **Per-Item Update Timestamps**: Separately displays update timestamps for the daily Spansh dump, system metadata, Powerplay data, faction states, and each individual station.

### 3. Always-Excluded Non-Relevant Facilities
To keep smuggling searches clean and fast, the ETL automatically excludes:
- `Odyssey Settlement` / `Surface Settlement`
- `Installation` / `Surface Installation`
- `Drake-Class Carrier` (Fleet Carriers)
- `Space Construction Depot` / `Planetary Construction Depot` / `System Colonisation Ship`

---

## Automated Data Pipeline

- **Data Source**: Spansh `galaxy_populated.json.gz` (community EDDN data).
- **Smart 12-Hour Schedule**: GitHub Actions checks Spansh every 12 hours (`05:00` & `17:00 UTC`) using a zero-body HTTP `HEAD` request (`ETag` / `Last-Modified`). It only downloads and rebuilds when a newer dump is published, and preserves the existing live site if Spansh is temporarily unavailable.
- **Fast UI-Only Deploys**: Frontend-only commits reuse the deployed data files and go live in ~20 seconds.

---

## Local Preview

No Node.js or build tools required — only Python 3:

```bash
python -m http.server 8000 --directory site
```

Open `http://localhost:8000` in your browser (uses built-in sample data when `site/data/index.json` is not present locally).

To test the Spansh streaming ETL locally on a small slice (e.g., first 200 systems):

```bash
python scripts/build_data.py --limit 200 --output site/data/index.json
```

---

## Credits & Disclaimer
- Galaxy, faction, and market data sourced from [Spansh](https://spansh.co.uk) via the [Elite Dangerous Data Network (EDDN)](https://github.com/EDCD/EDDN).
- Not affiliated with Frontier Developments plc. *Elite Dangerous* is a trademark of Frontier Developments plc.
