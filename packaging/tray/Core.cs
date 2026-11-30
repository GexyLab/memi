// Paths, the bridge to the bundled amem CLI (amem rpc), and the actions that need administrator rights.
using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static class Paths
{
    public static readonly string App = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    public static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Memi");
    public static string Config { get { return Path.Combine(Data, "config.json"); } }
    public static string Logs { get { return Path.Combine(Data, "logs"); } }
    public static string State { get { return Path.Combine(Data, "state"); } } // update.json, written by the service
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

    // updates.mode of the computer settings: "auto" (the default) or "manual".
    public static string UpdatesMode()
    {
        var m = Regex.Match(Read(Paths.Config), @"""updates""\s*:\s*\{[^{}]*?""mode""\s*:\s*""(\w+)""");
        return m.Success ? m.Groups[1].Value : "auto";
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

    // amem config check with the bundled Node.js: exit code 0 when the settings are valid.
    public static int Check(out string output)
    {
        var r = Cli.RunNode("config check", null, 20000);
        output = r.Output;
        return r.ExitCode;
    }
}

// Minimal JSON access over JavaScriptSerializer (objects are Dictionary<string, object>, arrays object[]).
static class Json
{
    static readonly JavaScriptSerializer S = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 };

    public static object Parse(string text) { return S.DeserializeObject(text); }
    public static string Write(object value) { return S.Serialize(value); }

    public static Dictionary<string, object> Obj(object o) { return o as Dictionary<string, object> ?? new Dictionary<string, object>(); }

    public static object[] Arr(object o)
    {
        var a = o as object[];
        if (a != null) return a;
        var l = o as ArrayList;
        return l != null ? l.ToArray() : new object[0];
    }

    // Get(o, "server.port")
    public static object Get(object o, string path)
    {
        foreach (string k in path.Split('.'))
        {
            var d = o as Dictionary<string, object>;
            if (d == null || !d.TryGetValue(k, out o)) return null;
        }
        return o;
    }

    public static string Str(object o, string path)
    {
        object v = Get(o, path);
        return v == null ? "" : Convert.ToString(v, CultureInfo.InvariantCulture);
    }

    public static double Num(object o, string path, double fallback)
    {
        object v = Get(o, path);
        if (v == null || v is string || v is bool) return fallback;
        try { return Convert.ToDouble(v, CultureInfo.InvariantCulture); } catch { return fallback; }
    }

    public static bool Bool(object o, string path)
    {
        object v = Get(o, path);
        return v is bool && (bool)v;
    }

    public static string[] Strings(object o, string path)
    {
        var list = new List<string>();
        foreach (object x in Arr(Get(o, path))) list.Add(Convert.ToString(x, CultureInfo.InvariantCulture));
        return list.ToArray();
    }
}

sealed class MemiException : Exception
{
    public MemiException(string message) : base(message) { }
}

// Calls into the amem CLI with the bundled Node.js. `amem rpc` takes one JSON request on stdin and answers with
// one JSON reply: nothing to quote, nothing to parse but JSON. Runs off the UI thread (see Ui.Run).
static class Cli
{
    public struct Result { public int ExitCode; public string Output; public string Error; }

    public static Result RunNode(string args, string stdin, int timeoutMs)
    {
        var psi = new ProcessStartInfo(Paths.Node, "--no-warnings " + Paths.Quote(Paths.Cli) + " " + args)
        {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = stdin != null, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            WorkingDirectory = Paths.App,
        };
        if (!File.Exists(Paths.Node)) throw new MemiException(L.F("err.noNode", Paths.Node));
        using (var p = Process.Start(psi))
        {
            var err = new StringBuilder();
            p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) lock (err) err.AppendLine(e.Data); };
            p.BeginErrorReadLine();
            if (stdin != null)
            {
                byte[] b = new UTF8Encoding(false).GetBytes(stdin);
                p.StandardInput.BaseStream.Write(b, 0, b.Length);
                p.StandardInput.Close();
            }
            string o = p.StandardOutput.ReadToEnd();
            if (!p.WaitForExit(timeoutMs)) { try { p.Kill(); } catch { } throw new MemiException("amem: timeout"); }
            p.WaitForExit();
            string e2;
            lock (err) e2 = err.ToString().Trim();
            return new Result { ExitCode = p.ExitCode, Output = (o + "\n" + e2).Trim(), Error = e2 };
        }
    }

    static string Raw(string request)
    {
        Result r = RunNode("rpc", request, 60000);
        int start = r.Output.IndexOfAny(new[] { '{', '[' });
        if (r.ExitCode != 0 || start < 0) throw new MemiException(Clean(r.Error != "" ? r.Error : r.Output));
        return r.Output.Substring(start);
    }

    // The first lines of a Node.js error, without the stack.
    public static string Clean(string text)
    {
        var lines = new List<string>();
        foreach (string l in text.Split('\n'))
        {
            string t = l.TrimEnd('\r');
            if (t.TrimStart().StartsWith("at ") || t.Trim() == "" || t.StartsWith("Node.js v")) continue;
            lines.Add(t);
            if (lines.Count >= 12) break;
        }
        return lines.Count > 0 ? string.Join("\n", lines) : "amem rpc failed";
    }

    static Dictionary<string, object> Req(string method, object p)
    {
        return new Dictionary<string, object> { { "method", method }, { "params", p ?? new Dictionary<string, object>() } };
    }

    static object Unwrap(object reply)
    {
        var d = Json.Obj(reply);
        if (Json.Bool(d, "ok")) { object v; d.TryGetValue("result", out v); return v; }
        throw new MemiException(Json.Str(d, "error"));
    }

    public static object Call(string method, object p)
    {
        return Unwrap(Json.Parse(Raw(Json.Write(Req(method, p)))));
    }

    // Several calls in one Node.js run; throws on the first failed one.
    public static object[] Batch(params string[] methods)
    {
        var reqs = new List<object>();
        foreach (string m in methods) reqs.Add(Req(m, null));
        object[] replies = Json.Arr(Json.Parse(Raw(Json.Write(reqs))));
        var outv = new object[replies.Length];
        for (int i = 0; i < replies.Length; i++) outv[i] = Unwrap(replies[i]);
        return outv;
    }

    public static Dictionary<string, object> P(params object[] kv)
    {
        var d = new Dictionary<string, object>();
        for (int i = 0; i + 1 < kv.Length; i += 2) if (kv[i + 1] != null) d[(string)kv[i]] = kv[i + 1];
        return d;
    }
}

static class Actions
{
    public static bool IsAdmin()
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

    // Same, waiting for it: its exit code, or -1 when the user declined.
    public static int ElevateAndWait(string file, string args)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(file, args) { Verb = "runas", UseShellExecute = true }))
            {
                p.WaitForExit();
                return p.ExitCode;
            }
        }
        catch (Win32Exception) { return -1; }
    }

    public static void Open(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception e) { MessageBox.Show(e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    // A folder opens in Explorer; a file is shown selected in its folder.
    public static void Reveal(string path)
    {
        if (string.IsNullOrEmpty(path)) return;
        if (Directory.Exists(path)) { Open(path); return; }
        if (File.Exists(path)) { Process.Start("explorer.exe", "/select," + Paths.Quote(path)); return; }
        string dir = Path.GetDirectoryName(path);
        if (Directory.Exists(dir)) Open(dir);
    }

    static string Notepad { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "notepad.exe"); } }

    public static void OpenInNotepad(string file)
    {
        try { Process.Start(Notepad, Paths.Quote(file)); }
        catch (Exception e) { MessageBox.Show(e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    // config.json sits in ProgramData: only administrators can save it, so Notepad runs elevated.
    // The status icon watches the file and offers to apply the change.
    public static bool EditSettings()
    {
        if (!File.Exists(Paths.Config))
        {
            MessageBox.Show(L.T("err.noSettingsFile") + " " + Paths.Config, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        if (IsAdmin()) { Process.Start(Notepad, Paths.Quote(Paths.Config)); return true; }
        return Elevate(Notepad, Paths.Quote(Paths.Config));
    }

    static bool ServiceInstalled()
    {
        try { using (var sc = new ServiceController("memi")) { var s = sc.Status; return true; } }
        catch (InvalidOperationException) { return false; }
    }

    public static bool RestartService()
    {
        if (!IsAdmin()) return Elevate(Application.ExecutablePath, "--restart-service");
        try
        {
            RestartNow();
            return true;
        }
        catch (Exception e)
        {
            MessageBox.Show(L.T("err.restart") + " " + e.Message + "\n\n" + L.T("about.logs") + ": " + Paths.Logs,
                "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
    }

    static void RestartNow()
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
    }

    // Asks for administrator rights and saves computer settings ({"server.port": 4778, …}); restarts the service.
    // 0 saved and applied, 1 not saved, 2 saved but the service did not restart, -1 rights not granted.
    public static int SaveComputerSettings(Dictionary<string, object> values)
    {
        string b64 = Convert.ToBase64String(new UTF8Encoding(false).GetBytes(Json.Write(values)));
        return ElevateAndWait(Application.ExecutablePath, "--apply-settings " + b64);
    }

    // Runs elevated (see above). The values come on the command line, so nothing can change them on the way.
    public static int ApplySettings(string b64)
    {
        if (!IsAdmin()) { MessageBox.Show(L.T("err.needAdmin"), "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error); return 1; }
        Dictionary<string, object> values;
        try { values = Json.Obj(Json.Parse(Encoding.UTF8.GetString(Convert.FromBase64String(b64)))); }
        catch (Exception e) { MessageBox.Show(e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error); return 1; }
        try { Cli.Call("configSet", Cli.P("target", "machine", "values", values)); }
        catch (Exception e)
        {
            MessageBox.Show(L.T("err.notSaved") + "\n\n" + e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        object dir;
        if (values.TryGetValue("dataDir", out dir)) GrantService(Convert.ToString(dir));
        if (!ServiceInstalled()) return 0;
        try { RestartNow(); return 0; }
        catch (Exception e)
        {
            MessageBox.Show(L.T("err.savedNotRestarted") + "\n\n" + e.Message + "\n\n" + L.T("about.logs") + ": " + Paths.Logs,
                "Memi", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 2;
        }
    }

    // Runs elevated by the window (memi-tray.exe --update apply|rollback): amem update with the bundled Node.js.
    // The amem command restarts the service and waits for the new version; on failure it says why.
    public static int RunUpdate(string what)
    {
        if (what != "apply" && what != "rollback") return 1;
        if (!IsAdmin()) { MessageBox.Show(L.T("err.needAdmin"), "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error); return 1; }
        try
        {
            var r = Cli.RunNode("update " + what, null, 15 * 60000);
            if (r.ExitCode == 0) return 0;
            MessageBox.Show(L.T("up.runFailed") + "\n\n" + Cli.Clean(r.Error != "" ? r.Error : r.Output), "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
        catch (Exception e)
        {
            MessageBox.Show(L.T("up.runFailed") + "\n\n" + e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
    }

    // A new data folder: create it and let the service (NT SERVICE\memi) write there, as the installer does.
    static void GrantService(string dir)
    {
        if (string.IsNullOrEmpty(dir) || dir.Contains("%") || dir.StartsWith("~")) return;
        try
        {
            dir = Path.GetFullPath(dir.Replace('/', '\\'));
            Directory.CreateDirectory(dir);
            var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "icacls.exe"),
                Paths.Quote(dir.TrimEnd('\\')) + " /grant \"NT SERVICE\\memi:(OI)(CI)M\" /T /C /Q")
            { UseShellExecute = false, CreateNoWindow = true };
            using (var p = Process.Start(psi)) p.WaitForExit(60000);
        }
        catch { }
    }
}
