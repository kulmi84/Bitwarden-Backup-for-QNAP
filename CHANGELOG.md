
# Änderungen

## 0.1.1

- Vier separat einstellbare Archivstufen für Tage, Kalenderwochen, Monate und Jahre.
- Dashboard zeigt die Anzahl pro Stufe. Der Sicherungsverlauf nennt die neu angelegten Archivdateien.
- Beim Update wird die bisherige Anzahl als Tageslimit übernommen. Die Archivdateien aus 0.1.0 bleiben erhalten.

## 0.1.0

- Eigenständiges QPKG für QTS 5.2.x auf x86_64 mit Zugriff über den QTS-Proxy und App-Anmeldung.
- Synchronisierung per offizieller CLI, Konvertierung nach KDBX 4 mit Argon2id, Prüfung vor atomarer Veröffentlichung und Aufbewahrung nach Anzahl.
- Täglicher Zeitplan, manuelle Sicherung, Freigabeauswahl, Sicherungsverlauf und Fehlerhistorie.
- Unabhängiger Watchdog, QuLog-Integration und SMTP über TLS oder STARTTLS.
- Angaben zum Umfang und zu Passkeys im Sicherungsverlauf. Die Erstversion ist für die Abnahme auf dem NAS vorgesehen.
