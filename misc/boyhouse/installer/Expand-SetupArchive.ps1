[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Archive,
    [Parameter(Mandatory)][string] $Destination,
    [Parameter(Mandatory)][string] $Component
)
$ErrorActionPreference = 'Stop'
$extractor = Join-Path $PSScriptRoot '7zr.exe'
if (![IO.File]::Exists($extractor)) {
    throw 'The bundled archive extractor is missing. Download the Boyhouse installer again.'
}
[void][IO.Directory]::CreateDirectory($Destination)
# Route native diagnostics to stdout so Windows PowerShell 5.1 preserves them
# even with ErrorActionPreference=Stop. Both calling scripts verify the archive.
$output = @(& $extractor x -y -bd -bb0 -bse1 "-o$Destination" -- $Archive)
$code = $LASTEXITCODE
if ($code -ne 0) {
    $output | ForEach-Object { Write-Host $_ }
    $detail = ($output | Where-Object { $_ -match '^ERROR:' } | Select-Object -First 2) -join ' '
    if (!$detail) { $detail = ($output | Where-Object { $_ } | Select-Object -Last 3) -join ' ' }
    throw "Could not unpack $Component into '$Destination' (7-Zip exit $code). $detail"
}
