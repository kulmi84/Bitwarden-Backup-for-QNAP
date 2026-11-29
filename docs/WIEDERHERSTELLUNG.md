
# Wiederherstellung mit KeePass oder KeePassXC

1. **Bitwarden_Latest.kdbx** oder einen datierten Stand aus dem Zielordner des gewünschten Sicherungsprofils kopieren. Historische Dateien tragen den Namenszusatz **Taeglich**, **Woechentlich**, **Monatlich** oder **Jaehrlich**, zum Beispiel **Bitwarden_Monatlich_2026-11-02_03-00.kdbx**.
2. Die Datei in KeePass 2 oder KeePassXC über **Datei → Öffnen** auswählen und das zum Archiv gehörende **KeePass-Masterpasswort** eingeben.
3. Unter **Persönlich** und **Organisationen** die erwarteten Einträge prüfen. Testweise einen Anhang auf einem vertrauenswürdigen Gerät öffnen. Mit **Bitwarden-Archiv** und **Bitwarden-Papierkorb** gekennzeichnete Untergruppen enthalten entsprechend markierte Einträge.
4. Für eine dauerhafte Weiternutzung eine Arbeitskopie der Datenbank anlegen. **Latest** wird nach jedem erfolgreichen Sicherungslauf ersetzt.

Benutzername, Passwort, primäre URL und Notizen erscheinen in den KeePass-Standardfeldern. Weitere URLs, Karten, Identitäten und Zusatzfelder findest du in den erweiterten Feldern. KeePassXC verwendet für TOTP das Feld **otp**. Einfache Base32-Geheimnisse stehen zusätzlich als **TimeOtp-Secret-Base32** für KeePass bereit. Prüfe erzeugte Codes bei abweichenden Algorithmen oder Formaten.

Das geschützte Feld **Bitwarden JSON** enthält die von der CLI gelieferten Ursprungsdaten des Eintrags. Dazu können Passkey-Schlüsselmaterial, Passwortverlauf und weitere Sammlungszuordnungen gehören. Das Feld dient zur Datenaufbewahrung. Ein automatischer Rückimport und die native Nutzung als Passkey fehlen weiterhin. Für einen Bitwarden-Rückimport mit Passkeys gelten die Bitwarden-Exportoptionen. [Bitwarden-Export und Passkeys](https://bitwarden.com/help/export-your-data/)
