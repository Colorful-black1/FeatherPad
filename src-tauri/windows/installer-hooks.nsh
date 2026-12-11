!include "${__FILEDIR__}\uninstall-data.nsh"

; The Tauri updater launches the NSIS package with /UPDATE after the app has
; flushed recovery state and is exiting. The stock template's
; CheckIfAppIsRunning handles that pass. A manual install/uninstall asks a
; running editor to exit through WM_CLOSE so the app's normal hot-exit path can
; flush recovery snapshots and the session before files change. Never force
; terminate here: Tao exits immediately on WM_ENDSESSION, which would bypass
; the frontend hot-exit path and could lose the latest unsaved input.
!macro FeatherPadIsRunning executablePath outvar
  !insertmacro RestartManager_StartSession $R0
  ${If} $R0 == ""
    StrCpy ${outvar} -1
  ${Else}
    !insertmacro RestartManager_RegisterFile $R0 "${executablePath}"
    ${If} $0 == 0
      System::Call 'RSTRTMGR::RmGetList(p R0, *i .r1, *i .r2, p 0, *i .r3) i .r0'
      StrCpy ${outvar} $0
    ${Else}
      StrCpy ${outvar} $0
    ${EndIf}
    !insertmacro RestartManager_EndSession $R0
  ${EndIf}
!macroend

; Kept for the updater's /UPDATE uninstall pass, where the app is already
; exiting and the installer must not start a second close handshake.
!macro FeatherPadRequireClosed
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro FeatherPadIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" $R4
    ${If} $R4 != 0
      IfSilent +2 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "轻羽仍在运行或运行状态未确认。请先保存或正常关闭所有轻羽窗口，然后重试；安装/卸载不会强制结束编辑器。"
      SetErrorLevel 2
      Abort
    ${EndIf}
  ${EndIf}
!macroend

; Close only after the file lock is confirmed, and wait for the process to
; release the executable. If hot exit is blocked, let the user handle it and
; retry in the same installer instead of forcing the process to terminate.
!macro FeatherPadLog scope message
  FileOpen $9 "$TEMP\FeatherPad-installer-close.log" a
  ${If} $9 != ""
    FileWrite $9 "[${scope}] ${message}$\r$\n"
    FileClose $9
  ${EndIf}
  ClearErrors
!macroend

; The editor normalizes and focuses its own hot-exit dialog when it receives
; WM_CLOSE. Activating the process window here makes that dialog visible while
; the installer waits instead of hiding it behind the installer window.
!macro FeatherPadActivate scope binaryName
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -Command "$$p = Get-Process -Name ${binaryName} -ErrorAction SilentlyContinue | Where-Object { $$_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($$p) { [void](New-Object -ComObject WScript.Shell).AppActivate($$p.Id) }"'
  Pop $R8
  !insertmacro FeatherPadLog ${scope} "activate result=$R8"
!macroend

!macro FeatherPadCloseRunning scope binaryName waitCount silentWaitCount
  StrCpy $R5 0
  StrCpy $R7 0
  ${IfNot} ${FileExists} "$INSTDIR\${binaryName}.exe"
    Goto featherpad_${scope}_end
  ${EndIf}

  !insertmacro FeatherPadIsRunning "$INSTDIR\${binaryName}.exe" $R4
  ${If} $R4 == 0
    Goto featherpad_${scope}_end
  ${ElseIf} $R4 != 234
    Goto featherpad_${scope}_unknown
  ${EndIf}

  StrCpy $R6 ${waitCount}
  StrCpy $R8 0
  IfSilent 0 +3
    StrCpy $R6 ${silentWaitCount}
    StrCpy $R8 1
  !insertmacro FeatherPadLog ${scope} "start rm=$R4 wait=$R6 silent=$R8"
  DetailPrint "检测到轻羽正在运行，正在请求安全退出..."
  featherpad_${scope}_retry:
    IntOp $R5 $R5 + 1
    !insertmacro FeatherPadIsRunning "$INSTDIR\${binaryName}.exe" $R4
    ${If} $R4 == 0
      !insertmacro FeatherPadLog ${scope} "closed before attempt=$R5"
      Goto featherpad_${scope}_end
    ${ElseIf} $R4 != 234
      Goto featherpad_${scope}_unknown
    ${EndIf}
    !insertmacro FeatherPadLog ${scope} "attempt=$R5 rm=$R4"
    !insertmacro FeatherPadActivate ${scope} "${binaryName}"
    ; Fire and forget: taskkill without /F posts WM_CLOSE to the editor so its
    ; normal hot-exit path can flush recovery snapshots and the session.
    ExecShell "open" "$SYSDIR\taskkill.exe" '/IM "${binaryName}.exe"' SW_HIDE
    StrCpy $R7 0
  featherpad_${scope}_wait:
    Sleep 500
    !insertmacro FeatherPadIsRunning "$INSTDIR\${binaryName}.exe" $R4
    ${If} $R4 == 0
      !insertmacro FeatherPadLog ${scope} "closed after=$R7 attempt=$R5"
      Goto featherpad_${scope}_end
    ${ElseIf} $R4 != 234
      Goto featherpad_${scope}_unknown
    ${EndIf}
    IntOp $R7 $R7 + 1
    ${If} $R7 < $R6
      Goto featherpad_${scope}_wait
    ${EndIf}
    !insertmacro FeatherPadLog ${scope} "timeout rm=$R4 waited=$R7 attempt=$R5"
    IfSilent featherpad_${scope}_failed 0
    !insertmacro FeatherPadActivate ${scope} "${binaryName}"
    !insertmacro FeatherPadIsRunning "$INSTDIR\${binaryName}.exe" $R4
    ${If} $R4 == 0
      !insertmacro FeatherPadLog ${scope} "closed during activation attempt=$R5"
      Goto featherpad_${scope}_end
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "轻羽未能在限定时间内安全退出。安装或卸载程序不会强制结束编辑器。$\r$\n$\r$\n请切换到轻羽窗口处理“安全退出”提示：可以重试、全部另存或返回编辑器继续工作。处理后再点击“重试”。$\r$\n$\r$\n安装器日志：$TEMP\FeatherPad-installer-close.log" IDRETRY featherpad_${scope}_retry
    Goto featherpad_${scope}_failed

  featherpad_${scope}_unknown:
    !insertmacro FeatherPadLog ${scope} "unknown rm=$R4"
    IfSilent featherpad_${scope}_failed 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "无法确认轻羽的运行状态。请关闭轻羽后重试；安装或卸载程序不会强制结束编辑器。"
    Goto featherpad_${scope}_failed

  featherpad_${scope}_failed:
    !insertmacro FeatherPadLog ${scope} "failed rm=$R4 attempts=$R5"
    SetErrorLevel 2
    Abort

  featherpad_${scope}_end:
    !insertmacro FeatherPadLog ${scope} "done rm=$R4 attempts=$R5"
!macroend

; The welcome page runs before the stock "uninstall old version" page. Closing
; the editor there also covers upgrades whose already-installed uninstaller
; still contains the older "refuse while running" guard.
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE FeatherPadWelcomeLeave
Function FeatherPadWelcomeLeave
  ; MAINBINARYNAME is defined by the template after this hook file, so this
  ; early callback uses the fixed desktop binary name directly.
  ${GetOptions} $CMDLINE "/UPDATE" $R0
  ${If} ${Errors}
    !insertmacro FeatherPadCloseRunning welcome featherpad 40 60
    SetErrorLevel 0
    ClearErrors
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro FeatherPadCloseRunning install "${MAINBINARYNAME}" 40 60
  ${EndIf}
!macroend

!macro FeatherPadRemoveManagedKey KEY ICON
  ReadRegStr $0 HKCU "${KEY}" "FeatherPadManaged"
  ReadRegStr $1 HKCU "${KEY}\shell\open\command" ""
  ReadRegStr $2 HKCU "${KEY}\${ICON}" ""
  ${If} $0 == "app.featherpad.desktop"
  ${AndIf} $1 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
  ${AndIf} $2 == "$INSTDIR\${MAINBINARYNAME}.exe"
    DeleteRegKey HKCU "${KEY}"
    StrCpy $R5 1
  ${EndIf}
!macroend

!macro FeatherPadRemoveMenu KEY
  ReadRegStr $0 HKCU "${KEY}" "FeatherPadManaged"
  ReadRegStr $1 HKCU "${KEY}\command" ""
  ReadRegStr $2 HKCU "${KEY}" "Icon"
  ${If} $0 == "app.featherpad.desktop"
  ${AndIf} $1 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\"'
  ${AndIf} $2 == "$INSTDIR\${MAINBINARYNAME}.exe"
    DeleteRegKey HKCU "${KEY}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  IfSilent webview2_done
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ReadRegStr $1 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${If} $0 == ""
  ${AndIf} $1 == ""
    MessageBox MB_OK|MB_ICONINFORMATION "轻羽 FeatherPad 需要 Microsoft Edge WebView2 Evergreen Runtime。$\r$\n$\r$\n程序已经安装，但缺少 Runtime 时不会启动。请连接网络并从 Microsoft 官方页面安装 Runtime，然后重新启动轻羽：$\r$\nhttps://developer.microsoft.com/microsoft-edge/webview2/#download-section$\r$\n$\r$\n安装程序不会自动下载或静默安装 Runtime。"
  ${EndIf}
  webview2_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode == 1
    !insertmacro FeatherPadRequireClosed
  ${Else}
    !insertmacro FeatherPadCloseRunning uninstall "${MAINBINARYNAME}" 40 60
  ${EndIf}
  ${If} $UpdateMode <> 1
    StrCpy $R5 0
    !insertmacro FeatherPadRemoveManagedKey "Software\Classes\Applications\featherpad.exe" "DefaultIcon"
    ; Remove all per-type ProgId subtrees (FeatherPad.Text, FeatherPad.<shape>.<color>).
    StrCpy $R8 0
    featherpad_un_pid_loop:
      ClearErrors
      EnumRegKey $9 HKCU "Software\Classes" $R8
      ${If} $9 == ""
        Goto featherpad_un_pid_done
      ${EndIf}
      StrCpy $R7 $9 10
      ${If} $R7 == "FeatherPad"
        StrCpy $R5 0
        !insertmacro FeatherPadRemoveManagedKey "Software\Classes\${9}" "DefaultIcon"
        ${If} $R5 == 1
          Goto featherpad_un_pid_loop
        ${EndIf}
      ${EndIf}
      IntOp $R8 $R8 + 1
      Goto featherpad_un_pid_loop
    featherpad_un_pid_done:
    ; Clear FeatherPad.* values from every extension's OpenWithProgids.
    StrCpy $R8 0
    featherpad_un_ext_loop:
      ClearErrors
      EnumRegKey $9 HKCU "Software\Classes" $R8
      ${If} $9 == ""
        Goto featherpad_un_ext_done
      ${EndIf}
      ; A class subkey starting with "." is an extension carrier.
      StrCpy $R7 $9 1
      ${If} $R7 == "."
        ; Relinquish the extension default ProgId if it is one of ours.
        ReadRegStr $2 HKCU "Software\Classes\${9}" ""
        StrCpy $R7 $2 9
        ${If} $R7 == "FeatherPa"
          DeleteRegValue HKCU "Software\Classes\${9}" ""
        ${EndIf}
        StrCpy $R6 0
        featherpad_un_val_loop:
          ClearErrors
          EnumRegValue $1 HKCU "Software\Classes\${9}\OpenWithProgids" $R6
          ${If} ${Errors}
          ${OrIf} $1 == ""
            Goto featherpad_un_val_done
          ${EndIf}
          StrCpy $R7 $1 9
          ${If} $R7 == "FeatherPa"
            DeleteRegValue HKCU "Software\Classes\${9}\OpenWithProgids" "$1"
            Goto featherpad_un_val_loop
          ${EndIf}
          IntOp $R6 $R6 + 1
          Goto featherpad_un_val_loop
        featherpad_un_val_done:
      ${EndIf}
      IntOp $R8 $R8 + 1
      Goto featherpad_un_ext_loop
    featherpad_un_ext_done:
    !insertmacro FeatherPadRemoveMenu "Software\Classes\Directory\shell\FeatherPad"
    System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, p 0, p 0)'
    ${If} $DeleteAppDataCheckboxState == 1
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "清除轻羽本地数据会永久删除设置、会话和未保存内容的恢复副本。请先导出需要的内容。是否明确放弃这些恢复内容并清除？" /SD IDNO IDYES featherpad_clear_data
      Goto featherpad_keep_data
      featherpad_clear_data:
      StrCpy $FeatherPadCleanupFailed 0
      SetShellVarContext current
      Push "$LOCALAPPDATA\${BUNDLEID}"
      Call un.FeatherPadRemoveData
      ${If} $FeatherPadCleanupFailed == 1
        MessageBox MB_OK|MB_ICONEXCLAMATION "部分本地数据包含链接、被占用或无权访问，已保留。请核对恢复内容后手动处理。"
      ${EndIf}
      featherpad_keep_data:
    ${EndIf}
  ${EndIf}
  ; Disable the template's unrestricted recursive deletion, including on updates.
  StrCpy $DeleteAppDataCheckboxState 0
!macroend
