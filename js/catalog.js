// Catalog loader and Fuse.js search index builder
window.LocalBeatCatalog = {
  async loadCatalog() {
    try {
      const response = await fetch("catalogue.json", { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} while fetching catalogue.json`);
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("Invalid catalog format: expected a JSON array");
      }

      if (data.length === 0) {
        console.warn("[LocalBeat] catalogue.json is empty.");
      }

      return data;
    } catch (err) {
      console.error("[LocalBeat] Catalog load failure:", err);
      throw new Error(
        "Impossible de charger le catalogue musical. Vérifie que catalogue.json existe et que le serveur tourne."
      );
    }
  },

  createSearchIndex(tracks) {
    if (typeof Fuse === "undefined") {
      console.error("[LocalBeat] Fuse.js library is missing from vendor/fuse.min.js");
      return null;
    }

    return new Fuse(tracks, {
      keys: [
        { name: "title", weight: 0.45 },
        { name: "artist", weight: 0.35 },
        { name: "album", weight: 0.1 },
        { name: "genre", weight: 0.1 },
      ],
      threshold: 0.35,
      ignoreLocation: true,
    });
  },
};
