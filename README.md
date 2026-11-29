# YM Classifier

Estensione Chrome (Manifest V3) che rileva i brani in riproduzione su `music.youtube.com`, ti chiede lingua e mood e li aggiunge automaticamente alle playlist corrispondenti del tuo account YouTube.

- Documentazione completa: [Documentazione Tecnica YM Classifier.pdf](Documentazione%20Tecnica%20YM%20Classifier.pdf) (sorgente: [docs/documentazione-tecnica.html](docs/documentazione-tecnica.html))
- Informativa privacy: [privacy.html](privacy.html) — online su GitHub Pages: `https://<utente>.github.io/<repository>/privacy.html`
- Materiale per il Chrome Web Store: [STORE_LISTING.md](STORE_LISTING.md) (immagini in [store-assets/](store-assets/))
- Pagina iniziale: https://danielartz.github.io/ym-classifier/ — informativa: https://danielartz.github.io/ym-classifier/privacy.html

## Installazione rapida (sviluppo)

1. `chrome://extensions` → attiva **Modalità sviluppatore** → **Carica estensione non pacchettizzata** → seleziona questa cartella.
2. Apri la pagina **Configurazione** dell'estensione, copia l'URI di reindirizzamento e crea un Client OAuth di tipo *Applicazione Web* su Google Cloud con YouTube Data API v3 abilitata (guida passo passo nella sezione 5 della documentazione).
3. Incolla il Client ID e premi **Collega account Google**.

## Pacchetto per il Chrome Web Store

```powershell
powershell -ExecutionPolicy Bypass -File .\build-zip.ps1
```

Crea `dist/ym-classifier-v<versione>.zip` con i soli file dell'estensione.

## Pubblicazione del codice su GitHub e GitHub Pages

Il repository contiene il codice dell'estensione e la documentazione; `dist/` (gli ZIP generati) è escluso tramite `.gitignore`.
Con GitHub Pages attivo sulla cartella principale del branch `main`, l'informativa privacy è raggiungibile a
`https://<utente>.github.io/<repository>/privacy.html` senza rinominare nulla (il file deve restare `privacy.html`,
perché la pagina Configurazione dell'estensione lo apre con quel nome). La home di GitHub Pages mostra questo README.

### Aggiornare il repository con git

La cartella è un repository git sul branch `main`; i commit sono firmati con l'email pubblica del progetto
(configurata solo per questo repository con `git config user.email`). Dopo ogni modifica:

```powershell
git add -A
git commit -m "Descrizione della modifica"
git push
```

GitHub Pages si aggiorna da solo dopo ogni push (1-2 minuti). Se cambi il codice dell'estensione, ricordati di
incrementare `version` in `manifest.json`, rigenerare lo ZIP e caricarlo sullo Store: il push su GitHub non aggiorna l'estensione pubblicata.

## Limitazioni note

- Servono un progetto Google Cloud e un Client ID OAuth personali (l'estensione non include credenziali).
- Quota gratuita YouTube Data API: 10.000 unità/giorno (circa 190 inserimenti in playlist al giorno: ogni inserimento costa 50 unità + 1 per il controllo duplicati, ogni nuova playlist 50; un brano con lingua e due mood richiede 3 inserimenti).
- I brani caricati dall'utente su YouTube Music o non indicizzati dall'API non possono essere aggiunti alle playlist (restano in coda come «non ritentabili»).
- Il token di accesso vive solo nella sessione del browser: dopo un riavvio viene rinnovato in silenzio se la sessione Google è attiva, altrimenti va premuto **Ricollega**.
- I selettori DOM di YouTube Music possono cambiare: vedi sezione 7.1 della documentazione.

## Aggiornamenti previsti

- **Esporta / importa i dati (JSON)** — da fare in una versione successiva alla 1.0.0 (es. 1.0.1), dopo l'esito della revisione dello Store. Due pulsanti nella pagina Configurazione per scaricare e ricaricare classificazioni, categorie e mappatura playlist, così i dati non si perdono cambiando copia o reinstallando l'estensione. Non richiede nuovi permessi. Alternative valutate e scartate per ora: `chrome.storage.sync` (limite di circa 100 KB) e Google Drive `appdata` (nuovo permesso, informativa e revisione da rifare).

## Manutenzione della documentazione

Dopo ogni modifica al codice aggiorna `docs/documentazione-tecnica.html` e rigenera il PDF:

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --headless=new --no-pdf-header-footer --print-to-pdf="Documentazione Tecnica YM Classifier.pdf" "docs\documentazione-tecnica.html"
```
