/**
 * Life Cinemas scraper — uses their internal JSON API.
 *
 * Endpoints:
 *   GET /api/movie          → all movies + schedules (timestamps in ms)
 *   GET /api/complex/active → venue list with names and IDs
 *
 * Schedule timestamps are in UTC; we convert to America/Montevideo.
 * filmTypeName contains format + language, e.g. "2D Español", "VIP 2D Sub", "3D Sub".
 */
const BaseScraper = require('./base');
const { fetchJson, toUruguayDate, toUruguayTime } = require('./http-client');

const BASE = 'https://www.lifecinemas.com.uy';

class LifeScraper extends BaseScraper {
  constructor() {
    super('life');
  }

  async scrape() {
    // 1. Fetch venues lookup
    const complexRes = await fetchJson(`${BASE}/api/complex/active`);
    const complexes = {};
    if (complexRes.success && complexRes.data) {
      for (const c of complexRes.data) {
        complexes[c.id] = c.name;
      }
    }

    // 2. Fetch all movies + schedules
    const movieRes = await fetchJson(`${BASE}/api/movie`);
    if (!movieRes.success || !movieRes.data) {
      throw new Error('Life Cinemas API returned unsuccessful response');
    }

    const results = [];

    for (const movie of movieRes.data) {
      const comingSoon = movie.comingSoon === true;
      const schedules = movie.schedules || [];

      // Group schedules by complex (venue)
      const byVenue = {};
      for (const sched of schedules) {
        const venueName = complexes[sched.complexId] || 'Life';
        if (!byVenue[venueName]) byVenue[venueName] = [];
        byVenue[venueName].push(sched);
      }

      // Parse filmTypeName: e.g. "2D Español", "VIP 2D Sub", "3D Sub", "2D Sub"
      function parseFilmType(filmType) {
        const ft = (filmType || '').trim();
        let format = '2D';
        let language = null;
        let subtitles = null;

        if (ft.includes('4D')) format = '4D';
        else if (ft.includes('3D')) format = '3D';
        else if (ft.includes('VIP')) format = 'VIP 2D';
        else format = '2D';

        if (ft.includes('Español') || ft.includes('Esp')) {
          language = 'Español';
        } else if (ft.includes('Sub')) {
          language = 'Inglés';
          subtitles = 'Español';
        }

        return { format, language, subtitles };
      }

      if (Object.keys(byVenue).length === 0 && !comingSoon) {
        continue;
      }

      if (Object.keys(byVenue).length === 0 && comingSoon) {
        results.push({
          title: movie.name,
          original_title: null,
          year: movie.releaseDate ? new Date(movie.releaseDate).getFullYear() : null,
          movie_url: `${BASE}/pelicula/${movie.id}`,
          venue: null,
          is_upcoming: true,
          screenings: [],
        });
        continue;
      }

      // Create one entry per venue
      for (const [venueName, scheds] of Object.entries(byVenue)) {
        const screenings = scheds.map(sched => {
          const { format, language, subtitles } = parseFilmType(sched.filmTypeName);
          return {
            date: toUruguayDate(sched.startDate),
            time: toUruguayTime(sched.startDate),
            language,
            subtitles,
            format,
            ticket_url: `${BASE}/pelicula/${movie.id}`,
          };
        });

        results.push({
          title: movie.name,
          original_title: null,
          year: movie.releaseDate ? new Date(movie.releaseDate).getFullYear() : null,
          movie_url: `${BASE}/pelicula/${movie.id}`,
          venue: venueName.startsWith('Life') ? venueName : `Life ${venueName}`,
          is_upcoming: comingSoon,
          screenings,
        });
      }
    }

    return results;
  }
}

module.exports = LifeScraper;
