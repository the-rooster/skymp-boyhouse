[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $GameDir,
    [Parameter(Mandatory)][string] $Destination,
    [Parameter(Mandatory)][string] $PayloadDir,
    [AllowEmptyString()][string] $ServerHost = '',
    [ValidateRange(1,65535)][int] $ServerPort = 17787,
    [AllowEmptyString()][string] $ServerHttpUrl = '',
    [string] $OrganizerArchive,
    [switch] $NoShortcut
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
. (Join-Path $PSScriptRoot 'Profile-Settings.ps1')

function Absolute([string]$Path) {
    return [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)).TrimEnd('\')
}

function SameOrInside([string]$Child, [string]$Parent) {
    return $Child.Equals($Parent, [StringComparison]::OrdinalIgnoreCase) -or $Child.StartsWith($Parent + '\', [StringComparison]::OrdinalIgnoreCase)
}

function RequirePlainPath([string]$Path) {
    for ($entry = $Path; $entry; $entry = [IO.Path]::GetDirectoryName($entry)) {
        if ((Test-Path -LiteralPath $entry) -and ((Get-Item -LiteralPath $entry -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Choose a location without symbolic links or junctions ($entry)."
        }
    }
}

function RelativeTarget([string]$Root, [string]$Relative) {
    if ([IO.Path]::IsPathRooted($Relative)) { throw "Unexpected absolute payload path $Relative" }
    $path = Absolute (Join-Path $Root $Relative)
    if ($path -eq $Root -or !(SameOrInside $path $Root)) { throw "Invalid payload path $Relative" }
    return $path
}

function CopyNew([string]$From, [string]$To) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($To))
    [IO.File]::Copy($From, $To, $false)
}

function AssertOwnedRuntime([string]$Path, [string]$Root, [string]$OwnerId) {
    $full = Absolute $Path
    if ([IO.Path]::GetDirectoryName($full) -ne $Root -or [IO.Path]::GetFileName($full) -notmatch '^Runtime-[0-9a-f]{32}$') {
        throw "Unexpected runtime directory $full"
    }
    RequirePlainPath $full
    $tag = Join-Path $full '.boyhouse-runtime'
    if (![IO.File]::Exists($tag) -or [IO.File]::ReadAllText($tag) -ne $OwnerId) { throw "Unrecognized runtime directory $full" }
}

function RemoveOwnedRuntime([string]$Path, [string]$Root, [string]$OwnerId) {
    AssertOwnedRuntime $Path $Root $OwnerId
    # Avoid following a user-added junction even in the retired, managed tree.
    $todo = New-Object 'Collections.Generic.Stack[string]'
    $todo.Push($Path)
    while ($todo.Count) {
        foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($todo.Pop())) {
            $attrs = [IO.File]::GetAttributes($entry)
            if ($attrs -band [IO.FileAttributes]::ReparsePoint) { throw "Keeping runtime containing link $entry" }
            if ($attrs -band [IO.FileAttributes]::Directory) { $todo.Push($entry) }
        }
    }
    Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
}

function Get-Organizer([string]$Archive) {
    $sha = 'e6376efd87fd5ddd95aee959405e8f067afa526ea6c2c0c5aa03c5108bf4a815'
    if ($Archive) {
        $Archive = Absolute $Archive
        if ((Get-FileHash -LiteralPath $Archive).Hash -ne $sha) { throw 'Incorrect Mod Organizer 2.5.2 archive.' }
        return $Archive
    }
    $dir = Join-Path $env:LOCALAPPDATA 'Boyhouse Multiplayer\DownloadCache'
    [void][IO.Directory]::CreateDirectory($dir)
    $file = Join-Path $dir 'Mod.Organizer-2.5.2.7z'
    if ([IO.File]::Exists($file) -and (Get-FileHash -LiteralPath $file).Hash -eq $sha) { return $file }
    $temporary = "$file.$([Guid]::NewGuid().ToString('N')).part"
    try {
        Write-Host 'Downloading the portable profile manager (150 MB)...'
        $url = 'https://github.com/ModOrganizer2/modorganizer/releases/download/v2.5.2/Mod.Organizer-2.5.2.7z'
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        (New-Object Net.WebClient).DownloadFile($url, $temporary)
        if ((Get-FileHash -LiteralPath $temporary).Hash -ne $sha) { throw 'The profile manager download failed verification.' }
        [IO.File]::Copy($temporary, $file, $true)
    } finally { [IO.File]::Delete($temporary) }
    return $file
}

function WriteIfMissing([string]$Path, [string]$Text) {
    RequirePlainPath $Path
    if (![IO.File]::Exists($Path)) { Write-AtomicText $Path $Text }
}

$game = Absolute $GameDir
$root = Absolute $Destination
$payload = Absolute $PayloadDir
foreach ($path in @($game,$root,$payload)) {
    if ($path -eq [IO.Path]::GetPathRoot($path).TrimEnd('\')) { throw 'Choose a folder below the drive root.' }
    RequirePlainPath $path
}
if ((SameOrInside $game $root) -or (SameOrInside $root $game) -or (SameOrInside $root $payload) -or (SameOrInside $payload $root)) {
    throw 'The multiplayer folder, extracted payload, and original game need separate locations.'
}
# Some DLLs in the pinned manager still use MAX_PATH. Its deepest package
# entry takes 87 characters below Organizer, even on long-path enabled Windows.
if ($root.Length + '\Runtime-00000000000000000000000000000000\Organizer\'.Length + 87 -ge 260) {
    throw 'Choose a shorter multiplayer folder, such as the default location. The portable profile manager cannot load from this long path.'
}
$vanilla = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'vanilla-files.json') -Raw | ConvertFrom-Json
$exe = Join-Path $game 'SkyrimSE.exe'
if (![IO.File]::Exists($exe) -or (Get-FileHash -LiteralPath $exe).Hash -ne $vanilla.gameSHA256) {
    throw 'This client supports the Steam Skyrim SE 1.7.104.0 executable. Select that Skyrim Special Edition folder.'
}
$assets = @($vanilla.files)
foreach ($asset in $assets) {
    $src = RelativeTarget $game $asset.path
    RequirePlainPath $src
    if (![IO.File]::Exists($src) -or (Get-Item -LiteralPath $src).Length -ne $asset.bytes) {
        throw "Missing or mismatched original file $($asset.path). Select English in Steam and verify Skyrim Special Edition's installed files."
    }
}
foreach ($required in @('skse64_loader.exe','skse64_1_7_104.dll','Data/SKSE/Plugins/versionlib-1-7-104-0.bin','Data/SKSE/Plugins/SkyrimPlatform.dll','Data/SKSE/Plugins/MpClientPlugin.dll','Data/Platform/Distribution/RuntimeDependencies/SkyrimPlatformImpl.dll','Data/Platform/Plugins/skymp5-client.js')) {
    if (!(Test-Path -LiteralPath (Join-Path $payload $required) -PathType Leaf)) { throw "The installer payload is missing $required." }
}
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (![IO.File]::Exists($tar)) { throw 'This installer requires the tar tool supplied with Windows 10 and 11.' }
$dataBytes = ($assets | Measure-Object -Property bytes -Sum).Sum
$marker = Join-Path $root '.boyhouse-profile-owner'
$stateFile = Join-Path $root 'boyhouse-profile.json'
RequirePlainPath $marker
RequirePlainPath $stateFile
if ([IO.Directory]::Exists($root) -and ![IO.File]::Exists($marker) -and @(Get-ChildItem -LiteralPath $root -Force).Count) {
    throw 'Choose an empty multiplayer folder. The selected folder already contains unrelated files.'
}
[void][IO.Directory]::CreateDirectory($root)
$lockPath = Join-Path $root '.boyhouse-install.lock'
RequirePlainPath $lockPath
try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate','ReadWrite','None') }
catch [IO.IOException] { throw 'Another Boyhouse setup or game session is using this folder. Close it before repairing.' }
$pending = $null
$owned = $false
try {
    if (![IO.File]::Exists($marker)) { Write-AtomicText $marker ([Guid]::NewGuid().ToString('N')) }
    $ownerId = [IO.File]::ReadAllText($marker)
    if ($ownerId -notmatch '^[0-9a-f]{32}$') { throw 'This folder has an invalid Boyhouse owner marker.' }
    $oldRuntime = $null
    if ([IO.File]::Exists($stateFile)) {
        $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        if ($state.type -ne 'Boyhouse.SkyrimProfile.1' -or $state.owner -ne $ownerId -or $state.runtime -notmatch '^Runtime-[0-9a-f]{32}$' -or $state.profileId -lt 1 -or $state.profileId -gt [int]::MaxValue) {
            throw 'This folder has an invalid multiplayer profile. Choose a new, empty destination.'
        }
        $oldRuntime = Join-Path $root $state.runtime
        AssertOwnedRuntime $oldRuntime $root $ownerId
    } else {
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            $bytes = New-Object byte[] 4
            do { $rng.GetBytes($bytes); $id = [BitConverter]::ToInt32($bytes,0) -band [int]::MaxValue } while (!$id)
        } finally { $rng.Dispose() }
        $state = [pscustomobject]@{ type='Boyhouse.SkyrimProfile.1'; owner=$ownerId; runtime=''; profileId=$id; serverHost=''; serverPort=$ServerPort; serverHttpUrl='' }
    }
    if ($ServerHost) {
        Set-ProfileServer $state $ServerHost $ServerPort $ServerHttpUrl
        $state | Add-Member -Force NoteProperty serverDestination 'custom'
    }
    Update-ProfileDestination $state
    # Each install is a new, unpublished runtime. The last state-file rename is
    # the commit point. A failed install can never select a half-copied game.
    foreach ($entry in Get-ChildItem -LiteralPath $root -Filter 'Runtime-*' -Directory) {
        if ($entry.FullName -eq $oldRuntime -or $entry.Name -notmatch '^Runtime-[0-9a-f]{32}$') { continue }
        $tag = Join-Path $entry.FullName '.boyhouse-runtime'
        if ([IO.File]::Exists($tag) -and [IO.File]::ReadAllText($tag) -eq $ownerId) {
            RemoveOwnedRuntime $entry.FullName $root $ownerId
        }
    }
    $drive = New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($root))
    if ($drive.AvailableFreeSpace -lt $dataBytes + 2GB) { throw 'Free at least 16 GiB on the multiplayer drive to build the separate game profile.' }
    $archive = Get-Organizer $OrganizerArchive
    $generation = 'Runtime-' + [Guid]::NewGuid().ToString('N')
    $pending = Join-Path $root $generation
    $newGame = Join-Path $pending 'Game'
    $mo = Join-Path $pending 'Organizer'
    [void][IO.Directory]::CreateDirectory($newGame)
    Write-AtomicText (Join-Path $pending '.boyhouse-runtime') $ownerId
    $owned = $true
    Write-Host 'Preparing the separate English Skyrim installation...'
    foreach ($asset in $assets) {
        $src = RelativeTarget $game $asset.path
        $dest = RelativeTarget $newGame $asset.path
        CopyNew $src $dest
        if ((Get-FileHash -LiteralPath $dest -Algorithm SHA1).Hash -ne $asset.sha1) {
            throw "Original file $($asset.path) differs from its Steam depot. Verify the game through Steam."
        }
    }
    $queue = New-Object 'Collections.Generic.Stack[string]'
    $queue.Push($payload)
    while ($queue.Count) {
        foreach ($item in Get-ChildItem -LiteralPath $queue.Pop() -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link in client payload $($item.Name)." }
            if ($item.PSIsContainer) { $queue.Push($item.FullName); continue }
            $name = $item.FullName.Substring($payload.Length + 1)
            CopyNew $item.FullName (RelativeTarget $newGame $name)
        }
    }
    [void][IO.Directory]::CreateDirectory((Join-Path $newGame 'Data/Platform/Logs'))
    Write-AtomicText (Join-Path $newGame 'Data/SKSE/Plugins/SkyrimPlatform.ini') "[Main]`r`nPluginFolders=Data/Platform/Plugins`r`n[Browser]`r`nBackendName=tilted`r`n[Debug]`r`nLogLevel=2`r`nCmd=false`r`n"
    Write-ClientSettings (Join-Path $newGame 'Data/Platform/Plugins/skymp5-client-settings.txt') $state
    Write-Host 'Preparing the per-player configuration, plugin list and save directory...'
    [void][IO.Directory]::CreateDirectory($mo)
    & $tar -xf $archive -C $mo
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $mo 'ModOrganizer.exe') -PathType Leaf)) { throw 'The portable profile manager could not be extracted.' }
    $userData = Join-Path $root 'Player'
    $profile = Join-Path $userData 'profiles/Boyhouse'
    RequirePlainPath $userData
    RequirePlainPath $profile
    foreach ($dir in @('mods','downloads','overwrite/Platform/Logs','profiles/Boyhouse/saves')) {
        $dirPath = Join-Path $userData $dir
        RequirePlainPath $dirPath
        [void][IO.Directory]::CreateDirectory($dirPath)
    }
    Write-AtomicText (Join-Path $mo 'portable.txt') ''
    $iniGame = $newGame.Replace('\','/')
    $iniBase = $userData.Replace('\','/')
    Write-AtomicText (Join-Path $mo 'ModOrganizer.ini') @"
[General]
gameName=Skyrim Special Edition
game_edition=Steam
gamePath="$iniGame"
selected_profile=Boyhouse
first_start=false
version=2.5.2

[Settings]
base_directory="$iniBase"
profile_local_inis=true
profile_local_saves=true
use_splash=false
"@
    WriteIfMissing (Join-Path $profile 'settings.ini') "[General]`r`nLocalSaves=true`r`nLocalSettings=true`r`n"
    foreach ($file in @('plugins.txt','loadorder.txt','modlist.txt','archives.txt','skyrimcustom.ini')) {
        WriteIfMissing (Join-Path $profile $file) ''
    }
    if (![IO.File]::Exists((Join-Path $profile 'skyrim.ini'))) { CopyNew (Join-Path $newGame 'Skyrim_Default.ini') (Join-Path $profile 'skyrim.ini') }
    $prefsPath = Join-Path $profile 'skyrimprefs.ini'
    RequirePlainPath $prefsPath
    if (![IO.File]::Exists($prefsPath)) {
        CopyNew (Join-Path $newGame 'Skyrim/SkyrimPrefs.ini') $prefsPath
        $steamPrefs = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'My Games/Skyrim Special Edition/SkyrimPrefs.ini'
        Import-ProfileDisplay $prefsPath $steamPrefs
    }
    Initialize-ProfileCreationNotice $prefsPath
    foreach ($file in @('Launch-Profile.ps1','Profile-Settings.ps1','Server-Window.ps1')) {
        Write-AtomicText (Join-Path $root $file) ([IO.File]::ReadAllText((Join-Path $PSScriptRoot $file)))
    }
    $cmd = "@echo off`r`n`"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File `"%~dp0Launch-Profile.ps1`""
    $play = Join-Path $root 'Play Boyhouse.cmd'
    Write-AtomicText $play ($cmd + "`r`n")
    Write-AtomicText (Join-Path $root 'Boyhouse settings.cmd') ($cmd + " -Configure`r`n")
    $state.runtime = $generation
    Write-AtomicText $stateFile ($state | ConvertTo-Json)
    $pending = $null
    if ($oldRuntime) {
        try { RemoveOwnedRuntime $oldRuntime $root $ownerId } catch { Write-Warning "Previous runtime retained: $($_.Exception.Message)" }
    }
    if (!$NoShortcut -and $env:BOYHOUSE_NO_SHORTCUT -ne '1') {
        try {
            $desktop = [Environment]::GetFolderPath('DesktopDirectory')
            $shell = New-Object -ComObject WScript.Shell
            $shortcut = Join-Path $desktop 'Play Boyhouse Skyrim.lnk'
            $link = $shell.CreateShortcut($shortcut)
            if ([IO.File]::Exists($shortcut) -and $link.TargetPath -ne $play) { throw 'A shortcut with that name already exists.' }
            $link.TargetPath = $play
            $link.WorkingDirectory = $root
            $link.IconLocation = (Join-Path $newGame 'SkyrimSE.exe') + ',0'
            $link.Save()
        } catch { Write-Warning "The profile is ready. Create a shortcut to $play if desired." }
    }
    Write-Host "Profile installed at $root"
    Write-Output $play
} finally {
    if ($pending -and $owned) { RemoveOwnedRuntime $pending $root $ownerId }
    $lock.Dispose()
}
