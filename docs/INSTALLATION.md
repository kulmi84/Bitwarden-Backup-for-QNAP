
# Installation auf QTS

## Voraussetzungen

- TS-673A mit QTS 5.2.x und x86_64, Administratorzugriff für die manuelle Installation sowie QTS über HTTPS mit vertrauenswürdigem Zertifikat.
- Eine QTS-Freigabe mit beschränkten Zugriffsrechten, standardmäßig **Sicherung**. Der Unterordner **Bitwarden** wird beim ersten Lauf erstellt.
- Eine persönliche Bitwarden-API-Client-ID und das Client-Secret aus den Kontoeinstellungen. Für den Zugriff wird zusätzlich das Bitwarden-Masterpasswort benötigt. [Persönlicher Bitwarden-API-Schlüssel](https://bitwarden.com/help/personal-api-key/)
- Ein separates starkes KeePass-Masterpasswort und ein eigenes App-Passwort. Beide benötigen mindestens 14 Zeichen.

## Installieren und einrichten

1. **BitwardenBackup_0.1.4_x86_64.qpkg** und die **.sha256**-Datei herunterladen. In PowerShell den SHA-256-Wert mit **Get-FileHash -Algorithm SHA256 .\BitwardenBackup_0.1.4_x86_64.qpkg** berechnen und vergleichen.
2. In QTS **App Center → Manuell installieren** wählen. Die Testversion ist unsigniert. Falls QTS sie blockiert, die Installationsrichtlinie für unsignierte Pakete prüfen und das geprüfte Paket bewusst zulassen.
3. In QTS unter **Systemsteuerung → Netzwerk und Dateidienste → Telnet/SSH** die SSH-Verbindung erlauben. In Windows PowerShell `ssh BENUTZER@NAS-IP` ausführen. Ersetze die Platzhalter durch dein QTS-Administratorkonto und die lokale NAS-Adresse. Wähle im Menü **Console Management** bei Bedarf den Punkt zum Verlassen und bestätige den Wechsel zur Shell. [QNAP-Anleitung zu SSH](https://www.qnap.com/en/how-to/faq/article/how-do-i-access-my-qnap-nas-using-ssh)

   Führe in der NAS-Shell diesen Befehl aus.

   ~~~sh
   /etc/init.d/BitwardenBackup.sh setup-token
   ~~~

4. Die App über das QTS-Desktop-Symbol öffnen. Kopiere den ausgegebenen 64-stelligen Einmalcode in das Feld **Einrichtungscode**. Er gilt 30 Minuten. Unter **App-Passwort** legst du ein eigenes Passwort mit mindestens 14 Zeichen für die Backup-App fest. Wenn der Code abgelaufen ist, führe den Befehl erneut aus.
5. Bitwarden-Zugang, separates KeePass-Masterpasswort, Ordner und Zeitplan speichern. **Gespeicherte Verbindung testen** und danach **Jetzt sichern** wählen. Die angezeigten Eintrags- und Anhangszahlen mit dem erwarteten Tresorinhalt vergleichen.
6. Optional SMTP einrichten und speichern. Port 587 mit STARTTLS oder Port 465 mit direktem TLS sind übliche Einstellungen. Die Test-E-Mail prüft die Übergabe an den SMTP-Server. Die Zustellung lässt sich im Postfach prüfen.

Die Auswahl **Sprache** steht vor und nach der Anmeldung zur Verfügung. Der Browser merkt sich die Sprache der Weboberfläche. Die **Sprache der E-Mails** wird pro Sicherungsprofil gespeichert.

## Betrieb, Update und Deinstallation

Die App startet mit QTS, wenn sie aktiviert ist. Der Dienst bindet an **127.0.0.1:19885**. Die Überwachung läuft stündlich zur Minute 35 über eine eigene QTS-Cronzeile. Sie bleibt während eines vorübergehenden App-Stopps aktiv. Verpasste tägliche Sicherungen werden nicht nachgeholt. Nach einer Änderung des KeePass-Masterpassworts eine neue Sicherung ausführen. Ältere Archive behalten ihr ursprüngliches Passwort.

Updates derselben Paket-ID erhalten die Einstellungen in **/etc/config/BitwardenBackup**. Bei Deinstallation über App Center wird der Watchdog-Eintrag entfernt. Backups und das private Konfigurationsverzeichnis bleiben für Wiederherstellung oder Neuinstallation erhalten. Wenn du die App endgültig entfernst, entferne die dort gespeicherten Zugangsdaten nach Bedarf über die Administratorshell.

## Lokalen Tresor und Cloud-Tresor einrichten

1. Nach einem Update erscheint der bisherige Tresor als Profil **Bitwarden** mit seinen bisherigen Einstellungen, Sicherungen und Verlauf. Gib dem Profil bei Bedarf einen Namen wie **Cloud** und speichere.
2. Wähle **Neues Profil**. Gib als Server die vom QNAP erreichbare HTTPS-Adresse deines lokalen Webtresors ein und hinterlege die persönlichen API-Zugangsdaten und das Masterpasswort dieses Kontos sowie das KeePass-Masterpasswort. Für die EU-Cloud lautet der Server **https://vault.bitwarden.eu**.
3. Wähle für jedes Profil einen eigenen Zielordner, etwa **/share/Sicherung/Bitwarden/Cloud** und **/share/Sicherung/Bitwarden/Lokal**. Lass beim übernommenen Profil dessen bisherigen Pfad stehen, wenn der bestehende Versionssatz an diesem Ort fortgeführt werden soll.
4. Stelle je Profil Uhrzeit und Aufbewahrung ein und prüfe mit **Gespeicherte Verbindung testen** und **Jetzt sichern**. Die HTTPS-Adresse muss ein für die mitgelieferte CLI vertrauenswürdiges Zertifikat verwenden. Eine eigene CA kann in der Weboberfläche noch nicht hinterlegt werden.

Wenn mehrere Sicherungen zur selben Zeit fällig sind, führt die App sie nacheinander aus. Bereits eingereihte Zeitplanaufträge werden am selben Kalendertag auch nach einem Dienstneustart fortgesetzt. Für Profile mit deaktivierter täglicher Sicherung ist eine manuelle Sicherung möglich.

## Archivstände

Der erste erfolgreiche manuelle oder geplante Lauf eines Kalendertags, einer Kalenderwoche, eines Monats oder eines Jahres legt jeweils eine datierte KDBX-Datei dieser Stufe an. Die Wochen beginnen montags. Die App verwendet die lokale NAS-Zeit. Läufe in derselben Periode lassen ihren Archivstand stehen und aktualisieren **Bitwarden_Latest.kdbx**. Fehlende historische Perioden werden nicht nachträglich befüllt.

Unter **Sicherung → Aufbewahrung** legst du die Anzahl je Stufe fest. Beim nächsten erfolgreichen Lauf entfernt die App ältere Stände, sobald die jeweilige Grenze überschritten ist. Die vier Archivstufen speichern jeweils eigene Dateien. Beim Update von 0.1.0 wird das bisherige Limit auf die Tagesstände übertragen. Die datierten Dateien aus 0.1.0 bleiben im Zielordner und werden in der Übersicht separat gezählt.

## Abnahme auf dem NAS

- Den QTS-Desktop-Link im HTTPS-Kontext öffnen und die Einrichtung durchspielen.
- Während eines manuellen Laufs eine zweite Sicherung auslösen. Die App muss den zweiten Start abweisen.
- Das Archiv mit einer unabhängigen KeePass-Anwendung öffnen und mehrere Einträge und Anhänge prüfen.
- NAS neu starten, Dienst und einmalige Cronzeile prüfen sowie einen geplanten Lauf beobachten.
- Update und Deinstallation mit einem eigenen Testziel prüfen. Die Archivdateien sollen im Testziel erhalten bleiben.
