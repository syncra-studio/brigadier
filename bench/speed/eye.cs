// The speed bench's hands and eyes on Windows: it presses real keys, clicks, and reads the screen's pixels, so every
// app is timed the same way from outside. One command a line on stdin, one JSON answer a line on stdout. Times are
// nanoseconds of the machine's own counter, the one Node's process.hrtime reads. Built by setup.ps1 with Windows' csc.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

static class Eye {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public MIX u; }
  [StructLayout(LayoutKind.Explicit)] struct MIX { [FieldOffset(0)] public MOUSE m; [FieldOffset(0)] public KEY k; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSE { public int x, y; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEY { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32")] static extern bool EnumWindows(Each f, IntPtr p);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32")] static extern bool ShowWindow(IntPtr h, int how);
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32")] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenProcess(uint a, bool b, uint pid);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int f, StringBuilder s, ref int n);
  [StructLayout(LayoutKind.Sequential)] struct MEM { public uint cb, faults; public UIntPtr peakWs, ws, a, b, c, d, pagefile, peakPagefile, priv, privWs; public ulong shared; }
  [DllImport("kernel32", EntryPoint = "K32GetProcessMemoryInfo", SetLastError = true)] static extern bool GetProcessMemoryInfo(IntPtr h, ref MEM m, uint n);
  [DllImport("kernel32")] static extern bool GetProcessTimes(IntPtr h, out long made, out long gone, out long kernel, out long user);
  [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr h, uint code);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct ENTRY { public uint size, usage, pid; public IntPtr heap; public uint module, threads, parent; public int pri; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe; }
  [DllImport("kernel32")] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint pid);
  [DllImport("kernel32", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool Process32First(IntPtr h, ref ENTRY e);
  [DllImport("kernel32", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Process32Next(IntPtr h, ref ENTRY e);
  [DllImport("ntdll")] static extern int NtSetSystemInformation(int c, ref int v, int n);
  [DllImport("ntdll")] static extern int RtlAdjustPrivilege(int p, bool on, bool thread, out bool was);

  static long Now() { return (long)(Stopwatch.GetTimestamp() * (1e9 / Stopwatch.Frequency)); }
  static string Q(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s) if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < 32) b.Append(' '); else b.Append(c);
    return b.Append('"').ToString();
  }
  static string PathOf(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return "";
    var s = new StringBuilder(1024); int n = 1024;
    bool ok = QueryFullProcessImageName(h, 0, s, ref n); CloseHandle(h);
    return ok ? s.ToString() : "";
  }

  // Every process that runs from the bench's own folder, and all they started. The bench runs one app at a time, so
  // these are that app's. A parent younger than its child is a reused number, not its parent.
  static Dictionary<uint, ENTRY> Ours() {
    var all = new Dictionary<uint, ENTRY>(); var born = new Dictionary<uint, long>(); var ours = new Dictionary<uint, ENTRY>();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0); var e = new ENTRY { size = (uint)Marshal.SizeOf(typeof(ENTRY)) };
    for (bool ok = Process32First(snap, ref e); ok; ok = Process32Next(snap, ref e)) all[e.pid] = e;
    CloseHandle(snap);
    foreach (var p in all.Values) {
      IntPtr h = OpenProcess(0x1000, false, p.pid); if (h == IntPtr.Zero) continue;
      long made, gone, k, u; GetProcessTimes(h, out made, out gone, out k, out u); CloseHandle(h); born[p.pid] = made;
      string path = PathOf(p.pid).ToLowerInvariant();
      if (path.StartsWith("c:\\brigadier-bench\\") && !path.EndsWith("\\eye.exe")) ours[p.pid] = p;
    }
    for (int was = -1; was != ours.Count;) { was = ours.Count; foreach (var p in all.Values) if (!ours.ContainsKey(p.pid) && ours.ContainsKey(p.parent) && born.ContainsKey(p.pid) && born[p.parent] <= born[p.pid]) ours[p.pid] = p; }
    return ours;
  }

  // Input goes only to the window under test: with any other in front, nothing is sent.
  static IntPtr target;
  static void Mine() { if (target == IntPtr.Zero || GetForegroundWindow() != target) { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); throw new Exception("another window is in front: " + PathOf(pid)); }; }
  // Windows lets a process take the front only just after a key, so a bare Alt goes first; it types nothing. A Start
  // menu left open keeps the front whatever is asked, so Escape closes it.
  static void Front() {
    IntPtr h = GetForegroundWindow(); if (h == target) return;
    uint pid; GetWindowThreadProcessId(h, out pid); string by = PathOf(pid);
    ushort k = (ushort)(by.EndsWith("SearchHost.exe") || by.EndsWith("StartMenuExperienceHost.exe") ? 0x1B : 0x12);
    SendInput(2, new[] { K(k, 0, 0), K(k, 0, 2) }, Marshal.SizeOf(typeof(INPUT))); SetForegroundWindow(target);
  }
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT { type = 1 }; i.u.k = new KEY { vk = vk, scan = scan, flags = flags }; return i; }
  static long Send(List<INPUT> l) { Mine(); long t = Now(); SendInput((uint)l.Count, l.ToArray(), Marshal.SizeOf(typeof(INPUT))); return t; }
  static long Chord(string keys) {
    var l = new List<INPUT>(); var vks = Array.ConvertAll(keys.Split('+'), k => Convert.ToUInt16(k, 16));
    foreach (var v in vks) l.Add(K(v, 0, 0));
    Array.Reverse(vks);
    foreach (var v in vks) l.Add(K(v, 0, 2));
    return Send(l);
  }
  static long Text(string s) { var l = new List<INPUT>(); foreach (char c in s) { l.Add(K(0, c, 4)); l.Add(K(0, c, 6)); } return Send(l); }
  static long Click(int x, int y) {
    Mine(); SetCursorPos(x, y);
    var d = new INPUT { type = 0 }; d.u.m.flags = 2; var u = new INPUT { type = 0 }; u.u.m.flags = 4;
    return Send(new List<INPUT> { d, u });
  }

  static Bitmap Grab(Rectangle r) {
    var b = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppRgb);
    using (var g = Graphics.FromImage(b)) g.CopyFromScreen(r.X, r.Y, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
    return b;
  }
  static Rectangle Win() { RECT r; GetWindowRect(target, out r); return Rectangle.FromLTRB(r.L, r.T, r.R, r.B); }
  static int[] Pixels(Rectangle r) {
    using (var b = Grab(r)) {
      var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
      var p = new int[b.Width * b.Height]; Marshal.Copy(d.Scan0, p, 0, p.Length); b.UnlockBits(d); return p;
    }
  }
  // The coloured squares the bench types and the stand-in server answers with, by hue, as each app's own font draws them.
  static bool Is(char c, int p) {
    int r = p >> 16 & 255, g = p >> 8 & 255, b = p & 255;
    switch (c) {
      case 'r': return r > 180 && g < 95 && b > 40 && b < 140;
      case 'g': return g > 150 && r < 95 && b < 150 && g - b > 30;
      case 'b': return b > 180 && r < 60 && g < 160;
      default: return r > 110 && r < 210 && b > 190 && g < 155 && b - r > 35 && b - g > 60;
    }
  }
  static int Count(char c, Rectangle r, out Rectangle box) {
    var p = Pixels(r); int n = 0, x0 = r.Width, y0 = r.Height, x1 = 0, y1 = 0;
    for (int i = 0; i < p.Length; i++) if (Is(c, p[i])) { n++; int x = i % r.Width, y = i / r.Width; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    box = n == 0 ? Rectangle.Empty : Rectangle.FromLTRB(r.X + x0, r.Y + y0, r.X + x1 + 1, r.Y + y1 + 1);
    return n;
  }
  // Where replies show in every app: above the composer, whose buttons can have a square's colour.
  static Rectangle Chat() { var w = Win(); return new Rectangle(w.X, w.Y + 50, w.Width, 675); }
  static string Box(Rectangle b) { return "[" + b.X + "," + b.Y + "," + b.Width + "," + b.Height + "]"; }

  static string Do(string line) {
    int sp = line.IndexOf(' '); string verb = sp < 0 ? line : line.Substring(0, sp), rest = sp < 0 ? "" : line.Substring(sp + 1);
    var a = rest.Split(' ');
    switch (verb) {
      // window <seconds> <exe path's start>: waits for its first visible window of a real size
      case "window": {
        double s = double.Parse(a[0]); string want = rest.Substring(a[0].Length + 1).ToLowerInvariant(); long end = Now() + (long)(s * 1e9);
        while (Now() < end) {
          IntPtr got = IntPtr.Zero;
          EnumWindows((h, _) => { uint pid; RECT r; if (!IsWindowVisible(h)) return true; GetWindowRect(h, out r); if (r.R - r.L < 300 || r.B - r.T < 200) return true; GetWindowThreadProcessId(h, out pid); if (!PathOf(pid).ToLowerInvariant().StartsWith(want)) return true; got = h; return false; }, IntPtr.Zero);
          if (got != IntPtr.Zero) { target = got; uint pid; GetWindowThreadProcessId(got, out pid); var t = new StringBuilder(200); GetWindowText(got, t, 200); return "\"at\":" + Now() + ",\"hwnd\":" + got + ",\"pid\":" + pid + ",\"title\":" + Q(t.ToString()) + ",\"box\":" + Box(Win()); }
          Thread.Sleep(5);
        }
        throw new Exception("no window");
      }
      case "use": target = new IntPtr(long.Parse(a[0])); return "\"box\":" + Box(Win());
      case "place": ShowWindow(target, 9); SetWindowPos(target, IntPtr.Zero, int.Parse(a[0]), int.Parse(a[1]), int.Parse(a[2]), int.Parse(a[3]), 0x0044); return "\"box\":" + Box(Win());
      case "hide": ShowWindow(target, 6); return "\"at\":" + Now();
      case "front": for (int i = 0; i < 20 && GetForegroundWindow() != target; i++) { Front(); Thread.Sleep(50); } Mine(); return "\"at\":" + Now();
      case "close": PostMessage(target, 0x10, IntPtr.Zero, IntPtr.Zero); return "\"at\":" + Now();
      case "key": return "\"at\":" + Chord(a[0]);
      case "text": return "\"at\":" + Text(rest);
      case "click": return "\"at\":" + Click(int.Parse(a[0]), int.Parse(a[1]));
      case "count": { Rectangle b; int n = Count(a[0][0], Chat(), out b); return "\"n\":" + n + ",\"box\":" + Box(b); }
      // see <colour> <pixels> <seconds>: the first frame with at least that many pixels of the colour
      case "see": {
        int need = int.Parse(a[1]), looks = 0; long end = Now() + (long)(double.Parse(a[2]) * 1e9); var w = Chat();
        while (Now() < end) { Rectangle b; long t0 = Now(); int n = Count(a[0][0], w, out b); looks++; if (n >= need) return "\"at\":" + Now() + ",\"n\":" + n + ",\"box\":" + Box(b) + ",\"look_ms\":" + ((Now() - t0) / 1e6).ToString("0.0", System.Globalization.CultureInfo.InvariantCulture); }
        throw new Exception("not seen: " + rest);
      }
      // ready <colour> <x> <y> <seconds>: types a square every 60 ms until one shows, with a click there every 600 ms:
      // closer together two clicks are a double-click, which enlarges a window whose opening screen can be dragged
      case "ready": {
        long end = Now() + (long)(double.Parse(a[3]) * 1e9), next = 0, click = 0; int x = int.Parse(a[1]), y = int.Parse(a[2]), tries = 0; string sq = Square(a[0][0]);
        while (Now() < end) {
          if (Now() >= next) {
            Front();
            if (GetForegroundWindow() == target) { if (Now() >= click) { Click(x, y); click = Now() + 600000000; } Text(sq); tries++; }
            next = Now() + 60000000;
          }
          // Only around the composer: an app's own icons can have the square's colour.
          Rectangle b; int n = Count(a[0][0], new Rectangle(int.Parse(a[1]) - 380, y - 35, 760, 70), out b);
          if (n >= 40) return "\"at\":" + Now() + ",\"tries\":" + tries + ",\"n\":" + n + ",\"box\":" + Box(b);
        }
        throw new Exception("never took a key");
      }
      // type <letters> <gap ms> <x> <y> <w> <h>: each letter's time from its key to the first changed frame of that box
      case "type": {
        var r = new Rectangle(int.Parse(a[2]), int.Parse(a[3]), int.Parse(a[4]), int.Parse(a[5])); var ms = new List<string>(); int gap = int.Parse(a[1]);
        foreach (char c in a[0]) {
          var was = Pixels(r); long t = Text(c.ToString()), end = t + 1000000000; bool hit = false;
          while (Now() < end && !hit) { var p = Pixels(r); for (int i = 0; i < p.Length; i++) if (p[i] != was[i]) { hit = true; break; } }
          ms.Add(hit ? ((Now() - t) / 1e6).ToString("0.00", System.Globalization.CultureInfo.InvariantCulture) : "null");
          Thread.Sleep(gap);
        }
        return "\"ms\":[" + string.Join(",", ms.ToArray()) + "]";
      }
      case "shot": using (var b = Grab(Win())) b.Save(rest, ImageFormat.Png); return "\"box\":" + Box(Win());
      // find <seconds> <name's start>: an element by its accessible name, for setting up only: it slows a page down
      case "find": {
        double s = double.Parse(a[0]); string want = rest.Substring(a[0].Length + 1); long end = Now() + (long)(s * 1e9);
        do {
          var all = new List<string>();
          foreach (AutomationElement e in AutomationElement.FromHandle(target).FindAll(TreeScope.Descendants, Condition.TrueCondition)) {
            try { var c = e.Current; if (c.Name.Length > 0 && !c.IsOffscreen && (want == "*" || c.Name.StartsWith(want))) all.Add("{\"name\":" + Q(c.Name.Length > 80 ? c.Name.Substring(0, 80) : c.Name) + ",\"kind\":" + Q(c.ControlType.ProgrammaticName.Substring(12)) + ",\"box\":[" + (int)c.BoundingRectangle.X + "," + (int)c.BoundingRectangle.Y + "," + (int)c.BoundingRectangle.Width + "," + (int)c.BoundingRectangle.Height + "]}"); } catch (Exception) { }
          }
          if (all.Count > 0) return "\"found\":[" + string.Join(",", all.ToArray()) + "]";
          Thread.Sleep(200);
        } while (Now() < end);
        throw new Exception("not found: " + want);
      }
      // load: each of the app's processes, its private memory in use (Task Manager's "Memory") and its CPU time so far
      case "load": {
        var l = new List<string>();
        foreach (var p in Ours().Values) {
          IntPtr h = OpenProcess(0x1010, false, p.pid); if (h == IntPtr.Zero) h = OpenProcess(0x1000, false, p.pid); if (h == IntPtr.Zero) continue;
          var m = new MEM { cb = (uint)Marshal.SizeOf(typeof(MEM)) }; long made, gone, k, u;
          bool ok = GetProcessMemoryInfo(h, ref m, m.cb); int err = Marshal.GetLastWin32Error(); GetProcessTimes(h, out made, out gone, out k, out u); CloseHandle(h);
          if (!ok) throw new Exception("no memory number for " + p.exe + ": " + err);
          l.Add("{\"pid\":" + p.pid + ",\"name\":" + Q(p.exe) + ",\"bytes\":" + m.privWs + ",\"cpu_ms\":" + (k + u) / 10000 + "}");
        }
        return "\"at\":" + Now() + ",\"all\":[" + string.Join(",", l.ToArray()) + "]";
      }
      // stop: ends what is left of the app, by process number
      case "stop": {
        int n = 0;
        for (int i = 0; i < 20; i++) { var o = Ours(); if (o.Count == 0) return "\"n\":" + n; foreach (var pid in o.Keys) { IntPtr h = OpenProcess(1, false, pid); if (h != IntPtr.Zero) { if (TerminateProcess(h, 1)) n++; CloseHandle(h); } } Thread.Sleep(250); }
        throw new Exception("something would not stop");
      }
      // Empties Windows' cache of files on disk, so the next start reads them again (needs an administrator).
      case "cold": { bool was; RtlAdjustPrivilege(13, true, false, out was); int v = 3, e = NtSetSystemInformation(80, ref v, 4); v = 4; if (e == 0) e = NtSetSystemInformation(80, ref v, 4); if (e != 0) throw new Exception("cache not emptied: 0x" + e.ToString("x")); return "\"at\":" + Now(); }
      default: throw new Exception("no such command: " + verb);
    }
  }
  static string Square(char c) { return c == 'r' ? "\U0001F7E5" : c == 'g' ? "\U0001F7E9" : c == 'b' ? "\U0001F7E6" : "\U0001F7EA"; }

  [STAThread] static void Main() {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false);
    string line;
    while ((line = Console.ReadLine()) != null) {
      string o;
      try { o = "{\"ok\":true," + Do(line) + "}"; } catch (Exception e) { o = "{\"ok\":false,\"error\":" + Q(e.Message) + "}"; }
      Console.WriteLine(o); Console.Out.Flush();
    }
  }
}
