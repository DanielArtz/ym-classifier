/**
 * Logica della pagina di configurazione definitiva (Fase 5).
 * Gestisce:
 * - Stato connessione Google OAuth 2.0 e verifica compatibilità brano
 * - Coda operazioni non completate (retry globale, retry singolo, rimozione)
 * - Aggiunta/rimozione categorie mood
 * - Associazione categorie -> playlist (con personalizzazione nome playlist e scollegamento ID)
 * - Storico brani classificati con filtri e risincronizzazione
 */
(function () {
  'use strict';

  const { Storage, YouTubeAPI } = window.YTMClassifier;

  const googleConnBadgeEl = document.getElementById('google-conn-badge');
  const redirectUriInput = document.getElementById('redirect-uri-input');
  const copyRedirectBtn = document.getElementById('copy-redirect-btn');
  const googleClientIdInput = document.getElementById('google-client-id-input');
  const connectGoogleBtn = document.getElementById('connect-google-btn');
  const disconnectGoogleBtn = document.getElementById('disconnect-google-btn');
  const compatCurrentTrackEl = document.getElementById('compat-current-track');
  const verifyCompatBtn = document.getElementById('verify-compat-btn');
  const googleFeedbackEl = document.getElementById('google-feedback');

  const queueCountEl = document.getElementById('queue-count');
  const retryAllQueueBtn = document.getElementById('retry-all-queue-btn');
  const operationQueueBody = document.getElementById('operation-queue-body');
  const emptyQueueMsgEl = document.getElementById('empty-queue-msg');

  const addMoodForm = document.getElementById('add-mood-form');
  const newMoodInput = document.getElementById('new-mood-input');
  const moodFeedbackEl = document.getElementById('mood-feedback');
  const moodsChipListEl = document.getElementById('moods-chip-list');
  const resetMoodsBtn = document.getElementById('reset-moods-btn');
  const playlistMappingBody = document.getElementById('playlist-mapping-body');
  const classifiedCountEl = document.getElementById('classified-count');
  const searchTracksInput = document.getElementById('search-tracks-input');
  const classifiedTracksBody = document.getElementById('classified-tracks-body');
  const noTracksMsgEl = document.getElementById('no-tracks-msg');
  const versionPillEl = document.getElementById('version-pill');
  const clearAllDataBtn = document.getElementById('clear-all-data-btn');
  const privacyFeedbackEl = document.getElementById('privacy-feedback');

  versionPillEl.textContent = `v${chrome.runtime.getManifest().version}`;

  /**
   * Esegue un'operazione di configurazione tramite il Service Worker,
   * così tutte le scritture restano serializzate in un unico contesto.
   */
  async function runConfigAction(action, ...args) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'CONFIG_ACTION', action, args });
      if (!res?.ok) {
        return { ok: false, error: res?.error || 'Operazione non riuscita.' };
      }
      const result = res.result;
      if (result && typeof result === 'object' && 'ok' in result) {
        return result;
      }
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  let allTracksList = [];
  let currentAuth = null;
  let currentActiveTrack = null;

  function showGoogleFeedback(message, isError = false) {
    googleFeedbackEl.textContent = message;
    googleFeedbackEl.className = `feedback-msg ${isError ? 'feedback-error' : 'feedback-success'}`;
    googleFeedbackEl.classList.remove('hidden');
  }

  function showMoodFeedback(message, isError = false) {
    moodFeedbackEl.textContent = message;
    moodFeedbackEl.className = `feedback-msg ${isError ? 'feedback-error' : 'feedback-success'}`;
    moodFeedbackEl.classList.remove('hidden');
  }

  function formatDate(isoString) {
    if (!isoString) return '—';
    try {
      return new Date(isoString).toLocaleString('it-IT', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return isoString;
    }
  }

  function renderGoogleSection(config, auth, currentTrack) {
    currentAuth = auth;
    currentActiveTrack = currentTrack;

    redirectUriInput.value = YouTubeAPI.getRedirectUri();

    if (!googleClientIdInput.value && config.googleClientId) {
      googleClientIdInput.value = config.googleClientId;
    }

    if (auth && auth.connected) {
      googleConnBadgeEl.textContent = `Collegato: ${auth.channelTitle || 'Account Google'}`;
      googleConnBadgeEl.className = 'conn-badge conn-on';
      disconnectGoogleBtn.classList.remove('hidden');
      connectGoogleBtn.textContent = 'Ricollega';
    } else {
      googleConnBadgeEl.textContent = 'Non collegato';
      googleConnBadgeEl.className = 'conn-badge conn-off';
      disconnectGoogleBtn.classList.add('hidden');
      connectGoogleBtn.textContent = 'Collega account Google';
    }

    if (currentTrack && currentTrack.videoId) {
      compatCurrentTrackEl.textContent = `${currentTrack.title} — ${currentTrack.artist} [ID: ${currentTrack.videoId}]`;
      verifyCompatBtn.disabled = !(auth && auth.connected);
    } else {
      compatCurrentTrackEl.textContent = 'Nessun brano attivo rilevato su YouTube Music';
      verifyCompatBtn.disabled = true;
    }
  }

  function renderOperationQueue(queue) {
    queueCountEl.textContent = String(queue.length);
    retryAllQueueBtn.disabled = queue.length === 0;
    operationQueueBody.textContent = '';

    if (queue.length === 0) {
      emptyQueueMsgEl.classList.remove('hidden');
      return;
    }

    emptyQueueMsgEl.classList.add('hidden');

    for (const item of queue) {
      const tr = document.createElement('tr');

      const trackTd = document.createElement('td');
      const titleStrong = document.createElement('strong');
      titleStrong.textContent = item.title || item.videoId;
      const artistSub = document.createElement('div');
      artistSub.style.fontSize = '11px';
      artistSub.style.color = '#9e9e9e';
      artistSub.textContent = `${item.artist || ''} (${item.videoId})`;
      trackTd.appendChild(titleStrong);
      trackTd.appendChild(artistSub);

      const destTd = document.createElement('td');
      destTd.textContent = `${item.playlistName} (${item.category})`;

      const statusTd = document.createElement('td');
      const statusPill = document.createElement('span');
      if (item.status === 'failed') {
        statusPill.className = 'sync-pill sync-pill-err';
        statusPill.textContent = 'Non ritentabile';
      } else if (item.status === 'retrying') {
        statusPill.className = 'sync-pill sync-pill-warn';
        statusPill.textContent = 'In retry';
      } else {
        statusPill.className = 'sync-pill sync-pill-warn';
        statusPill.textContent = 'In attesa';
      }
      statusTd.appendChild(statusPill);

      const attemptsTd = document.createElement('td');
      attemptsTd.textContent = String(item.attempts || 0);

      const errorTd = document.createElement('td');
      errorTd.className = 'error-detail-cell';
      errorTd.textContent = item.lastError || 'In attesa di esecuzione';

      const actionsTd = document.createElement('td');
      const actionsWrap = document.createElement('div');
      actionsWrap.className = 'row-actions';

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn-small';
      retryBtn.textContent = 'Riprova';
      retryBtn.addEventListener('click', async () => {
        retryBtn.disabled = true;
        retryBtn.textContent = '...';
        await chrome.runtime.sendMessage({
          type: 'RETRY_SINGLE_QUEUE_ITEM',
          opId: item.id
        });
        await renderAll();
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-danger-small';
      removeBtn.textContent = 'Rimuovi';
      removeBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({
          type: 'REMOVE_QUEUE_ITEM',
          opId: item.id,
          videoId: item.videoId
        });
        await renderAll();
      });

      actionsWrap.appendChild(retryBtn);
      actionsWrap.appendChild(removeBtn);
      actionsTd.appendChild(actionsWrap);

      tr.appendChild(trackTd);
      tr.appendChild(destTd);
      tr.appendChild(statusTd);
      tr.appendChild(attemptsTd);
      tr.appendChild(errorTd);
      tr.appendChild(actionsTd);

      operationQueueBody.appendChild(tr);
    }
  }

  function renderMoodChips(moods) {
    moodsChipListEl.textContent = '';

    for (const mood of moods) {
      const chip = document.createElement('span');
      chip.className = 'mood-chip';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = mood;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'chip-remove-btn';
      removeBtn.title = `Rimuovi "${mood}"`;
      removeBtn.setAttribute('aria-label', `Rimuovi categoria ${mood}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', async () => {
        const res = await runConfigAction('removeMoodCategory', mood);
        if (!res.ok) {
          showMoodFeedback(res.error, true);
          return;
        }
        showMoodFeedback(`Categoria "${mood}" rimossa.`);
        await renderAll();
      });

      chip.appendChild(nameSpan);
      chip.appendChild(removeBtn);
      moodsChipListEl.appendChild(chip);
    }
  }

  function renderPlaylistMapping(config) {
    // Non ricostruire la tabella mentre l'utente sta modificando un nome playlist,
    // altrimenti un aggiornamento dello storage cancellerebbe il testo digitato
    if (playlistMappingBody.contains(document.activeElement)) {
      return;
    }
    playlistMappingBody.textContent = '';

    const rows = [
      ...config.categories.languages.map((cat) => ({ type: 'Lingua', category: cat })),
      ...config.categories.moods.map((cat) => ({ type: 'Mood', category: cat }))
    ];

    for (const row of rows) {
      const mapping = config.categoryPlaylists[row.category] || {
        playlistName: row.category,
        playlistId: null
      };

      const tr = document.createElement('tr');

      const typeTd = document.createElement('td');
      const typeBadge = document.createElement('span');
      typeBadge.className = 'badge-type';
      typeBadge.textContent = row.type;
      typeTd.appendChild(typeBadge);

      const catTd = document.createElement('td');
      catTd.textContent = row.category;

      const playlistTd = document.createElement('td');
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'inline-playlist-input';
      nameInput.value = mapping.playlistName;
      nameInput.maxLength = 150;
      nameInput.title = 'Premi Invio o esci dal campo per salvare il nome playlist';
      nameInput.addEventListener('change', async () => {
        const res = await runConfigAction('updateCategoryPlaylistName', row.category, nameInput.value);
        if (!res.ok) {
          showMoodFeedback(res.error, true);
          nameInput.value = mapping.playlistName;
      nameInput.maxLength = 150;
          return;
        }
        showMoodFeedback(`Nome playlist per "${row.category}" aggiornato.`);
        await renderAll();
      });
      playlistTd.appendChild(nameInput);

      const idTd = document.createElement('td');
      const idWrap = document.createElement('div');
      idWrap.className = 'row-actions';

      const idCode = document.createElement('code');
      if (mapping.playlistId) {
        idCode.className = 'linked-code';
        idCode.textContent = mapping.playlistId;

        const unlinkBtn = document.createElement('button');
        unlinkBtn.type = 'button';
        unlinkBtn.className = 'btn-ghost';
        unlinkBtn.title = 'Scollega ID playlist';
        unlinkBtn.textContent = '×';
        unlinkBtn.addEventListener('click', async () => {
          await runConfigAction('resetCategoryPlaylistId', row.category);
          await renderAll();
        });

        idWrap.appendChild(idCode);
        idWrap.appendChild(unlinkBtn);
      } else {
        idCode.className = 'muted-code';
        idCode.textContent = 'Da creare';
        idWrap.appendChild(idCode);
      }
      idTd.appendChild(idWrap);

      tr.appendChild(typeTd);
      tr.appendChild(catTd);
      tr.appendChild(playlistTd);
      tr.appendChild(idTd);

      playlistMappingBody.appendChild(tr);
    }
  }

  function buildSyncStatusCell(track) {
    const td = document.createElement('td');
    const sync = track.youtubeSync;

    if (!sync || !sync.status || sync.status === 'pending' || sync.status === 'queued') {
      const pill = document.createElement('span');
      pill.className = 'sync-pill sync-pill-warn';
      pill.textContent = 'In coda';
      td.appendChild(pill);
      return td;
    }

    if (sync.status === 'synced') {
      const pill = document.createElement('span');
      pill.className = 'sync-pill sync-pill-ok';
      const count = (sync.playlists || []).filter((p) => p.added).length;
      pill.textContent = `Aggiunto (${count} playlist)`;
      pill.title = (sync.playlists || []).map((p) => p.playlistName).join(', ');
      td.appendChild(pill);
      return td;
    }

    if (sync.status === 'not_connected') {
      const pill = document.createElement('span');
      pill.className = 'sync-pill sync-pill-warn';
      pill.textContent = 'In coda (non collegato)';
      td.appendChild(pill);
      return td;
    }

    const pill = document.createElement('span');
    pill.className = 'sync-pill sync-pill-err';
    pill.textContent = sync.status === 'partial' ? 'Parziale (in coda)' : 'Errore (in coda)';
    pill.title = (sync.errors || []).join(' | ');
    td.appendChild(pill);
    return td;
  }

  function renderTracksTable(tracks) {
    classifiedTracksBody.textContent = '';

    if (tracks.length === 0) {
      noTracksMsgEl.classList.remove('hidden');
      return;
    }

    noTracksMsgEl.classList.add('hidden');

    for (const track of tracks) {
      const tr = document.createElement('tr');

      const titleTd = document.createElement('td');
      titleTd.textContent = track.title || '—';
      titleTd.title = `ID: ${track.id}`;

      const artistTd = document.createElement('td');
      artistTd.textContent = track.artist || '—';

      const langTd = document.createElement('td');
      if (track.language) {
        const langBadge = document.createElement('span');
        langBadge.className = 'badge-lang';
        langBadge.textContent = track.language;
        langTd.appendChild(langBadge);
      } else {
        langTd.textContent = '—';
      }

      const moodsTd = document.createElement('td');
      const moodsWrap = document.createElement('div');
      moodsWrap.className = 'mood-tags-inline';
      if (Array.isArray(track.moods) && track.moods.length > 0) {
        for (const mood of track.moods) {
          const span = document.createElement('span');
          span.className = 'mood-tag-mini';
          span.textContent = mood;
          moodsWrap.appendChild(span);
        }
      } else {
        const noneSpan = document.createElement('span');
        noneSpan.textContent = 'Nessuno';
        noneSpan.style.color = '#777777';
        moodsWrap.appendChild(noneSpan);
      }
      moodsTd.appendChild(moodsWrap);

      const syncTd = buildSyncStatusCell(track);

      const dateTd = document.createElement('td');
      dateTd.textContent = formatDate(track.classifiedAt);

      const actionsTd = document.createElement('td');
      const actionsWrap = document.createElement('div');
      actionsWrap.className = 'row-actions';

      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.className = 'btn-small';
      syncBtn.textContent = 'Sincronizza';
      syncBtn.disabled = !track.language;
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        syncBtn.textContent = '...';
        const res = await chrome.runtime.sendMessage({
          type: 'RESYNC_TRACK',
          videoId: track.id
        });
        if (res?.ok && res.syncReport?.status === 'synced') {
          showGoogleFeedback(`Brano "${track.title}" verificato e sincronizzato nelle playlist.`);
        } else {
          showGoogleFeedback(
            `Operazioni accodate per "${track.title}". Controlla la coda sopra per i dettagli.`,
            true
          );
        }
        await renderAll();
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn-danger-small';
      deleteBtn.textContent = 'Elimina';
      deleteBtn.addEventListener('click', async () => {
        deleteBtn.disabled = true;
        await chrome.runtime.sendMessage({
          type: 'REMOVE_CLASSIFIED_TRACK',
          videoId: track.id
        });
        await renderAll();
      });

      actionsWrap.appendChild(syncBtn);
      actionsWrap.appendChild(deleteBtn);
      actionsTd.appendChild(actionsWrap);

      tr.appendChild(titleTd);
      tr.appendChild(artistTd);
      tr.appendChild(langTd);
      tr.appendChild(moodsTd);
      tr.appendChild(syncTd);
      tr.appendChild(dateTd);
      tr.appendChild(actionsTd);

      classifiedTracksBody.appendChild(tr);
    }
  }

  function applyTrackFilter() {
    const query = searchTracksInput.value.trim().toLowerCase();
    if (!query) {
      renderTracksTable(allTracksList);
      return;
    }

    const filtered = allTracksList.filter((t) => {
      const title = (t.title || '').toLowerCase();
      const artist = (t.artist || '').toLowerCase();
      const lang = (t.language || '').toLowerCase();
      const moods = Array.isArray(t.moods) ? t.moods.join(' ').toLowerCase() : '';
      return (
        title.includes(query) ||
        artist.includes(query) ||
        lang.includes(query) ||
        moods.includes(query)
      );
    });

    renderTracksTable(filtered);
  }

  async function renderAll() {
    const [config, auth, currentTrack, queue, tracksMap] = await Promise.all([
      Storage.getConfig(),
      Storage.getGoogleAuth(),
      Storage.getCurrentTrackState(),
      Storage.getOperationQueue(),
      Storage.getClassifiedTracks()
    ]);

    renderGoogleSection(config, auth, currentTrack);
    renderOperationQueue(queue);
    renderMoodChips(config.categories.moods);
    renderPlaylistMapping(config);

    allTracksList = Object.values(tracksMap).sort((a, b) => {
      return new Date(b.classifiedAt || 0) - new Date(a.classifiedAt || 0);
    });

    classifiedCountEl.textContent = String(allTracksList.length);
    applyTrackFilter();
  }

  copyRedirectBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(redirectUriInput.value);
      showGoogleFeedback('URI di reindirizzamento copiato negli appunti.');
    } catch {
      redirectUriInput.select();
      showGoogleFeedback('Seleziona e copia manualmente l’URI di reindirizzamento.');
    }
  });

  connectGoogleBtn.addEventListener('click', async () => {
    const clientId = googleClientIdInput.value.trim();
    if (!clientId) {
      showGoogleFeedback('Inserisci il Google OAuth 2.0 Client ID prima di collegare.', true);
      return;
    }

    connectGoogleBtn.disabled = true;
    connectGoogleBtn.textContent = 'Connessione...';

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'GOOGLE_CONNECT',
        clientId
      });

      if (response?.ok) {
        showGoogleFeedback(`Account collegato con successo (${response.auth?.channelTitle || 'Account Google'}).`);
      } else {
        showGoogleFeedback(response?.error || 'Errore durante il collegamento OAuth.', true);
      }
    } catch (error) {
      showGoogleFeedback(error.message, true);
    } finally {
      connectGoogleBtn.disabled = false;
      await renderAll();
    }
  });

  disconnectGoogleBtn.addEventListener('click', async () => {
    disconnectGoogleBtn.disabled = true;
    try {
      await chrome.runtime.sendMessage({ type: 'GOOGLE_DISCONNECT' });
      showGoogleFeedback('Account Google scollegato.');
    } finally {
      disconnectGoogleBtn.disabled = false;
      await renderAll();
    }
  });

  verifyCompatBtn.addEventListener('click', async () => {
    if (!currentActiveTrack?.videoId) return;

    verifyCompatBtn.disabled = true;
    verifyCompatBtn.textContent = 'Verifica...';

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'VERIFY_TRACK_COMPATIBILITY',
        videoId: currentActiveTrack.videoId
      });

      if (response?.ok && response.result?.compatible) {
        const r = response.result;
        showGoogleFeedback(
          `Compatibile! ID "${r.videoId}" riconosciuto da YouTube Data API v3 ("${r.apiTitle}" — ${r.channelTitle}, stato: ${r.privacyStatus}).`
        );
      } else {
        showGoogleFeedback(
          response?.result?.reason || response?.error || 'Brano non compatibile con YouTube Data API v3.',
          true
        );
      }
    } catch (error) {
      showGoogleFeedback(error.message, true);
    } finally {
      verifyCompatBtn.disabled = false;
      verifyCompatBtn.textContent = 'Verifica ID su YouTube API';
    }
  });

  retryAllQueueBtn.addEventListener('click', async () => {
    retryAllQueueBtn.disabled = true;
    retryAllQueueBtn.textContent = 'Elaborazione...';
    try {
      const res = await chrome.runtime.sendMessage({ type: 'PROCESS_QUEUE_NOW' });
      if (res?.ok) {
        showGoogleFeedback(
          `Coda elaborata: ${res.summary.processed} completate, ${res.summary.remaining} rimanenti.`
        );
      }
    } finally {
      retryAllQueueBtn.textContent = 'Riprova tutte ora';
      await renderAll();
    }
  });

  addMoodForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = newMoodInput.value;
    const res = await runConfigAction('addMoodCategory', value);

    if (!res.ok) {
      showMoodFeedback(res.error, true);
      return;
    }

    newMoodInput.value = '';
    showMoodFeedback(`Categoria "${value.trim()}" aggiunta con successo.`);
    await renderAll();
  });

  resetMoodsBtn.addEventListener('click', async () => {
    await runConfigAction('resetDefaultMoods');
    showMoodFeedback('Categorie mood predefinite ripristinate.');
    await renderAll();
  });

  clearAllDataBtn.addEventListener('click', async () => {
    const confirmed = window.confirm(
      'Eliminare definitivamente tutte le classificazioni, la coda, la configurazione e scollegare l’account Google?\n' +
      'Le playlist già create su YouTube Music non verranno toccate. L’operazione non è reversibile.'
    );
    if (!confirmed) return;

    clearAllDataBtn.disabled = true;
    try {
      const res = await chrome.runtime.sendMessage({ type: 'CLEAR_ALL_DATA' });
      privacyFeedbackEl.textContent = res?.ok
        ? 'Tutti i dati locali sono stati eliminati.'
        : res?.error || 'Eliminazione non riuscita.';
      privacyFeedbackEl.className = `feedback-msg ${res?.ok ? 'feedback-success' : 'feedback-error'}`;
      googleClientIdInput.value = '';
    } finally {
      clearAllDataBtn.disabled = false;
      await renderAll();
    }
  });

  searchTracksInput.addEventListener('input', applyTrackFilter);

  let renderTimer = null;
  chrome.storage.onChanged.addListener((_changes, areaName) => {
    if (areaName === 'local') {
      // Raggruppa le modifiche ravvicinate (la coda può scrivere più volte al secondo)
      clearTimeout(renderTimer);
      renderTimer = setTimeout(renderAll, 150);
    }
  });

  renderAll();
})();