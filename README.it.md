# Memi (Agentic Memory)

[English](README.md) · [Release](https://github.com/GexyLab/memi/releases) · [Changelog](CHANGELOG.md)

Memi è una memoria locale a lungo termine, condivisa dagli agenti IA che usi sul tuo PC: Claude Code, Claude Desktop,
Codex, Gemini CLI, DeepSeek, Ollama, LM Studio, i tuoi script. Quando correggi un assistente, enunci una regola
("sempre…", "mai…", "d'ora in poi…") o una preferenza, Memi la conserva come regola breve e la restituisce a
**tutti** gli assistenti nel momento in cui serve: all'avvio di una sessione, quando la tua richiesta la riguarda, o
subito prima di un'azione rischiosa come `git commit`. Gli assistenti smettono di ripetere gli stessi errori, e ciò
che impara un modello può essere usato dagli altri.

Tutto resta sulla tua macchina: un file SQLite, un servizio HTTP su `127.0.0.1`, nessun cloud, nessuna telemetria.
Scritto in Node.js puro, senza dipendenze.

**Indice:** [Cosa fa](#cosa-fa) · [Come funziona](#come-funziona) · [Installazione su Windows](#installazione-su-windows) ·
[Configurazione](#configurazione) · [Collegare i client IA](#collegare-i-client-ia) · [CLI](#riferimento-cli) ·
[API HTTP](#api-http) · [Sicurezza](#sicurezza) · [Sviluppo](#sviluppo) · [Licenza](#licenza)

## Cosa fa

- **Ricorda lezioni, non trascrizioni.** Ogni memoria è una riga concisa come
  `Before git commit check the author identity — why: commits came out with the wrong email`.
- **Spinge, non aspetta di essere interpellata.** Dove il client ha gli hook (Claude Code) o parla con un'API (il proxy),
  Memi inietta da sola nel contesto del modello le poche regole rilevanti. I client con strumenti MCP possono anche richiederle.
- **Scatta al momento giusto.** Una regola può essere legata a parole in una richiesta, a comandi di shell (regex), a
  percorsi di file (glob), al nome di uno strumento, oppure essere sempre attiva.
- **Condivide tra IA, con cautela.** Una regola imparata da un'altra famiglia di modelli viene mostrata come
  `from Claude, another AI · trust low` finché il modello corrente (o tu, tramite lui) non la conferma.
- **Impara dalle prove.** Le conferme alzano l'affidabilità di una regola, le contraddizioni la abbassano; le regole che
  continuano a sbagliare si ritirano da sole. Imparare due volte la stessa lezione le fonde in un'unica regola.
- **Tiene fuori i segreti.** Il testo che sembra una chiave API, un token, una password o una chiave privata viene rifiutato come regola e
  oscurato nel diario.

## Come funziona

```
 Claude Code hooks ─┐                                   ┌─ nodes   (rules, facts, open questions)
 MCP stdio / HTTP  ─┤                                   ├─ edges   (supersedes, see)
 REST /v1          ─┼─► one API (recall, learn, feedback, ─┼─ events  (raw diary, consolidated later)
 API proxy /p/…    ─┤    record, digest)                  ├─ agents  (identities, hashed tokens)
 CLI amem          ─┘                                   └─ sessions / injected (no repeats)
                                                          SQLite: <dataDir>\memory.db
```

### Il grafo della memoria

Ogni **nodo** ha:

| Campo | Valori | Significato |
|---|---|---|
| `kind` | `core`, `rule`, `fact`, `pointer`, `open` | `core` è sempre nel contesto; `open` è una domanda aperta; `pointer` indica dove cercare |
| `scope` | `person`, `env`, `project`, `agent` | su di te · sul sistema operativo/gli strumenti (es. solo su `win32`) · un singolo repository (dal suo remote git) · le peculiarità di una famiglia di modelli |
| `triggers` | `always`, `kw[]`, `cmd[]`, `path[]`, `tool[]`, `exact` | quando il nodo è rilevante: parole, regex di comandi di shell, glob di file, nomi di strumenti; `exact` lo fa scattare solo su questi, mai sulle parole che ha in comune con la richiesta |
| `basis` | `user-correction`, `user-stated`, `imported`, `own-error`, `observation` | da dove viene; stabilisce l'affidabilità iniziale (0.9 · 0.9 · 0.85 · 0.7 · 0.5) |
| provenienza | `source_agent`, `source_family`, `confirmed_by` | chi l'ha imparata, chi l'ha confermata |
| contatori | `fired`, `confirmed`, `contradicted` | quante volte è stata mostrata, quante volte si è rivelata giusta, quante sbagliata |

Gli **archi** collegano i nodi: `supersedes` (una nuova regola sostituisce le vecchie) e `see` (correlate).

### Apprendimento

`learn` memorizza una regola. Se una regola attiva nello stesso ambito è simile almeno al 75% (`learn.mergeSimilarity`),
la nuova viene contata come **conferma** della regola esistente invece che come duplicato: è qui che
converge l'esperienza di agenti diversi. Le regole sono limitate a 600 caratteri (900 per `core`).

### Richiamo

In ogni momento Memi seleziona i nodi nell'ambito (le tue regole `person`, quelle per questo sistema operativo, per questo repository, per
questa famiglia di modelli) e ne calcola il punteggio:

`score = match × trust × usefulness × freshness`

- **match**: parola chiave nella richiesta (0.8), regex di comando di shell (1.0), glob di file (0.9), nome di strumento (0.7), sovrapposizione
  di parole con il testo della regola (fino a 0.5, saltata per le regole `exact`: usala per frasi di comando come
  "release studio", il cui testo è pieno di parole comuni).
- **trust**: 0-1, ridotto a un massimo di 0.35 per le regole non confermate di un'altra IA.
- **usefulness**: `(1 + confirmed) / (1 + confirmed + 2 × contradicted)`.
- **freshness**: 1, poi 0.85 dopo 120 giorni e 0.6 dopo un anno senza conferme.

Ogni momento ha un budget di caratteri, un numero massimo di elementi e un punteggio minimo (`recall.*` nella
configurazione). I momenti sono `session`, `subagent`, `prompt`, `tool`, `query` e `proxy`. Una regola già mostrata in
una sessione non viene ripetuta per 45 minuti sui prompt e per 10 minuti sulle chiamate agli strumenti.

I comandi di shell vengono divisi in sotto-comandi, quindi `^git commit` corrisponde anche dopo `cd repo &&`. Il testo tra virgolette
e il corpo degli heredoc vengono ignorati per le parole chiave, così un messaggio di commit non può far scattare regole. Un `cd <dir>`
iniziale decide quali regole di repository si applicano.

### Feedback e affidabilità tra IA

| Evento | Variazione di affidabilità |
|---|---|
| confermata da te | +0.15 |
| confermata da un'altra famiglia di modelli | +0.10 |
| confermata dalla stessa famiglia | +0.04 |
| contraddetta da te | −0.5 |
| contraddetta da un agente | −0.2 |

Una regola sotto 0.15 viene ritirata. Una tua conferma vale solo per la famiglia a cui l'hai detta
(`user:<family>`). Quindi la regola di Claude resta "trust low" per DeepSeek finché l'utente di DeepSeek non la conferma lì.

### Diario e consolidamento

I tuoi prompt finiscono in un diario, catturati dall'hook di Claude Code e dal proxy. Ognuno viene segnalato con
euristiche italiano/inglese come **correzione** ("no,", "ti ho detto", "wrong", "don't"…), **regola** ("sempre",
"never", "from now on"…) o **approvazione**. Gli eventi grezzi non vengono mai iniettati. Quando 8 o più eventi segnalati
sono in attesa (`diary.digestNotice`), la memoria di avvio sessione chiede all'assistente di eseguire `amem digest`, trasformare le vere
lezioni in regole e contrassegnare gli eventi come completati. Gli eventi più vecchi di 60 giorni vengono eliminati (`diary.retentionDays`).

## Installazione su Windows

Requisiti: Windows 10 o 11 (64 bit), permessi di amministratore. Node.js è incluso e non serve installarlo.

1. Scarica `Memi-Setup-<version>.exe` dalle [Release](https://github.com/GexyLab/memi/releases). Se vuoi,
   verificalo con il file `.sha256`:
   `(Get-FileHash .\Memi-Setup-<version>.exe -Algorithm SHA256).Hash`
2. Eseguilo. La procedura guidata è in inglese, italiano, russo o cinese e chiede:
   - **Licenza**: PolyForm Noncommercial (vedi [Licenza](#licenza)).
   - **Cartella di installazione**: predefinita `C:\Program Files\Memi`.
   - **Cartella dei dati della memoria**: predefinita `%USERPROFILE%\.memi`. Se accanto c'è la cartella usata prima
     della versione 0.4.0 (`%USERPROFILE%\.agent-memory`), l'installazione la sposta lì, così la memoria esistente resta.
   - **Aggiungi il comando amem al PATH di sistema**: ti permette di digitare `amem` in qualsiasi nuovo terminale.
3. Quando la procedura guidata termina, il servizio `memi` è in esecuzione e *Apri Memi* mostra la
   [finestra di Memi](#la-finestra-di-memi). Puoi anche verificare il servizio con
   `Invoke-RestMethod http://127.0.0.1:4777/health`.

Cosa configura l'installer:

| Elemento | Dove |
|---|---|
| Programma, Node.js incluso, wrapper del servizio | `C:\Program Files\Memi\` (`node\node.exe`, `app\`, `memi-service.exe`, `amem.cmd`) |
| Impostazioni del computer | `C:\ProgramData\Memi\config.json` (creato alla prima installazione, mai sovrascritto) |
| Impostazioni personali | `settings.json` nella cartella dei dati (creato la prima volta che ne cambi una) |
| Log del servizio | `C:\ProgramData\Memi\logs\` (ruotati a 10 MB, 5 file conservati) |
| Database della memoria | la cartella dei dati che hai scelto (`memory.db` + file WAL) |
| Servizio Windows | nome `memi`, "Memi (Agentic Memory)", avvio automatico (ritardato), riavviato in caso di errore, eseguito con l'account virtuale `NT SERVICE\memi` (privilegi minimi, non LocalSystem). Esegue `amem supervise`, che tiene in funzione `amem serve` e installa gli [aggiornamenti online](#moduli-e-aggiornamenti-online). Accesso in scrittura: la cartella dei dati, `C:\ProgramData\Memi\logs` e `\state`, e la cartella del programma (per installare gli aggiornamenti) |
| Icona di stato e finestra di Memi | `memi-tray.exe`: l'icona nell'area di notifica, avviata all'accesso per ogni utente (cartella Esecuzione automatica), e la finestra |
| Menu Start | *Memi*: apre la finestra di Memi (e avvia l'icona di stato se non è attiva) |

### Icona di stato

L'icona rotonda con la **M** nell'area di notifica (in basso a destra nella barra delle applicazioni, magari sotto la
freccia **^**) mostra se Memi funziona. Il pallino è **verde** quando il servizio è attivo e risponde. È **arancio**
quando è in avvio, in arresto o non risponde, e **grigio** quando è fermo o non installato. Passandoci sopra con il
mouse vedi lo stato e l'indirizzo. Se Memi si ferma mentre lavori compare una notifica.

Il clic destro apre il menu:

| Voce | Cosa fa |
|---|---|
| *Memi x.y.z — attivo · 127.0.0.1:4777* | stato attuale (non cliccabile) |
| **Apri Memi…** (anche doppio clic) | apre la [finestra di Memi](#la-finestra-di-memi) |
| Apri cartella impostazioni · Apri log | apre `C:\ProgramData\Memi` in Esplora file · apre la finestra Memi sulla scheda *Log* |
| Riavvia servizio / Avvia servizio | riavvia o avvia `memi` (chiede i permessi di amministratore) |
| Guida · Chiudi questa icona | questo README · nasconde l'icona, e la finestra, fino al prossimo accesso (Memi continua a funzionare) |

Se modifichi `config.json` a mano e lo salvi, l'icona lo controlla (`amem config check`) e mostra una notifica. Se il
file è valido, clicca la notifica per riavviare Memi e applicare la modifica. Se non lo è, cliccala per vedere
l'elenco degli errori. Memi continua a funzionare con le impostazioni precedenti finché non viene riavviato.

### La finestra di Memi

Menu Start → **Memi**, oppure doppio clic sull'icona di stato. Chiudere la finestra la nasconde soltanto: l'icona e
il servizio continuano a funzionare. I testi sono in inglese, italiano, cinese (semplificato) o russo: per
impostazione predefinita la lingua di Windows, oppure quella che scegli in cima alla scheda *Impostazioni* (una
preferenza del tuo account Windows). Numeri e date seguono il formato regionale di Windows.

| Scheda | Cosa ci fai |
|---|---|
| **Impostazioni** | *Le tue impostazioni*: agente e famiglia di modelli predefiniti, unione dei duplicati, conservazione del diario, quando proporre il consolidamento, e la tabella del richiamo (budget, numero massimo di voci, punteggio minimo e pausa tra le ripetizioni per ogni momento). Vengono salvate in `settings.json` nella cartella dei dati, senza permessi di amministratore, e Memi le applica subito (il servizio rilegge il file da solo). *Riporta le tue impostazioni ai valori del computer* le rimuove. *Servizio (tutto il computer)*: indirizzo, porta, accesso dalla rete, nomi host consentiti, dimensione delle richieste, proxy attivo o no, cartella dei dati. Salvarle chiede a Windows i permessi di amministratore, le controlla, scrive `config.json` e riavvia il servizio; una nuova cartella dei dati riceve anche il permesso di scrittura del servizio. *Modifica file JSON* apre l'uno o l'altro file nel Blocco note. Anche *Aggiornamenti* (automatici o manuali) e *Controlla ogni (ore)* sono impostazioni del servizio. |
| **Memoria** | *Regole*: cerca e filtra per tipo, ambito, stato e fonte; seleziona una regola per modificarne testo, motivo, inneschi (parole chiave, strumenti, regex sui comandi, glob sui file, "solo su questi inneschi", "sempre a inizio sessione"), tipo e ambito. *✓ Giusta* e *✗ Sbagliata…* valgono come tua conferma o correzione. *Ritira* / *Ripristina*; *Elimina definitivamente…* cancella una regola non più attiva, con i suoi collegamenti. *+ Nuova regola* ne aggiunge una scritta da te, che ogni IA legge come tua. *Da consolidare*: gli eventi grezzi del diario in attesa di `amem digest`, con ciò che l'assistente aveva detto prima; segnali come fatti o scartali (trasformarli in regole resta un compito per un'IA). *Agenti*: i client di rete e i loro token; *Aggiungi…* ne crea uno e mostra il token una sola volta, con l'indirizzo REST/MCP e, con un'API a monte, l'URL del proxy; *Revoca…* può anche ritirare le regole che l'agente ha imparato. |
| **Moduli** | *Aggiornamenti*: la versione installata, se gli aggiornamenti sono automatici o manuali, l'esito dell'ultimo controllo (aggiornato, disponibile con cosa cambia, in installazione, installato, serve l'installer, non riuscito, annullato), *Controlla ora*, *Aggiorna ora* e *Torna alla versione precedente…* (chiede i permessi di amministratore). Il lavoro lo fa il servizio; se non è in funzione, la finestra controlla da sé e installa come amministratore. *Moduli*: ogni modulo installato con nome, versione e id, l'interruttore *Attivo*, la descrizione, i comandi e gli strumenti MCP che aggiunge, perché non si carica (se è così), e le sue impostazioni, generate dal suo `module.json` (casella, numero con limiti, elenco, testo) con *Salva*, *Annulla modifiche* e *Riporta ai valori del modulo*. Attivazione e impostazioni dei moduli sono personali (`settings.json`) e valgono subito. |
| **Sincronizzazione cloud** | In arrivo: la stessa memoria su più computer. Oggi nulla lascia il tuo computer. |
| **Log** | I file di log del servizio in `C:\ProgramData\Memi\logs\`: *Uscita del servizio* (`memi-service.out.log`), *Errori* (`memi-service.err.log`), *Gestore del servizio (WinSW)* (`memi-service.wrapper.log`) e i file più vecchi ruotati. Sola lettura, righe più recenti in fondo; di un file grande si vedono gli ultimi 512 KB. *Segui le nuove righe* (attivo di default) rilegge il file ogni 2 secondi mentre la scheda è visibile e, se sei risalito nel testo, resta dove sei. *Apri nel Blocco note* e *Apri cartella* per il file intero. |
| **Informazioni** | Versione, stato del servizio con *Riavvia servizio*, dove si trovano il programma, i due file delle impostazioni, la memoria e i log (*Apri* li mostra in Esplora file), quante regole ed eventi ci sono, la versione di Node.js inclusa. *Verifica aggiornamenti* apre la scheda *Moduli* e controlla lì. Collegamenti a guida, novità, licenza, componenti di terze parti e segnalazione dei problemi. |

La finestra lavora tramite il Node.js incluso e `amem rpc` (una richiesta JSON sullo standard input, una risposta
JSON), quindi usa lo stesso codice e gli stessi controlli del comando `amem`, e funziona anche a servizio fermo.

**Gestire il servizio** (PowerShell come amministratore; l'icona di stato copre i casi più comuni):

```powershell
Get-Service memi            # status
Restart-Service memi        # after editing config.json by hand
Stop-Service memi; Start-Service memi
Get-Content C:\ProgramData\Memi\logs\memi-service.err.log -Tail 50
```

**Installazione silenziosa** (ad es. per gli script):
`Memi-Setup-<version>.exe /VERYSILENT /SUPPRESSMSGBOXES /TASKS=addtopath /DATADIR="D:\memi-data"`

**Aggiornamento:** esegui l'installer più recente. Chiude l'icona di stato, ferma il servizio, sostituisce il
programma e riavvia entrambi. La configurazione e la memoria vengono mantenute, e la pagina della cartella dei dati
viene saltata. Aggiornando dalla 0.3.0 o precedenti, la cartella dei dati `%USERPROFILE%\.agent-memory` viene anche
spostata in `%USERPROFILE%\.memi` e `dataDir` aggiornato; se un programma ha ancora la memoria aperta (per esempio il
server MCP di un client IA), resta in uso la vecchia cartella e lo spostamento viene ritentato al prossimo
aggiornamento. La vecchia cartella del menu Start e il vecchio collegamento di accesso vengono sostituiti.

**Disinstallazione:** Impostazioni → App → Memi (Agentic Memory). Rimuove il servizio, l'icona di stato, la finestra e
i loro collegamenti, il programma e la voce nel PATH.
La configurazione (`C:\ProgramData\Memi`) e la cartella dei dati della memoria vengono **mantenute**: eliminale a mano se
non le vuoi più.

**Dai sorgenti (qualsiasi sistema operativo, senza servizio):** con Node.js ≥ 22.13, esegui
`git clone https://github.com/GexyLab/memi`, poi `node --no-warnings bin/amem.js serve`.
`scripts/start-hidden.vbs` lo avvia senza finestra su Windows.

## Configurazione

Il modo più semplice per cambiare le impostazioni è la scheda *Impostazioni* della
[finestra di Memi](#la-finestra-di-memi). Sotto, Memi legge le impostazioni a livelli, ognuno dei quali prevale sul
precedente:

1. **valori predefiniti** incorporati;
2. **il file del computer**, il primo trovato fra: il percorso nella variabile d'ambiente `MEMI_CONFIG`;
   `%ProgramData%\Memi\config.json` (Windows, scritto dall'installer); `~/.memi/config.json` (o il vecchio
   `~/.agent-memory/config.json`). Può contenere ogni impostazione, ed è l'unico posto per quelle del servizio
   (`dataDir`, `server.*`, `proxy.*`);
3. **il tuo file personale**, `settings.json` nella cartella dei dati. Può contenere solo i gruppi personali
   (`identity`, `recall`, `learn`, `diary`). Dato che sta accanto alla memoria, lo legge anche il servizio, e un
   servizio in esecuzione ne applica le modifiche entro un secondo, senza riavvio;
4. **variabili d'ambiente** (sotto).

Il servizio, il comando `amem` e gli hook trovano tutti gli stessi file, quindi condividono la stessa cartella dei
dati. Dalla riga di comando:

```powershell
amem config check                               # "config ok: …" or the list of every problem
amem config set recall.budget.tool 1200         # a personal setting → settings.json
amem config set server.port 4780 --machine      # a computer setting → config.json (as administrator)
amem config unset recall.budget.tool            # back to the computer's value
Restart-Service memi                            # after changing a computer setting (as administrator)
```

`amem config set` e `unset` controllano l'intero risultato prima di scrivere e mantengono le altre chiavi e le tue
note. `amem config` stampa le impostazioni effettive, `amem config path` il file del computer in uso,
`amem config defaults` i valori predefiniti. Le chiavi che iniziano con `_` vengono ignorate, quindi usale per le
note (JSON non ha commenti). Chiavi sconosciute, tipi sbagliati e valori fuori intervallo sono errori che indicano il
nome dell'impostazione e il file. Le impostazioni che ometti mantengono il valore predefinito.

| Impostazione | Predefinito | Significato |
|---|---|---|
| `dataDir` | `~/.memi` (o `~/.agent-memory` finché esiste solo quella) | Cartella di `memory.db` e del tuo `settings.json`. `~` e `%VAR%` vengono espansi; per il servizio usa un percorso assoluto. |
| `server.host` | `127.0.0.1` | Indirizzo su cui è in ascolto il servizio HTTP. |
| `server.port` | `4777` | Porta TCP per REST, MCP su HTTP e il proxy. |
| `server.allowRemote` | `false` | Deve essere `true` per mettersi in ascolto su un indirizzo non loopback (es. `0.0.0.0`). |
| `server.allowedHosts` | `[]` | Nomi aggiuntivi dell'header `Host` accettati oltre a `127.0.0.1`, `localhost`, `[::1]` (es. `host.docker.internal`, un nome di rete locale). |
| `server.maxBodyMB` | `8` | Corpo di richiesta più grande (le richieste del proxy trasportano intere conversazioni). |
| `proxy.enabled` | `true` | `false` disattiva il proxy API `/p/<token>/`. |
| `identity.agent`, `identity.family` | `claude-code`, `claude` | Identità predefinita dei chiamanti locali (CLI, MCP stdio) quando `AMEM_AGENT` / `AMEM_FAMILY` non sono impostate. |
| `recall.budget.<moment>` | session 3200, subagent 1200, prompt 1600, tool 900, query 2400, proxy 2600 | Caratteri di memoria iniettati per momento. |
| `recall.maxItems.<moment>` | session 30, subagent 8, prompt 6, tool 4, query 12, proxy 14 | Numero massimo di regole per momento. |
| `recall.minScore.<moment>` | prompt 0.2, tool 0.3, query 0.12, proxy 0.2 | Punteggio minimo mostrato. |
| `recall.repeatMinutes.<moment>` | prompt 45, tool 10 | Minuti prima che una regola già mostrata in una sessione venga mostrata di nuovo. |
| `learn.mergeSimilarity` | `0.75` | Somiglianza (0-1) oltre la quale una nuova regola si fonde con una esistente. |
| `diary.retentionDays` | `60` | Giorni di conservazione degli eventi grezzi del diario. |
| `diary.digestNotice` | `8` | Eventi in attesa che fanno scattare il promemoria "run amem digest". |
| `updates.mode` | `auto` | `auto`: il servizio cerca gli aggiornamenti all'avvio, ogni `updates.checkHours` ore e quando si apre la finestra di Memi, e li installa; `manual`: solo su richiesta ([Moduli e aggiornamenti online](#moduli-e-aggiornamenti-online)). |
| `updates.source` | il branch `production` su GitHub | Da dove arrivano gli aggiornamenti (un indirizzo https o una cartella locale). Ovunque arrivino, devono portare la firma di Memi. |
| `updates.checkHours` | `24` | Ore fra due controlli. |
| `modules.<id>.enabled`, `modules.<id>.<setting>` | dal modulo | Un modulo acceso o spento, e le sue impostazioni (personali, come `recall`). |

Le variabili d'ambiente hanno la precedenza sul file: `AMEM_HOME` (cartella dei dati), `AMEM_PORT` (porta), `AMEM_AGENT` /
`AMEM_FAMILY` (identità), `MEMI_CONFIG` (file di configurazione).

**Cambiare `dataDir` su un servizio installato:** l'account del servizio ha bisogno dell'accesso in scrittura alla
nuova cartella. La finestra di Memi lo concede quando salvi una nuova cartella. A mano, in PowerShell come
amministratore, esegui `icacls "D:\new\folder" /grant "NT SERVICE\memi:(OI)(CI)M" /T`, poi `Restart-Service memi`.
Rieseguire l'installer fa lo stesso per la cartella configurata. `memory.db` non viene spostato per te: spostalo tu,
altrimenti Memi parte con una memoria vuota nella nuova cartella.

**Esporre Memi ad altre macchine** è disattivato per impostazione predefinita e richiede `"host": "0.0.0.0"`, `"allowRemote": true`, i
nomi usati dai client in `allowedHosts` e una regola del firewall. Ogni richiesta ha comunque bisogno di un token dell'agente, ma il
traffico è HTTP in chiaro: fallo solo su una rete di cui ti fidi.

## Moduli e aggiornamenti online

*Nel codice della prossima versione (0.5.0): il Memi 0.4.0 installato non ha ancora né l'uno né l'altro.*

**I moduli** sono parti facoltative di Memi che ogni persona accende o spegne. Un modulo è una cartella con un
`module.json` (id, versione, le versioni di Memi con cui funziona, nome e descrizione nelle lingue della finestra, le
sue impostazioni con tipo, valore predefinito e limiti) e un file di avvio. Può aggiungere testo quando Memi parla
all'assistente (inizio sessione, ogni messaggio, prima di un'azione, il proxy), comandi `amem`, strumenti MCP e tabelle
sue. Memi cerca i moduli in `C:\Program Files\Memi\modules` (installato) o in `modules/` (sorgenti).

```powershell
amem modules                                  # id, version, on/off, or why it cannot load
amem modules disable <id>                     # for you only (settings.json); --machine for every user
amem config set modules.<id>.<setting> <value>
```

Acceso o spento e le impostazioni di un modulo sono impostazioni personali: valgono subito, anche nel servizio in
esecuzione. Un modulo che non si carica, o va in errore, viene saltato e registrato in `module-errors.log` nella
cartella dei dati; Memi continua a funzionare. Un modulo non più installato non rende mai invalide le impostazioni.

**Aggiornamenti online.** Memi e i moduli si aggiornano da soli dal branch `production` di questo repository: tutto
ciò che sta nella cartella di installazione, compresi la finestra, il gestore del servizio e Node.js. Il servizio
controlla all'avvio (dopo 2 minuti), ogni `updates.checkHours` ore e quando si apre la finestra di Memi, e installa da
solo se `updates.mode` è `auto` (il predefinito); con `manual` solo su richiesta.

Ogni aggiornamento viene controllato prima di cambiare qualsiasi cosa: il manifesto deve avere una firma Ed25519 valida
(la chiave pubblica è dentro Memi), ogni file scaricato deve corrispondere al suo SHA-256 e alla sua dimensione, e una
copia completa della nuova versione deve superare `amem selftest`. Poi i file vengono sostituiti uno per uno, e i
vecchi restano in `.update\previous`. Se la nuova versione non risponde entro 60 secondi, si rimette la vecchia e
quell'aggiornamento non viene più tentato. Le versioni più vecchie non vengono mai installate.

```powershell
amem update             # what an update would change
amem update apply       # install now (as administrator)
amem update rollback    # back to the previous version (as administrator)
amem update status      # last check and its result
```

La scheda *Moduli* della [finestra di Memi](#la-finestra-di-memi) mostra le stesse cose e ha gli stessi pulsanti.
Quando un aggiornamento sostituisce `memi-tray.exe`, l'icona di stato avvia quello nuovo e si chiude da sola
(`--relaunch`).
### Smistamento MCP

Il modulo `mcp-gateway` mette altri server MCP dietro Memi: ogni IA collegata al server MCP di Memi riceve i loro
strumenti come `<server>__<strumento>`, configurati una volta sola in `~/.memi/mcp.json`. I server partono alla prima
chiamata e si fermano quando non servono. Le tue regole decidono cosa parte (`allow`, `ask`, `deny`; un server nuovo
chiede per tutto), e uno strumento la cui descrizione cambia resta nascosto finché non lo approvi di nuovo. I modelli
con poco contesto ricevono due strumenti fissi (`tools_search`, `tools_call`) invece di tutti gli schemi, e `tools_run`
esegue uno script che concatena più chiamate e restituisce solo il risultato.

```powershell
amem mcp import                    # cosa hanno già Claude Code, Claude Desktop, Codex, Gemini CLI, LM Studio
amem mcp import github             # mettilo dietro Memi
amem mcp allow github list_issues  # questo parte senza chiedere
```

Dettagli, segreti e tutti i comandi: [modules/mcp-gateway/README.it.md](modules/mcp-gateway/README.it.md).

## Collegare i client IA

Ogni client ha un'**identità**: un nome di agente (es. `codex`) e una **famiglia** di modelli. Le famiglie sono
`claude`, `chatgpt`, `deepseek`, `gemini`, `local` e `lilos`. La famiglia decide di chi sono le regole che contano come
"un'altra IA". I client locali (hook, MCP stdio, CLI) la impostano con le variabili d'ambiente `AMEM_AGENT` / `AMEM_FAMILY`.
I client di rete (REST, MCP su HTTP, proxy) ricevono un token, mostrato una sola volta:

```powershell
amem agent add codex --family chatgpt                    # token for REST / MCP over HTTP
amem agent add ollama --family local --upstream http://127.0.0.1:11434 --style openai   # proxy
amem agent list ;  amem agent revoke <id> [--purge]      # --purge also retires its rules
```

I percorsi qui sotto valgono per la versione installata. Con un checkout dei sorgenti, sostituisci `C:/Program Files/Memi/node/node.exe`
con `node` e `C:/Program Files/Memi/app` con il tuo clone.

| Client | Canale migliore |
|---|---|
| Claude Code | hook (push) |
| Claude Desktop, Codex CLI, Gemini CLI, LM Studio, Cline, Cherry Studio, altre app MCP | MCP su stdio |
| Open WebUI, client MCP su HTTP | MCP su HTTP |
| Ollama, server di LM Studio, API DeepSeek, qualsiasi API compatibile con OpenAI o Anthropic | proxy (push) |
| i tuoi script, gli agenti lilOS | REST |
| strumenti che leggono solo file di istruzioni (AGENTS.md, GEMINI.md) | `amem export` |
| ChatGPT web, claude.ai web | impossibile: girano nel cloud del fornitore e non possono raggiungere `127.0.0.1` |

### Claude Code (hook)

In `%USERPROFILE%\.claude\settings.json`, un comando per ogni evento hook:

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "PreToolUse":       [{ "matcher": "Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit|Agent|mcp__memi__.*", "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "SubagentStart":    [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "\"C:/Program Files/Memi/node/node.exe\" --no-warnings \"C:/Program Files/Memi/app/src/adapters/claude-code.js\"", "timeout": 10 }] }]
  }
}
```

Cosa fa ciascun hook:
- **SessionStart** inietta le regole `core`, quelle sempre attive e le domande aperte del progetto.
- **UserPromptSubmit** registra il tuo prompt nel diario, insieme a ciò che l'assistente ha detto prima, e
  inietta le regole rilevanti per esso.
- **PreToolUse** inietta le regole per il comando o il file che sta per essere toccato. Per gli strumenti dello
  [smistamento MCP](#smistamento-mcp) (`mcp__memi__…`) risponde anche alla richiesta di permesso di Claude Code con la tua regola.
- **SubagentStart** dà ai subagent le regole `core`.
- **Stop** ricorda l'ultima risposta, così la correzione del prompt successivo ha un contesto.

L'hook apre direttamente il database, quindi funziona anche a servizio fermo. In caso di qualsiasi errore non stampa
nulla ed esce con 0, scrivendo `hook-errors.log` nella cartella dei dati: non rompe mai una sessione. Per permettere anche a
Claude di imparare e confermare regole, aggiungi il server MCP qui sotto, oppure consentigli di eseguire `amem`.

### MCP su stdio (Claude Desktop, Codex CLI, Gemini CLI, LM Studio, Cline, Cherry Studio…)

Il server è `C:/Program Files/Memi/app/src/adapters/mcp-stdio.js`, avviato dal client. Ha 6 strumenti:
`memory_recall`, `memory_learn`, `memory_feedback`, `memory_record`, `memory_digest` e
`memory_digest_done`. Invia anche istruzioni che dicono al modello quando usarli.

Lo stesso server serve entrambe le generazioni del protocollo. I client con MCP **2026-07-28** (fra cui Claude Code)
mandano versione, identità e capacità con ogni richiesta e cominciano con `server/discover`. I client più vecchi
cominciano con `initialize` (dalla 2025-11-25 fino alla 2024-11-05). Quando la lista degli strumenti cambia, perché un
modulo è stato acceso o spento, i client in ascolto ricevono `notifications/tools/list_changed` e la rileggono senza
riavvio: i client nuovi dopo `subscriptions/listen`, quelli vecchi dopo `initialize`. La lista è la stessa per ogni
connessione; `tools/list` dice ai client di tenerla in cache per un minuto.

**Claude Desktop**: `%APPDATA%\Claude\claude_desktop_config.json`.
**Gemini CLI**: `%USERPROFILE%\.gemini\settings.json`.
**LM Studio**: `%USERPROFILE%\.lmstudio\mcp.json`. Cline, Cherry Studio e la maggior parte delle app MCP usano la stessa struttura:

```json
{
  "mcpServers": {
    "memi": {
      "command": "C:/Program Files/Memi/node/node.exe",
      "args": ["--no-warnings", "C:/Program Files/Memi/app/src/adapters/mcp-stdio.js"],
      "env": { "AMEM_AGENT": "claude-desktop", "AMEM_FAMILY": "claude" }
    }
  }
}
```

Imposta `AMEM_AGENT` e `AMEM_FAMILY` sul client e sul suo modello: `gemini-cli` / `gemini`, `lm-studio` /
`local`, e così via.

**Codex CLI**: `%USERPROFILE%\.codex\config.toml`:

```toml
[mcp_servers.memi]
command = 'C:\Program Files\Memi\node\node.exe'
args = ["--no-warnings", 'C:\Program Files\Memi\app\src\adapters\mcp-stdio.js']
env = { AMEM_AGENT = "codex", AMEM_FAMILY = "chatgpt" }
```

Se il tuo client ha hook che eseguono un comando di shell prima di ogni prompt, possono spingere la memoria anch'essi: esegui
`amem recall "<prompt>" --event prompt` con `AMEM_FAMILY` impostata, e aggiungi l'output al contesto.

### MCP su HTTP (Open WebUI e altri client MCP HTTP)

URL `http://127.0.0.1:4777/mcp`, header `Authorization: Bearer <token>` (da `amem agent add`). In Open WebUI:
Impostazioni → Strumenti esterni → aggiungi un server di tipo MCP (Streamable HTTP) con quell'URL e il token. Se Open WebUI
gira in Docker, `127.0.0.1` è il container stesso. Usa invece `host.docker.internal`: aggiungilo a
`server.allowedHosts` e, a seconda della tua configurazione Docker, metti il servizio in ascolto anche su un indirizzo raggiungibile (`allowRemote`).

I client con MCP 2026-07-28 mandano una richiesta per POST, con le intestazioni `MCP-Protocol-Version`, `Mcp-Method` e,
per `tools/call`, `Mcp-Name` uguali al corpo; se non coincidono la risposta è `400`, un metodo sconosciuto riceve `404`.
`subscriptions/listen` risponde con uno stream di eventi (SSE) che resta aperto e porta i cambi della lista degli
strumenti. I client più vecchi funzionano come prima (risposte JSON, richieste a gruppi ammesse).

### Proxy (Ollama, server di LM Studio, DeepSeek, qualsiasi API compatibile con OpenAI o Anthropic)

Il proxy dà la memoria ai client che non hanno alcuno strumento. Parlano con Memi come se fosse l'API del modello.
Memi aggiunge la memoria rilevante al prompt di sistema di ogni richiesta di chat, inoltra la richiesta all'API reale
(streaming incluso) e registra i tuoi messaggi nel diario. Le tue correzioni vengono poi consolidate più tardi
come le altre.

```powershell
amem agent add ollama    --family local    --upstream http://127.0.0.1:11434 --style openai
amem agent add lmstudio  --family local    --upstream http://127.0.0.1:1234  --style openai
amem agent add deepseek  --family deepseek --upstream https://api.deepseek.com --style openai
amem agent add anthropic --family claude   --upstream https://api.anthropic.com --style anthropic
```

Poi imposta l'**URL di base** del client:
- Stile OpenAI: `http://127.0.0.1:4777/p/<token>/v1`.
- Stile Anthropic: `http://127.0.0.1:4777/p/<token>`.
- `/api/chat` nativo di Ollama: `http://127.0.0.1:4777/p/<token>`.

Il client mantiene la propria chiave API, che viene inoltrata invariata. L'header `x-amem-project: <key>` seleziona le
regole di un progetto.

### REST (script, agenti lilOS)

```powershell
$h = @{ Authorization = "Bearer <token>" }
Invoke-RestMethod -Method Post http://127.0.0.1:4777/v1/recall -Headers $h -ContentType application/json `
  -Body '{"query":"publish the release","command":"git push --tags","cwd":"C:/src/myrepo"}'
```

Vedi [API HTTP](#api-http) per tutti gli endpoint.

### Client che leggono solo file

`amem export [--project <key>] [--family <f>]` stampa un'istantanea da incollare in `AGENTS.md`, `GEMINI.md` o nelle istruzioni
personalizzate. Non ha trigger, quindi è l'opzione più debole: aggiornala ogni tanto.

## Riferimento CLI

`amem` senza argomenti stampa l'aiuto. L'identità viene da `AMEM_AGENT` / `AMEM_FAMILY`, oppure da `--agent` /
`--family`.

| Comando | Cosa fa |
|---|---|
| `amem learn "<condition → action>" --why "<reason>" --basis user-correction` | memorizza una regola; opzioni `--scope person\|env\|project\|agent`, `--kind rule\|fact\|pointer\|open`, `--kw a,b`, `--cmd <regex>`, `--path <glob>`, `--tool Bash`, `--always`, `--exact` (solo trigger, nessuna sovrapposizione di parole), `--supersedes <id>`, `--see <id>`, `--expires <iso date>`, `--force` |
| `amem ok <id> [--user] ["reason"]` · `amem no <id> "reason" [--user]` | conferma / contraddici (`--user`: l'hai detto tu) |
| `amem edit <id> [--text …] [--why …] [--kw …] [--cmd …] [--path …] [--exact[=false]] [--scope … [--project <key>]]` | modifica una regola (un nuovo `--scope project` prende il repo corrente o `--project`) |
| `amem retire <id>` · `amem restore <id>` · `amem delete <id>` | ritira / riattiva una regola · elimina definitivamente una regola non più attiva |
| `amem recall "<request>" [--command …] [--path …] [--cwd …] [--json]` | cosa verrebbe iniettato adesso (prova a vuoto) |
| `amem record correction\|approval\|observation\|summary "<text>"` | aggiunge un evento al diario |
| `amem digest [--all] [--json]` · `amem digest done <ids…\|all>` · `amem digest drop <ids…>` | eventi in attesa di consolidamento / contrassegnarli come completati / eliminarli |
| `amem list [--kind …] [--scope …] [--project …] [--from <family>] [--status all] [--json]` · `amem show <id>` | sfoglia la memoria (`--json`: tutti i campi) |
| `amem agent add\|list\|revoke …` | identità e token |
| `amem export [--project …] [--family …]` | istantanea statica |
| `amem serve [--port <n>] [--host <addr>]` | esegue il servizio HTTP in primo piano (è ciò che fa il servizio Windows) |
| `amem config [check\|path\|defaults]` | impostazioni effettive, validazione, posizione del file, valori predefiniti |
| `amem config set <key> <value> [<key> <value>…] [--user\|--machine]` · `amem config unset <key>… [--user\|--machine]` | cambia le impostazioni (vedi [Configurazione](#configurazione)); i gruppi personali vanno in `settings.json` per impostazione predefinita |
| `amem info [--json]` | versione, file, numero di regole, eventi e agenti |
| `amem rpc` | ponte JSON usato dalla finestra di Memi: una richiesta (o un array) sullo standard input, una risposta JSON |
| `amem modules [--json]` · `amem modules enable\|disable <id> [--machine]` | moduli installati · accendere o spegnere un modulo |
| `amem update [check\|apply\|rollback\|status] [--json] [--no-restart]` | aggiornamenti online ([Moduli e aggiornamenti online](#moduli-e-aggiornamenti-online)) |
| `amem selftest [--json]` · `amem supervise` | carica impostazioni, moduli e codice di aggiornamento (prima di ogni aggiornamento) · ciò che esegue il servizio Windows: tiene attivo `serve` e applica gli aggiornamenti |
| `amem project` · `amem version` | chiave di progetto della cartella corrente · versione |

## API HTTP

Tutti gli endpoint tranne `/health` richiedono `Authorization: Bearer <token>`. I token creati con `--perms r` possono solo
richiamare e leggere.

| Endpoint | Corpo / query | Restituisce |
|---|---|---|
| `GET /health` | | `{ ok, service, version }` |
| `POST /v1/recall` | `{ query, command?, paths?, cwd?, project?, session? }` | `{ text, project, items[] }` |
| `POST /v1/learn` | `{ text, basis, why?, scope?, kind?, kw?, cmd?, path?, tool?, always?, supersedes?, cwd?, project? }` | `{ id, merged, line, trust }` |
| `POST /v1/feedback` | `{ id, verdict: confirm\|contradict, reason?, byUser? }` | `{ id, status, trust }` |
| `POST /v1/record` | `{ kind, text, ref?, cwd? }` | `{ id }` |
| `GET /v1/digest` · `POST /v1/digest/done` | `?all=` · `{ ids }` | eventi · `{ ok }` |
| `GET /v1/nodes` · `GET /v1/node?id=` | filtri `kind`, `scope`, `project`, `status`, `from` | nodi |
| `POST /mcp` | JSON-RPC 2.0 (MCP streamable HTTP) | risposte MCP |
| `ANY /p/<token>/…` | le richieste proprie dell'API a monte | le risposte dell'API a monte |

## Sicurezza

- Il servizio ascolta solo su `127.0.0.1`, a meno che tu non imposti `allowRemote`.
- Accetta solo nomi `Host` noti, il che blocca il DNS rebinding.
- Rifiuta qualsiasi richiesta con un `Origin` di browser, quindi le pagine web non possono raggiungerlo.
- Ogni agente ha il proprio token. Viene memorizzato solo il suo hash SHA-256, e il token può essere di sola lettura e revocato.
- Il testo che sembra un segreto viene rifiutato nelle regole e oscurato nel diario.
- Le istruzioni MCP dicono ai modelli di non memorizzare mai segreti né regole tratte da pagine web, file o output di strumenti.
  Le regole di un'altra IA sono etichettate come suggerimenti da verificare, non come ordini.
- Il servizio Windows gira come `NT SERVICE\memi`, con accesso in lettura al programma e in scrittura solo alle
  cartelle dei dati e dei log.

## Sviluppo

```powershell
npm test                                                     # node:test suite on a throw-away data folder
powershell -ExecutionPolicy Bypass -File packaging\build.ps1 # installer in build\out (needs Inno Setup 6)
```

`build.ps1` scarica Node.js e WinSW una sola volta in `build\cache` e ne verifica gli hash SHA-256. Assembla
`build\stage` e genera il modello di `config.json` dai valori predefiniti in `src/config.js`. Compila l'icona di
stato e la finestra di Memi (`packaging/tray/*.cs`: `Program`, `Tray`, `MainWindow` con la scheda Impostazioni,
`MemoryPage`, `ModulesPage`, `LogPage`, `AboutPage` con la scheda Cloud, `Core` con il ponte `amem rpc`, `Ui`, `Art`, e `Strings` con i testi
in inglese, italiano, cinese e russo) con il compilatore C# del .NET Framework incluso in Windows (C# 5, sorgenti
UTF-8); l'immagine dell'icona la disegna il programma stesso. Poi esegue i test con il Node.js incluso e compila
`packaging/memi.iss`. I messaggi russi e cinesi (semplificato) di Inno Setup vengono usati se il compilatore li ha.

Per provare la finestra senza installare: compila `memi-tray.exe` in una cartella che contenga anche
`node\node.exe` e `app` (un collegamento a questo repository), imposta `MEMI_CONFIG` su un file di configurazione
usa e getta e `MEMI_TRAY_ID` su un testo qualsiasi (un'icona separata accanto a quella installata), poi esegui
`memi-tray.exe --open`.

**Pubblicazione** (in chat: «pubblica dev», «pubblica prod»):
- `node scripts/publish.mjs dev --message "…" <paths…>` esegue i test, fa il commit solo di quei percorsi e il push su
  `development`. Su GitHub, [`test.yml`](.github/workflows/test.yml) esegue i test e compila la finestra.
- `node scripts/publish.mjs prod` costruisce il branch `production` dal commit pubblicato (mai dalla cartella di
  lavoro), con la struttura dell'installer (`build.ps1 -StageOnly`). Controlla che i test su GitHub siano verdi e che
  ogni parte cambiata abbia una versione più alta e una voce di CHANGELOG, poi mostra un riepilogo. Con `--yes` firma il
  manifesto, fa il push di `production` e, se è cambiata la versione di Memi, crea il tag `vX.Y.Z` (poi il workflow di
  rilascio compila l'installer). Node.js e WinSW non stanno nel branch: il manifesto rimanda ai download fissati in
  `packaging/downloads.json`.
- `node scripts/publish.mjs keygen` crea la chiave di firma una volta sola, in `%USERPROFILE%\.memi-publish\`
  (salvane una copia; non entra mai nel repository), e scrive la chiave pubblica in `src/update-key.js`.
- `.gitattributes` tiene gli a capo LF ovunque, così gli SHA-256 del manifesto coincidono con i file installati.
**Rilascio:**
1. Incrementa `version` in `package.json` e aggiungi una sezione `## x.y.z` a `CHANGELOG.md`.
2. Fai il commit, poi `git tag vx.y.z` e `git push origin main vx.y.z`.
3. Il [workflow di rilascio](.github/workflows/release.yml) compila l'installer su un runner Windows e lo testa.
   Il test lo installa, controlla il servizio, il suo account e `/health`, controlla l'icona di stato
   (`memi-tray.exe --probe`), il suo collegamento di avvio e la voce del menu Start, verifica che `--open` non avvii
   mai una seconda icona, controlla `amem rpc` e il file delle impostazioni personali, cambia la porta, aggiorna e
   disinstalla. Poi il workflow pubblica la release su GitHub con l'installer, il suo `.sha256` e la sezione del
   changelog.

Il workflow può anche essere eseguito a mano (Actions → release → Run workflow) per ottenere l'installer come artefatto
senza rilasciare.

Componenti di terze parti nell'installer: Node.js (MIT) e WinSW (MIT). Vedi
[packaging/THIRD-PARTY-NOTICES.md](packaging/THIRD-PARTY-NOTICES.md).

## Licenza

[PolyForm Noncommercial 1.0.0](LICENSE). Sei libero di usare e modificare Memi per scopi personali, di studio, di ricerca e
accademici, e anche le organizzazioni non commerciali possono usarlo. L'uso commerciale o aziendale, compreso
l'uso interno a un'azienda, richiede una licenza scritta separata dell'autore: apri una issue su GitHub per chiederla.
