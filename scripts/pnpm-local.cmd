@echo off
setlocal
set "ROOT=%~dp0.."
set "NODE_HOME=%ROOT%\.tools\node-v26.13.1-win-x64"
set "PNPM_HOME=%ROOT%\.tools\pnpm\node_modules\.bin"
if not exist "%NODE_HOME%\node.exe" (
  echo Install Node 26.13.1 or use the project-local toolchain documented in README.md.
  exit /b 1
)
if not exist "%PNPM_HOME%\pnpm.cmd" (
  echo Install pnpm 10.19.0 into .tools\pnpm.
  exit /b 1
)
set "PATH=%NODE_HOME%;%PNPM_HOME%;%PATH%"
pushd "%ROOT%"
call pnpm.cmd %*
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
