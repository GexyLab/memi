# Modulo «Smistamento MCP» (`mcp-gateway`)

Proposta: [mcp-gateway.html](mcp-gateway.html) · Collegato: [tool-routing.md](tool-routing.md) (ne sostituisce la decisione 7) ·
Dipende da: [modules-and-updates.md](modules-and-updates.md) fase 1 per le fasi 1-3 (la fase 0 è nel nucleo)

**Obiettivo:** Memi è l'unico server MCP a cui si collegano le IA; dietro di lui i server MCP veri, avviati al bisogno,
con le chiamate smistate, regole di accesso, ricerca ordinata con la memoria e script che chiamano più strumenti con un
solo risultato.

**Vincoli:** nessuna dipendenza nuova; Memi non accetta mai un server o un comando arrivato da un'IA (solo
`mcp.json` scritto dall'utente o dai comandi `amem mcp`); nessun segreto nei file di Memi (solo `${env:NOME}`); i server
stdio girano con l'utente, nel processo MCP avviato dal client; nessun token del client inoltrato a un server; un server
o un modulo rotto non ferma mai Memi; README in inglese e italiano; codice e documenti nel repo in inglese.

**Fatto quando:** i test passano (protocollo vecchio e nuovo, smistamento, avvio al bisogno, approvazione delle
descrizioni, regole di accesso, ricerca, script con i limiti); prova reale: un server aggiunto a sessione in corso compare
in Claude Code senza riavvio; uno script su più strumenti restituisce solo il risultato; un client MCP non Claude usa gli
strumenti fissi.

**Fuori scope:** ricette, credenziali cifrate (DPAPI), OAuth verso i server, client senza MCP via proxy delle API (ognuno
con una sua proposta); Figma e connettori claude.ai (restano diretti).

## Fasi
- [x] 0. Nucleo: server MCP di Memi compatibile con la specifica 2026-07-28 e con la 2025-11-25
  - [x] 0a. Leggere il testo ufficiale 2026-07-28 (versioni, `_meta`, `server/discover`, `subscriptions/listen`, strumenti) e verificare la regola «gli strumenti non cambiano per connessione»
  - [x] 0b. `src/mcp.js`: richieste senza handshake, `server/discover`, risposta corretta per ciascuna versione; stdio e HTTP
  - [x] 0c. `subscriptions/listen` e `notifications/tools/list_changed` (stdio; HTTP con stream), pronti per il catalogo
  - [x] 0d. Test con client vecchio e nuovo; prova con Claude Code; CHANGELOG e README EN/IT
- [x] 1. Catalogo, import, smistamento con strumenti veri, avvio al bisogno, approvazione delle descrizioni, regole di accesso → `mcp-gateway` 0.1.0
- [x] 2. Strumenti fissi (`tools_search`, `tools_call`) e ricerca con la memoria, scelta per agente, server HTTP per i client HTTP, eventi nel diario → 0.2.0
- [x] 3. `tools_run` (script in un processo Node con `--permission`, 60 s, 20.000 caratteri) → 0.3.0

## Decisioni (2026-11-29, accettati tutti i consigli)
1. Passano da Memi solo i server scelti dall'utente (`amem mcp add`, `amem mcp import` con scelta).
2. Per agente: Claude Code strumenti veri + `tools_run`; altre IA strumenti fissi; modificabile.
3. Server dietro Memi nel processo MCP stdio del client, con l'utente; il servizio smista solo verso server HTTP per i client HTTP.
4. Credenziali: solo `${env:NOME}` nella prima versione; DPAPI e OAuth più avanti.
5. Server nuovo: «chiedi» per tutto; l'utente consente gli strumenti; agenti in sola lettura: «nega» agli strumenti che scrivono.
6. Script: processo Node separato con i permessi di Node, 60 s, risultato massimo 20.000 caratteri, ogni chiamata con le regole di accesso; QuickJS-WASM come miglioramento futuro.
7. Ricette (script salvati come strumenti `recipe__<nome>`): più avanti.
8. Client senza MCP tramite il proxy delle API: più avanti, dopo gli script.
9. Due moduli (`mcp-gateway`, `tool-routing`), tenuti insieme dal diario.
10. Fase 0 nel nucleo; poi dopo Memi 0.5.0 e `request-shaping`, prima di `tool-routing`.
11. Id `mcp-gateway`, nome «Smistamento MCP» / «MCP gateway».

## Note tecniche (da verificare durante il lavoro)
- La specifica 2026-07-28 non ha handshake né sessione: ogni richiesta porta `_meta` (versione, clientInfo, capacità).
  Un server deve comunque rispondere ai client 2025-11-25 (`initialize`).
- `notifications/tools/list_changed` va solo ai client che hanno aperto `subscriptions/listen` con
  `toolsListChanged: true`, dopo `notifications/subscriptions/acknowledged`; su stdio il client lo riapre dopo una
  riconnessione.
- Nomi degli strumenti: 1-128 caratteri `[A-Za-z0-9_.-]`; i proxy devono distinguerli con un prefisso del server.
- Le indicazioni degli strumenti (`readOnlyHint`, `destructiveHint`) di un server non fidato non sono affidabili.
- Problemi ricorrenti nei gateway esistenti: comandi presi da configurazioni ricevute, SSRF verso indirizzi interni, API
  di gestione senza controlli, sessioni rubabili, descrizioni cambiate dopo l'approvazione.
- Permessi di Node: stabili da 22.13; niente rete con `--permission` senza `--allow-net`; non sono un confine contro
  codice ostile (symlink, descrittori già aperti, `process._debugProcess`).
- Claude Code: Code Mode sperimentale (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`), solo terminale interattivo; il
  `PreToolUse` di Memi vede `mcp__memi__tools_call` e gli script e può rispondere `ask`.

## Note
- 2026-11-29 23:02: 0a fatto. Il testo ufficiale 2026-07-28 conferma, in tools: «MUST NOT vary per-connection or as a
  side effect of other requests on the connection. The set MAY vary by the authorization presented on the request».
  Quindi la scelta per agente con token (decisione 2) è ammessa. 0b-0d rimandati: un'altra sessione stava modificando
  `src/mcp.js`, `src/server.js` e `src/adapters/mcp-stdio.js` (fase 1a dei moduli, `moduleTools`). Ripartire da lì quando
  quella sessione ha finito, sopra le sue modifiche.
- Riferimento 2026-07-28 per 0b-0c: `_meta` della richiesta con `io.modelcontextprotocol/protocolVersion` e
  `…/clientCapabilities` obbligatori (manca uno dei due → -32602, HTTP 400), `…/clientInfo` consigliato; ogni risultato ha
  `resultType: "complete"` e `_meta["io.modelcontextprotocol/serverInfo"]`; versione non supportata → -32022 con
  `data.supported`; `server/discover` → `{resultType, supportedVersions, capabilities, instructions, _meta}`; un client
  stdio prova prima `server/discover` e ripiega su `initialize` per qualsiasi altro errore; `initialize` = semantica
  vecchia per quel processo (stdio) o sessione (HTTP). HTTP nuovo: una richiesta per POST, intestazioni
  `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` (per `tools/call`) uguali al corpo, altrimenti -32020 e 400; metodo
  sconosciuto → 404; GET/DELETE → 405; nessuna sessione. `subscriptions/listen` con `notifications.toolsListChanged`:
  prima `notifications/subscriptions/acknowledged`, poi le notifiche con `_meta["io.modelcontextprotocol/subscriptionId"]`
  = id della richiesta; su HTTP la risposta è uno stream SSE; su stdio si chiude con `notifications/cancelled`.
- 2026-11-30: fase 0 fatta (`src/mcp.js`, `src/adapters/mcp-stdio.js`, `src/server.js`, 2 test nuovi, 22 su 22).
  Prova reale con Claude Code 2.1.296 (`claude -p`, stdio e HTTP): usa già la 2026-07-28 (`protocolEra: modern`); fa
  `server/discover`, apre `subscriptions/listen` con `toolsListChanged`, poi `tools/list` e `tools/call`.
  **Claude Code scarta un `tools/list` senza `ttlMs` (numero) e `cacheScope` (`public`|`private`)**, anche se la
  specifica non li segna come obbligatori: ora ci sono (60 s, `private`). Il gateway deve metterli anche nelle liste
  che costruisce. Non osservato: una notifica di cambio lista ricevuta da una sessione interattiva di Claude Code
  (provata solo con i test: stdio vecchio e nuovo, stream HTTP); da guardare nella fase 1 con il catalogo.
- Un giro di test è fallito una volta (3 test HTTP) e poi è passato due volte: probabilmente test lanciati in
  contemporanea dall'altra sessione sulle stesse porte 479xx.
- 2026-12-04: fase 0 pubblicata su development (30a2bcf, da memi-61 su richiesta dell'utente: nessuna sessione di
  pubblicazione centralizzata attiva). Fase 1 fatta: `modules/mcp-gateway/` (index.js, client.js, sources.js, README
  EN/IT, CHANGELOG), `test/gateway.test.js` (3 test; 25 su 25 in tutto), server di prova
  `test/fixtures/mcp-servers/echo.mjs`. Nel nucleo: `mcpTools(api)` come funzione, contesto della chiamata per gli
  strumenti dei moduli (client, capacità, era, risposte), risultati `raw` e `inputRequired` (MRTR 2026-07-28),
  `toolPermission` dei moduli usato dall'hook `PreToolUse` di Claude Code, `--` e `--env`/`--header` ripetibili nella CLI.
  Prova reale: Claude Code (`claude -p`) chiama `mcp__memi__echo__echo` attraverso Memi.
- Prima di «pubblica prod»: Memi va alzato (0.6.0: API dei moduli nuova) e `modules/mcp-gateway/module.json` deve
  chiedere `"memi": ">=0.6.0"`; ora dice `>=0.5.0` perché il repo è ancora 0.5.0.
- Il matcher `PreToolUse` nei `~/.claude/settings.json` dell'utente non include ancora `mcp__memi__.*` (README
  aggiornato, impostazioni dell'utente non toccate); senza, Claude Code mostra comunque la sua richiesta di permesso
  per gli strumenti MCP non consentiti, ma `allow`/`deny` di Memi non la saltano. 2026-12-04: aggiunto su richiesta
  dell'utente; la risposta dell'hook arriva con la versione installata che contiene `permissionFor` (dopo prod).
- Per la fase 2: le richieste di permesso «ask» via elicitation funzionano solo su stdio (la `requestState` è firmata
  con una chiave del processo); il servizio HTTP ne avrà bisogno di una sua. I client vecchi (`initialize`) con
  elicitation non vengono ancora interrogati (servirebbe una richiesta dal server al client): oggi rifiuto con il comando.
- 2026-12-04: fase 2 fatta (`mcp-gateway` 0.2.0). Nel nucleo: `mcpTools(api, who)` e notifiche di cambio lista per
  identità di chi ascolta. Scelta per agente con l'impostazione `realToolsFor` (famiglie o id, predefinito `claude`),
  non per client (la specifica vieta liste diverse per connessione, ammette liste diverse per autorizzazione). La
  «ricerca con la memoria» per ora usa parole e uso dal diario (eventi `tool`, 60 giorni); le regole con `--use`
  arriveranno con `tool-routing`. Nel servizio le `${env:NOME}` sono quelle dell'account del servizio.
- 2026-12-04: fase 3 fatta (`mcp-gateway` 0.3.0, `runner.js`). **Il modello dei permessi di Node (24.22 e 22.15) non
  blocca la rete**: `fetch` e `net` restano aperti con `--permission`. Il runner la chiude da sé: `fetch`/`WebSocket`
  tolti e bloccati, moduli interni solo da un elenco ammesso con `module.registerHooks` (copre anche `import()` dentro
  `Function`), `process.getBuiltinModule` filtrato, `process.binding`/`dlopen`/`kill`/`_debugProcess` bloccati; provato
  con una serie di tentativi su entrambe le versioni. Resta un confine di processo, non una sandbox contro falle di
  Node. Gli strumenti «ask» dentro uno script: solo per Claude Code (l'hook risponde sempre «ask» a `tools_run`, che
  mostra il codice). Prova reale: Claude Code (`claude -p`) esegue uno script con tre chiamate. 27 test su 27.
- Fasi 0-3 fatte. Restano fuori (proposte a parte): ricette, credenziali cifrate (DPAPI), OAuth, client senza MCP
  via proxy delle API, QuickJS-WASM come isolamento più forte.
