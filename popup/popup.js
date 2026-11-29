/**
 * Logica del popup dell'estensione (Fase 5).
 */
(function () {
  'use strict';

  const { Storage } = window.YTMClassifier;

  const googleStatusPillEl = document.getElementById('google-status-pill');
  const statusBadgeEl = document.getElementById('status-badge');
  const trackDetailsEl = document.getElementById('track-details');
  const emptyStateEl = document.getElementById('empty-state');
  const trackTitleEl = document.getElementById('track-title');
  const trackArtistEl = document.getElementById('track-artist');
  const trackIdEl = document.getElementById('track-id');
  const tagsContainerEl = document.getElementById('classification-tags');
  const syncStatusLineEl = document.getElementById('sync-status-line');
  const removeBtnEl = document.getElementById('remove-classified-btn');
  const totalCountEl = document.getElementById('classified-total-count');
  const queueTotalCountEl = document.getElementById('queue-total-count');
  const openOptionsBtnEl = document.getElementById('open-options-btn');
  const logCountEl = document.getElementById('log-count');
  const logListEl = document.getElementById('detection-log-list');
  const clearLogBtnEl = document.getElementById('clear-log-btn');

  let currentTrack = null;

  function formatTime(isoString) {
    try {
      return new Date(isoString).toLocaleTimeString('it-IT', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch {
      return '';
    }
  }

  function renderGoogleStatus(auth) {
    if (auth && auth.connected) {
      googleStatusPillEl.textContent = `Google: ${auth.channelTitle || 'Collegato'}`;
      googleStatusPillEl.classList.add('is-connected');
    } else {
      googleStatusPillEl.textContent = 'Google: Non collegato';
      googleStatusPillEl.classList.remove('is-connected');
    }
  }

  function renderTags(record) {
    tagsContainerEl.textContent = '';
    if (!record || (!record.language && (!record.moods || record.moods.length === 0))) {
      tagsContainerEl.classList.add('hidden');
      return;
    }

    if (record.language) {
      const langTag = document.createElement('span');
      langTag.className = 'tag tag-lang';
      langTag.textContent = record.language;
      tagsContainerEl.appendChild(langTag);
    }

    if (Array.isArray(record.moods)) {
      for (const mood of record.moods) {
        const moodTag = document.createElement('span');
        moodTag.className = 'tag';
        moodTag.textContent = mood;
        tagsContainerEl.appendChild(moodTag);
      }
    }

    tagsContainerEl.classList.remove('hidden');
  }

  function renderSyncLine(record) {
    const sync = record?.youtubeSync;
    if (!sync || !sync.status) {
      syncStatusLineEl.classList.add('hidden');
      return;
    }

    syncStatusLineEl.className = 'sync-line';

    if (sync.status === 'synced') {
      const addedNames = (sync.playlists || [])
        .filter((p) => p.added)
        .map((p) => p.playlistName)
        .join(', ');
      syncStatusLineEl.textContent = `YouTube Music: aggiunto a ${addedNames || 'playlist'}`;
      syncStatusLineEl.classList.add('sync-ok');
    } else if (sync.status === 'pending' || sync.status === 'queued') {
      syncStatusLineEl.textContent = 'YouTube Music: in coda per inserimento...';
      syncStatusLineEl.classList.add('sync-warn');
    } else if (sync.status === 'not_connected') {
      syncStatusLineEl.textContent = 'YouTube Music: in coda (collega Google per inviare)';
      syncStatusLineEl.classList.add('sync-warn');
    } else if (sync.status === 'partial') {
      syncStatusLineEl.textContent = 'YouTube Music: sincronizzato parzialmente (vedi Coda)';
      syncStatusLineEl.classList.add('sync-warn');
    } else {
      const firstErr = sync.errors?.[0] || 'Errore API YouTube';
      syncStatusLineEl.textContent = `YouTube Music: ${firstErr}`;
      syncStatusLineEl.classList.add('sync-err');
    }

    syncStatusLineEl.classList.remove('hidden');
  }

  function renderCurrentTrack(track, savedRecord) {
    currentTrack = track;

    if (!track || !track.videoId) {
      trackDetailsEl.classList.add('hidden');
      emptyStateEl.classList.remove('hidden');
      statusBadgeEl.textContent = 'In attesa';
      statusBadgeEl.className = 'status-badge status-idle';
      return;
    }

    emptyStateEl.classList.add('hidden');
    trackDetailsEl.classList.remove('hidden');

    trackTitleEl.textContent = track.title;
    trackArtistEl.textContent = track.artist;
    trackIdEl.textContent = track.videoId;

    if (savedRecord) {
      statusBadgeEl.textContent = 'Classificato';
      statusBadgeEl.className = 'status-badge status-classified';
      renderTags(savedRecord);
      renderSyncLine(savedRecord);
      removeBtnEl.classList.remove('hidden');
    } else {
      statusBadgeEl.textContent = 'Non classificato';
      statusBadgeEl.className = 'status-badge status-new';
      tagsContainerEl.classList.add('hidden');
      syncStatusLineEl.classList.add('hidden');
      removeBtnEl.classList.add('hidden');
    }
  }

  function renderLog(entries) {
    logCountEl.textContent = String(entries.length);
    logListEl.textContent = '';

    if (entries.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'empty-state';
      emptyLi.textContent = 'Nessun cambio brano registrato.';
      logListEl.appendChild(emptyLi);
      return;
    }

    for (const item of entries) {
      const li = document.createElement('li');
      li.className = `log-item ${item.isClassified ? 'is-classified' : ''}`;

      const topDiv = document.createElement('div');
      topDiv.className = 'log-item-top';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'log-item-title';
      titleSpan.textContent = item.title;

      const timeSpan = document.createElement('span');
      timeSpan.className = 'log-item-time';
      timeSpan.textContent = formatTime(item.detectedAt);

      topDiv.appendChild(titleSpan);
      topDiv.appendChild(timeSpan);

      const subDiv = document.createElement('div');
      subDiv.className = 'log-item-sub';

      const artistSpan = document.createElement('span');
      artistSpan.textContent = `${item.artist} • ${item.videoId}`;

      const stateSpan = document.createElement('span');
      stateSpan.textContent = item.isClassified ? 'Classificato' : 'Nuovo';

      subDiv.appendChild(artistSpan);
      subDiv.appendChild(stateSpan);

      li.appendChild(topDiv);
      li.appendChild(subDiv);
      logListEl.appendChild(li);
    }
  }

  async function refreshUI() {
    const [googleAuth, storedCurrent, allClassified, queue, logs] = await Promise.all([
      Storage.getGoogleAuth(),
      Storage.getCurrentTrackState(),
      Storage.getClassifiedTracks(),
      Storage.getOperationQueue(),
      Storage.getDetectionLog()
    ]);

    renderGoogleStatus(googleAuth);
    totalCountEl.textContent = String(Object.keys(allClassified).length);

    queueTotalCountEl.textContent = String(queue.length);
    if (queue.length > 0) {
      queueTotalCountEl.classList.add('has-pending');
    } else {
      queueTotalCountEl.classList.remove('has-pending');
    }

    const savedRecord = storedCurrent?.videoId
      ? allClassified[storedCurrent.videoId] || null
      : null;

    renderCurrentTrack(storedCurrent, savedRecord);
    renderLog(logs);
  }

  removeBtnEl.addEventListener('click', async () => {
    if (!currentTrack?.videoId) return;

    removeBtnEl.disabled = true;
    try {
      // Il Service Worker rimuove il brano, le relative operazioni in coda e aggiorna il badge
      await chrome.runtime.sendMessage({
        type: 'REMOVE_CLASSIFIED_TRACK',
        videoId: currentTrack.videoId
      });
    } catch {
      // Ignora se il service worker è in riavvio
    } finally {
      removeBtnEl.disabled = false;
    }

    await refreshUI();
  });

  openOptionsBtnEl.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  clearLogBtnEl.addEventListener('click', async () => {
    await Storage.clearDetectionLog();
    await refreshUI();
  });

  chrome.storage.onChanged.addListener((_changes, areaName) => {
    if (areaName === 'local') {
      refreshUI();
    }
  });

  refreshUI();
})();