// The About tab (version, service, files, content, updates, links) and the Cloud sync tab (coming soon).
using System;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

sealed class AboutPage : UserControl
{
    const string Repo = "https://github.com/GexyLab/memi";
    readonly TrayContext tray;
    readonly PictureBox dot = new PictureBox { SizeMode = PictureBoxSizeMode.CenterImage, Anchor = AnchorStyles.Left };
    readonly Label status = Ui.Label("");
    readonly Button service;
    readonly TableLayoutPanel files = Ui.Grid(3);
    readonly Label content = Ui.Label(""), node = Ui.Label("");
    readonly Label updateResult = Ui.Label("");
    readonly LinkLabel download = new LinkLabel { AutoSize = true, Visible = false, Margin = new Padding(3, 6, 3, 3) };
    string downloadUrl = Repo + "/releases/latest";

    public AboutPage(TrayContext tray)
    {
        this.tray = tray;
        AutoScroll = true;
        var stack = Ui.Grid(1);
        stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        var head = Ui.Grid(2);
        var logo = new PictureBox { Image = Art.Draw(Ui.Px(64), null), Size = new Size(Ui.Px(64), Ui.Px(64)), Margin = new Padding(0, 0, Ui.Px(12), 0) };
        head.Controls.Add(logo, 0, 0);
        head.SetRowSpan(logo, 2);
        var title = Ui.Label("Memi (Agentic Memory) " + tray.Version);
        title.Font = new Font(Font.FontFamily, Font.Size * 1.5f, FontStyle.Bold);
        head.Controls.Add(title, 1, 0);
        var statusRow = Ui.Row();
        dot.Size = new Size(Ui.Px(14), Ui.Px(24));
        service = Ui.Button(L.T("tray.restart"), delegate { Actions.RestartService(); tray.PollNow(); });
        Ui.Shield(service, true);
        statusRow.Controls.AddRange(new Control[] { dot, status, service });
        head.Controls.Add(statusRow, 1, 1);
        stack.Controls.Add(head);

        files.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        files.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        files.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        files.Margin = new Padding(0, Ui.Px(14), 0, 0);
        stack.Controls.Add(files);

        var facts = Ui.Grid(2);
        facts.Controls.Add(Ui.Label(L.T("about.content")), 0, 0);
        facts.Controls.Add(content, 1, 0);
        facts.Controls.Add(Ui.Label(L.T("about.node")), 0, 1);
        facts.Controls.Add(node, 1, 1);
        stack.Controls.Add(facts);

        var update = Ui.Row();
        update.Margin = new Padding(0, Ui.Px(12), 0, 0);
        update.Controls.Add(Ui.Button(L.T("about.check"), delegate { CheckUpdates(); }));
        update.Controls.Add(updateResult);
        download.Text = L.T("about.download");
        download.LinkClicked += delegate { Actions.Open(downloadUrl); };
        update.Controls.Add(download);
        stack.Controls.Add(update);
        stack.Controls.Add(Ui.Note(L.T("about.checkNote")));

        var links = Ui.Row();
        links.Margin = new Padding(0, Ui.Px(12), 0, 0);
        AddLink(links, L.T("about.guide"), delegate { Actions.Open(L.GuideUrl); });
        AddLink(links, L.T("about.changes"), delegate { Actions.Open(Repo + "/blob/main/CHANGELOG.md"); });
        AddLink(links, L.T("about.license"), delegate { OpenLocal("LICENSE.txt", Repo + "/blob/main/LICENSE"); });
        AddLink(links, L.T("about.notices"), delegate { OpenLocal("THIRD-PARTY-NOTICES.md", Repo + "/blob/main/packaging/THIRD-PARTY-NOTICES.md"); });
        AddLink(links, L.T("about.issue"), delegate { Actions.Open(Repo + "/issues"); });
        stack.Controls.Add(links);
        stack.Controls.Add(Ui.Note("© Eugenio Liguori · PolyForm Noncommercial 1.0.0"));

        Controls.Add(stack);
        EventHandler onStatus = delegate { if (!IsDisposed) ShowStatus(); };
        tray.StatusChanged += onStatus;
        Disposed += delegate { tray.StatusChanged -= onStatus; };
        ShowStatus();
        Files(null);
    }

    static void AddLink(FlowLayoutPanel row, string text, Action click)
    {
        var l = new LinkLabel { Text = text, AutoSize = true, Margin = new Padding(3, 3, Ui.Px(14), 3) };
        l.LinkClicked += delegate { click(); };
        row.Controls.Add(l);
    }

    static void OpenLocal(string name, string url)
    {
        string f = Path.Combine(Paths.App, name);
        if (File.Exists(f)) Actions.OpenInNotepad(f); else Actions.Open(url);
    }

    void ShowStatus()
    {
        State s = tray.Current;
        var old = dot.Image;
        dot.Image = Art.Dot(TrayContext.DotColor(s), Ui.Px(11));
        if (old != null) old.Dispose();
        status.Text = L.T("about.service") + ": " + TrayContext.Label(s) + (s == State.Running && tray.Where != "" ? " · " + tray.Where : "");
        service.Text = s == State.Stopped ? L.T("tray.start") : L.T("tray.restart");
        service.Visible = s != State.Missing;
    }

    public void Reload()
    {
        tray.PollNow();
        Ui.Run(this, delegate { return Cli.Call("info", null); }, Files);
    }

    void Files(object info)
    {
        files.SuspendLayout();
        files.Controls.Clear();
        files.RowStyles.Clear();
        double mb = Json.Num(info, "dbBytes", 0) / 1048576.0;
        AddPath(0, L.T("about.program"), Paths.App);
        AddPath(1, L.T("about.computerFile"), info != null && Json.Str(info, "configFile") != "" ? Json.Str(info, "configFile") : Paths.Config);
        AddPath(2, L.T("about.personalFile"), Json.Str(info, "userFile"));
        AddPath(3, L.T("about.memory"), Json.Str(info, "db"), info != null ? " · " + mb.ToString("0.0", L.Culture) + " MB" : "");
        AddPath(4, L.T("about.logs"), Paths.Logs);
        files.ResumeLayout();
        if (info != null)
        {
            content.Text = L.F("about.counts", Json.Str(info, "counts.active"), Json.Str(info, "counts.inactive"), Json.Str(info, "counts.pending"), Json.Str(info, "counts.agents"));
            node.Text = Json.Str(info, "node");
        }
    }

    void AddPath(int row, string label, string path) { AddPath(row, label, path, ""); }

    void AddPath(int row, string label, string path, string extra)
    {
        files.Controls.Add(Ui.Label(label), 0, row);
        var box = new TextBox { Text = path + extra, ReadOnly = true, BorderStyle = BorderStyle.None, BackColor = SystemColors.Window, Dock = DockStyle.Fill, Margin = new Padding(3, 7, 3, 3), Font = new Font("Consolas", Font.Size) };
        files.Controls.Add(box, 1, row);
        var open = Ui.Button(L.T("about.open"), delegate { Actions.Reveal(path); });
        open.Enabled = path != "";
        files.Controls.Add(open, 2, row);
    }

    // Asks GitHub for the latest release, only when the button is pressed.
    void CheckUpdates()
    {
        updateResult.Text = L.T("about.checking");
        download.Visible = false;
        string mine = tray.Version;
        Ui.Run(this, delegate
        {
            ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; // TLS 1.2
            var req = (HttpWebRequest)WebRequest.Create("https://api.github.com/repos/GexyLab/memi/releases/latest");
            req.UserAgent = "Memi/" + mine;
            req.Accept = "application/vnd.github+json";
            req.Timeout = 15000;
            using (var r = req.GetResponse())
            using (var s = new StreamReader(r.GetResponseStream()))
                return Json.Parse(s.ReadToEnd());
        }, delegate(object rel)
        {
            string tag = Json.Str(rel, "tag_name").TrimStart('v', 'V');
            string url = Json.Str(rel, "html_url");
            if (url != "") downloadUrl = url;
            Version latest, current;
            if (!System.Version.TryParse(Regex.Replace(tag, "[^0-9.].*$", ""), out latest)) { updateResult.Text = L.T("about.checkFailed"); return; }
            if (!System.Version.TryParse(Regex.Replace(mine, "[^0-9.].*$", ""), out current)) current = new Version(0, 0);
            if (latest > current) { updateResult.Text = L.F("about.newer", tag); download.Visible = true; }
            else updateResult.Text = L.F("about.upToDate", mine);
        }, delegate { if (updateResult.Text == L.T("about.checking")) updateResult.Text = L.T("about.checkFailed"); });
    }
}

sealed class CloudPage : UserControl
{
    public CloudPage()
    {
        var stack = new TableLayoutPanel { ColumnCount = 1, Dock = DockStyle.Fill, Padding = new Padding(Ui.Px(40), Ui.Px(30), Ui.Px(40), 0) };
        stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        var icon = new Label { Text = "☁", Font = new Font("Segoe UI Symbol", Font.Size * 4), AutoSize = true, ForeColor = Art.Brand, Anchor = AnchorStyles.Top };
        var title = new Label { Text = L.T("cloud.title"), AutoSize = true, Anchor = AnchorStyles.Top, Font = new Font(Font.FontFamily, Font.Size * 1.4f, FontStyle.Bold) };
        var text = new Label { Text = L.T("cloud.text"), AutoSize = true, Anchor = AnchorStyles.Top, MaximumSize = new Size(Ui.Px(560), 0), TextAlign = ContentAlignment.TopCenter, Margin = new Padding(3, Ui.Px(6), 3, Ui.Px(18)) };
        stack.Controls.Add(icon);
        stack.Controls.Add(title);
        stack.Controls.Add(text);

        var account = Ui.Grid(3);
        account.Controls.Add(Ui.Label(L.T("cloud.state")), 0, 0);
        account.Controls.Add(Ui.Label(L.T("cloud.notConnected")), 1, 0);
        account.Controls.Add(Ui.Button(L.T("cloud.connect"), null), 2, 0);
        var sync = Ui.Grid(1);
        sync.Controls.Add(new CheckBox { Text = L.T("cloud.auto"), AutoSize = true });
        sync.Controls.Add(Ui.Note(L.T("cloud.last")));
        var g1 = Ui.Group(L.T("cloud.account"), account);
        var g2 = Ui.Group(L.T("cloud.sync"), sync);
        foreach (GroupBox g in new[] { g1, g2 })
        {
            g.Enabled = false;
            g.Dock = DockStyle.None;
            g.Anchor = AnchorStyles.Top;
            g.MinimumSize = new Size(Ui.Px(520), 0);
            stack.Controls.Add(g);
        }
        Controls.Add(stack);
    }
}
