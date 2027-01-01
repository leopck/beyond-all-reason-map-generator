/**
 * Setup files for people who join a private server (see server/). Each one adds a second shortcut that
 * starts the normal Beyond All Reason with its own data folder, so the official game stays as it is.
 */

/** Where server/lib/BarServer/Downloads.pm answers. */
const DOWNLOAD_PORT = 8201;
/** The name of the shortcut and of the data folder. */
const SHORTCUT = 'BAR with friends';

export const JOIN_SYSTEMS = ['windows', 'linux'] as const;
export type JoinSystem = (typeof JOIN_SYSTEMS)[number];

export class JoinLinkError extends Error {
  override readonly name = 'JoinLinkError';
}

export interface ServerLink {
  /** Domain or IPv4 address. */
  readonly server: string;
  readonly key: string;
}

/**
 * Reads the part of a join link after #. Everything in it ends up in a script that people run, so
 * nothing but plain addresses and keys may pass.
 */
export function parseServerLink(hash: string): ServerLink {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  const server = fields.get('server') ?? '';
  const key = fields.get('key') ?? '';
  if (!/^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(server) || !/^[A-Za-z0-9]{8,64}$/.test(key)) {
    throw new JoinLinkError('This link is incomplete. Ask your friend to send it again.');
  }
  return { server, key };
}

export function checkPlayerName(name: string): string {
  const trimmed = name.trim();
  if (!/^[A-Za-z0-9_]{2,20}$/.test(trimmed)) throw new JoinLinkError('A player name has 2 to 20 letters, digits or _.');
  return trimmed;
}

/** What the lobby menu remembers between starts (LuaMenu/Config/IGL_data.lua in BYAR-Chobby). */
function createLobbySettings({ server, key }: ServerLink, player: string): string {
  return `return { ["Chili lobby"] = { userName = "${player}", password = "${key}", rememberPassword = true, `
    + `autoLogin = true, firstLoginEver = false, serverAddress = "${server}", serverPort = 8200 } }`;
}

export function createJoinFile(system: JoinSystem, link: ServerLink, player: string): { fileName: string; content: string } {
  const name = checkPlayerName(player);
  return system === 'windows'
    ? { fileName: 'join-bar-friends.bat', content: createWindowsFile(link, name) }
    : { fileName: 'join-bar-friends.sh', content: createLinuxFile(link, name) };
}

/** A batch file, which a double-click runs, that hands the rest of itself to PowerShell. */
function createWindowsFile(link: ServerLink, player: string): string {
  const lines = `@echo off
title ${SHORTCUT}
set "JOIN_FILE=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-Expression ((Get-Content -Raw -LiteralPath $env:JOIN_FILE) -split '(?m)^:: PowerShell\\r?$', 2)[1]"
if errorlevel 1 pause
exit /b
:: PowerShell
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$server = '${link.server}'
$data = Join-Path $env:LOCALAPPDATA '${SHORTCUT}'

# Looks in the list of installed apps, which the installer fills in at the end.
function Find-Bar {
  $entries = 'HKCU:', 'HKLM:' | ForEach-Object { "$_\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*" }
  Get-ItemProperty $entries -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayIcon -like '*Beyond-All-Reason.exe*' } |
    ForEach-Object { $_.DisplayIcon -replace ',\\d+$', '' } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}

function Install-Bar {
  Write-Host 'Downloading Beyond All Reason (about 100 MB).'
  $release = Invoke-RestMethod 'https://api.github.com/repos/beyond-all-reason/BYAR-Chobby/releases/latest'
  $asset = $release.assets | Where-Object { $_.name -like '*.exe' } | Select-Object -First 1
  $installer = Join-Path $env:TEMP $asset.name
  Invoke-WebRequest -UseBasicParsing $asset.browser_download_url -OutFile $installer
  Write-Host 'Installing it.'
  # BAR's installer 1.2988.0 crashes in about half of its silent runs (access violation in its System.dll).
  for ($i = 0; $i -lt 20 -and -not (Find-Bar); $i++) { Start-Process -FilePath $installer -ArgumentList '/S' -Wait }
  if (-not (Find-Bar)) {
    Write-Host 'Please click through the installer.'
    Start-Process -FilePath $installer -Wait
  }
  Remove-Item -LiteralPath $installer
}

# Both games use the same downloads, so nothing is stored twice.
function Share-Downloads($official) {
  foreach ($name in 'engine', 'games', 'maps', 'packages', 'pool', 'rapid') {
    $source = Join-Path $official $name
    $link = Join-Path $data $name
    New-Item -ItemType Directory -Force $source | Out-Null
    if (-not (Test-Path -LiteralPath $link)) { New-Item -ItemType Junction -Path $link -Target $source | Out-Null }
  }
}

# Graphics and keys start out as in the official game.
function Copy-GameSettings($official) {
  foreach ($name in 'springsettings.cfg', 'uikeys.txt', 'LuaUI\\Config') {
    $source = Join-Path $official $name
    $copy = Join-Path $data $name
    if (-not (Test-Path -LiteralPath $source) -or (Test-Path -LiteralPath $copy)) { continue }
    New-Item -ItemType Directory -Force (Split-Path $copy) | Out-Null
    Copy-Item -LiteralPath $source -Destination $copy -Recurse
  }
}

function Add-Shortcut($bar) {
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) '${SHORTCUT}.lnk'))
  $shortcut.TargetPath = $bar
  $shortcut.Arguments = "--write-path \`"$data\`""
  $shortcut.Save()
}

try {
  New-Item -ItemType Directory -Force $data | Out-Null
  try { Invoke-WebRequest -UseBasicParsing "http://\${server}:${DOWNLOAD_PORT}/launcher.json" -TimeoutSec 20 -OutFile (Join-Path $data 'config.json') }
  catch { throw "Your friend's server does not answer. Ask whether it is running, then open this file again." }
  $bar = Find-Bar
  if (-not $bar) { Install-Bar; $bar = Find-Bar }
  if (-not $bar) { throw 'Beyond All Reason could not be installed. Install it from https://www.beyondallreason.info and open this file again.' }
  while (Get-Process 'Beyond-All-Reason', 'spring' -ErrorAction SilentlyContinue) {
    Read-Host 'Beyond All Reason is running. Close it, then press Enter' | Out-Null
  }
  $official = Join-Path (Split-Path $bar) 'data'
  Share-Downloads $official
  Copy-GameSettings $official
  $lobby = Join-Path $data 'LuaMenu\\Config'
  New-Item -ItemType Directory -Force $lobby | Out-Null
  Set-Content -LiteralPath (Join-Path $lobby 'IGL_data.lua') -Encoding Ascii -Value '${createLobbySettings(link, player)}'
  Add-Shortcut $bar
  Start-Process -FilePath $bar -ArgumentList "--write-path \`"$data\`""
  Write-Host 'Done. Next time, use "${SHORTCUT}" on your desktop.'
} catch {
  Write-Host ''
  Write-Host $_.Exception.Message -ForegroundColor Yellow
  exit 1
}
`;
  return lines.replaceAll('\n', '\r\n');
}

function createLinuxFile(link: ServerLink, player: string): string {
  return `#!/usr/bin/env bash
# Adds "${SHORTCUT}" to your applications and starts it. Run it with: bash join-bar-friends.sh
set -euo pipefail
server='${link.server}'
state=\${XDG_STATE_HOME:-$HOME/.local/state}
data="$state/${SHORTCUT}"
programs="\${XDG_DATA_HOME:-$HOME/.local/share}/bar-with-friends"

find_official_data() {
  # BAR's launcher looks in the same places, in this order.
  local documents="$HOME/Documents"
  if command -v xdg-user-dir > /dev/null; then documents=$(xdg-user-dir DOCUMENTS); fi
  if [ -d "$documents/Beyond All Reason" ]; then echo "$documents/Beyond All Reason"
  else echo "$state/Beyond All Reason"; fi
}

find_bar() {
  find "$programs" "$HOME/Downloads" "$HOME/Applications" "$HOME/Games" "$HOME/Desktop" "$HOME/.local/bin" -maxdepth 2 \\
    -iname 'Beyond-All-Reason*.AppImage' -printf '%T@ %p\\n' 2> /dev/null | sort -rn | head -n 1 | cut -d ' ' -f 2- || true
}

install_bar() {
  echo 'Downloading Beyond All Reason (about 120 MB).'
  local url
  url=$(curl -fsSL https://api.github.com/repos/beyond-all-reason/BYAR-Chobby/releases/latest | grep -o 'https://[^"]*\\.AppImage' | head -n 1)
  curl -fL --progress-bar "$url" -o "$programs/Beyond-All-Reason.AppImage"
}

mkdir -p "$data" "$programs"
if ! curl -fsS --max-time 20 "http://$server:${DOWNLOAD_PORT}/launcher.json" -o "$data/config.json"; then
  echo "Your friend's server does not answer. Ask whether it is running, then run this again." >&2
  exit 1
fi
bar=$(find_bar)
if [ -z "$bar" ]; then install_bar; bar=$(find_bar); fi
chmod +x "$bar"

# Both games use the same downloads, so nothing is stored twice.
official=$(find_official_data)
for name in engine games maps packages pool rapid; do
  mkdir -p "$official/$name"
  [ -e "$data/$name" ] || ln -s "$official/$name" "$data/$name"
done
# Graphics and keys start out as in the official game.
mkdir -p "$data/LuaUI" "$data/LuaMenu/Config"
for name in springsettings.cfg uikeys.txt LuaUI/Config; do
  if [ -e "$official/$name" ] && [ ! -e "$data/$name" ]; then cp -r "$official/$name" "$data/$name"; fi
done
cat > "$data/LuaMenu/Config/IGL_data.lua" << 'END'
${createLobbySettings(link, player)}
END

applications="\${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$applications"
cat > "$applications/bar-with-friends.desktop" << END
[Desktop Entry]
Type=Application
Name=${SHORTCUT}
Exec="$bar" --write-path "$data"
Categories=Game;
END
echo 'Starting. Next time, use "${SHORTCUT}" in your applications.'
exec "$bar" --write-path "$data"
`;
}
