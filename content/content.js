/**
 * Entry point del Content Script su music.youtube.com (Fase 5).
 * Coordina:
 * - Rilevamento brani (TrackDetector)
 * - Questionario non invasivo (QuestionnaireOverlay)
 * - Salvataggio locale immediato e accodamento resiliente verso YouTube Music
 * - Ripresa automatica della coda quando la connessione di rete torna disponibile
 */
(function () {
  'use strict';

  const { Storage, TrackDetector } = window.YTMClassifier;

  if (!Storage || !TrackDetector) {
    console.error('[YTM Classifier] Moduli Storage o TrackDetector non caricati.');
    return;
  }

  let toastTimer = null;

  /**
   * Mostra una notifica discreta e non invasiva sopra la player bar.
   * @param {string} message
   * @param {'ok'|'warn'} variant
   */
  function showStatusToast(message, variant = 'ok') {
    const existing = document.getElementById('ytm-classifier-toast');
    if (existing) {
      existing.remove();
    }
    clearTimeout(toastTimer);

    const toast = document.createElement('div');
    toast.id = 'ytm-classifier-toast';
    toast.className = variant === 'warn' ? 'ytmc-toast-warn' : 'ytmc-toast-ok';
    toast.textContent = message;

    document.body.appendChild(toast);
    toastTimer = setTimeout(() => {
      toast.remove();
    }, 3800);
  }

  class QuestionnaireOverlay {
    constructor({ onDismiss, onConfirm }) {
      this.onDismiss = onDismiss;
      this.onConfirm = onConfirm;
      this.rootElement = null;
      this.activeTrack = null;
    }

    close() {
      if (this.rootElement) {
        this.rootElement.remove();
        this.rootElement = null;
      }
      this.activeTrack = null;
    }

    open(track, categories) {
      this.close();
      this.activeTrack = track;

      const overlay = document.createElement('aside');
      overlay.id = 'ytm-classifier-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-label', 'Classificazione brano YouTube Music');

      const stopKeyPropagation = (event) => {
        event.stopPropagation();
      };
      overlay.addEventListener('keydown', stopKeyPropagation);
      overlay.addEventListener('keyup', stopKeyPropagation);
      overlay.addEventListener('keypress', stopKeyPropagation);

      const header = this.buildHeader(track);
      overlay.appendChild(header);

      const body = document.createElement('div');
      body.className = 'ytmc-body';

      const step1View = this.buildStep1SavePrompt(track, () => {
        step1View.classList.add('ytmc-hidden');
        step2View.classList.remove('ytmc-hidden');
      });

      const step2View = this.buildStep2ClassificationForm(track, categories);
      step2View.classList.add('ytmc-hidden');

      body.appendChild(step1View);
      body.appendChild(step2View);
      overlay.appendChild(body);

      document.body.appendChild(overlay);
      this.rootElement = overlay;
    }

    buildHeader(track) {
      const header = document.createElement('div');
      header.className = 'ytmc-header';

      const trackInfo = document.createElement('div');
      trackInfo.className = 'ytmc-track-info';

      const eyebrow = document.createElement('div');
      eyebrow.className = 'ytmc-eyebrow';

      const dot = document.createElement('span');
      dot.className = 'ytmc-dot';

      const eyebrowText = document.createElement('span');
      eyebrowText.textContent = 'Classifica brano';

      eyebrow.appendChild(dot);
      eyebrow.appendChild(eyebrowText);

      const titleEl = document.createElement('div');
      titleEl.className = 'ytmc-track-title';
      titleEl.textContent = track.title;
      titleEl.title = track.title;

      const artistEl = document.createElement('div');
      artistEl.className = 'ytmc-track-artist';
      artistEl.textContent = track.artist;
      artistEl.title = track.artist;

      trackInfo.appendChild(eyebrow);
      trackInfo.appendChild(titleEl);
      trackInfo.appendChild(artistEl);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ytmc-close-btn';
      closeBtn.setAttribute('aria-label', 'Chiudi questionario');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => {
        const dismissedTrack = this.activeTrack;
        this.close();
        if (typeof this.onDismiss === 'function' && dismissedTrack) {
          this.onDismiss(dismissedTrack);
        }
      });

      header.appendChild(trackInfo);
      header.appendChild(closeBtn);
      return header;
    }

    buildStep1SavePrompt(track, onSelectYes) {
      const container = document.createElement('div');
      container.className = 'ytmc-question-block ytmc-step1';

      const question = document.createElement('p');
      question.className = 'ytmc-question-title';
      question.textContent = 'Vuoi salvare questo brano?';

      const actions = document.createElement('div');
      actions.className = 'ytmc-step1-actions';

      const noBtn = document.createElement('button');
      noBtn.type = 'button';
      noBtn.className = 'ytmc-btn ytmc-btn-secondary';
      noBtn.textContent = 'No';
      noBtn.addEventListener('click', () => {
        this.close();
        if (typeof this.onDismiss === 'function') {
          this.onDismiss(track);
        }
      });

      const yesBtn = document.createElement('button');
      yesBtn.type = 'button';
      yesBtn.className = 'ytmc-btn ytmc-btn-primary';
      yesBtn.textContent = 'Sì';
      yesBtn.addEventListener('click', () => {
        onSelectYes();
      });

      actions.appendChild(noBtn);
      actions.appendChild(yesBtn);

      container.appendChild(question);
      container.appendChild(actions);
      return container;
    }

    buildStep2ClassificationForm(track, categories) {
      const form = document.createElement('form');
      form.className = 'ytmc-form';

      const langBlock = document.createElement('div');
      langBlock.className = 'ytmc-question-block';

      const langTitle = document.createElement('p');
      langTitle.className = 'ytmc-question-title';
      langTitle.textContent = 'In quale lingua è il brano?';

      const langGrid = document.createElement('div');
      langGrid.className = 'ytmc-options-grid';

      for (const language of categories.languages) {
        const label = document.createElement('label');
        label.className = 'ytmc-option-label';

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'ytmc-language';
        radio.value = language;
        radio.className = 'ytmc-option-input';
        radio.addEventListener('change', () => {
          errorBox.classList.add('ytmc-hidden');
        });

        const textSpan = document.createElement('span');
        textSpan.textContent = language;

        label.appendChild(radio);
        label.appendChild(textSpan);
        langGrid.appendChild(label);
      }

      langBlock.appendChild(langTitle);
      langBlock.appendChild(langGrid);

      const moodBlock = document.createElement('div');
      moodBlock.className = 'ytmc-question-block';

      const moodTitle = document.createElement('p');
      moodTitle.className = 'ytmc-question-title';
      moodTitle.textContent = 'Quali mood descrivono questo brano?';

      const moodHint = document.createElement('span');
      moodHint.className = 'ytmc-question-hint';
      moodHint.textContent = 'Puoi selezionare più opzioni contemporaneamente';

      const moodGrid = document.createElement('div');
      moodGrid.className = 'ytmc-options-grid';

      for (const mood of categories.moods) {
        const label = document.createElement('label');
        label.className = 'ytmc-option-label';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.name = 'ytmc-mood';
        checkbox.value = mood;
        checkbox.className = 'ytmc-option-input';

        const textSpan = document.createElement('span');
        textSpan.textContent = mood;

        label.appendChild(checkbox);
        label.appendChild(textSpan);
        moodGrid.appendChild(label);
      }

      moodBlock.appendChild(moodTitle);
      moodBlock.appendChild(moodHint);
      moodBlock.appendChild(moodGrid);

      const errorBox = document.createElement('div');
      errorBox.className = 'ytmc-error-msg ytmc-hidden';
      errorBox.textContent = 'Seleziona una lingua prima di confermare.';

      const footer = document.createElement('div');
      footer.className = 'ytmc-footer';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'ytmc-btn ytmc-btn-secondary';
      cancelBtn.textContent = 'Annulla';
      cancelBtn.addEventListener('click', () => {
        this.close();
        if (typeof this.onDismiss === 'function') {
          this.onDismiss(track);
        }
      });

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'submit';
      confirmBtn.className = 'ytmc-btn ytmc-btn-primary';
      confirmBtn.textContent = 'Conferma e salva';

      footer.appendChild(cancelBtn);
      footer.appendChild(confirmBtn);

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        event.stopPropagation();

        if (!this.activeTrack || this.activeTrack.videoId !== track.videoId) {
          this.close();
          return;
        }

        const selectedLangInput = form.querySelector('input[name="ytmc-language"]:checked');
        if (!selectedLangInput) {
          errorBox.classList.remove('ytmc-hidden');
          return;
        }

        const selectedMoods = Array.from(
          form.querySelectorAll('input[name="ytmc-mood"]:checked')
        ).map((input) => input.value);

        const classificationPayload = {
          videoId: track.videoId,
          title: track.title,
          artist: track.artist,
          language: selectedLangInput.value,
          moods: selectedMoods,
          classifiedAt: new Date().toISOString()
        };

        this.close();

        if (typeof this.onConfirm === 'function') {
          this.onConfirm(classificationPayload);
        }
      });

      // Lingue e mood scorrono; messaggio d'errore e pulsanti restano sempre visibili in basso
      const scrollArea = document.createElement('div');
      scrollArea.className = 'ytmc-form-scroll';
      scrollArea.appendChild(langBlock);
      scrollArea.appendChild(moodBlock);

      const bottomBar = document.createElement('div');
      bottomBar.className = 'ytmc-form-bottom';
      bottomBar.appendChild(errorBox);
      bottomBar.appendChild(footer);

      form.appendChild(scrollArea);
      form.appendChild(bottomBar);

      return form;
    }
  }

  /**
   * Invia la classificazione al Service Worker, che la valida, la salva subito
   * in locale e la accoda per l'inserimento nelle playlist YouTube Music.
   * Tutte le scritture passano dal Service Worker per evitare race condition.
   */
  async function handleClassificationSubmit(classification) {
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'CLASSIFY_AND_SYNC_TRACK',
        payload: classification
      });

      if (!response?.ok) {
        showStatusToast('Impossibile salvare la classificazione. Riprova.', 'warn');
        console.error('[YTM Classifier] Classificazione rifiutata:', response?.error);
        return;
      }

      const { status, playlists = [], errors = [] } = response.syncReport || {};
      if (status === 'synced') {
        const names = playlists.map((p) => p.playlistName).join(', ');
        showStatusToast(`Aggiunto a YouTube Music: ${names}`, 'ok');
      } else {
        showStatusToast('Classificazione salvata in locale; invio playlist in coda.', 'warn');
        console.warn('[YTM Classifier] Operazioni accodate:', errors);
      }
    } catch (error) {
      showStatusToast('Impossibile contattare l’estensione. Ricarica la pagina e riprova.', 'warn');
      console.error('[YTM Classifier] Errore durante il salvataggio o accodamento:', error);
    }
  }

  function handleQuestionnaireDismiss(track) {
    console.info(
      `[YTM Classifier] Questionario chiuso senza salvare: "${track.title}" [ID: ${track.videoId}]`
    );
  }

  const questionnaire = new QuestionnaireOverlay({
    onDismiss: handleQuestionnaireDismiss,
    onConfirm: handleClassificationSubmit
  });

  window.YTMClassifier.Questionnaire = questionnaire;

  async function handleTrackChange(track) {
    try {
      questionnaire.close();

      const [classifiedRecord, config] = await Promise.all([
        Storage.getClassifiedTrack(track.videoId),
        Storage.getConfig()
      ]);

      const isClassified = Boolean(classifiedRecord);

      const trackState = {
        ...track,
        isClassified,
        language: classifiedRecord?.language || null,
        moods: classifiedRecord?.moods || [],
        classifiedAt: classifiedRecord?.classifiedAt || null
      };

      await Storage.setCurrentTrackState(trackState);
      await Storage.appendDetectionLog(trackState);

      if (!isClassified && config.preferences?.autoShowQuestionnaire !== false) {
        questionnaire.open(track, config.categories);
      }

      try {
        await chrome.runtime.sendMessage({
          type: 'TRACK_DETECTED',
          payload: trackState
        });
      } catch {
        // Ignora eventuali errori transitori se il Service Worker si sta avviando
      }
    } catch (error) {
      console.error('[YTM Classifier] Errore durante la gestione del brano:', error);
    }
  }

  // Quando la connessione di rete torna attiva, sollecita il Service Worker a svuotare la coda
  window.addEventListener('online', () => {
    chrome.runtime.sendMessage({ type: 'PROCESS_QUEUE_NOW' }).catch(() => {});
  });

  const detector = new TrackDetector({
    onTrackChange: handleTrackChange
  });

  detector.start();
  console.info(
    `[YTM Classifier] v${chrome.runtime.getManifest().version} attivo: monitoraggio, questionario e coda affidabile pronti.`
  );
})();