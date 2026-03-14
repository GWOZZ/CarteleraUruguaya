/**
 * Cine Universitario scraper — API-first flow with strict movie filtering.
 *
 * API: https://cineuniversitariodeluruguay.org.uy/wp-json/tribe/events/v1/events
 *
 * We still fetch individual activity pages to enforce the rule:
 * "if it doesn't have a year in the movie page it is not a movie".
 */
const BaseScraper = require('./base');
const { fetchJson, fetchHtml } = require('./http-client');

const BASE = 'https://cineuniversitariodeluruguay.org.uy';
const EVENTS_API = `${BASE}/wp-json/tribe/events/v1/events`;
const DETAIL_CONCURRENCY = 6;

const NON_MOVIE_TERMS = [
  'taller',
  'intervencion',
  'charla',
  'conversatorio',
  'muestra',
  'exposicion',
  'asamblea',
  'musica y cine',
  'introduccion al lenguaje',
];

class CineUniversitarioScraper extends BaseScraper {
  constructor() {
    super('cineuniversitario');
  }

  async scrape() {
    const results = [];
    const resultMap = new Map();
    const movieCache = {}; // slug -> { title, year, isMovie, originalTitle, sala }

    // Fetch current month + next month from API
    const now = new Date();
    const startDate = this._formatApiDate(new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0));
    const endDate = this._formatApiDate(new Date(now.getFullYear(), now.getMonth() + 2, 0, 23, 59, 59));

    let apiEvents = [];
    try {
      apiEvents = await this._fetchEventsRange(startDate, endDate);
    } catch (err) {
      console.warn(`  [cineuniversitario] Error fetching events API: ${err.message}`);
      return results;
    }

    const filteredEvents = [];
    const detailCandidates = new Map(); // slug -> { name, url }

    for (const event of apiEvents) {
      const name = (event.title || '').trim();
      const url = (event.url || '').trim();
      const startDateTime = event.start_date || event.startDate || null;
      const description = String(event.description || '');

      if (!name || !startDateTime) continue;
      if (name.toUpperCase().includes('NO HAY FUNCION')) continue;
      if (this._looksLikeNonMovie(name, description)) continue;

      const slug = this._extractSlug(url, name);
      filteredEvents.push({ name, url, startDateTime, slug });

      if (!detailCandidates.has(slug)) {
        detailCandidates.set(slug, { name, url });
      }
    }

    const slugs = Array.from(detailCandidates.keys());
    await this._mapWithConcurrency(slugs, DETAIL_CONCURRENCY, async slug => {
      const candidate = detailCandidates.get(slug);
      movieCache[slug] = await this._fetchMovieDetail(slug, candidate.name, candidate.url);
    });

    for (const event of filteredEvents) {
      const movieInfo = movieCache[event.slug];
      if (!movieInfo || !movieInfo.isMovie) continue;

      const dt = new Date(event.startDateTime);
      const date = dt.toLocaleDateString('sv-SE', { timeZone: 'America/Montevideo' });
      const time = dt.toLocaleTimeString('en-GB', {
        timeZone: 'America/Montevideo',
        hour: '2-digit',
        minute: '2-digit',
      });

      const key = `${movieInfo.title}::${movieInfo.year || ''}`;
      let entry = resultMap.get(key);
      if (!entry) {
        entry = {
          title: movieInfo.title,
          original_title: movieInfo.originalTitle || null,
          year: movieInfo.year || null,
          venue: null,
          is_upcoming: false,
          screenings: [],
        };
        resultMap.set(key, entry);
        results.push(entry);
      }

      const screeningVenue = movieInfo.sala || null;
      const dup = entry.screenings.find(
        s => s.date === date && s.time === time && s.venue === screeningVenue
      );

      if (!dup) {
        entry.screenings.push({
          date,
          time,
          venue: screeningVenue,
          language: null,
          subtitles: null,
          format: '2D',
          ticket_url: event.url || `${BASE}/actividad/${event.slug}/`,
        });
      }
    }

    return results;
  }

  async _fetchEventsRange(startDate, endDate) {
    const events = [];
    let page = 1;

    while (true) {
      const qs = new URLSearchParams({
        per_page: '50',
        page: String(page),
        start_date: startDate,
        end_date: endDate,
        status: 'publish',
      });

      const payload = await fetchJson(`${EVENTS_API}?${qs.toString()}`);
      const pageEvents = Array.isArray(payload?.events) ? payload.events : [];
      events.push(...pageEvents);

      if (!payload?.next_rest_url || pageEvents.length === 0) break;
      page += 1;
    }

    return events;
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

  _looksLikeNonMovie(name, description) {
    const text = `${name} ${description}`
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    return NON_MOVIE_TERMS.some(term => text.includes(term));
  }

  _extractSlug(url, name) {
    const slugMatch = String(url || '').match(/\/actividad\/([^/]+)\/?$/);
    if (slugMatch) return slugMatch[1];
    return name.toLowerCase().replace(/\s+/g, '-');
  }

  _formatApiDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
  }

  /**
   * Fetch an activity page to determine if it's a movie (has a year)
   * and extract year/title info.
   */
  async _fetchMovieDetail(slug, fallbackName, url) {
    try {
      const pageUrl = url || `${BASE}/actividad/${slug}/`;
      const $ = await fetchHtml(pageUrl);

      const title = $('h1.tribe-events-single-event-title').text().trim() ||
                    $('h1').first().text().trim() ||
                    fallbackName;

      // Look for year pattern in the page text
      // CineUniversitario typically shows "YYYY, Country" or "(YYYY)"
      const pageText = $('body').text();

      // Try to find year in structured format: "2009, Países Bajos" or "(1984)"
      const year = this._extractYearFromText(pageText);

      // Extract original title: <p><span>Título original</span>TEXT</p>
      let originalTitle = null;
      $('span').each((_, el) => {
        if ($(el).text().trim() === 'Título original') {
          const parentText = $(el).parent().text().trim();
          const orig = parentText.replace('Título original', '').trim();
          if (orig && orig.toLowerCase() !== title.toLowerCase()) {
            originalTitle = orig;
            console.log(`  [cineuniversitario] "${title}" → original: "${orig}"`);
          }
        }
      });

      // Extract sala name from h4.cine__ubicacion
      let sala = null;
      const ubicacion = $('h4.cine__ubicacion').text().trim();
      if (ubicacion) {
        sala = ubicacion;
        console.log(`  [cineuniversitario] "${title}" → sala: "${sala}"`);
      }

      return { title, year, isMovie: year !== null, originalTitle, sala };
    } catch (err) {
      console.warn(`  [cineuniversitario] Could not fetch detail for ${slug}: ${err.message}`);
      return { title: fallbackName, year: null, isMovie: false, originalTitle: null, sala: null };
    }
  }

  _extractYearFromText(text) {
    const yearPatterns = [
      /(\d{4}),\s*[A-ZÁÉÍÓÚ][a-záéíóú]/,
      /\((\d{4})\)/,
      /(\d{4})\s*[-–]\s*[A-ZÁÉÍÓÚ]/,
    ];

    for (const pattern of yearPatterns) {
      const match = String(text).match(pattern);
      if (!match) continue;
      const y = parseInt(match[1], 10);
      if (y >= 1900 && y <= 2030) return y;
    }

    return null;
  }
}

module.exports = CineUniversitarioScraper;
