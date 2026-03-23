/**
 * TMDB metadata fetching.
 * Simple search by title + year, English metadata preferred.
 * For movies that don't auto-match, use the Admin Panel to manually link via TMDB URL.
 */
const https = require('https');
const { TMDB_API_KEY } = require('./config');

function normalizeSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`´]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'Accept': 'application/json' } }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch { resolve(null); }
      });
    }).on('error', reject);
  });
}

/**
 * Translate text to English using Google's free translate endpoint.
 * Returns the translated string, or the original if translation fails.
 */
async function translateToEnglish(text) {
  if (!text) return text;
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(text)}`;
    const data = await httpsGet(url);
    // Response is [[['translated','original',...],...],...]  
    if (Array.isArray(data) && Array.isArray(data[0])) {
      const translated = data[0].map(seg => seg[0]).join('');
      if (translated && translated.toLowerCase() !== text.toLowerCase()) {
        console.log(`  [translate] "${text}" → "${translated}"`);
        return translated;
      }
    }
  } catch (err) {
    console.error(`  [translate] Failed for "${text}":`, err.message);
  }
  return text; // fallback to original
}

/**
 * Fetch full movie metadata by TMDB ID.
 * - Original-language poster is always used.
 * - If original language is Spanish → Spanish title & blurb.
 * - Otherwise → English title & blurb.
 */
async function fetchById(tmdbId) {
  // 1. Fetch without language param → gives original-language poster + original_language field
  const baseUrl = `https://api.themoviedb.org/3/movie/${tmdbId}?api_key=${TMDB_API_KEY}`;
  const base = await httpsGet(baseUrl);
  if (!base || base.success === false) return null;

  const origLang = base.original_language;   // e.g. 'es', 'en', 'ja'
  let posterPath = base.poster_path || null;

  // 2. Fetch localised metadata: Spanish films → es-ES, everything else → en-US
  const metaLang = origLang === 'es' ? 'es-ES' : 'en-US';
  const locUrl = `${baseUrl}&language=${metaLang}`;
  const loc = await httpsGet(locUrl);
  if (!posterPath && loc?.poster_path) posterPath = loc.poster_path;

  // 3. Fallback: if the localised overview is empty, try the other language
  let title = loc?.title || base.title;
  let blurb = loc?.overview || null;
  if (!blurb) {
    const fbLang = metaLang === 'en-US' ? 'es-ES' : 'en-US';
    const fb = await httpsGet(`${baseUrl}&language=${fbLang}`);
    if (fb?.overview) blurb = fb.overview;
    if (!posterPath && fb?.poster_path) posterPath = fb.poster_path;
  }

  // 4. If poster_path is still missing in movie payloads, query TMDB images directly.
  if (!posterPath) {
    const langs = [origLang, 'es', 'en', 'null']
      .filter(Boolean)
      .map((v) => String(v).toLowerCase());
    const uniqueLangs = [...new Set(langs)];
    const imgUrl = `https://api.themoviedb.org/3/movie/${tmdbId}/images?api_key=${TMDB_API_KEY}&include_image_language=${uniqueLangs.join(',')}`;
    const images = await httpsGet(imgUrl);
    const posters = Array.isArray(images?.posters) ? images.posters : [];
    if (posters.length > 0) {
      posters.sort((a, b) => {
        const scoreA = (a.vote_average || 0) * 100 + (a.vote_count || 0);
        const scoreB = (b.vote_average || 0) * 100 + (b.vote_count || 0);
        if (scoreA !== scoreB) return scoreB - scoreA;
        return (b.width || 0) - (a.width || 0);
      });
      posterPath = posters[0]?.file_path || null;
    }
  }

  const year = base.release_date ? parseInt(base.release_date.substring(0, 4), 10) || null : null;

  return {
    tmdb_id: base.id,
    poster_url: posterPath ? `https://image.tmdb.org/t/p/w500${posterPath}` : null,
    blurb,
    display_title: title,
    original_language: origLang,
    release_date: base.release_date || null,
    year,
  };
}

// ─── TMDB search ───────────────────────────────────────────────────
async function tmdbSearch(query, year, language) {
  const q = encodeURIComponent(query);
  const yearParam = year ? `&year=${year}` : '';
  const url = `https://api.themoviedb.org/3/search/movie?api_key=${TMDB_API_KEY}&query=${q}${yearParam}&language=${language}`;
  const result = await httpsGet(url);
  return result?.results?.length > 0 ? result.results[0] : null;
}

/**
 * Search TMDB and return multiple results (for admin search UI).
 * Tries original query first, then English translation if different.
 */
async function searchTmdbMulti(query, year) {
  if (!TMDB_API_KEY || !query) return [];

  const tried = new Set();
  const directVariants = [query, normalizeSearchText(query)].filter(Boolean);

  for (const q of directVariants) {
    const key = q.toLowerCase();
    if (tried.has(key)) continue;
    tried.add(key);
    const results = await _tmdbMultiSearch(q, year);
    if (results.length > 0) return results;
  }

  // No results — try English translation
  const english = await translateToEnglish(query);
  if (english && english.toLowerCase() !== query.toLowerCase()) {
    const translatedVariants = [english, normalizeSearchText(english)].filter(Boolean);
    for (const q of translatedVariants) {
      const key = q.toLowerCase();
      if (tried.has(key)) continue;
      tried.add(key);
      const results = await _tmdbMultiSearch(q, year);
      if (results.length > 0) return results;
    }
  }
  return [];
}

async function _tmdbMultiSearch(query, year) {
  const q = encodeURIComponent(query);
  const yearParam = year ? `&year=${year}` : '';
  const urls = [
    `https://api.themoviedb.org/3/search/movie?api_key=${TMDB_API_KEY}&query=${q}${yearParam}&language=en-US`,
    `https://api.themoviedb.org/3/search/movie?api_key=${TMDB_API_KEY}&query=${q}${yearParam}&language=es-ES`,
    `https://api.themoviedb.org/3/search/movie?api_key=${TMDB_API_KEY}&query=${q}${yearParam}`,
  ];

  const merged = new Map();
  for (const url of urls) {
    const result = await httpsGet(url);
    const list = Array.isArray(result?.results) ? result.results : [];
    for (const r of list) {
      if (!merged.has(r.id)) merged.set(r.id, r);
    }
  }

  return [...merged.values()].slice(0, 10).map(r => ({
    tmdb_id: r.id,
    title: r.title,
    original_title: r.original_title,
    year: r.release_date ? r.release_date.substring(0, 4) : null,
    poster_url: r.poster_path ? `https://image.tmdb.org/t/p/w92${r.poster_path}` : null,
    overview: r.overview ? r.overview.substring(0, 150) + (r.overview.length > 150 ? '…' : '') : '',
    url: `https://www.themoviedb.org/movie/${r.id}`,
  }));
}

/**
 * Search TMDB by title + year.
 * Passes: original w/ year → original → English translation w/ year → English translation
 * Then es-ES variants as last resort.
 */
async function fetchMovieMeta(title, year, originalTitle) {
  if (!TMDB_API_KEY) {
    console.log(`  [tmdb] No API key — skipping "${title}"`);
    return null;
  }

  try {
    const passes = [];

    // If we have the original (non-Spanish) title, try it first — best signal for TMDB
    if (originalTitle && originalTitle.toLowerCase() !== title.toLowerCase()) {
      if (year) passes.push([originalTitle, year, 'en-US']);
      passes.push([originalTitle, null, 'en-US']);
    }

    const normalizedOriginal = normalizeSearchText(originalTitle || '');
    if (normalizedOriginal && normalizedOriginal.toLowerCase() !== (originalTitle || '').toLowerCase()) {
      if (year) passes.push([normalizedOriginal, year, 'en-US']);
      passes.push([normalizedOriginal, null, 'en-US']);
    }

    // Spanish title passes
    if (year) passes.push([title, year, 'en-US']);
    passes.push([title, null, 'en-US']);
    if (year) passes.push([title, year, 'es-ES']);
    passes.push([title, null, 'es-ES']);

    const normalizedTitle = normalizeSearchText(title);
    if (normalizedTitle && normalizedTitle.toLowerCase() !== title.toLowerCase()) {
      if (year) passes.push([normalizedTitle, year, 'en-US']);
      passes.push([normalizedTitle, null, 'en-US']);
      if (year) passes.push([normalizedTitle, year, 'es-ES']);
      passes.push([normalizedTitle, null, 'es-ES']);
    }

    for (const [q, y, lang] of passes) {
      const hit = await tmdbSearch(q, y, lang);
      if (hit) {
        console.log(`  [tmdb] "${title}" → "${hit.title}" (ID ${hit.id})`);
        return await fetchById(hit.id);
      }
    }

    // Try English translation as a last resort
    const english = await translateToEnglish(title);
    if (english && english.toLowerCase() !== title.toLowerCase()) {
      const translatedPasses = [];
      if (year) translatedPasses.push([english, year, 'en-US']);
      translatedPasses.push([english, null, 'en-US']);

      for (const [q, y, lang] of translatedPasses) {
        const hit = await tmdbSearch(q, y, lang);
        if (hit) {
          console.log(`  [tmdb] "${title}" (translated: "${english}") → "${hit.title}" (ID ${hit.id})`);
          return await fetchById(hit.id);
        }
      }
    }

    console.log(`  [tmdb] No match for "${title}"`);
    return null;
  } catch (err) {
    console.error(`  [tmdb] Error for "${title}":`, err.message);
    return null;
  }
}

/**
 * Fetch director and top cast from TMDB credits endpoint.
 * Returns { director: string, cast: string } (cast is comma-separated top 3 actors).
 */
async function fetchCredits(tmdbId) {
  if (!tmdbId || !TMDB_API_KEY) return null;
  try {
    const url = `https://api.themoviedb.org/3/movie/${tmdbId}/credits?api_key=${TMDB_API_KEY}`;
    const data = await httpsGet(url);
    if (!data) return null;

    const director = data.crew?.find(p => p.job === 'Director')?.name || null;
    const cast = data.cast?.slice(0, 3).map(a => a.name).join(', ') || null;

    return { director, cast };
  } catch (err) {
    console.error(`  [tmdb] Error fetching credits for TMDB ${tmdbId}:`, err.message);
    return null;
  }
}

/**
 * Fetch trailer URL from Kinocheck using TMDB ID.
 * Kinocheck's API is free and keyless.
 */
async function fetchTrailerUrl(tmdbId) {
  if (!tmdbId) return null;
  try {
    const url = `https://api.kinocheck.de/movies?tmdb_id=${tmdbId}&language=en`;
    const data = await httpsGet(url);
    if (data && data.trailer) {
      // Return YouTube URL
      return data.trailer.youtube_video_id
        ? `https://www.youtube.com/watch?v=${data.trailer.youtube_video_id}`
        : data.trailer.url || null;
    }
    // Fallback: check the trailer list
    if (data && data.trailers && data.trailers.length > 0) {
      const t = data.trailers[0];
      return t.youtube_video_id
        ? `https://www.youtube.com/watch?v=${t.youtube_video_id}`
        : t.url || null;
    }
    console.log(`  [kinocheck] No trailer found for TMDB ID ${tmdbId}`);
    return null;
  } catch (err) {
    console.error(`  [kinocheck] Error fetching trailer for TMDB ${tmdbId}:`, err.message);
    return null;
  }
}

module.exports = { fetchMovieMeta, fetchTrailerUrl, fetchCredits, fetchById, searchTmdbMulti, translateToEnglish };
