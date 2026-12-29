#requires -Version 5.1
# Reproducible build script for src-tauri/nsis/shiba_hero_gif.dll (32-bit x86, zero CRT deps)
$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$outDll = Join-Path (Split-Path -Parent $scriptDir) 'shiba_hero_gif.dll'
$srcCpp = Join-Path $scriptDir 'shiba_hero_gif.cpp'
$defFile = Join-Path $scriptDir 'shiba_hero_gif.def'
$objFile = Join-Path $env:TEMP 'shiba_hero_gif.obj'

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) {
    throw 'Visual Studio C++ x86 build tools not found.'
}
$vcvars = Join-Path $vsPath 'VC\Auxiliary\Build\vcvarsamd64_x86.bat'
if (-not (Test-Path -LiteralPath $vcvars)) {
    $vcvars = Join-Path $vsPath 'VC\Auxiliary\Build\vcvars32.bat'
}

$cmd = "`"$vcvars`" && cl.exe /nologo /O2 /Os /GS- /EHs-c- /GR- /W4 /DUNICODE /D_UNICODE /c `"$srcCpp`" /Fo`"$objFile`" && link.exe /nologo /DLL /NODEFAULTLIB /ENTRY:DllMain /OPT:REF /OPT:ICF /SUBSYSTEM:WINDOWS,6.0 /DEF:`"$defFile`" `"$objFile`" /OUT:`"$outDll`" kernel32.lib user32.lib gdi32.lib ole32.lib gdiplus.lib && dumpbin /nologo /HEADERS /EXPORTS /IMPORTS `"$outDll`""
cmd.exe /c $cmd
if ($LASTEXITCODE -ne 0) {
    throw "Build failed with exit code $LASTEXITCODE"
}
Remove-Item -LiteralPath $objFile -ErrorAction SilentlyContinue
Remove-Item -LiteralPath ([System.IO.Path]::ChangeExtension($outDll, '.lib')) -ErrorAction SilentlyContinue
Remove-Item -LiteralPath ([System.IO.Path]::ChangeExtension($outDll, '.exp')) -ErrorAction SilentlyContinue
Write-Host "Built: $outDll ($((Get-Item -LiteralPath $outDll).Length) bytes)" -ForegroundColor Green
