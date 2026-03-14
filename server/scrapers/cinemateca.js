/**
 * Cinemateca Uruguaya scraper — uses Odoo JSON-RPC endpoints + calendar HTML.
 *
 * Data sources:
 *   POST /kc_cinema/snippet/premieres  → film metadata (name, year, director, etc.)
 *   POST /kc_cinema/snippet/carousel   → supplementary film names/directors
 *   GET  /calendario                   → weekly calendar HTML with movies per day
 *   POST /kc_cinema/widget/event_badge/{filmId}/{eventId} → screening time + details
 *
 * The calendar page shows a weekly schedule. Each movie entry has a data-event-id
 * and data-film-id. The event badge endpoint returns the actual screening time.
 *
 * Cinemateca has 3 screening rooms in one building (Bartolomé Mitre esq. Reconquista).
 * Room info isn't in the public API, so venue is just "Cinemateca".
 */
const https = require('https');
const BaseScraper = require('./base');
const { fetchHtml, sleep } = require('./http-client');

const BASE = 'https://www.cinemateca.org.uy';

const WEEKDAY_MAP = {
  domingo: 0, lunes: 1, martes: 2, 'miércoles': 3,
  jueves: 4, viernes: 5, 'sábado': 6,
};

class CinematecaScraper extends BaseScraper {
  constructor() {
    super('cinemateca');
  }

  /**
   * Odoo JSON-RPC call helper.
   */
  _rpc(path, params = {}) {
    return new Promise((resolve, reject) => {
      const url = new URL(path, BASE);
      const body = JSON.stringify({
        jsonrpc: '2.0',
        method: 'call',
        id: Math.floor(Math.random() * 1e6),
        params,
      });

      const req = https.request({
        hostname: url.hostname,
        path: url.pathname,
        method: 'POST',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 30000,
      }, (res) => {
        let data = '';
        res.on('data', c => (data += c));
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (json.error) {
              reject(new Error(`Odoo RPC error: ${json.error.message || 'unknown'}`));
            } else {
              resolve(json.result);
            }
          } catch (e) {
            reject(new Error(`Invalid JSON from ${path}: ${e.message}`));
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error(`RPC timeout: ${path}`));
      });
      req.write(body);
      req.end();
    });
  }

  async scrape() {
    // ── 1. Film metadata from premieres + carousel ──────────────────────
    const filmMeta = {}; // keyed by Odoo film ID

    try {
      const premieres = await this._rpc('/kc_cinema/snippet/premieres');
      for (const f of premieres || []) {
        filmMeta[f.id] = {
          name: f.name,
          year: parseInt(f.release_year) || null,
          director: f.director_names || null,
          url: f.website_url,
        };
      }
    } catch (e) {
      console.warn('[cinemateca] premieres endpoint failed:', e.message);
    }

    try {
      const carousel = await this._rpc('/kc_cinema/snippet/carousel');
      for (const f of carousel || []) {
        if (!filmMeta[f.id]) {
          filmMeta[f.id] = {
            name: f.name,
            year: null,
            director: f.director_names || null,
            url: f.website_url,
          };
        }
      }
    } catch (e) {
      console.warn('[cinemateca] carousel endpoint failed:', e.message);
    }

    // ── 2. Parse weekly calendar page ───────────────────────────────────
    const $ = await fetchHtml(`${BASE}/calendario`);

    const days = []; // [{ weekday, dayNum, movies: [{title, href, eventId, filmId}] }]

    $('section').each((_i, el) => {
      const sec = $(el);
      const h4 = sec.find('h4');
      if (!h4.length) return;

      const heading = h4.text().trim();
      const match = heading.match(
        /(domingo|lunes|martes|miércoles|jueves|viernes|sábado)\s+(\d+)/i,
      );
      if (!match) return;

      const weekday = match[1].toLowerCase();
      const dayNum = parseInt(match[2]);
      const movies = [];

      sec.find('.col-md-6.mb-3.d-flex').each((_j, card) => {
        const $card = $(card);
        const link = $card.find('a[href*="/peliculas/"]');
        if (!link.length) return;

        const title = link
          .filter((_k, l) => $(l).text().trim().length > 0)
          .first()
          .text()
          .trim();
        const href = link.first().attr('href');
        const badge = $card.find('.kc_cinema_event_badge');
        const eventId = badge.attr('data-event-id');
        const filmId = badge.attr('data-film-id');

        if (title && eventId && filmId) {
          movies.push({
            title,
            href,
            eventId: parseInt(eventId),
            filmId: parseInt(filmId),
          });
        }
      });

      if (movies.length > 0) {
        days.push({ weekday, dayNum, movies });
      }
    });

    if (days.length === 0) {
      console.warn('[cinemateca] No days found on calendar page');
      return [];
    }

    // ── 3. Derive actual dates from day headings ────────────────────────
    const dateMap = this._deriveDates(days);

    // ── 4. Fetch screening times via event badge endpoint ───────────────
    const byFilm = {}; // filmId → { title, year, href, original_title, screenings[] }

    for (const day of days) {
      const dateStr = dateMap[day.dayNum];
      if (!dateStr) continue;

      for (const movie of day.movies) {
        if (!byFilm[movie.filmId]) {
          const meta = filmMeta[movie.filmId];
          byFilm[movie.filmId] = {
            title: meta?.name || movie.title,
            year: meta?.year || null,
            href: movie.href,
            original_title: null,
            screenings: [],
          };
        }

        // Get time from badge endpoint
        let time = null;
        let language = null;

        try {
          await sleep(100); // polite delay between requests
          const badge = await this._rpc(
            `/kc_cinema/widget/event_badge/${movie.filmId}/${movie.eventId}`,
          );

          if (badge?.name && /\d{1,2}:\d{2}/.test(badge.name)) {
            time = badge.name;
          }

          // particularity: "DOBL" = dubbed
          if (badge?.particularity === 'DOBL') {
            language = 'Español (Doblada)';
          } else if (badge?.tooltip && badge.tooltip !== badge.name) {
            const note = badge.tooltip.match(/\((.+?)\)/);
            if (note) language = note[1];
          }
        } catch (_e) {
          // Badge call failed — still include screening with date only
        }

        byFilm[movie.filmId].screenings.push({
          date: dateStr,
          time,
          language,
          subtitles: null,
          format: null,
          ticket_url: `${BASE}${movie.href}`,
        });
      }
    }

    // ── 4b. Fetch original titles from film pages ────────────────────
    for (const [filmId, data] of Object.entries(byFilm)) {
      if (!data.href) continue;
      try {
        await sleep(100);
        const page$ = await fetchHtml(`${BASE}${data.href}`);
        const h2 = page$('h2').first();
        const h4 = h2.next('h4');
        if (h4.length) {
          const origTitle = h4.text().trim();
          if (origTitle && origTitle.toLowerCase() !== data.title.toLowerCase()) {
            data.original_title = origTitle;
            console.log(`  [cinemateca] "${data.title}" → original: "${origTitle}"`);
          }
        }
      } catch (_e) {
        // Film page fetch failed — continue without original title
      }
    }

    // ── 5. Build results ────────────────────────────────────────────────
    const results = [];

    for (const data of Object.values(byFilm)) {
      results.push({
        title: data.title,
        original_title: data.original_title || null,
        year: data.year,
        venue: 'Cinemateca',
        is_upcoming: false,
        screenings: data.screenings,
      });
    }

    // Check for upcoming films (no screenings yet)
    try {
      const upcoming = await this._rpc('/kc_cinema/snippet/upcoming');
      for (const f of upcoming || []) {
        if (byFilm[f.id]) continue; // already has screenings
        results.push({
          title: f.name,
          original_title: null,
          year: parseInt(f.release_year) || null,
          venue: null,
          is_upcoming: true,
          screenings: [],
        });
      }
    } catch (_e) {
      // upcoming endpoint may not always have data
    }

    return results;
  }

  /**
   * Derive actual YYYY-MM-DD dates from calendar day headings.
   *
   * The calendar shows "domingo 8", "lunes 9", etc. — just weekday + day-of-month.
   * We anchor the first day by searching ±30 days from today for a matching
   * weekday + day-of-month, then offset sequentially for the rest.
   */
  _deriveDates(days) {
    if (days.length === 0) return {};

    const first = days[0];
    const targetWeekday = WEEKDAY_MAP[first.weekday];
    if (targetWeekday === undefined) return {};

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    let anchorDate = null;
    for (let offset = -7; offset <= 30; offset++) {
      const candidate = new Date(today.getTime() + offset * 86400000);
      if (candidate.getDay() === targetWeekday && candidate.getDate() === first.dayNum) {
        anchorDate = candidate;
        break;
      }
    }

    if (!anchorDate) {
      console.warn(
        `[cinemateca] Could not derive date for ${first.weekday} ${first.dayNum}`,
      );
      return {};
    }

    const result = {};
    for (let i = 0; i < days.length; i++) {
      const d = new Date(anchorDate.getTime() + i * 86400000);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      result[days[i].dayNum] = `${yyyy}-${mm}-${dd}`;
    }

    return result;
  }
}

module.exports = CinematecaScraper;
