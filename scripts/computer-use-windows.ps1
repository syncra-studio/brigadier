# Pack before building the installer, or check the manifest in the app that will ship.
param(
    [Parameter(Mandatory)][ValidateSet('Pack', 'Verify')][string]$Mode,
    [Parameter(Mandatory)][string]$Bin,
    [string]$Signed
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$app = 'Brigadier Computer Use'
$stage = "target/pkg/x64/$app"
$executables = 'brigadier-computer.exe', 'cua-driver.exe'
$files = $executables + @('LICENSE', 'THIRD_PARTY_LICENSES.txt')
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$name = "Brigadier-Computer-Use-$version-x64-win.zip"
$zip = Join-Path $PWD "out/$name"
$manifest = Join-Path (Resolve-Path -LiteralPath $Bin) 'computer-use.json'
$base = if ($env:COMPUTER_USE_URL) { $env:COMPUTER_USE_URL.TrimEnd('/') }
        else { "https://github.com/syncra-studio/brigadier/releases/download/v$version" }

if ($Mode -eq 'Pack') {
    # Use the signed copies before computing either the archive hash or the file pins.
    if ($Signed) {
        foreach ($exe in $executables) {
            $signedFile = Join-Path $Signed $exe
            $original = Join-Path $stage $exe
            if ((Get-FileHash -LiteralPath $signedFile).Hash -eq (Get-FileHash -LiteralPath $original).Hash) {
                throw "SignPath returned unchanged bytes for $exe"
            }
            Copy-Item -LiteralPath $signedFile -Destination $original
        }
    }
    foreach ($exe in $executables) {
        $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $stage $exe)
        Write-Host "$exe $($signature.Status) $($signature.SignerCertificate.Subject)"
        if (($Signed -or $exe -eq 'cua-driver.exe') -and $signature.Status -ne 'Valid') {
            throw "Invalid Authenticode signature for ${exe}: $($signature.StatusMessage)"
        }
    }
    New-Item -ItemType Directory -Force out | Out-Null
    Compress-Archive -LiteralPath $stage -DestinationPath $zip -Force
}

$pins = [ordered]@{}
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
    # Compress-Archive can use Windows separators. The runtime consumes relative paths.
    $entries = @($archive.Entries | Where-Object Name)
    if (Compare-Object ($entries.FullName -replace '\\', '/') ($files | ForEach-Object { "$app/$_" }) -CaseSensitive) {
        throw "Unexpected contents in $name"
    }
    foreach ($entry in $entries) {
        $stream = $entry.Open()
        try { $pins[$entry.Name] = (Get-FileHash -InputStream $stream).Hash.ToLowerInvariant() }
        finally { $stream.Dispose() }
    }
} finally {
    $archive.Dispose()
}
$pin = [ordered]@{
    url = "$base/$name"
    sha256 = (Get-FileHash -LiteralPath $zip).Hash.ToLowerInvariant()
    size = (Get-Item -LiteralPath $zip).Length
    files = $pins
}
if ($Mode -eq 'Pack') {
    [IO.File]::WriteAllText($manifest, ($pin | ConvertTo-Json -Compress) + "`n")
} else {
    $actual = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    if ($actual.url -cne $pin.url -or $actual.sha256 -cne $pin.sha256 -or $actual.size -ne $pin.size -or
        @($actual.files.PSObject.Properties).Count -ne $files.Count -or
        @($files | Where-Object { $actual.files.$_ -cne $pins[$_] }).Count) {
        throw "$manifest does not pin $name"
    }
    $payload = Get-ChildItem -LiteralPath (Join-Path $Bin '../..') -Force -Recurse |
        Where-Object { $_.Name -match '^(brigadier-computer\.exe|cua[-_].*|Brigadier[ -]Computer[ -]Use.*)$' }
    if ($payload) { throw "Computer use payload in the installer input: $($payload.FullName)" }
    Write-Host "$name $($pin.size) bytes $($pin.sha256), $($pins.Count) file hashes verified"
}
