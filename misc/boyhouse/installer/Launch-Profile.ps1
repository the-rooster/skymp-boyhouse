[CmdletBinding()]
param([switch] $Configure)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Profile-Settings.ps1')
. (Join-Path $PSScriptRoot 'Server-Window.ps1')
$lock = $null
try {
    try {
        $lock = [IO.File]::Open((Join-Path $PSScriptRoot '.boyhouse-install.lock'),'Open','ReadWrite','None')
    } catch [IO.IOException] {
        throw 'Another Boyhouse setup or launch is in progress. Close it and try again.'
    }
    $statePath = Join-Path $PSScriptRoot 'boyhouse-profile.json'
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($state.type -ne 'Boyhouse.SkyrimProfile.1' -or $state.runtime -notmatch '^Runtime-[0-9a-f]{32}$') {
        throw 'The profile is incomplete. Run the Boyhouse installer again.'
    }
    $runtime = Join-Path $PSScriptRoot $state.runtime
    $game = Join-Path $runtime 'Game'
    $settings = Join-Path $game 'Data\Platform\Plugins\skymp5-client-settings.txt'
    $window = New-ServerWindow $state -Configure:$Configure
    [void]$window.ShowDialog()
    $choice = $window.Tag
    if (!$choice) { return }
    Set-ProfileServer $state $choice.serverHost $choice.serverPort $choice.serverHttpUrl
    $state | Add-Member -Force NoteProperty serverDestination $choice.serverDestination
    if ($choice.customServer) { $state | Add-Member -Force NoteProperty customServer $choice.customServer }
    Write-AtomicText $statePath ($state | ConvertTo-Json)
    Write-ClientSettings $settings $state
    if (!$choice.play) { return }
    Confirm-ProfileManifest $state
    $others = @(Get-Process -Name 'ModOrganizer','SkyrimSE','skse64_loader' -ErrorAction SilentlyContinue)
    if ($others.Count) { throw 'Close Skyrim and Mod Organizer before starting the Boyhouse profile.' }
    $mo = Join-Path $runtime 'Organizer\ModOrganizer.exe'
    $loader = Join-Path $game 'skse64_loader.exe'
    if (!(Test-Path -LiteralPath $loader -PathType Leaf) -or !(Test-Path -LiteralPath $mo -PathType Leaf)) {
        throw 'The multiplayer runtime is incomplete. Repair it with the Boyhouse installer.'
    }
    if (-not (Test-OfficialSkseLoader $loader)) {
        throw 'Repair this profile using the original SKSE64 2.3.1 Steam archive from the SKSE team.'
    }
    # The separate Steam-owned copy uses the same app identity. MO2 supplies this
    # game's own working directory and maps the selected profile's INIs and saves.
    $env:SteamAppId = '489830'
    $env:SteamGameId = '489830'
    # MO2 starts the loader with CREATE_BREAKAWAY_FROM_JOB. PowerShell's -Wait
    # creates a process-tree job that denies that request with Win32 error 5.
    $process = Start-Process -FilePath $mo -WorkingDirectory (Split-Path -Parent $mo) -WindowStyle Hidden -PassThru -ArgumentList ('-p Boyhouse run --cwd "{0}" --arguments "-waitforclose" "{1}"' -f $game, $loader)
    [void]$process.Handle # Retain the exit code on Windows PowerShell 5.1.
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "The multiplayer profile launcher exited with code $($process.ExitCode). Check the Organizer logs under $runtime." }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'Boyhouse multiplayer')
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
