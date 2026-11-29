/**
 * Gestione della persistenza locale tramite chrome.storage.local (Fase 5).
 * Conserva in modo serializzato e atomico:
 * - Brani classificati (ytm_classified_tracks)
 * - Configurazione categorie, associazioni playlist e Client ID (ytm_config)
 * - Coda operazioni persistente con stato e retry (ytm_operation_queue)
 * - Sessione Google OAuth 2.0 (ytm_google_auth)
 * - Stato corrente e log diagnostico (ytm_current_track, ytm_detection_log)
 */
(function () {
  'use strict';

  const root = typeof globalThis !== 'undefined' ? globalThis : self;
  root.YTMClassifier = root.YTMClassifier || {};

  const STORAGE_KEYS = {
    CLASSIFIED_TRACKS: 'ytm_classified_tracks',
    CONFIG: 'ytm_config',
    OPERATION_QUEUE: 'ytm_operation_queue',
    GOOGLE_AUTH: 'ytm_google_auth',
    GOOGLE_TOKEN: 'ytm_google_token', // solo chrome.storage.session
    CURRENT_TRACK: 'ytm_current_track',
    DETECTION_LOG: 'ytm_detection_log'
  };

  const DEFAULT_LANGUAGES = [
    'Italiano',
    'Inglese',
    'Francese',
    'Spagnolo',
    'Strumentale',
    'Altro'
  ];

  const DEFAULT_MOODS = [
    'Triste',
    'Felice',
    'Arrabbiato',
    'Energico',
    'Rilassante',
    'Nostalgico',
    'Romantico',
    'Malinconico',
    'Aggressivo',
    'Euforico',
    'Introspettivo',
    'Ironico'
  ];

  const MAX_LOG_ENTRIES = 50;

  let writeChain = Promise.resolve();

  function enqueueWrite(task) {
    const next = writeChain.then(() => task());
    writeChain = next.catch(() => {});
    return next;
  }

  function buildDefaultCategoryPlaylists(languages, moods) {
    const mapping = {};
    for (const category of [...languages, ...moods]) {
      mapping[category] = {
        playlistName: category,
        playlistId: null
      };
    }
    return mapping;
  }

  function createDefaultConfig() {
    const languages = [...DEFAULT_LANGUAGES];
    const moods = [...DEFAULT_MOODS];
    return {
      googleClientId: '',
      categories: {
        languages,
        moods
      },
      categoryPlaylists: buildDefaultCategoryPlaylists(languages, moods),
      preferences: {
        autoShowQuestionnaire: true
      }
    };
  }

  async function getConfig() {
    const result = await chrome.storage.local.get(STORAGE_KEYS.CONFIG);
    const stored = result[STORAGE_KEYS.CONFIG] || {};
    const defaults = createDefaultConfig();

    const languages = Array.isArray(stored.categories?.languages) && stored.categories.languages.length > 0
      ? stored.categories.languages
      : defaults.categories.languages;

    const moods = Array.isArray(stored.categories?.moods)
      ? stored.categories.moods
      : defaults.categories.moods;

    const mergedPlaylists = {
      ...buildDefaultCategoryPlaylists(languages, moods),
      ...(stored.categoryPlaylists || {})
    };

    return {
      googleClientId: typeof stored.googleClientId === 'string' ? stored.googleClientId : '',
      categories: {
        languages,
        moods
      },
      categoryPlaylists: mergedPlaylists,
      preferences: {
        ...defaults.preferences,
        ...(stored.preferences || {})
      }
    };
  }

  async function saveGoogleClientId(clientId) {
    return enqueueWrite(async () => {
      const config = await getConfig();
      config.googleClientId = typeof clientId === 'string' ? clientId.trim() : '';
      await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      return config;
    });
  }

  async function saveCategoryPlaylists(updatedCategoryPlaylists) {
    return enqueueWrite(async () => {
      const config = await getConfig();
      config.categoryPlaylists = {
        ...config.categoryPlaylists,
        ...updatedCategoryPlaylists
      };
      await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      return config;
    });
  }

  /**
   * Aggiorna il nome playlist associato a una categoria.
   * Se il nome cambia rispetto al precedente, azzera l'ID collegato per evitare incoerenze.
   */
  async function updateCategoryPlaylistName(category, newPlaylistName) {
    const trimmed = typeof newPlaylistName === 'string' ? newPlaylistName.trim() : '';
    if (!trimmed) {
      return { ok: false, error: 'Il nome della playlist non può essere vuoto.' };
    }
    if (trimmed.length > 150) {
      return { ok: false, error: 'Il nome della playlist non può superare i 150 caratteri (limite YouTube).' };
    }

    return enqueueWrite(async () => {
      const config = await getConfig();
      const current = config.categoryPlaylists[category] || {
        playlistName: category,
        playlistId: null
      };

      const nameChanged = current.playlistName !== trimmed;
      config.categoryPlaylists[category] = {
        playlistName: trimmed,
        playlistId: nameChanged ? null : current.playlistId
      };

      await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      return { ok: true, config };
    });
  }

  /**
   * Azzera il playlistId salvato per una categoria (utile se la playlist è stata eliminata su YouTube).
   */
  async function resetCategoryPlaylistId(category) {
    return enqueueWrite(async () => {
      const config = await getConfig();
      if (config.categoryPlaylists[category]) {
        config.categoryPlaylists[category] = {
          ...config.categoryPlaylists[category],
          playlistId: null
        };
        await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      }
      return config;
    });
  }

  async function ensureInitialized() {
    return enqueueWrite(async () => {
      const existing = await chrome.storage.local.get([
        STORAGE_KEYS.CLASSIFIED_TRACKS,
        STORAGE_KEYS.CONFIG,
        STORAGE_KEYS.OPERATION_QUEUE
      ]);

      const updates = {};

      if (!existing[STORAGE_KEYS.CLASSIFIED_TRACKS]) {
        updates[STORAGE_KEYS.CLASSIFIED_TRACKS] = {};
      }

      if (!existing[STORAGE_KEYS.CONFIG]) {
        updates[STORAGE_KEYS.CONFIG] = createDefaultConfig();
      }

      if (!Array.isArray(existing[STORAGE_KEYS.OPERATION_QUEUE])) {
        updates[STORAGE_KEYS.OPERATION_QUEUE] = [];
      }

      if (Object.keys(updates).length > 0) {
        await chrome.storage.local.set(updates);
      }
    });
  }

  async function addMoodCategory(rawName) {
    const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
    if (!trimmed) {
      return { ok: false, error: 'Inserisci un nome valido per la categoria mood.' };
    }
    if (trimmed.length > 32) {
      return { ok: false, error: 'Il nome del mood non può superare i 32 caratteri.' };
    }

    return enqueueWrite(async () => {
      const config = await getConfig();
      const exists = config.categories.moods.some(
        (m) => m.toLowerCase() === trimmed.toLowerCase()
      );

      if (exists) {
        return { ok: false, error: `La categoria "${trimmed}" è già presente.` };
      }

      config.categories.moods.push(trimmed);
      if (!config.categoryPlaylists[trimmed]) {
        config.categoryPlaylists[trimmed] = {
          playlistName: trimmed,
          playlistId: null
        };
      }

      await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      return { ok: true, config };
    });
  }

  async function removeMoodCategory(moodName) {
    return enqueueWrite(async () => {
      const config = await getConfig();
      if (config.categories.moods.length <= 1) {
        return { ok: false, error: 'Deve rimanere almeno una categoria mood disponibile.' };
      }

      config.categories.moods = config.categories.moods.filter((m) => m !== moodName);
      await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      return { ok: true, config };
    });
  }

  async function resetDefaultMoods() {
    return enqueueWrite(async () => {
      const config = await getConfig();
      config.categories.moods = [...DEFAULT_MOODS];
      for (const mood of DEFAULT_MOODS) {
        if (!config.categoryPlaylists[mood]) {
          config.categoryPlaylists[mood] = {
            playlistName: mood,
            playlistId: null
          };
        }
      }
      await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
      return config;
    });
  }

  async function getClassifiedTracks() {
    const result = await chrome.storage.local.get(STORAGE_KEYS.CLASSIFIED_TRACKS);
    return result[STORAGE_KEYS.CLASSIFIED_TRACKS] || {};
  }

  async function isTrackClassified(videoId) {
    if (!videoId) return false;
    const tracks = await getClassifiedTracks();
    return Boolean(tracks[videoId]);
  }

  async function getClassifiedTrack(videoId) {
    if (!videoId) return null;
    const tracks = await getClassifiedTracks();
    return tracks[videoId] || null;
  }

  async function saveClassifiedTrack(trackData) {
    return enqueueWrite(async () => {
      const tracks = await getClassifiedTracks();
      const existing = tracks[trackData.videoId] || {};

      const record = {
        id: trackData.videoId,
        title: trackData.title,
        artist: trackData.artist || 'Artista sconosciuto',
        language: trackData.language || null,
        moods: Array.isArray(trackData.moods) ? [...trackData.moods] : [],
        classifiedAt: trackData.classifiedAt || new Date().toISOString(),
        youtubeSync: trackData.youtubeSync || existing.youtubeSync || {
          status: 'pending',
          syncedAt: null,
          playlists: [],
          errors: []
        }
      };

      tracks[record.id] = record;
      await chrome.storage.local.set({
        [STORAGE_KEYS.CLASSIFIED_TRACKS]: tracks
      });

      return record;
    });
  }

  async function updateTrackSyncStatus(videoId, youtubeSync) {
    return enqueueWrite(async () => {
      const tracks = await getClassifiedTracks();
      if (!tracks[videoId]) return null;

      tracks[videoId] = {
        ...tracks[videoId],
        youtubeSync
      };

      await chrome.storage.local.set({
        [STORAGE_KEYS.CLASSIFIED_TRACKS]: tracks
      });

      return tracks[videoId];
    });
  }

  async function removeClassifiedTrack(videoId) {
    return enqueueWrite(async () => {
      const tracks = await getClassifiedTracks();
      if (tracks[videoId]) {
        delete tracks[videoId];
        await chrome.storage.local.set({
          [STORAGE_KEYS.CLASSIFIED_TRACKS]: tracks
        });
      }
    });
  }

  // =========================================================================
  // Gestione Coda Operazioni (Fase 5)
  // =========================================================================

  async function getOperationQueue() {
    const result = await chrome.storage.local.get(STORAGE_KEYS.OPERATION_QUEUE);
    return Array.isArray(result[STORAGE_KEYS.OPERATION_QUEUE])
      ? result[STORAGE_KEYS.OPERATION_QUEUE]
      : [];
  }

  /**
   * Inserisce in coda una o più operazioni di inserimento brano-categoria,
   * evitando voci duplicate per la stessa coppia (videoId, category).
   * @param {Array<Object>} newItems
   * @returns {Promise<Array<Object>>}
   */
  async function enqueueOperations(newItems) {
    return enqueueWrite(async () => {
      const queue = await getOperationQueue();
      const nowIso = new Date().toISOString();

      for (const item of newItems) {
        const opId = `${item.videoId}::${item.category}`;
        const existingIndex = queue.findIndex((q) => q.id === opId);

        if (existingIndex >= 0) {
          // Aggiorna l'operazione esistente riportandola in attesa immediata
          queue[existingIndex] = {
            ...queue[existingIndex],
            title: item.title,
            artist: item.artist,
            playlistName: item.playlistName,
            playlistId: item.playlistId || queue[existingIndex].playlistId || null,
            status: 'pending',
            nextRetryAt: nowIso,
            updatedAt: nowIso
          };
        } else {
          queue.push({
            id: opId,
            videoId: item.videoId,
            title: item.title,
            artist: item.artist || 'Artista sconosciuto',
            category: item.category,
            playlistName: item.playlistName || item.category,
            playlistId: item.playlistId || null,
            status: 'pending', // 'pending' | 'retrying' | 'failed'
            attempts: 0,
            lastError: null,
            errorType: null,
            nextRetryAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso
          });
        }
      }

      await chrome.storage.local.set({
        [STORAGE_KEYS.OPERATION_QUEUE]: queue
      });

      return queue;
    });
  }

  /**
   * Aggiorna lo stato di una singola operazione nella coda.
   */
  async function updateQueueItem(opId, patch) {
    return enqueueWrite(async () => {
      const queue = await getOperationQueue();
      const idx = queue.findIndex((item) => item.id === opId);
      if (idx === -1) return null;

      queue[idx] = {
        ...queue[idx],
        ...patch,
        updatedAt: new Date().toISOString()
      };

      await chrome.storage.local.set({
        [STORAGE_KEYS.OPERATION_QUEUE]: queue
      });

      return queue[idx];
    });
  }

  /**
   * Rimuove un'operazione completata o scartata dalla coda.
   */
  async function removeQueueItem(opId) {
    return enqueueWrite(async () => {
      const queue = await getOperationQueue();
      const filtered = queue.filter((item) => item.id !== opId);
      await chrome.storage.local.set({
        [STORAGE_KEYS.OPERATION_QUEUE]: filtered
      });
      return filtered;
    });
  }

  /**
   * Rimuove tutte le operazioni in coda relative a un brano
   * (usato quando l'utente elimina la classificazione).
   */
  async function removeQueueItemsForVideo(videoId) {
    return enqueueWrite(async () => {
      const queue = await getOperationQueue();
      const filtered = queue.filter((item) => item.videoId !== videoId);
      if (filtered.length !== queue.length) {
        await chrome.storage.local.set({
          [STORAGE_KEYS.OPERATION_QUEUE]: filtered
        });
      }
      return filtered;
    });
  }

  /**
   * Azzera il timer di backoff di tutte le operazioni in coda per ritentarle subito.
   */
  async function resetQueueTimersForImmediateRetry() {
    return enqueueWrite(async () => {
      const queue = await getOperationQueue();
      const nowIso = new Date().toISOString();
      const updated = queue.map((item) => ({
        ...item,
        status: 'pending',
        nextRetryAt: nowIso,
        updatedAt: nowIso
      }));

      await chrome.storage.local.set({
        [STORAGE_KEYS.OPERATION_QUEUE]: updated
      });
      return updated;
    });
  }

  // =========================================================================
  // Autenticazione Google e Stato Sessione
  // =========================================================================

  /**
   * Sicurezza: il token di accesso NON viene mai scritto in chrome.storage.local
   * (accessibile anche dai content script in esecuzione su music.youtube.com).
   * Viene conservato solo in chrome.storage.session, che per impostazione predefinita
   * è accessibile esclusivamente ai contesti fidati (service worker, popup, opzioni)
   * e viene svuotato alla chiusura del browser. In local restano solo i metadati
   * non sensibili (stato collegamento, nome canale).
   */
  function getSessionArea() {
    try {
      return chrome.storage?.session || null;
    } catch {
      return null;
    }
  }

  async function getGoogleAuth() {
    const result = await chrome.storage.local.get(STORAGE_KEYS.GOOGLE_AUTH);
    const meta = result[STORAGE_KEYS.GOOGLE_AUTH] || null;
    if (!meta) return null;

    const { accessToken: _legacyToken, expiresAt: _legacyExp, ...safeMeta } = meta;
    const session = getSessionArea();
    if (!session) {
      return safeMeta;
    }

    try {
      const tokenResult = await session.get(STORAGE_KEYS.GOOGLE_TOKEN);
      const tokenData = tokenResult[STORAGE_KEYS.GOOGLE_TOKEN] || null;
      return {
        ...safeMeta,
        accessToken: tokenData?.accessToken || null,
        expiresAt: tokenData?.expiresAt || null
      };
    } catch {
      // Contesto non fidato (es. content script): nessun accesso al token
      return safeMeta;
    }
  }

  async function setGoogleAuth(authData) {
    const { accessToken, expiresAt, ...meta } = authData || {};
    await chrome.storage.local.set({
      [STORAGE_KEYS.GOOGLE_AUTH]: meta
    });

    const session = getSessionArea();
    if (session && accessToken) {
      await session.set({
        [STORAGE_KEYS.GOOGLE_TOKEN]: { accessToken, expiresAt: expiresAt || null }
      });
    }
  }

  async function clearGoogleAuth() {
    await chrome.storage.local.remove(STORAGE_KEYS.GOOGLE_AUTH);
    const session = getSessionArea();
    if (session) {
      try {
        await session.remove(STORAGE_KEYS.GOOGLE_TOKEN);
      } catch {
        // Ignora se il contesto non ha accesso a storage.session
      }
    }
  }

  /**
   * Migrazione dalle versioni precedenti: sposta un eventuale token salvato
   * in chrome.storage.local verso chrome.storage.session e lo rimuove da local.
   * Da invocare solo dal service worker.
   */
  async function migrateLegacyAuthToken() {
    const result = await chrome.storage.local.get(STORAGE_KEYS.GOOGLE_AUTH);
    const stored = result[STORAGE_KEYS.GOOGLE_AUTH];
    if (stored && (stored.accessToken || stored.expiresAt)) {
      await setGoogleAuth(stored);
    }
  }

  async function setCurrentTrackState(trackState) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.CURRENT_TRACK]: trackState
    });
  }

  async function getCurrentTrackState() {
    const result = await chrome.storage.local.get(STORAGE_KEYS.CURRENT_TRACK);
    return result[STORAGE_KEYS.CURRENT_TRACK] || null;
  }

  async function appendDetectionLog(entry) {
    return enqueueWrite(async () => {
      const result = await chrome.storage.local.get(STORAGE_KEYS.DETECTION_LOG);
      const currentLog = Array.isArray(result[STORAGE_KEYS.DETECTION_LOG])
        ? result[STORAGE_KEYS.DETECTION_LOG]
        : [];

      const updatedLog = [entry, ...currentLog].slice(0, MAX_LOG_ENTRIES);
      await chrome.storage.local.set({
        [STORAGE_KEYS.DETECTION_LOG]: updatedLog
      });
    });
  }

  async function getDetectionLog() {
    const result = await chrome.storage.local.get(STORAGE_KEYS.DETECTION_LOG);
    return Array.isArray(result[STORAGE_KEYS.DETECTION_LOG])
      ? result[STORAGE_KEYS.DETECTION_LOG]
      : [];
  }

  async function clearDetectionLog() {
    await chrome.storage.local.set({
      [STORAGE_KEYS.DETECTION_LOG]: []
    });
  }

  root.YTMClassifier.Storage = {
    STORAGE_KEYS,
    DEFAULT_LANGUAGES,
    DEFAULT_MOODS,
    ensureInitialized,
    getConfig,
    saveGoogleClientId,
    saveCategoryPlaylists,
    updateCategoryPlaylistName,
    resetCategoryPlaylistId,
    addMoodCategory,
    removeMoodCategory,
    resetDefaultMoods,
    getClassifiedTracks,
    isTrackClassified,
    getClassifiedTrack,
    saveClassifiedTrack,
    updateTrackSyncStatus,
    removeClassifiedTrack,
    getOperationQueue,
    enqueueOperations,
    updateQueueItem,
    removeQueueItem,
    removeQueueItemsForVideo,
    resetQueueTimersForImmediateRetry,
    getGoogleAuth,
    setGoogleAuth,
    clearGoogleAuth,
    migrateLegacyAuthToken,
    setCurrentTrackState,
    getCurrentTrackState,
    appendDetectionLog,
    getDetectionLog,
    clearDetectionLog
  };
})();