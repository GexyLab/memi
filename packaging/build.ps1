# Builds the Windows installer: build\out\Memi-Setup-<version>.exe (+ .sha256).
# Needs Inno Setup 6 (ISCC.exe; preinstalled on GitHub windows runners). Downloads Node.js and
# WinSW once into the cache folder and checks their SHA-256 against packaging\downloads.json.
#   powershell -ExecutionPolicy Bypass -File packaging\build.ps1 [-Iscc <path to ISCC.exe>] [-SkipTests]
#     -StageOnly      stop after build\stage (the install folder's layout); used by scripts\publish.mjs prod
#     -Cache <dir>    download cache (default build\cache)
param(
  [string]$Iscc = '',
  [switch]$SkipTests,
  [switch]$StageOnly,
  [string]$Cache = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Pins = Get-Content (Join-Path $PSScriptRoot 'downloads.json') -Raw | ConvertFrom-Json
$Downloads = @(
  foreach ($p in $Pins.node, $Pins.nodeLicense, $Pins.winsw) { @{ Name = $p.file; Url = $p.url; Sha256 = $p.sha256 } }
)

$Root  = Split-Path -Parent $PSScriptRoot
$Build = Join-Path $Root 'build'
if (-not $Cache) { $Cache = Join-Path $Build 'cache' }
$Stage = Join-Path $Build 'stage'
$Out   = Join-Path $Build 'out'
$Version = (Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).version
Write-Host "Memi $Version - building installer"

New-Item -ItemType Directory -Force $Cache, $Out | Out-Null
if (Test-Path $Stage) { Remove-Item -Recurse -Force $Stage }

foreach ($d in $Downloads) {
  $file = Join-Path $Cache $d.Name
  if (-not (Test-Path $file)) {
    Write-Host "download $($d.Url)"
    Invoke-WebRequest -Uri $d.Url -OutFile "$file.part" -UseBasicParsing
    Move-Item -Force "$file.part" $file
  }
  if ($d.Sha256) {
    $h = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
    if ($h -ne $d.Sha256) { Remove-Item -Force $file; throw "SHA-256 mismatch for $($d.Name): got $h, expected $($d.Sha256)" }
  }
}

# Layout of the installed folder ({app} = C:\Program Files\Memi)
New-Item -ItemType Directory -Force "$Stage\node", "$Stage\app" | Out-Null
Copy-Item "$Cache\node.exe" "$Stage\node\node.exe"
Copy-Item "$Cache\node-LICENSE.txt" "$Stage\node\LICENSE.txt"
Copy-Item "$Cache\WinSW.NET461.exe" "$Stage\memi-service.exe"
Copy-Item "$PSScriptRoot\memi-service.xml" "$Stage\memi-service.xml"
Copy-Item "$PSScriptRoot\amem.cmd" "$Stage\amem.cmd"
Copy-Item "$PSScriptRoot\THIRD-PARTY-NOTICES.md" "$Stage\THIRD-PARTY-NOTICES.md"
foreach ($p in 'bin', 'src') { Copy-Item -Recurse "$Root\$p" "$Stage\app\$p" }
foreach ($p in 'package.json', 'LICENSE', 'README.md', 'README.it.md', 'CHANGELOG.md') { Copy-Item "$Root\$p" "$Stage\app\$p" }
Copy-Item "$Root\LICENSE" "$Stage\LICENSE.txt"

# Status icon and Memi window (packaging\tray): .NET Framework C# compiler, present on every Windows 10/11.
# UTF-8 sources (the window speaks English, Italian, Chinese and Russian): /codepage:65001.
# Compiled twice: the first build draws the icon file, the second embeds it in the exe.
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw ".NET Framework C# compiler not found: $csc" }
$cscArgs = @('/nologo', '/target:winexe', '/optimize+', '/codepage:65001', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
  '/r:System.ServiceProcess.dll', '/r:System.Web.Extensions.dll', "/win32manifest:$PSScriptRoot\tray\memi-tray.manifest", "/out:$Stage\memi-tray.exe")
$sources = "$PSScriptRoot\tray\*.cs"
& $csc @cscArgs $sources
if ($LASTEXITCODE) { throw 'tray compile failed' }
$p = Start-Process "$Stage\memi-tray.exe" -ArgumentList '--write-icon', "`"$Stage\memi.ico`"" -Wait -PassThru
if ($p.ExitCode -or -not (Test-Path "$Stage\memi.ico")) { throw 'icon generation failed' }
& $csc @cscArgs "/win32icon:$Stage\memi.ico" $sources
if ($LASTEXITCODE) { throw 'tray compile (with icon) failed' }

$node = "$Stage\node\node.exe"
& $node --no-warnings "$PSScriptRoot\make-default-config.mjs" "$Stage\config.default.json"
if ($LASTEXITCODE) { throw 'default config generation failed' }

if ($StageOnly) { Write-Host "staged $Stage"; exit 0 }

# Official modules (modules\<id>, without their tests) for the installer. Not in the -StageOnly layout: «pubblica prod»
# publishes them separately, under modules/ of the production branch.
if (Test-Path "$Root\modules") {
  foreach ($m in Get-ChildItem "$Root\modules" -Directory) {
    if (-not (Test-Path "$($m.FullName)\module.json")) { continue }
    Copy-Item -Recurse $m.FullName "$Stage\modules\$($m.Name)"
    if (Test-Path "$Stage\modules\$($m.Name)\test") { Remove-Item -Recurse -Force "$Stage\modules\$($m.Name)\test" }
  }
}

if (-not $SkipTests) {
  Write-Host "tests with the bundled Node.js $(& $node --version)"
  Push-Location $Root
  try { & $node --no-warnings --test 'test/*.test.js'; if ($LASTEXITCODE) { throw 'tests failed' } } finally { Pop-Location }
}

if (-not $Iscc) {
  $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
  $Iscc = if ($cmd) { $cmd.Source } else {
    @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") |
      Where-Object { Test-Path $_ } | Select-Object -First 1
  }
}
if (-not $Iscc) { throw 'Inno Setup 6 (ISCC.exe) not found: install it or pass -Iscc <path>' }

& $Iscc /Qp "/DAppVersion=$Version" "/DStageDir=$Stage" "/O$Out" "$PSScriptRoot\memi.iss"
if ($LASTEXITCODE) { throw "ISCC failed ($LASTEXITCODE)" }

$setup = Join-Path $Out "Memi-Setup-$Version.exe"
$hash = (Get-FileHash -Algorithm SHA256 $setup).Hash.ToLower()
"$hash  Memi-Setup-$Version.exe" | Set-Content -Encoding ascii "$setup.sha256"
Write-Host "built $setup ($([math]::Round((Get-Item $setup).Length / 1MB, 1)) MB) sha256 $hash"
