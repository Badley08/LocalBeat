// Paroles synchronisées via LRCLIB (https://lrclib.net) + vérification de vraie connexion
window.LocalBeatLyrics = (() => {
  const API = "https://lrclib.net/api", KEY = "lb_lyrics_v1:", NEG_TTL = 864e5;
  let okAt = 0, ok = false;
  const sig = (ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };

  // navigator.onLine ment (Wi-Fi sans internet) : on tente vraiment d'atteindre LRCLIB
  async function isOnline() {
    if (!navigator.onLine) return false;
    if (Date.now() - okAt < 20000) return ok;
    try { await fetch(API + "/search?q=ping", { mode: "no-cors", cache: "no-store", signal: sig(4000) }); ok = true; }
    catch { ok = false; }
    okAt = Date.now();
    return ok;
  }

  function parseLRC(txt) {
    const out = [];
    for (const raw of String(txt || "").split(/\r?\n/)) {
      const re = /\[(\d+):(\d+(?:\.\d+)?)\]/g, times = []; let m;
      while ((m = re.exec(raw))) times.push(+m[1] * 60 + +m[2]);
      const text = raw.replace(/\[[^\]]*\]/g, "").trim();
      times.forEach((time) => out.push({ time, text }));
    }
    return out.sort((a, b) => a.time - b.time);
  }

  const qs = (o) => new URLSearchParams(o).toString();
  async function getJSON(url) {
    const r = await fetch(url, { signal: sig(8000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }

  const cleanMeta = (t) => {
    const noise = /\s*[\(\[]\s*(official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)|lyrics?|clip\s*officiel|audio\s*officiel|hd|4k|hq|explicit|feat\.?[^\)\]]*)\s*[\)\]]/gi;
    const pipe = /\s*(\||\/\/|shot\s*by|dir\.?\s*by|prod\.?\s*by).*$/i;
    const title = String(t.title || "").replace(pipe, "").replace(noise, "").trim();
    const artist = String(t.artist || "").replace(/\s*-\s*Topic$/i, "").replace(/a+$/i, (m) => m.length > 2 ? "a" : m).trim();
    return { title: title || t.title, artist: artist || t.artist };
  };

  async function fetchRemote(t) {
    const dur = Math.round(t.duration || 0);
    const meta = cleanMeta(t);
    let hit = await getJSON(`${API}/get?${qs({ track_name: meta.title, artist_name: meta.artist, album_name: t.album || "", duration: dur })}`);
    if (!hit) {
      const list = (await getJSON(`${API}/search?${qs({ track_name: meta.title, artist_name: meta.artist })}`)) || [];
      const near = list.filter((x) => !dur || Math.abs((x.duration || 0) - dur) <= 6);
      hit = near.find((x) => x.syncedLyrics) || near.find((x) => x.plainLyrics) || list[0] || null;
    }
    if (!hit) return null;
    return { synced: parseLRC(hit.syncedLyrics), plain: hit.plainLyrics || "" };
  }

  const read = (id) => { try { return JSON.parse(localStorage.getItem(KEY + id)); } catch { return null; } };
  const write = (id, v) => { try { localStorage.setItem(KEY + id, JSON.stringify(v)); } catch {} };
  const shape = (r) => r.synced.length ? { state: "synced", ...r } : r.plain ? { state: "plain", ...r } : { state: "none", synced: [], plain: "" };

  async function load(track) {
    // 1) paroles déjà présentes dans catalogue.json (jamais modifié)
    if (track.lyricsSynced && track.lyricsSynced.length) return { state: "synced", synced: track.lyricsSynced, plain: track.lyricsPlain || "" };
    if (track.lyricsPlain) return { state: "plain", synced: [], plain: track.lyricsPlain };
    // 2) cache local
    const c = read(track.id);
    if (c && (!c.none || Date.now() - c.t < NEG_TTL)) return c.none ? { state: "none", synced: [], plain: "" } : shape(c);
    // 3) LRCLIB si vraie connexion
    if (!(await isOnline())) return { state: "offline", synced: [], plain: "" };
    try {
      const r = await fetchRemote(track);
      if (!r) { write(track.id, { none: true, t: Date.now() }); return { state: "none", synced: [], plain: "" }; }
      write(track.id, r);
      return shape(r);
    } catch (e) {
      console.error("[LocalBeat] LRCLIB:", e);
      return { state: "error", synced: [], plain: "" };
    }
  }
  return { load, isOnline };
})();