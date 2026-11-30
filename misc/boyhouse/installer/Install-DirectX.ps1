# The Steam game uses legacy DirectX libraries which are optional in Windows.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $GameDir,
    [Parameter(Mandatory)][string] $WorkDir
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Test-GameDirectX {
    $system = if ([Environment]::Is64BitProcess) { 'System32' } else { 'Sysnative' }
    $directory = Join-Path $env:SystemRoot $system
    foreach ($name in @('X3DAudio1_7.dll','XInput1_3.dll','D3DX9_42.dll','XAudio2_7.dll')) {
        if (-not [IO.File]::Exists((Join-Path $directory $name))) { return $false }
    }
    return $true
}

# Microsoft's July 2024 repack of the June 2010 offline runtime contains 157
# CAB/DLL/EXE files. Steamworks Shared supplies the same files plus a VDF.
# Pin the entire input set consumed by DXSETUP, including names and contents.
function Test-DirectXPackage([string]$Directory) {
    [string[]]$names = @(Get-ChildItem -LiteralPath $Directory -File -Force | ForEach-Object { $_.Name.ToLowerInvariant() })
    if ($names.Count -ne 157) { return $false }
    [Array]::Sort($names, [StringComparer]::Ordinal)
    $lines = New-Object Text.StringBuilder
    foreach ($name in $names) {
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Directory $name)).Hash.ToLowerInvariant()
        [void]$lines.Append($name).Append(' ').Append($hash).Append([char]10)
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($lines.ToString()))).Replace('-','')
        return $digest -eq '796ab5612b1f92714455fb9ecdfb044d682b915b1ab41166fe5862769988d7fb'
    } finally { $sha.Dispose() }
}

function Get-SteamPackage([string]$Library, [string]$Stage) {
    $directory = Join-Path $Library 'steamapps/common/Steamworks Shared/_CommonRedist/DirectX/Jun2010'
    if (-not [IO.Directory]::Exists($directory)) { return }
    try {
        $members = @(Get-ChildItem -LiteralPath $directory -File -Force | Where-Object { $_.Extension -in '.cab','.dll','.exe' })
        if ($members.Count -ne 157 -or ($members | Measure-Object -Property Length -Sum).Sum -gt 110MB) { return }
        New-Item -ItemType Directory -Path $Stage | Out-Null
        foreach ($member in $members) {
            if ($member.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
            [IO.File]::Copy($member.FullName,(Join-Path $Stage $member.Name))
        }
        if (Test-DirectXPackage $Stage) { return $Stage }
    } catch {
        Write-Verbose "Could not reuse Steam's DirectX package. $($_.Exception.Message)"
    }
}

if (Test-GameDirectX) {
    Write-Output 'STATUS Legacy DirectX libraries are already installed'
    return
}

# WorkDir belongs to Bootstrap and is cleaned after setup. Use a fresh, private
# directory even when a reusable Steam depot exists. Never run from that depot.
$stage = Join-Path $WorkDir ('directx-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$game = [IO.DirectoryInfo][IO.Path]::GetFullPath($GameDir)
$steam = Get-ItemProperty -LiteralPath 'HKCU:\Software\Valve\Steam' -Name 'SteamPath' -ErrorAction SilentlyContinue
$libraries = @()
if ($game.Parent -and $game.Parent.Parent -and $game.Parent.Parent.Parent) { $libraries += $game.Parent.Parent.Parent.FullName }
if ($steam) { $libraries += $steam.SteamPath }
$package = $null
foreach ($library in ($libraries | Select-Object -Unique)) {
    $package = Get-SteamPackage $library (Join-Path $stage ([Guid]::NewGuid().ToString('N')))
    if ($package) { break }
}
if (-not $package) {
    Write-Output 'STATUS Downloading the Microsoft DirectX June 2010 runtime'
    $download = Join-Path $stage 'directx_Jun2010_redist.exe'
    $url = 'https://download.microsoft.com/download/8/4/a/84a35bf1-dafe-4ae8-82af-ad2ae20b6b14/directx_Jun2010_redist.exe'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $client = New-Object Net.WebClient
    try { $client.DownloadFile($url, $download) } finally { $client.Dispose() }
    $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $download).Hash
    if ($digest -ne '053f76dcbb28802e23341b6a787e3b0791c0fa5c8d4d011b1044172dbf89c73b') { throw 'Microsoft DirectX runtime download failed SHA-256 verification.' }
    $signature = Get-AuthenticodeSignature -LiteralPath $download
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|, )CN=Microsoft Corporation(?:,|$)') {
        throw 'Microsoft DirectX runtime download failed publisher verification.'
    }
    $package = Join-Path $stage 'MicrosoftRedist'
    New-Item -ItemType Directory -Path $package | Out-Null
    $unpack = Start-Process -FilePath $download -ArgumentList ('/Q /C /T:"' + $package + '"') -WorkingDirectory $stage -WindowStyle Hidden -PassThru -Wait
    if ($unpack.ExitCode -ne 0 -or -not (Test-DirectXPackage $package)) { throw 'Could not extract the verified DirectX runtime.' }
}
Write-Output 'STATUS Installing the Microsoft DirectX June 2010 runtime'
$install = Start-Process -FilePath (Join-Path $package 'DXSETUP.exe') -ArgumentList '/silent' -WorkingDirectory $package -Verb RunAs -WindowStyle Hidden -PassThru -Wait
if ($install.ExitCode -in @(1,3010)) { throw 'Microsoft DirectX setup requires a restart. Restart Windows and run Boyhouse setup again.' }
if ($install.ExitCode -ne 0 -or -not (Test-GameDirectX)) { throw "Could not install the required legacy DirectX libraries (exit $($install.ExitCode))." }
