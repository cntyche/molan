@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.12 or newer is required: https://nodejs.org/
  goto fail
)
if not exist "node_modules\playwright-core\package.json" (
  call npm.cmd install --ignore-scripts --no-fund --no-audit
  if errorlevel 1 goto fail
)
if /i "%~1"=="--prepare" (
  node.exe setup.mjs --prepare
  if errorlevel 1 exit /b 1
  exit /b 0
)
node.exe setup.mjs
if errorlevel 1 goto fail
pause
exit /b 0
:fail
echo Setup failed. See the error above.
pause
exit /b 1
