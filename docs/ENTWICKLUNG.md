
# Architektur und Build

Die Vorlage wurde am Stand [a20f640](https://github.com/kulmi84/Google-Calendar-Backup-for-QNAP/tree/a20f640411841d3ff8bca7d501f90645888b9a43) analysiert. Sie besteht aus einem Node-HTTP-Dienst mit integriertem Web-Frontend, Freigabeauswahl über QTS-Konfiguration, zeitgesteuertem Backup und separatem Cron-Watchdog. Die vorhandene Veröffentlichung baut mit QDK 2.5.3 und einer Node-x64-Laufzeit für glibc 2.17. Die Vorlage nutzt QuLog sowie QTS-Benachrichtigungsregeln.

Bitwarden Backup übernimmt das helle Layout mit Statuskarten und seitlichem Sicherungsverlauf, die Ordnerlogik, Historien und die QTS-Proxy-/QDK-Struktur. Den ICS-Download und seine Prüfungen ersetzen CLI-Synchronisierung, KDBX-Konvertierung und Wiederöffnung. SMTP ist hier zusätzlich implementiert. Eigene Paket-ID, Port, Paketpfad und Cron-Markierung ermöglichen parallelen Betrieb mit der Vorlage.

Die offizielle CLI **2026.11.1** unterstützt Node 22 und liefert Listen über stdout. Daten aus mehreren Listenabfragen werden über eindeutige IDs zusammengeführt. Anhänge werden per CLI entschlüsselt und nach Größenprüfung eingebettet. Die Hashes aller übergebenen Anhangsbytes werden nach Wiederöffnung verglichen. [Bitwarden CLI-Dokumentation](https://bitwarden.com/help/cli/)

**kdbxweb 2.1.1** schreibt KDBX 4 einschließlich geschützter Felder und Anhänge. **hash-wasm** ergänzt Argon2id ohne native Erweiterung. KeePassXC selbst kann KDBX 4 öffnen und dient der unabhängigen Prüfung im Build. PyKeePass wäre eine Alternative mit separater Python-Laufzeit und zusätzlichen Linux-Abhängigkeiten. [kdbxweb](https://github.com/keeweb/kdbxweb) · [KeePassXC](https://github.com/keepassxreboot/keepassxc)

## Paket bauen

Der [GitHub-Actions-Workflow](../.github/workflows/build-qpkg.yml) prüft Node- und Paketversion, führt Tests und npm-Audit aus, liest eine künstliche KDBX mit KeePassXC und baut ein x86_64-QPKG. Er prüft Inhalt, ELF-Architektur und Prüfsummen und veröffentlicht bei neuer Version auf **main** eine Vorabversion. Ein Linux-Build verwendet QDK 2.5.3 und ImageMagick. Der Vorbereitungsschritt benötigt **NODE_BIN** mit benachbarter Node-Lizenz und **BITWARDEN_LICENSE** mit der GPLv3-Datei aus dem festgelegten Bitwarden-Quellstand.
