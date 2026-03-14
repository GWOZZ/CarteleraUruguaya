/**
 * GrupoCine scraper — uses their Laravel JSON API.
 *
 * Endpoints:
 *   GET /api/peliculas              → list all movies (cartelera)
 *   GET /api/peliculas?estrenos=true → upcoming releases (próximamente)
 *   GET /api/peliculas/{id}?complejo={complejoId} → movie detail + funciones for that venue
 *   GET /api/complejos              → venue list
 *
 * Each movie has: nombre, slug, descripcion, director, duracion, genero,
 *   interpretes, video (YouTube iframe), imagen_web, por_estrenarse, fecha_estreno.
 *
 * Funciones (when available) include showtime details per complejo.
 */
const BaseScraper = require('./base');
const { fetchJson, toUruguayDate, toUruguayTime } = require('./http-client');

const BASE = 'https://grupocine.com.uy';

class GrupoCineScraper extends BaseScraper {
  constructor() {
    super('grupocine');
    this.detailConcurrency = 8;
  }

  /**
   * Title-case a venue name (e.g. "PUNTA CARRETAS SHOPPING" → "Punta Carretas Shopping").
   * Keeps small words (de, del, los, las, y) lowercase unless first word.
   */
  static titleCase(str) {
    const small = new Set(['de', 'del', 'los', 'las', 'la', 'y', 'e']);
    return str
      .toLowerCase()
      .split(/\s+/)
      .map((w, i) => (i > 0 && small.has(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }

  async scrape() {
    // 1. Fetch venues
    const complejos = await fetchJson(`${BASE}/api/complejos`);
    const venueMap = {};
    for (const c of complejos) {
      venueMap[c.id] = GrupoCineScraper.titleCase(c.nombre);
    }

    // 2. Fetch all movies (cartelera + upcoming)
    const cartelera = await fetchJson(`${BASE}/api/peliculas`);
    const carteleraIds = new Set(cartelera.map(m => m.id));
    let upcoming = [];
    try {
      upcoming = await fetchJson(`${BASE}/api/peliculas?estrenos=true`);
    } catch (err) {
      console.warn('  [grupocine] Could not fetch upcoming movies:', err.message);
    }

    const moviesById = new Map();
    for (const movie of cartelera) {
      moviesById.set(movie.id, movie);
    }
    for (const movie of upcoming) {
      moviesById.set(movie.id, { ...moviesById.get(movie.id), ...movie });
    }

    // 3. Discover available movie-complejo pairs first to avoid full cartesian fanout
    const candidatePairs = [];
    const seenPairs = new Set();
    for (const complejo of complejos) {
      let moviesAtComplejo = [];
      try {
        moviesAtComplejo = await fetchJson(`${BASE}/api/peliculas?complejo=${complejo.id}`);
      } catch (err) {
        console.warn(`  [grupocine] Could not fetch movie list for complejo ${complejo.id}: ${err.message}`);
        continue;
      }

      for (const movie of moviesAtComplejo || []) {
        if (!movie || movie.id == null) continue;
        moviesById.set(movie.id, { ...moviesById.get(movie.id), ...movie });
        const pairKey = `${movie.id}:${complejo.id}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        candidatePairs.push({ movieId: movie.id, complejoId: complejo.id });
      }
    }

    // Fallback: if discovery fails, use old movie x complejo strategy
    if (candidatePairs.length === 0) {
      for (const movie of moviesById.values()) {
        for (const complejo of complejos) {
          const pairKey = `${movie.id}:${complejo.id}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          candidatePairs.push({ movieId: movie.id, complejoId: complejo.id });
        }
      }
    }

    // 4. Fetch funciones for discovered pairs with bounded concurrency
    const allFuncionesByMovie = new Map();
    await this._mapWithConcurrency(candidatePairs, this.detailConcurrency, async pair => {
      try {
        const detail = await fetchJson(`${BASE}/api/peliculas/${pair.movieId}?complejo=${pair.complejoId}`);
        const funciones = Array.isArray(detail?.funciones) ? detail.funciones : [];
        if (funciones.length === 0) return;

        if (!allFuncionesByMovie.has(pair.movieId)) allFuncionesByMovie.set(pair.movieId, []);
        const list = allFuncionesByMovie.get(pair.movieId);
        for (const f of funciones) {
          list.push({ ...f, _complejo_id: pair.complejoId });
        }
      } catch {
        // Pair has no schedule; skip quietly.
      }
    });

    const movies = Array.from(moviesById.values());

    const results = [];

    for (const movie of movies) {
      const title = (movie.nombre || '').trim();
      if (!title) continue;

      // A movie is truly "upcoming" only if it came exclusively from the estrenos
      // endpoint, not the main cartelera. The cartelera API sometimes sets
      // por_estrenarse=true for movies that are already screening.
      const isUpcoming = !carteleraIds.has(movie.id) && movie.por_estrenarse === true;
      const year = movie.fecha_estreno
        ? new Date(movie.fecha_estreno).getFullYear()
        : null;

      const allFunciones = allFuncionesByMovie.get(movie.id) || [];

      if (allFunciones.length === 0) {
        // Movie with no showtimes — include as upcoming or cartelera placeholder
        results.push({
          title,
          original_title: null,
          year,
          movie_url: `${BASE}/pelicula/${movie.slug}`,
          venue: null,
          is_upcoming: isUpcoming,
          screenings: [],
        });
        continue;
      }

      // Group funciones by complejo
      const byVenue = {};
      for (const f of allFunciones) {
        const venueName = venueMap[f._complejo_id] || venueMap[f.complejo_id] || 'GrupoCine';
        if (!byVenue[venueName]) byVenue[venueName] = [];
        byVenue[venueName].push(f);
      }

      for (const [venueName, shows] of Object.entries(byVenue)) {
        const screenings = shows.map(f => {
          const dt = f.fecha ? new Date(f.fecha) : null;
          const formatDesc = f.formato?.descripcion || '';
          return {
            date: dt ? toUruguayDate(dt) : null,
            time: dt ? toUruguayTime(dt) : null,
            language: formatDesc || null,
            subtitles: null,
            format: formatDesc || '2D',
            ticket_url: `${BASE}/pelicula/${movie.slug}`,
          };
        });

        results.push({
          title,
          original_title: null,
          year,
          movie_url: `${BASE}/pelicula/${movie.slug}`,
          venue: `GrupoCine ${venueName}`,
          is_upcoming: isUpcoming,
          screenings,
        });
      }

    }

    return results;
  }

  async _mapWithConcurrency(items, limit, worker) {
    if (items.length === 0) return [];

    const results = new Array(items.length);
    let index = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (true) {
        const i = index;
        index += 1;
        if (i >= items.length) break;
        results[i] = await worker(items[i], i);
      }
    });

    await Promise.all(runners);
    return results;
  }
}

module.exports = GrupoCineScraper;
