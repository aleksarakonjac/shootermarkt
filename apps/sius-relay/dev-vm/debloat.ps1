# Debloat + smallest-disk tuning for the SIUS test VM (Tiny11 ARM in Parallels). Run as admin/SYSTEM.
# Safe to run again. Keeps only what SiusRank / SIUSRankSimulator / SiusData need: .NET, networking,
# Windows Firewall (port rules 4000/4100/1883), print spooler (PDF lists), Parallels Tools, EdgeWebView.
# Host side (defrag, TRIM, Parallels compact): slim-vm.sh.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$before = (Get-PSDrive C).Used
function Off($name) { Stop-Service $name -Force; Set-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$name" -Name Start -Value 4 -Type DWord }
function Pol($path, $name, $value) { New-Item $path -Force | Out-Null; Set-ItemProperty $path $name $value -Type DWord }
function Wipe($path) { Get-ChildItem -LiteralPath $path -Force | Remove-Item -Recurse -Force }

# ── Windows Update: off for good (it filled the Mac's disk with a 28 GB feature upgrade) ──
'wuauserv','UsoSvc','WaaSMedicSvc','BITS','DoSvc','uhssvc' | % { Off $_ }
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' NoAutoUpdate 1
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate' DisableWindowsUpdateAccess 1
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate' ExcludeWUDriversInQualityUpdate 1
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate' DisableOSUpgrade 1
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\WindowsStore' AutoDownload 2
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate' UpdateDefault 0

# ── Services nobody needs on a results laptop VM ──
'DiagTrack','dmwappushservice','SysMain','WSearch','MapsBroker','lfsvc','RetailDemo','XblAuthManager','XblGameSave',
'XboxNetApiSvc','XboxGipSvc','WerSvc','wercplsupport','Fax','wisvc','PcaSvc','DPS','WdiServiceHost','WdiSystemHost',
'diagsvc','edgeupdate','edgeupdatem','MicrosoftEdgeElevationService','InstallService','PushToInstall','WpnService',
'OneSyncSvc','CDPSvc','TrkWks','RemoteRegistry','SEMgrSvc','PhoneSvc','TapiSrv','WalletService','icssvc','SharedAccess',
'WbioSrvc','FrameServer','stisvc' | % { Off $_ }   # defragsvc/StorSvc stay: TRIM needs them
Get-ChildItem HKLM:\SYSTEM\CurrentControlSet\Services |
  ? { $_.PSChildName -match '^(OneSyncSvc|CDPUserSvc|WpnUserService|PimIndexMaintenanceSvc|UnistoreSvc|UserDataSvc|MessagingService)(_\w+)?$' } |
  % { Set-ItemProperty $_.PSPath -Name Start -Value 4 -Type DWord }

# ── Telemetry, consumer features, Cortana ──
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DataCollection' AllowTelemetry 0
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent' DisableWindowsConsumerFeatures 1
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Windows Search' AllowCortana 0

# ── Scheduled tasks ──
'\Microsoft\Windows\WindowsUpdate\','\Microsoft\Windows\UpdateOrchestrator\','\Microsoft\Windows\WaaSMedic\',
'\Microsoft\Windows\Application Experience\','\Microsoft\Windows\Customer Experience Improvement Program\',
'\Microsoft\Windows\Feedback\Siuf\','\Microsoft\Windows\DiskDiagnostic\','\Microsoft\Windows\Windows Error Reporting\',
'\Microsoft\Windows\Maps\','\Microsoft\Windows\CloudExperienceHost\','\Microsoft\Windows\InstallService\',
'\Microsoft\Windows\Flighting\','\Microsoft\Windows\Maintenance\','\Microsoft\Windows\Windows Defender\',
'\Microsoft\Windows\Servicing\' | % { Get-ScheduledTask -TaskPath $_ | Disable-ScheduledTask | Out-Null }
Get-ScheduledTask | ? TaskName -match 'EdgeUpdate|OneDrive' | Disable-ScheduledTask | Out-Null

# ── Defender: real-time off (only works with Tamper Protection off in Windows Security), SIUS excluded anyway ──
Set-MpPreference -DisableRealtimeMonitoring $true -DisableBehaviorMonitoring $true -DisableIOAVProtection $true -MAPSReporting 0 -SubmitSamplesConsent 2
Add-MpPreference -ExclusionPath 'C:\SIUS','C:\ProgramData\SIUS AG'
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender' DisableAntiSpyware 1
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender\Real-Time Protection' DisableRealtimeMonitoring 1

# ── Apps and optional Windows parts ──
$keepApps = 'VCLibs|NET\.Native|UI\.Xaml|WindowsAppRuntime|ShellExperience|StartMenu|Parallels|DesktopAppInstaller|SecHealthUI|Notepad|WindowsTerminal|immersivecontrolpanel'
Get-AppxPackage -AllUsers | ? { -not $_.IsFramework -and $_.NonRemovable -ne $true -and $_.Name -notmatch $keepApps } | % { Remove-AppxPackage -Package $_.PackageFullName -AllUsers }
Get-AppxProvisionedPackage -Online | ? { $_.DisplayName -notmatch $keepApps } | Remove-AppxProvisionedPackage -Online | Out-Null
$dropCaps = 'Media\.WindowsMediaPlayer|Microsoft\.Windows\.WordPad|Hello\.Face|MathRecognizer|Language\.(Handwriting|OCR|Speech|TextToSpeech)|StepsRecorder|QuickAssist|Browser\.InternetExplorer|Print\.Fax\.Scan|Microsoft\.Windows\.MSPaint|App\.Support\.QuickAssist|OneSync|Wallpapers'
Get-WindowsCapability -Online | ? { $_.State -eq 'Installed' -and $_.Name -match $dropCaps } | % { Remove-WindowsCapability -Online -Name $_.Name | Out-Null }
foreach ($f in 'WindowsMediaPlayer','MediaPlayback','WorkFolders-Client','Printing-XPSServices-Features','Recall','SearchEngine-Client-Package','MicrosoftWindowsPowerShellV2Root') {
  Disable-WindowsOptionalFeature -Online -FeatureName $f -NoRestart | Out-Null
}
# Edge (Win32) — EdgeWebView stays (Windows dialogs use it)
Get-Process msedge, MicrosoftEdgeUpdate | Stop-Process -Force
foreach ($d in 'Edge','EdgeCore','EdgeUpdate') { $p = "${env:ProgramFiles(x86)}\Microsoft\$d"; if (Test-Path $p) { Remove-Item $p -Recurse -Force } }

# ── Smallest footprint on the Mac's SSD ──
powercfg /h off                                                     # no hiberfil.sys
$cs = Get-CimInstance Win32_ComputerSystem                          # RAM is plenty: no pagefile / swapfile
Set-CimInstance -InputObject $cs -Property @{ AutomaticManagedPagefile = $false }
Get-CimInstance Win32_PageFileSetting | Remove-CimInstance
Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management' SwapfileControl 0 -Type DWord
Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl' CrashDumpEnabled 0 -Type DWord  # no MEMORY.DMP
Disable-ComputerRestore -Drive 'C:\'                                 # no restore points / shadow copies
vssadmin delete shadows /all /quiet | Out-Null
DISM /Online /Set-ReservedStorageState /State:Disabled /Quiet | Out-Null   # ~7 GB reserved for updates
'Application','System','Security','Setup' | % { Limit-EventLog -LogName $_ -MaximumSize 1MB -OverflowAction OverwriteAsNeeded }
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Windows Error Reporting' Disabled 1
Pol 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeliveryOptimization' DODownloadMode 0
fsutil behavior set disablelastaccess 1 | Out-Null                    # fewer writes

# ── Caches and leftovers ──
Wipe 'C:\Windows\SoftwareDistribution\Download'
Wipe 'C:\Windows\Temp'; Wipe 'C:\Windows\SystemTemp'; Wipe $env:TEMP
Get-ChildItem 'C:\Users\*\AppData\Local\Temp' -Directory | % { Wipe $_.FullName }
Wipe 'C:\ProgramData\Microsoft\Windows\WER'; Wipe 'C:\Windows\Logs\CBS'; Wipe 'C:\Windows\Logs\DISM'
Wipe 'C:\Windows\Prefetch'; Wipe 'C:\Windows\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization'
foreach ($p in 'C:\$WINDOWS.~BT','C:\$WINDOWS.~WS','C:\$WinREAgent','C:\Windows.old','C:\$GetCurrent') {
  if (Test-Path -LiteralPath $p) {   # update staging folders keep ACLs that block normal deletes; backup mode skips them
    $empty = New-Item "$env:SystemDrive\_empty" -ItemType Directory -Force
    robocopy $empty.FullName $p /MIR /B /R:0 /W:0 /NFL /NDL /NJH /NJS /NP | Out-Null
    Remove-Item -LiteralPath $p -Recurse -Force; Remove-Item $empty -Force
  }
}
Clear-RecycleBin -Force

# ── Component store + compressed OS ──
DISM /Online /Cleanup-Image /StartComponentCleanup /ResetBase /Quiet | Out-Null
compact /compactos:always | Out-Null

$after = (Get-PSDrive C).Used
'C: used {0:N1} GB -> {1:N1} GB' -f ($before / 1GB), ($after / 1GB)
'Defender real-time: {0} (if True: Windows Security > Virus & threat protection > Tamper Protection off, rerun)' -f (Get-MpComputerStatus).RealTimeProtectionEnabled
'Restart needed for the pagefile change.'
