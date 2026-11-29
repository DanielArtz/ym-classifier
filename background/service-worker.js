/**
 * Background Service Worker (Manifest V3).
 * Gestisce:
 * - Inizializzazione storage e badge
 * - Autenticazione OAuth 2.0 con Google
 * - Coda operazioni persistente con retry automatici tramite chrome.alarms
 * - Prevenzione duplicati e sincronizzazione playlist YouTube Music
 *
 * Sicurezza:
 * - Ogni messaggio viene accettato solo se proviene da questa stessa estensione.
 * - I content script (che girano su music.youtube.com, contesto meno fidato) possono
 *   inviare solo un sottoinsieme ristretto di messaggi, con payload validati.
 * - Le operazioni amministrative (OAuth, coda, configurazione) sono riservate
 *   alle pagine dell'estensione (popup e opzioni).
 * - Tutte le scritture su brani, coda e configurazione passano da qui, così sono
 *   serializzate in un unico contesto (niente race condition tra contesti diversi).
 */

importScripts('../scripts/storage.js', '../scripts/youtube-api.js');

const { Storage, YouTubeAPI } = self.YTMClassifier;

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const MAX_TEXT_LENGTH = 300;
const EXTENSION_ORIGIN = chrome.runtime.getURL('').replace(/\/$/, '');

// Messaggi ammessi dal content script su music.youtube.com
const CONTENT_SCRIPT_MESSAGES = new Set([
  'TRACK_DETECTED',
  'CLASSIFY_AND_SYNC_TRACK',
  'PROCESS_QUEUE_NOW'
]);

// Operazioni di configurazione invocabili dalle pagine dell'estensione
const CONFIG_ACTIONS = {
  addMoodCategory: (args) => Storage.addMoodCategory(args[0]),
  removeMoodCategory: (args) => Storage.removeMoodCategory(args[0]),
  resetDefaultMoods: () => Storage.resetDefaultMoods(),
  updateCategoryPlaylistName: (args) => Storage.updateCategoryPlaylistName(args[0], args[1]),
  resetCategoryPlaylistId: (args) => Storage.resetCategoryPlaylistId(args[0])
};

// Il token OAuth in storage.session deve restare accessibile solo ai contesti fidati
if (chrome.storage.session?.setAccessLevel) {
  chrome.storage.session
    .setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    .catch(() => {});
}

function updateActionBadge(isClassified) {
  if (isClassified) {
    chrome.action.setBadgeText({ text: 'OK' });
    chrome.action.setBadgeBackgroundColor({ color: '#1b5e20' });
  } else {
    chrome.action.setBadgeText({ text: 'NEW' });
    chrome.action.setBadgeBackgroundColor({ color: '#0d47a1' });
  }
}

function isFromThisExtension(sender) {
  return Boolean(sender) && sender.id === chrome.runtime.id;
}

function isExtensionPage(sender) {
  if (!isFromThisExtension(sender)) return false;
  try {
    const origin = sender.origin || (sender.url ? new URL(sender.url).origin : '');
    return origin === EXTENSION_ORIGIN;
  } catch {
    return false;
  }
}

function isYouTubeMusicContentScript(sender) {
  if (!isFromThisExtension(sender) || !sender.tab || !sender.url) return false;
  try {
    return new URL(sender.url).origin === 'https://music.youtube.com';
  } catch {
    return false;
  }
}

function sanitizeText(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, MAX_TEXT_LENGTH);
  return trimmed || fallback;
}

function isValidVideoId(videoId) {
  return typeof videoId === 'string' && VIDEO_ID_REGEX.test(videoId);
}

/**
 * Valida e normalizza una classificazione proveniente dal content script:
 * videoId nel formato YouTube, lingua e mood presenti tra le categorie configurate.
 */
async function validateClassification(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Classificazione non valida.');
  }

  const videoId = raw.videoId || raw.id;
  if (!isValidVideoId(videoId)) {
    throw new Error('videoId non valido.');
  }

  const config = await Storage.getConfig();
  const language = typeof raw.language === 'string' ? raw.language : '';
  if (!config.categories.languages.includes(language)) {
    throw new Error('Lingua non riconosciuta.');
  }

  const moods = Array.isArray(raw.moods)
    ? Array.from(new Set(raw.moods.filter((m) => config.categories.moods.includes(m))))
    : [];

  return {
    videoId,
    title: sanitizeText(raw.title, videoId),
    artist: sanitizeText(raw.artist, 'Artista sconosciuto'),
    language,
    moods,
    classifiedAt: new Date().toISOString()
  };
}

async function handleClassifyAndSync(rawPayload) {
  const classification = await validateClassification(rawPayload);
  // Salvataggio locale immediato, prima di qualsiasi chiamata di rete
  const savedRecord = await Storage.saveClassifiedTrack(classification);
  updateActionBadge(true);

  const current = await Storage.getCurrentTrackState();
  if (current?.videoId === savedRecord.id) {
    await Storage.setCurrentTrackState({
      ...current,
      isClassified: true,
      language: savedRecord.language,
      moods: savedRecord.moods,
      classifiedAt: savedRecord.classifiedAt
    });
  }

  return YouTubeAPI.enqueueAndProcessClassification(savedRecord);
}

async function handleResyncTrack(videoId) {
  if (!isValidVideoId(videoId)) {
    throw new Error('videoId non valido.');
  }
  const record = await Storage.getClassifiedTrack(videoId);
  if (!record || !record.language) {
    throw new Error('Brano non classificato.');
  }
  return YouTubeAPI.enqueueAndProcessClassification(record);
}

async function handleRemoveClassifiedTrack(videoId) {
  if (!isValidVideoId(videoId)) {
    throw new Error('videoId non valido.');
  }

  await Storage.removeClassifiedTrack(videoId);
  // Evita che operazioni ancora in coda aggiungano il brano dopo l'eliminazione
  await Storage.removeQueueItemsForVideo(videoId);
  await YouTubeAPI.scheduleNextRetryAlarm();

  const current = await Storage.getCurrentTrackState();
  if (current?.videoId === videoId) {
    await Storage.setCurrentTrackState({
      ...current,
      isClassified: false,
      language: null,
      moods: [],
      classifiedAt: null
    });
    updateActionBadge(false);
  }
}

/**
 * Cancella tutti i dati dell'estensione (diritto alla cancellazione dell'utente):
 * revoca il token Google, svuota storage locale e di sessione, ripristina i default.
 */
async function handleClearAllData() {
  try {
    await YouTubeAPI.disconnectGoogleAccount();
  } catch {
    // Prosegue comunque con la cancellazione locale
  }
  await chrome.storage.local.clear();
  if (chrome.storage.session) {
    await chrome.storage.session.clear();
  }
  await chrome.alarms.clear(YouTubeAPI.RETRY_ALARM_NAME);
  await Storage.ensureInitialized();
  chrome.action.setBadgeText({ text: '' });
}

async function initialize() {
  await Storage.ensureInitialized();
  await Storage.migrateLegacyAuthToken();
}

chrome.runtime.onInstalled.addListener(async () => {
  await initialize();
  await YouTubeAPI.scheduleNextRetryAlarm();
});

chrome.runtime.onStartup.addListener(async () => {
  await initialize();
  chrome.action.setBadgeText({ text: '' });
  // All'avvio del browser elabora eventuali operazioni rimaste in coda
  YouTubeAPI.processOperationQueue(false).catch(() => {});
});

// Listener chrome.alarms per retry automatici anche dopo la sospensione del Service Worker
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === YouTubeAPI.RETRY_ALARM_NAME) {
    YouTubeAPI.processOperationQueue(false).catch(() => {});
  }
});

/**
 * Collega una Promise alla risposta del messaggio con formato uniforme { ok, ...}.
 */
function respond(promise, sendResponse, mapResult) {
  promise
    .then((result) => sendResponse({ ok: true, ...(mapResult ? mapResult(result) : {}) }))
    .catch((error) => sendResponse({ ok: false, error: error?.message || 'Errore sconosciuto' }));
  return true;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  const fromExtensionPage = isExtensionPage(sender);
  const fromContentScript = isYouTubeMusicContentScript(sender);

  if (!fromExtensionPage && !(fromContentScript && CONTENT_SCRIPT_MESSAGES.has(message.type))) {
    sendResponse({ ok: false, error: 'Mittente non autorizzato.' });
    return false;
  }

  switch (message.type) {
    case 'TRACK_DETECTED': {
      if (message.payload) {
        updateActionBadge(Boolean(message.payload.isClassified));
      }
      sendResponse({ ok: true, received: true });
      return false;
    }

    case 'BADGE_REFRESH': {
      if (typeof message.isClassified === 'boolean') {
        updateActionBadge(message.isClassified);
      }
      sendResponse({ ok: true, received: true });
      return false;
    }

    case 'GOOGLE_CONNECT':
      return respond(YouTubeAPI.connectGoogleAccount(message.clientId), sendResponse, (auth) => ({
        auth: { connected: auth.connected, channelTitle: auth.channelTitle }
      }));

    case 'GOOGLE_DISCONNECT':
      return respond(YouTubeAPI.disconnectGoogleAccount(), sendResponse);

    case 'VERIFY_TRACK_COMPATIBILITY': {
      if (!isValidVideoId(message.videoId)) {
        sendResponse({ ok: false, error: 'videoId non valido.' });
        return false;
      }
      return respond(YouTubeAPI.verifyTrackCompatibility(message.videoId), sendResponse, (result) => ({
        result
      }));
    }

    case 'CLASSIFY_AND_SYNC_TRACK':
      return respond(handleClassifyAndSync(message.payload), sendResponse, (syncReport) => ({
        syncReport
      }));

    case 'RESYNC_TRACK':
      return respond(handleResyncTrack(message.videoId), sendResponse, (syncReport) => ({
        syncReport
      }));

    case 'REMOVE_CLASSIFIED_TRACK':
      return respond(handleRemoveClassifiedTrack(message.videoId), sendResponse);

    case 'PROCESS_QUEUE_NOW':
      return respond(
        Storage.resetQueueTimersForImmediateRetry().then(() => YouTubeAPI.processOperationQueue(true)),
        sendResponse,
        (summary) => ({ summary })
      );

    case 'RETRY_SINGLE_QUEUE_ITEM':
      return respond(
        Storage.updateQueueItem(String(message.opId || ''), {
          status: 'pending',
          nextRetryAt: new Date().toISOString()
        }).then(() => YouTubeAPI.processOperationQueue(true)),
        sendResponse,
        (summary) => ({ summary })
      );

    case 'REMOVE_QUEUE_ITEM': {
      const videoId = isValidVideoId(message.videoId) ? message.videoId : null;
      return respond(
        Storage.removeQueueItem(String(message.opId || '')).then(async () => {
          if (videoId) {
            await YouTubeAPI.refreshTrackSyncSummary(videoId);
          }
          await YouTubeAPI.scheduleNextRetryAlarm();
        }),
        sendResponse
      );
    }

    case 'CLEAR_ALL_DATA':
      return respond(handleClearAllData(), sendResponse);

    case 'CONFIG_ACTION': {
      const action = Object.prototype.hasOwnProperty.call(CONFIG_ACTIONS, message.action)
        ? CONFIG_ACTIONS[message.action]
        : null;
      if (!action) {
        sendResponse({ ok: false, error: 'Azione di configurazione sconosciuta.' });
        return false;
      }
      const args = Array.isArray(message.args) ? message.args : [];
      return respond(Promise.resolve(action(args)), sendResponse, (result) => ({ result }));
    }

    default:
      sendResponse({ ok: false, error: 'Tipo di messaggio sconosciuto.' });
      return false;
  }
});
