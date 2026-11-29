/**
 * Modulo di integrazione con Google OAuth 2.0 e YouTube Data API v3 (Fase 5).
 * Include:
 * - Controllo preventivo duplicati nella playlist (playlistItems.list con playlistId + videoId)
 * - Risoluzione e creazione sicura delle playlist tramite ID
 * - Coda operazioni persistente con retry automatico e backoff esponenziale
 * - Classificazione granulare degli errori (auth, quota, rete, brano non valido, playlist mancante)
 */
(function () {
  'use strict';

  const root = typeof globalThis !== 'undefined' ? globalThis : self;
  root.YTMClassifier = root.YTMClassifier || {};

  const { Storage } = root.YTMClassifier;

  const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
  const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
  const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
  const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube';
  const RETRY_ALARM_NAME = 'ytm_retry_queue_alarm';
  const CLIENT_ID_REGEX = /^[a-z0-9-]+\.apps\.googleusercontent\.com$/i;

  let isProcessingQueue = false;

  function getRedirectUri() {
    return chrome.identity.getRedirectURL();
  }

  function buildAuthUrl(clientId, interactive) {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri(),
      response_type: 'token',
      scope: YOUTUBE_SCOPE,
      include_granted_scopes: 'true',
      prompt: interactive ? 'select_account consent' : 'none'
    });
    return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  }

  function parseOAuthCallback(callbackUrl) {
    const parsedUrl = new URL(callbackUrl);
    const hashParams = new URLSearchParams(parsedUrl.hash.replace(/^#/, ''));

    const error = hashParams.get('error');
    if (error) {
      throw new Error(`Autorizzazione Google negata: ${error}`);
    }

    const accessToken = hashParams.get('access_token');
    if (!accessToken) {
      throw new Error('Token di accesso non ricevuto da Google.');
    }

    const expiresInSec = parseInt(hashParams.get('expires_in') || '3600', 10);
    const expiresAt = Date.now() + Math.max(expiresInSec, 60) * 1000;

    return { accessToken, expiresAt };
  }

  /**
   * Classifica gli errori di rete o YouTube Data API v3 per decidere la strategia di retry.
   * @param {any} error
   * @returns {{type: string, retryable: boolean, backoffMs: number, userMessage: string}}
   */
  function classifyApiError(error) {
    const status = error?.status || 0;
    const reason = (error?.reason || '').toLowerCase();
    const msg = (error?.message || 'Errore sconosciuto').toLowerCase();

    if (error?.code === 'AUTH_NOT_CONNECTED' || status === 401 || reason === 'autherror') {
      return {
        type: 'auth_required',
        retryable: true,
        backoffMs: 5 * 60 * 1000,
        userMessage: 'Sessione Google non attiva o scaduta. Ricollega l’account.'
      };
    }

    if (
      status === 429 ||
      reason === 'quotaexceeded' ||
      reason === 'dailylimitexceeded' ||
      reason === 'ratelimitexceeded' ||
      msg.includes('quota')
    ) {
      return {
        type: 'quota_exceeded',
        retryable: true,
        backoffMs: 60 * 60 * 1000, // 60 minuti
        userMessage: 'Limite di quota YouTube API raggiunto. Nuovo tentativo programmato.'
      };
    }

    if (reason === 'playlistnotfound' || (status === 404 && msg.includes('playlist'))) {
      return {
        type: 'playlist_not_found',
        retryable: true,
        backoffMs: 15 * 1000, // Riprova quasi subito ricreando la playlist
        userMessage: 'Playlist non trovata su YouTube (verrà ricreata automaticamente).'
      };
    }

    if (
      reason === 'videonotfound' ||
      reason === 'invalidvideoid' ||
      (status === 404 && msg.includes('video')) ||
      (status === 400 && msg.includes('video'))
    ) {
      return {
        type: 'invalid_track',
        retryable: false,
        backoffMs: 0,
        userMessage: 'Brano non compatibile con YouTube Data API (es. caricamento locale o rimosso).'
      };
    }

    if (status === 403) {
      return {
        type: 'forbidden',
        retryable: false,
        backoffMs: 0,
        userMessage: `Permesso negato da YouTube API (${error.message}).`
      };
    }

    if (status === 0 || error instanceof TypeError || msg.includes('failed to fetch') || msg.includes('network')) {
      return {
        type: 'network_error',
        retryable: true,
        backoffMs: 60 * 1000,
        userMessage: 'Errore di connessione di rete. Nuovo tentativo automatico.'
      };
    }

    return {
      type: 'transient_error',
      retryable: true,
      backoffMs: 2 * 60 * 1000,
      userMessage: `Errore temporaneo API (${error.message}). Nuovo tentativo programmato.`
    };
  }

  /**
   * Esegue una richiesta autenticata verso YouTube Data API v3.
   */
  async function youtubeFetch(accessToken, path, options = {}) {
    const url = `${YOUTUBE_API_BASE}${path}`;
    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          ...(options.headers || {})
        }
      });
    } catch (networkErr) {
      const err = new Error('Errore di rete durante la chiamata a YouTube API.');
      err.status = 0;
      err.cause = networkErr;
      throw err;
    }

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!response.ok) {
      const apiReason = data?.error?.errors?.[0]?.reason || '';
      const apiMessage = data?.error?.message || `HTTP ${response.status}`;
      const err = new Error(apiMessage);
      err.status = response.status;
      err.reason = apiReason;
      throw err;
    }

    return data;
  }

  async function fetchConnectedChannelInfo(accessToken) {
    try {
      const data = await youtubeFetch(accessToken, '/channels?part=snippet&mine=true');
      const channel = Array.isArray(data.items) && data.items.length > 0 ? data.items[0] : null;
      if (channel) {
        return {
          channelId: channel.id,
          channelTitle: channel.snippet?.title || 'Canale YouTube Music'
        };
      }
      return { channelId: null, channelTitle: 'Account Google collegato' };
    } catch {
      return { channelId: null, channelTitle: 'Account Google collegato' };
    }
  }

  async function connectGoogleAccount(rawClientId) {
    const config = await Storage.getConfig();
    const clientId = (rawClientId || config.googleClientId || '').trim();

    if (!clientId) {
      throw new Error('Inserisci prima il tuo Google OAuth Client ID nelle impostazioni.');
    }

    if (!CLIENT_ID_REGEX.test(clientId)) {
      throw new Error('Client ID non valido: deve terminare con ".apps.googleusercontent.com".');
    }

    if (rawClientId) {
      await Storage.saveGoogleClientId(clientId);
    }

    const authUrl = buildAuthUrl(clientId, true);
    const redirectResponseUrl = await chrome.identity.launchWebAuthFlow({
      url: authUrl,
      interactive: true
    });

    if (!redirectResponseUrl) {
      throw new Error('Flusso di autenticazione interrotto.');
    }

    const { accessToken, expiresAt } = parseOAuthCallback(redirectResponseUrl);
    const channelInfo = await fetchConnectedChannelInfo(accessToken);

    const authState = {
      connected: true,
      accessToken,
      expiresAt,
      channelId: channelInfo.channelId,
      channelTitle: channelInfo.channelTitle,
      connectedAt: new Date().toISOString()
    };

    await Storage.setGoogleAuth(authState);

    // Al collegamento dell'account elabora subito eventuali operazioni in coda
    await Storage.resetQueueTimersForImmediateRetry();
    processOperationQueue(true).catch(() => {});

    return authState;
  }

  async function disconnectGoogleAccount() {
    const auth = await Storage.getGoogleAuth();
    if (auth?.accessToken) {
      try {
        // Il token viaggia nel corpo della richiesta (non nell'URL) per non finire nei log
        await fetch(GOOGLE_REVOKE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: auth.accessToken }).toString()
        });
      } catch {
        // Ignora errori se il token è già scaduto
      }
    }
    await Storage.clearGoogleAuth();
  }

  async function getValidAccessToken() {
    const auth = await Storage.getGoogleAuth();
    if (!auth || !auth.connected) {
      const err = new Error('Account Google non collegato.');
      err.code = 'AUTH_NOT_CONNECTED';
      err.status = 401;
      throw err;
    }

    // Il token vive in chrome.storage.session: dopo un riavvio del browser manca
    // e viene rinnovato in modo silenzioso (prompt=none) se la sessione Google è attiva.
    if (auth.accessToken && auth.expiresAt && Date.now() < auth.expiresAt - 60000) {
      return auth.accessToken;
    }

    const config = await Storage.getConfig();
    if (!config.googleClientId) {
      const err = new Error('Client ID OAuth mancante. Ricollega l’account Google.');
      err.code = 'AUTH_NOT_CONNECTED';
      err.status = 401;
      throw err;
    }

    try {
      const silentUrl = buildAuthUrl(config.googleClientId, false);
      const callbackUrl = await chrome.identity.launchWebAuthFlow({
        url: silentUrl,
        interactive: false
      });

      const refreshed = parseOAuthCallback(callbackUrl);
      await Storage.setGoogleAuth({
        ...auth,
        accessToken: refreshed.accessToken,
        expiresAt: refreshed.expiresAt
      });
      return refreshed.accessToken;
    } catch {
      const err = new Error('Sessione Google scaduta. Ricollega l’account dalla pagina Configurazione.');
      err.code = 'AUTH_NOT_CONNECTED';
      err.status = 401;
      throw err;
    }
  }

  async function fetchUserPlaylists(accessToken) {
    const playlists = [];
    let pageToken = '';

    do {
      const query = new URLSearchParams({
        part: 'snippet,status',
        mine: 'true',
        maxResults: '50'
      });
      if (pageToken) {
        query.set('pageToken', pageToken);
      }

      const data = await youtubeFetch(accessToken, `/playlists?${query.toString()}`);
      const items = Array.isArray(data.items) ? data.items : [];

      for (const item of items) {
        playlists.push({
          id: item.id,
          title: (item.snippet?.title || '').trim(),
          privacyStatus: item.status?.privacyStatus || 'private'
        });
      }

      pageToken = data.nextPageToken || '';
    } while (pageToken);

    return playlists;
  }

  async function createPlaylist(accessToken, title) {
    const body = {
      snippet: {
        title,
        description: `Playlist "${title}" creata automaticamente da YouTube Music Classifier.`
      },
      status: {
        privacyStatus: 'private'
      }
    };

    const created = await youtubeFetch(accessToken, '/playlists?part=snippet,status', {
      method: 'POST',
      body: JSON.stringify(body)
    });

    return {
      id: created.id,
      title: (created.snippet?.title || title).trim(),
      privacyStatus: created.status?.privacyStatus || 'private'
    };
  }

  /**
   * Verifica preventiva anti-duplicati (Sezione 4 & 11):
   * controlla tramite playlistItems.list (filtro playlistId + videoId, costo 1 unità)
   * se il brano è già presente nella playlist prima di effettuare l'inserimento.
   *
   * @param {string} accessToken
   * @param {string} playlistId
   * @param {string} videoId
   * @returns {Promise<boolean>}
   */
  async function isTrackAlreadyInPlaylist(accessToken, playlistId, videoId) {
    const query = new URLSearchParams({
      part: 'id',
      playlistId,
      videoId,
      maxResults: '1'
    });

    const data = await youtubeFetch(accessToken, `/playlistItems?${query.toString()}`);
    return Array.isArray(data.items) && data.items.length > 0;
  }

  async function addTrackToPlaylist(accessToken, playlistId, videoId) {
    const body = {
      snippet: {
        playlistId,
        resourceId: {
          kind: 'youtube#video',
          videoId
        }
      }
    };

    return youtubeFetch(accessToken, '/playlistItems?part=snippet', {
      method: 'POST',
      body: JSON.stringify(body)
    });
  }

  async function verifyTrackCompatibility(videoId) {
    if (!videoId) {
      return {
        compatible: false,
        reason: 'Nessun brano attivo rilevato su YouTube Music.'
      };
    }

    const accessToken = await getValidAccessToken();
    const query = new URLSearchParams({
      part: 'snippet,status',
      id: videoId
    });

    const data = await youtubeFetch(accessToken, `/videos?${query.toString()}`);
    const item = Array.isArray(data.items) && data.items.length > 0 ? data.items[0] : null;

    if (!item) {
      return {
        compatible: false,
        videoId,
        reason: 'ID non trovato su YouTube Data API v3 (es. brano caricato localmente o contenuto non indicizzato).'
      };
    }

    return {
      compatible: true,
      videoId,
      apiTitle: item.snippet?.title || '',
      channelTitle: item.snippet?.channelTitle || '',
      privacyStatus: item.status?.privacyStatus || 'unknown',
      embeddable: Boolean(item.status?.embeddable)
    };
  }

  /**
   * Pianifica un allarme MV3 (chrome.alarms) per elaborare le operazioni ritentabili in coda.
   */
  async function scheduleNextRetryAlarm() {
    if (!chrome.alarms) return;

    const queue = await Storage.getOperationQueue();
    const retryableItems = queue.filter(
      (item) => item.status === 'pending' || item.status === 'retrying'
    );

    if (retryableItems.length === 0) {
      await chrome.alarms.clear(RETRY_ALARM_NAME);
      return;
    }

    const earliestTimestamp = retryableItems.reduce((minTs, item) => {
      const ts = item.nextRetryAt ? new Date(item.nextRetryAt).getTime() : Date.now();
      return Math.min(minTs, ts);
    }, Infinity);

    // Chrome richiede almeno ~1 minuto per gli allarmi periodici/differiti in produzione
    const targetWhen = Math.max(Date.now() + 30 * 1000, earliestTimestamp);
    await chrome.alarms.create(RETRY_ALARM_NAME, { when: targetWhen });
  }

  /**
   * Aggiorna lo stato youtubeSync riepilogativo sul record del brano classificato
   * combinando le operazioni già completate con eventuali operazioni ancora in coda.
   */
  async function refreshTrackSyncSummary(videoId, completedEntry = null) {
    const [track, queue] = await Promise.all([
      Storage.getClassifiedTrack(videoId),
      Storage.getOperationQueue()
    ]);

    if (!track) return null;

    const existingPlaylists = Array.isArray(track.youtubeSync?.playlists)
      ? [...track.youtubeSync.playlists]
      : [];

    if (completedEntry) {
      const idx = existingPlaylists.findIndex((p) => p.category === completedEntry.category);
      if (idx >= 0) {
        existingPlaylists[idx] = completedEntry;
      } else {
        existingPlaylists.push(completedEntry);
      }
    }

    const pendingForTrack = queue.filter((q) => q.videoId === videoId);
    const errors = pendingForTrack
      .map((q) => (q.lastError ? `${q.playlistName}: ${q.lastError}` : null))
      .filter(Boolean);

    let status = 'synced';
    if (pendingForTrack.length > 0) {
      const hasAuthIssue = pendingForTrack.some((q) => q.errorType === 'auth_required');
      const hasFailedOnly = pendingForTrack.every((q) => q.status === 'failed');
      if (existingPlaylists.length > 0) {
        status = 'partial';
      } else if (hasAuthIssue) {
        status = 'not_connected';
      } else if (hasFailedOnly) {
        status = 'error';
      } else {
        status = 'queued';
      }
    }

    const updatedSync = {
      status,
      syncedAt: existingPlaylists.length > 0 ? new Date().toISOString() : track.youtubeSync?.syncedAt || null,
      playlists: existingPlaylists,
      errors
    };

    await Storage.updateTrackSyncStatus(videoId, updatedSync);
    return updatedSync;
  }

  /**
   * Accoda le operazioni per lingua e mood selezionati e avvia subito l'elaborazione.
   * Garantisce che la classificazione non vada mai persa in caso di errore o disconnessione.
   */
  async function enqueueAndProcessClassification(classificationRecord) {
    const videoId = classificationRecord.id || classificationRecord.videoId;
    const rawCategories = [
      classificationRecord.language,
      ...(Array.isArray(classificationRecord.moods) ? classificationRecord.moods : [])
    ].filter(Boolean);

    const targetCategories = Array.from(new Set(rawCategories));
    const config = await Storage.getConfig();

    const itemsToEnqueue = targetCategories.map((category) => {
      const mapping = config.categoryPlaylists[category] || {
        playlistName: category,
        playlistId: null
      };
      return {
        videoId,
        title: classificationRecord.title,
        artist: classificationRecord.artist,
        category,
        playlistName: mapping.playlistName || category,
        playlistId: mapping.playlistId || null
      };
    });

    await Storage.enqueueOperations(itemsToEnqueue);
    await refreshTrackSyncSummary(videoId);
    await processOperationQueue(true);

    const updatedTrack = await Storage.getClassifiedTrack(videoId);
    return updatedTrack?.youtubeSync || { status: 'queued', playlists: [], errors: [] };
  }

  /**
   * Elabora la coda delle operazioni pendenti / ritentabili:
   * 1. Risolve le playlist tramite ID (o nome se l'ID non è ancora salvato), creando quelle mancanti.
   * 2. Verifica se il brano è già presente nella playlist (anti-duplicati).
   * 3. Esegue playlistItems.insert e rimuove l'elemento dalla coda.
   * 4. In caso di errore, applica backoff esponenziale e pianifica il retry tramite chrome.alarms.
   *
   * @param {boolean} [forceAllDue=false] Se true, elabora anche gli elementi con nextRetryAt nel futuro
   * @returns {Promise<{processed: number, remaining: number}>}
   */
  async function processOperationQueue(forceAllDue = false) {
    if (isProcessingQueue) {
      const q = await Storage.getOperationQueue();
      return { processed: 0, remaining: q.length };
    }

    isProcessingQueue = true;
    let processedCount = 0;

    try {
      const queue = await Storage.getOperationQueue();
      if (queue.length === 0) {
        return { processed: 0, remaining: 0 };
      }

      const now = Date.now();
      const dueItems = queue.filter((item) => {
        if (item.status === 'failed' && !forceAllDue) return false;
        if (forceAllDue) return true;
        const dueTime = item.nextRetryAt ? new Date(item.nextRetryAt).getTime() : 0;
        return dueTime <= now;
      });

      if (dueItems.length === 0) {
        await scheduleNextRetryAlarm();
        return { processed: 0, remaining: queue.length };
      }

      // Verifica connessione/token prima di interrogare le playlist
      let accessToken;
      try {
        accessToken = await getValidAccessToken();
      } catch (authError) {
        const classified = classifyApiError(authError);
        for (const item of dueItems) {
          await Storage.updateQueueItem(item.id, {
            status: 'pending',
            lastError: classified.userMessage,
            errorType: classified.type,
            nextRetryAt: new Date(Date.now() + classified.backoffMs).toISOString()
          });
          await refreshTrackSyncSummary(item.videoId);
        }
        await scheduleNextRetryAlarm();
        const remainingQueue = await Storage.getOperationQueue();
        return { processed: 0, remaining: remainingQueue.length };
      }

      // Carica una sola volta le playlist dell'utente per l'intero batch (1 unità quota)
      let remotePlaylists = null;
      let remoteById = null;
      let remoteByLowerTitle = null;

      async function ensureRemotePlaylistsLoaded() {
        if (remotePlaylists) return;
        remotePlaylists = await fetchUserPlaylists(accessToken);
        remoteById = new Map(remotePlaylists.map((p) => [p.id, p]));
        remoteByLowerTitle = new Map(
          remotePlaylists.map((p) => [p.title.toLowerCase(), p])
        );
      }

      for (const item of dueItems) {
        try {
          const config = await Storage.getConfig();
          const mapping = config.categoryPlaylists[item.category] || {
            playlistName: item.playlistName || item.category,
            playlistId: item.playlistId || null
          };
          const expectedName = (mapping.playlistName || item.playlistName || item.category).trim();

          let resolvedPlaylistId = mapping.playlistId || item.playlistId || null;
          let resolvedPlaylistTitle = expectedName;
          let createdNow = false;

          // Se non abbiamo ancora un playlistId salvato, risolviamolo dalle playlist remote o creiamolo
          if (!resolvedPlaylistId) {
            await ensureRemotePlaylistsLoaded();

            let matched = remoteByLowerTitle.get(expectedName.toLowerCase()) || null;
            if (!matched) {
              matched = await createPlaylist(accessToken, expectedName);
              remotePlaylists.push(matched);
              remoteById.set(matched.id, matched);
              remoteByLowerTitle.set(matched.title.toLowerCase(), matched);
              createdNow = true;
            }

            resolvedPlaylistId = matched.id;
            resolvedPlaylistTitle = matched.title;

            await Storage.saveCategoryPlaylists({
              [item.category]: {
                playlistName: expectedName,
                playlistId: resolvedPlaylistId
              }
            });
          }

          // Controllo anti-duplicati prima dell'inserimento (1 unità quota),
          // superfluo se la playlist è stata appena creata (è sicuramente vuota)
          const alreadyPresent = createdNow
            ? false
            : await isTrackAlreadyInPlaylist(accessToken, resolvedPlaylistId, item.videoId);

          if (!alreadyPresent) {
            await addTrackToPlaylist(accessToken, resolvedPlaylistId, item.videoId);
          }

          // Operazione riuscita: rimuovi dalla coda e aggiorna stato brano
          await Storage.removeQueueItem(item.id);
          await refreshTrackSyncSummary(item.videoId, {
            category: item.category,
            playlistId: resolvedPlaylistId,
            playlistName: resolvedPlaylistTitle,
            createdNow,
            alreadyExisted: alreadyPresent,
            added: true
          });

          processedCount += 1;
        } catch (opError) {
          const info = classifyApiError(opError);
          const nextAttempts = (item.attempts || 0) + 1;

          // Se la playlist salvata è stata eliminata dall'utente su YouTube, azzera l'ID locale
          if (info.type === 'playlist_not_found') {
            await Storage.resetCategoryPlaylistId(item.category);
            remotePlaylists = null;
          }

          // Backoff esponenziale (1m, 2m, 4m, 8m, max 30m) per errori ritentabili
          const expFactor = Math.min(Math.pow(2, nextAttempts - 1), 30);
          const computedBackoff = info.type === 'quota_exceeded' || info.type === 'playlist_not_found'
            ? info.backoffMs
            : info.backoffMs * expFactor;

          await Storage.updateQueueItem(item.id, {
            playlistId: info.type === 'playlist_not_found' ? null : item.playlistId,
            status: info.retryable ? 'retrying' : 'failed',
            attempts: nextAttempts,
            lastError: info.userMessage,
            errorType: info.type,
            nextRetryAt: info.retryable
              ? new Date(Date.now() + computedBackoff).toISOString()
              : null
          });

          await refreshTrackSyncSummary(item.videoId);
        }
      }

      await scheduleNextRetryAlarm();
      const remaining = await Storage.getOperationQueue();
      return { processed: processedCount, remaining: remaining.length };
    } finally {
      isProcessingQueue = false;
    }
  }

  root.YTMClassifier.YouTubeAPI = {
    RETRY_ALARM_NAME,
    getRedirectUri,
    connectGoogleAccount,
    disconnectGoogleAccount,
    getValidAccessToken,
    fetchUserPlaylists,
    createPlaylist,
    isTrackAlreadyInPlaylist,
    addTrackToPlaylist,
    verifyTrackCompatibility,
    enqueueAndProcessClassification,
    processOperationQueue,
    scheduleNextRetryAlarm,
    refreshTrackSyncSummary
  };
})();