; electron-builder includes this file from build/ by default.
; Uninstalling (not updating) removes the phone gateway's firewall rule, if Connections added one, behind Windows'
; own prompt; nobody without the rule is prompted, and a cancel leaves the uninstall finished and the rule named.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::ExecToLog '"$INSTDIR\resources\bin\brigadier.exe" uninstall-cleanup'
    Pop $0
    ; Stops live hosts, their agents and background work, which NSIS's app kill leaves running.
    nsExec::ExecToLog '"$INSTDIR\resources\bin\brigadier.exe" quit'
    Pop $0
    ; Stops the background service, which runs from the data folder's bin, outside $INSTDIR, so the app check
    ; never reaches it; the app is closed by then. As an update does to the old daemon, a forced end [D233].
    ; shortcut: every brigadierd.exe of this user, dev builds too, as with brew's uninstall.
    nsExec::Exec '"$SYSDIR\cmd.exe" /C taskkill /F /IM brigadierd.exe /FI "USERNAME eq %USERNAME%"'
    Pop $0
    nsExec::Exec '"$SYSDIR\netsh.exe" advfirewall firewall show rule name="Brigadier phone gateway"'
    Pop $0
    ${if} $0 == 0
      ExecShellWait "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall delete rule name="Brigadier phone gateway"' SW_HIDE
      nsExec::Exec '"$SYSDIR\netsh.exe" advfirewall firewall show rule name="Brigadier phone gateway"'
      Pop $0
      ${if} $0 == 0
        ; The one-click uninstaller is silent, so the note goes to a file that outlives $INSTDIR.
        FileOpen $1 "$LOCALAPPDATA\Brigadier-uninstall.log" a
        FileSeek $1 0 END
        FileWrite $1 'Windows Firewall still has the rule "Brigadier phone gateway"; remove it in Windows Defender Firewall.$\r$\n'
        FileClose $1
      ${endIf}
    ${endIf}
  ${endIf}
!macroend
