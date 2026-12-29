# Joomla Update Panel

En enkel, helt lokal webbpanel + skrivskyddad Joomla 6-plugin som visar vilka av dina Joomla 6-sajter som har väntande uppdateringar (både Joomla-kärnan och alla tillägg) – med direktlänkar rakt in till uppdateringssidorna.

## Kom igång (4 steg)

1. **Starta panelen lokalt:**  
   Dubbelklicka på `starta-panel.bat` (eller kör `python server.py`). Webbläsaren öppnas på `http://127.0.0.1:8765`.
   * *Tips:* Panelen har inbyggd **demo-data** (knappen **Ladda demo-data**) så du kan prova allt utan att installera pluginen först.
2. **Installera pluginen på din Joomla 6-sajt:**  
   Ladda ner `plg_ajax_updatepanel.zip` (via knappen i panelen eller från GitHub Releases) och installera i Joomla via **System → Install → Extensions**.
3. **Aktivera pluginen och konfigurera säkerhet:**  
   Gå till **System → Manage → Plugins**, sök på `Update Panel`, öppna **Ajax - Update Panel**:
   * Sätt status till **Enabled**.
   * Klistra in din **Hemliga nyckel** (du får ett förslag när du lägger till sajten i panelen).
   * *(Valfritt)* Fyll i **Tillåtna IP-adresser** (t.ex. kontorets IP eller CIDR-intervall) – lämna tomt för att tillåta alla IP.
4. **Lägg till sajten i panelen:**  
   Klicka på **+ Lägg till sajt**, fyll i namn, URL och samma nyckel. Klart!

## Inbyggd uppdateringsserver för pluginen

Pluginen innehåller Joomlas `<updateservers>` som pekar på GitHub Releases (`https://github.com/garagedrake/joomla-update-panel/releases/latest/download/update.xml`).

Det betyder att du bara laddar upp ZIP-filen **en enda gång per sajt**. När nya versioner publiceras dyker **Ajax - Update Panel** upp direkt i Joomlas vanliga uppdateringslista (**System → Update → Extensions**).

## Bygga lokalt & släppa nya versioner (SemVer)

Projektet använder **Semantisk Versionering (SemVer)** (`MAJOR.MINOR.PATCH`, t.ex. `0.1.0`, `0.1.1`, `0.2.0`):

* **Bygga plugin-ZIP lokalt för test:**
  ```bash
  python scripts/build_plugin.py --copy-to-root
  ```
* **Släppa ny version via GitHub Actions:**  
  Gå till **Actions → Release Joomla Plugin → Run workflow** på GitHub och ange önskat versionsnummer (eller pusha en git-tagg `v0.1.0`). GitHub bygger automatiskt `plg_ajax_updatepanel.zip`, räknar ut SHA256, skapar `update.xml` och publicerar releasen.
  * *Obs:* Versioner med bindestreck (t.ex. `0.2.0-beta.1`) markeras automatiskt som **Pre-release** på GitHub och exponeras inte via `/releases/latest/`.

## Säkerhet

* **100 % skrivskyddad plugin:** Pluginen kan aldrig ändra, installera eller ta bort något på sajten – den frågar bara Joomla om väntande uppdateringar.
* **Allt privat stannar lokalt:** `sites.json` och `cache.json` är blockerade i `.gitignore` och lagras enbart på din dator. Panelen lyssnar enbart på `127.0.0.1`.
* **Skyddad överföring:** Nyckeln skickas via `POST` + HTTP-header (`X-UpdatePanel-Key`) och jämförs timing-säkert med `hash_equals()`. Valfri IP-spärr stöder exakta IPv4/IPv6-adresser och CIDR.

## Licens

GPL-2.0-or-later – se [LICENSE](LICENSE).
