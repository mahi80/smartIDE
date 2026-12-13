; Optional Git and Python setup, offered during install when missing.
; Git is installed with winget (Windows prompts for admin approval).
; Python 3.12 installs per-user from python.org, no admin rights needed.
; Progress is appended to %APPDATA%\smartide\logs\setup.log (TEMP fallback).

!macro SmartideLogOpen
  StrCpy $8 "0"
  CreateDirectory "$APPDATA\smartide\logs"
  ClearErrors
  FileOpen $9 "$APPDATA\smartide\logs\setup.log" a
  IfErrors 0 smartide_log_ready
  ClearErrors
  FileOpen $9 "$TEMP\smartide-setup.log" a
  IfErrors 0 smartide_log_ready
  StrCpy $9 ""
  Goto smartide_log_open_end
smartide_log_ready:
  StrCpy $8 "1"
smartide_log_open_end:
!macroend

!macro SmartideLogLine TEXT
  StrCmp $8 "1" 0 +2
  FileWrite $9 "${TEXT}$\r$\n"
!macroend

!macro SmartideLogClose
  StrCmp $8 "1" 0 +2
  FileClose $9
!macroend

!macro SmartideEnsureGit
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "if ((Get-Command git -ErrorAction SilentlyContinue) -or (Test-Path \"$PROGRAMFILES64\Git\cmd\git.exe\") -or (Test-Path \"$PROGRAMFILES\Git\cmd\git.exe\") -or (Test-Path \"$LOCALAPPDATA\Programs\Git\cmd\git.exe\")) { exit 0 }; exit 1"'
  Pop $0
  Pop $1
  !insertmacro SmartideLogLine "[git] detection exit=$0"
  StrCmp $0 "0" smartide_git_done
  !insertmacro SmartideLogLine "[git] not found; asking user"
  MessageBox MB_YESNO|MB_ICONQUESTION "Git for Windows is not installed.$\r$\n$\r$\nClone, Push and Pull need it. Install it now with winget? Windows will ask for administrator approval.$\r$\n$\r$\nChoose No to install Git yourself later." /SD IDNO IDYES smartide_git_install IDNO smartide_git_declined

smartide_git_declined:
  !insertmacro SmartideLogLine "[git] user declined install"
  Goto smartide_git_done

smartide_git_install:
  !insertmacro SmartideLogLine "[git] user accepted install"
  nsExec::ExecToStack 'cmd /C winget --version'
  Pop $0
  Pop $1
  StrCpy $1 $1 300
  !insertmacro SmartideLogLine "[git] winget --version exit=$0 output=$1"
  StrCmp $0 "0" 0 smartide_git_no_winget
  DetailPrint "Installing Git for Windows with winget..."
  nsExec::ExecToStack 'cmd /C winget install --id Git.Git -e --source winget --silent --accept-package-agreements --accept-source-agreements'
  Pop $0
  Pop $1
  StrCpy $1 $1 600
  !insertmacro SmartideLogLine "[git] winget install exit=$0 output=$1"
  StrCmp $0 "0" 0 smartide_git_failed
  IfFileExists "$PROGRAMFILES64\Git\cmd\git.exe" 0 +3
  !insertmacro SmartideLogLine "[git] installed at $PROGRAMFILES64\Git"
  Goto smartide_git_installed
  IfFileExists "$PROGRAMFILES\Git\cmd\git.exe" 0 +3
  !insertmacro SmartideLogLine "[git] installed at $PROGRAMFILES\Git"
  Goto smartide_git_installed
  !insertmacro SmartideLogLine "[git] winget returned 0 but git.exe was not found; PATH may need a restart"
smartide_git_installed:
  MessageBox MB_OK|MB_ICONINFORMATION "Git for Windows is installed." /SD IDOK
  Goto smartide_git_done

smartide_git_no_winget:
  !insertmacro SmartideLogLine "[git] winget not available"
  MessageBox MB_OK|MB_ICONEXCLAMATION "winget is not available on this PC. Install Git for Windows from https://git-scm.com/download/win, then restart SmartIDE." /SD IDOK
  Goto smartide_git_done

smartide_git_failed:
  !insertmacro SmartideLogLine "[git] winget install failed"
  MessageBox MB_OK|MB_ICONEXCLAMATION "Git could not be installed automatically. Install it from https://git-scm.com/download/win, then restart SmartIDE." /SD IDOK

smartide_git_done:
!macroend

!macro SmartideEnsurePython
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "if ((Get-Command py -ErrorAction SilentlyContinue) -or (@(Get-Command python -ErrorAction SilentlyContinue | Where-Object Source -notlike \"*WindowsApps*\").Count -gt 0) -or (Get-ChildItem \"$LOCALAPPDATA\Programs\Python\",\"$LOCALAPPDATA\Python\" -Filter python.exe -Recurse -ErrorAction SilentlyContinue)) { exit 0 }; exit 1"'
  Pop $0
  Pop $1
  !insertmacro SmartideLogLine "[python] detection exit=$0"
  StrCmp $0 "0" smartide_py_done
  !insertmacro SmartideLogLine "[python] not found; asking user"
  MessageBox MB_YESNO|MB_ICONQUESTION "Python 3 is not installed.$\r$\n$\r$\nRunning code cells and !pip install need it. Download and install Python 3.12 for this user now? (~25 MB, no admin rights needed.)$\r$\n$\r$\nChoose No to install Python yourself later." /SD IDNO IDYES smartide_py_install IDNO smartide_py_declined

smartide_py_declined:
  !insertmacro SmartideLogLine "[python] user declined install"
  Goto smartide_py_done

smartide_py_install:
  !insertmacro SmartideLogLine "[python] user accepted install"
  DetailPrint "Downloading Python 3.12 for Windows..."
  Delete "$TEMP\smartide-python-setup.exe"
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -UseBasicParsing -Uri \"https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe\" -OutFile \"$TEMP\smartide-python-setup.exe\""'
  Pop $0
  Pop $1
  StrCpy $1 $1 600
  !insertmacro SmartideLogLine "[python] download exit=$0 output=$1"
  StrCmp $0 "0" 0 smartide_py_failed
  IfFileExists "$TEMP\smartide-python-setup.exe" 0 smartide_py_failed
  DetailPrint "Installing Python 3.12 for the current user..."
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath \"$TEMP\smartide-python-setup.exe\" -ArgumentList \"/quiet\",\"InstallAllUsers=0\",\"PrependPath=1\",\"Include_launcher=1\",\"Include_pip=1\",\"Include_test=0\" -Wait"'
  Pop $0
  Pop $1
  StrCpy $1 $1 600
  !insertmacro SmartideLogLine "[python] installer exit=$0 output=$1"
  Delete "$TEMP\smartide-python-setup.exe"
  StrCmp $0 "0" 0 smartide_py_failed
  IfFileExists "$LOCALAPPDATA\Programs\Python\Python312\python.exe" 0 +3
  !insertmacro SmartideLogLine "[python] installed at $LOCALAPPDATA\Programs\Python\Python312"
  Goto smartide_py_installed
  !insertmacro SmartideLogLine "[python] installer returned 0 but Python312\python.exe was not found"
smartide_py_installed:
  MessageBox MB_OK|MB_ICONINFORMATION "Python 3.12 is installed." /SD IDOK
  Goto smartide_py_done

smartide_py_failed:
  !insertmacro SmartideLogLine "[python] automatic install failed"
  MessageBox MB_OK|MB_ICONEXCLAMATION "Python could not be installed automatically. Install Python 3 from https://www.python.org/downloads/windows/ and tick Add python.exe to PATH." /SD IDOK

smartide_py_done:
!macroend

!macro SmartideEnsureDocker
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "if ((Get-Command docker -ErrorAction SilentlyContinue) -or (Test-Path \"$PROGRAMFILES\Docker\Docker\resources\bin\docker.exe\") -or (Test-Path \"$PROGRAMFILES64\Docker\Docker\resources\bin\docker.exe\") -or (Test-Path \"$LOCALAPPDATA\Docker\Docker\resources\bin\docker.exe\")) { exit 0 }; exit 1"'
  Pop $0
  Pop $1
  !insertmacro SmartideLogLine "[docker] detection exit=$0"
  StrCmp $0 "0" smartide_docker_done
  !insertmacro SmartideLogLine "[docker] not found; asking user"
  MessageBox MB_YESNO|MB_ICONQUESTION "Docker Desktop is not installed.$\r$\n$\r$\nProjects that ship a Dockerfile or docker-compose.yml need it to build and run containers. Install Docker Desktop now with winget?$\r$\n$\r$\nIt is a large download (~600 MB), needs administrator approval and uses WSL2 (Windows may ask to enable it and restart). Choose No to install Docker yourself later." /SD IDYES IDYES smartide_docker_install IDNO smartide_docker_declined

smartide_docker_declined:
  !insertmacro SmartideLogLine "[docker] user declined install"
  Goto smartide_docker_done

smartide_docker_install:
  !insertmacro SmartideLogLine "[docker] user accepted install"
  nsExec::ExecToStack 'cmd /C winget --version'
  Pop $0
  Pop $1
  StrCpy $1 $1 300
  !insertmacro SmartideLogLine "[docker] winget --version exit=$0 output=$1"
  StrCmp $0 "0" 0 smartide_docker_no_winget
  DetailPrint "Installing Docker Desktop with winget (this can take several minutes)..."
  nsExec::ExecToStack 'cmd /C winget install --id Docker.DockerDesktop -e --source winget --silent --accept-package-agreements --accept-source-agreements'
  Pop $0
  Pop $1
  StrCpy $1 $1 600
  !insertmacro SmartideLogLine "[docker] winget install exit=$0 output=$1"
  StrCmp $0 "0" 0 smartide_docker_failed
  IfFileExists "$PROGRAMFILES\Docker\Docker\resources\bin\docker.exe" 0 +3
  !insertmacro SmartideLogLine "[docker] installed at $PROGRAMFILES\Docker"
  Goto smartide_docker_installed
  IfFileExists "$PROGRAMFILES64\Docker\Docker\resources\bin\docker.exe" 0 +3
  !insertmacro SmartideLogLine "[docker] installed at $PROGRAMFILES64\Docker"
  Goto smartide_docker_installed
  !insertmacro SmartideLogLine "[docker] winget returned 0 but docker.exe was not found yet"
smartide_docker_installed:
  MessageBox MB_OK|MB_ICONINFORMATION "Docker Desktop is installed.$\r$\n$\r$\nStart it once after installation so the engine is running; SmartIDE's Docker Build and Compose Up buttons use it." /SD IDOK
  Goto smartide_docker_done

smartide_docker_no_winget:
  !insertmacro SmartideLogLine "[docker] winget not available"
  MessageBox MB_OK|MB_ICONEXCLAMATION "winget is not available on this PC. Install Docker Desktop from https://www.docker.com/products/docker-desktop/, then restart SmartIDE." /SD IDOK
  Goto smartide_docker_done

smartide_docker_failed:
  !insertmacro SmartideLogLine "[docker] winget install failed"
  MessageBox MB_OK|MB_ICONEXCLAMATION "Docker Desktop could not be installed automatically. Install it from https://www.docker.com/products/docker-desktop/ (WSL2 is required), then restart SmartIDE." /SD IDOK

smartide_docker_done:
!macroend

!macro SmartideEnsureCloudflared
  nsExec::ExecToStack 'powershell -NoProfile -ExecutionPolicy Bypass -Command "if ((Get-Command cloudflared -ErrorAction SilentlyContinue) -or (Test-Path \"$LOCALAPPDATA\Microsoft\WinGet\Links\cloudflared.exe\") -or (Test-Path \"$PROGRAMFILES\cloudflared\cloudflared.exe\")) { exit 0 }; exit 1"'
  Pop $0
  Pop $1
  !insertmacro SmartideLogLine "[cloudflared] detection exit=$0"
  StrCmp $0 "0" smartide_cf_done
  !insertmacro SmartideLogLine "[cloudflared] not found; asking user"
  MessageBox MB_YESNO|MB_ICONQUESTION "Cloudflare Tunnel (cloudflared) is not installed.$\r$\n$\r$\nSmartIDE uses it for Share/Live sessions. SmartIDE can also download it on demand, but installing it now makes sharing work offline and starts faster. Install cloudflared with winget? (small download)" /SD IDYES IDYES smartide_cf_install IDNO smartide_cf_declined

smartide_cf_declined:
  !insertmacro SmartideLogLine "[cloudflared] user declined install"
  Goto smartide_cf_done

smartide_cf_install:
  !insertmacro SmartideLogLine "[cloudflared] user accepted install"
  nsExec::ExecToStack 'cmd /C winget --version'
  Pop $0
  Pop $1
  StrCpy $1 $1 300
  !insertmacro SmartideLogLine "[cloudflared] winget --version exit=$0 output=$1"
  StrCmp $0 "0" 0 smartide_cf_no_winget
  DetailPrint "Installing Cloudflare Tunnel with winget..."
  nsExec::ExecToStack 'cmd /C winget install --id Cloudflare.cloudflared -e --source winget --silent --accept-package-agreements --accept-source-agreements'
  Pop $0
  Pop $1
  StrCpy $1 $1 600
  !insertmacro SmartideLogLine "[cloudflared] winget install exit=$0 output=$1"
  StrCmp $0 "0" 0 smartide_cf_failed
  MessageBox MB_OK|MB_ICONINFORMATION "Cloudflare Tunnel is installed." /SD IDOK
  Goto smartide_cf_done

smartide_cf_no_winget:
  !insertmacro SmartideLogLine "[cloudflared] winget not available"
  MessageBox MB_OK|MB_ICONEXCLAMATION "winget is not available on this PC. SmartIDE will download cloudflared automatically the first time you start a Share session." /SD IDOK
  Goto smartide_cf_done

smartide_cf_failed:
  !insertmacro SmartideLogLine "[cloudflared] winget install failed"
  MessageBox MB_OK|MB_ICONEXCLAMATION "cloudflared could not be installed automatically. SmartIDE will try to download it when you start a Share session." /SD IDOK

smartide_cf_done:
!macroend

!macro customInstall
  !insertmacro SmartideLogOpen
  !insertmacro SmartideLogLine "=== SmartIDE ${VERSION} setup ==="
  !insertmacro SmartideLogLine "install dir: $INSTDIR"
  !insertmacro SmartideEnsureGit
  !insertmacro SmartideEnsurePython
  !insertmacro SmartideEnsureDocker
  !insertmacro SmartideEnsureCloudflared
  !insertmacro SmartideLogLine "=== setup finished ==="
  !insertmacro SmartideLogClose
!macroend
