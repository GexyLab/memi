# Moduli e aggiornamenti online

Proposta e disegni: [modules-and-updates.html](modules-and-updates.html) · Primo modulo: [request-shaping.html](request-shaping.html)

**Obiettivo:** Memi diventa estendibile con moduli che ogni utente attiva o disattiva, e Memi e i moduli si aggiornano da
soli dal branch `production` di GitHub, senza reinstallare. «pubblica dev» e «pubblica prod» pubblicano dalla chat.

**Vincoli:** nessuna dipendenza nuova (Node e .NET Framework di sistema); un modulo rotto non deve mai fermare Memi né gli
hook; ogni aggiornamento è verificato (firma + SHA-256) prima di toccare un file; README in inglese e italiano per Memi e
per ogni modulo; testi della finestra in EN/IT/ZH/RU; codice e documenti nel repo in inglese.

**Fatto quando:** i test passano (anche quelli nuovi su moduli, impostazioni dei moduli, manifesto, firma, aggiornamento
con ritorno indietro); il workflow di rilascio installa la 0.5.0, pubblica un `production` di prova, aggiorna da lì e torna
indietro; la scheda *Moduli* funziona nelle quattro lingue (screenshot).

**Fuori scope:** il modulo `request-shaping` (fase 2) e i suoi avvisi (fase 3); moduli di terzi; canale di aggiornamento
`development`.

## Fasi
- [ ] 1. Sistema dei moduli e aggiornamento online, `scripts/publish.mjs`, workflow di test, scheda *Moduli* → Memi 0.5.0 (installer)
  - [x] 1a. Moduli nel codice Node: scoperta, `module.json`, impostazioni per utente, `recall`, comandi, strumenti MCP, isolamento errori
  - [x] 1b. Supervisore del servizio e aggiornamento (`src/update.js`): manifesto, firma, download, prova, scambio, ritorno indietro
  - [x] 1c. `scripts/publish.mjs dev|prod`, chiave di firma, `.github/workflows/test.yml`, release da «pubblica prod»
  - [x] 1d. Finestra: scheda *Moduli*, impostazioni dei moduli generate, stato degli aggiornamenti; installer (permessi, collegamenti)
  - [ ] 1e. README EN/IT, CHANGELOG, «pubblica prod» della 0.5.0
- [ ] 2. Modulo `request-shaping` 0.1.0: brief e passaggi di consegne (CLI, MCP, rimando a inizio sessione, proxy)
- [ ] 3. `request-shaping` 0.2.0: avviso sulle richieste ampie e sul contesto (prova reale di un aggiornamento online)

## Decisioni (2026-11-29)
1. `main` sostituito da `development` (rinominato su GitHub, così i vecchi link `blob/main/…` vengono reindirizzati).
2. `production` contiene solo i file da distribuire, generati da «pubblica prod»: `manifest.json`, `manifest.sig`, `memi/`, `modules/`.
3. **Si aggiorna tutto online**: codice di Memi, moduli, `memi-tray.exe`, `memi-service.exe` e il suo `.xml`, `node.exe`.
   L'installer serve solo per la prima installazione.
4. **Il servizio applica gli aggiornamenti da solo**: l'account `NT SERVICE\memi` ottiene il permesso di modifica sulla
   cartella del programma.
5. **Aggiornamenti automatici o manuali** (`updates.mode`, impostazione del computer):
   `auto` (predefinito) cerca e installa all'avvio di Memi, una volta al giorno e all'apertura della finestra;
   `manual` solo con *Controlla ora* / *Aggiorna* nella finestra.
6. Manifesto firmato Ed25519; chiave privata solo sul PC di chi pubblica (`%USERPROFILE%\.memi-publish\`, fuori dal repo);
   chiave pubblica dentro Memi.
7. **Moduli attivati o disattivati per ogni utente** (`modules.<id>.enabled` in `settings.json`, valore iniziale dal modulo).
   Tutti i moduli ufficiali in `production` vengono installati da soli.
8. Solo moduli ufficiali firmati di GexyLab/memi.
9. Nuova scheda *Moduli*: elenco con interruttore per utente, versione, stato degli aggiornamenti, impostazioni generate dal
   modulo, *Torna alla versione precedente*; *Aggiorna* e *Controlla ora* sempre disponibili.
10. Sempre una copia della versione precedente; ritorno indietro automatico e manuale.
11. «pubblica dev» procede senza chiedere; «pubblica prod» mostra un riepilogo e chiede un ultimo sì.
12. Tre fasi, una sessione ciascuna.

## Note tecniche (dalla progettazione, da verificare durante il lavoro)
- **File grandi di terzi**: `node.exe` e WinSW non vanno nel branch. Nel manifesto hanno `url` (nodejs.org, release di
  WinSW) + SHA-256, come i pin di `packaging/build.ps1`. I nostri file (codice, `memi-tray.exe` compilato) stanno nel branch.
- **Cosa è cambiato**: si confronta lo SHA-256 dei file locali con il manifesto; si scarica solo ciò che differisce. I file
  gestiti che non sono più nel manifesto vengono rimossi (spostati nella copia precedente).
- **Prova prima dello scambio**: con il `node.exe` e il codice scaricati (cartella di appoggio) eseguire `amem version`,
  `amem config check` e un autotest che carica tutti i moduli; se fallisce non si tocca nulla.
- **Supervisore**: il servizio esegue un piccolo supervisore che avvia `amem serve` come processo figlio. Per un
  aggiornamento del solo codice basta riavviare il figlio; per `node.exe`, WinSW o il supervisore stesso il servizio esce con
  un codice di errore e Windows lo riavvia (azioni di ripristino già configurate). Se dopo un aggiornamento il figlio cade
  ripetutamente o `/health` non risponde con la nuova versione entro 60 s, il supervisore rimette la copia precedente.
- **File in uso**: su Windows un `.exe` in esecuzione si può rinominare ma non cancellare: rinominare il vecchio, mettere il
  nuovo, riavviare. `memi-tray.exe` si accorge che il suo file è cambiato e si riavvia (flag `--relaunch` che aspetta il
  mutex).
- **Stato**: il servizio scrive `%ProgramData%\Memi\state\update.json` (ultimo controllo, esito, versioni); la finestra lo
  legge. Cartella `state` con permesso di modifica per il servizio.
- **Aggiornamento manuale** dalla finestra: chiede al servizio di controllare/applicare (un file di richiesta in `state`
  scritto dall'utente, oppure un endpoint locale): scegliere in 1b. Se il servizio non è attivo, la finestra lo esegue con
  un'autorizzazione di Windows.
- **Impostazioni dei moduli**: nuovo gruppo personale `modules`; ogni modulo dichiara le sue impostazioni in
  `module.json` (tipo, predefinito, limiti, etichette in 4 lingue). Un id di modulo sconosciuto viene ignorato (un modulo
  rimosso non deve rendere invalida la configurazione); un tipo sbagliato è un errore come per le altre impostazioni.
- **Dove sono i moduli**: installato `C:\Program Files\Memi\modules\<id>`; nei sorgenti `modules/<id>`. Memi cerca
  `<radice>/modules` e `<radice>/../modules`.
- **API di un modulo** (`index.js`, export default): `migrate(db)` (tabelle `m_<id>_*`), `recall(ctx, settings)` → righe da
  aggiungere, `commands` (sotto `amem`), `mcpTools` (stessa forma di `src/mcp.js`). Ogni chiamata in try/catch, errori in
  `<dataDir>/module-errors.log`.
- **Link**: i link `blob/main/…` nel codice (finestra, README, workflow) diventano `blob/development/…`.
- **Pubblicare**: «pubblica prod» rifiuta se una parte cambiata non ha alzato la versione o non ha la voce di CHANGELOG; se
  cambia la versione di Memi crea il tag `vX.Y.Z` (installer dal workflow di rilascio). `memi-tray.exe` va compilato da
  `scripts/publish.mjs` (csc di Windows), come fa `build.ps1`.

## Note
- 1a fatta (2026-11-29): `src/module-manifest.js` (scoperta, `module.json`, intervalli di versione), `src/modules.js`
  (caricamento, `recall`, comandi, strumenti MCP, errori in `module-errors.log`), gruppo `modules` in `src/config.js`,
  `amem modules [enable|disable <id>]`, metodo rpc `modules`, `transcript` e `cwd` nel contesto dei moduli. Moduli di
  prova in `test/fixtures/modules` (17 test verdi). I moduli si caricano tutti all'avvio (anche quelli spenti), così
  accenderne uno non richiede riavvio; un modulo nuovo installato da un aggiornamento richiede il riavvio del servizio.
- 1b fatta (2026-11-29): `src/update.js` (manifesto formato 1, firma Ed25519, piano, download verificato, autotest su una
  copia completa, scambio con `.update\previous` e `journal.json`, ritorno indietro, `/health`), `src/supervisor.js`
  (`amem supervise`: tiene vivo `amem serve`, controlla all'avvio dopo 2 minuti, ogni `updates.checkHours` e su
  `POST /update/check`), `src/update-key.js` (chiave pubblica, ancora vuota: la scrive la 1c), impostazioni del computer
  `updates.mode|source|checkHours`, comandi `amem update [check|apply|rollback|status]`, `amem selftest`,
  `amem supervise`; stato in `%ProgramData%\Memi\state\update.json` (`MEMI_STATE_DIR` nei test). 19 test verdi.
  **Cambiamento rispetto al disegno:** `production/memi/` ricalca tutta la cartella di installazione (`memi/app/…`,
  `memi/memi-tray.exe`, `memi/memi-service.xml`…), non solo `app\`; i percorsi del manifesto sono relativi a quella
  cartella. Memi possiede tutto `app\` e `modules\`: ciò che il manifesto non elenca lì viene rimosso; nella radice tocca
  solo i file elencati (mai `unins000.*`).
  **Riavvio:** solo il figlio `serve` quando cambiano `app\` o i moduli; tutto il servizio (uscita con errore, Windows lo
  riavvia) quando cambiano `node.exe`, `memi-service.exe|xml`, `supervisor.js`, `update.js`, `update-key.js`,
  `module-manifest.js`; nulla per `memi-tray.exe` (si riavvia da sé, 1d).
  **Limite noto:** se dopo un riavvio completo il nuovo supervisore non riesce nemmeno a partire, non c'è ritorno
  automatico (Windows riprova); l'autotest prima dello scambio carica proprio quel codice con il nuovo `node.exe`.
  **Per la 1d:** `memi-service.xml` deve eseguire `supervise` invece di `serve`; l'installer dà a `NT SERVICE\memi` il
  permesso di modifica su `{app}` e su `%ProgramData%\Memi\state`; la finestra legge lo stato da quel file, chiede
  `POST /update/check` all'apertura (auto) o `{ "apply": true }` per *Aggiorna ora*, ed esegue `amem update rollback`
  come amministratore per *Torna alla versione precedente*.
- 1d fatta (2026-11-30): `memi-service.xml` esegue `supervise`; l'installer dà a `NT SERVICE\memi` la modifica su
  `{app}` e su `%ProgramData%\Memi\state` e cancella `.update`, `app` e `modules` all'installazione e alla
  disinstallazione; `build.ps1` mette `modules/` nell'installer (non nello stage di `prod`). Finestra: scheda *Moduli*
  (`ModulesPage.cs`) con stato da `state\update.json`, *Controlla ora* / *Aggiorna ora* via `POST /update/check` (se il
  servizio non risponde: `amem update check --json` come utente, `memi-tray.exe --update apply` come amministratore),
  *Torna alla versione precedente…* (`--update rollback`, attivo se `.update\journal.json` è `done`), elenco dei moduli
  con interruttore e impostazioni generate; *Impostazioni* con `updates.mode` e `updates.checkHours`; *Informazioni*
  apre la scheda *Moduli*; all'apertura della finestra in modalità `auto` parte un controllo. `memi-tray.exe` si
  riavvia da solo quando il suo file cambia (`--relaunch`, attende il mutex fino a 30 s). Link `blob/main` →
  `blob/development`. Provato: scheda con i moduli di prova (screenshot in italiano), controllo da sorgenti, riavvio
  dell'icona dopo la sostituzione del file. **Non provato:** un aggiornamento reale da `production` (è la 1e).
- 1c fatta (2026-11-29): `scripts/publish.mjs keygen|dev|prod`; chiave di firma creata in
  `%USERPROFILE%\.memi-publish\signing-key.pem` (da salvare in un posto sicuro: senza, nessun aggiornamento può più
  arrivare ai Memi installati), chiave pubblica in `src/update-key.js`. `packaging/downloads.json` tiene le versioni
  fissate di Node.js e WinSW per l'installer e per il manifesto; `build.ps1 -StageOnly -Cache` prepara la cartella di
  installazione per `prod`. `.github/workflows/test.yml` (test Node + compilazione della finestra) su ogni push a
  `development`. `.gitattributes` con `eol=lf` ovunque e `* -text` nel branch `production`: gli hash del manifesto
  coincidono con i file installati e con quelli che GitHub serve. 20 test verdi (anche `publishDiff`).
  `prod` costruisce sempre dal commit pubblicato (un worktree staccato), mai dalla cartella di lavoro.
  **Per la 1e:** nel workflow di rilascio, dopo l'installazione, provare un aggiornamento reale da una cartella
  `production` locale firmata con una chiave di prova (sostituendo `update-key.js` installato), con riavvio del servizio,
  verifica e ritorno indietro.
