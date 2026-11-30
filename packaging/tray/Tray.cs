// The status icon: shows whether the Memi Windows service runs and answers, notifies when it stops, checks the
// computer settings file when it is saved, and owns the Memi window (one per user session). When an online update
// replaces memi-tray.exe, the icon starts the new one (--relaunch) and closes.
using System;
using System.Drawing;
using System.IO;
using System.Net;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Windows.Forms;

enum State { Unknown, Running, NotAnswering, Busy, Stopped, Missing }

sealed class TrayContext : ApplicationContext
{
    readonly NotifyIcon tray = new NotifyIcon();
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
    readonly System.Windows.Forms.Timer settle = new System.Windows.Forms.Timer();
    readonly SynchronizationContext ui;
    readonly FileSystemWatcher watcher;
    readonly EventWaitHandle openEvent;
    readonly RegisteredWaitHandle openWait;
    readonly string version = Settings.Version();
    ToolStripMenuItem header, serviceItem;
    MainWindow window;
    State state = State.Unknown;
    string where = "";
    bool probing;
    string lastHash = Settings.Hash(Paths.Config);
    readonly string self = Application.ExecutablePath;
    readonly string selfStamp = Stamp(Application.ExecutablePath);
    bool relaunching;
    Action balloonAction;

    public State Current { get { return state; } }
    public string Where { get { return where; } }
    public string Version { get { return version; } }
    public event EventHandler StatusChanged;

    // While the window saves the computer settings itself, a change of the file is not news.
    public bool Applying;

    public TrayContext(bool openWindow)
    {
        ui = new WindowsFormsSynchronizationContext();
        BuildMenu();
        tray.DoubleClick += delegate { OpenWindow(); };
        tray.BalloonTipClicked += delegate { var a = balloonAction; balloonAction = null; if (a != null) a(); };
        Show(State.Unknown, "");
        tray.Visible = true;

        // "memi-tray.exe --open" from the Start menu, while this icon runs: show the window.
        bool created;
        openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.OpenEventName, out created);
        openWait = ThreadPool.RegisterWaitForSingleObject(openEvent, delegate { ui.Post(delegate { OpenWindow(); }, null); }, null, -1, false);

        poll.Interval = 5000;
        poll.Tick += delegate { Poll(); CheckSelf(); };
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
        if (openWindow) ui.Post(delegate { OpenWindow(); }, null);
    }

    void BuildMenu()
    {
        var old = tray.ContextMenuStrip;
        var menu = new ContextMenuStrip();
        header = new ToolStripMenuItem("Memi") { Enabled = false };
        var open = new ToolStripMenuItem(L.T("tray.open"), null, delegate { OpenWindow(); });
        open.Font = new Font(open.Font, FontStyle.Bold);
        serviceItem = new ToolStripMenuItem(L.T("tray.restart"), null, delegate { Actions.RestartService(); });
        menu.Items.Add(header);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(open);
        menu.Items.Add(L.T("tray.settingsFolder"), null, delegate { Actions.Open(Paths.Data); });
        menu.Items.Add(L.T("tray.logs"), null, delegate { OpenLog(); });
        menu.Items.Add(serviceItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(L.T("tray.guide"), null, delegate { Actions.Open(L.GuideUrl); });
        menu.Items.Add(L.T("tray.close"), null, delegate { ExitThread(); });
        tray.ContextMenuStrip = menu;
        if (old != null) old.Dispose();
    }

    public void OpenWindow()
    {
        if (window == null || window.IsDisposed) window = new MainWindow(this);
        window.ShowAndActivate();
    }

    public void OpenModules(bool check)
    {
        if (window == null || window.IsDisposed) window = new MainWindow(this);
        window.ShowModules(check);
    }

    public void OpenLog()
    {
        if (window == null || window.IsDisposed) window = new MainWindow(this);
        window.ShowLog();
    }

    // The window changed the language: rebuild the menu and the window (same tab).
    public void Relocalize()
    {
        int tab = 0;
        if (window != null && !window.IsDisposed)
        {
            tab = window.TabIndexShown;
            window.CloseForGood();
        }
        BuildMenu();
        Show(state, where, true);
        window = new MainWindow(this);
        window.TabIndexShown = tab;
        window.ShowAndActivate();
    }

    void Poll()
    {
        if (probing) return;
        probing = true;
        ThreadPool.QueueUserWorkItem(delegate
        {
            string w;
            State s = Status(out w);
            ui.Post(delegate { probing = false; Show(s, w); }, null);
        });
    }

    public void PollNow() { Poll(); }

    // Diagnostics without a desktop (tests, support): the state the icon would show, plus the settings check.
    public static int Probe(string file)
    {
        string w, output;
        State s = Status(out w);
        int rc = Settings.Check(out output);
        File.WriteAllText(file, "version=" + Settings.Version() + "\nstate=" + s + "\nwhere=" + w +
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

    public static string Label(State s)
    {
        switch (s)
        {
            case State.Running: return L.T("state.running");
            case State.NotAnswering: return L.T("state.notAnswering");
            case State.Busy: return L.T("state.busy");
            case State.Stopped: return L.T("state.stopped");
            case State.Missing: return L.T("state.missing");
            default: return L.T("state.checking");
        }
    }

    public static Color DotColor(State s)
    {
        return s == State.Running ? Art.Green : s == State.NotAnswering || s == State.Busy ? Art.Amber : Art.Gray;
    }

    void Show(State s, string w) { Show(s, w, false); }

    void Show(State s, string w, bool force)
    {
        string label = Label(s);
        where = w;
        header.Text = "Memi " + version + " — " + label + (s == State.Running && w != "" ? " · " + w : "");
        string tip = "Memi — " + label + (s == State.Running && w != "" ? " · " + w : "");
        tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
        serviceItem.Text = s == State.Stopped ? L.T("tray.start") : L.T("tray.restart");
        serviceItem.Enabled = s != State.Missing;

        bool changed = s != state;
        if (changed || tray.Icon == null || force)
        {
            var old = tray.Icon;
            tray.Icon = Art.TrayIcon(DotColor(s));
            if (old != null) Art.Destroy(old);
            if (state == State.Running && (s == State.Stopped || s == State.NotAnswering) && !Applying)
            {
                balloonAction = null;
                tray.ShowBalloonTip(6000, "Memi", L.F("tray.nowState", label), ToolTipIcon.Warning);
            }
            state = s;
        }
        var h = StatusChanged;
        if (h != null) h(this, EventArgs.Empty);
    }

    // config.json was saved: validate it and offer to apply it (unless the window just did both).
    void SettingsChanged()
    {
        string h = Settings.Hash(Paths.Config);
        if (h == "" || h == lastHash) return;
        lastHash = h;
        if (Applying) return;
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
                    tray.ShowBalloonTip(10000, "Memi", L.T("tray.savedValid"), ToolTipIcon.Info);
                }
                else
                {
                    string text = output;
                    balloonAction = delegate
                    {
                        MessageBox.Show(L.T("tray.invalidDetails") + "\n\n" + text, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    };
                    tray.ShowBalloonTip(10000, "Memi", L.T("tray.invalid"), ToolTipIcon.Error);
                }
            }, null);
        });
    }

    // After the window saved the computer settings: remember the new file so no notification follows.
    public void SettingsApplied()
    {
        lastHash = Settings.Hash(Paths.Config);
        Applying = false;
        Poll();
    }

    static string Stamp(string file)
    {
        try { var fi = new FileInfo(file); return fi.Exists ? fi.Length + "/" + fi.LastWriteTimeUtc.Ticks : ""; }
        catch { return ""; }
    }

    // An update (or a rollback) put another memi-tray.exe in place of this one: start it and close this icon.
    // The new one waits until this process has let go of the session's mutex.
    void CheckSelf()
    {
        if (relaunching || selfStamp == "") return;
        string now = Stamp(self);
        if (now == "" || now == selfStamp) return; // missing for a moment while the files are swapped
        try
        {
            if (DateTime.UtcNow - File.GetLastWriteTimeUtc(self) < TimeSpan.FromSeconds(2)) return; // still being written
        }
        catch { return; }
        relaunching = true;
        bool open = window != null && !window.IsDisposed && window.Visible;
        try { System.Diagnostics.Process.Start(self, open ? "--relaunch --open" : "--relaunch"); }
        catch { relaunching = false; return; }
        ExitThread();
    }

    protected override void ExitThreadCore()
    {
        poll.Stop();
        if (watcher != null) watcher.Dispose();
        if (openWait != null) openWait.Unregister(null);
        openEvent.Dispose();
        if (window != null && !window.IsDisposed) window.CloseForGood();
        tray.Visible = false;
        tray.Dispose();
        base.ExitThreadCore();
    }
}
