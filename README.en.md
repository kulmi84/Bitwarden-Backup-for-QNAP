
# Bitwarden Backup for QNAP

[Deutsch](README.md)

Back up your Bitwarden vault to an encrypted KDBX 4 database on QNAP. Open the backup with KeePass or KeePassXC using its separate master password.

Version **0.1.13** is a pre-release for the **TS-673A**, **x86_64** and **QTS 5.2.x**. The QPKG bundles Node.js and the official Bitwarden CLI. The app opens through the same built-in QTS proxy as Google Calendar Backup and works without Docker.

- Set up separate profiles for a self-hosted vault and a cloud vault. Each profile has its own credentials, destination folder, schedule and retention limits. The shared backup history shows runs across all profiles for the last 14 days.
- Keep 30 daily, 12 weekly, 12 monthly and 5 yearly snapshots by default. Each successful run refreshes the profile's **Bitwarden_Latest.kdbx** once verification succeeds.
- A watchdog checks each scheduled profile. QuLog records backup results and watchdog warnings. QNAP notification rules handle delivery.

## Quick start

1. Download the x86_64 QPKG and SHA-256 file from [GitHub Releases](https://github.com/kulmi84/Bitwarden-Backup-for-QNAP/releases). Compare the QPKG's SHA-256 hash with the supplied checksum.
2. In QTS, open **App Center → Install Manually**. Select the QPKG and open the app over HTTPS. The pre-release package is unsigned.
3. Sign in to QTS as an administrator and open **Bitwarden Backup** from the QTS desktop. The backup profile opens directly.
4. Select **English** in the app header. Enter the vault address, personal API client ID and secret, Bitwarden master password and a separate KeePass master password. Choose a destination folder and save the profile. To create a folder, open a QNAP share in the picker and choose **New subfolder**.
5. Select **Test saved connection**, then **Back up now**. Open the resulting KDBX in KeePass or KeePassXC and check the expected entries and attachments. Select **New profile** to configure another vault with a different folder.
6. Select **Send test warning** to check delivery through your QNAP notification rule. Look for **TESTWARNUNG** in QuLog.

For a self-hosted Bitwarden server with a private certificate authority, import its public CA certificate under **Bitwarden and KeePass → CA certificate for the local server**, save the profile and test the saved connection. An existing QPKG installation retains its configuration on upgrade. The backup covers items and fields available to the CLI. Passkey data is stored in a protected field when the CLI supplies it. Native passkey restoration is unavailable. [Security and backup coverage (German)](SECURITY.md)

## Screenshots

[Desktop view in German](docs/oberflaeche-desktop.png) · [Mobile view in English](docs/oberflaeche-mobil.png)
