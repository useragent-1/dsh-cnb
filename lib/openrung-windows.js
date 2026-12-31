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

public static class DshOpenRungConsole {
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
                while (!proc.WaitForExit(150)) {
                    if (!stop.IsCompleted) continue;
                    if (GenerateConsoleCtrlEvent(0, 0)) {
                        proc.WaitForExit();
                        break;
                    }
                    System.Threading.Thread.Sleep(500);
                }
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
