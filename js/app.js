// Main Vue 3 application controller
const { createApp, ref, reactive, computed, watch, onMounted, nextTick } = Vue;
const Catalog = window.LocalBeatCatalog;
const Player = window.LocalBeatPlayer;
const Lyrics = window.LocalBeatLyrics;
const Store = window.LocalBeatStorage;

const OFFLINE_CACHE = "lb-offline-v1";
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
    const onlineSource = ref("soundcloud");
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

    const ensurePersistentStorage = async () => {
      try {
        if (navigator.storage?.persisted && !(await navigator.storage.persisted())) {
          await navigator.storage.persist?.();
        }
      } catch { }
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
        if (currentTrack.value) {
          const t = Math.floor(audioEl.value?.currentTime ?? currentTime.value ?? 0);
          positions[currentTrack.value.id] = t;
          const keys = Object.keys(positions);
          if (keys.length > 60) delete positions[keys[0]];
        }
        localStorage.setItem(
          PLAYBACK_KEY,
          JSON.stringify({
            trackId: currentTrack.value?.id || prev.trackId || null,
            time: Math.floor(audioEl.value?.currentTime ?? currentTime.value ?? 0),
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
      if (!("caches" in window)) return;
      try {
        const cache = await caches.open(OFFLINE_CACHE);
        const keys = await cache.keys();
        const urls = new Set(keys.map((r) => r.url));
        for (const t of tracks.value) {
          const abs = new URL(Player.safeUrl(t.audio), location.href).href;
          offlineIds[t.id] = urls.has(abs);
        }
      } catch { }
    };

    const isOfflineSaved = (track) => !!(track && offlineIds[track.id]);

    const cacheTrackOffline = async (track) => {
      if (!("caches" in window)) {
        throw new Error("Cache hors ligne non supporté");
      }
      await ensurePersistentStorage();
      const cache = await caches.open(OFFLINE_CACHE);
      const audioUrl = Player.safeUrl(track.audio);
      const audioRes = await fetch(audioUrl);
      if (!audioRes.ok) throw new Error(`Audio HTTP ${audioRes.status}`);
      const audioClone = audioRes.clone();
      await cache.put(audioUrl, audioRes);
      let coverBlob = null;
      if (track.cover) {
        try {
          const coverUrl = Player.safeUrl(track.cover);
          const coverRes = await fetch(coverUrl);
          if (coverRes.ok) {
            coverBlob = await coverRes.clone().blob();
            await cache.put(coverUrl, coverRes);
          }
        } catch { }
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
      if (Store && !track.localFolder) {
        try {
          const audioBlob = await audioClone.blob();
          await Store.saveTrackToFolder(track, audioBlob, coverBlob, lyr);
        } catch {}
      }
      offlineIds[track.id] = true;
    };

    const toggleOffline = async (track) => {
      if (!track || !("caches" in window)) {
        showToast("Hors ligne indisponible sur ce navigateur.");
        return;
      }
      try {
        const cache = await caches.open(OFFLINE_CACHE);
        const audioUrl = Player.safeUrl(track.audio);
        if (offlineIds[track.id]) {
          await cache.delete(audioUrl);
          if (track.cover) await cache.delete(Player.safeUrl(track.cover));
          offlineIds[track.id] = false;
          showToast("Retiré du stockage hors ligne");
        } else {
          showToast("Sauvegarde iPhone en cours...");
          await cacheTrackOffline(track);
          showToast("Sauvegardé hors ligne (audio + pochette)");
        }
      } catch (err) {
        showToast("Erreur sauvegarde : " + (err.message || "réseau"));
      }
    };

    const syncFolderTracks = async (catalogList = []) => {
      if (!Store) return catalogList;
      const { tracks: fsTracks, folderStatus } = await Store.scanAll();
      folderNeedsPerm.value = Boolean(folderStatus?.hasHandle && !folderStatus?.granted);
      folderName.value = folderStatus?.name || "localbeat";
      const seen = new Set(fsTracks.map((t) => t.id));
      const saved = readUserTracks().filter((t) => !seen.has(t.id));
      for (const t of saved) seen.add(t.id);
      return [...fsTracks, ...saved, ...catalogList.filter((t) => !seen.has(t.id))];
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
          fatalError.value = err.message;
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

    const apiBase = ref(location.port === "8000" ? "" : `http://${location.hostname || "127.0.0.1"}:8000`);

    const onlineThumbUrl = (item) => {
      if (!item?.thumbnail) return "";
      if (item.source === "audius" && !apiBase.value) return item.thumbnail;
      return `${apiBase.value}/api/thumb?url=${encodeURIComponent(item.thumbnail)}`;
    };

    const toTrack = (item) => ({
      id: `${item.source}:${item.id}`,
      title: item.title,
      artist: item.artist,
      album: item.source === "youtube" ? "YouTube" : "SoundCloud",
      genre: item.source === "youtube" ? "YouTube" : "SoundCloud",
      duration: item.duration || 0,
      audio: item.directStreamUrl || `${apiBase.value}/api/stream?source=${encodeURIComponent(item.source)}&id=${encodeURIComponent(item.id)}`,
      cover: onlineThumbUrl(item),
      source: item.source,
      lyricsSynced: [],
      lyricsPlain: "",
    });

    const findSavedOnline = (item) => {
      const id = `${item.source}:${item.id}`;
      return tracks.value.find((t) => t.id === id) || null;
    };

    const setOnlineSource = (src) => {
      onlineSource.value = src;
      if (onlineQuery.value.trim()) searchOnline();
    };

    const searchAudiusDirect = async (q) => {
      const res = await fetch(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=LocalBeat`);
      if (!res.ok) throw new Error(`Audius HTTP ${res.status}`);
      const json = await res.json();
      return (json?.data || [])
        .filter((t) => t.is_streamable !== false)
        .slice(0, 15)
        .map((t) => ({
          id: String(t.id),
          source: "audius",
          title: t.title || "Sans titre",
          artist: t.user?.name || "Artiste inconnu",
          duration: Math.round(t.duration || 0),
          thumbnail: t.artwork?.["480x480"] || t.artwork?.["150x150"] || "",
          directStreamUrl: t.stream?.url || `https://discoveryprovider.audius.co/v1/tracks/${t.id}/stream?app_name=LocalBeat`,
        }));
    };

    const searchOnline = async () => {
      const q = onlineQuery.value.trim();
      if (!q || onlineLoading.value) return;

      const cacheKey = `lb_search_v1:${onlineSource.value}:${q.toLowerCase()}`;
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
        const res = await fetch(`${apiBase.value}/api/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(onlineSource.value)}`);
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
        if (onlineSource.value === "audius") {
          try {
            onlineResults.value = await searchAudiusDirect(q);
            return;
          } catch { }
        }
        if (err.message === "NO_API_BACKEND" || /Failed to fetch|NetworkError/i.test(err.message)) {
          onlineError.value = "Lance `node server.js` (port 8000) ou déploie sur Cloudflare Pages.";
        } else {
          onlineError.value = "Erreur recherche : " + (err.message || "serveur inaccessible");
        }
      } finally {
        onlineLoading.value = false;
      }
    };

    const playOnlineItem = (item) => {
      const existing = findSavedOnline(item);
      playTrack(existing || toTrack(item));
    };

    const saveOnlineTrack = async (item) => {
      const existing = findSavedOnline(item);
      if (existing) {
        playTrack(existing);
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

        showToast("Ajouté ! Mise en cache iPhone...");
        await cacheTrackOffline(track);
        Lyrics.load(track).catch(() => { });
        showToast("Sauvegardé sur ton iPhone ✓");
      } catch (err) {
        showToast("Ajouté à la bibliothèque (stream)");
      } finally {
        downloadingIds[item.id] = false;
      }
    };

    const downloadHref = (track) => {
      if (!track) return "#";
      const fname = `${track.artist || "LocalBeat"} - ${track.title || "titre"}.m4a`;
      if (track.audio.startsWith("/api/stream")) {
        return `${track.audio}&dl=${encodeURIComponent(fname)}`;
      }
      return Player.safeUrl(track.audio);
    };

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

    const playTrack = (track) => {
      savePlaybackState(true);
      currentTrack.value = track;
      lyricsSynced.value = []; lyricsPlain.value = ""; lyricsState.value = "idle";
      if (showLyrics.value) loadLyrics(track);
      const savedPos = Number(readPlaybackState().positions?.[track.id] || 0);
      pendingSeek = savedPos > 5 && (!track.duration || savedPos < track.duration - 5) ? savedPos : 0;
      currentTime.value = pendingSeek;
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
      if (!audioEl.value) return;
      if (audioEl.value.paused) {
        audioEl.value.play().catch((err) => console.error("[LocalBeat] Resume failed:", err));
      } else {
        audioEl.value.pause();
        savePlaybackState(true);
      }
    };

    const nextTrack = () => {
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
        audioEl.value.currentTime = 0;
        audioEl.value.play();
      } else {
        nextTrack();
      }
    };

    const seekTo = (sec) => {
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
      showToast(Player.describeAudioError(audioEl.value, currentTrack.value));
    };

    return {
      splashVisible, splashStatus, fatalError, toastMessage,
      tracks, query, selectedGenre, genres, filteredTracks,
      currentTrack, isPlaying, currentTime, duration, progressPercent,
      showFull, showLyrics, shuffle, repeat,
      tab, albumFilter, albumLabel, albums, picks, setTab, openAlbum,
      onlineQuery, onlineSource, onlineResults, onlineLimit, visibleOnlineResults, onlineLoading, onlineError,
      downloadingIds, offlineIds, exploreInput, folderInput, folderNeedsPerm, folderName,
      storagePromptVisible, canPickDir,
      pickPersonalFolder, reauthorizePersonalFolder, onFolderFilesPicked,
      grantStorageAccess, importFromPopup, dismissStoragePrompt,
      setOnlineSource, searchOnline, onlineThumbUrl, playOnlineItem, saveOnlineTrack,
      findSavedOnline, isOfflineSaved, toggleOffline, downloadHref,
      audioEl, lyricsBox, activeLyricIndex, lyricsSynced, lyricsPlain, lyricsState, loadLyrics,
      initCatalog, playTrack, togglePlay, nextTrack, prevTrack, playRandom,
      onEnded, seekTo, onTimeUpdate, onLoadedMetadata, onAudioError,
      safeUrl: Player.safeUrl,
      formatTime: Player.formatTime,
    };
  },
}).mount("#app");
