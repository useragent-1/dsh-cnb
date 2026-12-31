// Included by openrung-windows.js in the PowerShell supervisor. The CLI sets
// the WinINet registry values, but an auto-configuration script or automatic
// detection can still take precedence. Work on this user's LAN connection only.
public sealed class DshWinInet {
    const int PerConnection = 75, Direct = 1, Proxy = 2, AutoUrl = 4, AutoDetect = 8;
    const string Endpoint = "127.0.0.1:17890";
    const string Bypass = "localhost;127.*;[::1];10.*;192.168.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;<local>";
    [StructLayout(LayoutKind.Sequential)]
    struct OptionList {
        public int size;
        public IntPtr connection;
        public int count, error;
        public IntPtr options;
    }
    // INTERNET_PER_CONN_OPTIONW is DWORD + padded 8-byte union on Win64.
    [StructLayout(LayoutKind.Sequential)]
    struct Option {
        public int kind;
        public IntPtr value;
    }
    [DllImport("wininet.dll", SetLastError=true)]
    static extern bool InternetQueryOptionW(IntPtr h, int option, ref OptionList data, ref int size);
    [DllImport("wininet.dll", SetLastError=true)]
    static extern bool InternetSetOptionW(IntPtr h, int option, ref OptionList data, int size);
    [DllImport("wininet.dll", SetLastError=true)]
    static extern bool InternetSetOptionW(IntPtr h, int option, IntPtr data, int size);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr ptr);

    int flags;
    string server, bypass, pac;
    public bool SameServer(DshWinInet other) {
        return (server ?? "") == (other.server ?? "") && (pac ?? "") == (other.pac ?? "");
    }
    public bool SameAs(DshWinInet other) {
        return SameServer(other) && flags == other.flags && (bypass ?? "") == (other.bypass ?? "");
    }
    public bool Ours { get { return (flags & Proxy) != 0 && server == Endpoint; } }
    public bool Active { get { return Ours && (flags & (AutoUrl | AutoDetect)) == 0; } }

    public static DshWinInet Read() {
        var result = new DshWinInet();
        // FLAGS_UI reflects the user's choice even when WPAD has failed.
        try { result.Transfer(false); }
        catch (System.ComponentModel.Win32Exception ex) {
            if (ex.NativeErrorCode != 87) throw;
            result.Transfer(false, true);
        }
        return result;
    }
    public static void Activate() {
        new DshWinInet { flags = Direct | Proxy, server = Endpoint, bypass = Bypass }.Write();
    }
    public void Write() {
        Transfer(true);
        InternetSetOptionW(IntPtr.Zero, 95, IntPtr.Zero, 0);
        InternetSetOptionW(IntPtr.Zero, 39, IntPtr.Zero, 0);
        InternetSetOptionW(IntPtr.Zero, 37, IntPtr.Zero, 0);
    }
    void Transfer(bool write, bool legacy = false) {
        if (IntPtr.Size != 8) throw new PlatformNotSupportedException();
        var options = new Option[4];
        var pinned = GCHandle.Alloc(options, GCHandleType.Pinned);
        bool ok = false;
        try {
            var list = new OptionList {
                size = Marshal.SizeOf(typeof(OptionList)), count = 4,
                options = pinned.AddrOfPinnedObject()
            };
            options[0].kind = write || legacy ? 1 : 10;
            for (int i = 1; i <= 3; ++i) options[i].kind = i + 1;
            if (write) {
                options[0].value = new IntPtr(flags);
                options[1].value = Marshal.StringToHGlobalUni(server ?? "");
                options[2].value = Marshal.StringToHGlobalUni(bypass ?? "");
                options[3].value = Marshal.StringToHGlobalUni(pac ?? "");
                ok = InternetSetOptionW(IntPtr.Zero, PerConnection, ref list, list.size);
            } else {
                int size = list.size;
                ok = InternetQueryOptionW(IntPtr.Zero, PerConnection, ref list, ref size);
                if (ok) {
                    flags = options[0].value.ToInt32();
                    server = Marshal.PtrToStringUni(options[1].value);
                    bypass = Marshal.PtrToStringUni(options[2].value);
                    pac = Marshal.PtrToStringUni(options[3].value);
                }
            }
            if (!ok) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        } finally {
            for (int i = 1; i <= 3; ++i) {
                if (write) Marshal.FreeHGlobal(options[i].value);
                else if (ok) GlobalFree(options[i].value);
            }
            pinned.Free();
        }
    }

    public static bool RoutesThroughListener() {
        if (!Read().Active) return false;
        var system = System.Net.WebRequest.GetSystemWebProxy();
        foreach (var url in new [] { "https://example.com/", "http://example.com/" }) {
            var uri = new Uri(url);
            var dest = system.GetProxy(uri);
            if (system.IsBypassed(uri) || dest == null || dest.Authority != Endpoint) return false;
        }
        return true;
    }
}
