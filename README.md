<p align="center"><img src="docs/images/icon.png" width="128" alt="RsyncGUI icon"></p>
<h1 align="center">RsyncGUI</h1>

<p align="center"><strong>A light, native window for rsync: saved profiles, background copies, restore.</strong></p>

<p align="center">
  Set up a backup once, then start it with one click.<br>
  Copies keep running when you close the window.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square"></a>
  <img alt="Go and Wails" src="https://img.shields.io/badge/Go%20%2B%20Wails-v2.17.1-00ADD8?style=flat-square">
  <img alt="Platforms" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey?style=flat-square">
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#under-the-hood">Under the hood</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#download">Download</a> ·
  <a href="#license">License</a>
</p>

<p align="center"><img src="docs/images/rsyncgui.jpg" width="100%" alt="RsyncGUI main window"></p>
<p align="center"><sub>Copy profiles with one copy running, with sample data.</sub></p>

## Features

| Feature | What it does |
|---|---|
| **Profiles** | Several sources and several destinations each, with search, groups and manual order. A whole group starts with one click, one copy at a time. |
| **Background copies** | A copy survives the window, and even a crash of the app. *Activity* shows it again, with progress, log and *Stop*. |
| **Restore** | Copies back from the backup, after showing the exact paths. |
| **Safe deletes** | With *Delete* on, an empty local source (a disk that is not mounted) is never copied. Risky switches ask first. |
| **pCloud** | Backup to pCloud with rsync over SSH. The password stays in the system keychain, never in the profiles. |
| **Folder check** | Finds files that a network share lists but refuses to open. |
| **Import and export** | Profiles as JSON; an imported profile never replaces one of yours. |
| **Three languages** | Italian, English and Spanish. |

## Under the hood

- **Go + [Wails](https://wails.io):** one small native app that uses the system webview; the interface is plain HTML, CSS and JavaScript with no build step.
- **Your rsync:** it runs the rsync you already have, GNU rsync or openrsync.
- **Local data only:** `profiles.json` in the system configuration folder, with a `.bak` copy before every save. Job state and logs are readable only by you.
- **Tested on three systems:** each machine runs vet, race tests, packaging and a real launch on the same source fingerprint before a release.
- **Design notes** (in Italian): [docs/decisions.md](docs/decisions.md).

## Quick start

Needs Go 1.27.3 and Wails 2.17.1. On Linux also `libgtk-3-dev libwebkit2gtk-4.1-dev build-essential pkg-config`; on Windows use Git Bash.

```bash
go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.1
bash scripts/build.sh       # builds for the system it runs on
bash scripts/ci-locale.sh   # full local check of your own system
```

Build outputs go to `../build/`. The full manual (in Italian) is in [docs/MANUALE-IT.md](docs/MANUALE-IT.md).

## Download

Latest version: **[Releases](https://github.com/TrismegistoOpenSource/RsyncGUI/releases/latest)**.

| System | File |
|---|---|
| macOS 13 or later (Apple Silicon) | `RsyncGUI-AppleSilicon.zip` |
| macOS 13 or later (Intel) | `RsyncGUI-Intel.zip` |
| Linux (x86_64) | `RsyncGUI-Linux-x86_64.AppImage` (needs WebKitGTK 4.1) |
| Windows 10 and 11 | `RsyncGUI-Windows.zip` (portable, needs WebView2) |

Verify every file before opening it: `shasum -a 256 <file>` (macOS and Linux) or `Get-FileHash <file>` (Windows), against `SHA256SUMS.txt`. That list is signed (`SHA256SUMS.txt.sig`).

**macOS, first start:** the app has no Apple Developer signature, so macOS puts it in quarantine. Move it to Applications, then run:

```bash
xattr -dr com.apple.quarantine /Applications/RsyncGUI-AppleSilicon.app
```

**Windows:** rsync is not included. The tested way is [MSYS2](https://www.msys2.org/): run `pacman -S rsync openssh`, then add `C:\msys64\usr\bin` to the `Path`. macOS already has rsync; on Linux, if it is missing, install it from your distribution.

## License

[MIT](LICENSE) © 2026 Trismegisto Open Source. Third-party components: [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md); every license text is also inside the app (click the version number). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).
