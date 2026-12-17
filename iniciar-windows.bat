@echo off
title Hotspot Marketing - Servidor Local
echo ===================================================
echo   Hotspot Marketing - Servidor Iniciado
echo ===================================================
echo.

if not exist "dist\server.js" (
  echo Compilando projeto pela primeira vez...
  call npm.cmd run build
)

echo Portal Padrao:  http://localhost:3000/portal
echo Painel Admin:   http://localhost:3000/admin
echo Super Admin:    http://localhost:3000/superadmin
echo.
echo Pressione CTRL+C para parar o servidor.
echo.

node dist\server.js
pause
