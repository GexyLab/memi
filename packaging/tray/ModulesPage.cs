// The Modules tab: online updates (state, Check now, Update now, back to the previous version) and the installed
// modules, each with its on/off switch and the settings its module.json declares. On/off and module settings are
// personal (settings.json in the data folder), saved through amem rpc without administrator rights.
//
// Updates are done by the Memi service (amem supervise): the window asks it with POST /update/check and reads what
// happened in %ProgramData%\Memi\state\update.json. When the service does not run, the window checks by itself and
// installs as administrator (memi-tray.exe --update apply).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

sealed class ModulesPage : UserControl
{
    readonly TrayContext tray;
    readonly Label installed = Ui.Label(""), result = Ui.Label(""), last = Ui.Note("");
    readonly LinkLabel download = new LinkLabel { AutoSize = true, Visible = false, Margin = new Padding(3, 6, 3, 3) };
    readonly Button checkNow, updateNow, rollBack;
    readonly TableLayoutPanel list = Ui.Grid(1);
    readonly System.Windows.Forms.Timer watch = new System.Windows.Forms.Timer { Interval = 1500 };
    string waitingSince = null; // lastCheck before the request; null when not waiting
    DateTime waitUntil;
    object localState; // result of a check made by the window itself (the service could not be asked)

    public ModulesPage(TrayContext tray)
    {
        this.tray = tray;
        AutoScroll = true;
        list.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        var up = Ui.Grid(1);
        up.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        up.Controls.Add(installed);
        var resultRow = Ui.Row();
        result.MaximumSize = new Size(Ui.Px(760), 0);
        resultRow.Controls.Add(result);
        download.Text = L.T("up.download");
        download.LinkClicked += delegate { Actions.Open("https://github.com/GexyLab/memi/releases/latest"); };
        resultRow.Controls.Add(download);
        up.Controls.Add(resultRow);
        up.Controls.Add(last);
        var buttons = Ui.Row();
        buttons.Margin = new Padding(0, Ui.Px(4), 0, 0);
        checkNow = Ui.Button(L.T("up.check"), delegate { Ask(false); });
        updateNow = Ui.Button(L.T("up.apply"), delegate { Ask(true); });
        rollBack = Ui.Button(L.T("up.rollback"), delegate { RollBack(); });
        Ui.Shield(rollBack, true);
        buttons.Controls.AddRange(new Control[] { checkNow, updateNow, rollBack });
        up.Controls.Add(buttons);
        up.Controls.Add(Ui.Note(L.T("up.note")));

        var stack = Ui.Grid(1);
        stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        stack.Controls.Add(Ui.Group(L.T("up.title"), up));
        var mods = Ui.Grid(1);
        mods.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        mods.Controls.Add(Ui.Note(L.T("mod.note")));
        mods.Controls.Add(list);
        stack.Controls.Add(Ui.Group(L.T("tab.modules"), mods));
        Controls.Add(stack);

        watch.Tick += delegate { Watch(); };
        Disposed += delegate { watch.Dispose(); };
        ShowState();
    }

    // ---- updates -----------------------------------------------------------------------------------------
    static string StateFile { get { return Path.Combine(Paths.State, "update.json"); } }

    static object ReadState()
    {
        try
        {
            using (var s = new FileStream(StateFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var r = new StreamReader(s, Encoding.UTF8))
                return Json.Parse(r.ReadToEnd());
        }
        catch { return null; }
    }

    // The previous version is kept until the next update: it can be put back while the journal says "done".
    static bool CanRollBack()
    {
        try { return Json.Str(Json.Parse(File.ReadAllText(Path.Combine(Paths.App, @".update\journal.json"))), "phase") == "done"; }
        catch { return false; }
    }

    static string When(string iso)
    {
        DateTime t;
        if (!DateTime.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out t)) return iso;
        return t.ToLocalTime().ToString("g", L.Culture);
    }

    static string Human(double bytes)
    {
        return bytes < 1048576 ? (bytes / 1024).ToString("0", L.Culture) + " KB" : (bytes / 1048576).ToString("0.0", L.Culture) + " MB";
    }

    void ShowState()
    {
        object st = ReadState();
        // A check the window made itself is newer than what the service last wrote.
        if (localState != null && string.CompareOrdinal(Json.Str(localState, "lastCheck"), Json.Str(st, "lastCheck")) > 0) st = localState;
        installed.Text = L.F("up.version", tray.Version, L.T(Settings.UpdatesMode() == "manual" ? "up.manual" : "up.auto"));
        download.Visible = false;
        string res = Json.Str(st, "lastResult");
        object av = Json.Get(st, "available");
        string text;
        switch (res)
        {
            case "": text = L.T("up.never"); break;
            case "up-to-date": text = L.T("up.upToDate"); break;
            case "available": text = Available(av); break;
            case "applied": text = L.T("up.applying"); break;
            case "installed": text = L.T("up.installed"); break;
            case "blocked-installer":
                text = L.F("up.needsInstaller", Json.Str(av, "memi.needsInstaller"));
                download.Visible = true;
                break;
            case "blocked-downgrade": text = L.T("up.downgrade"); break;
            case "blocked-failed-before": text = L.T("up.failedBefore"); break;
            case "failed": text = L.F("up.failed", Json.Str(st, "error")); break;
            case "rolled-back": text = L.F("up.rolledBack", Json.Str(st, "error")); break;
            case "rolled-back-by-user": text = L.T("up.rolledBackByUser"); break;
            case "not-installed": text = L.T("up.notInstalled"); break;
            default: text = res; break;
        }
        if (waitingSince != null) text = L.T("up.checking");
        result.Text = text;
        string lc = Json.Str(st, "lastCheck");
        last.Text = lc == "" ? "" : L.F("up.last", When(lc));
        bool idle = waitingSince == null;
        checkNow.Enabled = idle;
        updateNow.Enabled = idle;
        rollBack.Enabled = idle && CanRollBack();
    }

    static string Available(object av)
    {
        var sb = new StringBuilder(L.F("up.available", Json.Str(av, "memi.to"), Human(Json.Num(av, "bytes", 0))));
        foreach (object m in Json.Arr(Json.Get(av, "modules")))
        {
            string from = Json.Str(m, "from"), to = Json.Str(m, "to");
            sb.Append("\n").Append(L.F("up.module", Json.Str(m, "id"), from == "" ? L.T("up.new") : from, to == "" ? L.T("up.removed") : to));
        }
        return sb.ToString();
    }

    // POST /update/check to the service: the HTTP status, or 0 when it does not answer.
    public static int AskService(bool apply)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://" + Settings.HealthBase() + "/update/check");
            req.Method = "POST";
            req.ContentType = "application/json";
            req.Timeout = 5000;
            req.Proxy = null;
            byte[] body = Encoding.UTF8.GetBytes(apply ? "{\"apply\":true}" : "{}");
            req.ContentLength = body.Length;
            using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (var r = (HttpWebResponse)req.GetResponse()) return (int)r.StatusCode;
        }
        catch (WebException e)
        {
            var r = e.Response as HttpWebResponse;
            return r != null ? (int)r.StatusCode : 0;
        }
        catch { return 0; }
    }

    // When the window opens in automatic mode, the service checks (and installs) as it would once a day.
    public static void AskIfAuto()
    {
        if (Settings.UpdatesMode() == "manual") return;
        ThreadPool.QueueUserWorkItem(delegate { AskService(false); });
    }

    public void CheckNow() { if (waitingSince == null) Ask(false); }

    void Ask(bool apply)
    {
        string before = Json.Str(ReadState(), "lastCheck");
        waitingSince = before;
        ShowState();
        Ui.Run(this, delegate { return AskService(apply); }, delegate(int code)
        {
            if (code == 202)
            {
                waitUntil = DateTime.Now.AddMinutes(apply ? 5 : 2);
                watch.Start();
                return;
            }
            waitingSince = null;
            if (code == 429) { ShowState(); Ui.Info(this, L.T("up.tooSoon")); return; }
            // The service does not run (or is not the supervisor): do it here.
            if (apply) ApplyAsAdmin(); else CheckHere();
        });
    }

    void Watch()
    {
        object st = ReadState();
        bool answered = Json.Str(st, "lastCheck") != waitingSince && Json.Str(st, "lastResult") != "applied";
        if (answered || DateTime.Now > waitUntil)
        {
            watch.Stop();
            waitingSince = null;
            tray.PollNow();
            Reload();
        }
    }

    // `amem update check --json` as this user (it cannot write the state file, so the result stays here).
    void CheckHere()
    {
        waitingSince = "";
        ShowState();
        Ui.Run(this, delegate { return Cli.RunNode("update check --json", null, 120000); }, delegate(Cli.Result r)
        {
            var st = new Dictionary<string, object>();
            st["lastCheck"] = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture);
            int start = r.Output.IndexOf('{');
            if (r.ExitCode != 0 || start < 0)
            {
                string err = (r.Error != "" ? r.Error : r.Output).Split('\n')[0].Trim();
                if (err.StartsWith("Error: ")) err = err.Substring(7);
                st["lastResult"] = err.Contains("not an installed Memi") ? "not-installed" : "failed";
                st["error"] = err;
            }
            else
            {
                object plan = Json.Parse(r.Output.Substring(start));
                string blocked = Json.Str(plan, "blocked");
                st["lastResult"] = Json.Bool(plan, "upToDate") ? "up-to-date" : blocked != "" ? "blocked-" + blocked : "available";
                st["available"] = plan;
            }
            localState = st;
        }, delegate { waitingSince = null; ShowState(); });
    }

    void ApplyAsAdmin()
    {
        waitingSince = "";
        ShowState();
        Ui.Run(this, delegate { return Actions.ElevateAndWait(Application.ExecutablePath, "--update apply"); }, delegate(int rc)
        {
            if (rc == -1) Ui.Info(this, L.T("set.adminDeclined"));
            localState = null;
        }, delegate { waitingSince = null; tray.PollNow(); Reload(); });
    }

    void RollBack()
    {
        if (!Ui.Confirm(this, L.T("up.rollbackConfirm"))) return;
        waitingSince = "";
        ShowState();
        tray.Applying = true;
        Ui.Run(this, delegate { return Actions.ElevateAndWait(Application.ExecutablePath, "--update rollback"); }, delegate(int rc)
        {
            if (rc == -1) Ui.Info(this, L.T("set.adminDeclined"));
            localState = null;
        }, delegate { waitingSince = null; tray.SettingsApplied(); Reload(); });
    }

    // ---- modules -----------------------------------------------------------------------------------------
    public void Reload()
    {
        ShowState();
        Ui.Run(this, delegate { return Cli.Call("modules", null); }, Fill);
    }

    void Fill(object mods)
    {
        list.SuspendLayout();
        foreach (Control c in list.Controls) c.Dispose();
        list.Controls.Clear();
        object[] all = Json.Arr(mods);
        if (all.Length == 0) list.Controls.Add(Ui.Label(L.T("mod.none")));
        foreach (object m in all) list.Controls.Add(new ModuleBox(this, m));
        list.ResumeLayout();
    }

    public static string Tr(object o, string path)
    {
        string s = Json.Str(o, path + "." + L.Code);
        return s != "" ? s : Json.Str(o, path + ".en");
    }
}

// One module: name and version, on/off for this user, what it adds, its settings.
sealed class ModuleBox : GroupBox
{
    readonly ModulesPage page;
    readonly string id;
    readonly CheckBox on = new CheckBox { AutoSize = true };
    readonly Dictionary<string, Control> fields = new Dictionary<string, Control>();
    readonly Dictionary<string, object> decls = new Dictionary<string, object>();
    readonly Dictionary<string, string> loaded = new Dictionary<string, string>();
    readonly Button save, undo;

    public ModuleBox(ModulesPage page, object m)
    {
        this.page = page;
        id = Json.Str(m, "id");
        string version = Json.Str(m, "version");
        Text = ModulesPage.Tr(m, "name") + (version != "" ? "  " + version : "") + "  (" + id + ")";
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Dock = DockStyle.Top;
        Padding = new Padding(Ui.Px(10), Ui.Px(6), Ui.Px(10), Ui.Px(8));
        Margin = new Padding(0, 0, 0, Ui.Px(8));

        var t = Ui.Grid(2);
        t.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        t.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        int row = 0;
        bool ok = Json.Str(m, "status") == "ok";
        on.Text = L.T("mod.on");
        on.Checked = Json.Bool(m, "enabled");
        on.Enabled = ok;
        on.CheckedChanged += delegate { Switch(); };
        t.Controls.Add(on, 0, row);
        t.SetColumnSpan(on, 2);
        row++;
        string desc = ModulesPage.Tr(m, "description");
        if (desc != "") AddWide(t, ref row, Ui.Note(desc));
        if (!ok) AddWide(t, ref row, new Label { Text = L.F("mod.problem", Json.Str(m, "problem")), AutoSize = true, ForeColor = Color.Firebrick, MaximumSize = new Size(Ui.Px(760), 0), Margin = new Padding(3, 2, 3, 6) });
        var adds = new List<string>();
        foreach (string c in Json.Strings(m, "commands")) adds.Add("amem " + c);
        foreach (string c in Json.Strings(m, "tools")) adds.Add("MCP " + c);
        if (adds.Count > 0) AddWide(t, ref row, Ui.Note(L.F("mod.adds", string.Join(", ", adds))));

        var settings = Json.Obj(Json.Get(m, "settings"));
        foreach (var kv in settings)
        {
            decls[kv.Key] = kv.Value;
            Control c = Field(kv.Value, Json.Get(m, "values." + kv.Key));
            c.Enabled = ok;
            fields[kv.Key] = c;
            string label = ModulesPage.Tr(kv.Value, "label");
            t.Controls.Add(Ui.Label(label != "" ? label : kv.Key), 0, row);
            c.Anchor = AnchorStyles.Left;
            t.Controls.Add(c, 1, row);
            row++;
            string help = ModulesPage.Tr(kv.Value, "help");
            if (help != "") { var n = Ui.Note(help); t.Controls.Add(n, 1, row); row++; }
        }
        foreach (var kv in fields) loaded[kv.Key] = Repr(Value(kv.Key));

        if (fields.Count > 0)
        {
            var foot = Ui.Row();
            save = Ui.Button(L.T("save"), delegate { Save(); });
            undo = Ui.Button(L.T("set.undo"), delegate { page.Reload(); });
            var reset = new LinkLabel { Text = L.T("mod.reset"), AutoSize = true, Margin = new Padding(Ui.Px(12), Ui.Px(8), 3, 3), Enabled = ok };
            reset.LinkClicked += delegate { Reset(); };
            foot.Controls.AddRange(new Control[] { save, undo, reset });
            AddWide(t, ref row, foot);
            Changed();
        }
        Controls.Add(t);
    }

    static void AddWide(TableLayoutPanel t, ref int row, Control c)
    {
        t.Controls.Add(c, 0, row);
        t.SetColumnSpan(c, 2);
        row++;
    }

    Control Field(object decl, object value)
    {
        string type = Json.Str(decl, "type");
        Control c;
        if (type == "boolean")
        {
            var b = new CheckBox { AutoSize = true, Checked = value is bool && (bool)value };
            b.CheckedChanged += delegate { Changed(); };
            c = b;
        }
        else if (type == "enum")
        {
            var items = new List<Item>();
            foreach (string o in Json.Strings(decl, "options")) items.Add(new Item(o, o));
            var cb = Ui.Combo(false, items.ToArray());
            Ui.Select(cb, Convert.ToString(value, CultureInfo.InvariantCulture));
            cb.SelectedIndexChanged += delegate { Changed(); };
            c = cb;
        }
        else if (type == "number" || type == "integer")
        {
            bool integer = type == "integer";
            var n = new NumericUpDown
            {
                DecimalPlaces = integer ? 0 : 2, Increment = integer ? 1 : 0.1m, Width = Ui.Px(110), TextAlign = HorizontalAlignment.Right,
                Minimum = (decimal)Json.Num(decl, "min", -1000000000), Maximum = (decimal)Json.Num(decl, "max", 1000000000),
            };
            decimal v = 0;
            try { v = Convert.ToDecimal(value, CultureInfo.InvariantCulture); } catch { }
            n.Value = Math.Max(n.Minimum, Math.Min(n.Maximum, v));
            n.ValueChanged += delegate { Changed(); };
            n.KeyUp += delegate { Changed(); };
            c = n;
        }
        else
        {
            var box = new TextBox { Width = Ui.Px(320), Text = Convert.ToString(value, CultureInfo.InvariantCulture) };
            box.TextChanged += delegate { Changed(); };
            c = box;
        }
        return c;
    }

    object Value(string key)
    {
        Control c = fields[key];
        string type = Json.Str(decls[key], "type");
        if (c is CheckBox) return ((CheckBox)c).Checked;
        if (c is ComboBox) return Ui.Value((ComboBox)c);
        if (c is NumericUpDown)
        {
            decimal d = ((NumericUpDown)c).Value;
            if (type == "integer") return (int)d;
            return (double)d;
        }
        return c.Text;
    }

    static string Repr(object v)
    {
        if (v is bool) return (bool)v ? "true" : "false";
        if (v is double) return ((double)v).ToString("R", CultureInfo.InvariantCulture);
        return Convert.ToString(v, CultureInfo.InvariantCulture);
    }

    Dictionary<string, object> Edited()
    {
        var d = new Dictionary<string, object>();
        foreach (var kv in fields)
        {
            object v = Value(kv.Key);
            if (Repr(v) != loaded[kv.Key]) d["modules." + id + "." + kv.Key] = v;
        }
        return d;
    }

    void Changed()
    {
        if (save == null) return;
        bool any = Edited().Count > 0;
        save.Enabled = any;
        undo.Enabled = any;
    }

    void Switch()
    {
        bool want = on.Checked, saved = false;
        Ui.Run(this, delegate
        {
            return Cli.Call("configSet", Cli.P("target", "user", "values", new Dictionary<string, object> { { "modules." + id + ".enabled", want } }));
        }, delegate(object r) { saved = true; }, delegate { if (!saved) page.Reload(); }); // not saved: show what holds
    }

    void Save()
    {
        var values = Edited();
        if (values.Count == 0) return;
        save.Enabled = false;
        Ui.Run(this, delegate { return Cli.Call("configSet", Cli.P("target", "user", "values", values)); },
            delegate(object r) { page.Reload(); }, delegate { if (!IsDisposed) Changed(); });
    }

    // Removes this user's values of the module's settings (on/off stays).
    void Reset()
    {
        var keys = new List<string>();
        foreach (string k in fields.Keys) keys.Add("modules." + id + "." + k);
        Ui.Run(this, delegate { return Cli.Call("configSet", Cli.P("target", "user", "unset", keys.ToArray())); },
            delegate(object r) { page.Reload(); });
    }
}
