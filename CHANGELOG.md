# Changelog

Alla väsentliga ändringar i Joomla Update Panel dokumenteras här.
Projektet följer [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-29

Första kompletta Steg 1-releasen av den lokala driftpanelen och den skrivskyddade Joomla 6-pluginen (`plg_ajax_updatepanel`).

### Tillagt
- **Skrivskyddad Joomla 6-plugin (`plg_ajax_updatepanel`):**
  - Rapporterar väntande Joomla 6-kärn- och tilläggsuppdateringar via `com_ajax` (`POST` + timing-säker nyckel i `X-UpdatePanel-Key`, fallback Bearer/POST, samt valfri IPv4/IPv6/CIDR-spärr).
  - Läser säkerhetsnivåer från `#__updates.security` för Joomla 6.1.4+ (4 = Kritisk, 3 = Hög, 2 = Medel, 1 = Låg, 0 = Normal) med bakåtkompatibel kolumnkoll för Joomla 6.0–6.1.3.
  - Läser skrivskyddad status för Joomlas automatiska kärnuppdateringar (`com_joomlaupdate`: `autoupdate`, `autoupdate_status`, `updatesource`, `minimum_stability`) utan att någonsin exponera `update_token`.
  - Inbyggd `<updateservers>` mot GitHub Releases (`update.xml` + SHA256) för 1-klicksuppdatering i Joomla admin.
- **Lokal webbpanel (`127.0.0.1:8765`, inga externa Python-beroenden):**
  - Stram produktionsdesign med integrerade filterflikar, sökning, sortering efter allvarlighetsgrad, säkerhetsvarning vid Kritisk/Hög nivå, SSL-varning och direktlänkar till Joomla-uppdatering, tilläggsuppdatering och admin.
  - Statusindikator för automatiska kärnuppdateringar (`Auto: På`, `Auto: Av`, `Auto: Väntar`, `Auto: Spärrad`) direkt i Joomla-kolumnen.
  - Växling mellan ljust och mörkt tema i toppmenyn (följer OS som standard, sparar avvikande val utan FOUC).
  - Inbyggt 6-sajters demo-läge som täcker alla säkerhets- och autoupdate-nivåer.
  - Central versionskälla i `VERSION` som används av både server, UI och byggskript.
- **Bygge & release-automation:**
  - Deterministiskt byggskript (`scripts/build_plugin.py`) med POSIX-sökvägar och SHA256-verifierad `update.xml`.
  - GitHub Actions-flöde (`.github/workflows/release.yml`) för automatisk paketering och GitHub Releases på SemVer-taggar (`v*`).
