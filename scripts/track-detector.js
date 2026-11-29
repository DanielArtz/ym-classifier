/**
 * Modulo responsabile del rilevamento affidabile del brano in riproduzione
 * su YouTube Music (SPA) tramite MutationObserver ed eventi HTML5 Media.
 */
(function () {
  'use strict';

  window.YTMClassifier = window.YTMClassifier || {};

  const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
  const DEBOUNCE_MS = 350;
  const HYDRATION_RETRY_MS = 200;
  const MAX_HYDRATION_RETRIES = 4;

  /**
   * Estrae il parametro 'v' da un URL relativo o assoluto.
   * @param {string|null} rawHref
   * @returns {string|null}
   */
  function parseVideoIdFromHref(rawHref) {
    if (!rawHref) return null;
    try {
      const url = new URL(rawHref, window.location.origin);
      const id = url.searchParams.get('v');
      return id && VIDEO_ID_REGEX.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  /**
   * Recupera il videoId stabile del brano attualmente caricato nel player
   * utilizzando più ancoraggi DOM in ordine di affidabilità.
   * @returns {string|null}
   */
  function extractVideoId() {
    // 1. Link sul titolo nella player bar principale
    const playerBarLink = document.querySelector('ytmusic-player-bar .title a');
    const idFromBar = parseVideoIdFromHref(playerBarLink?.getAttribute('href'));
    if (idFromBar) return idFromBar;

    // 2. Link nel player YouTube incorporato (#movie_player)
    const moviePlayerLink = document.querySelector('#movie_player .ytp-title-link');
    const idFromMoviePlayer = parseVideoIdFromHref(moviePlayerLink?.getAttribute('href'));
    if (idFromMoviePlayer) return idFromMoviePlayer;

    // 3. URL della thumbnail nella player bar (formato https://i.ytimg.com/vi/<ID>/...)
    const thumbImg = document.querySelector('ytmusic-player-bar img');
    const thumbSrc = thumbImg?.getAttribute('src') || '';
    const thumbMatch = thumbSrc.match(/\/vi\/([a-zA-Z0-9_-]{11})\//);
    if (thumbMatch && VIDEO_ID_REGEX.test(thumbMatch[1])) {
      return thumbMatch[1];
    }

    // 4. Fallback: parametro 'v' nell'URL della pagina corrente
    const urlId = new URLSearchParams(window.location.search).get('v');
    if (urlId && VIDEO_ID_REGEX.test(urlId)) {
      return urlId;
    }

    return null;
  }

  /**
   * Estrae il titolo pulito del brano dalla player bar.
   * @returns {string}
   */
  function extractTitle() {
    const titleEl = document.querySelector('ytmusic-player-bar .title');
    if (!titleEl) return '';
    return (titleEl.getAttribute('title') || titleEl.textContent || '').trim();
  }

  /**
   * Estrae il nome dell'artista dalla riga .byline ("Artista • Album • Anno").
   * @returns {string}
   */
  function extractArtist() {
    const bylineEl = document.querySelector('ytmusic-player-bar .byline');
    if (!bylineEl) return '';

    const fullText = (bylineEl.getAttribute('title') || bylineEl.textContent || '').trim();
    if (!fullText) return '';

    // La prima sezione prima del separatore '•' contiene l'artista (o gli artisti)
    const artistSegment = fullText.split('•')[0].trim();
    if (artistSegment) return artistSegment;

    const firstLink = bylineEl.querySelector('a');
    return (firstLink?.textContent || '').trim();
  }

  class TrackDetector {
    /**
     * @param {Object} options
     * @param {(track: {videoId: string, title: string, artist: string, detectedAt: string}) => void} options.onTrackChange
     */
    constructor({ onTrackChange }) {
      this.onTrackChange = onTrackChange;
      this.playerBarObserver = null;
      this.bootstrapObserver = null;
      this.debounceTimer = null;
      this.retryTimer = null;

      this.lastConfirmedVideoId = null;
      this.lastConfirmedTitle = null;
      this.isRunning = false;

      this.handleMediaEvent = this.handleMediaEvent.bind(this);
      this.handleNavigationEvent = this.handleNavigationEvent.bind(this);
    }

    /**
     * Avvia il monitoraggio di YouTube Music.
     */
    start() {
      if (this.isRunning) return;
      this.isRunning = true;

      // Intercetta eventi nativi HTML5 <video> in fase di capture
      document.addEventListener('loadedmetadata', this.handleMediaEvent, true);
      document.addEventListener('playing', this.handleMediaEvent, true);

      // Intercetta eventuali navigazioni SPA
      window.addEventListener('yt-navigate-finish', this.handleNavigationEvent);
      window.addEventListener('popstate', this.handleNavigationEvent);

      this.attachToPlayerBar();
    }

    /**
     * Interrompe tutti gli observer e i listener.
     */
    stop() {
      this.isRunning = false;
      clearTimeout(this.debounceTimer);
      clearTimeout(this.retryTimer);

      document.removeEventListener('loadedmetadata', this.handleMediaEvent, true);
      document.removeEventListener('playing', this.handleMediaEvent, true);
      window.removeEventListener('yt-navigate-finish', this.handleNavigationEvent);
      window.removeEventListener('popstate', this.handleNavigationEvent);

      if (this.playerBarObserver) {
        this.playerBarObserver.disconnect();
        this.playerBarObserver = null;
      }

      if (this.bootstrapObserver) {
        this.bootstrapObserver.disconnect();
        this.bootstrapObserver = null;
      }
    }

    /**
     * Aggancia il MutationObserver a ytmusic-player-bar appena disponibile nel DOM.
     */
    attachToPlayerBar() {
      const playerBar = document.querySelector('ytmusic-player-bar');
      if (playerBar) {
        this.observePlayerBar(playerBar);
        this.scheduleEvaluation('initial-attach');
        return;
      }

      // Attende che la SPA monti ytmusic-player-bar
      this.bootstrapObserver = new MutationObserver(() => {
        const bar = document.querySelector('ytmusic-player-bar');
        if (bar) {
          this.bootstrapObserver.disconnect();
          this.bootstrapObserver = null;
          this.observePlayerBar(bar);
          this.scheduleEvaluation('player-bar-mounted');
        }
      });

      this.bootstrapObserver.observe(document.body, {
        childList: true,
        subtree: true
      });
    }

    /**
     * Configura il MutationObserver sulla barra del player.
     * @param {Element} playerBar
     */
    observePlayerBar(playerBar) {
      if (this.playerBarObserver) {
        this.playerBarObserver.disconnect();
      }

      this.playerBarObserver = new MutationObserver(() => {
        this.scheduleEvaluation('dom-mutation');
      });

      this.playerBarObserver.observe(playerBar, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['href', 'src', 'title']
      });
    }

    handleMediaEvent(event) {
      if (event.target instanceof HTMLVideoElement) {
        this.scheduleEvaluation(`media-${event.type}`);
      }
    }

    handleNavigationEvent() {
      this.scheduleEvaluation('spa-navigation');
    }

    /**
     * Applica il debounce per raggruppare mutazioni DOM ed eventi media ravvicinati.
     * @param {string} reason
     */
    scheduleEvaluation(reason) {
      clearTimeout(this.debounceTimer);
      clearTimeout(this.retryTimer);

      this.debounceTimer = setTimeout(() => {
        this.evaluateTrack(0, reason);
      }, DEBOUNCE_MS);
    }

    /**
     * Legge i metadati dal DOM, verifica la coerenza tra ID e titolo
     * ed emette l'evento solo se il brano è effettivamente cambiato.
     * @param {number} retryCount
     * @param {string} reason
     */
    evaluateTrack(retryCount, reason) {
      const videoId = extractVideoId();
      const title = extractTitle();
      const artist = extractArtist();

      // Se il DOM non ha ancora popolato ID o titolo, riprova brevemente
      if (!videoId || !title) {
        if (retryCount < MAX_HYDRATION_RETRIES) {
          this.retryTimer = setTimeout(() => {
            this.evaluateTrack(retryCount + 1, reason);
          }, HYDRATION_RETRY_MS);
        }
        return;
      }

      // Protezione race condition Polymer:
      // Se solo uno tra videoId e titolo è cambiato rispetto all'ultimo brano,
      // attendi un ciclo affinché anche l'altro nodo DOM si aggiorni.
      const idChanged = videoId !== this.lastConfirmedVideoId;
      const titleChanged = title !== this.lastConfirmedTitle;

      if (this.lastConfirmedVideoId !== null && (idChanged !== titleChanged) && retryCount < MAX_HYDRATION_RETRIES) {
        this.retryTimer = setTimeout(() => {
          this.evaluateTrack(retryCount + 1, reason);
        }, HYDRATION_RETRY_MS);
        return;
      }

      // Nessun cambio reale di brano: ignora per evitare duplicati
      if (!idChanged) {
        return;
      }

      this.lastConfirmedVideoId = videoId;
      this.lastConfirmedTitle = title;

      const trackPayload = {
        videoId,
        title,
        artist: artist || 'Artista sconosciuto',
        detectedAt: new Date().toISOString()
      };

      if (typeof this.onTrackChange === 'function') {
        this.onTrackChange(trackPayload);
      }
    }
  }

  window.YTMClassifier.TrackDetector = TrackDetector;
})();