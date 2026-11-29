# Chrome Web Store — testi e risposte per la dashboard

Materiale pronto da copiare nella [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
Le parti tra `[ ]` vanno completate da te.

## 1. Scheda del prodotto

**Nome** (max 75 caratteri) — vedi la nota sul marchio in fondo.
Nome scelto: `YM Classifier` (non inizia con «YouTube», così si evita il problema del marchio)

**Riepilogo** (max 132 caratteri, coincide con `description` del manifest):
> Rileva i brani in riproduzione su YouTube Music e li classifica automaticamente nelle playlist.

**Descrizione dettagliata:**
> Classifica i brani che ascolti su YouTube Music per lingua e mood e aggiungili automaticamente alle playlist giuste del tuo account.
>
> Come funziona
> • Mentre ascolti music.youtube.com, per ogni brano nuovo compare un piccolo pannello che non interrompe la riproduzione.
> • Scegli la lingua e uno o più mood (personalizzabili).
> • L'estensione crea, se mancano, le playlist corrispondenti (private) e vi aggiunge il brano, evitando i duplicati.
> • Se sei offline o la quota API è esaurita, le operazioni restano in coda e vengono ritentate automaticamente.
>
> Privacy
> • Nessun server dello sviluppatore: i dati restano nel tuo browser o vanno direttamente a Google.
> • Nessuna analisi, pubblicità o vendita di dati.
> • Puoi eliminare tutti i dati con un clic e revocare l'accesso dal tuo account Google.
>
> Requisiti
> • Un progetto Google Cloud gratuito con YouTube Data API v3 abilitata e un Client ID OAuth (guida passo passo nella pagina Configurazione e nella documentazione).
>
> Questa estensione utilizza i servizi API di YouTube ed è un progetto indipendente, non affiliato né approvato da YouTube o Google.

**Categoria:** Funzionalità e interfaccia utente (oppure Intrattenimento)
**Lingua:** Italiano

**Immagini richieste**
- Icona 128×128: `icons/icon128.png`
- Screenshot 1280×800 (PNG a 24 bit) in `store-assets/`: `screenshot-1-configurazione.png` e `screenshot-2-questionario.png`. Dal browser sono stati ritagliati schede e barra dei preferiti. Restano visibili il nome del canale collegato e la copertina del brano: se non vuoi mostrarli, rifai lo screenshot con un account di prova.
- Riquadro promozionale piccolo 440×280: `store-assets/tile-promozionale-440x280.png` (facoltativo).
- Riquadro promozionale grande (marquee) 1400×560: `store-assets/riquadro-promozionale-grande-1400x560.png` (facoltativo, ma serve per essere messi in evidenza nello Store).

## 2. Scheda «Privacy»

**Scopo unico:**
> Classificare per lingua e mood i brani ascoltati su YouTube Music e aggiungerli alle playlist corrispondenti dell'account YouTube dell'utente.

**Giustificazione dei permessi:**

| Permesso | Giustificazione |
|---|---|
| `storage` | Salvare localmente le classificazioni dei brani, la configurazione delle categorie/playlist, la coda delle operazioni da ritentare e il token di sessione. |
| `identity` | Eseguire l'accesso OAuth 2.0 a Google (chrome.identity.launchWebAuthFlow) per ottenere l'autorizzazione a gestire le playlist YouTube dell'utente. |
| `alarms` | Pianificare i nuovi tentativi delle operazioni non riuscite (rete assente, quota API esaurita) anche quando il service worker è sospeso. |
| Host `https://www.googleapis.com/*` | Chiamare YouTube Data API v3 per leggere/creare playlist e aggiungere i brani classificati. |
| Content script su `https://music.youtube.com/*` | Rilevare il brano in riproduzione (ID, titolo, artista) e mostrare il questionario di classificazione. Non viene letto nient'altro della pagina. |

**Codice remoto:** No, non utilizzo codice remoto.

**Dati raccolti** (seleziona nel modulo):
- [x] **Informazioni di autenticazione** — token di accesso OAuth Google (solo in memoria di sessione).
- [x] **Attività dell'utente / Cronologia web** — ID, titolo e artista dei brani riprodotti su music.youtube.com (registro locale e classificazioni).
- [x] **Informazioni personali di identificazione** — solo nome/ID del canale YouTube collegato, mostrati all'utente.
- [ ] Tutte le altre categorie: no.

**Certificazioni** (tutte da spuntare — sono vere per questa estensione):
- [x] Non vendo né trasferisco i dati degli utenti a terze parti, al di fuori dei casi d'uso approvati.
- [x] Non uso né trasferisco i dati degli utenti per scopi non correlati allo scopo unico dell'elemento.
- [x] Non uso né trasferisco i dati degli utenti per determinare l'affidabilità creditizia o a fini di prestito.

**URL informativa privacy:** `https://danielartz.github.io/ym-classifier/privacy.html`
(attenzione: non usare l'indirizzo `github.com/.../blob/main/privacy.html`, che è la vista del codice e non la pagina pubblicata)

Il file `privacy.html` è già incluso nell'estensione, ma lo Store vuole un **indirizzo web pubblico** (https://...) che chiunque possa aprire anche senza avere installato l'estensione. Modi gratuiti per ottenerlo:

- **GitHub Pages dal repository del codice** (consigliato): carica l'intera cartella del progetto in un repository pubblico, poi *Settings → Pages* → *Source: Deploy from a branch*, branch `main`, cartella `/ (root)` → *Save*. Dopo 1-2 minuti l'informativa è su `https://<tuo-utente>.github.io/<nome-repository>/privacy.html`. **Non rinominare** `privacy.html`: l'estensione lo apre con questo nome.
- **Il tuo sito personale**, se è già online: carica `privacy.html` nella cartella del sito e usa il suo indirizzo.
- **Google Sites**: crea una pagina e incolla il testo dell'informativa (meno comodo da aggiornare).

Apri il link da una finestra in incognito per verificare che sia raggiungibile, poi incollalo nella scheda «Privacy» della dashboard. L'email di contatto (daniel.artz@proton.me) è già inserita nella sezione 7.

## 3. Note per il revisore

**Dove inserirle:** nella dashboard, apri l'elemento e nel menu a sinistra scegli **Istruzioni per il revisore** (*Test instructions*), accanto a Pacchetto, Scheda dello Store, Privacy e Distribuzione. Se la scheda non c'è, incolla il testo nel campo note mostrato al momento dell'invio per la revisione.

**Consiglio:** per semplificare la revisione puoi dare al revisore il **tuo Client ID** (non è un dato segreto): prima aggiungi su Google Cloud il redirect URI con l'ID dello Store (sezione 5) e metti l'app OAuth nello stato *In produzione*, così il revisore può accedere con il proprio account Google (vedrà l'avviso «app non verificata», normale per uso personale). In quel caso sostituisci i passi 1-3 del testo qui sotto con: *"Open Options, paste this Client ID: `<tuo client id>`, click 'Collega account Google', choose Advanced → Go to YM Classifier."*

Testo da incollare (in inglese, la lingua dei revisori):

> The core feature (adding tracks to YouTube playlists) requires the user's own Google OAuth Client ID, because the extension ships no credentials.
> To test:
> Note: the extension's interface is in Italian.
> 1. Install the extension, open its Options page and copy the "Authorized redirect URI" (https://<id>.chromiumapp.org/).
> 2. In Google Cloud Console: create a project, enable "YouTube Data API v3", configure the OAuth consent screen (External, add your test account as test user), create an OAuth client of type "Web application" with that redirect URI.
> 3. Paste the Client ID in Options → "Collega account Google" and authorize.
> 4. Open https://music.youtube.com, play any song: a panel appears bottom-right. Click "Sì", pick a language and moods, click "Conferma e salva". A private playlist named after the language is created and the song is added.
> Without a Client ID, the classification in step 4 still works and is stored locally; the playlist operations stay in the queue shown in Options.

## 4. Prima di inviare — checklist

- [x] Nome deciso: «YM Classifier» (aggiornato in manifest, interfaccia, informativa e documentazione).
- [x] Inserire l'email di contatto in `privacy.html`.
- [x] Informativa pubblicata con GitHub Pages (`https://danielartz.github.io/ym-classifier/privacy.html`); resta da inserire l'URL nella scheda Privacy.
- [x] Screenshot e tile promozionale creati in `store-assets/`.
- [ ] Eseguire `powershell -ExecutionPolicy Bypass -File .\build-zip.ps1` e caricare `dist/ym-classifier-v<versione>.zip`.
- [ ] Testare una volta lo ZIP installandolo come estensione non pacchettizzata (scompattato) con un account reale.
- [ ] Dopo il primo caricamento dello ZIP: aggiungere al Client OAuth il redirect URI con l'ID dello Store (sezione 5).

## 5. Redirect URI con l'ID dello Store

L'ID dell'estensione pubblicata è diverso da quello della versione caricata in modalità sviluppatore, quindi Google rifiuterebbe l'accesso (errore `redirect_uri_mismatch`) finché non aggiungi il nuovo indirizzo. L'ID viene assegnato **appena carichi lo ZIP** nella dashboard, anche prima dell'approvazione:

1. Nella dashboard apri l'elemento: l'**ID elemento** (32 lettere minuscole) è indicato in alto e nella scheda Pacchetto.
2. Il redirect URI è `https://<ID-elemento>.chromiumapp.org/` (con la barra finale). Dopo l'installazione dallo Store lo trovi anche già pronto in Configurazione → «Copia URI».
3. Google Cloud Console → ☰ → **Google Auth Platform** → **Client** → clicca sul tuo client *Applicazione Web*.
4. In **URI di reindirizzamento autorizzati** → **Aggiungi URI** → incolla l'indirizzo → **Salva**. Lascia anche quello della versione di sviluppo, se ti serve ancora.
5. La modifica può richiedere qualche minuto; poi, nell'estensione installata dallo Store, premi **Collega account Google**.

Ogni utente che installerà l'estensione farà la stessa procedura con il proprio Client ID (guida nella sezione 5 della documentazione).

## Nota sul marchio «YouTube»

Le norme del Chrome Web Store vietano nomi o icone che possano far pensare a un prodotto ufficiale di un'altra azienda, e le linee guida di branding delle API YouTube chiedono di non usare «YouTube» come primo termine del nome di un'app. Per questo il nome è `YM Classifier`. Nella descrizione resta la frase che chiarisce che l'estensione è un progetto indipendente non affiliato a YouTube o Google; non usare loghi né colori di YouTube (l'icona non li usa).

## 6. Schermata di consenso OAuth (Google Cloud)

Nel progetto Google Cloud: ☰ → **Google Auth Platform** → **Branding**.

| Campo | Cosa inserire |
|---|---|
| Nome app | `YM Classifier` (è il nome che vedono utenti e revisore quando autorizzano) |
| Email di assistenza utenti | Deve essere l'email dell'account Google con cui sei collegato alla console oppure un **Google Group** che gestisci; un indirizzo esterno (es. Proton) non è accettato. L'email è visibile agli utenti nella schermata di consenso. Per non mostrare la Gmail personale, crea un Google Group (groups.google.com) con un indirizzo dedicato e impostalo come email di assistenza. |
| Pagina iniziale dell'app | `https://danielartz.github.io/ym-classifier/` (pagina `index.html` del repository) |
| Link all'informativa sulla privacy | `https://danielartz.github.io/ym-classifier/privacy.html` |
| Email di contatto dello sviluppatore | Può essere diversa: `daniel.artz@proton.me` |

Se la console chiede di verificare il dominio `github.io` o di aggiungerlo ai domini autorizzati e non ci riesci, lascia vuoti i campi della pagina iniziale e dell'informativa: non sono obbligatori finché l'app resta in produzione non verificata (limite di 100 utenti, avviso «app non verificata»).

L'email di contatto della **scheda dello Store** (Account sviluppatore → email di contatto) è un'altra cosa: può essere `daniel.artz@proton.me`, ma va verificata con il link che ricevi per email.
