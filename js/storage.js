// Stockage durable : Dossier Perso (File System Access API) + OPFS (iOS 15.2+) + IndexedDB
window.LocalBeatStorage = (() => {
  const DB_NAME = "lb_fs_v1";
  const STORE = "handles";
  const OFFLINE_STORE = "offlineMedia";
  const DB_VERSION = 2;
  const DIR_KEY = "musicDir";
  const AUDIO_EXT = /\.(mp3|m4a|ogg|wav|flac|aac)$/i;
  const IMG_EXT = /\.(jpg|jpeg|png|webp)$/i;

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE);
        }
        if (!req.result.objectStoreNames.contains(OFFLINE_STORE)) {
          req.result.createObjectStore(OFFLINE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbGet(key) {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  async function dbSet(key, val) {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        const req = tx.objectStore(STORE).put(val, key);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {}
  }

  const slug = (s) =>
    String(s || "track")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 36) || "track";

  function baseFilename(artist, title) {
    return `${slug(artist)}-${slug(title)}`;
  }

  function parseFilenameMeta(name) {
    const stem = name.replace(/\.[^.]+$/, "");
    if (stem.includes("-")) {
      const [a, ...rest] = stem.split("-");
      return { artist: a.trim() || "Dossier Perso", title: rest.join("-").trim() || stem };
    }
    return { artist: "Dossier Perso", title: stem };
  }

  async function requestPersist() {
    try {
      if (!navigator.storage?.persisted || !navigator.storage?.persist) return false;
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }

  async function getOfflineTrack(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE, "readonly");
      const req = tx.objectStore(OFFLINE_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error || new Error("Lecture IndexedDB annulée"));
    });
  }

  async function getOfflineTracks() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE, "readonly");
      const req = tx.objectStore(OFFLINE_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error || new Error("Lecture IndexedDB annulée"));
    });
  }

  async function getOfflineTrackIds() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE, "readonly");
      const req = tx.objectStore(OFFLINE_STORE).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error || new Error("Lecture IndexedDB annulée"));
    });
  }

  async function saveOfflineTrack(track, audioBlob, coverBlob, lyrics) {
    const db = await openDB();
    const record = {
      id: track.id,
      audioBlob,
      coverBlob: coverBlob || null,
      title: track.title,
      artist: track.artist,
      album: track.album,
      genre: track.genre,
      duration: track.duration,
      audioUrl: track.audio,
      coverUrl: track.cover,
      lyricsSynced: lyrics?.synced || track.lyricsSynced || [],
      lyricsPlain: lyrics?.plain || track.lyricsPlain || "",
      savedAt: Date.now(),
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE, "readwrite");
      tx.objectStore(OFFLINE_STORE).put(record, track.id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Écriture IndexedDB annulée"));
    });
    return record;
  }

  async function deleteOfflineTrack(id) {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE, "readwrite");
      tx.objectStore(OFFLINE_STORE).delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Suppression IndexedDB annulée"));
    });
  }

  async function getOpfsDir() {
    if (!navigator.storage?.getDirectory) return null;
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle("localbeat", { create: true });
  }

  const supportsDirectoryPicker = () => typeof window.showDirectoryPicker === "function";

  async function pickFolder() {
    if (!supportsDirectoryPicker()) return null;
    const handle = await window.showDirectoryPicker({ id: "localbeat-music", mode: "readwrite" });
    await dbSet(DIR_KEY, handle);
    await requestPersist();
    return handle;
  }

  async function getSavedFolderStatus() {
    const handle = await dbGet(DIR_KEY);
    if (!handle) return { hasHandle: false, granted: false, name: "" };
    try {
      const perm = await handle.queryPermission({ mode: "readwrite" });
      return { hasHandle: true, granted: perm === "granted", name: handle.name || "localbeat", handle };
    } catch {
      return { hasHandle: true, granted: false, name: handle.name || "localbeat", handle };
    }
  }

  async function reauthorizeFolder() {
    const handle = await dbGet(DIR_KEY);
    if (!handle) return null;
    const perm = await handle.requestPermission({ mode: "readwrite" });
    return perm === "granted" ? handle : null;
  }

  function parseLrc(txt) {
    const out = [];
    for (const raw of String(txt || "").split(/\r?\n/)) {
      const re = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
      const times = [];
      let m;
      while ((m = re.exec(raw))) times.push(+m[1] * 60 + +m[2]);
      const text = raw.replace(/\[[^\]]*\]/g, "").trim();
      times.forEach((time) => out.push({ time, text }));
    }
    return out.sort((a, b) => a.time - b.time);
  }

  function toLrc(synced) {
    return (synced || [])
      .map((l) => {
        const mins = String(Math.floor((l.time || 0) / 60)).padStart(2, "0");
        const secs = ((l.time || 0) % 60).toFixed(2).padStart(5, "0");
        return `[${mins}:${secs}]${l.text || ""}`;
      })
      .join("\n");
  }

  async function readDirTracks(dirHandle, originLabel) {
    const entries = new Map();
    for await (const [name, handle] of dirHandle.entries()) {
      if (handle.kind === "file") entries.set(name, handle);
    }

    const tracks = [];
    for (const [name, handle] of entries.entries()) {
      if (!AUDIO_EXT.test(name)) continue;
      const stem = name.replace(/\.[^.]+$/, "");
      const file = await handle.getFile();
      const audioUrl = URL.createObjectURL(file);

      let coverUrl = "";
      for (const ext of [".jpg", ".jpeg", ".png", ".webp"]) {
        const imgHandle = entries.get(stem + ext);
        if (imgHandle) {
          const imgFile = await imgHandle.getFile();
          coverUrl = URL.createObjectURL(imgFile);
          break;
        }
      }

      let meta = parseFilenameMeta(name);
      const jsonHandle = entries.get(stem + ".json");
      if (jsonHandle) {
        try {
          const txt = await (await jsonHandle.getFile()).text();
          meta = { ...meta, ...JSON.parse(txt) };
        } catch {}
      }
      if (!meta.lyricsSynced?.length && !meta.lyricsPlain) {
        const lrcHandle = entries.get(stem + ".lrc");
        if (lrcHandle) {
          try {
            const lrcTxt = await (await lrcHandle.getFile()).text();
            const synced = parseLrc(lrcTxt);
            meta.lyricsSynced = synced;
            meta.lyricsPlain = synced.length ? "" : lrcTxt.trim();
          } catch {}
        }
      }

      tracks.push({
        id: meta.id || `fs:${originLabel}:${stem}`,
        title: meta.title,
        artist: meta.artist,
        album: meta.album || originLabel,
        genre: meta.genre || "Dossier Perso",
        duration: meta.duration || 0,
        audio: audioUrl,
        cover: coverUrl,
        fileName: name,
        localFolder: true,
        lyricsSynced: meta.lyricsSynced || [],
        lyricsPlain: meta.lyricsPlain || "",
      });
    }
    return tracks;
  }

  async function scanAll() {
    const all = [];
    const seen = new Set();

    // 1. Dossier perso choisi via File System Access API (si autorisé)
    const status = await getSavedFolderStatus();
    if (status.granted && status.handle) {
      try {
        const list = await readDirTracks(status.handle, status.name);
        for (const t of list) {
          seen.add(t.id);
          all.push(t);
        }
      } catch {}
    }

    // 2. OPFS sandbox localbeat/ (persistant sur iOS 15.2+ et desktop)
    try {
      const opfs = await getOpfsDir();
      if (opfs) {
        const list = await readDirTracks(opfs, "LocalBeat");
        for (const t of list) {
          if (!seen.has(t.id)) {
            seen.add(t.id);
            all.push(t);
          }
        }
      }
    } catch {}

    return { tracks: all, folderStatus: status };
  }

  async function writeFileToDir(dirHandle, filename, blob) {
    const fh = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fh.createWritable();
    await writable.write(blob);
    await writable.close();
  }

  async function saveTrackToFolder(track, audioBlob, coverBlob, lyrics) {
    await requestPersist();
    const base = baseFilename(track.artist, track.title);
    const ext = audioBlob.type?.includes("mpeg") ? ".mp3" : ".m4a";
    const audioName = base + ext;
    const synced = lyrics?.synced || track.lyricsSynced || [];
    const plain = lyrics?.plain || track.lyricsPlain || "";
    const metaJson = JSON.stringify(
      {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album || "LocalBeat",
        genre: track.genre || "Dossier Perso",
        duration: track.duration || 0,
        lyricsSynced: synced,
        lyricsPlain: plain,
      },
      null,
      2
    );

    const targets = [];
    const status = await getSavedFolderStatus();
    if (status.granted && status.handle) targets.push(status.handle);
    const opfs = await getOpfsDir();
    if (opfs) targets.push(opfs);

    for (const dir of targets) {
      await writeFileToDir(dir, audioName, audioBlob);
      if (coverBlob) await writeFileToDir(dir, base + ".jpg", coverBlob);
      if (synced.length || plain) {
        const lrcContent = synced.length ? toLrc(synced) : plain;
        await writeFileToDir(dir, base + ".lrc", new Blob([lrcContent], { type: "text/plain;charset=utf-8" }));
      }
      await writeFileToDir(dir, base + ".json", new Blob([metaJson], { type: "application/json" }));
    }

    return {
      ...track,
      audio: URL.createObjectURL(audioBlob),
      cover: coverBlob ? URL.createObjectURL(coverBlob) : track.cover,
      fileName: audioName,
      localFolder: true,
      lyricsSynced: synced,
      lyricsPlain: plain,
    };
  }

  async function importPickedFiles(fileList) {
    await requestPersist();
    const files = Array.from(fileList || []);
    const imgs = new Map();
    for (const f of files) {
      if (IMG_EXT.test(f.name)) imgs.set(f.name.replace(/\.[^.]+$/, "").toLowerCase(), f);
    }

    const opfs = await getOpfsDir();
    const status = await getSavedFolderStatus();
    const targetDir = (status.granted && status.handle) || opfs;
    if (!targetDir) return 0;

    let count = 0;
    for (const f of files) {
      if (!AUDIO_EXT.test(f.name)) continue;
      await writeFileToDir(targetDir, f.name, f);
      const stem = f.name.replace(/\.[^.]+$/, "").toLowerCase();
      const img = imgs.get(stem);
      if (img) await writeFileToDir(targetDir, f.name.replace(/\.[^.]+$/, "") + ".jpg", img);
      count++;
    }
    return count;
  }

  return {
    supportsDirectoryPicker,
    pickFolder,
    getSavedFolderStatus,
    reauthorizeFolder,
    scanAll,
    saveTrackToFolder,
    importPickedFiles,
    requestPersist,
    getOfflineTrack,
    getOfflineTracks,
    getOfflineTrackIds,
    saveOfflineTrack,
    deleteOfflineTrack,
  };
})();
