// Main Vue 3 application controller
const { createApp, ref, reactive, computed, watch, onMounted, nextTick } = Vue;
const Catalog = window.LocalBeatCatalog;
const Player = window.LocalBeatPlayer;
const Lyrics = window.LocalBeatLyrics;
const Store = window.LocalBeatStorage;

const USER_TRACKS_KEY = "lb_user_tracks_v1";
const PLAYBACK_KEY = "lb_playback_v1";

createApp({
  setup() {
    const splashVisible = ref(true);
    const splashStatus = ref("Chargement de la bibliothèque...");
    const fatalError = ref("");
    const toastMessage = ref("");

    const tracks = ref([]);
    const query = ref("");
    const selectedGenre = ref("");
    const currentTrack = ref(null);
    const isPlaying = ref(false);
    const currentTime = ref(0);
    const duration = ref(0);
    const showFull = ref(false);
    const showLyrics = ref(false);
    const tab = ref("home");
    const albumFilter = ref("");
    const picks = ref([]);
    const shuffle = ref(false);
    const repeat = ref(false);

    const onlineQuery = ref("");
    const onlineResults = ref([]);
    const onlineLimit = ref(6);
    const onlineLoading = ref(false);
    const onlineError = ref("");
    const downloadingIds = reactive({});
    const offlineIds = reactive({});
    const exploreInput = ref(null);
    const folderInput = ref(null);
    const folderNeedsPerm = ref(false);
    const folderName = ref("localbeat");
    const storagePromptVisible = ref(false);
    const canPickDir = Boolean(Store?.supportsDirectoryPicker());
    const youtubePlayerHost = ref(null);
    let youtubePlayer = null;
    let youtubePlayerTrackId = "";
    let youtubePlayerReady = false;
    let pendingYouTubePlayback = null;
    let youtubeApiPromise = null;
    let youtubeProgressTimer = null;
    let lastSearchAt = 0;

    const visibleOnlineResults = computed(() => onlineResults.value.slice(0, onlineLimit.value));

    const lyricsSynced = ref([]);
    const lyricsPlain = ref("");
    const lyricsState = ref("idle");
    const audioEl = ref(null);
    const lyricsBox = ref(null);
    let fuse = null;
    let toastTimer = null;
    let pendingSeek = 0;
    let lastSaveAt = 0;
    let onlinePlayQueue = [];
    const offlineObjectUrls = new Map();

    const youtubeVideoId = (track) =>
      track?.sourceId || (track?.id?.startsWith("youtube:") ? track.id.slice("youtube:".length) : "");

    const isYouTubeTrack = (track) =>
      Boolean(track?.source === "youtube" && youtubeVideoId(track));

    const loadYouTubeApi = () => {
      if (window.YT?.Player) return Promise.resolve(window.YT);
      if (youtubeApiPromise) return youtubeApiPromise;

      youtubeApiPromise = new Promise((resolve, reject) => {
        const previousCallback = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = (...args) => {
          if (typeof previousCallback === "function") previousCallback.apply(window, args);
          resolve(window.YT);
        };
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        script.async = true;
        script.onerror = () => {
          youtubeApiPromise = null;
          reject(new Error("YouTube IFrame API failed to load."));
        };
        document.head.appendChild(script);
      });
      return youtubeApiPromise;
    };

    const readPlaybackState = () => {
      try {
        return JSON.parse(localStorage.getItem(PLAYBACK_KEY) || "null") || {};
      } catch {
        return {};
      }
    };

    const savePlaybackState = (force = false) => {
      const now = Date.now();
      if (!force && now - lastSaveAt < 2000) return;
      lastSaveAt = now;
      try {
        const prev = readPlaybackState();
        const positions = prev.positions && typeof prev.positions === "object" ? prev.positions : {};
        const savedTime = isYouTubeTrack(currentTrack.value)
          ? currentTime.value
          : audioEl.value?.currentTime ?? currentTime.value ?? 0;
        if (currentTrack.value) {
          positions[currentTrack.value.id] = Math.floor(savedTime);
          const keys = Object.keys(positions);
          if (keys.length > 60) delete positions[keys[0]];
        }
        localStorage.setItem(
          PLAYBACK_KEY,
          JSON.stringify({
            trackId: currentTrack.value?.id || prev.trackId || null,
            time: Math.floor(savedTime),
            shuffle: shuffle.value,
            repeat: repeat.value,
            positions,
          })
        );
      } catch { }
    };

    const restorePlaybackState = (list) => {
      const st = readPlaybackState();
      if (typeof st.shuffle === "boolean") shuffle.value = st.shuffle;
      if (typeof st.repeat === "boolean") repeat.value = st.repeat;
      if (!st.trackId || !list.length) return;
      const found = list.find((t) => t.id === st.trackId);
      if (!found) return;
      currentTrack.value = found;
      const savedPos = Number(st.positions?.[found.id] ?? st.time ?? 0);
      if (savedPos > 2) {
        pendingSeek = savedPos;
        currentTime.value = savedPos;
      }
      nextTick(() => {
        if (isYouTubeTrack(found)) {
          pendingYouTubePlayback = { trackId: found.id, position: savedPos, autoplay: false };
          Player.updateMediaSession(found, {
            onPlay: playYouTube,
            onPause: pauseYouTube,
            onPrev: prevTrack,
            onNext: nextTrack,
          });
          ensureYouTubePlayer(found);
          return;
        }
        if (audioEl.value) {
          audioEl.value.src = Player.safeUrl(found.audio);
          Player.updateMediaSession(found, {
            onPlay: () => audioEl.value.play(),
            onPause: () => audioEl.value.pause(),
            onPrev: prevTrack,
            onNext: nextTrack,
          });
        }
      });
    };

    const showToast = (msg) => {
      toastMessage.value = msg;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastMessage.value = "";
      }, 3500);
    };

    const readUserTracks = () => {
      try {
        const raw = JSON.parse(localStorage.getItem(USER_TRACKS_KEY) || "[]");
        return Array.isArray(raw) ? raw : [];
      } catch {
        return [];
      }
    };

    const writeUserTracks = (list) => {
      try {
        localStorage.setItem(USER_TRACKS_KEY, JSON.stringify(list));
      } catch { }
    };

    const refreshOfflineState = async () => {
      if (!Store?.getOfflineTrackIds) return;
      try {
        const ids = new Set(await Store.getOfflineTrackIds());
        for (const t of tracks.value) {
          offlineIds[t.id] = ids.has(t.id);
        }
      } catch (err) {
        console.error("[LocalBeat] IndexedDB offline status failed:", err);
      }
    };

    const isOfflineSaved = (track) => !!(track && offlineIds[track.id]);
    const canSaveOfflineTrack = (track) =>
      Boolean(track && (!track.source || track.source === "local"));

    const cacheTrackOffline = async (track) => {
      if (!Store?.saveOfflineTrack) throw new Error("IndexedDB indisponible");
      if (track.source === "youtube") {
        throw new Error("YouTube ne propose pas de téléchargement hors ligne via son API.");
      }

      const persistent = await Store.requestPersist();
      const audioUrl = Player.safeUrl(track.audio);
      const audioRes = await fetch(audioUrl);
      if (!audioRes.ok) {
        let message = `Audio HTTP ${audioRes.status}`;
        try {
          const data = await audioRes.clone().json();
          if (data.error) message = data.error;
        } catch { }
        throw new Error(message);
      }
      const audioBlob = await audioRes.blob();
      if (!audioBlob.size) throw new Error("Le fichier audio reçu est vide.");

      let coverBlob = null;
      if (track.cover) {
        try {
          const coverUrl = Player.safeUrl(track.cover);
          const coverRes = await fetch(coverUrl);
          if (coverRes.ok) coverBlob = await coverRes.blob();
        } catch (err) {
          console.warn("[LocalBeat] Offline cover download failed:", err);
        }
      }
      let lyr = { synced: track.lyricsSynced || [], plain: track.lyricsPlain || "" };
      if (!lyr.synced.length && !lyr.plain) {
        try {
          const res = await Lyrics.load(track);
          if (res?.synced?.length || res?.plain) {
            lyr = { synced: res.synced || [], plain: res.plain || "" };
            track.lyricsSynced = lyr.synced;
            track.lyricsPlain = lyr.plain;
          }
        } catch {}
      }

      await Store.saveOfflineTrack(track, audioBlob, coverBlob, lyr);
      const previous = offlineObjectUrls.get(track.id);
      if (previous) {
        URL.revokeObjectURL(previous.audio);
        if (previous.cover) URL.revokeObjectURL(previous.cover);
      }
      const audioObjectUrl = URL.createObjectURL(audioBlob);
      const coverObjectUrl = coverBlob ? URL.createObjectURL(coverBlob) : "";
      offlineObjectUrls.set(track.id, { audio: audioObjectUrl, cover: coverObjectUrl });
      track.audio = audioObjectUrl;
      if (coverObjectUrl) track.cover = coverObjectUrl;
      offlineIds[track.id] = true;
      return { persistent };
    };

    const toggleOffline = async (track) => {
      if (!track || !Store?.saveOfflineTrack) {
        showToast("Hors ligne indisponible sur ce navigateur.");
        return;
      }
      if (!canSaveOfflineTrack(track) && !offlineIds[track.id]) return;
      try {
        if (offlineIds[track.id]) {
          const record = await Store.getOfflineTrack(track.id);
          await Store.deleteOfflineTrack(track.id);
          const urls = offlineObjectUrls.get(track.id);
          if (urls) {
            URL.revokeObjectURL(urls.audio);
            if (urls.cover) URL.revokeObjectURL(urls.cover);
            offlineObjectUrls.delete(track.id);
          }
          if (record?.audioUrl) track.audio = record.audioUrl;
          if (record?.coverUrl) track.cover = record.coverUrl;
          offlineIds[track.id] = false;
          showToast("Retiré du stockage hors ligne");
        } else {
          showToast("Téléchargement dans IndexedDB...");
          const { persistent } = await cacheTrackOffline(track);
          showToast(
            persistent
              ? "Hors ligne enregistré (stockage persistant activé)."
              : "Enregistré dans IndexedDB; Safari peut encore évincer les données."
          );
        }
      } catch (err) {
        console.error("[LocalBeat] Offline save failed:", err);
        showToast("Impossible d’enregistrer ce titre hors ligne.");
      }
    };

    const syncFolderTracks = async (catalogList = []) => {
      if (!Store) return catalogList;
      const { tracks: fsTracks, folderStatus } = await Store.scanAll();
      folderNeedsPerm.value = Boolean(folderStatus?.hasHandle && !folderStatus?.granted);
      folderName.value = folderStatus?.name || "localbeat";
      let offlineIdsInStore = new Set();
      const migratedRecords = new Map();
      try {
        offlineIdsInStore = new Set(await Store.getOfflineTrackIds());
      } catch (err) {
        console.error("[LocalBeat] IndexedDB offline tracks unavailable:", err);
      }
      const savedTracks = readUserTracks();
      if ("caches" in window && Store.saveOfflineTrack) {
        try {
          const legacyCache = await caches.open("lb-offline-v1");
          for (const track of [...savedTracks, ...catalogList]) {
            if (offlineIdsInStore.has(track.id)) continue;
            if (/^(blob:|data:)/i.test(track.audio || "")) continue;
            const audioResponse = await legacyCache.match(Player.safeUrl(track.audio));
            if (!audioResponse?.ok) continue;
            const coverResponse = track.cover
              ? await legacyCache.match(Player.safeUrl(track.cover))
              : null;
            const record = await Store.saveOfflineTrack(
              track,
              await audioResponse.blob(),
              coverResponse?.ok ? await coverResponse.blob() : null,
              { synced: track.lyricsSynced || [], plain: track.lyricsPlain || "" }
            );
            offlineIdsInStore.add(track.id);
            migratedRecords.set(track.id, record);
            await legacyCache.delete(Player.safeUrl(track.audio));
            if (track.cover) await legacyCache.delete(Player.safeUrl(track.cover));
          }
        } catch (err) {
          console.error("[LocalBeat] Legacy offline data migration failed:", err);
        }
      }
      const hydrateOffline = async (track) => {
        if (!offlineIdsInStore.has(track.id)) return track;
        let record = migratedRecords.get(track.id);
        try {
          record = record || await Store.getOfflineTrack(track.id);
        } catch (err) {
          console.error("[LocalBeat] IndexedDB track read failed:", err);
          return track;
        }
        if (!record?.audioBlob) return track;
        let urls = offlineObjectUrls.get(track.id);
        if (!urls) {
          urls = {
            audio: URL.createObjectURL(record.audioBlob),
            cover: record.coverBlob ? URL.createObjectURL(record.coverBlob) : "",
          };
          offlineObjectUrls.set(track.id, urls);
        }
        offlineIds[track.id] = true;
        return {
          ...track,
          audio: urls.audio,
          cover: urls.cover || track.cover,
          lyricsSynced: record.lyricsSynced || track.lyricsSynced,
          lyricsPlain: record.lyricsPlain || track.lyricsPlain,
        };
      };
      const seen = new Set(fsTracks.map((t) => t.id));
      const saved = await Promise.all(savedTracks.filter((t) => !seen.has(t.id)).map(hydrateOffline));
      for (const t of saved) seen.add(t.id);
      const catalogTracks = await Promise.all(catalogList.filter((t) => !seen.has(t.id)).map(hydrateOffline));
      return [...fsTracks, ...saved, ...catalogTracks];
    };

    const pickPersonalFolder = async () => {
      if (Store?.supportsDirectoryPicker()) {
        try {
          await Store.pickFolder();
          const merged = await syncFolderTracks(tracks.value.filter((t) => !t.localFolder));
          tracks.value = merged;
          fuse = Catalog.createSearchIndex(merged);
          refreshOfflineState();
          showToast("Dossier perso connecté en lecture/écriture ✓");
        } catch (err) {
          if (err?.name !== "AbortError") showToast("Impossible d'ouvrir le dossier");
        }
      } else {
        folderInput.value?.click();
      }
    };

    const reauthorizePersonalFolder = async () => {
      if (!Store) return;
      try {
        const ok = await Store.reauthorizeFolder();
        if (ok) {
          const merged = await syncFolderTracks(tracks.value.filter((t) => !t.localFolder));
          tracks.value = merged;
          fuse = Catalog.createSearchIndex(merged);
          refreshOfflineState();
          showToast("Accès au dossier rétabli ✓");
        }
      } catch {
        showToast("Permission refusée");
      }
    };

    const onFolderFilesPicked = async (ev) => {
      const files = ev.target?.files;
      if (!files?.length || !Store) return;
      showToast("Importation dans le dossier LocalBeat...");
      const count = await Store.importPickedFiles(files);
      ev.target.value = "";
      const merged = await syncFolderTracks(tracks.value.filter((t) => !t.localFolder));
      tracks.value = merged;
      fuse = Catalog.createSearchIndex(merged);
      refreshOfflineState();
      showToast(`${count} fichier(s) importé(s) et sauvegardé(s) ✓`);
    };

    const checkStoragePrompt = async () => {
      if (folderNeedsPerm.value) {
        storagePromptVisible.value = true;
        return;
      }
      const alreadyAccepted = localStorage.getItem("lb_storage_ok_v1") === "1";
      let persisted = false;
      try {
        persisted = Boolean(await navigator.storage?.persisted?.());
      } catch {}
      if (!persisted && (!alreadyAccepted || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent))) {
        storagePromptVisible.value = true;
      }
    };

    const grantStorageAccess = async () => {
      try {
        await navigator.storage?.persist?.();
      } catch {}
      if (folderNeedsPerm.value) {
        await reauthorizePersonalFolder();
      } else if (canPickDir) {
        try {
          await Store.pickFolder();
          const merged = await syncFolderTracks(tracks.value.filter((t) => !t.localFolder));
          tracks.value = merged;
          fuse = Catalog.createSearchIndex(merged);
          refreshOfflineState();
        } catch {}
      }
      localStorage.setItem("lb_storage_ok_v1", "1");
      storagePromptVisible.value = false;
      showToast("Stockage autorisé et protégé ✓");
    };

    const importFromPopup = () => {
      localStorage.setItem("lb_storage_ok_v1", "1");
      storagePromptVisible.value = false;
      folderInput.value?.click();
    };

    const dismissStoragePrompt = () => {
      storagePromptVisible.value = false;
    };

    const initCatalog = async () => {
      fatalError.value = "";
      splashVisible.value = true;
      splashStatus.value = "Vérification du dossier perso...";

      const minSplashDelay = new Promise((resolve) => setTimeout(resolve, 900));

      try {
        const [loadedTracks] = await Promise.all([Catalog.loadCatalog(), minSplashDelay]);
        const merged = await syncFolderTracks(loadedTracks);
        tracks.value = merged;
        fuse = Catalog.createSearchIndex(merged);
        picks.value = [...merged].sort(() => Math.random() - 0.5).slice(0, 12);
        refreshOfflineState();
        restorePlaybackState(merged);
        checkStoragePrompt();
      } catch (err) {
        console.error("[LocalBeat] Catalog initialization failed:", err);
        await minSplashDelay;
        const merged = await syncFolderTracks([]);
        if (merged.length) {
          tracks.value = merged;
          fuse = Catalog.createSearchIndex(merged);
          picks.value = merged.slice(0, 12);
          refreshOfflineState();
          restorePlaybackState(merged);
          checkStoragePrompt();
        } else {
          fatalError.value = "Impossible de charger la bibliothèque. Vérifie ta connexion puis réessaie.";
        }
      } finally {
        splashVisible.value = false;
      }
    };

    onMounted(initCatalog);

    const genres = computed(() => {
      const set = new Set(tracks.value.map((t) => t.genre).filter(Boolean));
      return [...set].sort();
    });

    const albumKey = (t) => `${t.artist}|${t.album || t.title}`;
    const albums = computed(() => {
      const map = new Map();
      for (const t of tracks.value) {
        if (!map.has(albumKey(t))) map.set(albumKey(t), { key: albumKey(t), album: t.album || t.title, artist: t.artist, cover: t.cover, tracks: [] });
        map.get(albumKey(t)).tracks.push(t);
      }
      return [...map.values()].slice(0, 10);
    });
    const albumLabel = computed(() => {
      const t = tracks.value.find((x) => albumKey(x) === albumFilter.value);
      return t ? t.album || t.title : "";
    });
    const setTab = (t, focus) => {
      albumFilter.value = "";
      tab.value = t;
      window.scrollTo(0, 0);
      if (focus) {
        nextTick(() => {
          const sel = t === "explore" ? exploreInput.value : document.querySelector(".search-wrap input");
          sel?.focus();
        });
      }
    };
    const openAlbum = (a) => {
      albumFilter.value = a.key;
      tab.value = "library";
      window.scrollTo(0, 0);
      playTrack(a.tracks[0]);
    };

    const filteredTracks = computed(() => {
      let list = tracks.value;
      if (query.value.trim() && fuse) {
        list = fuse.search(query.value.trim()).map((r) => r.item);
      }
      if (selectedGenre.value) {
        list = list.filter((t) => t.genre === selectedGenre.value);
      }
      if (albumFilter.value) list = list.filter((t) => albumKey(t) === albumFilter.value);
      return list;
    });

    const apiBase = ref("https://localbeat-api.saelthe11.workers.dev");

    const onlineThumbUrl = (item) => {
      if (!item?.thumbnail) return "";
      return `${apiBase.value}/api/thumb?url=${encodeURIComponent(item.thumbnail)}`;
    };

    const toTrack = (item) => ({
      id: `${item.source}:${item.id}`,
      sourceId: item.id,
      title: item.title,
      artist: item.artist,
      album: "YouTube",
      genre: "YouTube",
      duration: item.duration || 0,
      audio: "",
      cover: onlineThumbUrl(item),
      source: "youtube",
      downloadable: false,
      lyricsSynced: [],
      lyricsPlain: "",
    });

    const findSavedOnline = (item) => {
      const id = `${item.source}:${item.id}`;
      return tracks.value.find((t) => t.id === id) || null;
    };

    const searchOnline = async () => {
      const q = onlineQuery.value.trim();
      if (!q || onlineLoading.value) return;

      const cacheKey = `lb_search_youtube_v1:${q.toLowerCase()}`;
      try {
        const hit = JSON.parse(localStorage.getItem(cacheKey) || "null");
        if (hit && Date.now() - hit.ts < 30 * 60 * 1000) {
          onlineResults.value = hit.results || [];
          onlineLimit.value = 6;
          onlineError.value = "";
          return;
        }
      } catch { }

      const now = Date.now();
      if (now - lastSearchAt < 1500) {
        showToast("Patiente un instant avant la prochaine recherche...");
        return;
      }
      lastSearchAt = now;

      onlineLoading.value = true;
      onlineError.value = "";
      onlineLimit.value = 6;
      try {
        const requestUrl =
          `${apiBase.value}/api/search?q=${encodeURIComponent(q)}&source=youtube`;
        const res = await fetch(requestUrl);
        const ctype = res.headers.get("content-type") || "";
        if (!ctype.includes("application/json")) {
          throw new Error("NO_API_BACKEND");
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        onlineResults.value = data.results || [];
        try {
          localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), results: onlineResults.value }));
        } catch { }
      } catch (err) {
        console.error("[LocalBeat] Online search failed:", err);
        onlineError.value = "La recherche YouTube est indisponible pour le moment.";
      } finally {
        onlineLoading.value = false;
      }
    };

    const playOnlineItem = (item) => {
      const existing = findSavedOnline(item);
      onlinePlayQueue = onlineResults.value.map(toTrack);
      playTrack(existing || toTrack(item));
    };

    const saveOnlineTrack = async (item) => {
      const existing = findSavedOnline(item);
      if (existing) {
        if (item.downloadable && !offlineIds[existing.id]) {
          downloadingIds[item.id] = true;
          try {
            const { persistent } = await cacheTrackOffline(existing);
            showToast(
              persistent
                ? "Titre téléchargé dans le stockage persistant."
                : "Téléchargé dans IndexedDB; Safari peut encore évincer les données."
            );
          } catch (err) {
            console.error("[LocalBeat] Offline download failed:", err);
            showToast("Impossible de télécharger ce titre pour l’écoute hors ligne.");
          } finally {
            downloadingIds[item.id] = false;
          }
        } else {
          playOnlineItem(item);
        }
        return;
      }
      downloadingIds[item.id] = true;
      try {
        const track = toTrack(item);
        const saved = readUserTracks().filter((t) => t.id !== track.id);
        saved.unshift(track);
        writeUserTracks(saved);

        tracks.value = [track, ...tracks.value.filter((t) => t.id !== track.id)];
        fuse = Catalog.createSearchIndex(tracks.value);
        picks.value = [track, ...picks.value.filter((t) => t.id !== track.id)].slice(0, 12);

        if (item.downloadable) {
          showToast("Téléchargement autorisé en cours...");
          const { persistent } = await cacheTrackOffline(track);
          Lyrics.load(track).catch(() => { });
          showToast(
            persistent
              ? "Téléchargé hors ligne (stockage persistant activé)."
              : "Téléchargé dans IndexedDB; Safari peut encore évincer les données."
          );
        } else {
          showToast(
            "Ajouté à la bibliothèque. La lecture se fait via YouTube; l’écoute hors ligne n’est pas disponible."
          );
        }
      } catch (err) {
        console.error("[LocalBeat] Online track save failed:", err);
        showToast("Titre ajouté, mais le téléchargement hors ligne a échoué.");
      } finally {
        downloadingIds[item.id] = false;
      }
    };

    const downloadHref = (track) => {
      if (!track) return "#";
      if (/^(blob:|data:)/i.test(track.audio || "")) return Player.safeUrl(track.audio);
      if (track.source === "youtube") return "#";
      return Player.safeUrl(track.audio);
    };

    const canDownloadTrack = (track) =>
      Boolean(track && (!track.source || track.source === "local"));

    const activeLyricIndex = computed(() =>
      Player.findActiveLyricIndex(lyricsSynced.value, currentTime.value)
    );

    const progressPercent = computed(() => {
      if (!duration.value) return 0;
      return Math.min(100, (currentTime.value / duration.value) * 100);
    });

    const scrollToActive = async (smooth = true) => {
      await nextTick();
      const box = lyricsBox.value, el = box && box.querySelector(".lyric-line.active");
      if (el) box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2, behavior: smooth ? "smooth" : "auto" });
    };
    watch(activeLyricIndex, () => showLyrics.value && scrollToActive());
    watch(showLyrics, (v) => {
      if (!v) return;
      if (currentTrack.value && lyricsState.value === "idle") loadLyrics(currentTrack.value);
      scrollToActive(false);
    });
    watch(showFull, (v) => window.LocalBeatNative && window.LocalBeatNative.setSheet(v ? 1 : 0));

    const loadLyrics = async (track) => {
      lyricsSynced.value = []; lyricsPlain.value = ""; lyricsState.value = "loading";
      const r = await Lyrics.load(track);
      if (!currentTrack.value || currentTrack.value.id !== track.id) return;
      lyricsSynced.value = r.synced || []; lyricsPlain.value = r.plain || ""; lyricsState.value = r.state;
    };

    window.addEventListener("lb:close-sheet", () => { showFull.value = false; });
    window.addEventListener("lb:mini", (e) => {
      if (e.detail === "open") showFull.value = true;
      else if (e.detail === "next") nextTrack();
      else if (e.detail === "prev") prevTrack();
    });
    window.addEventListener("online", () => {
      showToast("Connexion rétablie");
      if (currentTrack.value && ["offline", "error"].includes(lyricsState.value)) loadLyrics(currentTrack.value);
    });
    window.addEventListener("offline", () => showToast("Hors ligne"));
    window.addEventListener("pagehide", () => savePlaybackState(true));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") savePlaybackState(true);
    });

    const stopYouTubeProgress = () => {
      if (youtubeProgressTimer) window.clearInterval(youtubeProgressTimer);
      youtubeProgressTimer = null;
    };

    const updateYouTubeProgress = () => {
      if (!youtubePlayerReady || !youtubePlayer || !isYouTubeTrack(currentTrack.value)) return;
      currentTime.value = youtubePlayer.getCurrentTime() || 0;
      duration.value = youtubePlayer.getDuration() || currentTrack.value.duration || 0;
      savePlaybackState(false);
    };

    const startYouTubeProgress = () => {
      stopYouTubeProgress();
      youtubeProgressTimer = window.setInterval(updateYouTubeProgress, 500);
    };

    const onYouTubeStateChange = (event, trackId) => {
      if (currentTrack.value?.id !== trackId || !window.YT?.PlayerState) return;
      if (event.data === window.YT.PlayerState.PLAYING) {
        isPlaying.value = true;
        duration.value = youtubePlayer.getDuration() || currentTrack.value.duration || 0;
        startYouTubeProgress();
      } else if (event.data === window.YT.PlayerState.PAUSED) {
        isPlaying.value = false;
        stopYouTubeProgress();
        updateYouTubeProgress();
        savePlaybackState(true);
      } else if (event.data === window.YT.PlayerState.ENDED) {
        isPlaying.value = false;
        stopYouTubeProgress();
        updateYouTubeProgress();
        onEnded();
      }
    };

    const applyPendingYouTubePlayback = (trackId) => {
      const pending = pendingYouTubePlayback;
      if (!pending || pending.trackId !== trackId || !youtubePlayerReady || !youtubePlayer) return;
      if (pending.position > 0) youtubePlayer.seekTo(pending.position, true);
      if (pending.autoplay) youtubePlayer.playVideo();
      pendingYouTubePlayback = null;
    };

    const ensureYouTubePlayer = async (track) => {
      const videoId = youtubeVideoId(track);
      if (!videoId) return;
      try {
        await loadYouTubeApi();
        await nextTick();
        if (currentTrack.value?.id !== track.id || !youtubePlayerHost.value) return;

        if (youtubePlayer && youtubePlayerTrackId === track.id) {
          applyPendingYouTubePlayback(track.id);
          return;
        }

        if (youtubePlayer) {
          if (youtubePlayerReady) youtubePlayer.destroy();
          youtubePlayer = null;
          youtubePlayerReady = false;
        }
        youtubePlayerTrackId = track.id;
        youtubePlayer = new window.YT.Player(youtubePlayerHost.value, {
          videoId,
          playerVars: { playsinline: 1, rel: 0 },
          events: {
            onReady: (event) => {
              if (currentTrack.value?.id !== track.id || youtubePlayerTrackId !== track.id) {
                event.target.destroy();
                return;
              }
              youtubePlayer = event.target;
              youtubePlayerReady = true;
              applyPendingYouTubePlayback(track.id);
            },
            onStateChange: (event) => onYouTubeStateChange(event, track.id),
            onError: (event) => {
              console.error("[LocalBeat] YouTube player failed:", {
                trackId: track.id,
                errorCode: event.data,
              });
              if (currentTrack.value?.id === track.id) {
                showToast("Cette vidéo ne peut pas être lue ici.");
              }
            },
            onAutoplayBlocked: () => {
              if (currentTrack.value?.id === track.id) {
                isPlaying.value = false;
                showToast("Appuie sur Lecture pour démarrer la vidéo.");
              }
            },
          },
        });
      } catch (err) {
        console.error("[LocalBeat] YouTube player initialization failed:", err);
        if (currentTrack.value?.id === track.id) {
          showToast("Le lecteur YouTube est indisponible pour le moment.");
        }
      }
    };

    const playYouTube = () => {
      const track = currentTrack.value;
      if (!isYouTubeTrack(track)) return;
      pendingYouTubePlayback = { trackId: track.id, position: currentTime.value, autoplay: true };
      if (youtubePlayer && youtubePlayerTrackId === track.id) applyPendingYouTubePlayback(track.id);
      else ensureYouTubePlayer(track);
    };

    const pauseYouTube = () => {
      const track = currentTrack.value;
      if (!isYouTubeTrack(track)) return;
      pendingYouTubePlayback = { trackId: track.id, position: currentTime.value, autoplay: false };
      if (youtubePlayerReady && youtubePlayer && youtubePlayerTrackId === track.id) youtubePlayer.pauseVideo();
      stopYouTubeProgress();
    };

    const playTrack = (track) => {
      if (track?.source && track.source !== "youtube" && track.source !== "local") {
        showToast("Cette source n’est plus disponible.");
        return;
      }
      savePlaybackState(true);
      if (!onlinePlayQueue.some((queuedTrack) => queuedTrack.id === track.id)) {
        onlinePlayQueue = [];
      }
      if (youtubePlayer && youtubePlayerTrackId !== track.id) {
        stopYouTubeProgress();
        if (youtubePlayerReady) youtubePlayer.destroy();
        youtubePlayer = null;
        youtubePlayerTrackId = "";
        youtubePlayerReady = false;
      }
      if (!isYouTubeTrack(track)) {
        pendingYouTubePlayback = null;
        if (audioEl.value) audioEl.value.pause();
      }
      currentTrack.value = track;
      isPlaying.value = false;
      lyricsSynced.value = []; lyricsPlain.value = ""; lyricsState.value = "idle";
      if (showLyrics.value) loadLyrics(track);
      const savedPos = Number(readPlaybackState().positions?.[track.id] || 0);
      pendingSeek = savedPos > 5 && (!track.duration || savedPos < track.duration - 5) ? savedPos : 0;
      currentTime.value = pendingSeek;
      if (isYouTubeTrack(track)) {
        showFull.value = true;
        duration.value = track.duration || 0;
        pendingYouTubePlayback = {
          trackId: track.id,
          position: pendingSeek,
          autoplay: true,
        };
        audioEl.value?.pause();
        savePlaybackState(true);
        Player.updateMediaSession(track, {
          onPlay: playYouTube,
          onPause: pauseYouTube,
          onPrev: prevTrack,
          onNext: nextTrack,
        });
        ensureYouTubePlayer(track);
        return;
      }
      audioEl.value.src = Player.safeUrl(track.audio);
      audioEl.value.play().catch((err) => {
        console.error("[LocalBeat] Play promise rejected:", err);
        showToast("Oops (0_0) Lecture bloquée par le navigateur.");
      });
      savePlaybackState(true);

      Player.updateMediaSession(track, {
        onPlay: () => audioEl.value.play(),
        onPause: () => audioEl.value.pause(),
        onPrev: prevTrack,
        onNext: nextTrack,
      });
    };

    const togglePlay = () => {
      if (isYouTubeTrack(currentTrack.value)) {
        if (isPlaying.value) pauseYouTube();
        else playYouTube();
        return;
      }
      if (!audioEl.value) return;
      if (audioEl.value.paused) {
        audioEl.value.play().catch((err) => console.error("[LocalBeat] Resume failed:", err));
      } else {
        audioEl.value.pause();
        savePlaybackState(true);
      }
    };

    const nextTrack = (atEnd = false) => {
      if (isYouTubeTrack(currentTrack.value)) {
        if (!onlinePlayQueue.length) {
          if (atEnd) {
            isPlaying.value = false;
            currentTime.value = 0;
            savePlaybackState(true);
          }
          return;
        }
        if (shuffle.value && onlinePlayQueue.length > 1) {
          const candidates = onlinePlayQueue.filter((track) => track.id !== currentTrack.value.id);
          playTrack(candidates[Math.floor(Math.random() * candidates.length)]);
          return;
        }
        const index = onlinePlayQueue.findIndex((track) => track.id === currentTrack.value.id);
        const nextIndex = index + 1;
        if (atEnd && nextIndex >= onlinePlayQueue.length) {
          isPlaying.value = false;
          currentTime.value = 0;
          savePlaybackState(true);
          return;
        }
        playTrack(onlinePlayQueue[(nextIndex + onlinePlayQueue.length) % onlinePlayQueue.length]);
        return;
      }
      const list = filteredTracks.value;
      if (!list.length) return;
      if (shuffle.value && list.length > 1) {
        playTrack(list[Math.floor(Math.random() * list.length)]);
        return;
      }
      const idx = list.findIndex((t) => t.id === currentTrack.value?.id);
      playTrack(list[(idx + 1) % list.length]);
    };

    const prevTrack = () => {
      if (isYouTubeTrack(currentTrack.value)) {
        if (!onlinePlayQueue.length) return;
        const idx = onlinePlayQueue.findIndex((track) => track.id === currentTrack.value.id);
        const prevIndex = (idx - 1 + onlinePlayQueue.length) % onlinePlayQueue.length;
        playTrack(onlinePlayQueue[prevIndex]);
        return;
      }
      const list = filteredTracks.value;
      if (!list.length) return;
      const idx = list.findIndex((t) => t.id === currentTrack.value?.id);
      playTrack(list[(idx - 1 + list.length) % list.length]);
    };

    const playRandom = () => {
      const list = filteredTracks.value;
      if (!list.length) return;
      playTrack(list[Math.floor(Math.random() * list.length)]);
    };

    const onEnded = () => {
      if (currentTrack.value) {
        try {
          const st = readPlaybackState();
          if (st.positions) {
            st.positions[currentTrack.value.id] = 0;
            localStorage.setItem(PLAYBACK_KEY, JSON.stringify(st));
          }
        } catch { }
      }
      if (repeat.value) {
        if (isYouTubeTrack(currentTrack.value)) {
          currentTime.value = 0;
          pendingYouTubePlayback = {
            trackId: currentTrack.value.id,
            position: 0,
            autoplay: true,
          };
          if (youtubePlayerReady && youtubePlayer && youtubePlayerTrackId === currentTrack.value.id) {
            applyPendingYouTubePlayback(currentTrack.value.id);
          }
        } else {
          audioEl.value.currentTime = 0;
          audioEl.value.play();
        }
      } else {
        nextTrack(isYouTubeTrack(currentTrack.value));
      }
    };

    const seekTo = (sec) => {
      if (isYouTubeTrack(currentTrack.value)) {
        const position = Number(sec);
        currentTime.value = position;
        if (youtubePlayerReady && youtubePlayer && youtubePlayerTrackId === currentTrack.value.id) {
          youtubePlayer.seekTo(position, true);
        } else {
          pendingYouTubePlayback = {
            trackId: currentTrack.value.id,
            position,
            autoplay: isPlaying.value || pendingYouTubePlayback?.autoplay === true,
          };
        }
        savePlaybackState(true);
        return;
      }
      if (audioEl.value) {
        audioEl.value.currentTime = Number(sec);
        savePlaybackState(true);
      }
    };

    const onTimeUpdate = () => {
      currentTime.value = audioEl.value?.currentTime || 0;
      savePlaybackState(false);
    };

    const onLoadedMetadata = () => {
      duration.value = audioEl.value?.duration || 0;
      if (pendingSeek > 0 && audioEl.value) {
        const target = duration.value ? Math.min(pendingSeek, Math.max(0, duration.value - 2)) : pendingSeek;
        audioEl.value.currentTime = target;
        currentTime.value = target;
        pendingSeek = 0;
      }
    };

    const onAudioError = () => {
      console.error("[LocalBeat] Audio playback failed:", {
        trackId: currentTrack.value?.id,
        source: currentTrack.value?.source,
        error: audioEl.value?.error,
      });
      if (currentTrack.value?.source === "youtube") {
        showToast("La lecture de ce titre YouTube n’est pas disponible.");
        return;
      }
      showToast(Player.describeAudioError(audioEl.value, currentTrack.value));
    };

    return {
      splashVisible, splashStatus, fatalError, toastMessage,
      tracks, query, selectedGenre, genres, filteredTracks,
      currentTrack, isPlaying, currentTime, duration, progressPercent,
      showFull, showLyrics, shuffle, repeat,
      tab, albumFilter, albumLabel, albums, picks, setTab, openAlbum,
      onlineQuery, onlineResults, onlineLimit, visibleOnlineResults, onlineLoading, onlineError,
      downloadingIds, offlineIds, exploreInput, folderInput, folderNeedsPerm, folderName,
      storagePromptVisible, canPickDir,
      pickPersonalFolder, reauthorizePersonalFolder, onFolderFilesPicked,
      grantStorageAccess, importFromPopup, dismissStoragePrompt,
      searchOnline, onlineThumbUrl, playOnlineItem, saveOnlineTrack,
      youtubePlayerHost, isYouTubeTrack,
      findSavedOnline, isOfflineSaved, canSaveOfflineTrack, toggleOffline, downloadHref, canDownloadTrack,
      audioEl, lyricsBox, activeLyricIndex, lyricsSynced, lyricsPlain, lyricsState, loadLyrics,
      initCatalog, playTrack, togglePlay, nextTrack, prevTrack, playRandom,
      onEnded, seekTo, onTimeUpdate, onLoadedMetadata, onAudioError,
      safeUrl: Player.safeUrl,
      formatTime: Player.formatTime,
    };
  },
}).mount("#app");
