!ifndef BUILD_UNINSTALLER
Var XuanNianBackupTicket
Var XuanNianBackupStatus

!macro PrepareXuanNianUpgrade
  InitPluginsDir
  File /oname=$PLUGINSDIR\XuanNianUpgrade.exe "${PROJECT_DIR}\src\native\XuanNianUpgrade.exe"
  StrCpy $XuanNianBackupTicket "$PLUGINSDIR\xuannian-upgrade.ticket"
  DetailPrint "正在校验并备份收藏、剪贴板历史及附件…"
  xn_prepare:
    ClearErrors
    StrCpy $XuanNianBackupStatus "1"
    ExecWait '"$PLUGINSDIR\XuanNianUpgrade.exe" prepare "$XuanNianBackupTicket" "${VERSION}" "$INSTDIR"' $XuanNianBackupStatus
    IfErrors xn_backup_failed
    StrCmp $XuanNianBackupStatus "0" xn_backup_ready
    StrCmp $XuanNianBackupStatus "10" 0 xn_backup_failed
    MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "请先保存编辑内容，在右下角托盘中退出玄念，然后重试。安装程序不会强制结束玄念。" /SD IDCANCEL IDRETRY xn_prepare
    SetErrorLevel 10
    Abort
  xn_backup_failed:
    MessageBox MB_OK|MB_ICONSTOP "收藏或剪贴板备份未通过校验，已停止安装。请检查存储目录、文件访问权限和可用空间。" /SD IDOK
    SetErrorLevel 11
    Abort
  xn_backup_ready:
!macroend

; Run after the install directory has been chosen, before the old uninstaller.
; The stock check can terminate the process with writes still outstanding.
!macro customCheckAppRunning
  !insertmacro PrepareXuanNianUpgrade
!macroend

!macro customInit
  ; Electron-builder skips CHECK_APP_RUNNING for the inner UAC process.
  ${If} ${UAC_IsInnerInstance}
    !insertmacro PrepareXuanNianUpgrade
  ${EndIf}
!macroend

!macro customInstall
  DetailPrint "正在核对升级前后的收藏、剪贴板历史及附件…"
  ClearErrors
  StrCpy $XuanNianBackupStatus "1"
  ExecWait '"$PLUGINSDIR\XuanNianUpgrade.exe" verify "$XuanNianBackupTicket" "${VERSION}" "$INSTDIR"' $XuanNianBackupStatus
  IfErrors xn_verify_failed
  StrCmp $XuanNianBackupStatus "0" xn_verify_ready
  xn_verify_failed:
    ReadEnvStr $0 "XUANNIAN_UPGRADE_BACKUP_DRIVE"
    StrCmp $0 "" 0 +3
    StrCpy $0 "$LOCALAPPDATA\XuanNian\UpgradeBackups"
    Goto +2
    StrCpy $0 "$0\XuanNian-LocalBackups-当前用户标识"
    MessageBox MB_OK|MB_ICONSTOP "升级后资料核对失败。现有文件和备份均已保留。请先检查本机备份目录 $0，暂勿继续编辑。" /SD IDOK
    SetErrorLevel 12
    Abort
  xn_verify_ready:

  Delete "$DESKTOP\玄念6.0.lnk"
  Delete "$DESKTOP\玄念6.0.1.lnk"
  Delete "$DESKTOP\玄念6.0.2.lnk"
  Delete "$DESKTOP\XuanNian 6.0.lnk"
  Delete "$DESKTOP\XuanNian 6.0.1.lnk"
  Delete "$DESKTOP\XuanNian 6.0.2.lnk"
  Delete "$SMPROGRAMS\玄念6.0.lnk"
  Delete "$SMPROGRAMS\玄念6.0.1.lnk"
  Delete "$SMPROGRAMS\玄念6.0.2.lnk"
  Delete "$SMPROGRAMS\XuanNian 6.0.lnk"
  Delete "$SMPROGRAMS\XuanNian 6.0.1.lnk"
  Delete "$SMPROGRAMS\XuanNian 6.0.2.lnk"
  RMDir "$SMPROGRAMS\玄念6.0"
  RMDir "$SMPROGRAMS\玄念6.0.1"
  RMDir "$SMPROGRAMS\玄念6.0.2"
!macroend
!endif

!macro customUnInstall
  DetailPrint "玄念卸载默认保留收藏文档、提示词、便签、灵感和附件。"
!macroend

!macro customUnInstallSection
  Section /o "删除收藏文档、提示词、便签、灵感和附件（默认不勾选）" SecDeleteXuanNianData
    ${If} ${isUpdated}
      Goto deleteDataDone
    ${EndIf}

    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "确定要删除玄念收藏文档、提示词、便签、灵感、剪切板记录和转存附件吗？$\r$\n$\r$\n此操作不可恢复。默认建议不要删除。" /SD IDNO IDNO deleteDataDone

    ReadRegStr $0 HKCU "Software\XuanNian2.0" "StoragePath"
    RMDir /r "$APPDATA\玄念"
    RMDir /r "$APPDATA\xuannian"

    ${If} $0 != ""
    ${AndIf} $0 != "$APPDATA\玄念"
    ${AndIf} $0 != "$APPDATA\xuannian"
      Delete "$0\xuannian-data.json"
      RMDir /r "$0\xuannian-assets"
      RMDir /r "$0\clipboard-images"
      RMDir /r "$0\screenshots"
      RMDir "$0"
    ${EndIf}

    DeleteRegKey HKCU "Software\XuanNian2.0"

    deleteDataDone:
  SectionEnd
!macroend
