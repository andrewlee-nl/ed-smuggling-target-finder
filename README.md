# ED Smuggling Target Finder

Elite Dangerous star system cross-station search web tool (KOR / ENG).  
Find populated star systems within up to **1,000 ly** matching combined station ownership conditions (e.g., Criminal/Anarchy-owned station + Non-Criminal-owned Starport in the same system), minor faction active states (`Boom`, `War`, etc.), security levels, Powerplay 2.0 control, population, and per-item update timestamps.

## Features
- **Cross-Station Conditions (2 AND slots)**: Filter systems requiring multiple distinct station/owner combinations simultaneously (station type, landing pad, arrival distance, Black Market, owner government Is/Not, owner faction states All/Any/None).
- **System Properties**: Reference system autocomplete, configurable radius (`1–1,000 ly`), population range, security level, controlling Power & Powerplay state, system controlling faction government & active states, allegiance, and primary economy.
- **Per-Item Update Timestamps**: Displays last update times separately for the daily Spansh dump, system data, Powerplay data, faction data, and each individual station.
- **Always Excluded**: `Odyssey Settlement` / `Surface Settlement`, `Installation`, `Drake-Class Carrier`, `Space Construction Depot`, `Planetary Construction Depot`.
- **Bilingual UI**: Instant `KOR | ENG` language switch.
- **Zero-Cost Hosting**: Automated daily ETL via **GitHub Actions** + static hosting on **GitHub Pages**.

## Local Preview
No Node.js installation required—only Python 3:
```powershell
python -m http.server 8000 --directory site
```
Then open `http://localhost:8000` in your browser.

To test the Spansh ETL locally with a small slice (e.g. first 500 systems):
```powershell
python scripts/build_data.py --limit 500 --output site/data/index.json
```

## Documentation
Beginner-friendly manuals are located in `docs/`:
- `docs/ED_Smuggling_Target_Finder_개발_및_운영_매뉴얼.docx`
- `docs/ED_Smuggling_Target_Finder_이용_가이드.docx`
