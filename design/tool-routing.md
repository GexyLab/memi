# Modulo «Strumenti giusti» (`tool-routing`)

Proposta: [tool-routing.html](tool-routing.html) · Dipende da: [modules-and-updates.md](modules-and-updates.md) fase 1 (Memi 0.5.0)

**Obiettivo:** l'assistente ha le skill e i server MCP adatti alla situazione e non quelli che in un progetto non servono
mai. Il modulo impara con la memoria di base di Memi: gli usi stanno nel diario, le regole sono regole normali di Memi.

**Vincoli:** nessun archivio proprio per l'apprendimento (solo diario e regole di Memi); nessuna dipendenza nuova; Memi
non scrive mai in `~/.claude.json`; nessuno strumento viene spento senza il sì dell'utente; nessun testo delle
conversazioni letto dalle trascrizioni passate (solo nomi di strumenti, progetti e date); un errore del modulo non ferma
mai gli hook; README in inglese e italiano; codice e documenti nel repo in inglese.

**Fatto quando:** i test passano (registrazione degli usi, abitudini dal diario, raggruppamento in `amem digest`,
suggerimenti, libreria di riserva, `amem tools off|on` con copia e ritorno); prova reale in Claude Code: una skill della
libreria compare a sessione in corso, e il plugin figma spento in un progetto non è più nella sessione successiva.

**Fuori scope:** Memi come passaggio verso gli altri server MCP (modulo futuro a parte); `memory_skill` (versione 0.4.0
o successiva, quando la libreria ha skill vere); spegnere server MCP singoli (si indica `/mcp`).

## Fasi
- [ ] 1. Catalogo e registrazione dell'uso → `tool-routing` 0.1.0
  - [ ] 1a. Catalogo: skill (utente, progetto, plugin), plugin, server MCP (`~/.claude.json`, `.mcp.json`, plugin), libreria `~/.memi/skills/`
  - [ ] 1b. Hook `PreToolUse` esteso a `Skill|mcp__.*` (anche nel matcher dell'installer): evento `tool` nel diario con progetto e richiesta precedente
  - [ ] 1c. Lettura unica delle trascrizioni passate all'attivazione del modulo (solo nomi, progetti, date)
  - [ ] 1d. `amem tools` (catalogo e abitudini del progetto)
- [ ] 2. Suggerimenti → 0.2.0
  - [ ] 2a. Riga «tools for this request» nel `recall` del modulo, dentro il limite di spazio di Memi
  - [ ] 2b. `--use skill:<nome>|mcp:<server>` in `amem learn` e `memory_learn`; le regole valgono più delle abitudini
  - [ ] 2c. `amem digest` raggruppa gli usi ripetuti in una riga proposta come regola
  - [ ] 2d. Libreria di riserva: copia in `.claude/skills/` del progetto, voce in `.git/info/exclude`, rimozione
  - [ ] 2e. Strumento MCP `memory_tools` per le altre IA
- [ ] 3. Profilo del progetto → 0.3.0
  - [ ] 3a. Prova prima di costruire: `enabledPlugins: { "figma@…": false }` in `.claude/settings.local.json` toglie skill e MCP del plugin?
  - [ ] 3b. Proposta di spegnimento dopo `pruneAfterSessions` sessioni senza uso, una volta per strumento e progetto
  - [ ] 3c. `amem tools off|on <nome>` con copia dell'impostazione precedente; avviso quando una richiesta ha bisogno di uno strumento spento

## Decisioni (2026-11-29, accettati tutti i consigli)
1. Impara dall'uso reale e dalle regole dette dall'utente (le regole valgono di più), più una lettura unica delle trascrizioni passate.
2. Le abitudini stanno nel diario di Memi (eventi `tool`, 60 giorni come il diario); `amem digest` propone come regola gli usi ripetuti, regola solo con il sì dell'utente.
3. Skill inserite a sessione in corso solo dalla libreria di riserva `~/.memi/skills/`, copiate nel progetto ed escluse da git.
4. Memi propone lo spegnimento, l'utente conferma; `amem tools off` tiene una copia dell'impostazione precedente.
5. Plugin spenti tramite le impostazioni del progetto; per i server MCP singoli Memi indica `/mcp` e non tocca `~/.claude.json`.
6. Altre IA: `memory_tools` dalla 0.2.0; `memory_skill` più avanti.
7. Passaggio verso gli altri server MCP: modulo futuro a parte, con un suo progetto di sicurezza.
8. Dopo la fase 1 dei moduli; tre fasi, una sessione ciascuna.
9. Id `tool-routing`, nome «Strumenti giusti» / «Right tools».

## Impostazioni (`modules.tool-routing.*`, personali)
`suggest` true · `spares` true · `pruneAfterSessions` 10 · `minUses` 2 · `never` ["Claude_Browser", "ccd_*", "computer-use"]

## Note tecniche (da verificare durante il lavoro)
- Gli eventi `tool` hanno `flag` nullo: non compaiono uno per uno in `amem digest` e il diario li cancella dopo
  `diary.retentionDays`. Il modulo aggiunge al digest le righe raggruppate (strumento, progetto, numero di usi, parole
  comuni delle richieste).
- La «richiesta precedente» di un uso è l'ultimo evento `prompt` della stessa sessione.
- Strumenti MCP: il server è la parte tra `mcp__` e il `__` successivo (`mcp__claude_ai_Claude_Docs__batch` → `claude_ai_Claude_Docs`).
- Le skill descritte nel contesto costano a ogni richiesta (figma: circa 2.000 token per 17 skill).

## Note
