# Boyhouse Skyrim setup for Windows

## Installing

1. Install the English edition of Skyrim Special Edition through Steam. This build supports the 64-bit Windows Steam executable version 1.7.104.0 on Windows 10 (1809 or later) or Windows 11. Allow about 20 GB of free disk space for a separate multiplayer installation.
2. Open **Boyhouse-Skyrim-Setup.exe**. Check the detected game folder, then choose a folder to hold your multiplayer profile.
3. On a fresh Skyrim installation, click **Get SKSE** and choose **2.3.1 for Steam, game version 1.7.104**. Leave the archive in Downloads for setup to verify and extract. Setup can also reuse a matching installed SKSE. Address Library v13 by meh321 is included and installs automatically. [Official SKSE download](https://skse.silverlock.org/) · [Address Library by meh321](https://www.nexusmods.com/skyrimspecialedition/mods/32444)
4. Open **Play Boyhouse** to enter or edit the server hostname and UDP game port. The launcher remembers the last server and shows the HTTP manifest URL it will use. Enter a custom base URL only if your host supplies one. Choose **Save** to store the settings, or keep Steam running and choose **Save and play** to launch Skyrim. **Boyhouse settings** opens the same window in settings-only mode.

Setup includes the Boyhouse client, Skyrim Platform, the browser runtime and the multiplayer network plugin. It downloads portable Mod Organizer 2, copies game files from your Steam installation and gives multiplayer its own saves, settings and mod list. On a fresh Windows system it also checks for the Microsoft Visual C++ x64 and legacy DirectX runtimes. Windows may ask for administrator approval to install a missing system runtime. [Mod Organizer 2](https://github.com/ModOrganizer2/modorganizer/releases/tag/v2.5.2) · [Visual C++ runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) · [DirectX runtime](https://www.microsoft.com/en-us/download/details.aspx?id=8109)

This profile targets the Boyhouse fork's five-master server and its offline player identities. On the Boyhouse home LAN, enter `192.168.1.94` and UDP port `17787`. Leave the manifest base URL blank to use HTTP port `17788`. Players outside that LAN need a separate route to the server.

For the parked Helgen wagon rehearsal, everyone should use the same LAN host and UDP port `17789`. Leave the manifest base URL blank. At the party lobby, form a party of two to 32, ready up and select **Enter shared world**. Finish character creation if prompted. For five or more riders, everyone needs the updated installer. Additional wagons seat four players each. The wagons stay parked while the party boards and dismounts. Select port `17787` to return to your regular characters.

On **Save and play**, the launcher checks the server's HTTP manifest. Wait at Skyrim's main menu for the Boyhouse party lobby. You can set a lobby name, invite friends, accept an invitation, or ready up solo. Once every member is ready, the leader can select **Enter shared world**. Returning characters resume at their saved locations. **Start Helgen** shows availability separately. The current playtest supports shared-world entry, and the original wagon sequence is still in development.

## Repair and removal

To repair, run setup again with the same multiplayer folder. The launch and settings commands live in that folder. To remove the standalone profile, close the game and Mod Organizer, back up any multiplayer profile data you want to keep, then remove the dedicated Boyhouse folder and its shortcut.

## Building the installer

Use Python 3.11 or newer with Pillow and Brotli, and Inno Setup 6 with `ExecAndLogOutput` support. The staging script reads the clean client checkout at `1ee3903` with Release targets `skyrim_platform`, `skyrim_platform_entry` and `SkyrimPlatformCEF` built, and the pinned vcpkg tree, verified scripts and client overlay under the build repository. Its defaults use the sibling checkouts `skymp-client-quest-release` and `skymp-boyhouse`. The packager checks every staged file against `runtime-files.json` before embedding the runtime and setup scripts.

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
