import { wrapInlineStage } from './provision.js'
import { testUrls, countryCode, release, hashes, version, proxyPort } from './openrung.js'

const http = 'http://127.0.0.1:' + proxyPort
const socks = 'socks5h://127.0.0.1:' + proxyPort
const bypass = 'localhost,127.0.0.1,::1,cnb.cool,.cnb.cool,.cnb.run,.cnb.local'
export const proxyEnv = Object.fromEntries(Object.entries({
  HTTP_PROXY: http, HTTPS_PROXY: http, ALL_PROXY: socks, NO_PROXY: bypass,
}).flatMap(([key, value]) => [[key, value], [key.toLowerCase(), value]]))

function checkProxy(endpoint) {
  return `for url in ${testUrls.join(' ')}; do
  status=$(curl -q -fsS --max-time 8 --noproxy '' --proxy "${endpoint}" -o /dev/null -w '%{http_code}' "$url") || continue
  if [ "$status" = 200 ]; then exit 0; fi
done
exit 1`
}

export function vpnTrial(country) {
  // An api_trigger build uses a fresh home, no persistent service or Git write.
  const lines = [
    'set -eu',
    'export HOME="$(mktemp -d)"',
    'trap \'rm -rf "$HOME"\' EXIT',
    'echo DSH_VPN_TRIAL_START',
    vpnStage(country, false),
    'trap \'kill -TERM "$(cat "$HOME/.dsh/openrung/cloud-' + version + '/pid")" 2>/dev/null || true; rm -rf "$HOME"\' EXIT',
    'echo DSH_VPN_HTTP_OK',
    'if (\n' + checkProxy(socks) + '\n); then echo DSH_VPN_SOCKS_OK; else echo DSH_VPN_SOCKS_FAILED; exit 1; fi',
  ]
  return wrapInlineStage('OpenRung proxy test', lines)
    .replace('    - stages:', '    - runner:\n        cpus: 2\n      docker:\n        image: cnbcool/default-dev-env:latest\n      stages:')
}

function installUnix(os) {
  return `set -eu
umask 077
case "$(uname -m)" in
  x86_64|amd64) arch=amd64; sha=${hashes[os + '-amd64']} ;;
  aarch64|arm64) arch=arm64; sha=${hashes[os + '-arm64']} ;;
  *) echo "OpenRung: unsupported architecture" >&2; exit 1 ;;
esac
dir="$HOME/.dsh/openrung/cloud-${version}"; mkdir -p "$dir"; cd "$dir"
stem="openrung-client-${os}-$arch"
check() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f1; }
tmp=$(mktemp -d "$dir/tmp.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
if [ ! -f "$stem.tar.gz" ] || [ "$(check "$stem.tar.gz")" != "$sha" ]; then
  echo DSH_VPN_DOWNLOAD
  if ! curl -q -fsSL --proto '=https' --max-time 60 "${release}/$stem.tar.gz" -o "$tmp/archive" || [ "$(check "$tmp/archive")" != "$sha" ]; then
    case "$stem" in
      openrung-client-linux-amd64) asset=720998570 ;;
      openrung-client-linux-arm64) asset=720998568 ;;
      openrung-client-darwin-amd64) asset=720998572 ;;
      openrung-client-darwin-arm64) asset=720998576 ;;
      *) exit 1 ;;
    esac
    curl -q -fsSL --proto '=https' --max-time 60 -H 'Accept: application/octet-stream' "https://api.github.com/repos/openrung/openrung/releases/assets/$asset" -o "$tmp/archive"
  fi
  [ "$(check "$tmp/archive")" = "$sha" ] || { echo "OpenRung SHA-256 mismatch" >&2; exit 1; }
  mv "$tmp/archive" "$stem.tar.gz"
fi
tar -xzf "$stem.tar.gz" -C "$tmp" "$stem/openrung-client"
chmod 700 "$tmp/$stem/openrung-client"
mv "$tmp/$stem/openrung-client" ./openrung-client
export OPENRUNG_PROXY_PORT=${proxyPort}
echo DSH_VPN_INSTALL_OK`
}

const unset = 'unset ' + Object.keys(proxyEnv).join(' ')
const active = 'pid=$(cat pid 2>/dev/null) && [[ "$pid" =~ ^[0-9]+$ ]] && [ "$(readlink "/proc/$pid/exe")" = "$PWD/openrung-client" ]'
export function vpnStage(country, job = true) {
  const code = countryCode(country)
  return `bash <<'DSH_OPENRUNG'
set -eu
${job ? unset : ':'}
dir="$HOME/.dsh/openrung/cloud-${version}"
if [ -d "$dir" ] && (cd "$dir" && ${active}); then
  echo "OpenRung already running, disconnect it first" >&2; exit 1
fi
${installUnix('linux')}
if (echo >/dev/tcp/127.0.0.1/${proxyPort}) 2>/dev/null; then echo "Port ${proxyPort} busy" >&2; exit 1; fi
nohup env -i PATH="$PATH" HOME="$HOME" OPENRUNG_PROXY_PORT="$OPENRUNG_PROXY_PORT" ./openrung-client connect -headless${code ? ' -relay-country ' + code : ''} >client.log 2>&1 </dev/null &
pid=$!
echo "$pid" >pid
for i in {1..90}; do
  if ! kill -0 "$pid" 2>/dev/null; then
    if grep -qiE 'connection refused|network is unreachable|no route to host' client.log; then echo DSH_VPN_REFUSED
    elif grep -qiE 'handshake|certificate' client.log; then echo DSH_VPN_TLS_FAILED
    else echo DSH_VPN_CONNECT_FAILED; fi
    echo "OpenRung exited, check $dir/client.log" >&2; exit 1
  fi
  if grep '^status: ' client.log | tail -1 | grep -Eq '^status: connected( |$)' && (echo >/dev/tcp/127.0.0.1/${proxyPort}) 2>/dev/null; then
    if (
${checkProxy(http)}
    ); then
      echo "OpenRung ready on 127.0.0.1:${proxyPort}"; exit 0
    fi
    echo DSH_VPN_HTTP_FAILED >&2
    kill -TERM "$pid" || true
    exit 1
  fi
  sleep 1
done
kill -TERM "$pid" || true
echo "OpenRung connection timed out" >&2
exit 1
DSH_OPENRUNG`
}

function unixDevice(os, args) {
  return `(
${installUnix(os)}
./openrung-client ${args} | while IFS= read -r line; do
  printf '%s\\n' "$line"
  case "$line" in
    "status: connected"*)
      if (
${checkProxy(http)}
      ); then echo "HTTPS verified via HTTP proxy at 127.0.0.1:${proxyPort}"
      else echo "HTTPS test did not pass. Check the relay or press Ctrl+C to disconnect."; fi
      ;;
  esac
done
)`
}

export function vpnCommands({ country } = {}) {
  const code = countryCode(country)
  const args = 'connect -headless' + (code ? ' -relay-country ' + code : '')
  const windows = String.raw`& {
  $ErrorActionPreference = 'Stop'
  $dir = Join-Path $env:LOCALAPPDATA 'DSH/OpenRung/${version}'
  New-Item -Path $dir -ItemType Directory -Force | Out-Null
  $zip = Join-Path $dir 'client.zip'
  Invoke-WebRequest -UseBasicParsing '${release}/openrung-client-windows-amd64.zip' -OutFile $zip
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne '${hashes['windows-amd64']}') { throw 'SHA-256 mismatch' }
  Expand-Archive -Path $zip -DestinationPath $dir -Force
  $previous = $env:OPENRUNG_PROXY_PORT
  $oldBypass = $env:NO_PROXY
  try {
    $env:OPENRUNG_PROXY_PORT = '${proxyPort}'
    & "$dir\openrung-client-windows-amd64\openrung-client.exe" ${args} | ForEach-Object {
      Write-Host $_
      if ($_ -match '^status: connected') {
        $verified = $false
        try {
          $env:NO_PROXY = $null
          foreach ($url in @('${testUrls.join("','")}')) {
            $status = curl.exe -q -fsS --max-time 8 --proxy '${http}' -o NUL -w '%{http_code}' $url
            if ($LASTEXITCODE -eq 0 -and $status -eq '200') { $verified = $true; break }
          }
        } finally { $env:NO_PROXY = $oldBypass }
        if ($verified) { Write-Host 'HTTPS verified via HTTP proxy at 127.0.0.1:${proxyPort}' -ForegroundColor Green }
        else { Write-Warning 'HTTPS test did not pass. Check the relay or press Ctrl+C to disconnect.' }
      }
    }
  } finally { $env:OPENRUNG_PROXY_PORT = $previous; $env:NO_PROXY = $oldBypass }
}`
  return {
    windows,
    mac: unixDevice('darwin', args),
    linux: unixDevice('linux', args),
    start: 'if ' + vpnStage(code, false) + '\nthen\n  export ' + Object.entries(proxyEnv).map(([key, value]) => key + '=' + value).join(' ') + '\nfi',
    stop: `(cd "$HOME/.dsh/openrung/cloud-${version}" && ${active} && kill -TERM "$pid")\n${unset}`,
  }
}
