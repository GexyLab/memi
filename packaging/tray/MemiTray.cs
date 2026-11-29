// Memi tray icon: shows whether the Memi Windows service is running and gives quick access to its
// settings. Built with the .NET Framework C# compiler (C# 5) by packaging\build.ps1, no dependencies.
//   memi-tray.exe                    tray icon (one per user session)
//   memi-tray.exe --edit-settings    open config.json in Notepad as administrator
//   memi-tray.exe --restart-service  restart the service (asks for administrator rights)
//   memi-tray.exe --write-icon <f>   write the application icon (.ico), used by the build
//   memi-tray.exe --probe <f>        write what the icon would show (state, address, settings check) to <f>
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        string mode = args.Length > 0 ? args[0] : "";
        try
        {
            if (mode == "--write-icon") { Art.WriteIco(args[1]); return 0; }
            if (mode == "--probe") return TrayContext.Probe(args[1]);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (mode == "--edit-settings") return Actions.EditSettings() ? 0 : 1;
            if (mode == "--restart-service") return Actions.RestartService() ? 0 : 1;
            bool created;
            using (var mutex = new Mutex(true, "Local\\MemiTray", out created))
            {
                if (!created) return 0; // already running in this session
                Application.Run(new TrayContext());
                GC.KeepAlive(mutex);
            }
            return 0;
        }
        catch (Exception e)
        {
            if (mode != "--write-icon") MessageBox.Show(e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

static class T
{
    static readonly bool It = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "it";
    public static string S(string en, string it) { return It ? it : en; }
}

static class Paths
{
    public static readonly string App = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    public static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Memi");
    public static string Config { get { return Path.Combine(Data, "config.json"); } }
    public static string Logs { get { return Path.Combine(Data, "logs"); } }
    public static string Node { get { return Path.Combine(App, @"node\node.exe"); } }
    public static string Cli { get { return Path.Combine(App, @"app\bin\amem.js"); } }
    public static string Quote(string s) { return "\"" + s + "\""; }
}

static class Settings
{
    static string Read(string file)
    {
        try { return File.ReadAllText(file); } catch { return ""; }
    }

    public static string Version()
    {
        var m = Regex.Match(Read(Path.Combine(Paths.App, @"app\package.json")), "\"version\"\\s*:\\s*\"([^\"]+)\"");
        return m.Success ? m.Groups[1].Value : "";
    }

    // Where to probe /health: the configured host and port (wildcard hosts answer on loopback).
    public static string HealthBase()
    {
        string cfg = Read(Paths.Config);
        var p = Regex.Match(cfg, "\"port\"\\s*:\\s*(\\d+)");
        var h = Regex.Match(cfg, "\"host\"\\s*:\\s*\"([^\"]+)\"");
        string port = p.Success ? p.Groups[1].Value : "4777";
        string host = h.Success ? h.Groups[1].Value : "127.0.0.1";
        if (host == "0.0.0.0" || host == "::" || host == "[::]") host = "127.0.0.1";
        if (host.Contains(":") && !host.StartsWith("[")) host = "[" + host + "]";
        return host + ":" + port;
    }

    public static string Hash(string file)
    {
        try
        {
            using (var sha = SHA256.Create())
            using (var s = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                return Convert.ToBase64String(sha.ComputeHash(s));
        }
        catch { return ""; }
    }

    // amem config check with the bundled Node.js: exit code 0 when the file is valid.
    public static int Check(out string output)
    {
        var psi = new ProcessStartInfo(Paths.Node, "--no-warnings " + Paths.Quote(Paths.Cli) + " config check")
        {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
        };
        using (var p = Process.Start(psi))
        {
            string err = p.StandardError.ReadToEnd();
            string o = p.StandardOutput.ReadToEnd();
            if (!p.WaitForExit(20000)) { try { p.Kill(); } catch { } output = "timeout"; return 1; }
            output = (o + "\n" + err).Trim();
            return p.ExitCode;
        }
    }
}

static class Actions
{
    static bool IsAdmin()
    {
        return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
    }

    // Starts a program as administrator; false when the user declines the UAC prompt.
    public static bool Elevate(string file, string args)
    {
        try
        {
            Process.Start(new ProcessStartInfo(file, args) { Verb = "runas", UseShellExecute = true });
            return true;
        }
        catch (Win32Exception) { return false; }
    }

    public static void Open(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception e) { MessageBox.Show(e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    // config.json sits in ProgramData: only administrators can save it, so Notepad runs elevated.
    // The tray icon watches the file and offers to apply the change.
    public static bool EditSettings()
    {
        if (!File.Exists(Paths.Config))
        {
            MessageBox.Show(T.S("Settings file not found: ", "File delle impostazioni non trovato: ") + Paths.Config,
                "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        string notepad = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "notepad.exe");
        if (IsAdmin()) { Process.Start(notepad, Paths.Quote(Paths.Config)); return true; }
        return Elevate(notepad, Paths.Quote(Paths.Config));
    }

    public static bool RestartService()
    {
        if (!IsAdmin()) return Elevate(Application.ExecutablePath, "--restart-service");
        try
        {
            using (var sc = new ServiceController("memi"))
            {
                if (sc.Status != ServiceControllerStatus.Stopped)
                {
                    if (sc.Status != ServiceControllerStatus.StopPending) sc.Stop();
                    sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
                }
                sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
            }
            return true;
        }
        catch (Exception e)
        {
            MessageBox.Show(T.S("Could not restart Memi: ", "Impossibile riavviare Memi: ") + e.Message + "\n\n" +
                T.S("Logs: ", "Log: ") + Paths.Logs, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
    }
}

enum State { Unknown, Running, NotAnswering, Busy, Stopped, Missing }

sealed class TrayContext : ApplicationContext
{
    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly ToolStripMenuItem header, serviceItem;
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
    readonly System.Windows.Forms.Timer settle = new System.Windows.Forms.Timer();
    readonly SynchronizationContext ui;
    readonly FileSystemWatcher watcher;
    readonly string version = Settings.Version();
    State state = State.Unknown;
    bool probing;
    string lastHash = Settings.Hash(Paths.Config);
    Action balloonAction;

    public TrayContext()
    {
        ui = new WindowsFormsSynchronizationContext();
        header = new ToolStripMenuItem("Memi") { Enabled = false };
        var open = new ToolStripMenuItem(T.S("Open settings…", "Apri impostazioni…"), null, delegate { Actions.EditSettings(); });
        open.Font = new Font(open.Font, FontStyle.Bold);
        serviceItem = new ToolStripMenuItem(T.S("Restart service", "Riavvia servizio"), null, delegate { Actions.RestartService(); });
        menu.Items.Add(header);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(open);
        menu.Items.Add(T.S("Open settings folder", "Apri cartella impostazioni"), null, delegate { Actions.Open(Paths.Data); });
        menu.Items.Add(T.S("Open logs", "Apri log"), null, delegate { Actions.Open(Paths.Logs); });
        menu.Items.Add(serviceItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(T.S("Guide", "Guida"), null, delegate
        {
            Actions.Open(T.S("https://github.com/GexyLab/memi#readme", "https://github.com/GexyLab/memi/blob/main/README.it.md"));
        });
        menu.Items.Add(T.S("Close this icon", "Chiudi questa icona"), null, delegate { ExitThread(); });

        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { Actions.EditSettings(); };
        tray.BalloonTipClicked += delegate { var a = balloonAction; balloonAction = null; if (a != null) a(); };
        Show(State.Unknown, "");
        tray.Visible = true;

        poll.Interval = 5000;
        poll.Tick += delegate { Poll(); };
        poll.Start();
        Poll();

        // A save fires several events: wait until the file has been quiet for a moment.
        settle.Interval = 1200;
        settle.Tick += delegate { settle.Stop(); SettingsChanged(); };
        if (Directory.Exists(Paths.Data))
        {
            watcher = new FileSystemWatcher(Paths.Data, "config.json");
            watcher.NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size;
            FileSystemEventHandler changed = delegate { ui.Post(delegate { settle.Stop(); settle.Start(); }, null); };
            watcher.Changed += changed;
            watcher.Created += changed;
            watcher.Renamed += delegate { ui.Post(delegate { settle.Stop(); settle.Start(); }, null); };
            watcher.EnableRaisingEvents = true;
        }
    }

    void Poll()
    {
        if (probing) return;
        probing = true;
        ThreadPool.QueueUserWorkItem(delegate
        {
            string where;
            State s = Status(out where);
            ui.Post(delegate { probing = false; Show(s, where); }, null);
        });
    }

    // Diagnostics without a desktop (tests, support): the state the icon would show, plus the settings check.
    public static int Probe(string file)
    {
        string where, output;
        State s = Status(out where);
        int rc = Settings.Check(out output);
        File.WriteAllText(file, "version=" + Settings.Version() + "\nstate=" + s + "\nwhere=" + where +
            "\nconfig=" + Paths.Config + "\ncheck=" + rc + " " + output.Replace("\n", " | ") + "\n", new UTF8Encoding(false));
        return s == State.Running && rc == 0 ? 0 : 2;
    }

    static State Status(out string where)
    {
        where = "";
        ServiceControllerStatus st;
        try { using (var sc = new ServiceController("memi")) st = sc.Status; }
        catch (InvalidOperationException) { return State.Missing; }
        if (st == ServiceControllerStatus.Stopped) return State.Stopped;
        if (st != ServiceControllerStatus.Running) return State.Busy;
        where = Settings.HealthBase();
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://" + where + "/health");
            req.Timeout = 2500;
            req.Proxy = null;
            using (var r = (HttpWebResponse)req.GetResponse())
                return r.StatusCode == HttpStatusCode.OK ? State.Running : State.NotAnswering;
        }
        catch (WebException) { return State.NotAnswering; }
    }

    void Show(State s, string where)
    {
        string label;
        Color dot;
        switch (s)
        {
            case State.Running: label = T.S("running", "attivo"); dot = Art.Green; break;
            case State.NotAnswering: label = T.S("started, not answering", "avviato ma non risponde"); dot = Art.Amber; break;
            case State.Busy: label = T.S("starting or stopping", "in avvio o arresto"); dot = Art.Amber; break;
            case State.Stopped: label = T.S("stopped", "fermo"); dot = Art.Gray; break;
            case State.Missing: label = T.S("service not installed", "servizio non installato"); dot = Art.Gray; break;
            default: label = T.S("checking…", "verifica…"); dot = Art.Gray; break;
        }
        header.Text = "Memi " + version + " — " + label + (s == State.Running && where != "" ? " · " + where : "");
        string tip = "Memi — " + label + (s == State.Running && where != "" ? " · " + where : "");
        tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
        serviceItem.Text = s == State.Stopped ? T.S("Start service", "Avvia servizio") : T.S("Restart service", "Riavvia servizio");
        serviceItem.Enabled = s != State.Missing;

        if (s != state || tray.Icon == null)
        {
            var old = tray.Icon;
            tray.Icon = Art.TrayIcon(dot);
            if (old != null) Art.Destroy(old);
            if (state == State.Running && (s == State.Stopped || s == State.NotAnswering))
            {
                balloonAction = null;
                tray.ShowBalloonTip(6000, "Memi", T.S("Memi is ", "Memi è ") + label + ".", ToolTipIcon.Warning);
            }
            state = s;
        }
    }

    // config.json was saved: validate it and offer to apply it.
    void SettingsChanged()
    {
        string h = Settings.Hash(Paths.Config);
        if (h == "" || h == lastHash) return;
        lastHash = h;
        ThreadPool.QueueUserWorkItem(delegate
        {
            string output;
            int rc;
            try { rc = Settings.Check(out output); } catch (Exception e) { rc = 1; output = e.Message; }
            ui.Post(delegate
            {
                if (rc == 0)
                {
                    balloonAction = delegate { Actions.RestartService(); };
                    tray.ShowBalloonTip(10000, "Memi", T.S("Settings saved and valid. Click here to restart Memi and apply them.",
                        "Impostazioni salvate e valide. Clicca qui per riavviare Memi e applicarle."), ToolTipIcon.Info);
                }
                else
                {
                    string text = output;
                    balloonAction = delegate
                    {
                        MessageBox.Show(T.S("The settings have errors and Memi would not start with them:\n\n",
                            "Le impostazioni contengono errori e Memi non partirebbe:\n\n") + text, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    };
                    tray.ShowBalloonTip(10000, "Memi", T.S("The settings have errors: click for details.",
                        "Le impostazioni contengono errori: clicca per i dettagli."), ToolTipIcon.Error);
                }
            }, null);
        });
    }

    protected override void ExitThreadCore()
    {
        poll.Stop();
        if (watcher != null) watcher.Dispose();
        tray.Visible = false;
        tray.Dispose();
        base.ExitThreadCore();
    }
}

static class Art
{
    public static readonly Color Brand = Color.FromArgb(0x4B, 0x57, 0xD6);
    public static readonly Color Green = Color.FromArgb(0x22, 0xA5, 0x5B);
    public static readonly Color Amber = Color.FromArgb(0xE8, 0x9A, 0x1E);
    public static readonly Color Gray = Color.FromArgb(0x8A, 0x90, 0x99);

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    // Round badge with a white "M"; the tray version carries a status dot.
    public static Bitmap Draw(int size, Color? dot)
    {
        var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.Clear(Color.Transparent);
            float pad = size / 16f;
            using (var b = new SolidBrush(Brand)) g.FillEllipse(b, pad, pad, size - 2 * pad, size - 2 * pad);
            using (var family = new FontFamily("Segoe UI"))
            using (var path = new GraphicsPath())
            {
                path.AddString("M", family, (int)FontStyle.Bold, size * 0.62f, new PointF(0, 0), StringFormat.GenericTypographic);
                RectangleF r = path.GetBounds();
                using (var m = new Matrix())
                {
                    m.Translate(size / 2f - (r.X + r.Width / 2f), size / 2f - (r.Y + r.Height / 2f));
                    path.Transform(m);
                }
                g.FillPath(Brushes.White, path);
            }
            if (dot.HasValue)
            {
                float d = size * 0.46f, x = size - d;
                using (var ring = new SolidBrush(Color.White)) g.FillEllipse(ring, x - size / 16f, x - size / 16f, d + size / 16f, d + size / 16f);
                using (var b = new SolidBrush(dot.Value)) g.FillEllipse(b, x, x, d - size / 32f, d - size / 32f);
            }
        }
        return bmp;
    }

    public static Icon TrayIcon(Color dot)
    {
        int size = SystemInformation.SmallIconSize.Width;
        using (var bmp = Draw(size, dot)) return Icon.FromHandle(bmp.GetHicon());
    }

    public static void Destroy(Icon icon)
    {
        IntPtr h = icon.Handle;
        icon.Dispose();
        DestroyIcon(h);
    }

    // Multi-size .ico with PNG-compressed images (Windows Vista and later).
    public static void WriteIco(string file)
    {
        int[] sizes = { 16, 20, 24, 32, 40, 48, 64, 256 };
        var images = new byte[sizes.Length][];
        for (int i = 0; i < sizes.Length; i++)
            using (var bmp = Draw(sizes[i], null))
            using (var ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Png);
                images[i] = ms.ToArray();
            }
        using (var w = new BinaryWriter(File.Create(file)))
        {
            w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
            int offset = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++)
            {
                byte dim = (byte)(sizes[i] >= 256 ? 0 : sizes[i]);
                w.Write(dim); w.Write(dim); w.Write((byte)0); w.Write((byte)0);
                w.Write((short)1); w.Write((short)32);
                w.Write(images[i].Length); w.Write(offset);
                offset += images[i].Length;
            }
            foreach (var img in images) w.Write(img);
        }
    }
}
