// The Memory tab: rules (search, edit, confirm, retire, delete, add), raw events waiting for consolidation, and
// the connected agents. Everything done here counts as said by the user (family "user" in amem rpc).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Windows.Forms;

sealed class MemoryPage : UserControl
{
    readonly TabControl inner = new TabControl { Dock = DockStyle.Fill };
    readonly RulesView rules;
    readonly PendingView pending;
    readonly AgentsView agents;

    public MemoryPage()
    {
        rules = new RulesView(this);
        pending = new PendingView(this);
        agents = new AgentsView(this);
        foreach (Control c in new Control[] { rules, pending, agents })
        {
            var p = new TabPage { Padding = new Padding(Ui.Px(8)), UseVisualStyleBackColor = true };
            c.Dock = DockStyle.Fill;
            p.Controls.Add(c);
            inner.TabPages.Add(p);
        }
        Titles(-1, -1, -1);
        Controls.Add(inner);
    }

    public void Titles(int active, int waiting, int connected)
    {
        inner.TabPages[0].Text = active < 0 ? L.T("mem.rules") : L.F("mem.rulesN", active);
        inner.TabPages[1].Text = waiting < 0 ? L.T("mem.pending") : L.F("mem.pendingN", waiting);
        inner.TabPages[2].Text = connected < 0 ? L.T("mem.agents") : L.F("mem.agentsN", connected);
    }

    int nActive = -1, nPending = -1, nAgents = -1;
    public void SetActive(int n) { nActive = n; Titles(nActive, nPending, nAgents); }
    public void SetPending(int n) { nPending = n; Titles(nActive, nPending, nAgents); }
    public void SetAgents(int n) { nAgents = n; Titles(nActive, nPending, nAgents); }

    public void Reload()
    {
        Ui.Run(this, delegate { return Cli.Batch("list", "digest", "agents"); }, delegate(object[] r)
        {
            rules.Fill(r[0]);
            pending.Fill(r[1]);
            agents.Fill(r[2]);
        });
    }

    public static string FamilyText(string f)
    {
        return f == "user" ? L.T("family.user") : f;
    }

    public static string Date(object iso)
    {
        string s = Convert.ToString(iso);
        DateTime d;
        if (DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out d))
            return d.ToLocalTime().ToString("g", L.Culture);
        return s;
    }
}

// ---- Rules -------------------------------------------------------------------------------------------------
sealed class RulesView : UserControl
{
    static readonly string[] Kinds = { "core", "rule", "fact", "pointer", "open" };
    static readonly string[] Scopes = { "person", "env", "project", "agent" };

    readonly MemoryPage page;
    readonly TextBox search = new TextBox { Width = Ui.Px(220) };
    readonly ComboBox fKind, fScope, fStatus, fFrom;
    readonly ListView list = Ui.List("ID", 60, "", 80, "", 150, "", 90, "", 66, "", 96, "+/−", 60, "", 400);
    readonly TextBox text = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, Height = Ui.Px(52) };
    readonly TextBox why = new TextBox(), kw = new TextBox(), tool = new TextBox(), key = new TextBox();
    readonly TextBox cmd = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, Height = Ui.Px(40) };
    readonly TextBox paths = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, Height = Ui.Px(40) };
    readonly CheckBox exact = new CheckBox { AutoSize = true }, always = new CheckBox { AutoSize = true };
    readonly ComboBox kind, scope;
    readonly Label meta = Ui.Note("");
    readonly Button confirm, wrong, retire, delete, add, save;
    readonly TableLayoutPanel editor = Ui.Grid(4);
    object[] all = new object[0];
    Dictionary<string, object> current; // the selected node; null when adding a new one
    bool adding;

    public RulesView(MemoryPage page)
    {
        this.page = page;
        string[] heads = { "ID", L.T("rule.kind"), L.T("rule.scope"), L.T("rule.source"), L.T("rule.trust"), L.T("rule.fired"), "+/−", L.T("rule.text") };
        for (int i = 0; i < heads.Length; i++) list.Columns[i].Text = heads[i];
        list.Columns[4].TextAlign = HorizontalAlignment.Right;
        list.Columns[5].TextAlign = HorizontalAlignment.Right;
        Ui.FillLastColumn(list);
        list.MultiSelect = false;

        fKind = Ui.Combo(false, Items("", L.T("rule.allKinds"), Kinds, "kind."));
        fScope = Ui.Combo(false, Items("", L.T("rule.allScopes"), Scopes, "scope."));
        fStatus = Ui.Combo(false, new Item("active", L.T("rule.statusActive")), new Item("inactive", L.T("rule.statusInactive")), new Item("", L.T("rule.statusAll")));
        fFrom = Ui.Combo(false, new Item("", L.T("rule.allSources")));
        foreach (ComboBox c in new[] { fKind, fScope, fStatus, fFrom }) { c.Width = Ui.Px(140); c.SelectedIndex = 0; c.SelectedIndexChanged += delegate { Refill(); }; }
        Ui.Cue(search, L.T("rule.search"));
        search.TextChanged += delegate { Refill(); };

        var filters = Ui.Row();
        filters.Controls.Add(search);
        foreach (ComboBox c in new[] { fKind, fScope, fStatus, fFrom }) filters.Controls.Add(c);
        filters.Controls.Add(Ui.Button(L.T("refresh"), delegate { page.Reload(); }));

        kind = Ui.Combo(false, Items(null, null, Kinds, "kind."));
        scope = Ui.Combo(false, Items(null, null, Scopes, "scope."));
        scope.SelectedIndexChanged += delegate { key.Enabled = Ui.Value(scope) != "person"; };
        exact.Text = L.T("rule.exact");
        always.Text = L.T("rule.always");

        editor.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        editor.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 60));
        editor.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        editor.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 40));
        Field(0, 0, L.T("rule.text"), text, 3);
        Field(1, 0, L.T("rule.why"), why, 3);
        Field(2, 0, L.T("rule.kw"), kw, 1);
        Field(2, 2, L.T("rule.tool"), tool, 1);
        Field(3, 0, L.T("rule.cmd"), cmd, 1);
        Field(3, 2, L.T("rule.path"), paths, 1);
        Field(4, 0, L.T("rule.kind"), kind, 1);
        var scopeRow = Ui.Row();
        scope.Width = Ui.Px(130);
        key.Width = Ui.Px(200);
        Ui.Cue(key, L.T("rule.keyCue"));
        scopeRow.Controls.Add(scope);
        scopeRow.Controls.Add(key);
        Field(4, 2, L.T("rule.scope"), scopeRow, 1);
        var checks = Ui.Row();
        checks.Controls.Add(exact);
        checks.Controls.Add(always);
        editor.Controls.Add(checks, 1, 5);
        editor.SetColumnSpan(checks, 3);
        editor.Controls.Add(meta, 1, 6);
        editor.SetColumnSpan(meta, 3);

        confirm = Ui.Button(L.T("rule.confirm"), delegate { Feedback(true); });
        wrong = Ui.Button(L.T("rule.wrong"), delegate { Feedback(false); });
        retire = Ui.Button(L.T("rule.retire"), delegate { RetireOrRestore(); });
        delete = Ui.Button(L.T("rule.delete"), delegate { Delete(); });
        add = Ui.Button(L.T("rule.new"), delegate { StartNew(); });
        save = Ui.Button(L.T("rule.save"), delegate { Save(); });
        var left = Ui.Row();
        left.Controls.AddRange(new Control[] { confirm, wrong, retire, delete });
        var right = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill, WrapContents = false };
        right.Controls.Add(save);
        right.Controls.Add(add);
        var buttons = new TableLayoutPanel { ColumnCount = 2, AutoSize = true, Dock = DockStyle.Top };
        buttons.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        buttons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        buttons.Controls.Add(left, 0, 0);
        buttons.Controls.Add(right, 1, 0);

        var bottom = new Panel { Dock = DockStyle.Bottom, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(0, Ui.Px(8), 0, 0) };
        var bottomStack = Ui.Grid(1);
        bottomStack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        editor.Dock = DockStyle.Fill;
        buttons.Dock = DockStyle.Fill;
        bottomStack.Controls.Add(editor);
        bottomStack.Controls.Add(buttons);
        bottom.Controls.Add(bottomStack);

        list.SelectedIndexChanged += delegate { OnSelection(); };
        Controls.Add(list);
        Controls.Add(filters);
        Controls.Add(bottom);
        filters.Padding = new Padding(0, 0, 0, Ui.Px(6));
        Edit(null);
    }

    static Item[] Items(string firstValue, string firstText, string[] values, string prefix)
    {
        var l = new List<Item>();
        if (firstText != null) l.Add(new Item(firstValue, firstText));
        foreach (string v in values) l.Add(new Item(v, L.T(prefix + v)));
        return l.ToArray();
    }

    void Field(int row, int col, string label, Control c, int span)
    {
        editor.Controls.Add(Ui.Label(label), col, row);
        c.Dock = DockStyle.Fill;
        editor.Controls.Add(c, col + 1, row);
        if (span > 1) editor.SetColumnSpan(c, span);
    }

    public void Fill(object rows)
    {
        all = Json.Arr(rows);
        int active = 0;
        var families = new SortedSet<string>();
        foreach (object o in all)
        {
            if (Json.Str(o, "status") == "active") active++;
            families.Add(Json.Str(o, "source_family"));
        }
        page.SetActive(active);
        string from = Ui.Value(fFrom);
        fFrom.Items.Clear();
        fFrom.Items.Add(new Item("", L.T("rule.allSources")));
        foreach (string f in families) fFrom.Items.Add(new Item(f, MemoryPage.FamilyText(f)));
        Ui.Select(fFrom, from);
        Refill();
    }

    // The list, filtered; keeps the selection.
    void Refill()
    {
        string keep = current != null ? Json.Str(current, "id") : null;
        string q = search.Text.Trim().ToLowerInvariant();
        string k = Ui.Value(fKind), s = Ui.Value(fScope), st = Ui.Value(fStatus), from = Ui.Value(fFrom);
        list.BeginUpdate();
        list.Items.Clear();
        foreach (object o in all)
        {
            string status = Json.Str(o, "status");
            if (k != "" && Json.Str(o, "kind") != k) continue;
            if (s != "" && Json.Str(o, "scope") != s) continue;
            if (st == "active" && status != "active") continue;
            if (st == "inactive" && status == "active") continue;
            if (from != "" && Json.Str(o, "source_family") != from) continue;
            if (q != "" && (Json.Str(o, "text") + " " + Json.Str(o, "why") + " " + Json.Str(o, "id") + " " + Json.Str(o, "scope_key")).ToLowerInvariant().IndexOf(q, StringComparison.Ordinal) < 0) continue;
            string sk = Json.Str(o, "scope_key");
            var it = new ListViewItem(new[] {
                Json.Str(o, "id"), L.T("kind." + Json.Str(o, "kind")),
                L.T("scope." + Json.Str(o, "scope")) + (sk != "" ? ": " + sk : ""),
                MemoryPage.FamilyText(Json.Str(o, "source_family")),
                Json.Num(o, "trust", 0).ToString("0.00", L.Culture), Json.Str(o, "fired"),
                "+" + Json.Str(o, "confirmed") + " −" + Json.Str(o, "contradicted"),
                (status != "active" ? "(" + L.T("status." + status) + ") " : "") + Json.Str(o, "text").Replace("\n", " "),
            });
            it.Tag = o;
            if (status != "active") it.ForeColor = SystemColors.GrayText;
            list.Items.Add(it);
            if (keep != null && Json.Str(o, "id") == keep) it.Selected = true;
        }
        list.EndUpdate();
        if (list.SelectedItems.Count > 0) list.SelectedItems[0].EnsureVisible();
        else if (!adding) Edit(null);
    }

    void OnSelection()
    {
        if (list.SelectedItems.Count == 0) { if (!adding) Edit(null); return; }
        adding = false;
        Edit(Json.Obj(list.SelectedItems[0].Tag));
    }

    void Edit(Dictionary<string, object> n)
    {
        current = n;
        bool has = n != null;
        foreach (Control c in new Control[] { text, why, kw, tool, cmd, paths, kind, scope, key, exact, always }) c.Enabled = has || adding;
        text.Text = has ? Json.Str(n, "text") : "";
        why.Text = has ? Json.Str(n, "why") : "";
        kw.Text = has ? string.Join(", ", Json.Strings(n, "triggers.kw")) : "";
        tool.Text = has ? string.Join(", ", Json.Strings(n, "triggers.tool")) : "";
        cmd.Text = has ? string.Join("\r\n", Json.Strings(n, "triggers.cmd")) : "";
        paths.Text = has ? string.Join("\r\n", Json.Strings(n, "triggers.path")) : "";
        exact.Checked = has && Json.Bool(n, "triggers.exact");
        always.Checked = has && Json.Bool(n, "triggers.always");
        Ui.Select(kind, has ? Json.Str(n, "kind") : "rule");
        Ui.Select(scope, has ? Json.Str(n, "scope") : "person");
        key.Text = has ? Json.Str(n, "scope_key") : "";
        key.Enabled = (has || adding) && Ui.Value(scope) != "person";
        bool active = has && Json.Str(n, "status") == "active";
        meta.Text = has ? L.F("rule.meta", Json.Str(n, "id"), L.T("basis." + Json.Str(n, "basis")), MemoryPage.FamilyText(Json.Str(n, "source_family")),
            Json.Str(n, "source_agent"), MemoryPage.Date(Json.Get(n, "created")),
            Json.Get(n, "last_fired") != null ? MemoryPage.Date(Json.Get(n, "last_fired")) : "—", L.T("status." + Json.Str(n, "status")))
            : adding ? L.T("rule.newNote") : L.T("rule.none");
        confirm.Enabled = active;
        wrong.Enabled = active;
        retire.Enabled = has;
        retire.Text = has && !active ? L.T("rule.restore") : L.T("rule.retire");
        delete.Enabled = has && !active;
        save.Enabled = has || adding;
        save.Text = adding ? L.T("rule.add") : L.T("rule.save");
    }

    void StartNew()
    {
        adding = true;
        list.SelectedItems.Clear();
        Edit(null);
        text.Focus();
    }

    Dictionary<string, object> Triggers()
    {
        return Cli.P("kw", kw.Text, "tool", tool.Text, "cmd", cmd.Text, "path", paths.Text, "exact", exact.Checked, "always", always.Checked);
    }

    void Save()
    {
        string sc = Ui.Value(scope), k = key.Text.Trim();
        if (text.Text.Trim() == "") { Ui.Error(this, L.T("rule.needText")); return; }
        if ((sc == "agent" || sc == "project") && k == "") { Ui.Error(this, L.T("rule.needKey")); return; }
        var p = Cli.P("text", text.Text.Trim(), "why", why.Text.Trim(), "kind", Ui.Value(kind), "scope", sc, "triggers", Triggers());
        if (sc == "person") p["scope_key"] = null;
        else if (k != "") p["scope_key"] = k;
        if (adding)
        {
            Ui.Run(this, delegate { return Cli.Call("learn", p); }, delegate(object r)
            {
                adding = false;
                if (Json.Bool(r, "merged")) Ui.Info(this, L.F("rule.merged", Json.Str(r, "id")));
                current = Cli.P("id", Json.Str(r, "id"));
                page.Reload();
            });
            return;
        }
        p["id"] = Json.Str(current, "id");
        Ui.Run(this, delegate { return Cli.Call("edit", p); }, delegate(object r) { page.Reload(); });
    }

    void Feedback(bool ok)
    {
        if (current == null) return;
        string reason = "";
        if (!ok)
        {
            reason = Ui.Prompt(this, L.T("rule.wrongTitle"), L.T("rule.wrongReason"), "");
            if (reason == null) return;
        }
        string id = Json.Str(current, "id");
        Ui.Run(this, delegate
        {
            return Cli.Call("feedback", Cli.P("id", id, "verdict", ok ? "confirm" : "contradict", "reason", reason));
        }, delegate(object r) { page.Reload(); });
    }

    void RetireOrRestore()
    {
        if (current == null) return;
        string id = Json.Str(current, "id");
        string method = Json.Str(current, "status") == "active" ? "retire" : "restore";
        Ui.Run(this, delegate { return Cli.Call(method, Cli.P("id", id)); }, delegate(object r) { page.Reload(); });
    }

    void Delete()
    {
        if (current == null) return;
        string id = Json.Str(current, "id");
        if (!Ui.Confirm(this, L.F("rule.deleteConfirm", id, Json.Str(current, "text")))) return;
        Ui.Run(this, delegate { return Cli.Call("delete", Cli.P("id", id)); }, delegate(object r) { current = null; page.Reload(); });
    }
}

// ---- Events waiting for consolidation ----------------------------------------------------------------------
sealed class PendingView : UserControl
{
    readonly MemoryPage page;
    readonly ListView list = Ui.List("#", 50, "", 120, "", 110, "", 160, "", 90, "", 400);
    readonly TextBox detail = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill };
    readonly Button done, drop, doneAll;

    public PendingView(MemoryPage page)
    {
        this.page = page;
        string[] heads = { "#", L.T("ev.when"), L.T("ev.agent"), L.T("ev.project"), L.T("ev.type"), L.T("ev.text") };
        for (int i = 0; i < heads.Length; i++) list.Columns[i].Text = heads[i];
        Ui.FillLastColumn(list);
        list.MultiSelect = true;
        list.SelectedIndexChanged += delegate { OnSelection(); };

        var note = Ui.Note(L.T("ev.note"));
        note.Dock = DockStyle.Top;
        note.MaximumSize = new Size(Ui.Px(900), 0);

        done = Ui.Button(L.T("ev.done"), delegate { Mark(false); });
        drop = Ui.Button(L.T("ev.drop"), delegate { Mark(true); });
        doneAll = Ui.Button(L.T("ev.doneAll"), delegate { MarkAll(); });
        var buttons = Ui.Row();
        buttons.Controls.AddRange(new Control[] { done, drop, doneAll, Ui.Button(L.T("refresh"), delegate { page.Reload(); }) });
        buttons.Dock = DockStyle.Bottom;
        buttons.Padding = new Padding(0, Ui.Px(6), 0, 0);

        var split = new SplitContainer { Dock = DockStyle.Fill, Orientation = Orientation.Horizontal };
        split.Panel1.Controls.Add(list);
        split.Panel2.Controls.Add(detail);
        Controls.Add(split);
        Controls.Add(note);
        Controls.Add(buttons);
        Load += delegate { try { split.SplitterDistance = Math.Max(Ui.Px(120), split.Height * 2 / 3); } catch { } };
        OnSelection();
    }

    public void Fill(object rows)
    {
        object[] all = Json.Arr(rows);
        page.SetPending(all.Length);
        list.BeginUpdate();
        list.Items.Clear();
        foreach (object o in all)
        {
            var it = new ListViewItem(new[] {
                Json.Str(o, "id"), MemoryPage.Date(Json.Str(o, "ts") + ":00Z"), Json.Str(o, "agent"), Json.Str(o, "project"),
                L.T("flag." + (Json.Str(o, "flag") != "" ? Json.Str(o, "flag") : Json.Str(o, "kind"))), Json.Str(o, "text").Replace("\n", " "),
            });
            it.Tag = o;
            list.Items.Add(it);
        }
        list.EndUpdate();
        OnSelection();
    }

    void OnSelection()
    {
        int n = list.SelectedItems.Count;
        done.Enabled = n > 0;
        drop.Enabled = n > 0;
        doneAll.Enabled = list.Items.Count > 0;
        if (n == 1)
        {
            object o = list.SelectedItems[0].Tag;
            string before = Json.Str(o, "before");
            detail.Text = Json.Str(o, "text").Replace("\n", "\r\n") + (before != "" ? "\r\n\r\n" + L.T("ev.before") + "\r\n" + before.Replace("\n", "\r\n") : "");
        }
        else detail.Text = "";
    }

    string[] Selected()
    {
        var ids = new List<string>();
        foreach (ListViewItem it in list.SelectedItems) ids.Add(Json.Str(it.Tag, "id"));
        return ids.ToArray();
    }

    void Mark(bool discard)
    {
        string[] ids = Selected();
        if (ids.Length == 0) return;
        if (discard && !Ui.Confirm(this, L.F("ev.dropConfirm", ids.Length))) return;
        Ui.Run(this, delegate { return Cli.Call(discard ? "digestDrop" : "digestDone", Cli.P("ids", ids)); }, delegate(object r) { page.Reload(); });
    }

    void MarkAll()
    {
        if (!Ui.Confirm(this, L.T("ev.doneAllConfirm"))) return;
        Ui.Run(this, delegate { return Cli.Call("digestDone", Cli.P("ids", "all")); }, delegate(object r) { page.Reload(); });
    }
}

// ---- Agents ------------------------------------------------------------------------------------------------
sealed class AgentsView : UserControl
{
    static readonly string[] Families = { "claude", "chatgpt", "deepseek", "gemini", "local", "lilos" };
    readonly MemoryPage page;
    readonly ListView list = Ui.List("ID", 120, "", 140, "", 90, "", 110, "", 220, "", 130, "", 90);
    readonly Button revoke;

    public AgentsView(MemoryPage page)
    {
        this.page = page;
        string[] heads = { "ID", L.T("ag.name"), L.T("ag.family"), L.T("ag.perms"), L.T("ag.upstream"), L.T("ag.created"), L.T("ag.status") };
        for (int i = 0; i < heads.Length; i++) list.Columns[i].Text = heads[i];
        list.MultiSelect = false;
        var note = Ui.Note(L.T("ag.note"));
        note.Dock = DockStyle.Top;
        note.MaximumSize = new Size(Ui.Px(900), 0);
        revoke = Ui.Button(L.T("ag.revoke"), delegate { Revoke(); });
        var buttons = Ui.Row();
        buttons.Controls.AddRange(new Control[] { Ui.Button(L.T("ag.add"), delegate { AddAgent(); }), revoke, Ui.Button(L.T("refresh"), delegate { page.Reload(); }) });
        buttons.Dock = DockStyle.Bottom;
        buttons.Padding = new Padding(0, Ui.Px(6), 0, 0);
        list.SelectedIndexChanged += delegate { OnSelection(); };
        Controls.Add(list);
        Controls.Add(note);
        Controls.Add(buttons);
        OnSelection();
    }

    public void Fill(object rows)
    {
        object[] all = Json.Arr(rows);
        int active = 0;
        list.BeginUpdate();
        list.Items.Clear();
        foreach (object o in all)
        {
            bool revoked = Json.Num(o, "revoked", 0) != 0;
            if (!revoked) active++;
            string up = Json.Str(o, "upstream");
            var it = new ListViewItem(new[] {
                Json.Str(o, "id"), Json.Str(o, "name"), Json.Str(o, "family"),
                Json.Str(o, "perms") == "r" ? L.T("ag.read") : L.T("ag.readWrite"),
                up != "" ? up + " (" + Json.Str(o, "style") + ")" : "—", MemoryPage.Date(Json.Get(o, "created")),
                revoked ? L.T("ag.revoked") : L.T("ag.active"),
            });
            it.Tag = o;
            if (revoked) it.ForeColor = SystemColors.GrayText;
            list.Items.Add(it);
        }
        list.EndUpdate();
        page.SetAgents(active);
        OnSelection();
    }

    void OnSelection()
    {
        revoke.Enabled = list.SelectedItems.Count == 1 && Json.Num(list.SelectedItems[0].Tag, "revoked", 0) == 0;
    }

    void Revoke()
    {
        if (list.SelectedItems.Count != 1) return;
        string id = Json.Str(list.SelectedItems[0].Tag, "id");
        var r = MessageBox.Show(this, L.F("ag.revokeConfirm", id), "Memi", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button3);
        if (r == DialogResult.Cancel) return;
        bool purge = r == DialogResult.Yes;
        Ui.Run(this, delegate { return Cli.Call("agentRevoke", Cli.P("id", id, "purge", purge)); }, delegate(object x) { page.Reload(); });
    }

    void AddAgent()
    {
        using (var f = new Form { Text = L.T("ag.addTitle"), FormBorderStyle = FormBorderStyle.FixedDialog, MinimizeBox = false, MaximizeBox = false, ShowInTaskbar = false,
            StartPosition = FormStartPosition.CenterParent, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Font = SystemFonts.MessageBoxFont, Padding = new Padding(Ui.Px(10)) })
        {
            var id = new TextBox { Width = Ui.Px(260) };
            var name = new TextBox { Width = Ui.Px(260) };
            var famItems = new List<Item>();
            foreach (string x in Families) famItems.Add(new Item(x, x));
            var family = Ui.Combo(true, famItems.ToArray());
            family.SelectedIndex = 1;
            var perms = Ui.Combo(false, new Item("rw", L.T("ag.readWrite")), new Item("r", L.T("ag.read")));
            perms.SelectedIndex = 0;
            var upstream = new TextBox { Width = Ui.Px(260) };
            Ui.Cue(upstream, "https://api.openai.com");
            var style = Ui.Combo(false, new Item("openai", "OpenAI"), new Item("anthropic", "Anthropic"));
            style.SelectedIndex = 0;
            var g = Ui.Grid(2);
            string[] labels = { L.T("ag.id"), L.T("ag.name"), L.T("ag.family"), L.T("ag.perms"), L.T("ag.upstream"), L.T("ag.style") };
            Control[] fields = { id, name, family, perms, upstream, style };
            for (int i = 0; i < labels.Length; i++) { g.Controls.Add(Ui.Label(labels[i]), 0, i); g.Controls.Add(fields[i], 1, i); }
            var hint = Ui.Note(L.T("ag.upstreamNote"));
            hint.MaximumSize = new Size(Ui.Px(420), 0);
            g.Controls.Add(hint, 1, labels.Length);
            var ok = Ui.Button(L.T("ag.create"), null);
            var cancel = Ui.Button(L.T("cancel"), null);
            cancel.DialogResult = DialogResult.Cancel;
            var b = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
            b.Controls.Add(cancel);
            b.Controls.Add(ok);
            g.Controls.Add(b, 1, labels.Length + 1);
            f.Controls.Add(g);
            f.AcceptButton = ok;
            f.CancelButton = cancel;
            object result = null;
            ok.Click += delegate
            {
                if (id.Text.Trim() == "") { Ui.Error(f, L.T("ag.needId")); return; }
                var p = Cli.P("id", id.Text.Trim(), "name", name.Text.Trim() == "" ? null : name.Text.Trim(), "family", Ui.Value(family),
                    "perms", Ui.Value(perms), "upstream", upstream.Text.Trim() == "" ? null : upstream.Text.Trim(),
                    "style", upstream.Text.Trim() == "" ? null : Ui.Value(style));
                try { f.Cursor = Cursors.WaitCursor; result = Cli.Call("agentAdd", p); f.DialogResult = DialogResult.OK; }
                catch (Exception e) { f.Cursor = Cursors.Default; Ui.Error(f, e.Message); }
            };
            if (f.ShowDialog(this) != DialogResult.OK || result == null) return;
            ShowToken(result);
            page.Reload();
        }
    }

    void ShowToken(object r)
    {
        using (var f = new Form { Text = L.T("ag.tokenTitle"), FormBorderStyle = FormBorderStyle.FixedDialog, MinimizeBox = false, MaximizeBox = false, ShowInTaskbar = false,
            StartPosition = FormStartPosition.CenterParent, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Font = SystemFonts.MessageBoxFont, Padding = new Padding(Ui.Px(10)) })
        {
            var g = Ui.Grid(1);
            string token = Json.Str(r, "token"), proxy = Json.Str(r, "proxy");
            var warn = Ui.Label(L.T("ag.tokenOnce"));
            warn.Font = new Font(f.Font, FontStyle.Bold);
            g.Controls.Add(warn);
            g.Controls.Add(Ui.Label(L.T("ag.token")));
            g.Controls.Add(new TextBox { Text = token, ReadOnly = true, Width = Ui.Px(520) });
            g.Controls.Add(Ui.Label(L.T("ag.rest")));
            g.Controls.Add(new TextBox { Text = Json.Str(r, "base") + "/v1/…, " + Json.Str(r, "base") + "/mcp   (Authorization: Bearer " + token + ")", ReadOnly = true, Width = Ui.Px(520) });
            if (proxy != "")
            {
                g.Controls.Add(Ui.Label(L.T("ag.proxy")));
                g.Controls.Add(new TextBox { Text = proxy, ReadOnly = true, Width = Ui.Px(520) });
            }
            var copy = Ui.Button(L.T("ag.copy"), delegate { try { Clipboard.SetText(token); } catch { } });
            var close = Ui.Button(L.T("close"), null);
            close.DialogResult = DialogResult.OK;
            var b = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
            b.Controls.Add(close);
            b.Controls.Add(copy);
            g.Controls.Add(b);
            f.Controls.Add(g);
            f.AcceptButton = close;
            f.ShowDialog(this);
        }
    }
}
