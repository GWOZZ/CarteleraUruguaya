/**
 * Movie.com.uy scraper — uses their public JSON API.
 *
 * Endpoint:
 *   GET https://api.movie.com.uy/api/shows/cinema/weekly
 *       → full weekly billboard with movies grouped by cinema
 *
 * Response structure:
 *   billboardItems[].content  → movie info (title, releaseDate, synopsis, etc.)
 *   billboardItems[].shows[]  → per-cinema groups:
 *     .cinema  → { name, externalId }
 *     .shows[] → individual showtimes:
 *       .date          → ISO datetime "2026-03-08T13:55:00"
 *       .timeToDisplay → "13:55"
 *       .formatLang    → "2D Esp", "2D Sub", "3D Esp", etc.
 *       .cinemaName    → "Movie Punta Carretas"
 *       .screenName    → "SALA A"
 */
const BaseScraper = require('./base');
const { fetchJson } = require('./http-client');

const API_BASE = 'https://api.movie.com.uy/api';

class MovieScraper extends BaseScraper {
  constructor() {
    super('movie');
  }

  async scrape() {
    // 1) Current billboard (movies with showtimes)
    const data = await fetchJson(`${API_BASE}/shows/cinema/weekly`);
    const items = data.billboardItems || [];
    const results = [];
    const seenTitles = new Set(); // track titles to avoid duplicates with upcoming

    for (const item of items) {
      const content = item.content;
      if (!content) continue;

      const title = (content.title || '').trim();
      if (!title) continue;

      seenTitles.add(title.toLowerCase());

      const year = content.releaseDate
        ? new Date(content.releaseDate).getFullYear()
        : null;

      const cinemaGroups = item.shows || [];

      // Flatten all shows across cinemas to check if there are real screenings
      let hasRealShows = false;
      for (const cg of cinemaGroups) {
        if (cg.shows && cg.shows.length > 0) {
          hasRealShows = true;
          break;
        }
      }

      if (!hasRealShows) {
        // No shows — treat as upcoming
        results.push({
          title,
          original_title: null,
          year,
          movie_url: `https://www.movie.com.uy/movie/${content.id}/${content.urlSlug || ''}`,
          venue: null,
          is_upcoming: true,
          screenings: [],
        });
        continue;
      }

      // Group by cinema
      for (const cinemaGroup of cinemaGroups) {
        const cinemaName = cinemaGroup.cinema?.name || 'Movie';
        const shows = cinemaGroup.shows || [];
        if (shows.length === 0) continue;

        const screenings = shows.map(show => {
          const { language, subtitles, format } = parseFormatLang(show.formatLang);

          // Parse date from ISO string
          let date = null;
          let time = null;
          if (show.date) {
            const dt = new Date(show.date);
            if (!isNaN(dt.getTime())) {
              date = dt.toISOString().slice(0, 10);
              time = show.timeToDisplay || dt.toISOString().slice(11, 16);
            }
          }

          return {
            date,
            time,
            language,
            subtitles,
            format,
            ticket_url: `https://www.movie.com.uy/movie/${content.id}/${content.urlSlug || ''}`,
          };
        }).filter(s => s.date); // skip entries with no valid date

        if (screenings.length > 0) {
          results.push({
            title,
            original_title: null,
            year,
            movie_url: `https://www.movie.com.uy/movie/${content.id}/${content.urlSlug || ''}`,
            venue: cinemaName,
            is_upcoming: false,
            screenings,
          });
        }
      }
    }

    // 2) Upcoming / próximos estrenos
    try {
      const upcoming = await fetchJson(`${API_BASE}/billboard/cinema/weekly?nextReleases=true`);
      const upcomingItems = upcoming.items || [];

      for (const item of upcomingItems) {
        const content = item.content;
        if (!content) continue;

        const title = (content.title || '').trim();
        if (!title) continue;

        // Skip movies already in the current billboard
        if (seenTitles.has(title.toLowerCase())) continue;
        seenTitles.add(title.toLowerCase());

        // Skip movies that are not really upcoming (already scheduled)
        if (content.isScheduleAtCinema && !content.isComingSoon) continue;

        const year = content.releaseDate
          ? new Date(content.releaseDate).getFullYear()
          : null;

        results.push({
          title,
          original_title: null,
          year,
          movie_url: `https://www.movie.com.uy/movie/${content.id}/${content.urlSlug || ''}`,
          venue: null,
          is_upcoming: true,
          screenings: [],
        });
      }
    } catch (err) {
      console.error(`[movie] Failed to fetch upcoming: ${err.message}`);
    }

    return results;
  }
}

/**
 * Parse combined format+language string like "2D Esp", "3D Sub", "4DX Esp".
 */
function parseFormatLang(formatLang) {
  const fl = (formatLang || '').trim();
  let format = '2D';
  let language = null;
  let subtitles = null;

  if (fl.includes('4D')) format = '4DX';
  else if (fl.includes('3D')) format = '3D';
  else format = '2D';

  if (fl.includes('Esp')) {
    language = 'Español';
  } else if (fl.includes('Sub')) {
    language = 'Inglés';
    subtitles = 'Español';
  }

  return { format, language, subtitles };
}

module.exports = MovieScraper;
