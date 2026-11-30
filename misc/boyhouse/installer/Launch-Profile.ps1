[CmdletBinding()]
param([switch] $Configure)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Profile-Settings.ps1')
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
    if ($Configure -or !$state.serverHost) {
        Add-Type -AssemblyName Microsoft.VisualBasic
        $entry = [Microsoft.VisualBasic.Interaction]::InputBox('Enter the server hostname or IP supplied by your host.', 'Boyhouse server', [string]$state.serverHost)
        if (!$entry) { return }
        $port = [Microsoft.VisualBasic.Interaction]::InputBox('Enter the UDP game port.', 'Boyhouse server', [string]$state.serverPort)
        if (!$port) { return }
        $suggested = if ($entry -eq $state.serverHost -and [int]$port -eq $state.serverPort) { [string]$state.serverHttpUrl } else { '' }
        $http = [Microsoft.VisualBasic.Interaction]::InputBox('Enter the HTTP manifest address supplied by your host.', 'Boyhouse server', (Get-ManifestAddress $entry ([int]$port) $suggested))
        if (!$http) { return }
        Set-ProfileServer $state $entry ([int]$port) $http
        Write-AtomicText $statePath ($state | ConvertTo-Json)
    }
    Write-ClientSettings $settings $state
    if ($Configure) { return }
    $others = @(Get-Process -Name 'ModOrganizer','SkyrimSE','skse64_loader' -ErrorAction SilentlyContinue)
    if ($others.Count) { throw 'Close Skyrim and Mod Organizer before starting the Boyhouse profile.' }
    $mo = Join-Path $runtime 'Organizer\ModOrganizer.exe'
    $loader = Join-Path $game 'skse64_loader.exe'
    if (!(Test-Path -LiteralPath $loader -PathType Leaf) -or !(Test-Path -LiteralPath $mo -PathType Leaf)) {
        throw 'The multiplayer runtime is incomplete. Repair it with the Boyhouse installer.'
    }
    # The separate Steam-owned copy uses the same app identity. MO2 supplies this
    # game's own working directory and maps the selected profile's INIs and saves.
    $env:SteamAppId = '489830'
    $env:SteamGameId = '489830'
    $process = Start-Process -FilePath $mo -WorkingDirectory (Split-Path -Parent $mo) -WindowStyle Hidden -PassThru -Wait -ArgumentList ('-p Boyhouse run --cwd "{0}" --arguments "-waitforclose" "{1}"' -f $game, $loader)
    if ($process.ExitCode -ne 0) { throw "The multiplayer profile launcher exited with code $($process.ExitCode). Check the Organizer logs under $runtime." }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'Boyhouse multiplayer')
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
