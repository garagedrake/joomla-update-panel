# AGENTS.md – Joomla Update Panel

Projektregler för `garagedrake/joomla-update-panel`:

- **Aldrig lokala hemligheter i Git:** Committa eller pusha aldrig `sites.json`, `cache.json`, `dist/`, `plg_ajax_updatepanel.zip` eller riktiga API-nycklar.
- **Semantisk versionering (SemVer):** Följ strikt `MAJOR.MINOR.PATCH` (stanna på `0.x.y` under testning, skapa aldrig `1.0.0` automatiskt). Föreslå alltid nästa versionsnummer med kort motivering och invänta godkännande innan versionsbump, git-tagg eller GitHub Release skapas. Uppdatera `CHANGELOG.md` vid release.
- **Bygg alltid ZIP via skriptet:** Använd `python scripts/build_plugin.py` (med POSIX `/`-sökvägar och SHA256-verifiering) för både lokala tester och GitHub Actions.
- **Steg 1 är skrivskyddat:** Håll `plg_ajax_updatepanel` 100 % skrivskyddad tills Steg 2 (Web Services API + Super User API Token) uttryckligen beställs.
