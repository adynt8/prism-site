# Pillar for Discord on Windows: Stable, PTB and Canary.
#
# In PowerShell:
#   irm https://getpillar.dev/win.ps1 | iex
#
# To remove it:
#   powershell -ExecutionPolicy Bypass -File "$env:APPDATA\Prism\loader\install.ps1" uninstall
#
# Downloads the desktop loader from one fixed commit of
# github.com/adynt8/prism-loader, checks every file against the fingerprint
# below, and only then runs its install.ps1. Made by tools/make-installers.py.
& {
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.ServicePointManager]::SecurityProtocol
  $commit = "787a154e76fd5277f2d3917cfceb227a61430410"
  $base = "https://raw.githubusercontent.com/adynt8/prism-loader/$commit"
  $files = @(
    "desktop/install.ps1 2623b567f4a6e1f8c1a6a8135943bf9d9c9618e7232b1de49d419909f971b9b2",
    "desktop/main.js 6682b5acbec104fbf6ba2ddb8384e995d479d96b70336921f2444c27919e8460",
    "desktop/preload.js d8da54d54410a5ecbb54327dcb050f674d8e9be9e37da183d42e22fec85593db",
    "desktop/verify.js 3ff2642fec749d09715611061db70b9f3600fe606f11b3bba1d07628a9d987d1",
    "signing-keys.txt 0444e5245d56a82d36ac1e08b61d9f798c95930a409d0a379416b677673abab7"
  )
  $tmp = Join-Path $env:TEMP ("pillar-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path (Join-Path $tmp "desktop") | Out-Null
  try {
    Write-Host "Getting Pillar (loader $($commit.Substring(0, 7)))"
    foreach ($entry in $files) {
      $path, $want = $entry -split " "
      $out = Join-Path $tmp ($path -replace "/", "\")
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$path" -OutFile $out
      $got = (Get-FileHash -Algorithm SHA256 $out).Hash.ToLower()
      if ($got -ne $want) {
        Write-Host "$path didn't match its fingerprint, so nothing was installed."
        return
      }
    }

    # Discord has to be closed while its loader file changes. Close it, and
    # open it again afterwards the way its own shortcut does.
    $builds = @("Discord", "DiscordPTB", "DiscordCanary")
    $reopen = @()
    foreach ($b in $builds) {
      if (Get-Process -Name $b -ErrorAction SilentlyContinue) {
        Write-Host "Closing $b"
        Stop-Process -Name $b -Force
        $reopen += $b
      }
    }
    if ($reopen.Count -gt 0) {
      Start-Sleep -Seconds 2
      $env:PILLAR_REOPENS = "1"
    }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $tmp "desktop\install.ps1") install
    Remove-Item Env:PILLAR_REOPENS -ErrorAction SilentlyContinue
    foreach ($b in $reopen) {
      $update = Join-Path $env:LOCALAPPDATA "$b\Update.exe"
      if (Test-Path $update) {
        Write-Host "Opening $b"
        Start-Process -FilePath $update -ArgumentList "--processStart", "$b.exe"
      }
    }
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
}
