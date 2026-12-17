@echo off
title Hotspot Marketing - Instalador Windows
echo ===================================================
echo   Hotspot Marketing - Instalacao Local (Windows)
echo ===================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERRO] Node.js nao encontrado!
  echo Baixe e instale o Node.js LTS em: https://nodejs.org/
  pause
  exit /b 1
)

if not exist ".env" (
  echo Criando arquivo .env a partir de .env.example...
  copy .env.example .env >nul
)

echo Instalando dependencias...
call npm.cmd install
if %errorlevel% neq 0 (
  echo [ERRO] Falha ao instalar dependencias.
  pause
  exit /b 1
)

echo Compilando projeto...
call npm.cmd run build
if %errorlevel% neq 0 (
  echo [ERRO] Falha ao compilar TypeScript.
  pause
  exit /b 1
)

echo.
echo [OK] Instalacao concluida!
echo Agora execute "iniciar-windows.bat" para ligar o servidor.
pause
