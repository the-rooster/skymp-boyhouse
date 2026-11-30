[CmdletBinding()]
param([Parameter(Mandatory)][string]$SetupDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# The wizard passes UTF-8 text, not executable PowerShell arguments.
$answers = [IO.File]::ReadAllLines((Join-Path $SetupDirectory 'options.txt'))
$failure = Join-Path $SetupDirectory 'failure.txt'
$work = Join-Path $SetupDirectory ([guid]::NewGuid().ToString('N'))
function Test-VcRuntime {
    $runtime = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64' -ErrorAction SilentlyContinue
    return $null -ne $runtime -and $runtime.Installed -eq 1 -and [version]($runtime.Version.TrimStart('v')) -ge [version]'14.40.33810.0'
}
try {
    if ($answers.Length -ne 9) { throw 'Setup options are incomplete. Run the installer again.' }
    $game = $answers[0]
    $gameExe = Join-Path $game 'SkyrimSE.exe'
    if (-not [IO.File]::Exists($gameExe)) { throw 'Choose the Steam folder containing SkyrimSE.exe.' }
    Write-Output 'STATUS Checking Skyrim SE'
    $sha = (Get-FileHash -LiteralPath $gameExe -Algorithm SHA256).Hash
    if ($sha -ne '846efccf0c1374d71f892907f46549560f2fcb0a75cb87a3eed438baa0f1402f') {
        throw 'This Boyhouse build requires the Steam Windows release of Skyrim Special Edition 1.7.104. Choose the matching installation.'
    }
    $port = 0
    if (-not [int]::TryParse($answers[5], [ref]$port) -or $port -lt 1 -or $port -gt 65535) { throw 'Enter a server port between 1 and 65535.' }
    New-Item -ItemType Directory -Path $work -ErrorAction Stop | Out-Null
    Write-Output 'STATUS Unpacking the Boyhouse client'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $SetupDirectory 'client.zip'), $work)
    $payload = Join-Path $work 'payload'
    $support = Join-Path $work 'tools'
    $prereqs = @{ GameDir = $game; ToolsDir = $support; PayloadDir = $payload }
    if ($answers[2]) { $prereqs.SkseArchive = $answers[2] }
    if ($answers[3]) { $prereqs.AddressArchive = $answers[3] }
    else { $prereqs.AddressArchive = Join-Path $support 'address-library-v13.zip' }
    Write-Output 'STATUS Checking SKSE and Address Library'
    & (Join-Path $support 'Stage-Prerequisites.ps1') @prereqs
    Write-Output 'STATUS Checking the DirectX runtime used by Skyrim'
    & (Join-Path $support 'Install-DirectX.ps1') -GameDir $game -WorkDir $work
    if (-not (Test-VcRuntime)) {
        Write-Output 'STATUS Installing the Microsoft Visual C++ x64 runtime'
        $redist = Join-Path $work 'vc_redist.x64.exe'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://aka.ms/vc14/vc_redist.x64.exe' -OutFile $redist
        $signature = Get-AuthenticodeSignature -LiteralPath $redist
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|, )CN=Microsoft Corporation(?:,|$)') {
            throw 'The Visual C++ download did not pass Microsoft signature verification.'
        }
        $install = Start-Process -FilePath $redist -ArgumentList '/install','/passive','/norestart' -PassThru -Wait
        if ($install.ExitCode -notin @(0, 1638, 3010) -or -not (Test-VcRuntime)) {
            throw "The Microsoft Visual C++ runtime could not be installed (exit $($install.ExitCode))."
        }
        if ($install.ExitCode -eq 3010) { [IO.File]::WriteAllText((Join-Path $SetupDirectory 'restart-needed'), '1') }
    }
    $profile = @{ GameDir = $game; Destination = $answers[1]; PayloadDir = $payload; ServerPort = $port }
    if ($answers[4]) { $profile.ServerHost = $answers[4] }
    if ($answers[6] -eq '1') { $profile.NoShortcut = $true }
    if ($answers[7]) { $profile.OrganizerArchive = $answers[7] }
    if ($answers[8]) { $profile.ServerHttpUrl = $answers[8] }
    Write-Output 'STATUS Preparing the private game folder and multiplayer profile'
    & (Join-Path $support 'Install-Profile.ps1') @profile
    if (-not [IO.File]::Exists((Join-Path $answers[1] 'Play Boyhouse.cmd'))) { throw 'Setup did not create the multiplayer launcher.' }
    Write-Output 'STATUS Multiplayer profile installed'
} catch {
    [IO.File]::WriteAllText($failure, $_.Exception.Message, [Text.UTF8Encoding]::new($true))
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ([IO.Directory]::Exists($work)) {
        $resolved = (Resolve-Path -LiteralPath $work).ProviderPath
        if ([IO.Path]::GetDirectoryName($resolved) -eq (Resolve-Path -LiteralPath $SetupDirectory).ProviderPath) {
            Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
