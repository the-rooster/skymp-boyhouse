function Write-AtomicText([string]$Path, [string]$Value) {
    $temp = "$Path.$([Guid]::NewGuid().ToString('N')).tmp"
    $backup = "$temp.bak"
    try {
        [IO.File]::WriteAllText($temp, $Value, (New-Object Text.UTF8Encoding $false))
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temp, $Path, $backup) }
        else { [IO.File]::Move($temp, $Path) }
    } finally {
        [IO.File]::Delete($temp)
        [IO.File]::Delete($backup)
    }
}

function Get-ManifestAddress([string]$Name, [int]$Port, [string]$Custom) {
    if ($Custom) { return $Custom }
    $endpoint = $Name.Trim('[',']')
    if ($endpoint.Contains(':')) { $endpoint = "[$endpoint]" }
    if ($Port -eq 7777) { return ('http://{0}:3000' -f $endpoint) }
    if ($Port -ge 65535) { return '' }
    return ('http://{0}:{1}' -f $endpoint, ($Port + 1))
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
    # Leave the endpoint unset until first launch if the installer was run offline.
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
