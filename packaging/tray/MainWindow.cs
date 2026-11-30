// The Memi window: Settings, Memory, Modules, Cloud sync, Log, About. Closing it only hides it; the icon keeps running.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Windows.Forms;

sealed class MainWindow : Form
{
    readonly TabControl tabs = new TabControl { Dock = DockStyle.Fill };
    readonly SettingsPage settings;
    readonly MemoryPage memory;
    readonly ModulesPage modules;
    readonly LogPage log;
    readonly AboutPage about;
    bool closing, shownOnce;

    public MainWindow(TrayContext tray)
    {
        Text = "Memi";
        Icon = Art.AppIcon();
        Font = SystemFonts.MessageBoxFont;
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(Ui.Px(980), Ui.Px(720));
        MinimumSize = new Size(Ui.Px(760), Ui.Px(560));

        settings = new SettingsPage(tray);
        memory = new MemoryPage();
        modules = new ModulesPage(tray);
        log = new LogPage();
        about = new AboutPage(tray);
        Add(L.T("tab.settings"), settings);
        Add(L.T("tab.memory"), memory);
        Add(L.T("tab.modules"), modules);
        Add(L.T("tab.cloud"), new CloudPage());
        Add(L.T("tab.log"), log);
        Add(L.T("tab.about"), about);
        Controls.Add(tabs);
        tabs.SelectedIndexChanged += delegate { LoadShown(); };
        Shown += delegate { shownOnce = true; LoadShown(); };
    }

    void Add(string title, Control page)
    {
        var p = new TabPage(title) { Padding = new Padding(Ui.Px(10)), UseVisualStyleBackColor = true };
        page.Dock = DockStyle.Fill;
        p.Controls.Add(page);
        tabs.TabPages.Add(p);
    }

    public int TabIndexShown
    {
        get { return tabs.SelectedIndex; }
        set { if (value >= 0 && value < tabs.TabCount) tabs.SelectedIndex = value; }
    }

    // Each page loads when it is shown, so what it shows is fresh.
    void LoadShown()
    {
        if (!Visible) return;
        Control page = tabs.SelectedTab != null && tabs.SelectedTab.Controls.Count > 0 ? tabs.SelectedTab.Controls[0] : null;
        if (page == settings) settings.Reload(false);
        else if (page == memory) memory.Reload();
        else if (page == modules) modules.Reload();
        else if (page == log) log.Reload();
        else if (page == about) about.Reload();
    }

    // Shows the window on the Log tab, with the files read again.
    public void ShowLog() { ShowPage(log); }

    // Shows the window on the Modules tab; `check`: also asks for an update check, as Check now does.
    public void ShowModules(bool check)
    {
        ShowPage(modules);
        if (check) modules.CheckNow();
    }

    void ShowPage(Control page)
    {
        ShowAndActivate();
        int i = tabs.TabPages.IndexOf((TabPage)page.Parent);
        if (tabs.SelectedIndex != i) tabs.SelectedIndex = i; // loads it
        else LoadShown();
    }

    public void ShowAndActivate()
    {
        bool wasVisible = Visible;
        if (!wasVisible)
        {
            Show();
            ModulesPage.AskIfAuto(); // automatic updates: opening the window is one of the moments to check
        }
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        BringToFront();
        if (wasVisible || shownOnce) LoadShown(); // the first time, Shown loads the page
    }

    public void CloseForGood()
    {
        closing = true;
        Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!closing && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
            return;
        }
        base.OnFormClosing(e);
    }
}

// ---- Settings ---------------------------------------------------------------------------------------------
// Personal settings (identity, recall, learn, diary) are saved in <dataDir>\settings.json at once, without
// administrator rights; the service picks them up by itself. Computer settings ask for administrator rights and
// restart the service.
sealed class SettingsPage : UserControl
{
    static readonly string[] Moments = { "session", "subagent", "prompt", "tool", "query", "proxy" };
    static readonly string[] Groups = { "budget", "maxItems", "minScore", "repeatMinutes" };
    static readonly string[] Families = { "claude", "chatgpt", "deepseek", "gemini", "local", "lilos" };

    readonly TrayContext tray;
    readonly ComboBox language;
    readonly TextBox agent = new TextBox();
    readonly ComboBox family;
    readonly NumericUpDown merge = Num(0.05m, 1m, 2, 0.05m), retention = Num(1, 36500, 0, 1), notice = Num(1, 100000, 0, 1);
    readonly DataGridView recall = new DataGridView();
    readonly TextBox host = new TextBox(), allowedHosts = new TextBox(), dataDir = new TextBox();
    readonly NumericUpDown port = Num(1, 65535, 0, 1), maxBody = Num(1, 256, 0, 1), checkHours = Num(1, 8760, 0, 1);
    readonly ComboBox updates;
    readonly CheckBox allowRemote = new CheckBox { AutoSize = true }, proxy = new CheckBox { AutoSize = true };
    readonly Label userFileNote, machineFileNote;
    readonly Button save, cancel, editJson;
    readonly ContextMenuStrip jsonMenu = new ContextMenuStrip();
    Dictionary<string, string> loaded = new Dictionary<string, string>();
    string userFile = "", machineFile = "";
    bool filling, loadedOnce;

    static NumericUpDown Num(decimal min, decimal max, int decimals, decimal step)
    {
        return new NumericUpDown { Minimum = min, Maximum = max, DecimalPlaces = decimals, Increment = step, Width = Ui.Px(110), TextAlign = HorizontalAlignment.Right };
    }

    public SettingsPage(TrayContext tray)
    {
        this.tray = tray;
        var items = new List<Item> { new Item("", L.T("lang.auto")) };
        for (int i = 0; i < L.Codes.Length; i++) items.Add(new Item(L.Codes[i], L.Names[i]));
        language = Ui.Combo(false, items.ToArray());
        var familyItems = new List<Item>();
        foreach (string f in Families) familyItems.Add(new Item(f, f));
        family = Ui.Combo(true, familyItems.ToArray());
        updates = Ui.Combo(false, new Item("auto", L.T("set.updates.auto")), new Item("manual", L.T("set.updates.manual")));
        updates.Width = Ui.Px(300);
        agent.Width = Ui.Px(170);
        host.Width = Ui.Px(170);
        dataDir.Width = Ui.Px(380);
        allowedHosts.Width = Ui.Px(380);
        Ui.Cue(allowedHosts, L.T("set.allowedHostsCue"));

        var scroll = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
        var stack = Ui.Grid(1);
        stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        // Language of this window (a preference of this Windows account, not a Memi setting).
        var langRow = Ui.Row();
        langRow.Controls.Add(Ui.Label(L.T("set.language")));
        langRow.Controls.Add(language);
        stack.Controls.Add(langRow);

        // Personal
        var p = Ui.Grid(4);
        userFileNote = Ui.Note("");
        p.Controls.Add(userFileNote, 0, 0);
        p.SetColumnSpan(userFileNote, 4);
        AddPair(p, 1, 0, L.T("set.agent"), agent);
        AddPair(p, 1, 2, L.T("set.family"), family);
        AddPair(p, 2, 0, L.T("set.merge"), merge);
        AddPair(p, 2, 2, L.T("set.retention"), retention);
        AddPair(p, 3, 0, L.T("set.notice"), notice);
        var recallTitle = Ui.Label(L.T("set.recall"));
        recallTitle.Font = new Font(Font, FontStyle.Bold);
        p.Controls.Add(recallTitle, 0, 4);
        p.SetColumnSpan(recallTitle, 4);
        BuildRecallGrid();
        p.Controls.Add(recall, 0, 5);
        p.SetColumnSpan(recall, 4);
        var recallNote = Ui.Note(L.T("set.recallNote"));
        p.Controls.Add(recallNote, 0, 6);
        p.SetColumnSpan(recallNote, 4);
        var reset = new LinkLabel { Text = L.T("set.resetPersonal"), AutoSize = true, Margin = new Padding(3, 4, 3, 4) };
        reset.LinkClicked += delegate { ResetPersonal(); };
        p.Controls.Add(reset, 0, 7);
        p.SetColumnSpan(reset, 4);
        stack.Controls.Add(Ui.Group(L.T("set.personal"), p));

        // Computer
        var m = Ui.Grid(4);
        machineFileNote = Ui.Note("");
        m.Controls.Add(machineFileNote, 0, 0);
        m.SetColumnSpan(machineFileNote, 4);
        AddPair(m, 1, 0, L.T("set.host"), host);
        AddPair(m, 1, 2, L.T("set.port"), port);
        allowRemote.Text = L.T("set.allowRemote");
        proxy.Text = L.T("set.proxy");
        m.Controls.Add(allowRemote, 1, 2);
        m.SetColumnSpan(allowRemote, 3);
        m.Controls.Add(proxy, 1, 3);
        m.SetColumnSpan(proxy, 3);
        AddPair(m, 4, 0, L.T("set.allowedHosts"), allowedHosts);
        m.SetColumnSpan(allowedHosts, 3);
        AddPair(m, 5, 0, L.T("set.maxBody"), maxBody);
        var dirRow = Ui.Row();
        dirRow.Controls.Add(dataDir);
        dirRow.Controls.Add(Ui.Button(L.T("set.browse"), delegate { Browse(); }));
        AddPair(m, 6, 0, L.T("set.dataDir"), dirRow);
        m.SetColumnSpan(dirRow, 3);
        var dirNote = Ui.Note(L.T("set.dataDirNote"));
        m.Controls.Add(dirNote, 1, 7);
        m.SetColumnSpan(dirNote, 3);
        AddPair(m, 8, 0, L.T("set.updates"), updates);
        AddPair(m, 8, 2, L.T("set.checkHours"), checkHours);
        stack.Controls.Add(Ui.Group(L.T("set.computer") + "  —  " + L.T("set.needsAdmin"), m));

        scroll.Controls.Add(stack);

        // Footer
        var foot = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, FlowDirection = FlowDirection.RightToLeft, Padding = new Padding(0, Ui.Px(8), 0, 0) };
        save = Ui.Button(L.T("save"), delegate { Save(); });
        cancel = Ui.Button(L.T("set.undo"), delegate { Reload(true); });
        editJson = Ui.Button(L.T("set.editJson") + " ▾", null);
        editJson.Click += delegate { jsonMenu.Show(editJson, new Point(0, editJson.Height)); };
        jsonMenu.Items.Add(L.T("set.editPersonalJson"), null, delegate
        {
            if (!System.IO.File.Exists(userFile)) System.IO.File.WriteAllText(userFile, "{\n}\n");
            Actions.OpenInNotepad(userFile);
        });
        jsonMenu.Items.Add(L.T("set.editComputerJson"), null, delegate { Actions.EditSettings(); });
        foot.Controls.Add(save);
        foot.Controls.Add(cancel);
        var spacer = new Panel { Width = Ui.Px(24), Height = 1 };
        foot.Controls.Add(spacer);
        foot.Controls.Add(editJson);

        Controls.Add(scroll);
        Controls.Add(foot);

        foreach (Control c in new Control[] { agent, family, host, allowedHosts, dataDir })
            c.TextChanged += delegate { Changed(); };
        foreach (NumericUpDown n in new[] { merge, retention, notice, port, maxBody, checkHours })
        {
            n.ValueChanged += delegate { Changed(); };
            n.KeyUp += delegate { Changed(); };
        }
        allowRemote.CheckedChanged += delegate { Changed(); };
        proxy.CheckedChanged += delegate { Changed(); };
        updates.SelectedIndexChanged += delegate { Changed(); };
        recall.CellValueChanged += delegate { Changed(); };
        language.SelectedIndexChanged += delegate { LanguageChanged(); };
        Ui.Select(language, L.Chosen);
        UpdateButtons();
    }

    static void AddPair(TableLayoutPanel t, int row, int col, string label, Control c)
    {
        t.Controls.Add(Ui.Label(label), col, row);
        c.Anchor = AnchorStyles.Left;
        t.Controls.Add(c, col + 1, row);
    }

    void BuildRecallGrid()
    {
        recall.AllowUserToAddRows = false;
        recall.AllowUserToDeleteRows = false;
        recall.AllowUserToResizeRows = false;
        recall.RowHeadersVisible = false;
        recall.SelectionMode = DataGridViewSelectionMode.CellSelect;
        recall.BackgroundColor = SystemColors.Window;
        recall.BorderStyle = BorderStyle.FixedSingle;
        recall.AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill;
        recall.ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.AutoSize;
        recall.Columns.Add("event", L.T("set.moment"));
        recall.Columns[0].ReadOnly = true;
        recall.Columns[0].FillWeight = 150;
        recall.Columns[0].DefaultCellStyle.BackColor = SystemColors.Control;
        recall.Columns[0].DefaultCellStyle.SelectionBackColor = SystemColors.Control;
        recall.Columns[0].DefaultCellStyle.SelectionForeColor = SystemColors.ControlText;
        foreach (string g in Groups)
        {
            int i = recall.Columns.Add(g, L.T("set.recall." + g));
            recall.Columns[i].DefaultCellStyle.Alignment = DataGridViewContentAlignment.MiddleRight;
        }
        foreach (string ev in Moments) recall.Rows.Add(L.T("event." + ev));
        recall.ScrollBars = ScrollBars.None;
        recall.Width = Ui.Px(760);
        recall.Anchor = AnchorStyles.Left;
        recall.HandleCreated += delegate { BeginInvoke((MethodInvoker)FitRecallHeight); };
        recall.ColumnHeadersHeightChanged += delegate { FitRecallHeight(); };
    }

    // The whole table, no scroll bar.
    void FitRecallHeight()
    {
        int h = recall.ColumnHeadersHeight + 2;
        foreach (DataGridViewRow r in recall.Rows) h += r.Height;
        if (recall.Height != h) recall.Height = h;
        recall.ClearSelection();
    }

    static string Shown(object v)
    {
        try { return Convert.ToDouble(v, CultureInfo.InvariantCulture).ToString(L.Culture); } catch { return Convert.ToString(v); }
    }

    // ---- values -------------------------------------------------------------------------------------
    static string Repr(object v)
    {
        if (v == null) return "";
        if (v is bool) return (bool)v ? "true" : "false";
        if (v is string) return (string)v;
        var arr = v as object[];
        if (arr != null) { var s = new List<string>(); foreach (object x in arr) s.Add(Repr(x)); return string.Join("\n", s); }
        var list = v as System.Collections.ArrayList;
        if (list != null) return Repr(list.ToArray());
        var strs = v as string[];
        if (strs != null) return string.Join("\n", strs);
        try { return Convert.ToDouble(v, CultureInfo.InvariantCulture).ToString("R", CultureInfo.InvariantCulture); } catch { return Convert.ToString(v); }
    }

    static object Number(string text, bool integer)
    {
        string t = (text ?? "").Trim().Replace(',', '.');
        if (t == "") return null;
        double d;
        if (!double.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out d)) throw new MemiException(L.F("set.badNumber", text));
        if (integer) return (int)Math.Round(d);
        return d;
    }

    // Every setting the page shows, as the value to save (null: no value in a recall cell).
    Dictionary<string, object> Current()
    {
        var v = new Dictionary<string, object>();
        v["identity.agent"] = agent.Text.Trim();
        v["identity.family"] = Ui.Value(family).ToLowerInvariant();
        v["learn.mergeSimilarity"] = (double)merge.Value;
        v["diary.retentionDays"] = (int)retention.Value;
        v["diary.digestNotice"] = (int)notice.Value;
        for (int r = 0; r < Moments.Length; r++)
            for (int g = 0; g < Groups.Length; g++)
                v["recall." + Groups[g] + "." + Moments[r]] = Number(Convert.ToString(recall.Rows[r].Cells[g + 1].Value), Groups[g] != "minScore");
        v["server.host"] = host.Text.Trim();
        v["server.port"] = (int)port.Value;
        v["server.allowRemote"] = allowRemote.Checked;
        var hosts = new List<string>();
        foreach (string h in allowedHosts.Text.Split(new[] { ',', ';', ' ' }, StringSplitOptions.RemoveEmptyEntries)) hosts.Add(h.Trim());
        v["server.allowedHosts"] = hosts.ToArray();
        v["server.maxBodyMB"] = (int)maxBody.Value;
        v["proxy.enabled"] = proxy.Checked;
        v["updates.mode"] = Ui.Value(updates);
        v["updates.checkHours"] = (int)checkHours.Value;
        v["dataDir"] = dataDir.Text.Trim().Replace('\\', '/');
        return v;
    }

    static bool IsPersonal(string key)
    {
        string top = key.Split('.')[0];
        return top == "identity" || top == "recall" || top == "learn" || top == "diary";
    }

    // Changed settings: personal values and removals, computer values.
    void Diff(out Dictionary<string, object> personal, out List<string> unset, out Dictionary<string, object> computer)
    {
        personal = new Dictionary<string, object>();
        unset = new List<string>();
        computer = new Dictionary<string, object>();
        foreach (var kv in Current())
        {
            string was;
            loaded.TryGetValue(kv.Key, out was);
            string now = Repr(kv.Value);
            if (now == (was ?? "")) continue;
            if (!IsPersonal(kv.Key)) computer[kv.Key] = kv.Value;
            else if (kv.Value == null) unset.Add(kv.Key);
            else personal[kv.Key] = kv.Value;
        }
    }

    void Changed()
    {
        if (!filling) UpdateButtons();
    }

    void UpdateButtons()
    {
        Dictionary<string, object> personal, computer;
        List<string> unset;
        bool any = false, admin = false;
        try
        {
            Diff(out personal, out unset, out computer);
            any = personal.Count + unset.Count + computer.Count > 0;
            admin = computer.Count > 0;
        }
        catch (MemiException) { any = true; }
        save.Enabled = any && loadedOnce;
        cancel.Enabled = any && loadedOnce;
        Ui.Shield(save, admin);
    }

    public void Reload(bool force)
    {
        if (loadedOnce && !force && save.Enabled) return; // keep unsaved changes while moving between tabs
        Ui.Run(this, delegate { return Cli.Call("configGet", null); }, Fill);
    }

    void Fill(object r)
    {
        filling = true;
        try
        {
            object v = Json.Get(r, "values");
            userFile = Json.Str(r, "userFile");
            machineFile = Json.Str(r, "machineFile");
            userFileNote.Text = L.F("set.personalNote", userFile);
            machineFileNote.Text = L.F("set.computerNote", machineFile == "" ? Paths.Config : machineFile);
            agent.Text = Json.Str(v, "identity.agent");
            Ui.Select(family, Json.Str(v, "identity.family"));
            merge.Value = Clamp(merge, Json.Num(v, "learn.mergeSimilarity", 0.75));
            retention.Value = Clamp(retention, Json.Num(v, "diary.retentionDays", 60));
            notice.Value = Clamp(notice, Json.Num(v, "diary.digestNotice", 8));
            for (int ri = 0; ri < Moments.Length; ri++)
                for (int g = 0; g < Groups.Length; g++)
                {
                    object x = Json.Get(v, "recall." + Groups[g] + "." + Moments[ri]);
                    recall.Rows[ri].Cells[g + 1].Value = x == null ? "" : Shown(x);
                }
            FitRecallHeight();
            host.Text = Json.Str(v, "server.host");
            port.Value = Clamp(port, Json.Num(v, "server.port", 4777));
            allowRemote.Checked = Json.Bool(v, "server.allowRemote");
            allowedHosts.Text = string.Join(", ", Json.Strings(v, "server.allowedHosts"));
            maxBody.Value = Clamp(maxBody, Json.Num(v, "server.maxBodyMB", 8));
            proxy.Checked = Json.Bool(v, "proxy.enabled");
            Ui.Select(updates, Json.Str(v, "updates.mode"));
            checkHours.Value = Clamp(checkHours, Json.Num(v, "updates.checkHours", 24));
            dataDir.Text = Json.Str(v, "dataDir").Replace('/', '\\');
            loaded = new Dictionary<string, string>();
            foreach (var kv in Current()) loaded[kv.Key] = Repr(kv.Value);
            loadedOnce = true;
        }
        finally { filling = false; }
        UpdateButtons();
    }

    static decimal Clamp(NumericUpDown n, double v)
    {
        decimal d = (decimal)v;
        return d < n.Minimum ? n.Minimum : d > n.Maximum ? n.Maximum : d;
    }

    void Browse()
    {
        using (var d = new FolderBrowserDialog { Description = L.T("set.dataDir"), SelectedPath = dataDir.Text })
            if (d.ShowDialog(this) == DialogResult.OK) dataDir.Text = d.SelectedPath;
    }

    void Save()
    {
        ValidateChildren();
        Dictionary<string, object> personal, computer;
        List<string> unset;
        try { Diff(out personal, out unset, out computer); }
        catch (MemiException e) { Ui.Error(this, e.Message); return; }
        if (computer.ContainsKey("dataDir") && !Ui.Confirm(this, L.T("set.dataDirConfirm"))) return;
        save.Enabled = false;
        if (computer.Count > 0) tray.Applying = true;
        Ui.Run(this, delegate
        {
            if (personal.Count + unset.Count > 0)
                Cli.Call("configSet", Cli.P("target", "user", "values", personal, "unset", unset.ToArray()));
            return computer.Count > 0 ? Actions.SaveComputerSettings(computer) : 0;
        }, delegate(int rc)
        {
            if (rc == -1) Ui.Info(this, L.T("set.adminDeclined"));
            Reload(true);
        }, delegate
        {
            // Also after an error (shown by Ui.Run): the page keeps the edits.
            if (computer.Count > 0) tray.SettingsApplied();
            UpdateButtons();
        });
    }

    void ResetPersonal()
    {
        if (!Ui.Confirm(this, L.T("set.resetConfirm"))) return;
        Ui.Run(this, delegate
        {
            return Cli.Call("configSet", Cli.P("target", "user", "unset", new[] { "identity", "recall", "learn", "diary" }));
        }, delegate(object r) { Reload(true); });
    }

    void LanguageChanged()
    {
        string code = Ui.Value(language);
        if (code == L.Chosen) return;
        L.Choose(code);
        BeginInvoke((MethodInvoker)delegate { tray.Relocalize(); });
    }
}
