import { readFileSync } from 'node:fs'

// Windows has no SIGINT for Node child processes. A detached process may not
// have a console at all, so attaching to its PID after the fact is unreliable.
// Hold an isolated console for the official CLI. EOF on the parent pipe also
// requests cleanup if the DSH desktop process is closed unexpectedly.
export const windowsSupervisor = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

${readFileSync(new URL('./openrung-wininet.cs', import.meta.url), 'utf8')}

public static class DshOpenRungConsole {
    static void Report(Stream pipe, string line) {
        try {
            var data = System.Text.Encoding.ASCII.GetBytes("\nDSH_WININET " + line + "\n");
            pipe.Write(data, 0, data.Length);
            pipe.Flush();
        } catch (IOException) { /* DSH closed; still restore the proxy. */ }
    }

    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll")] static extern bool AllocConsole();
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int show);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool ignore);
    [DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint code, uint group);

    public static int Run(string path, string country) {
        var input = Console.OpenStandardInput();
        var output = Console.OpenStandardOutput();
        var error = Console.OpenStandardError();
        DshWinInet before;
        try { before = DshWinInet.Read(); }
        catch { Report(error, "snapshot_failed"); return 1; }
        FreeConsole();
        if (!AllocConsole()) throw new InvalidOperationException("No private console");
        ShowWindow(GetConsoleWindow(), 0);
        try {
            var args = "connect -headless";
            if (!String.IsNullOrEmpty(country)) args += " -relay-country " + country;
            var start = new ProcessStartInfo(path, args) {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = true
            };
            using (var proc = Process.Start(start)) {
                // Only the supervisor should ignore Ctrl+C, after child creation.
                SetConsoleCtrlHandler(IntPtr.Zero, true);
                var stdout = proc.StandardOutput.BaseStream.CopyToAsync(output);
                var stderr = proc.StandardError.BaseStream.CopyToAsync(error);
                var stop = Task.Run(() => input.ReadByte());
                bool activated = false;
                DshWinInet changedByUser = null;
                while (!proc.WaitForExit(100)) {
                    if (!stop.IsCompleted) continue;
                    int command = stop.IsFaulted ? -1 : stop.Result;
                    if (command == 'A' || command == 'Q') {
                        // Only initial connect or an explicit repair may change
                        // settings. Periodic checks never fight another client.
                        try {
                            if (command == 'A' && !DshWinInet.RoutesThroughListener()) {
                                activated = true;
                                DshWinInet.Activate();
                            }
                            Report(error, DshWinInet.RoutesThroughListener() ? "active" : "inactive");
                        } catch { Report(error, "unavailable"); }
                        stop = Task.Run(() => input.ReadByte());
                        continue;
                    }
                    try {
                        var current = DshWinInet.Read();
                        if (!current.Ours) changedByUser = current;
                    } catch { }
                    if (GenerateConsoleCtrlEvent(0, 0)) {
                        proc.WaitForExit();
                        break;
                    }
                    System.Threading.Thread.Sleep(500);
                }
                // The CLI normally restores the registry on Ctrl+C. Also undo
                // our per-connection flags and preserve later user changes.
                try {
                    var current = DshWinInet.Read();
                    if (changedByUser != null && !current.SameAs(changedByUser)) changedByUser.Write();
                    else if (current.Ours || (activated && current.SameServer(before))) before.Write();
                } catch { Report(error, "restore_failed"); }
                Task.WaitAll(stdout, stderr);
                return proc.ExitCode;
            }
        } finally { FreeConsole(); }
    }
}
'@
exit [DshOpenRungConsole]::Run($env:DSH_OPENRUNG_BINARY, $env:DSH_OPENRUNG_REGION)
`

export function windowsLaunch(bin, country, env) {
  return {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsSupervisor],
    options: {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, DSH_OPENRUNG_BINARY: bin, DSH_OPENRUNG_REGION: country },
    },
  }
}

// Control bytes go to the private supervisor, never to OpenRung. Don't let
// a late reply from an earlier probe certify a later connection.
export function windowsRoute(child) {
  const queue = []
  child.once('close', () => {
    for (const finish of queue.splice(0)) finish('unavailable')
  })
  return {
    observe(line) {
      const match = /^DSH_WININET (active|inactive|unavailable)$/.exec(line)
      if (match) queue.shift()?.(match[1])
    },
    check(activate) {
      if (!child.stdin.writable || queue.length >= 2) return Promise.resolve('unavailable')
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve('unavailable'), 7000)
        queue.push(result => { clearTimeout(timer); resolve(result) })
        child.stdin.write(activate ? 'A' : 'Q')
      })
    },
  }
}

// Check the same proxy Windows supplies to applications. Never report a
// direct request as an OpenRung exit IP if the setting changed since polling.
const windowsRequest = (url, readIp) => String.raw`
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$url = [Uri]'${url}'
$request = [Net.WebRequest]::Create($url)
$request.Timeout = 9000
$request.ReadWriteTimeout = 9000
$request.AllowAutoRedirect = $false
$request.Proxy = [Net.WebRequest]::GetSystemWebProxy()
if ($request.Proxy.IsBypassed($url) -or $request.Proxy.GetProxy($url).Authority -ne '127.0.0.1:17890') {
    throw 'Windows proxy changed'
}
$response = $request.GetResponse()
try {
    if ([int]$response.StatusCode -ne 200) { throw 'HTTP error' }
    ${readIp ? '$reader = New-Object IO.StreamReader($response.GetResponseStream()); $reader.ReadToEnd()' : 'Write-Output "verified"'}
} finally { $response.Close() }
`

export const exitTraceUrl = 'https://www.cloudflare.com/cdn-cgi/trace'
export const exitIpUrl = 'https://api.ipify.org/'
export const windowsExitIp = windowsRequest(exitTraceUrl, true)
export const windowsIpFallback = windowsRequest(exitIpUrl, true)
export const windowsChecks = ['https://example.com/', 'https://www.cloudflare.com/robots.txt'].map(url => windowsRequest(url, false))
