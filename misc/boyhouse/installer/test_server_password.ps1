$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'Profile-Settings.ps1')
. (Join-Path $PSScriptRoot 'Server-Window.ps1')

function Check($Condition, $Message) { if (!$Condition) { throw $Message } }
$state = Get-BoyhouseServer
$key = Get-ServerPasswordKey $state.serverHost $state.serverPort
$secret = 'sample-' + [char]0x00e9 + ' '
Set-SavedServerPassword $state $key (ConvertTo-SecureString $secret -AsPlainText -Force)
$json = $state | ConvertTo-Json
Check (!$json.Contains($secret)) 'The saved profile contains the plaintext password.'
$window = New-ServerWindow ($json | ConvertFrom-Json) -Configure
$box = $window.FindName('ServerPassword')
Check ($box.Password -ceq $secret) 'The launcher did not restore the saved password.'
$window.FindName('Destination').SelectedValue = 'custom'
Check (!$box.Password) 'Custom destination inherited a different server password.'
$window.FindName('ServerHost').Text = $state.serverHost
$window.FindName('GamePort').Text = [string]($state.serverPort + 1)
Check (!$box.Password) 'The password crossed ports.'
$window.FindName('GamePort').Text = [string]$state.serverPort
Check ($box.Password -ceq $secret) 'The same endpoint did not restore its password.'
$window.FindName('ServerHost').Text = 'other.invalid'
Check (!$box.Password) 'The password crossed hostnames.'
$click = [Windows.Controls.Button]::ClickEvent
$box.Password = ([string][char]0x00e9) * 127
$window.FindName('SaveButton').RaiseEvent([Windows.RoutedEventArgs]::new($click))
Check (!$window.Tag -and $window.FindName('ErrorText').Visibility -eq 'Visible') 'Accepted an oversized UTF-8 password.'
$box.Password = $secret
$window.FindName('SaveButton').RaiseEvent([Windows.RoutedEventArgs]::new($click))
Check ($window.Tag.serverHost -eq 'other.invalid') 'Could not save a valid server password.'

$game = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
$dir = Join-Path $game 'Data\Platform\Distribution'
$file = $null
try {
    [void][IO.Directory]::CreateDirectory($dir)
    $file = Write-NativeServerPassword $game $window.Tag.password
    $expected = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($secret))
    Check ([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)) -ceq $expected) 'Incorrect native handshake bytes.'
    $empty = [Security.SecureString]::new()
    Set-SavedServerPassword $state $key $empty
    Check (!(Get-SavedServerPassword $state $key)) 'Could not forget a saved password.'
    [void](Write-NativeServerPassword $game $empty)
    Check ((Get-Item -LiteralPath $file).Length -eq 0) 'Open server received stale credentials.'
} finally {
    if ($file) { [IO.File]::Delete($file) }
    foreach ($folder in $dir,(Split-Path $dir),(Join-Path $game 'Data'),$game) {
        if ([IO.Directory]::Exists($folder)) { [IO.Directory]::Delete($folder) }
    }
}
Write-Host 'Launcher credential isolation, persistence, validation and native password bytes passed.'
