; ============================================================================
; Unified Shiba Suite Installer UI & Localized Shortcuts for ShibaLens (小柴看图)
; Spec: 646x180 (@100% DPI) top full-bleed hero banner + pure white content area
;       + clean 48px action footer, matching ShibaPPT / ShibaCAD / ShibaFont.
; ============================================================================

!define SHIBA_ZH_SHORTCUT_NAME "小柴看图"
!define SHIBA_ZH_WIN_TITLE "安装 - 小柴看图 (ShibaLens)"
!define SHIBA_EN_WIN_TITLE "Setup - ShibaLens"
!define SHIBA_ZH_INSTALLING_TITLE "正在安装 小柴看图 (ShibaLens)"
!define SHIBA_EN_INSTALLING_TITLE "Installing ShibaLens"
!define SHIBA_HERO_ASSET_DIR "${TAURIDIR}\installer"
!define SHIBA_NSIS_DIR "${TAURIDIR}\nsis"
!define SHIBA_LANG_SIMPCHINESE 2052

; UI layout variables (all scaled dynamically for PerMonitorV2 DPI)
Var ShibaDpi
Var ShibaWinW
Var ShibaHeroH
Var ShibaContentH
Var ShibaBarH
Var ShibaPadX
Var ShibaPadTop
Var ShibaInnerW
Var ShibaInnerY
Var ShibaInnerH
Var ShibaTitleH
Var ShibaSubH
Var ShibaHeroCtrl
Var ShibaHeroBmp
Var ShibaGifActive
Var ShibaContentBg
Var ShibaTitleFont
Var ShibaInInstFiles

; Hook MUI2 GUI initialization
!define MUI_CUSTOMFUNCTION_GUIINIT ShibaHeroGuiInit

; Wrap MUI_HEADER_TEXT so standard/custom pages (e.g. PageReinstall) reset header bg and keep localized window title
!macroundef MUI_HEADER_TEXT
!macro MUI_HEADER_TEXT TEXT SUBTEXT
  !verbose push
  !verbose ${MUI_VERBOSE}

  !ifdef MUI_HEADER_TRANSPARENT_TEXT
    LockWindow on
  !endif

  !ifndef MUI_PAGE_UNINSTALLER
    Call ShibaHeroPrepareStandardHeader
  !endif

  SendMessage $mui.Header.Text ${WM_SETTEXT} 0 "STR:${TEXT}"
  SendMessage $mui.Header.SubText ${WM_SETTEXT} 0 "STR:${SUBTEXT}"

  !ifdef MUI_HEADER_TRANSPARENT_TEXT
    LockWindow off
  !endif

  !verbose pop
!macroend

; Hook Welcome page show/leave using direct MUI2 control handles (never rely on FindWindow #32770)
!macroundef MUI_PAGE_WELCOME
!macro MUI_PAGE_WELCOME
  !verbose push
  !verbose ${MUI_VERBOSE}
  !ifndef MUI_PAGE_CUSTOMFUNCTION_SHOW
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShibaHeroLayoutWelcome
  !endif
  !ifndef MUI_PAGE_CUSTOMFUNCTION_LEAVE
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE ShibaHeroLeaveWelcome
  !endif
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_WELCOME

  Function ShibaHeroLayoutWelcome
    Push $2
    Push $3
    Push $4
    Push $5

    StrCpy $ShibaInInstFiles 0
    Call ShibaApplyWindowTitle

    ${If} $ShibaContentBg != 0
      ShowWindow $ShibaContentBg ${SW_HIDE}
    ${EndIf}

    ${If} $mui.WelcomePage != 0
      System::Call 'user32::SetWindowPos(p $mui.WelcomePage, p 0, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, i 0x0014)'
      SetCtlColors $mui.WelcomePage "" "FFFFFF"
    ${EndIf}

    ; Permanently hide & park legacy vertical left sidebar bitmap
    ${If} $mui.WelcomePage.Image != 0
      ShowWindow $mui.WelcomePage.Image ${SW_HIDE}
      System::Call 'user32::SetWindowPos(p $mui.WelcomePage.Image, p 0, i -2000, i -2000, i 0, i 0, i 0x0094)'
    ${EndIf}

    !insertmacro ShibaScale $5 18 ; welcome top pad

    ; Title
    !insertmacro ShibaScale $2 32
    ${If} $mui.WelcomePage.Title != 0
      SendMessage $mui.WelcomePage.Title ${WM_SETFONT} $ShibaTitleFont 0
      SetCtlColors $mui.WelcomePage.Title "111111" "FFFFFF"
      System::Call 'user32::SetWindowPos(p $mui.WelcomePage.Title, p 0, i $ShibaPadX, i $5, i $ShibaInnerW, i $2, i 0x0014)'
    ${EndIf}

    ; Body text
    IntOp $3 $5 + $2
    !insertmacro ShibaScale $4 10
    IntOp $3 $3 + $4
    IntOp $4 $ShibaContentH - $3
    IntOp $4 $4 - $5
    ${If} $mui.WelcomePage.Text != 0
      SetCtlColors $mui.WelcomePage.Text "333333" "FFFFFF"
      System::Call 'user32::SetWindowPos(p $mui.WelcomePage.Text, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $4, i 0x0014)'
    ${EndIf}

    Pop $5
    Pop $4
    Pop $3
    Pop $2
  FunctionEnd

  !verbose pop
!macroend

; Hook Directory page show so IDD_DIR (#32770) is resized & laid out inside the unified hero content area
!macroundef MUI_PAGE_DIRECTORY
!macro MUI_PAGE_DIRECTORY
  !verbose push
  !verbose ${MUI_VERBOSE}
  !ifndef MUI_PAGE_CUSTOMFUNCTION_SHOW
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShibaHeroLayoutDirectory
  !endif
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_DIRECTORY

  Function ShibaHeroLayoutDirectory
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $R0

    StrCpy $ShibaInInstFiles 0
    Call ShibaApplyWindowTitle

    ${If} $ShibaContentBg != 0
      ShowWindow $ShibaContentBg ${SW_SHOW}
    ${EndIf}

    GetDlgItem $R0 $HWNDPARENT 1037
    ${If} $R0 != 0
      SetCtlColors $R0 "111111" "FFFFFF"
      ShowWindow $R0 ${SW_SHOW}
    ${EndIf}

    GetDlgItem $R0 $HWNDPARENT 1038
    ${If} $R0 != 0
      SetCtlColors $R0 "555555" "FFFFFF"
      ShowWindow $R0 ${SW_SHOW}
    ${EndIf}

    StrCpy $0 $mui.DirectoryPage
    ${If} $0 = 0
      FindWindow $0 "#32770" "" $HWNDPARENT
    ${EndIf}
    ${If} $0 != 0
      SetCtlColors $0 "" "FFFFFF"
      System::Call 'user32::SetWindowPos(p $0, p 0, i $ShibaPadX, i $ShibaInnerY, i $ShibaInnerW, i $ShibaInnerH, i 0x0014)'

      ; Description text (1006)
      !insertmacro ShibaScale $2 36 ; descH
      ${If} $mui.DirectoryPage.Text != 0
        SetCtlColors $mui.DirectoryPage.Text "333333" "FFFFFF"
        System::Call 'user32::SetWindowPos(p $mui.DirectoryPage.Text, p 0, i 0, i 0, i $ShibaInnerW, i $2, i 0x0014)'
      ${EndIf}

      ; Destination folder groupbox (1020)
      !insertmacro ShibaScale $3 8
      IntOp $3 $2 + $3 ; boxY (= 44 @100%)
      !insertmacro ShibaScale $4 54 ; boxH (44..98 @100%)
      ${If} $mui.DirectoryPage.DirectoryBox != 0
        SetCtlColors $mui.DirectoryPage.DirectoryBox "222222" "FFFFFF"
        System::Call 'user32::SetWindowPos(p $mui.DirectoryPage.DirectoryBox, p 0, i 0, i $3, i $ShibaInnerW, i $4, i 0x0014)'
      ${EndIf}

      ; Path edit (1019) and Browse button (1001) inside groupbox
      !insertmacro ShibaScale $5 12 ; boxPadX
      !insertmacro ShibaScale $6 92 ; browseW
      !insertmacro ShibaScale $7 10 ; gap between edit and browse
      IntOp $R0 $ShibaInnerW - $5
      IntOp $R0 $R0 - $5
      IntOp $R0 $R0 - $6
      IntOp $R0 $R0 - $7 ; editW

      !insertmacro ShibaScale $2 21
      IntOp $2 $3 + $2 ; editY
      !insertmacro ShibaScale $7 22 ; editH
      ${If} $mui.DirectoryPage.Directory != 0
        System::Call 'user32::SetWindowPos(p $mui.DirectoryPage.Directory, p 0, i $5, i $2, i $R0, i $7, i 0x0014)'
      ${EndIf}

      IntOp $R0 $ShibaInnerW - $5
      IntOp $R0 $R0 - $6 ; browseX
      !insertmacro ShibaScale $2 20
      IntOp $2 $3 + $2 ; browseY
      !insertmacro ShibaScale $7 24 ; browseH
      ${If} $mui.DirectoryPage.BrowseButton != 0
        System::Call 'user32::SetWindowPos(p $mui.DirectoryPage.BrowseButton, p 0, i $R0, i $2, i $6, i $7, i 0x0014)'
      ${EndIf}

      ; Space required (1023) & Space available (1024) stacked cleanly above footer
      !insertmacro ShibaScale $2 10
      IntOp $3 $3 + $4
      IntOp $3 $3 + $2 ; spaceY1 (= 108 @100%)
      !insertmacro ShibaScale $5 18 ; spaceH
      ${If} $mui.DirectoryPage.SpaceRequired != 0
        SetCtlColors $mui.DirectoryPage.SpaceRequired "555555" "FFFFFF"
        System::Call 'user32::SetWindowPos(p $mui.DirectoryPage.SpaceRequired, p 0, i 0, i $3, i $ShibaInnerW, i $5, i 0x0014)'
      ${EndIf}

      !insertmacro ShibaScale $2 2
      IntOp $3 $3 + $5
      IntOp $3 $3 + $2 ; spaceY2 (= 128 @100%, bottom = 146 <= 152)
      ${If} $mui.DirectoryPage.SpaceAvailable != 0
        SetCtlColors $mui.DirectoryPage.SpaceAvailable "555555" "FFFFFF"
        System::Call 'user32::SetWindowPos(p $mui.DirectoryPage.SpaceAvailable, p 0, i 0, i $3, i $ShibaInnerW, i $5, i 0x0014)'
      ${EndIf}
    ${EndIf}

    System::Call 'user32::InvalidateRect(p $HWNDPARENT, p 0, i 1)'

    Pop $R0
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  !verbose pop
!macroend

; Hook InstFiles page show so progress UI is laid out immediately before WebView2 / Section Install runs
!macroundef MUI_PAGE_INSTFILES
!macro MUI_PAGE_INSTFILES
  !verbose push
  !verbose ${MUI_VERBOSE}
  !ifndef MUI_PAGE_CUSTOMFUNCTION_SHOW
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShibaHeroLayoutInstFilesShow
  !endif
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_INSTFILES

  Function ShibaHeroLayoutInstFilesShow
    Push $PassiveMode
    Call ShibaHeroLayoutInstFiles
  FunctionEnd

  ; Installing progress page: pure white backdrop + unified bold heading + full-width progress bar
  ; Expects 1 stack arg: PassiveMode (0 or 1)
  Function ShibaHeroLayoutInstFiles
    Exch $R9
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5

    StrCpy $ShibaInInstFiles 1
    Call ShibaApplyWindowTitle

    ${If} $ShibaContentBg != 0
      ShowWindow $ShibaContentBg ${SW_SHOW}
    ${EndIf}

    ; Set unified bold installing title on 1037 and clean white backgrounds
    GetDlgItem $0 $HWNDPARENT 1037
    ${If} $0 != 0
      SetCtlColors $0 "111111" "FFFFFF"
      ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
        SendMessage $0 ${WM_SETTEXT} 0 "STR:${SHIBA_ZH_INSTALLING_TITLE}"
      ${Else}
        SendMessage $0 ${WM_SETTEXT} 0 "STR:${SHIBA_EN_INSTALLING_TITLE}"
      ${EndIf}
      ShowWindow $0 ${SW_SHOW}
    ${EndIf}

    GetDlgItem $0 $HWNDPARENT 1038
    ${If} $0 != 0
      SetCtlColors $0 "555555" "FFFFFF"
      ShowWindow $0 ${SW_HIDE}
    ${EndIf}

    ; Reposition InstFiles child dialog cleanly below title on pure white
    StrCpy $0 $mui.InstFilesPage
    ${If} $0 = 0
      FindWindow $0 "#32770" "" $HWNDPARENT
    ${EndIf}
    ${If} $0 != 0
      SetCtlColors $0 "" "FFFFFF"
      !insertmacro ShibaScale $2 14
      IntOp $3 $ShibaHeroH + $ShibaPadTop
      IntOp $3 $3 + $ShibaTitleH
      IntOp $3 $3 + $2 ; instY
      IntOp $4 $ShibaHeroH + $ShibaContentH
      IntOp $4 $4 - $3
      !insertmacro ShibaScale $2 12
      IntOp $4 $4 - $2 ; instH
      System::Call 'user32::SetWindowPos(p $0, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $4, i 0x0014)'

      ; Status label (1006)
      !insertmacro ShibaScale $2 20
      ${If} $mui.InstFilesPage.Text != 0
        SetCtlColors $mui.InstFilesPage.Text "444444" "FFFFFF"
        System::Call 'user32::SetWindowPos(p $mui.InstFilesPage.Text, p 0, i 0, i 0, i $ShibaInnerW, i $2, i 0x0014)'
      ${EndIf}

      ; Full-width progress bar (1004)
      !insertmacro ShibaScale $3 12
      IntOp $3 $2 + $3 ; pbY
      !insertmacro ShibaScale $5 22 ; pbH
      ${If} $mui.InstFilesPage.ProgressBar != 0
        System::Call 'user32::SetWindowPos(p $mui.InstFilesPage.ProgressBar, p 0, i 0, i $3, i $ShibaInnerW, i $5, i 0x0014)'
      ${EndIf}

      ; Show details button (1027) & details log (1016)
      !insertmacro ShibaScale $2 12
      IntOp $3 $3 + $5
      IntOp $3 $3 + $2 ; detY
      ${If} $mui.InstFilesPage.ShowLogButton != 0
        ${If} $R9 = 1
          ShowWindow $mui.InstFilesPage.ShowLogButton ${SW_HIDE}
        ${Else}
          !insertmacro ShibaScale $2 96
          !insertmacro ShibaScale $5 24
          System::Call 'user32::SetWindowPos(p $mui.InstFilesPage.ShowLogButton, p 0, i 0, i $3, i $2, i $5, i 0x0014)'
        ${EndIf}
      ${EndIf}

      IntOp $5 $4 - $3
      ${If} $mui.InstFilesPage.Log != 0
        ${If} $5 > 0
          System::Call 'user32::SetWindowPos(p $mui.InstFilesPage.Log, p 0, i 0, i $3, i $ShibaInnerW, i $5, i 0x0014)'
        ${EndIf}
      ${EndIf}
    ${EndIf}

    System::Call 'user32::InvalidateRect(p $HWNDPARENT, p 0, i 1)'

    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    Pop $R9
  FunctionEnd

  !verbose pop
!macroend

; Hook Finish page show using direct $mui.FinishPage.* handles so the legacy left sidebar is ALWAYS hidden
!macroundef MUI_PAGE_FINISH
!macro MUI_PAGE_FINISH
  !verbose push
  !verbose ${MUI_VERBOSE}
  !ifndef MUI_PAGE_CUSTOMFUNCTION_SHOW
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShibaHeroLayoutFinish
  !endif
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_FINISH

  Function ShibaHeroLayoutFinish
    Push $2
    Push $3
    Push $4
    Push $5

    StrCpy $ShibaInInstFiles 0
    Call ShibaApplyWindowTitle

    ${If} $ShibaContentBg != 0
      ShowWindow $ShibaContentBg ${SW_HIDE}
    ${EndIf}

    ${If} $mui.FinishPage != 0
      System::Call 'user32::SetWindowPos(p $mui.FinishPage, p 0, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, i 0x0014)'
      SetCtlColors $mui.FinishPage "" "FFFFFF"
    ${EndIf}

    ; Permanently hide & park legacy vertical left sidebar bitmap
    ${If} $mui.FinishPage.Image != 0
      ShowWindow $mui.FinishPage.Image ${SW_HIDE}
      System::Call 'user32::SetWindowPos(p $mui.FinishPage.Image, p 0, i -2000, i -2000, i 0, i 0, i 0x0094)'
    ${EndIf}

    !insertmacro ShibaScale $5 18 ; finish top pad

    ; Title
    !insertmacro ShibaScale $2 30
    ${If} $mui.FinishPage.Title != 0
      SendMessage $mui.FinishPage.Title ${WM_SETFONT} $ShibaTitleFont 0
      SetCtlColors $mui.FinishPage.Title "111111" "FFFFFF"
      System::Call 'user32::SetWindowPos(p $mui.FinishPage.Title, p 0, i $ShibaPadX, i $5, i $ShibaInnerW, i $2, i 0x0014)'
    ${EndIf}

    ; Body text
    !insertmacro ShibaScale $4 8
    IntOp $3 $5 + $2
    IntOp $3 $3 + $4
    !insertmacro ShibaScale $2 44
    ${If} $mui.FinishPage.Text != 0
      SetCtlColors $mui.FinishPage.Text "333333" "FFFFFF"
      System::Call 'user32::SetWindowPos(p $mui.FinishPage.Text, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
    ${EndIf}

    ; Checkboxes / Reboot radio options
    IntOp $3 $3 + $2
    !insertmacro ShibaScale $4 10
    IntOp $3 $3 + $4
    !insertmacro ShibaScale $2 22
    ${If} ${RebootFlag}
      !ifdef MUI_FINISHPAGE_REBOOT_VARIABLES
        ${If} $mui.FinishPage.RebootNow != ""
        ${AndIf} $mui.FinishPage.RebootNow != 0
          System::Call 'user32::SetWindowPos(p $mui.FinishPage.RebootNow, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
          IntOp $3 $3 + $2
          !insertmacro ShibaScale $4 6
          IntOp $3 $3 + $4
        ${EndIf}
        ${If} $mui.FinishPage.RebootLater != ""
        ${AndIf} $mui.FinishPage.RebootLater != 0
          System::Call 'user32::SetWindowPos(p $mui.FinishPage.RebootLater, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
        ${EndIf}
      !endif
    ${Else}
      !ifdef MUI_FINISHPAGE_RUN_VARIABLES
        ${If} $mui.FinishPage.Run != ""
        ${AndIf} $mui.FinishPage.Run != 0
          System::Call 'user32::SetWindowPos(p $mui.FinishPage.Run, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
          IntOp $3 $3 + $2
          !insertmacro ShibaScale $4 6
          IntOp $3 $3 + $4
        ${EndIf}
      !endif
      !ifdef MUI_FINISHPAGE_SHOWREADME_VARIABLES
        ${If} $mui.FinishPage.ShowReadme != ""
        ${AndIf} $mui.FinishPage.ShowReadme != 0
          System::Call 'user32::SetWindowPos(p $mui.FinishPage.ShowReadme, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $2, i 0x0014)'
        ${EndIf}
      !endif
    ${EndIf}

    System::Call 'user32::InvalidateRect(p $HWNDPARENT, p 0, i 1)'

    Pop $5
    Pop $4
    Pop $3
    Pop $2
  FunctionEnd

  !verbose pop
!macroend

; Helper: scale logical 96-DPI pixels -> physical pixels (rounded)
!macro ShibaScale outVar logicalPx
  IntOp ${outVar} ${logicalPx} * $ShibaDpi
  IntOp ${outVar} ${outVar} + 48
  IntOp ${outVar} ${outVar} / 96
!macroend

; Helper: hide and park a legacy outer control off-screen so MUI2 never restores it
!macro ShibaParkOuterCtrl ctrlId
  GetDlgItem $R0 $HWNDPARENT ${ctrlId}
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i -2000, i -2000, i 0, i 0, i 0x0094)' ; SWP_NOZORDER|SWP_NOACTIVATE|SWP_HIDEWINDOW
  ${EndIf}
!macroend

; Keep unified localized window title across page transitions (MUI2 pages reset Caption on switch)
Function ShibaApplyWindowTitle
  ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:${SHIBA_ZH_WIN_TITLE}"
  ${Else}
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:${SHIBA_EN_WIN_TITLE}"
  ${EndIf}
FunctionEnd

; Reset white content backdrop for unstyled standard/custom pages (e.g. PageReinstall, including Back navigation)
Function ShibaHeroPrepareStandardHeader
  Push $R0
  ${If} $ShibaInInstFiles != 1
    ${If} $ShibaContentBg != 0
      ShowWindow $ShibaContentBg ${SW_HIDE}
    ${EndIf}
    GetDlgItem $R0 $HWNDPARENT 1037
    ${If} $R0 != 0
      SetCtlColors $R0 "111111" ""
      ShowWindow $R0 ${SW_SHOW}
      System::Call 'user32::InvalidateRect(p $R0, p 0, i 1)'
    ${EndIf}
    GetDlgItem $R0 $HWNDPARENT 1038
    ${If} $R0 != 0
      SetCtlColors $R0 "555555" ""
      ShowWindow $R0 ${SW_SHOW}
      System::Call 'user32::InvalidateRect(p $R0, p 0, i 1)'
    ${EndIf}
  ${EndIf}
  Call ShibaApplyWindowTitle
  Pop $R0
FunctionEnd

Function ShibaHeroGuiInit
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $R0
  Push $R1
  Push $R2

  StrCpy $ShibaInInstFiles 0

  ; 1. Detect window DPI (PerMonitorV2 aware; fallback to screen DC LOGPIXELSX)
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .r0'
  ${If} $0 <= 0
    System::Call 'user32::GetDC(p $HWNDPARENT) p .r1'
    System::Call 'gdi32::GetDeviceCaps(p r1, i 88) i .r0'
    System::Call 'user32::ReleaseDC(p $HWNDPARENT, p r1)'
  ${EndIf}
  ${If} $0 <= 0
    StrCpy $0 96
  ${EndIf}
  StrCpy $ShibaDpi $0

  ; 2. Compute unified Shiba Suite layout metrics (646x180 hero + 228 content + 48 footer)
  !insertmacro ShibaScale $ShibaWinW 646
  !insertmacro ShibaScale $ShibaHeroH 180
  !insertmacro ShibaScale $ShibaContentH 228
  !insertmacro ShibaScale $ShibaBarH 48
  !insertmacro ShibaScale $ShibaPadX 28
  !insertmacro ShibaScale $ShibaPadTop 14
  !insertmacro ShibaScale $ShibaTitleH 24
  !insertmacro ShibaScale $ShibaSubH 18
  IntOp $R0 $ShibaPadX * 2
  IntOp $ShibaInnerW $ShibaWinW - $R0

  ; Total client height
  IntOp $1 $ShibaHeroH + $ShibaContentH
  IntOp $1 $1 + $ShibaBarH

  ; 3. Compute exact outer frame size via AdjustWindowRectExForDpi (fallback AdjustWindowRectEx) and center in work area
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -16) i .r2' ; GWL_STYLE
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20) i .r3' ; GWL_EXSTYLE
  System::Call '*(i 0, i 0, i $ShibaWinW, i $1) p .r4'
  System::Call 'user32::AdjustWindowRectExForDpi(p r4, i r2, i 0, i r3, i $ShibaDpi) i .r5'
  ${If} $5 = 0
    System::Call 'user32::AdjustWindowRectEx(p r4, i r2, i 0, i r3)'
  ${EndIf}
  System::Call '*$4(i .r5, i .r6, i .r7, i .R0)'
  System::Free $4
  IntOp $5 $7 - $5 ; outerW
  IntOp $6 $R0 - $6 ; outerH

  ; Work area rect (SPI_GETWORKAREA = 0x0030)
  System::Call '*(i 0, i 0, i 0, i 0) p .r4'
  System::Call 'user32::SystemParametersInfoW(i 0x0030, i 0, p r4, i 0)'
  System::Call '*$4(i .r7, i .R0, i .R1, i .R2)'
  System::Free $4
  IntOp $R1 $R1 - $7 ; workW
  IntOp $R2 $R2 - $R0 ; workH
  IntOp $R1 $R1 - $5
  IntOp $R1 $R1 / 2
  IntOp $R1 $R1 + $7 ; centerX
  IntOp $R2 $R2 - $6
  IntOp $R2 $R2 / 2
  IntOp $R2 $R2 + $R0 ; centerY
  ${If} $R1 < $7
    StrCpy $R1 $7
  ${EndIf}
  ${If} $R2 < $R0
    StrCpy $R2 $R0
  ${EndIf}
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i $R1, i $R2, i $5, i $6, i 0x0014)' ; SWP_NOZORDER|SWP_NOACTIVATE

  ; Set unified localized window title
  Call ShibaApplyWindowTitle

  ; 4. Park legacy MUI header / branding / bevel controls off-screen permanently
  !insertmacro ShibaParkOuterCtrl 1034
  !insertmacro ShibaParkOuterCtrl 1036
  !insertmacro ShibaParkOuterCtrl 1039
  !insertmacro ShibaParkOuterCtrl 1046
  !insertmacro ShibaParkOuterCtrl 1035
  !insertmacro ShibaParkOuterCtrl 1028
  !insertmacro ShibaParkOuterCtrl 1256
  !insertmacro ShibaParkOuterCtrl 1045

  ; 5. Extract & start native GDI+ animated GIF hero banner (fallback to static BMP if unavailable)
  InitPluginsDir
  StrCpy $ShibaHeroCtrl 0
  StrCpy $ShibaHeroBmp 0
  StrCpy $ShibaGifActive 0

  File "/oname=$PLUGINSDIR\shiba_hero_gif.dll" "${SHIBA_NSIS_DIR}\shiba_hero_gif.dll"
  File "/oname=$PLUGINSDIR\shiba-hero.gif" "${SHIBA_HERO_ASSET_DIR}\nsis-hero.gif"

  System::Call '"$PLUGINSDIR\shiba_hero_gif.dll"::ShibaHeroGifStart(p $HWNDPARENT, i 0, i 0, i $ShibaWinW, i $ShibaHeroH, w "$PLUGINSDIR\shiba-hero.gif") p .r0'
  ${If} $0 != 0
  ${AndIf} $0 != ""
  ${AndIf} $0 != "error"
    StrCpy $ShibaHeroCtrl $0
    StrCpy $ShibaGifActive 1
  ${Else}
    ; Unload helper DLL if startup failed, then fall back to static hero bitmap
    System::Call 'kernel32::GetModuleHandleW(w "$PLUGINSDIR\shiba_hero_gif.dll") p .r1'
    ${If} $1 != 0
      System::Call 'kernel32::FreeLibrary(p r1)'
    ${EndIf}

    File "/oname=$PLUGINSDIR\shiba-hero.bmp" "${SHIBA_HERO_ASSET_DIR}\nsis-hero-150.bmp"
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x5000000E, i 0, i 0, i $ShibaWinW, i $ShibaHeroH, p $HWNDPARENT, p 19001, p 0, p 0) p .r0'
    StrCpy $ShibaHeroCtrl $0
    System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\shiba-hero.bmp", i 0, i $ShibaWinW, i $ShibaHeroH, i 0x0010) p .r1'
    StrCpy $ShibaHeroBmp $1
    ${If} $ShibaHeroCtrl != 0
    ${AndIf} $ShibaHeroBmp != 0
      SendMessage $ShibaHeroCtrl 0x0172 0 $ShibaHeroBmp ; STM_SETIMAGE, IMAGE_BITMAP
    ${EndIf}
  ${EndIf}

  ; 6. Create white content backdrop (WS_CHILD|WS_CLIPSIBLINGS = 0x44000000, behind sibling controls)
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x44000000, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, p $HWNDPARENT, p 19002, p 0, p 0) p .r0'
  StrCpy $ShibaContentBg $0
  ${If} $ShibaContentBg != 0
    SetCtlColors $ShibaContentBg "" "FFFFFF"
    System::Call 'user32::SetWindowPos(p $ShibaContentBg, p 1, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, i 0x0010)' ; HWND_BOTTOM
  ${EndIf}

  ; 7. Create persistent crisp footer divider (WS_CHILD|WS_VISIBLE|SS_ETCHEDHORZ = 0x50000010)
  IntOp $2 $ShibaHeroH + $ShibaContentH ; footerY
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x50000010, i 0, i $2, i $ShibaWinW, i 2, p $HWNDPARENT, p 19003, p 0, p 0) p .r0'

  ; 8. Reposition MUI Header Title (1037) & Subtitle (1038) into content area top
  CreateFont $ShibaTitleFont "$(^Font)" "12" "700"
  IntOp $3 $ShibaHeroH + $ShibaPadTop ; titleY
  GetDlgItem $R0 $HWNDPARENT 1037
  ${If} $R0 != 0
    SendMessage $R0 ${WM_SETFONT} $ShibaTitleFont 0
    SetCtlColors $R0 "111111" "FFFFFF"
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $ShibaTitleH, i 0x0014)'
  ${EndIf}

  !insertmacro ShibaScale $4 3
  IntOp $3 $3 + $ShibaTitleH
  IntOp $3 $3 + $4 ; subY
  GetDlgItem $R0 $HWNDPARENT 1038
  ${If} $R0 != 0
    SetCtlColors $R0 "555555" "FFFFFF"
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $ShibaPadX, i $3, i $ShibaInnerW, i $ShibaSubH, i 0x0014)'
  ${EndIf}

  ; 9. Reposition inner page host (1018) and full-window nsDialogs host (1044)
  !insertmacro ShibaScale $4 9
  IntOp $5 $3 + $ShibaSubH
  IntOp $5 $5 + $4 ; innerY
  StrCpy $ShibaInnerY $5
  IntOp $6 $2 - $5
  !insertmacro ShibaScale $4 8
  IntOp $6 $6 - $4 ; innerH
  StrCpy $ShibaInnerH $6
  GetDlgItem $R0 $HWNDPARENT 1018
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $ShibaPadX, i $ShibaInnerY, i $ShibaInnerW, i $ShibaInnerH, i 0x0014)'
  ${EndIf}

  GetDlgItem $R0 $HWNDPARENT 1044
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i 0, i $ShibaHeroH, i $ShibaWinW, i $ShibaContentH, i 0x0014)'
  ${EndIf}

  ; 10. Reposition Back (3), Next (1), Cancel (2) into right-aligned 48px action footer
  !insertmacro ShibaScale $4 92 ; btnW
  !insertmacro ShibaScale $5 26 ; btnH
  !insertmacro ShibaScale $6 8  ; btnGap
  !insertmacro ShibaScale $7 16 ; marginR
  IntOp $R1 $ShibaBarH - $5
  IntOp $R1 $R1 / 2
  IntOp $R1 $2 + $R1 ; btnY

  ; Cancel (2)
  IntOp $R2 $ShibaWinW - $7
  IntOp $R2 $R2 - $4
  GetDlgItem $R0 $HWNDPARENT 2
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $R2, i $R1, i $4, i $5, i 0x0014)'
  ${EndIf}

  ; Next / Install / Finish (1)
  IntOp $R2 $R2 - $6
  IntOp $R2 $R2 - $4
  GetDlgItem $R0 $HWNDPARENT 1
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $R2, i $R1, i $4, i $5, i 0x0014)'
  ${EndIf}

  ; Back (3)
  IntOp $R2 $R2 - $6
  IntOp $R2 $R2 - $4
  GetDlgItem $R0 $HWNDPARENT 3
  ${If} $R0 != 0
    System::Call 'user32::SetWindowPos(p $R0, p 0, i $R2, i $R1, i $4, i $5, i 0x0014)'
  ${EndIf}

  Pop $R2
  Pop $R1
  Pop $R0
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Stop GIF playback thread and unload shiba_hero_gif.dll cleanly before NSIS removes $PLUGINSDIR
Function .onGUIEnd
  Push $0
  Push $1
  ${If} $ShibaGifActive = 1
    System::Call '"$PLUGINSDIR\shiba_hero_gif.dll"::ShibaHeroGifStop() i .r0 ? u'
    System::Call 'kernel32::GetModuleHandleW(w "$PLUGINSDIR\shiba_hero_gif.dll") p .r1'
    ${If} $1 != 0
      System::Call 'kernel32::FreeLibrary(p r1)'
    ${EndIf}
    StrCpy $ShibaGifActive 0
  ${EndIf}
  ${If} $ShibaHeroBmp != 0
    System::Call 'gdi32::DeleteObject(p $ShibaHeroBmp)'
    StrCpy $ShibaHeroBmp 0
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd

; When leaving Welcome into standard pages (Reinstall/Directory), match header label bg to dialog face
Function ShibaHeroLeaveWelcome
  Push $R0
  ${If} $ShibaContentBg != 0
    ShowWindow $ShibaContentBg ${SW_HIDE}
  ${EndIf}
  GetDlgItem $R0 $HWNDPARENT 1037
  ${If} $R0 != 0
    SetCtlColors $R0 "111111" ""
  ${EndIf}
  GetDlgItem $R0 $HWNDPARENT 1038
  ${If} $R0 != 0
    SetCtlColors $R0 "555555" ""
  ${EndIf}
  Pop $R0
FunctionEnd

; During in-place upgrades or passive installs (`/P /UPDATE`), politely wait up to 6 seconds
; for a running ShibaLens instance to exit cleanly before Tauri's CheckIfAppIsRunning invokes Restart Manager force-shutdown.
!macro NSIS_HOOK_PREINSTALL
  Push $PassiveMode
  Call ShibaHeroLayoutInstFiles

  ${If} $UpdateMode = 1
  ${OrIf} $PassiveMode = 1
    IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 shiba_preinstall_wait_done
    StrCpy $R9 0
    shiba_preinstall_wait_loop:
      ; Open with GENERIC_WRITE (0x40000000), share=0, OPEN_EXISTING (3), FILE_ATTRIBUTE_NORMAL (0x80).
      ; While shibalens.exe is still exiting, Windows returns INVALID_HANDLE_VALUE (-1).
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p .r0'
      ${If} $0 != -1
      ${AndIf} $0 != 0
        System::Call 'kernel32::CloseHandle(p r0)'
        Goto shiba_preinstall_wait_done
      ${EndIf}
      IntOp $R9 $R9 + 1
      ${If} $R9 >= 24
        Goto shiba_preinstall_wait_done
      ${EndIf}
      Sleep 250
      Goto shiba_preinstall_wait_loop
    shiba_preinstall_wait_done:
  ${EndIf}
!macroend

; Replace an existing shortcut at `srcPath` with a localized shortcut at `dstPath`
; if `srcPath` targets our executable (current or previous main binary name).
!macro ShibaReplaceShortcut srcPath dstPath
  !insertmacro IsShortcutTarget "${srcPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches <> 1
  ${AndIf} $OldMainBinaryName != ""
    !insertmacro IsShortcutTarget "${srcPath}" "$INSTDIR\$OldMainBinaryName"
    Pop $ShortcutTargetMatches
  ${EndIf}
  ${If} $ShortcutTargetMatches = 1
    SetOutPath $INSTDIR
    CreateShortcut "${dstPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "${dstPath}"
    !insertmacro UnpinShortcut "${srcPath}"
    Delete "${srcPath}"
  ${EndIf}
!macroend

; Remove a shortcut if it targets our executable (current or previous main binary name).
!macro ShibaRemoveShortcutIfMatches shortcutPath
  !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches <> 1
  ${AndIf} $OldMainBinaryName != ""
    !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\$OldMainBinaryName"
    Pop $ShortcutTargetMatches
  ${EndIf}
  ${If} $ShortcutTargetMatches = 1
    !insertmacro UnpinShortcut "${shortcutPath}"
    Delete "${shortcutPath}"
  ${EndIf}
!macroend

; Remove a shortcut during uninstall (where $OldMainBinaryName is unused).
!macro ShibaUninstallShortcutIfMatches shortcutPath
  !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $ShortcutTargetMatches
  ${If} $ShortcutTargetMatches = 1
    !insertmacro UnpinShortcut "${shortcutPath}"
    Delete "${shortcutPath}"
  ${EndIf}
!macroend

; Migrate an existing localized shortcut if the main binary name changed across versions.
!macro ShibaMigrateShortcutTarget shortcutPath
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    !insertmacro IsShortcutTarget "${shortcutPath}" "$INSTDIR\$OldMainBinaryName"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro SetShortcutTarget "${shortcutPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "${shortcutPath}"
    ${EndIf}
  ${EndIf}
!macroend

; Override the Finish page "Create desktop shortcut" callback for localized Chinese shortcut naming.
; (Finish page UI layout is hooked via MUI_PAGE_FINISH above using direct $mui.FinishPage.* handles.)
!macro NSIS_HOOK_PREFINISHPAGE
  !undef MUI_FINISHPAGE_SHOWREADME_FUNCTION
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION ShibaCreateOrUpdateDesktopShortcut

  Function ShibaCreateOrUpdateDesktopShortcut
    ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
      ; Clean up any legacy English desktop shortcut pointing to this installation
      !insertmacro ShibaRemoveShortcutIfMatches "$DESKTOP\${PRODUCTNAME}.lnk"

      ; Migrate existing Chinese desktop shortcut if main binary name changed
      ${If} $OldMainBinaryName != ""
        !insertmacro IsShortcutTarget "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\$OldMainBinaryName"
        Pop $ShortcutTargetMatches
        ${If} $ShortcutTargetMatches = 1
          !insertmacro SetShortcutTarget "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
          !insertmacro SetLnkAppUserModelId "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
          Return
        ${EndIf}
      ${EndIf}

      ; Skip creating shortcut in update mode or no-shortcut mode (mirrors shortcuts.nsh)
      ${If} $WixUninstallKey == ""
        ${If} $UpdateMode = 1
        ${OrIf} $NoShortcutMode = 1
          Return
        ${EndIf}
      ${EndIf}

      SetOutPath $INSTDIR
      CreateShortcut "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${Else}
      Call CreateOrUpdateDesktopShortcut
      ; If the English desktop shortcut exists for this installation, clean up any stale Chinese duplicate
      !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro ShibaRemoveShortcutIfMatches "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

; Localize Start Menu shortcuts (all install modes) and Desktop shortcuts (silent/passive/in-place upgrade)
; right after Tauri creates or updates them in Section Install.
!macro NSIS_HOOK_POSTINSTALL
  !ifdef LANG_SIMPCHINESE
    !if ${LANG_SIMPCHINESE} != ${SHIBA_LANG_SIMPCHINESE}
      !error "SHIBA_LANG_SIMPCHINESE does not match LANG_SIMPCHINESE"
    !endif
  !endif

  ${If} $LANGUAGE == ${SHIBA_LANG_SIMPCHINESE}
    ; Start Menu subfolder shortcut (if startMenuFolder is configured)
    ${If} $AppStartMenuFolder != ""
      !insertmacro ShibaMigrateShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
      !insertmacro ShibaReplaceShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${EndIf}

    ; Start Menu root shortcut
    !insertmacro ShibaMigrateShortcutTarget "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    !insertmacro ShibaReplaceShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"

    ; Desktop shortcut (handles silent/passive installs and in-place upgrades from older English shortcuts;
    ; does not create a new desktop shortcut on fresh interactive installs where Finish page handles it)
    !insertmacro ShibaMigrateShortcutTarget "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    !insertmacro ShibaReplaceShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
  ${Else}
    ; Non-Chinese install: if English shortcuts exist for this installation, clean up any stale Chinese duplicates
    ${If} $AppStartMenuFolder != ""
      !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro ShibaRemoveShortcutIfMatches "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
      ${EndIf}
    ${EndIf}

    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro ShibaRemoveShortcutIfMatches "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${EndIf}

    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro ShibaRemoveShortcutIfMatches "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend

; Clean up localized Chinese shortcuts on uninstall (regardless of current OS language).
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; Restore shell context in case DeleteAppData switched it to current user
    !insertmacro SetContext
    !if "${INSTALLMODE}" == "both"
      ${If} $MultiUser.InstallMode == "AllUsers"
        SetShellVarContext all
      ${Else}
        SetShellVarContext current
      ${EndIf}
    !endif

    ${If} $AppStartMenuFolder != ""
      !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
        Delete "$SMPROGRAMS\$AppStartMenuFolder\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
        RMDir "$SMPROGRAMS\$AppStartMenuFolder"
      ${EndIf}
    ${EndIf}

    !insertmacro ShibaUninstallShortcutIfMatches "$SMPROGRAMS\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
    !insertmacro ShibaUninstallShortcutIfMatches "$DESKTOP\${SHIBA_ZH_SHORTCUT_NAME}.lnk"
  ${EndIf}
!macroend
