; Optional Git and Python setup, offered during install when missing.
; Git is installed with winget (Windows prompts for admin approval).
; Python 3.12 installs per-user from python.org, no admin rights needed.

!macro SmartideEnsureGit
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "if ((Get-Command git -ErrorAction SilentlyContinue) -or (Test-Path \"$PROGRAMFILES64\Git\cmd\git.exe\") -or (Test-Path \"$PROGRAMFILES\Git\cmd\git.exe\") -or (Test-Path \"$LOCALAPPDATA\Programs\Git\cmd\git.exe\")) { exit 0 }; exit 1"'
  Pop $0
  Pop $1
  StrCmp $0 "0" smartide_git_done
  MessageBox MB_YESNO|MB_ICONQUESTION "Git for Windows is not installed.$\r$\n$\r$\nClone, Push and Pull need it. Install it now with winget? Windows will ask for administrator approval.$\r$\n$\r$\nChoose No to install Git yourself later." /SD IDNO IDYES smartide_git_install IDNO smartide_git_done

smartide_git_install:
  nsExec::ExecToStack 'cmd /C winget --version'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 smartide_git_no_winget
  DetailPrint "Installing Git for Windows with winget..."
  nsExec::ExecToStack 'cmd /C winget install --id Git.Git -e --source winget --silent --accept-package-agreements --accept-source-agreements'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 smartide_git_failed
  MessageBox MB_OK|MB_ICONINFORMATION "Git for Windows is installed." /SD IDOK
  Goto smartide_git_done

smartide_git_no_winget:
  MessageBox MB_OK|MB_ICONEXCLAMATION "winget is not available on this PC. Install Git for Windows from https://git-scm.com/download/win, then restart SmartIDE." /SD IDOK
  Goto smartide_git_done

smartide_git_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "Git could not be installed automatically. Install it from https://git-scm.com/download/win, then restart SmartIDE." /SD IDOK

smartide_git_done:
!macroend

!macro SmartideEnsurePython
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "if ((Get-Command py -ErrorAction SilentlyContinue) -or (@(Get-Command python -ErrorAction SilentlyContinue | Where-Object Source -notlike \"*WindowsApps*\").Count -gt 0) -or (Get-ChildItem \"$LOCALAPPDATA\Programs\Python\",\"$LOCALAPPDATA\Python\" -Filter python.exe -Recurse -ErrorAction SilentlyContinue)) { exit 0 }; exit 1"'
  Pop $0
  Pop $1
  StrCmp $0 "0" smartide_py_done
  MessageBox MB_YESNO|MB_ICONQUESTION "Python 3 is not installed.$\r$\n$\r$\nRunning code cells and !pip install need it. Download and install Python 3.12 for this user now? (~25 MB, no admin rights needed.)$\r$\n$\r$\nChoose No to install Python yourself later." /SD IDNO IDYES smartide_py_install IDNO smartide_py_done

smartide_py_install:
  DetailPrint "Downloading Python 3.12 for Windows..."
  Delete "$TEMP\smartide-python-setup.exe"
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -UseBasicParsing -Uri \"https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe\" -OutFile \"$TEMP\smartide-python-setup.exe\""'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 smartide_py_failed
  IfFileExists "$TEMP\smartide-python-setup.exe" 0 smartide_py_failed
  DetailPrint "Installing Python 3.12 for the current user..."
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath \"$TEMP\smartide-python-setup.exe\" -ArgumentList \"/quiet\",\"InstallAllUsers=0\",\"PrependPath=1\",\"Include_launcher=1\",\"Include_pip=1\",\"Include_test=0\" -Wait"'
  Pop $0
  Pop $1
  Delete "$TEMP\smartide-python-setup.exe"
  StrCmp $0 "0" 0 smartide_py_failed
  MessageBox MB_OK|MB_ICONINFORMATION "Python 3.12 is installed." /SD IDOK
  Goto smartide_py_done

smartide_py_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "Python could not be installed automatically. Install Python 3 from https://www.python.org/downloads/windows/ and tick Add python.exe to PATH." /SD IDOK

smartide_py_done:
!macroend

!macro customInstall
  !insertmacro SmartideEnsureGit
  !insertmacro SmartideEnsurePython
!macroend
