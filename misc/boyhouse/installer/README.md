# Boyhouse Skyrim setup for Windows

## Installing

1. Install the English edition of Skyrim Special Edition through Steam. This build supports the 64-bit Windows Steam executable version 1.7.104.0 on Windows 10 (1809 or later) or Windows 11. Allow about 20 GB of free disk space for a separate multiplayer installation.
2. Open **Boyhouse-Skyrim-Setup.exe**. Check the detected game folder, then choose a folder to hold your multiplayer profile.
3. If setup opens Nexus Mods, sign in, choose **Slow download**, and save the file to Downloads. Return to setup and click **Next**. Setup verifies and extracts the archive automatically. It skips this page if the matching archive is already in Downloads or the official SKSE64 runtime is already installed in the selected Steam game. Address Library v13 by meh321 installs automatically. [Official SKSE download](https://skse.silverlock.org/) · [Address Library by meh321](https://www.nexusmods.com/skyrimspecialedition/mods/32444)
4. Open **Play Boyhouse** and choose a destination. Keep Steam running and choose **Save and play** to launch Skyrim, or choose **Save** to remember the destination for later. **Boyhouse settings** opens the same window in settings-only mode.

Setup includes the Boyhouse client, Skyrim Platform, the browser runtime and the multiplayer network plugin. It downloads portable Mod Organizer 2, copies game files from your Steam installation and gives multiplayer its own saves, settings and mod list. On a fresh Windows system it also checks for the Microsoft Visual C++ x64 and legacy DirectX runtimes. Windows may ask for administrator approval to install a missing system runtime. [Mod Organizer 2](https://github.com/ModOrganizer2/modorganizer/releases/tag/v2.5.2) · [Visual C++ runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) · [DirectX runtime](https://www.microsoft.com/en-us/download/details.aspx?id=8109)

**Boyhouse** opens the persistent campaign on the home LAN at `192.168.1.94:17787`. The launcher checks its manifest on HTTP port `17788`. Setup and the launcher move the previous Helgen rehearsal preset to this destination. Choose **Custom server** to enter another hostname, UDP port or manifest URL. The launcher remembers your saved custom connection. Players outside the home LAN need a route to the server.

Choose **Save and play** and wait at Skyrim's main menu for the campaign lobby. Invite your friends or play solo, then select **Ready up**. For a new party, the leader chooses **Start at Helgen**. On a server with the original opening enabled, wait for the fade onto the prisoner wagon. Hadvar opens character creation in the square after the ride. Returning players use **Continue campaign**. A party with both new and returning players uses **Enter Skyrim**. Keep the multiplayer profile and its saves together when transferring to another PC.

## Server passwords

Enter the shared password from your host in **Play Boyhouse** and choose **Save and play**. For an open server, leave the field blank. The launcher remembers passwords separately for each hostname and UDP port, encrypted for the current Windows account. **Copy** copies the selected server's password so you can share it privately.

To require a password on your own server, set `"passwordFile": "./join-password.txt"` in `server-settings.json`. Put a single password of 1 to 253 UTF-8 bytes in that file, outside the served `data` directory, readable only by the server account. Restart the server after setting or rotating the password. A missing or empty configured file prevents startup. SkyMP checks the password during the UDP connection handshake, before lobby or campaign admission. Use a trusted network or VPN for private play because the handshake sends the shared password without encryption.

## Repair and removal

To repair, run setup again with the same multiplayer folder. The launch and settings commands live in that folder. To remove the standalone profile, close the game and Mod Organizer, back up any multiplayer profile data you want to keep, then remove the dedicated Boyhouse folder and its shortcut.

## Building the installer

Use Python 3.11 or newer with Pillow and Brotli, and Inno Setup 6 with `ExecAndLogOutput` support. The staging script reads the clean client checkout at the `NATIVE_REVISION` specified in `payload_build.py` with Release targets `skyrim_platform`, `skyrim_platform_entry` and `SkyrimPlatformCEF` built, and the pinned vcpkg tree, verified scripts and client overlay under the build repository. Its defaults use the sibling checkouts `skymp-client-quest-release` and `skymp-boyhouse`. The packager checks every staged file against `runtime-files.json` before embedding the runtime and setup scripts.

```powershell
Push-Location skymp5-client
yarn install --frozen-lockfile
yarn build
Pop-Location
python misc/boyhouse/installer/payload_build.py --output C:\build\friend-installer
python misc/boyhouse/installer/build_setup.py --payload C:\build\friend-installer\payload --output C:\build\friend-installer\release --address-archive "C:\build\Address Library v13.zip"
```

Supply the original Address Library v13 ZIP as the build input. The packager verifies its SHA-256 and embeds it with author credit. The SKSE team's redistribution FAQ requires an exception to bundle SKSE, so players obtain it from the official site. The output directory contains the setup executable and its SHA-256 checksum. [Address Library release](https://www.nexusmods.com/skyrimspecialedition/mods/32444?tab=files&show_file=795954) · [SKSE redistribution FAQ](https://github.com/ianpatt/skse64/blob/master/skse64_readme.txt)

The wizard also supports unattended installation with `/VERYSILENT /SUPPRESSMSGBOXES /SP- /NORESTART`. Optional switches include `/GAME="..."`, `/PROFILE="..."`, `/SKSE="..."`, `/ADDRESS="..."`, `/SERVER=...`, `/PORT=17787`, `/HTTPURL="..."`, `/ORGANIZER="..."` (cached official portable archive), `/NOSHORTCUT=1` and `/LOG="..."`. Setup returns a nonzero exit status when installation fails.

To test a packaged executable, use the installer acceptance script on Windows with the supported game and prerequisites available. It creates a disposable multiplayer installation, records the result in the selected evidence directory, and checks repair, identity and save preservation, and refusal of an unrelated destination. Allow about 35 GB for the two game copies present during repair.

```powershell
.\misc\boyhouse\installer\test_install.ps1 -Installer C:\build\friend-installer\release\Boyhouse-Skyrim-Setup.exe -GameDir 'C:\Program Files (x86)\Steam\steamapps\common\Skyrim Special Edition' -Evidence C:\build\friend-installer\acceptance
```
