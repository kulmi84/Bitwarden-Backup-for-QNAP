
# Bitwarden Backup for QNAP

[Deutsch](README.md)

Back up your Bitwarden vault to an encrypted KDBX 4 database on QNAP. Open the backup with KeePass or KeePassXC using its separate master password.

Version **0.1.4** is a pre-release for the **TS-673A**, **x86_64** and **QTS 5.2.x**. The QPKG bundles Node.js and the official Bitwarden CLI. The app runs through the QTS proxy, has its own sign-in and works without Docker.

- Set up separate profiles for a self-hosted vault and a cloud vault. Each profile has its own credentials, destination folder, schedule and retention limits.
- Keep 30 daily, 12 weekly, 12 monthly and 5 yearly snapshots by default. Each successful run refreshes the profile's **Bitwarden_Latest.kdbx** once verification succeeds.
- A watchdog checks each scheduled profile. Optional SMTP notifications report backup failures, watchdog warnings and successful backups.

## Quick start

1. Download the x86_64 QPKG and SHA-256 file from [GitHub Releases](https://github.com/kulmi84/Bitwarden-Backup-for-QNAP/releases). Compare the QPKG's SHA-256 hash with the supplied checksum.
2. In QTS, open **App Center → Install Manually**. Select the QPKG and open the app over HTTPS. The pre-release package is unsigned.
3. Connect to the NAS over SSH as a QTS administrator. Run the command below on the NAS. Paste the 64-character code it prints into the app within 30 minutes and choose an app password of at least 14 characters.

   ~~~sh
   /etc/init.d/BitwardenBackup.sh setup-token
   ~~~

4. Select **English** in the app header. Enter the vault address, personal API client ID and secret, Bitwarden master password and a separate KeePass master password. Choose a destination folder and save the profile.
5. Select **Test saved connection**, then **Back up now**. Open the resulting KDBX in KeePass or KeePassXC and check the expected entries and attachments. Select **New profile** to configure another vault with a different folder.
6. To receive notifications, configure SMTP and set **Email language** for that profile. **Send test email** checks handoff to your SMTP server.

A self-hosted Bitwarden server needs an HTTPS certificate trusted by the bundled CLI. An existing QPKG installation retains its configuration on upgrade. The backup covers items and fields available to the CLI. Passkey data is stored in a protected field when the CLI supplies it. Native passkey restoration is unavailable. [Security and backup coverage (German)](SECURITY.md)

## Screenshots

[Desktop view in German](docs/oberflaeche-desktop.png) · [Mobile view in English](docs/oberflaeche-mobil.png)
