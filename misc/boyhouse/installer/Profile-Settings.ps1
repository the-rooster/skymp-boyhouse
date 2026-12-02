function Test-OfficialSkseLoader([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return $false }
    $releaseHash = 'cde6ae26e7340a59c72fc113e7e5534087db5a86b7cb833876d2d1d84a39dd59'
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path -ErrorAction Stop).Hash -eq $releaseHash
}

function Write-AtomicText([string]$Path, [string]$Value, [Text.Encoding]$Encoding = [Text.UTF8Encoding]::new($false)) {
    $temp = "$Path.$([Guid]::NewGuid().ToString('N')).tmp"
    $backup = "$temp.bak"
    try {
        [IO.File]::WriteAllText($temp, $Value, $Encoding)
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temp, $Path, $backup) }
        else { [IO.File]::Move($temp, $Path) }
    } finally {
        [IO.File]::Delete($temp)
        [IO.File]::Delete($backup)
    }
}

function Get-ServerPasswordKey([string]$Name, [string]$Port) {
    $number = 0
    if (!$Name.Trim() -or ![int]::TryParse($Port, [ref]$number) -or $number -lt 1 -or $number -gt 65535) { return '' }
    return ('{0}|{1}' -f $Name.Trim().Trim('[',']').ToLowerInvariant(), $number)
}

function Get-SavedServerPassword($State, [string]$Key) {
    if (!$Key -or !$State.PSObject.Properties['serverPasswords'] -or !$State.serverPasswords) { return '' }
    $entry = $State.serverPasswords.PSObject.Properties[$Key]
    if (!$entry) { return '' }
    try {
        $secure = ConvertTo-SecureString $entry.Value -ErrorAction Stop
        return [Net.NetworkCredential]::new('', $secure).Password
    } catch { return '' } # A transferred profile needs this Windows user's credentials.
}

function Set-SavedServerPassword($State, [string]$Key, [Security.SecureString]$Password) {
    if (!$Key) { throw 'Select a server before saving its password.' }
    if (!$State.PSObject.Properties['serverPasswords'] -or !$State.serverPasswords) {
        $State | Add-Member -Force NoteProperty serverPasswords ([pscustomobject]@{})
    }
    if ($Password.Length) {
        $ciphertext = ConvertFrom-SecureString $Password -ErrorAction Stop
        $State.serverPasswords | Add-Member -Force NoteProperty $Key $ciphertext
    } else { $State.serverPasswords.PSObject.Properties.Remove($Key) }
}

function Write-NativeServerPassword([string]$Game, [Security.SecureString]$Password) {
    $path = Join-Path $Game 'Data\Platform\Distribution\password'
    $plain = [Net.NetworkCredential]::new('', $Password).Password
    Write-AtomicText $path $plain
    return $path
}

function Get-ManifestAddress([string]$Name, [int]$Port, [string]$Custom) {
    if ($Custom) { return $Custom }
    $endpoint = $Name.Trim('[',']')
    if ($endpoint.Contains(':')) { $endpoint = "[$endpoint]" }
    if ($Port -eq 7777) { return ('http://{0}:3000' -f $endpoint) }
    if ($Port -ge 65535) { return '' }
    return ('http://{0}:{1}' -f $endpoint, ($Port + 1))
}

function Import-ProfileDisplay([string]$PrefsPath, [string]$SteamPrefsPath) {
    if (![IO.File]::Exists($SteamPrefsPath)) { return }
    $sectionPattern = '(?ims)^[ \t]*\[Display\][ \t]*(?=\r?$).*?(?=^[ \t]*\[|\z)'
    try {
        $source = [regex]::Match([IO.File]::ReadAllText($SteamPrefsPath), $sectionPattern).Value
    } catch [IO.IOException] { return } catch [UnauthorizedAccessException] { return }

    # Inherit the mode and size as one set. Incomplete Steam settings leave
    # the known-good game template in place.
    $values = @{}
    foreach ($name in 'bFull Screen','bBorderless','iSize W','iSize H') {
        $number = if ($name.StartsWith('b')) { '[01]' } else { '[1-9][0-9]{0,4}' }
        $match = [regex]::Match($source, "(?im)^[ \t]*$name[ \t]*=[ \t]*($number)[ \t]*(?=\r?$)")
        if (!$match.Success) { return }
        $values[$name] = $match.Groups[1].Value
    }

    $reader = [IO.StreamReader]::new($PrefsPath, [Text.Encoding]::GetEncoding(28591), $true)
    try {
        $text = $reader.ReadToEnd()
        $encoding = $reader.CurrentEncoding
    } finally { $reader.Dispose() }
    $section = [regex]::Match($text, $sectionPattern)
    if (!$section.Success) { return }
    $changed = $section.Value
    foreach ($name in $values.Keys) {
        $changed = [regex]::Replace($changed, "(?im)^([ \t]*$name[ \t]*=[ \t]*)[0-9]+", '${1}' + $values[$name])
    }
    if ($changed -cne $section.Value) {
        Write-AtomicText $PrefsPath ($text.Remove($section.Index,$section.Length).Insert($section.Index,$changed)) $encoding
    }
}

function Initialize-ProfileCreationNotice([string]$PrefsPath) {
    # On a fresh game the Anniversary offer can start downloading Creations
    # while the lobby is loading Skyrim. Mark that notice seen in this profile.
    # Without a BOM, use a reversible byte mapping. Both the setting and its
    # section name are ASCII, including in legacy ANSI and UTF-8 preferences.
    $reader = [IO.StreamReader]::new($PrefsPath, [Text.Encoding]::GetEncoding(28591), $true)
    try {
        $text = $reader.ReadToEnd()
        $encoding = $reader.CurrentEncoding
    } finally { $reader.Dispose() }
    $section = [regex]::Match($text, '(?ims)^[ \t]*\[General\][ \t]*(?=\r?$).*?(?=^[ \t]*\[|\z)')
    if ($section.Success -and $section.Value -match '(?im)^[ \t]*bFreebiesSeen[ \t]*=') { return }
    $newline = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
    if ($section.Success) {
        $offset = $text.IndexOf(']', $section.Index) + 1
        $text = $text.Insert($offset, $newline + 'bFreebiesSeen=1')
    } else {
        $text += $newline + '[General]' + $newline + 'bFreebiesSeen=1' + $newline
    }
    Write-AtomicText $PrefsPath $text $encoding
}

function Set-ProfileServer($State, [string]$Name, [int]$Port, [string]$HttpUrl) {
    $Name = $Name.Trim().Trim('[',']')
    if ($Name -and [Uri]::CheckHostName($Name) -eq [UriHostNameType]::Unknown) {
        throw 'Enter a valid hostname or IP address without a port.'
    }
    if ($Port -lt 1 -or $Port -gt 65535) { throw 'The UDP port must be between 1 and 65535.' }
    if ($Name -and $Port -eq 65535 -and !$HttpUrl) { throw 'Specify an HTTP manifest URL for UDP port 65535.' }
    if ($HttpUrl) {
        $uri = [Uri]$HttpUrl
        if (!$uri.IsAbsoluteUri -or $uri.Scheme -notin 'http','https' -or !$uri.Host -or $uri.UserInfo -or $uri.Fragment -or $uri.Query) {
            throw 'Enter an absolute HTTP or HTTPS server manifest base URL.'
        }
    }
    $State.serverHost = $Name
    $State.serverPort = $Port
    $State.serverHttpUrl = $HttpUrl.TrimEnd('/')
}

function Get-BoyhouseServer {
    [pscustomobject]@{serverHost='192.168.1.94'; serverPort=17787; serverHttpUrl=''}
}

function Get-ProfileDestination($State) {
    if ($State.PSObject.Properties['serverDestination'] -and $State.serverDestination -eq 'custom') { return 'custom' }
    if (!$State.serverHost) { return 'boyhouse' }
    $server = Get-BoyhouseServer
    if ($State.serverHost -ne $server.serverHost -or $State.serverPort -notin $server.serverPort,17789) { return 'custom' }
    $url = [string]$State.serverHttpUrl
    if ($url -and $url.TrimEnd('/') -cne (Get-ManifestAddress $State.serverHost $State.serverPort '')) { return 'custom' }
    # The old launcher kept a separate copy of endpoints entered under Custom server.
    if (!$State.PSObject.Properties['serverDestination'] -and $State.PSObject.Properties['customServer'] -and $State.customServer) {
        $custom = $State.customServer
        if ($custom.serverHost -eq $State.serverHost -and $custom.serverPort -eq $State.serverPort -and $custom.serverHttpUrl -ceq $url) { return 'custom' }
    }
    return 'boyhouse'
}

function Update-ProfileDestination($State) {
    $destination = Get-ProfileDestination $State
    if ($destination -eq 'boyhouse') {
        $server = Get-BoyhouseServer
        Set-ProfileServer $State $server.serverHost $server.serverPort $server.serverHttpUrl
    }
    $State | Add-Member -Force NoteProperty serverDestination $destination
}

function Confirm-ProfileManifest($State) {
    $base = Get-ManifestAddress $State.serverHost $State.serverPort $State.serverHttpUrl
    $url = $base.TrimEnd('/') + '/manifest.json'
    try {
        $manifest = Invoke-RestMethod -Uri $url -TimeoutSec 5 -UseBasicParsing -ErrorAction Stop
    } catch {
        throw "Could not read the multiplayer manifest at $url. Check the server address and the host's HTTP port. Skyrim has not started."
    }
    if ($manifest.mods -isnot [array]) {
        throw "The response from $url is missing the server's mod list. Check the manifest base URL in Boyhouse settings."
    }
}

function Write-ClientSettings([string]$Path, $State) {
    $settings = [ordered]@{
        'server-ip' = $State.serverHost
        'server-port' = [int]$State.serverPort
        'server-info-ignore' = $true
        'campaign-projection' = $true
        'campaign-helgen-wagon-seats' = $true
        'campaign-scene-body-facing' = $true
        'gameData' = @{ profileId = [int]$State.profileId }
    }
    if ($State.serverHost) {
        $settings['server-http-url'] = Get-ManifestAddress $State.serverHost $State.serverPort $State.serverHttpUrl
    }
    Write-AtomicText $Path ($settings | ConvertTo-Json)
}
