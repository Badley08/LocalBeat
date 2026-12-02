// Main Vue 3 application controller
const { createApp, ref, computed, watch, onMounted, nextTick } = Vue;
const Catalog = window.LocalBeatCatalog;
const Player = window.LocalBeatPlayer;
const Lyrics = window.LocalBeatLyrics;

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

    const lyricsSynced = ref([]);
    const lyricsPlain = ref("");
    const lyricsState = ref("idle");
    const audioEl = ref(null);
    const lyricsBox = ref(null);
    let fuse = null;
    let toastTimer = null;

    const showToast = (msg) => {
      toastMessage.value = msg;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastMessage.value = "";
      }, 3500);
    };

    const initCatalog = async () => {
      fatalError.value = "";
      splashVisible.value = true;
      splashStatus.value = "Chargement du catalogue...";

      const minSplashDelay = new Promise((resolve) => setTimeout(resolve, 1100));

      try {
        const [loadedTracks] = await Promise.all([Catalog.loadCatalog(), minSplashDelay]);
        tracks.value = loadedTracks;
        fuse = Catalog.createSearchIndex(loadedTracks);
        picks.value = [...loadedTracks].sort(() => Math.random() - 0.5).slice(0, 12);
      } catch (err) {
        await minSplashDelay;
        fatalError.value = err.message;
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
      return [...map.values()].reverse().slice(0, 10);
    });
    const albumLabel = computed(() => {
      const t = tracks.value.find((x) => albumKey(x) === albumFilter.value);
      return t ? t.album || t.title : "";
    });
    const setTab = (t, focus) => {
      albumFilter.value = "";
      tab.value = t;
      window.scrollTo(0, 0);
      if (focus) nextTick(() => document.querySelector(".search-wrap input")?.focus());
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
    watch(showLyrics, (v) => v && scrollToActive(false));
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

    const playTrack = (track) => {
      currentTrack.value = track;
      loadLyrics(track);
      audioEl.value.src = Player.safeUrl(track.audio);
      audioEl.value.play().catch((err) => {
        console.error("[LocalBeat] Play promise rejected:", err);
        showToast("Oops (0_0) Lecture bloquée par le navigateur.");
      });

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
      if (repeat.value) {
        audioEl.value.currentTime = 0;
        audioEl.value.play();
      } else {
        nextTrack();
      }
    };

    const seekTo = (sec) => {
      if (audioEl.value) audioEl.value.currentTime = Number(sec);
    };

    const onTimeUpdate = () => {
      currentTime.value = audioEl.value?.currentTime || 0;
    };

    const onLoadedMetadata = () => {
      duration.value = audioEl.value?.duration || 0;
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
      audioEl, lyricsBox, activeLyricIndex, lyricsSynced, lyricsPlain, lyricsState, loadLyrics,
      initCatalog, playTrack, togglePlay, nextTrack, prevTrack, playRandom,
      onEnded, seekTo, onTimeUpdate, onLoadedMetadata, onAudioError,
      safeUrl: Player.safeUrl,
      formatTime: Player.formatTime,
    };
  },
}).mount("#app");