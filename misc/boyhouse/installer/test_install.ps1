# Exercises the packaged EXE without opening Skyrim or creating a player shortcut.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$GameDir,
    [Parameter(Mandatory)][string]$Evidence,
    [string]$AddressArchive,
    [string]$SkseArchive,
    [string]$OrganizerArchive,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedClientSha,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedImplementationSha
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$testId = 'Boyhouse-install-test-' + [Guid]::NewGuid().ToString('N')
$testRoot = Join-Path ([IO.Path]::GetTempPath()) $testId
$profile = Join-Path $testRoot 'Profile with spaces'
$evidenceRoot = [IO.Path]::GetFullPath($Evidence)
[IO.Directory]::CreateDirectory($evidenceRoot) | Out-Null
[IO.Directory]::CreateDirectory($testRoot) | Out-Null
function Invoke-Setup([string]$Name, [string]$Target, [string[]]$Extra, [bool]$Success) {
    $logFile = Join-Path $evidenceRoot ($Name + '.log')
    $setupArgs = @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-','/NOSHORTCUT=1',
        ('/GAME="' + $GameDir + '"'), ('/PROFILE="' + $Target + '"'), ('/LOG="' + $logFile + '"'))
    if ($AddressArchive) { $setupArgs += '/ADDRESS="' + $AddressArchive + '"' }
    if ($SkseArchive) { $setupArgs += '/SKSE="' + $SkseArchive + '"' }
    if ($OrganizerArchive) { $setupArgs += '/ORGANIZER="' + $OrganizerArchive + '"' }
    $setupArgs += $Extra
    $proc = Start-Process -FilePath (Resolve-Path $Installer).Path -ArgumentList $setupArgs -Wait -PassThru -WindowStyle Hidden
    if (($proc.ExitCode -eq 0) -ne $Success) {
        throw "Unexpected setup exit $($proc.ExitCode) on $Name. See $logFile"
    }
}
function Read-State { Get-Content -LiteralPath (Join-Path $profile 'boyhouse-profile.json') -Raw | ConvertFrom-Json }
function Check([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Test-WagonPayload($State) {
    $organizer = Join-Path $profile ($State.runtime + '/Organizer/ModOrganizer.exe')
    Check ((Get-FileHash -LiteralPath $organizer).Hash -eq '442b354a8f34754da0048654c44d27f51628feba54ce46c3187cf58d6c43e622') 'Portable Mod Organizer executable differs from the official 2.5.2 archive'
    $game = Join-Path (Join-Path $profile $State.runtime) 'Game'
    $plugins = Join-Path $game 'Data/Platform/Plugins'
    Check ([IO.Directory]::Exists((Join-Path $game 'Data/Platform/Logs')) -and [IO.Directory]::Exists((Join-Path $profile 'Player/overwrite/Platform/Logs'))) 'Missing projection diagnostic directory'
    $settings = Get-Content -LiteralPath (Join-Path $plugins 'skymp5-client-settings.txt') -Raw | ConvertFrom-Json
    Check ($settings.'campaign-helgen-wagon-seats' -is [bool] -and $settings.'campaign-helgen-wagon-seats') 'Missing shared wagon seat support in the multiplayer profile'
    if ($ExpectedClientSha) {
        Check ((Get-FileHash -LiteralPath (Join-Path $plugins 'skymp5-client.js')).Hash -eq $ExpectedClientSha) 'Installed client differs from the verified build'
    }
    if ($ExpectedImplementationSha) {
        $native = Join-Path $game 'Data/Platform/Distribution/RuntimeDependencies/SkyrimPlatformImpl.dll'
        Check ((Get-FileHash -LiteralPath $native).Hash -eq $ExpectedImplementationSha) 'Installed Skyrim Platform implementation differs from the verified build'
    }
}
function Test-Launcher($Root, $State) {
    # A Windows PowerShell Start-Process -Wait job prevents MO2 from spawning
    # its child. Check the packaged entry point without starting a game.
    $entry = Join-Path $Root 'Launch-Profile.ps1'
    $tree = [Management.Automation.Language.Parser]::ParseFile($entry, [ref]$null, [ref]$null)
    $starts = @($tree.FindAll({param($node)
        $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -eq 'Start-Process'
    }, $true))
    Check ($starts.Count -eq 1) 'Expected one Mod Organizer launch'
    $waitFlag = @($starts[0].CommandElements | Where-Object {
        $_ -is [Management.Automation.Language.CommandParameterAst] -and $_.ParameterName -eq 'Wait'
    })
    Check (!$waitFlag.Count) 'The launcher would place Mod Organizer in a child-blocking job'
    . (Join-Path $Root 'Profile-Settings.ps1')
    . (Join-Path $Root 'Server-Window.ps1')
    $view = New-ServerWindow $State
    $click = [Windows.Controls.Button]::ClickEvent
    $hostField = $view.FindName('ServerHost')
    $portField = $view.FindName('GamePort')
    $manifest = $view.FindName('ManifestUrl')
    $play = $view.FindName('PlayButton')
    $destination = $view.FindName('Destination')
    Check ($destination.SelectedValue -eq 'custom') 'Saved custom server was not selected'
    Check ($hostField.Text -eq $State.serverHost -and $portField.Text -eq [string]$State.serverPort) 'Stored server was not shown'
    Check ($destination.Items.Count -eq 2) 'Expected one Boyhouse destination and the custom choice'
    $destination.SelectedValue = 'boyhouse'
    Check ($hostField.Text -eq '192.168.1.94' -and $portField.Text -eq '17787' -and $manifest.Text -eq '') 'Boyhouse selected the wrong destination'
    Check ($view.FindName('EndpointFields').Visibility -eq 'Collapsed' -and $view.FindName('Hint').Text -like '*17787*') 'Boyhouse endpoint is missing'
    $destination.SelectedValue = 'custom'
    Check ($hostField.Text -eq $State.serverHost -and $portField.Text -eq [string]$State.serverPort) 'Switching presets discarded the custom endpoint'
    $hostField.Text = '2001:db8::3'
    $portField.Text = 'invalid'
    $play.RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Check ($null -eq $view.Tag -and $view.FindName('ErrorText').Visibility -eq 'Visible') 'Launcher accepted an invalid port'
    $portField.Text = '7777'
    Check ($view.FindName('Hint').Text.Contains('http://[2001:db8::3]:3000')) 'Incorrect automatic manifest preview'
    $portField.Text = '65535'
    $play.RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Check ($null -eq $view.Tag) 'Launcher accepted port 65535 without a manifest'
    $manifest.Text = 'https://manifest.example.invalid/game'
    $play.RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Check ($view.Tag.play -and $view.Tag.serverPort -eq 65535 -and $view.Tag.serverHttpUrl -eq $manifest.Text) 'Save and play did not select the custom endpoint'
    $boyhouse = New-ServerWindow $view.Tag
    $boyhouse.FindName('Destination').SelectedValue = 'boyhouse'
    $boyhouse.FindName('PlayButton').RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Check ($boyhouse.Tag.play -and $boyhouse.Tag.serverPort -eq 17787 -and $boyhouse.Tag.customServer.serverHttpUrl -eq $manifest.Text) 'Playing on Boyhouse discarded the previous custom connection'
    Check ((Get-ManifestAddress $boyhouse.Tag.serverHost $boyhouse.Tag.serverPort $boyhouse.Tag.serverHttpUrl) -eq 'http://192.168.1.94:17788') 'Boyhouse uses the wrong manifest'
    $reopened = New-ServerWindow $boyhouse.Tag
    Check ($reopened.FindName('Destination').SelectedValue -eq 'boyhouse') 'Reopening reset the Boyhouse destination'
    $reopened.FindName('Destination').SelectedValue = 'custom'
    Check ($reopened.FindName('ManifestUrl').Text -eq $manifest.Text -and $reopened.FindName('GamePort').Text -eq '65535') 'Reopening lost the saved custom endpoint'
    $reopened.Close()
    $config = New-ServerWindow $view.Tag -Configure
    Check ($config.FindName('PlayButton').Visibility -eq 'Collapsed' -and $config.FindName('ManifestUrl').Text -eq $manifest.Text) 'Settings-only view failed'
    $config.FindName('GamePort').Text = '17777'
    $config.FindName('ManifestUrl').Text = ''
    $config.FindName('SaveButton').RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Check ($null -ne $config.Tag -and !$config.Tag.play -and $config.Tag.serverHttpUrl -eq '') 'Save did not select automatic settings'
    $cancel = New-ServerWindow $State
    $cancel.FindName('ServerHost').Text = 'discard.invalid'
    $cancel.Close()
    Check ($null -eq $cancel.Tag -and $State.serverHost -ne 'discard.invalid') 'Closing the launcher committed an edit'
}
function Test-LegacyDestinations {
    $lan = '192.168.1.94'
    foreach ($url in '','http://192.168.1.94:17790') {
        $old = [pscustomobject]@{serverHost=$lan;serverPort=17789;serverHttpUrl=$url}
        $window = New-ServerWindow $old
        Check ($window.FindName('Destination').SelectedValue -eq 'boyhouse' -and $window.FindName('GamePort').Text -eq '17787') 'Old wagon preset was not migrated in the launcher'
        $window.Close()
        Update-ProfileDestination $old
        Check ($old.serverDestination -eq 'boyhouse' -and $old.serverPort -eq 17787 -and !$old.serverHttpUrl) 'Old automatic manifest prevented endpoint migration'
    }
    $explicit = [pscustomobject]@{serverHost=$lan;serverPort=17789;serverHttpUrl='https://custom.invalid/Mods'}
    Update-ProfileDestination $explicit
    Check ($explicit.serverDestination -eq 'custom' -and $explicit.serverPort -eq 17789 -and $explicit.serverHttpUrl -ceq 'https://custom.invalid/Mods') 'Migration overwrote a custom manifest'
    $legacyCustom = [pscustomobject]@{serverHost=$lan;serverPort=17789;serverHttpUrl='';customServer=[pscustomobject]@{serverHost=$lan;serverPort=17789;serverHttpUrl=''}}
    Update-ProfileDestination $legacyCustom
    Check ($legacyCustom.serverDestination -eq 'custom' -and $legacyCustom.serverPort -eq 17789) 'Migration overwrote a saved custom port'
}
try {
    Invoke-Setup 'fresh-install' $profile @() $true
    $before = Read-State
    Test-WagonPayload $before
    . (Join-Path $profile 'Profile-Settings.ps1')
    . (Join-Path $profile 'Server-Window.ps1')
    Test-LegacyDestinations
    $firstWindow = New-ServerWindow $before
    Check ($firstWindow.FindName('Destination').SelectedValue -eq 'boyhouse' -and $firstWindow.FindName('GamePort').Text -eq '17787') 'Fresh launcher did not select Boyhouse'
    $firstWindow.Close()
    $oldRuntime = Join-Path $profile $before.runtime
    Check ($before.serverHost -eq '192.168.1.94' -and $before.serverPort -eq 17787 -and $before.profileId -gt 0) 'Expected the persistent endpoint and a player identity'
    $prefsFile = Join-Path $profile 'Player/profiles/Boyhouse/skyrimprefs.ini'
    $freshPrefs = [IO.File]::ReadAllText($prefsFile)
    Check ($freshPrefs -match '(?im)^bFreebiesSeen=1\r?$') 'Fresh multiplayer preferences did not suppress the Creation download offer'
    Check ($freshPrefs -notmatch '(?im)^bUpsellOwned=') 'Setup wrote a Creation entitlement'
    [IO.File]::WriteAllText($prefsFile, "[Display]`r`niSize W=1391`r`n[General]`r`nbExample=7`r`n")
    $playerData = Join-Path $profile 'Player/profiles/Boyhouse/saves'
    $sentinel = Join-Path $playerData 'repair-test.txt'
    [IO.File]::WriteAllText($sentinel, $testId)
    # Repair a saved profile written by the original two-preset launcher.
    $before.PSObject.Properties.Remove('serverDestination')
    Set-ProfileServer $before '192.168.1.94' 17789 ''
    Write-AtomicText (Join-Path $profile 'boyhouse-profile.json') ($before | ConvertTo-Json)
    Invoke-Setup 'legacy-destination-repair' $profile @() $true
    $repairedPrefs = [IO.File]::ReadAllText($prefsFile)
    Check ($repairedPrefs -ceq "[Display]`r`niSize W=1391`r`n[General]`r`nbFreebiesSeen=1`r`nbExample=7`r`n") 'Repair did not preserve existing preferences while adding the missing notice flag'
    $explicitPrefs = $repairedPrefs.Replace('bFreebiesSeen=1','bFreebiesSeen=0')
    [IO.File]::WriteAllText($prefsFile, $explicitPrefs)
    $migrated = Read-State
    Check ($migrated.serverDestination -eq 'boyhouse' -and $migrated.serverPort -eq 17787 -and $migrated.profileId -eq $before.profileId) 'Repair did not migrate the old preset with its original identity'
    $oldRuntime = Join-Path $profile $migrated.runtime
    $migratedSettings = Get-Content -Raw -LiteralPath (Join-Path $oldRuntime 'Game/Data/Platform/Plugins/skymp5-client-settings.txt') | ConvertFrom-Json
    Check ($migratedSettings.'server-port' -eq 17787 -and $migratedSettings.'server-http-url' -eq 'http://192.168.1.94:17788') 'Runtime still targets the old rehearsal endpoint'
    $before = $migrated
    Set-ProfileServer $before 'friend.example.invalid' 17777 ''
    $passwordKey = Get-ServerPasswordKey $before.serverHost $before.serverPort
    Set-SavedServerPassword $before $passwordKey (ConvertTo-SecureString $testId -AsPlainText -Force)
    $before | Add-Member NoteProperty customServer ([pscustomobject]@{serverHost='friend.example.invalid';serverPort=17777;serverHttpUrl=''})
    Write-AtomicText (Join-Path $profile 'boyhouse-profile.json') ($before | ConvertTo-Json)
    Write-ClientSettings (Join-Path $oldRuntime 'Game/Data/Platform/Plugins/skymp5-client-settings.txt') $before
    Invoke-Setup 'repair-install' $profile @() $true
    Check ([IO.File]::ReadAllText($prefsFile) -ceq $explicitPrefs) 'Repair replaced an existing Creation notice preference'
    $after = Read-State
    Check ((Get-SavedServerPassword $after $passwordKey) -ceq $testId) 'Repair discarded the saved server password'
    Check (![IO.File]::Exists((Join-Path $profile ($after.runtime + '/Game/Data/Platform/Distribution/password')))) 'Setup installed a native password before launch'
    Test-WagonPayload $after
    Test-Launcher $profile $after
    Check ($after.customServer.serverHost -eq 'friend.example.invalid' -and $after.customServer.serverPort -eq 17777) 'Repair discarded the custom endpoint'
    Check ($after.profileId -eq $before.profileId -and $after.owner -eq $before.owner) 'Repair changed the player identity'
    Check ([IO.File]::ReadAllText($sentinel) -eq $testId) 'Repair changed player data'
    Check ($after.runtime -ne $before.runtime -and -not [IO.Directory]::Exists($oldRuntime)) 'Repair failed to replace the previous managed runtime'
    $game = Join-Path (Join-Path $profile $after.runtime) 'Game'
    $database = Join-Path $game 'Data/SKSE/Plugins/versionlib-1-7-104-0.bin'
    Check ((Get-FileHash -LiteralPath $database).Hash -eq '8aab3dd251d135b849bd983f86a4a205c920fa3e81f8e30c0e63ccfef9423842') 'Address Library database did not match v13'
    Check ([IO.File]::ReadAllText((Join-Path $game 'Data/Platform/Licenses/Address-Library-NOTICE.txt')).Contains('meh321')) 'Missing Address Library author credit'
    $settings = Get-Content -LiteralPath (Join-Path $game 'Data/Platform/Plugins/skymp5-client-settings.txt') -Raw | ConvertFrom-Json
    Check ($settings.'server-ip' -eq 'friend.example.invalid' -and $settings.gameData.profileId -eq $before.profileId -and $settings.'campaign-projection') 'Incorrect multiplayer configuration'
    Check ($settings.'server-http-url' -eq 'http://friend.example.invalid:17778') 'Incorrect companion manifest address'
    foreach ($name in @('Play Boyhouse.cmd','Boyhouse settings.cmd')) { Check ([IO.File]::Exists((Join-Path $profile $name))) "Missing $name" }
    $manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'vanilla-files.json') -Raw | ConvertFrom-Json
    foreach ($item in $manifest.files) {
        $path = Join-Path $game $item.path
        Check ((Get-Item -LiteralPath $path).Length -eq $item.bytes) "Game copy failed for $($item.path)"
    }
    $foreign = Join-Path $testRoot 'Existing unrelated folder'
    [IO.Directory]::CreateDirectory($foreign) | Out-Null
    [IO.File]::WriteAllText((Join-Path $foreign 'keep.txt'), $testId)
    Invoke-Setup 'foreign-folder' $foreign @() $false
    Check ([IO.File]::ReadAllText((Join-Path $foreign 'keep.txt')) -eq $testId) 'Unrelated directory was changed'
    [ordered]@{ freshInstall = $true; repair = $true; offlineIdentityPreserved = $true; playerDataPreserved = $true;
        unrelatedFolderRefused = $true; launcherControlsVerified = $true; verifiedAddressLibrary = $true; externalAddressArchiveSupplied = [bool]$AddressArchive; originalFilesCopied = $manifest.files.Count;
        installerSha256 = (Get-FileHash -LiteralPath $Installer).Hash; launchedSkyrim = $false } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $evidenceRoot 'result.json') -Encoding UTF8
    Write-Output 'Installer acceptance checks passed.'
} finally {
    $full = (Resolve-Path -LiteralPath $testRoot).ProviderPath
    if ((Split-Path -Parent $full) -eq ([IO.Path]::GetTempPath().TrimEnd('\')) -and
        (Split-Path -Leaf $full) -eq $testId) { Remove-Item -LiteralPath $full -Recurse -Force }
}
