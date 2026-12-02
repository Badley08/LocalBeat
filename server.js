// LocalBeat — Serveur Node.js pur (zéro dépendance, zéro téléchargement sur le PC)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8000;
const YT_API_KEY = process.env.YT_API_KEY || "AIzaSyCUxgPxoPJ36LBOrYvhK3isXnFWjFbNkAw";
const ytUrlCache = new Map();
const searchCache = new Map();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const NOISE_RE =
  /\s*[\(\[]\s*(official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)|lyrics?|clip\s*officiel|audio\s*officiel|hd|4k|hq|explicit|feat\.?[^\)\]]*)\s*[\)\]]/gi;

let audiusHost = null;

function cleanMeta(rawTitle, rawArtist) {
  let title = String(rawTitle || "").trim();
  let artist = String(rawArtist || "").replace(/\s*-\s*Topic$/i, "").trim();
  if (title.includes(" - ")) {
    const [left, right] = title.split(" - ", 2);
    if (left.trim() && right.trim()) {
      artist = left.trim();
      title = right.trim();
    }
  }
  title = title.replace(NOISE_RE, "").replace(/^[\s\-|]+|[\s\-|]+$/g, "");
  return { title: title || rawTitle || "Sans titre", artist: artist || rawArtist || "Artiste inconnu" };
}

function parseDuration(text) {
  if (!text) return 0;
  const parts = String(text).trim().split(":").map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

// 1. Scraping YouTube pur JS (ytInitialData)
async function searchYouTube(query, limit = 15) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
      Cookie: "CONSENT=YES+cb.20210328-17-p0.en+FX+667",
    },
  });
  if (!res.ok) throw new Error(`YouTube HTTP ${res.status}`);
  const html = await res.text();
  const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!match) throw new Error("ytInitialData introuvable sur YouTube");

  const data = JSON.parse(match[1]);
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];

  const results = [];
  for (const sec of sections) {
    const items = sec?.itemSectionRenderer?.contents || [];
    for (const item of items) {
      const v = item.videoRenderer;
      if (!v || !v.videoId) continue;
      const dur = parseDuration(v.lengthText?.simpleText);
      if (dur <= 0 || dur > 1800) continue;

      const rawTitle = (v.title?.runs || []).map((r) => r.text).join("");
      const rawArtist = (v.ownerText?.runs || []).map((r) => r.text).join("");
      const { title, artist } = cleanMeta(rawTitle, rawArtist);
      const thumbs = v.thumbnail?.thumbnails || [];
      const thumbnail = thumbs.at(-1)?.url || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

      results.push({
        id: v.videoId,
        source: "youtube",
        title,
        artist,
        duration: dur,
        thumbnail,
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

// 1b. Fallback YouTube Data API v3 (si le scraping échoue ou est bloqué)
async function searchYouTubeAPI(query, limit = 12) {
  if (!YT_API_KEY) throw new Error("Clé API YouTube manquante");
  const url =
    `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10` +
    `&maxResults=${limit}&q=${encodeURIComponent(query)}&key=${encodeURIComponent(YT_API_KEY)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`YouTube API HTTP ${res.status}`);
  const data = await res.json();
  return (data.items || [])
    .filter((it) => it.id?.videoId)
    .map((it) => {
      const s = it.snippet || {};
      const { title, artist } = cleanMeta(s.title || "", s.channelTitle || "");
      const thumb = s.thumbnails?.high?.url || s.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${it.id.videoId}/hqdefault.jpg`;
      return {
        id: it.id.videoId,
        source: "youtube",
        title,
        artist,
        duration: 0,
        thumbnail: thumb,
      };
    });
}

async function searchYouTubeHybrid(query, limit = 12) {
  const key = `yt:${query.toLowerCase()}`;
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) return cached.results;

  let results = [];
  try {
    results = await searchYouTube(query, limit);
  } catch {
    results = [];
  }
  if (!results.length && YT_API_KEY) {
    results = await searchYouTubeAPI(query, limit);
  }
  searchCache.set(key, { ts: Date.now(), results });
  return results;
}

// 2. Alternative zéro API : SoundCloud (gros catalogue rap/mainstream, résolution en mémoire)
async function searchSoundCloud(query, limit = 15) {
  const { stdout } = await execFileAsync(
    "python",
    ["-m", "yt_dlp", "--no-check-certificates", "--flat-playlist", "--dump-single-json", `scsearch${limit}:${query}`],
    { timeout: 20000, maxBuffer: 8 * 1024 * 1024 }
  );
  const data = JSON.parse(stdout.replace(/^\uFEFF/, ""));
  return (data.entries || [])
    .filter((e) => e.webpage_url || e.url)
    .map((e) => {
      const thumbs = e.thumbnails || [];
      const t500 = thumbs.find((x) => x.id === "t500x500")?.url || thumbs.at(-1)?.url || e.thumbnail || "";
      const { title, artist } = cleanMeta(e.track || e.title || "", e.uploader || "");
      return {
        id: e.webpage_url || e.url,
        source: "soundcloud",
        title,
        artist,
        duration: Math.round(e.duration || 0),
        thumbnail: t500,
      };
    });
}

// Résolution flux audio YouTube / SoundCloud en mémoire (zéro fichier écrit sur le PC)
async function resolveAudioUrl(source, idOrUrl) {
  const cacheKey = `${source}:${idOrUrl}`;
  const cached = ytUrlCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 25 * 60 * 1000) return cached.data;

  const target = source === "soundcloud" ? idOrUrl : `https://www.youtube.com/watch?v=${idOrUrl}`;
  const fmt = source === "soundcloud" ? "bestaudio[protocol^=http]/bestaudio" : "bestaudio[ext=m4a]/bestaudio";
  const { stdout } = await execFileAsync(
    "python",
    ["-m", "yt_dlp", "--no-check-certificates", "--no-playlist", "-g", "-f", fmt, target],
    { timeout: 20000 }
  );
  const directUrl = stdout.trim().split(/\r?\n/)[0];
  if (!directUrl) throw new Error(`Impossible de résoudre le flux ${source}`);
  const mime = directUrl.includes("mime=audio%2Fmp4") ? "audio/mp4" : source === "soundcloud" ? "audio/mpeg" : "audio/webm";
  const data = { url: directUrl, mime };
  ytUrlCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

function sendJson(res, code, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Range, Content-Type",
  });
  res.end(body);
}

async function proxyRemote(req, res, targetUrl, fallbackMime = "application/octet-stream", downloadName = "") {
  const headers = { "User-Agent": UA };
  if (req.headers.range) headers.Range = req.headers.range;
  const upstream = await fetch(targetUrl, { headers });
  if (!upstream.ok && upstream.status !== 206) {
    res.writeHead(upstream.status, { "Access-Control-Allow-Origin": "*" });
    return res.end();
  }
  const outHeaders = {
    "Content-Type": upstream.headers.get("content-type") || fallbackMime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=3600",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
  };
  for (const h of ["content-length", "content-range"]) {
    const v = upstream.headers.get(h);
    if (v) outHeaders[h] = v;
  }
  if (downloadName) {
    outHeaders["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  }
  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body) return res.end();
  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.writableEnded) res.write(value);
    }
  } catch {
    // Client disconnected
  } finally {
    if (!res.writableEnded) res.end();
  }
}

function serveStatic(req, res, reqPath) {
  const clean = decodeURIComponent(reqPath === "/" ? "/index.html" : reqPath);
  const full = path.resolve(__dirname, "." + clean);
  if (!full.startsWith(__dirname) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404);
    return res.end("Not found");
  }
  const stat = fs.statSync(full);
  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const range = req.headers.range;

  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, {
        "Content-Type": type,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": end - start + 1,
        "Accept-Ranges": "bytes",
      });
      return fs.createReadStream(full, { start, end }).pipe(res);
    }
  }

  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
  });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Range, Content-Type",
      });
      return res.end();
    }
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (url.pathname === "/api/search") {
      const q = (url.searchParams.get("q") || "").trim();
      const source = (url.searchParams.get("source") || "youtube").toLowerCase();
      if (!q) return sendJson(res, 400, { error: "Requête vide" });
      const results = source === "soundcloud" ? await searchSoundCloud(q) : await searchYouTubeHybrid(q);
      return sendJson(res, 200, { results, source });
    }

    if (url.pathname === "/api/stream") {
      const source = (url.searchParams.get("source") || "youtube").toLowerCase();
      const id = url.searchParams.get("id") || "";
      const dl = url.searchParams.get("dl") || "";
      const { url: audioUrl, mime } = await resolveAudioUrl(source, id);
      return await proxyRemote(req, res, audioUrl, mime, dl);
    }

    if (url.pathname === "/api/thumb") {
      const target = url.searchParams.get("url") || "";
      if (!/^https:\/\/(i\.ytimg\.com|yt3\.ggpht\.com|i1\.sndcdn\.com|.*audius)/i.test(target)) {
        res.writeHead(400);
        return res.end("Invalid thumbnail URL");
      }
      return await proxyRemote(req, res, target, "image/jpeg");
    }

    return serveStatic(req, res, url.pathname);
  } catch (err) {
    return sendJson(res, 502, { error: err.message || "Erreur serveur" });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`LocalBeat pure-JS server running on http://0.0.0.0:${PORT}`);
});
