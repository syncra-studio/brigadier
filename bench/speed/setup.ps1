# The administrator's part of speed.mjs, which runs it. Alone it fetches the pinned releases, checks and unpacks them;
# -Start <cmd> runs that file in the signed-in user's own desktop; -After removes what the apps left outside the bench's folder.
param([string]$Start, [switch]$After)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$b = 'C:\brigadier-bench'; $dl = "$b\dl"; $task = 'brigadier-bench'
$apps = @{ brigadier = 'Brigadier App.exe'; orca = 'Orca.exe'; t3 = 'T3 Code (Beta).exe' }

if ($Start) {
  $a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless cmd /c $Start"
  $p = New-ScheduledTaskPrincipal -UserId (whoami) -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $task -Action $a -Principal $p -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Priority 5) -Force | Out-Null
  Start-ScheduledTask -TaskName $task
  exit 0
}
if ($After) {
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Get-NetFirewallRule -Group $task -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  $k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $was = $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $now = (($was -split ';') | Where-Object { $_ -notlike "$b\*" }) -join ';'
  if ($now -ne $was) { $k.SetValue('Path', $now, $k.GetValueKind('Path')); 'Took the bench off the PATH' }
  foreach ($c in 'orca', 't3code', 'brigadier') {
    $o = Get-Item "HKCU:\Software\Classes\$c\shell\open\command" -ErrorAction SilentlyContinue
    if ($o -and $o.GetValue('') -like "`"$b\*") { Remove-Item "HKCU:\Software\Classes\$c" -Recurse; "Took the bench's ${c}: links away" }
  }
  exit 0
}

New-Item -ItemType Directory -Force $dl, "$b\apps", "$b\cli\bin", "$b\tools\wt" | Out-Null
function Get-Pinned($url, $sha) {
  $f = "$dl\$(Split-Path $url -Leaf)"
  if (!(Test-Path $f)) { "Fetching $url" | Out-Host; Invoke-WebRequest $url -OutFile $f -UseBasicParsing }
  if ((Get-FileHash $f -Algorithm SHA256).Hash -ne $sha) { throw "$f is not the pinned file" }
  $f
}
$setup = @{
  brigadier = Get-Pinned 'https://github.com/syncra-studio/brigadier/releases/download/v1.2.0/Brigadier-Setup-1.2.0.exe' 'C4E5F5F7B63BC3D7903343015EF81B3EE16171F0CFCCFF0ECB859060A9E4F612'
  orca = Get-Pinned 'https://github.com/stablyai/orca/releases/download/v1.4.323/orca-windows-setup.exe' 'EB0BCB801D48458F4BE079677072821D0CC90F09254E61C173CEC2A11F188B15'
  t3 = Get-Pinned 'https://github.com/pingdotgg/t3code/releases/download/v0.1.18/T3-Code-0.1.18-x64.exe' 'E1081E9BF16DF07E0DB2B3BD590081A57AF90F6439C8D815442AAF3059EF9397'
}
$zip = Get-Pinned 'https://www.7-zip.org/a/7z2409-x64.msi' 'EC6AF1EA0367D16DDE6639A89A080A524CEBC4D4BEDFE00ED0CAC4B865A918D8'
$wt = Get-Pinned 'https://github.com/microsoft/terminal/releases/download/v1.25.3551.0/Microsoft.WindowsTerminal_1.25.3551.0_x64.zip' '46EC9CE3B2A5AB413BD16136302B8213FD56A2EA7D5F94A9F6A3866FF31EDE52'

$7z = "$dl\7z\Files\7-Zip\7z.exe"
if (!(Test-Path $7z)) { Start-Process msiexec -Wait -ArgumentList "/a `"$zip`" /qn TARGETDIR=`"$dl\7z`"" }
foreach ($k in $apps.Keys) {
  if (!(Test-Path "$b\apps\$k\$($apps[$k])")) {
    & $7z x $setup[$k] "-o$dl\x-$k" -y | Out-Null
    & $7z x (Get-ChildItem "$dl\x-$k" -Recurse -Filter 'app-*.7z' | Select-Object -First 1).FullName "-o$b\apps\$k" -y | Out-Null
  }
  # Without this file an app can't update itself away from its pinned version.
  Remove-Item "$b\apps\$k\resources\app-update.yml" -ErrorAction SilentlyContinue
  # A rule of the bench's own keeps Windows from asking about the network on screen.
  New-NetFirewallRule -DisplayName "brigadier-bench $k" -Group $task -Direction Inbound -Action Block -Program "$b\apps\$k\$($apps[$k])" | Out-Null
}
if (!(Test-Path "$b\tools\wt\terminal-1.25.3551.0\WindowsTerminal.exe")) { tar -xf $wt -C "$b\tools\wt" }
New-Item -ItemType File -Force "$b\tools\wt\terminal-1.25.3551.0\.portable" | Out-Null

$claude = "$b\cli\bin\claude.exe"; $sha = 'C00FD28083C4F6156959EAB0E4FA419BD8D4A66604368FDEC09AAD74E8C653E0'
if (!(Test-Path $claude)) {
  npm.cmd install --silent --prefix "$b\cli" '@anthropic-ai/claude-code@2.1.355'
  Copy-Item "$b\cli\node_modules\@anthropic-ai\claude-code-win32-x64\claude.exe" $claude
}
if ((Get-FileHash $claude -Algorithm SHA256).Hash -ne $sha) { throw 'claude.exe is not the pinned one' }

$f = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
& "$f\csc.exe" /nologo /optimize /platform:x64 "/out:$b\tools\eye.exe" "/r:$f\WPF\UIAutomationClient.dll" "/r:$f\WPF\UIAutomationTypes.dll" "/r:$f\WPF\WindowsBase.dll" "$PSScriptRoot\eye.cs"
exit $LASTEXITCODE
