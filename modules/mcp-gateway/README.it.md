# Smistamento MCP (`mcp-gateway`)

[English](README.md)

Il server MCP di Memi offre anche gli strumenti dei server MCP che metti dietro di lui. Ogni IA collegata a Memi
(Claude Code, Codex CLI, Gemini CLI, LM Studio, Cline, Cherry Studio…) vede gli stessi server, configurati una volta
sola. I server partono solo quando uno dei loro strumenti viene chiamato, e decidono le tue regole di accesso.

## Come funziona

- **Catalogo**: `<dataDir>/mcp.json` (`~/.memi/mcp.json`), nel formato `mcpServers` di Claude Code. Lo scrivi solo tu,
  a mano o con `amem mcp`. Memi non aggiunge mai un server o un comando che arriva da un'IA.
- **Nomi**: ogni strumento è offerto come `<server>__<strumento>`, per esempio `github__create_issue`. In Claude Code
  diventa `mcp__memi__github__create_issue`. I caratteri che Claude non accetta diventano `_`, e i nomi troppo lunghi
  ricevono un breve hash.
- **Avvio al bisogno**: le liste degli strumenti sono salvate nel database di Memi, quindi la lista è nota senza
  avviare niente. Un server stdio parte alla prima chiamata a uno dei suoi strumenti. Si ferma dopo `idleMinutes`
  (predefinito 10) senza chiamate.
- **Dove girano i server**: i server stdio girano nel processo MCP stdio che ogni client avvia, con il tuo utente,
  così vedono i tuoi file e le tue variabili d'ambiente. Il servizio di Windows condiviso non li avvia mai. Il suo
  endpoint HTTP (Open WebUI, agenti lilOS) offre solo i server HTTP. Il servizio gira con un suo account, quindi le
  `${env:NOME}` di quei server devono essere variabili di sistema.
- **Due modi di vedere gli strumenti**: gli agenti indicati in `realToolsFor` (predefinito: la famiglia `claude`)
  ricevono ogni strumento così com'è. Ogni altro agente riceve invece due strumenti fissi, così un modello con poco
  contesto non si porta dietro decine di schemi:
  - `tools_search {query, limit}` restituisce gli strumenti più adatti con i loro schemi. Li ordina per parole e per
    quante volte ogni strumento è stato usato negli ultimi 60 giorni.
  - `tools_call {name, arguments}` chiama uno strumento con le stesse regole dello strumento stesso.
- **Diario**: ogni chiamata è un evento `tool` nel diario di Memi, con l'agente che l'ha fatta. Resta 60 giorni, come
  il diario. La ricerca lo usa, e possono usarlo anche altri moduli.
- **Strumenti cambiati nascosti**: se un server cambia descrizione, schema o annotazioni di uno strumento dopo che
  l'hai approvato, lo strumento sparisce finché non lo approvi di nuovo (`amem mcp approve`). Così un server non può
  cambiare di nascosto quello che uno strumento dice di fare. Anche gli strumenti nuovi che compaiono dopo aspettano
  l'approvazione.
- **Cambi della lista**: quando gli strumenti offerti cambiano (una regola, un'approvazione, un server che avvisa che
  la sua lista è cambiata), i client in ascolto ricevono `notifications/tools/list_changed` e rileggono la lista senza
  riavvio.

## Script (`tools_run`)

`tools_run` esegue un breve JavaScript che chiama più strumenti come funzioni. Torna indietro solo quello che lo script
restituisce, quindi i risultati intermedi grandi, come un lungo elenco ridotto a tre righe, non entrano mai nel contesto
del modello. È l'approccio che Anthropic descrive in «Code execution with MCP». Funziona con ogni client, anche con
Claude Code fuori dalla sua Code Mode sperimentale.

```js
const issues = await tools.github.search_issues({ q: 'repo:gexylab/lilos is:open label:bug' });
const old = issues.items.filter((i) => Date.parse(i.updated_at) < Date.now() - 30 * 864e5);
for (const i of old) await tools.github.add_labels({ issue: i.number, labels: ['stale'] });
return old.map((i) => `#${i.number} ${i.title}`);
```

- `await tools.<server>.<strumento>(args)`, oppure `tools.call('<server>__<strumento>', args)`, restituisce il
  risultato strutturato, altrimenti il testo letto come JSON, altrimenti il testo. Se lo strumento fallisce, lancia un
  errore. Tornano indietro anche le righe di `console.log`.
- Ogni chiamata passa dalle tue regole. Gli strumenti `ask` non si possono chiamare da uno script, tranne che da
  Claude Code: l'hook di Memi fa sempre mostrare a Claude Code lo script prima di eseguirlo.
- Limiti: `scriptTimeoutSeconds` (predefinito 60), 200 chiamate, 256 MB, 20.000 caratteri di risultato.
- **Isolamento**: ogni script gira in un suo processo Node, avviato con il modello dei permessi di Node: niente file,
  niente processi figli, niente worker. L'ambiente è vuoto. Il modello dei permessi di Node non copre la rete, quindi
  il runner la chiude prima che lo script parta: `fetch` e `WebSocket` vengono tolti, e i moduli interni arrivano
  solo da un breve elenco ammesso (anche tramite `import()`). `process.binding`, `dlopen`, `kill` e
  `_debugProcess` sono bloccati. Protegge da errori e da script scritti sotto prompt injection. Non è una barriera
  contro chi sfrutta una falla di Node stesso: il processo gira con il tuo utente.

## Regole di accesso

Ogni server ha una regola per tutti gli strumenti (`*`) e, se vuoi, una per strumento: `allow`, `ask` o `deny`. Un
server nuovo parte con `ask` per tutto.

- `allow`: la chiamata parte.
- `deny`: lo strumento non viene proprio offerto.
- `ask`: la chiamata parte solo dopo un sì:
  - **Claude Code**: la sua richiesta di permesso. Aggiungi `mcp__memi__.*` al matcher `PreToolUse` dell'hook di Memi
    e l'hook risponde a quella richiesta con la tua regola: consenti, chiedi o nega.
  - **Client con MCP 2026-07-28 che offrono l'elicitation**: Memi chiede prima al client di mostrare una domanda sì/no.
  - **Altri client**: la chiamata viene rifiutata, con il comando che la consente.
- Gli agenti in sola lettura (`amem agent add … --perms r`) ricevono solo gli strumenti che il server indica come di
  sola lettura.

## Segreti

Il catalogo non contiene segreti. I valori di `env` e `headers` usano riferimenti letti all'avvio del server:
`${env:NOME}`, `${NOME}` o `${NOME:-predefinito}`. Un token, una password o una chiave scritti in chiaro vengono
rifiutati, sia in `amem mcp add` sia negli import. Le variabili di Memi (`AMEM_*`, `MEMI_*`) non passano mai ai server.

## Comandi

```powershell
amem mcp                                   # server, strumenti offerti, strumenti cambiati, regola predefinita, ultimo errore
amem mcp add github --env GITHUB_TOKEN='${env:GITHUB_TOKEN}' -- npx -y @modelcontextprotocol/server-github
amem mcp add search --url https://search.example/mcp --header 'Authorization: Bearer ${env:SEARCH_KEY}'
amem mcp import                            # cosa hanno i tuoi client: Claude Code, .mcp.json, Claude Desktop, Codex, Gemini CLI, LM Studio
amem mcp import github openback-admin      # importa quelli (strumenti letti una volta e approvati)
amem mcp tools github                      # ogni strumento: regola, offerto / cambiato / nuovo, nome con cui è offerto
amem mcp allow github                      # tutti gli strumenti di github
amem mcp allow github create_issue         # uno strumento
amem mcp deny github delete_repo
amem mcp approve github [strumento]        # dopo un cambio
amem mcp refresh github | --all            # rilegge gli strumenti (approva quello che vedi)
amem mcp remove github
```

L'import legge i file dei tuoi client e non li modifica mai. Dopo, togli un server da un client se deve passare solo da
Memi. I connettori claude.ai, i server dei plugin e quelli che chiedono un accesso (OAuth, come Figma) restano diretti.

## Impostazioni

| Impostazione | Predefinito | Significato |
|---|---|---|
| `modules.mcp-gateway.idleMinutes` | `10` | Minuti senza chiamate prima di fermare un server (1-240) |
| `modules.mcp-gateway.callTimeoutSeconds` | `60` | Secondi di attesa per l'avvio o la risposta di un server (5-600) |
| `modules.mcp-gateway.scriptTimeoutSeconds` | `60` | Secondi che uno script di `tools_run` può durare (5-600) |
| `modules.mcp-gateway.realToolsFor` | `claude` | Famiglie o id di agente (separati da virgole, `*` per tutti) che vedono gli strumenti così come sono; gli altri ricevono `tools_search` e `tools_call` |

## Non ancora

Accesso OAuth, credenziali cifrate, ricette (script salvati come strumenti), il proxy delle API per i client senza
MCP. Piano: `design/mcp-gateway.md`.
