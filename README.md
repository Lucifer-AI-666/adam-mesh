# ADAM Civic Mesh

ADAM è un progetto web per orientare l'utente tra servizi e nodi civici, con chat AI, gestione delle conversazioni, classificazione delle richieste ed escalation verso operatori. Il codice del client include dashboard, mappa dei nodi, storico e pannelli amministrativi.

## Struttura
- [client/](client/): interfaccia React e Vite.
- [server/](server/): server Express, API tRPC, integrazioni AI e test.
- [drizzle/](drizzle/): schema e migrazioni del database.
- [shared/](shared/): tipi e componenti condivisi.
- [references/](references/): riferimenti per autenticazione, servizi AI, storage e mappe.
- [todo.md](todo.md): storico e attività del progetto; non sostituisce la verifica del codice corrente.

## Sviluppo locale
Usare Node.js e il package manager pnpm indicato in [package.json](package.json) (10.4.1).

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

Per avviare l'ambiente di sviluppo: `pnpm dev`. Lo script avvia il server e il client; la porta effettiva è riportata nel terminale (il server parte da 3000 per impostazione predefinita).

Configurare esclusivamente un ambiente di sviluppo autorizzato. Il server legge la propria configurazione da [server/_core/env.ts](server/_core/env.ts); l'accesso al database, l'autenticazione e le integrazioni esterne richiedono i relativi valori secondo le funzionalità attivate. Non inserire chiavi, token o credenziali reali nel repository. Le migrazioni sono disponibili tramite `pnpm db:push`: usarle solo su un database di sviluppo dedicato dopo aver verificato la configurazione.

## Verifiche e limiti
Il workflow in [.github/workflows/ci.yml](.github/workflows/ci.yml) e gli script del package definiscono le verifiche di progetto. Le funzionalità che dipendono da servizi esterni o dispositivi audio richiedono verifiche specifiche; la loro presenza nel codice non dimostra l'operatività in produzione.

Prima di contribuire consultare [AGENTS.md](AGENTS.md). Mantenere i cambiamenti in branch separati senza modificare automaticamente la configurazione di produzione.
