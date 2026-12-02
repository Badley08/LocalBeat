// Cloudflare Pages Function: /api/search (Scraping ytInitialData + Fallback YouTube Data API v3)
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const NOISE_RE =
  /\s*[\(\[]\s*(official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)|lyrics?|clip\s*officiel|audio\s*officiel|hd|4k|hq|explicit|feat\.?[^\)\]]*)\s*[\)\]]/gi;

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

async function scrapeYouTube(query, limit = 12) {
  const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, {
    headers: {
      "User-Agent": UA,
      "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
      Cookie: "CONSENT=YES+cb.20210328-17-p0.en+FX+667",
    },
  });
  if (!res.ok) throw new Error(`YouTube HTTP ${res.status}`);
  const html = await res.text();
  const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!match) throw new Error("ytInitialData introuvable");
  const data = JSON.parse(match[1]);
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  const results = [];
  for (const sec of sections) {
    for (const item of sec?.itemSectionRenderer?.contents || []) {
      const v = item.videoRenderer;
      if (!v?.videoId) continue;
      const dur = parseDuration(v.lengthText?.simpleText);
      if (dur <= 0 || dur > 1800) continue;
      const rawTitle = (v.title?.runs || []).map((r) => r.text).join("");
      const rawArtist = (v.ownerText?.runs || []).map((r) => r.text).join("");
      const { title, artist } = cleanMeta(rawTitle, rawArtist);
      const thumbs = v.thumbnail?.thumbnails || [];
      results.push({
        id: v.videoId,
        source: "youtube",
        title,
        artist,
        duration: dur,
        thumbnail: thumbs.at(-1)?.url || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

async function searchYouTubeAPI(query, apiKey, limit = 12) {
  const url =
    `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10` +
    `&maxResults=${limit}&q=${encodeURIComponent(query)}&key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`YouTube API HTTP ${res.status}`);
  const data = await res.json();
  return (data.items || [])
    .filter((it) => it.id?.videoId)
    .map((it) => {
      const s = it.snippet || {};
      const { title, artist } = cleanMeta(s.title || "", s.channelTitle || "");
      return {
        id: it.id.videoId,
        source: "youtube",
        title,
        artist,
        duration: 0,
        thumbnail: s.thumbnails?.high?.url || s.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${it.id.videoId}/hqdefault.jpg`,
      };
    });
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  const source = (url.searchParams.get("source") || "youtube").toLowerCase();
  if (!q) {
    return new Response(JSON.stringify({ error: "Requête vide" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }
  if (source !== "youtube") {
    return new Response(JSON.stringify({ error: "Source de recherche inconnue." }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const apiKey = env.YT_API_KEY || "AIzaSyCUxgPxoPJ36LBOrYvhK3isXnFWjFbNkAw";
  let results = [];
  try {
    results = await scrapeYouTube(q, 12);
  } catch {
    results = [];
  }
  if (!results.length && apiKey) {
    try {
      results = await searchYouTubeAPI(q, apiKey, 12);
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), { status: 502, headers: { "Content-Type": "application/json" } });
    }
  }

  return new Response(JSON.stringify({ results, source: "youtube" }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=900",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
