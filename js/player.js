// Audio utility helpers, Media Session integration, and error translation
window.LocalBeatPlayer = {
  safeUrl(path) {
    if (!path) return "";
    if (/^(https?:|blob:|data:|\/api\/)/i.test(path)) return path;
    return path.split("/").map(encodeURIComponent).join("/");
  },

  formatTime(seconds) {
    const total = Math.floor(seconds || 0);
    const mins = Math.floor(total / 60);
    const secs = String(total % 60).padStart(2, "0");
    return `${mins}:${secs}`;
  },

  findActiveLyricIndex(lines, currentTime) {
    if (!lines || !lines.length) return -1;
    let index = -1;
    for (let i = 0; i < lines.length; i++) {
      if (currentTime >= lines[i].time) {
        index = i;
      } else {
        break;
      }
    }
    return index;
  },

  updateMediaSession(track, handlers) {
    if (!("mediaSession" in navigator) || !track) return;

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || "LocalBeat",
        artwork: track.cover ? [{ src: this.safeUrl(track.cover) }] : [],
      });
      navigator.mediaSession.setActionHandler("play", handlers.onPlay);
      navigator.mediaSession.setActionHandler("pause", handlers.onPause);
      navigator.mediaSession.setActionHandler("previoustrack", handlers.onPrev);
      navigator.mediaSession.setActionHandler("nexttrack", handlers.onNext);
    } catch (err) {
      console.error("[LocalBeat] MediaSession setup failed:", err);
    }
  },

  describeAudioError(audioElement, track) {
    const mediaErr = audioElement && audioElement.error;
    console.error("[LocalBeat] Audio playback error:", {
      track: track ? track.audio : null,
      code: mediaErr ? mediaErr.code : "unknown",
      message: mediaErr ? mediaErr.message : "no details",
    });
    return "Oops (0_0) Impossible de lire ce morceau.";
  },
};
