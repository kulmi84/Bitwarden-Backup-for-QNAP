
# Sicherheit

Wie Google Calendar Backup nutzt das QPKG den internen QTS-Desktop-Proxy. Der Dienst lauscht ausschließlich auf **127.0.0.1:19885**. Die Zugriffskontrolle erfolgt in QTS. Der Dienst erhält keine QTS-Benutzeridentität und die Ordnerauswahl läuft mit den Rechten des QPKG-Dienstes. Beschränke den App-Zugang in QTS auf Administratoren und stelle den internen Dienst oder den App-Pfad nicht über einen eigenen öffentlichen Proxy bereit. Die API verwendet einen anwendungsspezifischen Header und verlangt für Änderungen einen HTTPS-Ursprung.

Die App speichert API-Zugangsdaten, beide Masterpasswörter und das optionale SMTP-Passwort mit AES-256-GCM. Konfiguration und lokaler Schlüssel haben Modus 0600 im privaten Verzeichnis **/etc/config/BitwardenBackup**. Zugriff auf Schlüssel und Konfiguration oder auf den laufenden privilegierten NAS-Dienst reicht zur Entschlüsselung. Ein kompletter NAS-Abzug mit Schlüssel schützt die Zugangsdaten daher nur durch die Speichersicherheit des NAS. KDBX-Dateien bleiben unabhängig davon mit ihrem eigenen Masterpasswort und Argon2id verschlüsselt. Speichere das Wiederherstellungspasswort getrennt und sichere die Ziel-Freigabe gegen Schreibzugriffe Unbefugter.

Die Bitwarden CLI erhält API-Zugangsdaten, Entsperrpasswort und Session ausschließlich über die Umgebung des jeweiligen Kindprozesses. Tresordaten laufen über Pipes und Arbeitsspeicher, CLI-Zustand und heruntergeladene Anhänge liegen in einem privaten, überprüften tmpfs-/ramfs-Verzeichnis. Der Dienst verweigert echte CLI-Läufe ohne solchen RAM-Speicher. Das Dateisystem darf bei tmpfs in Swap auslagern. RAM-Dumps, ein erzwungener Prozessabbruch und privilegierter Zugriff liegen außerhalb des Schutzversprechens. Deaktiviere ungeschützten Swap und sichere den Zugriff auf Prozessdiagnostik. Javascript kann Klartextpuffer im Arbeitsspeicher nicht zuverlässig sofort nullen.

Die App erfasst keine Telemetrie. Die offizielle CLI kommuniziert mit Bitwarden, einschließlich serverseitiger Organisations-Ereignisprotokollierung, wenn die Organisation sie aktiviert. TLS-Zertifikate werden von der Laufzeit überprüft. E-Mails und Betriebslogs enthalten allgemeine Statusinformationen und keine Eintragsnamen, Passwörter, Tokens oder Dateianhänge.

## Umfang und Grenzen

- Die CLI bestimmt die Sichtbarkeit. Organisationsrichtlinien können Einträge oder geschützte Werte ausblenden. Der Vergleich beginnt bei der gelieferten CLI-Liste und prüft die Übernahme dieser Daten. Die App kann die Zahl unsichtbarer Einträge nicht bestimmen.
- Die Wiederherstellung von Passkeys, Freigaberechten, Organisationseinstellungen und Bitwarden Sends wird als eingeschränkter Umfang protokolliert. Eintragsfelder und passkeybezogene Originaldaten werden soweit geliefert verschlüsselt aufbewahrt. Anhangs-URLs sind kurzlebige Downloadadressen und entfallen.
- Der Anhangsspeicher ist auf 192 MiB pro Lauf begrenzt. Große Tresore erhöhen die RAM-Nutzung durch Konvertierung und Wiederöffnung. Größenabweichungen oder nicht herunterladbare Anhänge stoppen den Lauf, bevor Latest ersetzt wird.
- Die Veröffentlichung setzt ein lokales Dateisystem mit Hardlinks und atomarem Rename voraus. Der Watchdog prüft die aktuelle KDBX. QTS-Ausfall oder ausgeschaltetes NAS unterbrechen sowohl Sicherung als auch Überwachung.
- Jedes Profil verwendet einen eigenen Zielordner. Eine private Markierungsdatei bindet den Ordner an Profil, Server und Konto. Verwende beim Wechsel zu einem anderen Tresor einen neuen Ordner. Der bisherige Versionssatz steht im alten Ordner zur Wiederherstellung bereit.
- Bei einer unerklärten Verringerung des Tresorumfangs den Sicherungsverlauf und die Zugriffsrechte prüfen. Die Aufbewahrung rotiert ausschließlich datierte Dateien mit einem der vier Archivpräfixe. Für langfristige Wiederherstellung zusätzlich eigene getrennte Kopien aufbewahren.

Verdächtige Sicherheitsprobleme bitte dem Repository-Inhaber privat melden. Bereinigte Fehlermeldungen dürfen Paketversion und QTS-Version enthalten. Zugangsdaten, KDBX-Dateien und die verschlüsselte Konfiguration mit ihrem Schlüssel gehören nicht in öffentliche Tickets.
