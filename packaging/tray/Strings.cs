// User-interface text in English, Italian, Chinese (Simplified) and Russian. The language follows Windows unless
// the user picks one in the window (a preference of the Windows account: HKCU\Software\Memi, value Language).
// Every entry: key, English, Italian, Chinese, Russian. {0}… are filled in by L.F.
using System;
using System.Collections.Generic;
using System.Globalization;
using Microsoft.Win32;

static class L
{
    public static readonly string[] Codes = { "en", "it", "zh", "ru" };
    public static readonly string[] Names = { "English", "Italiano", "中文（简体）", "Русский" };
    const string Key = @"Software\Memi";
    static int index;
    static string chosen = "";

    public static string Code { get { return Codes[index]; } }
    public static string Chosen { get { return chosen; } } // "" = automatic
    // Numbers and dates follow the Windows regional format, whatever the language of the text.
    public static CultureInfo Culture { get { return CultureInfo.CurrentCulture; } }

    public static string GuideUrl
    {
        get { return Code == "it" ? "https://github.com/GexyLab/memi/blob/development/README.it.md" : "https://github.com/GexyLab/memi#readme"; }
    }

    public static void Init()
    {
        try
        {
            using (var k = Registry.CurrentUser.OpenSubKey(Key))
                chosen = k != null ? Convert.ToString(k.GetValue("Language", "")) : "";
        }
        catch { chosen = ""; }
        if (Array.IndexOf(Codes, chosen) < 0) chosen = "";
        Apply();
    }

    public static void Choose(string code)
    {
        chosen = Array.IndexOf(Codes, code) >= 0 ? code : "";
        try
        {
            using (var k = Registry.CurrentUser.CreateSubKey(Key))
                if (chosen == "") k.DeleteValue("Language", false); else k.SetValue("Language", chosen);
        }
        catch { }
        Apply();
    }

    static void Apply()
    {
        string c = chosen != "" ? chosen : CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
        index = Math.Max(0, Array.IndexOf(Codes, c));
    }

    // Unknown keys show their last part ("flag.xyz" → "xyz"), so a new value never shows up blank.
    public static string T(string key)
    {
        string[] v;
        if (Table.TryGetValue(key, out v)) return v[index];
        int dot = key.IndexOf('.');
        return dot >= 0 ? key.Substring(dot + 1) : key;
    }

    public static string F(string key, params object[] args) { return string.Format(T(key), args); }

    static readonly Dictionary<string, string[]> Table = new Dictionary<string, string[]>();
    static void A(string key, string en, string it, string zh, string ru) { Table[key] = new[] { en, it, zh, ru }; }

    static L()
    {
        A("ok", "OK", "OK", "确定", "OK");
        A("cancel", "Cancel", "Annulla", "取消", "Отмена");
        A("close", "Close", "Chiudi", "关闭", "Закрыть");
        A("save", "Save", "Salva", "保存", "Сохранить");
        A("refresh", "Refresh", "Aggiorna", "刷新", "Обновить");

        A("tab.settings", "Settings", "Impostazioni", "设置", "Настройки");
        A("tab.memory", "Memory", "Memoria", "记忆", "Память");
        A("tab.modules", "Modules", "Moduli", "模块", "Модули");
        A("tab.cloud", "Cloud sync", "Sincronizzazione cloud", "云同步", "Облачная синхронизация");
        A("tab.log", "Log", "Log", "日志", "Журнал");
        A("tab.about", "About", "Informazioni", "关于", "О программе");
        A("lang.auto", "Automatic (Windows language)", "Automatica (lingua di Windows)", "自动（Windows 语言）", "Автоматически (язык Windows)");

        // Status icon
        A("tray.open", "Open Memi…", "Apri Memi…", "打开 Memi…", "Открыть Memi…");
        A("tray.settingsFolder", "Open settings folder", "Apri cartella impostazioni", "打开设置文件夹", "Открыть папку настроек");
        A("tray.logs", "Open logs", "Apri log", "打开日志", "Открыть журналы");
        A("tray.restart", "Restart service", "Riavvia servizio", "重启服务", "Перезапустить службу");
        A("tray.start", "Start service", "Avvia servizio", "启动服务", "Запустить службу");
        A("tray.guide", "Guide", "Guida", "指南", "Руководство");
        A("tray.close", "Close this icon", "Chiudi questa icona", "关闭此图标", "Закрыть этот значок");
        A("tray.nowState", "Memi is {0}.", "Memi è {0}.", "Memi {0}。", "Memi: {0}.");
        A("tray.savedValid", "Settings saved and valid. Click here to restart Memi and apply them.",
            "Impostazioni salvate e valide. Clicca qui per riavviare Memi e applicarle.",
            "设置已保存且有效。单击此处重启 Memi 以应用设置。",
            "Настройки сохранены и корректны. Нажмите здесь, чтобы перезапустить Memi и применить их.");
        A("tray.invalid", "The settings have errors: click for details.", "Le impostazioni contengono errori: clicca per i dettagli.",
            "设置有错误：单击查看详细信息。", "В настройках есть ошибки: нажмите, чтобы увидеть подробности.");
        A("tray.invalidDetails", "The settings have errors and Memi would not start with them:", "Le impostazioni contengono errori e Memi non partirebbe:",
            "设置有错误，Memi 无法以此启动：", "В настройках есть ошибки, с ними Memi не запустится:");

        A("state.running", "running", "attivo", "正在运行", "работает");
        A("state.notAnswering", "started, not answering", "avviato ma non risponde", "已启动但无响应", "запущена, но не отвечает");
        A("state.busy", "starting or stopping", "in avvio o arresto", "正在启动或停止", "запускается или останавливается");
        A("state.stopped", "stopped", "fermo", "已停止", "остановлена");
        A("state.missing", "service not installed", "servizio non installato", "服务未安装", "служба не установлена");
        A("state.checking", "checking…", "verifica…", "正在检查…", "проверка…");

        A("err.noNode", "Node.js not found: {0}", "Node.js non trovato: {0}", "未找到 Node.js：{0}", "Node.js не найден: {0}");
        A("err.noSettingsFile", "Settings file not found:", "File delle impostazioni non trovato:", "未找到设置文件：", "Файл настроек не найден:");
        A("err.restart", "Could not restart Memi:", "Impossibile riavviare Memi:", "无法重启 Memi：", "Не удалось перезапустить Memi:");
        A("err.needAdmin", "Administrator rights are needed to save the computer settings.",
            "Servono i permessi di amministratore per salvare le impostazioni del computer.",
            "保存计算机设置需要管理员权限。", "Для сохранения настроек компьютера нужны права администратора.");
        A("err.notSaved", "The computer settings were not saved.", "Le impostazioni del computer non sono state salvate.",
            "计算机设置未保存。", "Настройки компьютера не сохранены.");
        A("err.savedNotRestarted", "The computer settings were saved, but the Memi service did not restart.",
            "Le impostazioni del computer sono state salvate, ma il servizio Memi non si è riavviato.",
            "计算机设置已保存，但 Memi 服务未能重启。", "Настройки компьютера сохранены, но служба Memi не перезапустилась.");

        // Settings
        A("set.language", "Language of this window", "Lingua di questa finestra", "此窗口的语言", "Язык этого окна");
        A("set.personal", "Your settings", "Le tue impostazioni", "你的设置", "Ваши настройки");
        A("set.personalNote", "They shape your memory. Saved in {0} without administrator rights; Memi applies them at once.",
            "Riguardano la tua memoria. Salvate in {0} senza permessi di amministratore; Memi le applica subito.",
            "它们决定你的记忆如何工作。保存在 {0}，无需管理员权限；Memi 会立即应用。",
            "Они относятся к вашей памяти. Сохраняются в {0} без прав администратора; Memi применяет их сразу.");
        A("set.agent", "Default agent", "Agente predefinito", "默认代理", "Агент по умолчанию");
        A("set.family", "Model family", "Famiglia di modelli", "模型系列", "Семейство моделей");
        A("set.merge", "Similarity to merge", "Somiglianza per unire", "合并相似度", "Сходство для объединения");
        A("set.retention", "Keep raw events (days)", "Conserva eventi grezzi (giorni)", "原始事件保留天数", "Хранить сырые события (дней)");
        A("set.notice", "Suggest consolidating after (events)", "Proponi di consolidare dopo (eventi)", "事件达到此数量时建议整理", "Предлагать обобщение после (событий)");
        A("set.recall", "Recall: how much is shown to the AI, by moment", "Richiamo: quanto viene mostrato all'IA, per momento",
            "召回：在各个时机向 AI 展示多少内容", "Вызов: сколько показывать ИИ в каждый момент");
        A("set.recallNote", "An empty score or pause means none for that moment.", "Punteggio o pausa vuoti: nessuno per quel momento.",
            "分数或间隔留空：该时机不设置。", "Пустой порог или пауза: для этого момента не применяются.");
        A("set.recall.budget", "Budget (characters)", "Budget (caratteri)", "预算（字符）", "Объём (символов)");
        A("set.recall.maxItems", "Max items", "Max voci", "最多条目", "Макс. записей");
        A("set.recall.minScore", "Min score", "Punteggio min.", "最低分数", "Мин. оценка");
        A("set.recall.repeatMinutes", "Don't repeat for (min)", "Non ripetere per (min)", "不重复间隔（分钟）", "Не повторять (мин)");
        A("set.moment", "Moment", "Momento", "时机", "Момент");
        A("event.session", "Session start", "Inizio sessione", "会话开始", "Начало сеанса");
        A("event.subagent", "Sub-agent", "Sotto-agente", "子代理", "Субагент");
        A("event.prompt", "Message", "Messaggio", "消息", "Сообщение");
        A("event.tool", "Tool use", "Uso di uno strumento", "工具调用", "Использование инструмента");
        A("event.query", "Question (recall)", "Domanda (recall)", "查询（recall）", "Запрос (recall)");
        A("event.proxy", "Proxy", "Proxy", "代理转发", "Прокси");
        A("set.resetPersonal", "Reset your settings to the computer's values", "Riporta le tue impostazioni ai valori del computer",
            "将你的设置恢复为计算机的值", "Сбросить ваши настройки к значениям компьютера");
        A("set.resetConfirm", "Remove all your settings and use the computer's values?", "Rimuovere tutte le tue impostazioni e usare i valori del computer?",
            "删除你的全部设置并使用计算机的值？", "Удалить все ваши настройки и использовать значения компьютера?");
        A("set.computer", "Service (whole computer)", "Servizio (tutto il computer)", "服务（整台计算机）", "Служба (весь компьютер)");
        A("set.needsAdmin", "needs administrator rights", "richiede i permessi di amministratore", "需要管理员权限", "нужны права администратора");
        A("set.computerNote", "Saved in {0}. Saving asks Windows for administrator rights and restarts the Memi service.",
            "Salvate in {0}. Al salvataggio Windows chiede i permessi di amministratore e il servizio Memi si riavvia.",
            "保存在 {0}。保存时 Windows 会请求管理员权限，并重启 Memi 服务。",
            "Сохраняются в {0}. При сохранении Windows запросит права администратора, служба Memi перезапустится.");
        A("set.host", "Address", "Indirizzo", "地址", "Адрес");
        A("set.port", "Port", "Porta", "端口", "Порт");
        A("set.allowRemote", "Allow access from the network (only with a non-local address)", "Consenti l'accesso dalla rete (solo con un indirizzo non locale)",
            "允许从网络访问（仅限非本地地址）", "Разрешить доступ из сети (только для нелокального адреса)");
        A("set.proxy", "Memory proxy for AI APIs enabled", "Proxy della memoria per le API IA attivo", "启用 AI API 记忆代理", "Прокси памяти для API ИИ включён");
        A("set.allowedHosts", "Allowed host names", "Nomi host consentiti", "允许的主机名", "Разрешённые имена хостов");
        A("set.allowedHostsCue", "none (comma separated)", "nessuno (separati da virgola)", "无（用逗号分隔）", "нет (через запятую)");
        A("set.updates", "Updates", "Aggiornamenti", "更新", "Обновления");
        A("set.updates.auto", "Automatic (check and install)", "Automatici (controlla e installa)", "自动（检查并安装）",
            "Автоматически (проверять и устанавливать)");
        A("set.updates.manual", "Manual (only from the Modules tab)", "Manuali (solo dalla scheda Moduli)", "手动（仅在“模块”选项卡中）",
            "Вручную (только на вкладке «Модули»)");
        A("set.checkHours", "Check every (hours)", "Controlla ogni (ore)", "检查间隔（小时）", "Проверять каждые (часов)");
        A("set.maxBody", "Max request size (MB)", "Dimensione max richiesta (MB)", "最大请求大小（MB）", "Макс. размер запроса (МБ)");
        A("set.dataDir", "Memory data folder", "Cartella dei dati della memoria", "记忆数据文件夹", "Папка данных памяти");
        A("set.dataDirNote", "Changing it does not move memory.db: move the file yourself, or Memi starts there with an empty memory.",
            "Cambiarla non sposta memory.db: sposta tu il file, altrimenti Memi parte lì con una memoria vuota.",
            "更改不会移动 memory.db：请自行移动该文件，否则 Memi 会在新位置使用空的记忆。",
            "Изменение не переносит memory.db: перенесите файл сами, иначе Memi начнёт там с пустой памятью.");
        A("set.dataDirConfirm", "The memory data folder changes. memory.db is not moved: Memi will use the memory it finds in the new folder (empty if there is none). Continue?",
            "Cambia la cartella dei dati. memory.db non viene spostato: Memi userà la memoria che trova nella nuova cartella (vuota se non c'è). Continuare?",
            "记忆数据文件夹将更改。memory.db 不会被移动：Memi 将使用新文件夹中的记忆（若没有则为空）。是否继续？",
            "Папка данных памяти меняется. memory.db не переносится: Memi будет использовать память из новой папки (пустую, если её нет). Продолжить?");
        A("set.browse", "Browse…", "Sfoglia…", "浏览…", "Обзор…");
        A("set.undo", "Undo changes", "Annulla modifiche", "撤销更改", "Отменить изменения");
        A("set.editJson", "Edit JSON file", "Modifica file JSON", "编辑 JSON 文件", "Изменить файл JSON");
        A("set.editPersonalJson", "Your settings (settings.json)", "Le tue impostazioni (settings.json)", "你的设置（settings.json）", "Ваши настройки (settings.json)");
        A("set.editComputerJson", "Computer settings (config.json, as administrator)", "Impostazioni del computer (config.json, come amministratore)",
            "计算机设置（config.json，以管理员身份）", "Настройки компьютера (config.json, от имени администратора)");
        A("set.badNumber", "Not a number: {0}", "Non è un numero: {0}", "不是数字：{0}", "Не число: {0}");
        A("set.adminDeclined", "Administrator rights were not granted: the computer settings were not saved.",
            "Permessi di amministratore non concessi: le impostazioni del computer non sono state salvate.",
            "未授予管理员权限：计算机设置未保存。", "Права администратора не предоставлены: настройки компьютера не сохранены.");

        // Memory
        A("mem.rules", "Rules", "Regole", "规则", "Правила");
        A("mem.rulesN", "Rules ({0} active)", "Regole ({0} attive)", "规则（{0} 条有效）", "Правила (активных: {0})");
        A("mem.pending", "To consolidate", "Da consolidare", "待整理", "К обобщению");
        A("mem.pendingN", "To consolidate ({0})", "Da consolidare ({0})", "待整理（{0}）", "К обобщению ({0})");
        A("mem.agents", "Agents", "Agenti", "代理", "Агенты");
        A("mem.agentsN", "Agents ({0})", "Agenti ({0})", "代理（{0}）", "Агенты ({0})");
        A("family.user", "you (Memi window)", "tu (finestra Memi)", "你（Memi 窗口）", "вы (окно Memi)");

        A("rule.kind", "Kind", "Tipo", "类型", "Тип");
        A("rule.scope", "Scope", "Ambito", "范围", "Область");
        A("rule.source", "Source", "Fonte", "来源", "Источник");
        A("rule.trust", "Trust", "Fiducia", "可信度", "Доверие");
        A("rule.fired", "Used", "Usata", "使用次数", "Использовано");
        A("rule.text", "Text", "Testo", "文本", "Текст");
        A("rule.why", "Why", "Perché", "原因", "Почему");
        A("rule.kw", "Keywords", "Parole chiave", "关键词", "Ключевые слова");
        A("rule.tool", "Tools", "Strumenti", "工具", "Инструменты");
        A("rule.cmd", "Commands (regex, one per line)", "Comandi (regex, uno per riga)", "命令（正则，每行一个）", "Команды (regex, по одной в строке)");
        A("rule.path", "Files (glob, one per line)", "File (glob, uno per riga)", "文件（glob，每行一个）", "Файлы (glob, по одному в строке)");
        A("rule.exact", "Only on these triggers", "Solo su questi inneschi", "仅在这些触发条件下", "Только по этим триггерам");
        A("rule.always", "Always at session start", "Sempre a inizio sessione", "每次会话开始时", "Всегда в начале сеанса");
        A("rule.keyCue", "project key, OS or model family", "chiave progetto, SO o famiglia di modelli", "项目键、操作系统或模型系列", "ключ проекта, ОС или семейство моделей");
        A("rule.search", "search text…", "cerca nel testo…", "搜索文本…", "поиск по тексту…");
        A("rule.allKinds", "All kinds", "Tutti i tipi", "所有类型", "Все типы");
        A("rule.allScopes", "All scopes", "Tutti gli ambiti", "所有范围", "Все области");
        A("rule.allSources", "All sources", "Tutte le fonti", "所有来源", "Все источники");
        A("rule.statusActive", "Active", "Attive", "有效", "Активные");
        A("rule.statusInactive", "Retired or replaced", "Ritirate o sostituite", "已停用或已替换", "Отключённые или заменённые");
        A("rule.statusAll", "All", "Tutte", "全部", "Все");
        A("rule.confirm", "✓ Right", "✓ Giusta", "✓ 正确", "✓ Верно");
        A("rule.wrong", "✗ Wrong…", "✗ Sbagliata…", "✗ 错误…", "✗ Неверно…");
        A("rule.retire", "Retire", "Ritira", "停用", "Отключить");
        A("rule.restore", "Restore", "Ripristina", "恢复", "Восстановить");
        A("rule.delete", "Delete for good…", "Elimina definitivamente…", "永久删除…", "Удалить навсегда…");
        A("rule.new", "+ New rule", "+ Nuova regola", "+ 新规则", "+ Новое правило");
        A("rule.save", "Save changes", "Salva modifiche", "保存更改", "Сохранить изменения");
        A("rule.add", "Add rule", "Aggiungi regola", "添加规则", "Добавить правило");
        A("rule.meta", "[{0}] · {1} · from {2} ({3}) · created {4} · last used {5} · {6}",
            "[{0}] · {1} · da {2} ({3}) · creata {4} · ultimo uso {5} · {6}",
            "[{0}] · {1} · 来自 {2}（{3}） · 创建于 {4} · 最近使用 {5} · {6}",
            "[{0}] · {1} · от {2} ({3}) · создано {4} · последнее использование {5} · {6}");
        A("rule.newNote", "New rule, written by you: every AI will read it as yours.", "Nuova regola scritta da te: ogni IA la leggerà come tua.",
            "由你编写的新规则：所有 AI 都会将其视为你的规则。", "Новое правило от вас: все ИИ будут считать его вашим.");
        A("rule.none", "Select a rule to see and edit it.", "Seleziona una regola per vederla e modificarla.", "选择一条规则以查看和编辑。",
            "Выберите правило, чтобы просмотреть и изменить его.");
        A("rule.needText", "Write the rule text.", "Scrivi il testo della regola.", "请填写规则文本。", "Введите текст правила.");
        A("rule.needKey", "This scope needs a key: the project key, or the model family.", "Questo ambito richiede una chiave: la chiave del progetto o la famiglia di modelli.",
            "此范围需要一个键：项目键或模型系列。", "Для этой области нужен ключ: ключ проекта или семейство моделей.");
        A("rule.merged", "Memi already had this rule: it was counted as a confirmation of [{0}].", "Memi aveva già questa regola: è stata contata come conferma di [{0}].",
            "Memi 已有此规则：已计为对 [{0}] 的确认。", "У Memi уже есть это правило: оно засчитано как подтверждение [{0}].");
        A("rule.wrongTitle", "Wrong rule", "Regola sbagliata", "规则错误", "Неверное правило");
        A("rule.wrongReason", "Why is it wrong or stale?", "Perché è sbagliata o superata?", "为什么错误或已过时？", "Почему оно неверно или устарело?");
        A("rule.deleteConfirm", "Delete rule [{0}] for good? It cannot be undone.\n\n{1}", "Eliminare definitivamente la regola [{0}]? Non si può annullare.\n\n{1}",
            "永久删除规则 [{0}]？此操作无法撤销。\n\n{1}", "Удалить правило [{0}] навсегда? Это нельзя отменить.\n\n{1}");

        A("kind.core", "core", "fondamentale", "核心", "основное");
        A("kind.rule", "rule", "regola", "规则", "правило");
        A("kind.fact", "fact", "fatto", "事实", "факт");
        A("kind.pointer", "pointer", "rimando", "指引", "ссылка");
        A("kind.open", "open question", "questione aperta", "待定问题", "открытый вопрос");
        A("scope.person", "person", "persona", "个人", "человек");
        A("scope.env", "environment", "ambiente", "环境", "среда");
        A("scope.project", "project", "progetto", "项目", "проект");
        A("scope.agent", "model", "modello", "模型", "модель");
        A("status.active", "active", "attiva", "有效", "активно");
        A("status.retired", "retired", "ritirata", "已停用", "отключено");
        A("status.superseded", "replaced", "sostituita", "已替换", "заменено");
        A("basis.user-correction", "user correction", "correzione dell'utente", "用户纠正", "исправление пользователя");
        A("basis.user-stated", "stated by the user", "detta dall'utente", "用户声明", "сказано пользователем");
        A("basis.imported", "imported", "importata", "导入", "импортировано");
        A("basis.own-error", "own error", "errore proprio", "自身错误", "собственная ошибка");
        A("basis.observation", "observation", "osservazione", "观察", "наблюдение");

        A("ev.when", "When", "Quando", "时间", "Когда");
        A("ev.agent", "Agent", "Agente", "代理", "Агент");
        A("ev.project", "Project", "Progetto", "项目", "Проект");
        A("ev.type", "Type", "Tipo", "类型", "Тип");
        A("ev.text", "Text", "Testo", "文本", "Текст");
        A("ev.note", "Raw events (your corrections, rules and approvals, as you said them) wait here until an AI turns them into rules: ask your assistant to run amem digest. Here you can only mark them done or discard them.",
            "Gli eventi grezzi (correzioni, regole e approvazioni così come le hai dette) restano qui finché un'IA non li trasforma in regole: chiedi al tuo assistente di eseguire amem digest. Qui puoi solo segnarli come fatti o scartarli.",
            "原始事件（你说过的纠正、规则和认可）会保留在这里，直到 AI 将其整理为规则：请让你的助手运行 amem digest。在此处只能将其标记为已完成或丢弃。",
            "Сырые события (ваши исправления, правила и одобрения в том виде, как вы их сказали) ждут здесь, пока ИИ не превратит их в правила: попросите ассистента выполнить amem digest. Здесь их можно только отметить как обработанные или удалить.");
        A("ev.done", "Mark done", "Segna come fatti", "标记为已完成", "Отметить обработанными");
        A("ev.drop", "Discard…", "Scarta…", "丢弃…", "Удалить…");
        A("ev.doneAll", "Mark all done…", "Segna tutti come fatti…", "全部标记为已完成…", "Отметить все…");
        A("ev.before", "After the assistant said:", "Dopo che l'assistente aveva detto:", "在助手说了以下内容之后：", "После того как ассистент сказал:");
        A("ev.dropConfirm", "Discard {0} events for good?", "Scartare definitivamente {0} eventi?", "永久丢弃 {0} 个事件？", "Удалить навсегда событий: {0}?");
        A("ev.doneAllConfirm", "Mark every waiting event as consolidated? They will no longer be proposed.",
            "Segnare tutti gli eventi in attesa come consolidati? Non verranno più proposti.",
            "将所有等待中的事件标记为已整理？它们将不再被提出。", "Отметить все ожидающие события как обобщённые? Они больше не будут предлагаться.");
        A("flag.correction", "correction", "correzione", "纠正", "исправление");
        A("flag.rule", "rule", "regola", "规则", "правило");
        A("flag.approval", "approval", "approvazione", "认可", "одобрение");
        A("flag.observation", "observation", "osservazione", "观察", "наблюдение");
        A("flag.summary", "summary", "riepilogo", "摘要", "сводка");
        A("flag.prompt", "message", "messaggio", "消息", "сообщение");

        A("ag.name", "Name", "Nome", "名称", "Имя");
        A("ag.family", "Family", "Famiglia", "系列", "Семейство");
        A("ag.perms", "Access", "Accesso", "权限", "Доступ");
        A("ag.upstream", "Upstream API", "API a monte", "上游 API", "Вышестоящий API");
        A("ag.created", "Created", "Creato", "创建时间", "Создан");
        A("ag.status", "Status", "Stato", "状态", "Статус");
        A("ag.read", "read only", "sola lettura", "只读", "только чтение");
        A("ag.readWrite", "read and write", "lettura e scrittura", "读写", "чтение и запись");
        A("ag.active", "active", "attivo", "有效", "активен");
        A("ag.revoked", "revoked", "revocato", "已撤销", "отозван");
        A("ag.note", "Agents are the clients that reach Memi over the network (REST, MCP over HTTP, proxy), each with its own token. Clients on this computer that use hooks or the amem command need none.",
            "Gli agenti sono i client che raggiungono Memi via rete (REST, MCP su HTTP, proxy), ognuno con il proprio token. I client di questo computer che usano gli hook o il comando amem non ne hanno bisogno.",
            "代理是通过网络（REST、HTTP 上的 MCP、代理转发）访问 Memi 的客户端，每个都有自己的令牌。本机上使用钩子或 amem 命令的客户端不需要令牌。",
            "Агенты — это клиенты, обращающиеся к Memi по сети (REST, MCP по HTTP, прокси), у каждого свой токен. Клиентам на этом компьютере, использующим хуки или команду amem, он не нужен.");
        A("ag.add", "Add…", "Aggiungi…", "添加…", "Добавить…");
        A("ag.revoke", "Revoke…", "Revoca…", "撤销…", "Отозвать…");
        A("ag.revokeConfirm", "Revoke agent {0}? Its token stops working.\n\nYes: also retire the rules it learned.\nNo: keep its rules.",
            "Revocare l'agente {0}? Il suo token smette di funzionare.\n\nSì: ritira anche le regole che ha imparato.\nNo: mantieni le sue regole.",
            "撤销代理 {0}？其令牌将失效。\n\n是：同时停用它学到的规则。\n否：保留其规则。",
            "Отозвать агента {0}? Его токен перестанет работать.\n\nДа: также отключить правила, которые он выучил.\nНет: сохранить его правила.");
        A("ag.addTitle", "New agent", "Nuovo agente", "新代理", "Новый агент");
        A("ag.id", "ID", "ID", "ID", "ID");
        A("ag.style", "API style", "Stile API", "API 风格", "Стиль API");
        A("ag.upstreamNote", "Upstream API: only for the proxy, the API address the client normally calls (e.g. https://api.openai.com).",
            "API a monte: solo per il proxy, l'indirizzo dell'API che il client chiama di solito (es. https://api.openai.com).",
            "上游 API：仅用于代理转发，即客户端通常调用的 API 地址（例如 https://api.openai.com）。",
            "Вышестоящий API: только для прокси — адрес API, который клиент обычно вызывает (например, https://api.openai.com).");
        A("ag.create", "Create", "Crea", "创建", "Создать");
        A("ag.needId", "Give the agent an ID.", "Dai un ID all'agente.", "请为代理指定 ID。", "Укажите ID агента.");
        A("ag.tokenTitle", "Agent token", "Token dell'agente", "代理令牌", "Токен агента");
        A("ag.tokenOnce", "The token is shown only now: copy it into the client's settings.", "Il token viene mostrato solo ora: copialo nelle impostazioni del client.",
            "令牌仅显示这一次：请将其复制到客户端设置中。", "Токен показывается только сейчас: скопируйте его в настройки клиента.");
        A("ag.token", "Token", "Token", "令牌", "Токен");
        A("ag.rest", "REST and MCP", "REST e MCP", "REST 和 MCP", "REST и MCP");
        A("ag.proxy", "Proxy base URL (the client keeps its own API key)", "URL base del proxy (il client tiene la sua chiave API)",
            "代理基础 URL（客户端保留自己的 API 密钥）", "Базовый URL прокси (клиент сохраняет свой ключ API)");
        A("ag.copy", "Copy token", "Copia token", "复制令牌", "Копировать токен");

        // Modules: updates
        A("up.title", "Updates", "Aggiornamenti", "更新", "Обновления");
        A("up.version", "Installed: Memi {0} · updates {1}", "Installato: Memi {0} · aggiornamenti {1}", "已安装：Memi {0} · 更新：{1}",
            "Установлено: Memi {0} · обновления: {1}");
        A("up.auto", "automatic", "automatici", "自动", "автоматически");
        A("up.manual", "manual", "manuali", "手动", "вручную");
        A("up.check", "Check now", "Controlla ora", "立即检查", "Проверить сейчас");
        A("up.apply", "Update now", "Aggiorna ora", "立即更新", "Обновить сейчас");
        A("up.rollback", "Back to the previous version…", "Torna alla versione precedente…", "恢复到上一版本…", "Вернуть предыдущую версию…");
        A("up.rollbackConfirm", "Put back the version that was installed before the last update? The Memi service restarts.",
            "Rimettere la versione installata prima dell'ultimo aggiornamento? Il servizio Memi si riavvia.",
            "恢复到上次更新之前安装的版本？Memi 服务将重新启动。",
            "Вернуть версию, установленную до последнего обновления? Служба Memi будет перезапущена.");
        A("up.checking", "Checking…", "Controllo in corso…", "正在检查…", "Проверка…");
        A("up.never", "Not checked yet.", "Non ancora controllato.", "尚未检查。", "Ещё не проверялось.");
        A("up.last", "Last check: {0}", "Ultimo controllo: {0}", "上次检查：{0}", "Последняя проверка: {0}");
        A("up.upToDate", "Memi and its modules are up to date.", "Memi e i suoi moduli sono aggiornati.", "Memi 及其模块已是最新。",
            "Memi и его модули обновлены.");
        A("up.available", "Update available: Memi {0} ({1}).", "Aggiornamento disponibile: Memi {0} ({1}).", "有可用更新：Memi {0}（{1}）。",
            "Доступно обновление: Memi {0} ({1}).");
        A("up.module", "module {0}: {1} → {2}", "modulo {0}: {1} → {2}", "模块 {0}：{1} → {2}", "модуль {0}: {1} → {2}");
        A("up.new", "new", "nuovo", "新", "новый");
        A("up.removed", "removed", "rimosso", "已移除", "удалён");
        A("up.applying", "Installing the update…", "Installazione dell'aggiornamento…", "正在安装更新…", "Установка обновления…");
        A("up.installed", "Update installed.", "Aggiornamento installato.", "更新已安装。", "Обновление установлено.");
        A("up.needsInstaller", "This update needs Memi {0} or newer, installed with the installer.",
            "Questo aggiornamento richiede Memi {0} o successivo, installato con l'installer.",
            "此更新需要先用安装程序安装 Memi {0} 或更高版本。",
            "Для этого обновления нужна Memi {0} или новее, установленная установщиком.");
        A("up.download", "Download the installer", "Scarica l'installer", "下载安装程序", "Скачать установщик");
        A("up.downgrade", "The published version is older than this one: it is not installed.",
            "La versione pubblicata è più vecchia di questa: non viene installata.",
            "发布的版本比当前版本旧：不会安装。", "Опубликованная версия старее установленной: она не устанавливается.");
        A("up.failedBefore", "This update failed here before and was undone: it is not tried again.",
            "Questo aggiornamento è già fallito qui ed è stato annullato: non viene ritentato.",
            "此更新之前在这里失败并已撤销：不会再次尝试。", "Это обновление уже не удалось здесь и было отменено: повторно оно не устанавливается.");
        A("up.failed", "The last check failed: {0}", "L'ultimo controllo non è riuscito: {0}", "上次检查失败：{0}", "Последняя проверка не удалась: {0}");
        A("up.rolledBack", "The new version did not start, so the previous one was put back: {0}",
            "La nuova versione non è partita, quindi è stata rimessa la precedente: {0}",
            "新版本未能启动，已恢复上一版本：{0}", "Новая версия не запустилась, поэтому восстановлена предыдущая: {0}");
        A("up.rolledBackByUser", "Back to the previous version.", "Tornato alla versione precedente.", "已恢复到上一版本。",
            "Восстановлена предыдущая версия.");
        A("up.notInstalled", "Online updates work only in an installed Memi.", "Gli aggiornamenti online funzionano solo in un Memi installato.",
            "在线更新仅适用于已安装的 Memi。", "Онлайн-обновления работают только в установленной Memi.");
        A("up.tooSoon", "Memi was asked less than 30 seconds ago: try again in a moment.",
            "Memi ha ricevuto la stessa richiesta meno di 30 secondi fa: riprova tra poco.",
            "30 秒内已请求过一次：请稍后再试。", "Запрос был менее 30 секунд назад: повторите чуть позже.");
        A("up.runFailed", "The update did not complete:", "L'aggiornamento non è stato completato:", "更新未完成：", "Обновление не завершено:");
        A("up.note", "Updates come signed from the production branch of GexyLab/memi on GitHub: Memi checks the signature and every file before changing anything, and keeps the previous version. Automatic or manual: Settings tab.",
            "Gli aggiornamenti arrivano firmati dal branch production di GexyLab/memi su GitHub: Memi controlla la firma e ogni file prima di cambiare qualcosa, e conserva la versione precedente. Automatici o manuali: scheda Impostazioni.",
            "更新经签名，来自 GitHub 上 GexyLab/memi 的 production 分支：Memi 在更改任何内容之前会检查签名和每个文件，并保留上一版本。自动或手动：见“设置”选项卡。",
            "Обновления приходят подписанными из ветки production репозитория GexyLab/memi на GitHub: Memi проверяет подпись и каждый файл, прежде чем что-либо менять, и сохраняет предыдущую версию. Автоматически или вручную: вкладка «Настройки».");

        // Modules: list
        A("mod.none", "No modules installed yet. Official modules arrive with the updates.",
            "Ancora nessun modulo installato. I moduli ufficiali arrivano con gli aggiornamenti.",
            "尚未安装模块。官方模块会随更新一起提供。", "Модули пока не установлены. Официальные модули приходят вместе с обновлениями.");
        A("mod.note", "On/off and module settings are yours (settings.json in your data folder) and apply at once.",
            "Attivazione e impostazioni dei moduli sono tue (settings.json nella cartella dei dati) e valgono subito.",
            "模块的开关和设置属于你自己（数据文件夹中的 settings.json），立即生效。",
            "Включение и настройки модулей — ваши личные (settings.json в папке данных) и применяются сразу.");
        A("mod.on", "On", "Attivo", "启用", "Включён");
        A("mod.problem", "Not loaded: {0}", "Non caricato: {0}", "未加载：{0}", "Не загружен: {0}");
        A("mod.adds", "Adds: {0}", "Aggiunge: {0}", "提供：{0}", "Добавляет: {0}");
        A("mod.reset", "Reset to the module's values", "Riporta ai valori del modulo", "恢复为模块默认值", "Вернуть значения модуля");

        // Log
        A("log.file", "File", "File", "文件", "Файл");
        A("log.kind.out", "Service output", "Uscita del servizio", "服务输出", "Вывод службы");
        A("log.kind.err", "Errors", "Errori", "错误", "Ошибки");
        A("log.kind.wrapper", "Service manager (WinSW)", "Gestore del servizio (WinSW)", "服务管理器 (WinSW)", "Диспетчер службы (WinSW)");
        A("log.follow", "Follow new lines", "Segui le nuove righe", "跟随新行", "Следить за новыми строками");
        A("log.notepad", "Open in Notepad", "Apri nel Blocco note", "在记事本中打开", "Открыть в Блокноте");
        A("log.folder", "Open folder", "Apri cartella", "打开文件夹", "Открыть папку");
        A("log.info", "{0} · modified {1}", "{0} · modificato {1}", "{0} · 修改于 {1}", "{0} · изменён {1}");
        A("log.tail", "showing the last {0}", "mostrati gli ultimi {0}", "显示最后 {0}", "показаны последние {0}");
        A("log.empty", "(empty)", "(vuoto)", "（空）", "(пусто)");
        A("log.none", "No log files in {0} yet.", "Ancora nessun file di log in {0}.", "{0} 中还没有日志文件。", "В {0} пока нет файлов журнала.");
        A("log.gone", "{0} no longer exists: press Refresh.", "{0} non esiste più: premi Aggiorna.", "{0} 已不存在：请按“刷新”。", "{0} больше не существует: нажмите «Обновить».");
        A("log.readFailed", "Cannot read {0}: {1}", "Impossibile leggere {0}: {1}", "无法读取 {0}：{1}", "Не удалось прочитать {0}: {1}");

        // About
        A("about.service", "Service", "Servizio", "服务", "Служба");
        A("about.program", "Program", "Programma", "程序", "Программа");
        A("about.computerFile", "Computer settings", "Impostazioni del computer", "计算机设置", "Настройки компьютера");
        A("about.personalFile", "Your settings", "Le tue impostazioni", "你的设置", "Ваши настройки");
        A("about.memory", "Memory", "Memoria", "记忆", "Память");
        A("about.logs", "Logs", "Log", "日志", "Журналы");
        A("about.open", "Open", "Apri", "打开", "Открыть");
        A("about.content", "Content", "Contenuto", "内容", "Содержимое");
        A("about.counts", "{0} active rules, {1} not active · {2} events to consolidate · {3} agents",
            "{0} regole attive, {1} non attive · {2} eventi da consolidare · {3} agenti",
            "{0} 条有效规则，{1} 条无效 · {2} 个待整理事件 · {3} 个代理",
            "активных правил: {0}, неактивных: {1} · событий к обобщению: {2} · агентов: {3}");
        A("about.node", "Bundled Node.js", "Node.js incluso", "内置 Node.js", "Встроенный Node.js");
        A("about.check", "Check for updates", "Verifica aggiornamenti", "检查更新", "Проверить обновления");
        A("about.checkNote", "Updates and modules are in the Modules tab.", "Aggiornamenti e moduli sono nella scheda Moduli.",
            "更新和模块位于“模块”选项卡中。", "Обновления и модули находятся на вкладке «Модули».");
        A("about.guide", "Guide", "Guida", "指南", "Руководство");
        A("about.changes", "What's new", "Novità", "更新内容", "Что нового");
        A("about.license", "License", "Licenza", "许可证", "Лицензия");
        A("about.notices", "Third-party components", "Componenti di terze parti", "第三方组件", "Сторонние компоненты");
        A("about.issue", "Report a problem", "Segnala un problema", "报告问题", "Сообщить о проблеме");

        // Cloud sync
        A("cloud.title", "Cloud sync: coming soon", "Sincronizzazione in cloud: in arrivo", "云同步：即将推出", "Облачная синхронизация: скоро");
        A("cloud.text", "To have the same memory on several computers. Today Memi keeps everything on this computer: nothing is sent over the network.",
            "Per avere la stessa memoria su più computer. Oggi Memi tiene tutto su questo computer: nulla viene inviato in rete.",
            "让多台计算机共享同一份记忆。目前 Memi 将所有内容保存在本机：不会通过网络发送任何数据。",
            "Чтобы одна и та же память была на нескольких компьютерах. Сейчас Memi хранит всё на этом компьютере: ничего не передаётся по сети.");
        A("cloud.account", "Account", "Account", "账户", "Учётная запись");
        A("cloud.state", "Status", "Stato", "状态", "Статус");
        A("cloud.notConnected", "not connected", "non collegato", "未连接", "не подключено");
        A("cloud.connect", "Connect…", "Collega…", "连接…", "Подключить…");
        A("cloud.sync", "Sync", "Sincronizzazione", "同步", "Синхронизация");
        A("cloud.auto", "Sync automatically", "Sincronizza automaticamente", "自动同步", "Синхронизировать автоматически");
        A("cloud.last", "Last sync: never · Devices: 1", "Ultima sincronizzazione: mai · Dispositivi: 1", "上次同步：从未 · 设备：1",
            "Последняя синхронизация: никогда · Устройств: 1");
    }
}
