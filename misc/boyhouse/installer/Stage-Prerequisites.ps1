# Stage verified, player-supplied SKSE and Address Library files into a disposable setup payload.
[CmdletBinding()]
param(
    [Parameter(Mandatory,ParameterSetName='Stage')][string] $PayloadDir,
    [Parameter(Mandatory,ParameterSetName='Probe')][string] $ProbeFile,
    [string] $ToolsDir,
    [string] $GameDir,
    [string] $SkseArchive,
    [string] $AddressArchive,
    [string] $DownloadsDir
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'Profile-Settings.ps1')

# Hashes from the primary files' reportLink on api-router.nexusmods.com/graphql.
$sksePage = 'https://www.nexusmods.com/skyrimspecialedition/mods/30379?tab=files&file_id=795992'
$addressPage = 'https://www.nexusmods.com/skyrimspecialedition/mods/32444?show_file=795954&tab=files'
$skseArchiveHash = '7bad616ed360823a027f8828801d91e3a4aa2eacd952023af7f3e31adb2ae250'
$addressArchiveHash = 'be0c7c07fb63fd1c1403690d4797c7a8fdf8799118acceb605f285d7b0ee055f'
$addressBinaryHash = '8aab3dd251d135b849bd983f86a4a205c920fa3e81f8e30c0e63ccfef9423842'
$addressRelative = 'Data/SKSE/Plugins/versionlib-1-7-104-0.bin'

# These are the 62 runtime PEXs in SKSE 2.3.1. The aggregate is SHA256 of
# ordinal-sorted lowercase "game-relative/path sha256\n" ASCII lines.
# Official manifest: https://file-manifests.nexusmods.com/7d/ee/b7/7deeb793-fe96-4937-8fe9-97a8cc9460d2.json
$scriptNames = @'
activemagiceffect actor actorbase actorvalueinfo alias ammo apparatus armor armoraddon art book camera cell
colorcomponent colorform combatstyle constructibleobject defaultobjectmanager enchantment equipslot faction flora form
formlist formtype game gamedata headpart ingredient input keyword leveledactor leveleditem leveledspell location
magiceffect math modevent netimmerse objectreference outfit perk potion quest race scroll shout skse soulgem sound
sounddescriptor spawnertask spell stringutil textureset treeobject ui uicallback utility weapon weather wornobject
'@ -split '\s+'
$officialRuntimeHash = '3ac21fe2b77ce6c769f6dbb6e966d3b861d0447600ae96a241f0df0ff642d27a'

function Get-Digest([string] $Path) {
    (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}

function Get-SkseRuntime([string] $Directory) {
    if (-not $Directory) { return }
    $loader = Join-Path $Directory 'skse64_loader.exe'
    if (-not (Test-OfficialSkseLoader $loader)) { return }
    [string[]] $names = @('skse64_loader.exe','skse64_1_7_104.dll') + @($scriptNames | ForEach-Object { "data/scripts/$_.pex" })
    [Array]::Sort($names, [StringComparer]::Ordinal)
    $lines = New-Object Text.StringBuilder
    foreach ($relative in $names) {
        $file = Join-Path $Directory $relative
        if (-not [IO.File]::Exists($file)) { return }
        [void]$lines.Append($relative).Append(' ').Append((Get-Digest $file)).Append([char]10)
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($lines.ToString()))).Replace('-','')
    } finally { $sha.Dispose() }
    if ($hash -eq $officialRuntimeHash) { [pscustomobject]@{ Files = $names; Root = $Directory } }
}

function Find-Archive([string] $Selected, [long] $Size, [string] $Hash, [string] $Name, [string] $Page) {
    if ($Selected) {
        if (-not [IO.File]::Exists($Selected) -or (Get-Digest $Selected) -ne $Hash) {
            throw "Select the original $Name archive from $Page and leave it compressed."
        }
        return (Get-Item -LiteralPath $Selected).FullName
    }
    if (Test-Path -LiteralPath $DownloadsDir -PathType Container) {
        foreach ($file in (Get-ChildItem -LiteralPath $DownloadsDir -File | Where-Object Length -eq $Size)) {
            try {
                if ((Get-Digest $file.FullName) -eq $Hash) { return $file.FullName }
            } catch [IO.IOException] { continue } # A browser can still be writing this candidate.
        }
    }
    throw "Download $Name from $Page to Downloads, or select the downloaded archive in setup."
}

function Copy-StageFile([string] $Source, [string] $Directory, [string] $Relative) {
    $target = Join-Path $Directory $Relative
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
    if ([IO.File]::Exists($target)) {
        if ((Get-Digest $target) -ne (Get-Digest $Source)) { throw "Staging already contains a different file at $Relative." }
    } else {
        [IO.File]::Copy($Source, $target)
    }
}

if (-not $DownloadsDir) {
    $knownFolders = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
    $saved = (Get-ItemProperty -LiteralPath $knownFolders -Name '{374DE290-123F-4565-9164-39C4925E467B}' -ErrorAction SilentlyContinue)
    $DownloadsDir = if ($saved) {
        [Environment]::ExpandEnvironmentVariables($saved.'{374DE290-123F-4565-9164-39C4925E467B}')
    } else { Join-Path $env:USERPROFILE 'Downloads' }
}
function Find-SkseArchive([string] $Selected) {
    Find-Archive $Selected 952607 $skseArchiveHash 'Skyrim Script Extender (SKSE64) Steam 2.3.1' $sksePage
}

# The interactive wizard uses the same checks before opening Nexus. A probe
# reads only the selected paths and never stages files or modifies the profile.
if ($PSCmdlet.ParameterSetName -eq 'Probe') {
    $paths = [IO.File]::ReadAllLines($ProbeFile)
    if ($paths.Length -ne 2) { throw 'Incomplete SKSE download check.' }
    if (!$paths[1] -and (Get-SkseRuntime $paths[0])) { return }
    $null = Find-SkseArchive $paths[1]
    return
}
$payload = [IO.Path]::GetFullPath($PayloadDir).TrimEnd('\')
if ($GameDir) {
    $game = [IO.Path]::GetFullPath($GameDir).TrimEnd('\')
    if ($payload -eq $game -or $payload.StartsWith($game + '\',[StringComparison]::OrdinalIgnoreCase) -or
        $game.StartsWith($payload + '\',[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Choose a staging folder separate from your Skyrim installation.'
    }
}
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$temp = Join-Path $tempRoot ('Boyhouse-prereqs-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temp)
try {
    $runtime = if (-not $SkseArchive) { Get-SkseRuntime $GameDir }
    if (-not $runtime) {
        $archive = Find-SkseArchive $SkseArchive
        $verified = Join-Path $temp 'skse.7z'
        [IO.File]::Copy($archive,$verified)
        if ((Get-Digest $verified) -ne $skseArchiveHash) { throw 'The SKSE archive changed during setup.' }
        $tar = Join-Path ([Environment]::SystemDirectory) 'tar.exe'
        if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
            $tar = Join-Path $env:SystemRoot 'Sysnative\tar.exe'
        }
        if (-not [IO.File]::Exists($tar)) { throw 'Setup needs the tar.exe supplied with Windows 10 or Windows 11 to read the SKSE archive.' }
        & $tar -xf $verified -C $temp
        if ($LASTEXITCODE -ne 0) { throw 'Windows could not extract the verified SKSE archive.' }
        $runtime = Get-SkseRuntime (Join-Path $temp 'skse64_2_03_01')
        if (-not $runtime) { throw 'The extracted SKSE files did not match their published hashes.' }
    }

    $address = if (-not $AddressArchive -and $GameDir) {
        $installed = Join-Path $GameDir $addressRelative
        if ([IO.File]::Exists($installed) -and (Get-Digest $installed) -eq $addressBinaryHash) { $installed }
    }
    if (-not $address) {
        $archive = Find-Archive $AddressArchive 6640552 $addressArchiveHash 'Address Library All in One (1.7.104.0) v13' $addressPage
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead($archive)
        try {
            $entry = $zip.GetEntry('SKSE/Plugins/versionlib-1-7-104-0.bin')
            if ($null -eq $entry -or $entry.Length -ne 2263132) { throw 'The archive is missing the 1.7.104 Address Library database.' }
            $address = Join-Path $temp 'address.bin'
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$address)
        } finally { $zip.Dispose() }
    }

    # Validate a private copy before populating the installer's payload. This also
    # detects a source mod manager replacing files while they are being copied.
    $stage = Join-Path $temp 'verified'
    foreach ($relative in $runtime.Files) { Copy-StageFile (Join-Path $runtime.Root $relative) $stage $relative }
    Copy-StageFile $address $stage $addressRelative
    if (-not (Get-SkseRuntime $stage) -or (Get-Digest (Join-Path $stage $addressRelative)) -ne $addressBinaryHash) {
        throw 'The prerequisite files failed verification. Close your mod manager and retry setup.'
    }
    foreach ($relative in (@($runtime.Files) + $addressRelative)) {
        Copy-StageFile (Join-Path $stage $relative) $payload $relative
    }
    Write-Host 'Verified SKSE 2.3.1 and Address Library v13 for Skyrim 1.7.104.'
} finally {
    $resolvedTemp = [IO.Path]::GetFullPath($temp)
    if ([IO.Path]::GetDirectoryName($resolvedTemp) -eq $tempRoot -and
        [IO.Path]::GetFileName($resolvedTemp) -match '^Boyhouse-prereqs-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolvedTemp -Recurse -Force
    }
}
