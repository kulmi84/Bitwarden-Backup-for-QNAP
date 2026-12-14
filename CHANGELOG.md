
# Änderungen

## 0.1.17 · Build 1412.4

- Ein manueller Sicherungsstart stößt im geöffneten QTS-Desktop einen neuen Abruf der Hintergrundaufgaben an. Das gilt auch für „Alle Tresore sichern“.

## 0.1.16 · Build 1412.3

- QTS kann die Hintergrundaufgaben per GET und POST abfragen. Beide Methoden lesen ausschließlich den laufenden Status.

## 0.1.15 · Build 1412.2

- Der Aufgaben-Endpunkt verarbeitet auch Anfragen, bei denen der QTS-Proxy das Segment `/api/` intern entfernt. Der registrierte externe Pfad bleibt unverändert.

## 0.1.14 · Build 1412.1

- Laufende Sicherungen erscheinen im QTS-Menü „Hintergrundaufgaben“. Beim Herunterladen von Anhängen zeigt QTS den messbaren Fortschritt dieser Phase. Nach Abschluss verschwindet die Aufgabe beim nächsten Abruf.

## 0.1.13

- Die Bitwarden CLI verwendet bei Sicherungen und Verbindungstests pro Profil dieselbe Geräte-ID. Damit soll Bitwarden den QNAP nach der ersten Anmeldung wiedererkennen.

## 0.1.12

- **Alle Tresore sichern** startet einen manuellen Lauf für alle vollständig eingerichteten Profile. Die Ergebnisse erscheinen pro Profil im gemeinsamen Sicherungsverlauf.

## 0.1.11

- KDBX-Dateien übernehmen die Gruppe und die Lese- und Schreibrechte für Gruppe und übrige Benutzer vom Zielordner. Beim nächsten erfolgreichen Lauf werden vorhandene Sicherungen des Profils ebenfalls angeglichen.

## 0.1.10

- Öffentliche CA-Zertifikate lassen sich pro Sicherungsprofil in der Weboberfläche importieren, ersetzen und entfernen.
- Erkannte Fehler der HTTPS-Zertifikatskette erhalten eine eigene Meldung im Verbindungstest und Sicherungsverlauf.

## 0.1.9

- Der Sicherungsverlauf zeigt die Läufe aller Profile mit Profilnamen, neueste zuerst.

## 0.1.8

- Benachrichtigungen laufen wie bei Google Calendar Backup über QuLog und die QTS-Benachrichtigungsregeln.
- **Testwarnung senden** steht unter **Sicherung** zur Verfügung. Das Update entfernt die alten SMTP-Einstellungen aus der Profilkonfiguration.

## 0.1.7

- Im Zielordner-Dialog lassen sich Unterordner innerhalb einer QNAP-Freigabe anlegen und direkt auswählen.

## 0.1.6

- Der Einstieg über den QTS-Desktop verwendet wie Google Calendar Backup ausschließlich den internen QTS-Proxy.

## 0.1.5

- Bitwarden Backup öffnet sich über die bestehende QTS-Administratoranmeldung direkt bei den Sicherungsprofilen.

## 0.1.4

- QTS-Paketsymbole mit 256 × 256 Pixeln und geglätteten Kanten.
- SSH-Befehl zur Ersteinrichtung direkt in der App, mit Kopierfunktion und verständlicheren Fehlermeldungen.

## 0.1.3

- Deutsch und Englisch in der Weboberfläche, einschließlich Anmeldebildschirm, Dashboard, Verlauf und Meldungen.
- E-Mail-Benachrichtigungen in der Sprache des jeweiligen Profils.
- Desktop- und Mobilansicht in der README sowie eine englische Kurzanleitung.

## 0.1.2

- Mehrere Sicherungsprofile mit eigenen Anmeldedaten, Zeitplänen, Zielordnern und Aufbewahrungslimits.
- Gleichzeitig fällige Sicherungen laufen nacheinander. Dashboard, Verlauf und Watchdog zeigen den Stand je Profil.
- Ein Update übernimmt die bisherige Konfiguration und die dazugehörige Historie als Profil **Bitwarden**.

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
