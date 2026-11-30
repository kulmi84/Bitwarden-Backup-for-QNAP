
# Bitwarden Backup for QNAP

[English](README.en.md)

Bitwarden Backup sichert den synchronisierten Tresor täglich oder auf Knopfdruck als verschlüsselte KeePass-Datenbank auf einem QNAP NAS. Die KDBX 4 lässt sich mit dem separaten KeePass-Masterpasswort auch ohne Bitwarden oder Internetverbindung öffnen.

Version **0.1.12** ist eine Testversion für den **QNAP TS-673A**, **x86_64** und **QTS 5.2.x**. Das QPKG enthält Node.js und die offizielle Bitwarden CLI. Die deutsch- und englischsprachige Weboberfläche öffnet sich über denselben internen QTS-Proxy wie Google Calendar Backup. Docker ist nicht erforderlich.

- **Bitwarden:** EU-Cloud als Standard, optional eigener HTTPS-Server, persönliche API-Zugangsdaten und Verbindungstest.
- **Sicherungsprofile:** Mehrere Tresore, etwa ein selbst gehosteter Server auf dem QNAP und ein Cloud-Konto, lassen sich automatisch sichern. Jedes Profil hat einen eigenen Zielordner, Zeitplan und Versionssatz. Der gemeinsame Sicherungsverlauf zeigt die Läufe aller Profile der letzten 14 Tage.
- **Sicherung:** Standardordner **/share/Sicherung/Bitwarden**, täglich **03:00 Uhr NAS-Zeit**. Standardmäßig bleiben **30 Tages-, 12 Wochen-, 12 Monats- und 5 Jahresstände** sowie **Bitwarden_Latest.kdbx** erhalten. Jede Stufe hat ihr eigenes Aufbewahrungslimit. Der letzte gültige Stand bleibt bei einem fehlgeschlagenen Lauf erhalten.
- **Inhalt:** Logins, sichere Notizen, Unterordner, Zusatzfelder, TOTP, Karten, Identitäten, Anhänge und sichtbare Organisationseinträge. Unterschiede zum Bitwarden-Original zeigt der Sicherungsverlauf an.
- **Überwachung:** Die App öffnet jede erzeugte KDBX vor der Freigabe und vergleicht Einträge und Anhänge. Ein separater Watchdog öffnet die aktuelle Datei stündlich und warnt ab 26 Stunden. QuLog meldet Betriebsereignisse an QTS.

## Einstieg

1. Das x86_64-QPKG und die Prüfsumme aus den [GitHub-Releases](https://github.com/kulmi84/Bitwarden-Backup-for-QNAP/releases) laden.
2. Die App gemäß der [Installationsanleitung](docs/INSTALLATION.md) einrichten und eine erste manuelle Sicherung starten.
3. Das Archiv gemäß der [Wiederherstellungsanleitung](docs/WIEDERHERSTELLUNG.md) mit KeePass oder KeePassXC öffnen.

Passkeys liegen, soweit von der CLI geliefert, verschlüsselt im Feld **Bitwarden JSON**. Die native Passkey-Wiederherstellung in KeePass oder KeePassXC fehlt weiterhin. Die [Sicherheitsdokumentation](SECURITY.md) beschreibt außerdem Grenzen der lokalen Schlüsselverschlüsselung und des Sicherungsumfangs.

## Entwicklung

~~~sh
npm ci --ignore-scripts
npm test
npm start
~~~

Die Entwicklungsoberfläche ist unter **http://127.0.0.1:19885/BitwardenBackup/** erreichbar. Für echte CLI-Läufe ist Linux mit nutzbarem tmpfs/ramfs erforderlich. [Architektur und Build](docs/ENTWICKLUNG.md) beschreiben die übernommenen Komponenten und die Paketprüfung.

Dieses unabhängige Community-Projekt baut auf der MIT-lizenzierten Vorlage [Google Calendar Backup for QNAP](https://github.com/kulmi84/Google-Calendar-Backup-for-QNAP) auf. Die Drittanbieter behalten ihre jeweiligen Lizenzen. [Drittanbieterhinweise](THIRD_PARTY_NOTICES.md)

## Weboberfläche

![Desktopansicht mit Profilauswahl und Sicherungsverlauf](docs/oberflaeche-desktop.png)

<details>
<summary>Mobilansicht auf Englisch</summary>

![Mobilansicht mit Profilauswahl und Sicherungsstatus](docs/oberflaeche-mobil.png)

</details>
