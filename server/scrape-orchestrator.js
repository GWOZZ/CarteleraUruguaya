/**
 * Orchestrator: runs scrapers, upserts movies + screenings, fetches metadata.
 */
const { v4: uuidv4 } = require('uuid');
const EventEmitter = require('events');
const { getDb } = require('./db');
const scrapers = require('./scrapers');
const { fetchMovieMeta, fetchTrailerUrl, fetchCredits, fetchById } = require('./tmdb');

// Default fastest->slowest order based on validated runtime profile.
const DEFAULT_SCRAPER_ORDER = ['movie', 'life', 'cinemateca', 'grupocine', 'cineuniversitario'];

// Global event emitter for scrape logs — admin console subscribes via SSE
const scrapeEvents = new EventEmitter();
scrapeEvents.setMaxListeners(20);

// Ring buffer of recent log entries — replayed when SSE clients connect
const LOG_BUFFER_SIZE = 500;
const logBuffer = [];
let scrapeState = { status: 'idle', lastDone: null }; // 'idle' | 'running' | 'done'

function bufferEntry(entry) {
  logBuffer.push(entry);
  if (logBuffer.length > LOG_BUFFER_SIZE) logBuffer.shift();
}

let _intercepting = false;

function emitLog(message, level = 'info') {
  const entry = { ts: new Date().toISOString(), level, message };
  bufferEntry(entry);
  scrapeEvents.emit('log', entry);
  // Write to stdout without triggering the intercept
  _intercepting = true;
  if (level === 'error') console.error(message);
  else console.log(message);
  _intercepting = false;
}

// Intercept console.log/warn/error during scrape runs so that child module
// output (scrapers, tmdb, etc.) is also relayed to SSE subscribers.
const _origLog = console.log.bind(console);
const _origWarn = console.warn.bind(console);
const _origError = console.error.bind(console);
let _scrapeActive = false;

console.log = function (...args) {
  _origLog(...args);
  if (_scrapeActive && !_intercepting) {
    const entry = { ts: new Date().toISOString(), level: 'info', message: args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ') };
    bufferEntry(entry);
    scrapeEvents.emit('log', entry);
  }
};
console.warn = function (...args) {
  _origWarn(...args);
  if (_scrapeActive && !_intercepting) {
    const entry = { ts: new Date().toISOString(), level: 'warn', message: args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ') };
    bufferEntry(entry);
    scrapeEvents.emit('log', entry);
  }
};
console.error = function (...args) {
  _origError(...args);
  if (_scrapeActive && !_intercepting) {
    const entry = { ts: new Date().toISOString(), level: 'error', message: args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ') };
    bufferEntry(entry);
    scrapeEvents.emit('log', entry);
  }
};

function slugify(text) {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/**
 * If another movie already uses the same display title (but different ID),
 * append " (year)" to disambiguate. Also retroactively fixes the existing
 * duplicate so both carry the year.
 */
function disambiguateTitle(db, title, year, movieId) {
  const dup = db.prepare(
    `SELECT id, title, year FROM movies WHERE title = ? AND id != ?`
  ).get(title, movieId);

  if (!dup) return title;

  // Retroactively fix the existing duplicate if it doesn't have a year suffix yet
  if (dup.year && !dup.title.endsWith(`(${dup.year})`)) {
    const fixedTitle = `${dup.title} (${dup.year})`;
    db.prepare(`UPDATE movies SET title = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(fixedTitle, dup.id);
    emitLog(`  [dup] Renamed existing "${dup.title}" → "${fixedTitle}"`);
  }

  return year ? `${title} (${year})` : title;
}

function getHistoricallyFastestScrapersFirst(db) {
  const rows = db.prepare(`
    SELECT
      cinema_id,
      AVG((julianday(finished_at) - julianday(started_at)) * 86400.0) AS avg_seconds
    FROM scrape_log
    WHERE status = 'success'
      AND started_at IS NOT NULL
      AND finished_at IS NOT NULL
    GROUP BY cinema_id
  `).all();

  const avgSecondsByCinema = new Map();
  for (const row of rows) {
    if (!row || !row.cinema_id || row.avg_seconds == null) continue;
    avgSecondsByCinema.set(row.cinema_id, Number(row.avg_seconds));
  }

  const ordered = Object.entries(scrapers);
  const defaultRank = new Map(DEFAULT_SCRAPER_ORDER.map((id, index) => [id, index]));
  ordered.sort((a, b) => {
    const aAvg = avgSecondsByCinema.get(a[0]);
    const bAvg = avgSecondsByCinema.get(b[0]);

    if (aAvg != null && bAvg != null) return aAvg - bAvg;
    if (aAvg != null) return -1;
    if (bAvg != null) return 1;

    const aDefault = defaultRank.has(a[0]) ? defaultRank.get(a[0]) : Number.MAX_SAFE_INTEGER;
    const bDefault = defaultRank.has(b[0]) ? defaultRank.get(b[0]) : Number.MAX_SAFE_INTEGER;
    if (aDefault !== bDefault) return aDefault - bDefault;

    return a[0].localeCompare(b[0]);
  });

  return ordered;
}

async function runAllScrapers() {
  const db = getDb();
  const results = {};
  const totalStart = Date.now();
  _scrapeActive = true;
  scrapeState = { status: 'running', lastDone: null };
  logBuffer.length = 0; // clear buffer for the new run
  emitLog('[scrape] ═══════════════════════════════════════════════════', 'info');
  emitLog('[scrape] Starting full scrape run…', 'info');

  const orderedScrapers = getHistoricallyFastestScrapersFirst(db);
  emitLog(`[scrape] Run order (fast->slow): ${orderedScrapers.map(([id]) => id).join(', ')}`);

  for (const [cinemaId, scraper] of orderedScrapers) {
    emitLog(`[scrape] Starting ${cinemaId}…`);
    const scraperStart = Date.now();
    const logId = db.prepare(
      `INSERT INTO scrape_log (cinema_id) VALUES (?)`
    ).run(cinemaId).lastInsertRowid;

    try {
      const movies = await scraper.scrape();
      let moviesFound = 0;
      let screeningsFound = 0;

      for (const entry of movies) {
        // Include year in slug to separate same-title films from different years
        const baseSlug = slugify(entry.title);
        const movieId = entry.year ? `${baseSlug}-${entry.year}` : baseSlug;
        moviesFound++;

        // Upsert movie row
        let existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(movieId);

        // Also check for a legacy slug without year that should be migrated
        if (!existing && entry.year) {
          const legacyRow = db.prepare('SELECT id, year, poster_url FROM movies WHERE id = ?').get(baseSlug);
          if (legacyRow) {
            // Legacy entry exists without year in slug
            if (!legacyRow.year || legacyRow.year === entry.year) {
              // Same movie, migrate it to the new slug
              // Temporarily disable FK checks — we're updating PK + all child references atomically
              db.pragma('foreign_keys = OFF');
              db.prepare('UPDATE movies SET id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(movieId, baseSlug);
              db.prepare('UPDATE screenings SET movie_id = ? WHERE movie_id = ?').run(movieId, baseSlug);
              db.prepare('UPDATE movie_cinema_links SET movie_id = ? WHERE movie_id = ?').run(movieId, baseSlug);
              db.pragma('foreign_keys = ON');
              emitLog(`  [migrate] "${baseSlug}" → "${movieId}"`);
              existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(movieId);
            }
            // If legacyRow.year differs, it's a different movie — leave it and create the new one
          }
        }
        if (!existing) {
          // New movie — fetch metadata, passing year + original title for best TMDB match
          const meta = await fetchMovieMeta(entry.title, entry.year, entry.original_title);

          // TMDB-based dedup: if another movie already has this TMDB ID, reuse it
          if (meta?.tmdb_id) {
            const tmdbDup = db.prepare('SELECT id, title FROM movies WHERE tmdb_id = ? AND id != ?').get(meta.tmdb_id, movieId);
            if (tmdbDup) {
              emitLog(`  [dedup] "${entry.title}" → existing "${tmdbDup.title}" (tmdb=${meta.tmdb_id})`);
              existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(tmdbDup.id);
              // Fall through to the existing-movie branch below
            }
          }

          if (!existing) {
            const trailerUrl = await fetchTrailerUrl(meta?.tmdb_id);
            const credits = await fetchCredits(meta?.tmdb_id);

            // Use TMDB display title when available, disambiguate if needed
            let displayTitle = meta?.display_title || entry.title;
            displayTitle = disambiguateTitle(db, displayTitle, entry.year, movieId);

            const originalTitle = meta?.display_title && meta.display_title !== entry.title
              ? entry.title : (entry.original_title || null);

            db.prepare(`
              INSERT INTO movies (id, title, original_title, original_language, year, poster_url, blurb, trailer_url, director, cast_list, tmdb_id, is_upcoming)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              movieId,
              displayTitle,
              originalTitle,
              meta?.original_language || null,
              entry.year || meta?.year || null,
              meta?.poster_url || null,
              meta?.blurb || null,
              trailerUrl || null,
              credits?.director || null,
              credits?.cast || null,
              meta?.tmdb_id || null,
              entry.is_upcoming ? 1 : 0,
            );
            emitLog(`  [+] New movie: ${displayTitle}`);
          }
        } else {
          // Update is_upcoming flag
          db.prepare(`UPDATE movies SET is_upcoming = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(entry.is_upcoming ? 1 : 0, existing.id);

          if (!existing.poster_url) {
            // Existing but missing poster — try fetching
            const meta = await fetchMovieMeta(entry.title, entry.year, entry.original_title);
            const bestPoster = meta?.poster_url || null;
            if (bestPoster) {
              const trailerUrl = await fetchTrailerUrl(meta?.tmdb_id);
              const credits = await fetchCredits(meta?.tmdb_id);

              const displayTitle = meta?.display_title || entry.title;
              const originalTitle = meta?.display_title && meta.display_title !== entry.title
                ? entry.title : null;

              db.prepare(`UPDATE movies SET title = ?, original_title = COALESCE(original_title, ?), original_language = COALESCE(original_language, ?), year = COALESCE(year, ?), poster_url = ?, blurb = ?, trailer_url = ?, director = ?, cast_list = ?, tmdb_id = ?, is_upcoming = ?, updated_at = datetime('now') WHERE id = ?`)
                .run(displayTitle, originalTitle, meta?.original_language || null, entry.year || meta?.year || null, bestPoster, meta?.blurb || null, trailerUrl, credits?.director || null, credits?.cast || null, meta?.tmdb_id || null, entry.is_upcoming ? 1 : 0, existing.id);
            }
          }

          // Fill missing original language from TMDB when possible
          if (!existing.original_language && existing.tmdb_id) {
            const tmdbData = await fetchById(existing.tmdb_id);
            if (tmdbData?.original_language) {
              db.prepare(`UPDATE movies SET original_language = ? WHERE id = ? AND (original_language IS NULL OR original_language = '')`)
                .run(tmdbData.original_language, existing.id);
            }
          }

          // Fill missing year from TMDB if we have a tmdb_id
          if (!existing.year && existing.tmdb_id) {
            const tmdbData = await fetchById(existing.tmdb_id);
            if (tmdbData?.year) {
              db.prepare(`UPDATE movies SET year = ? WHERE id = ? AND year IS NULL`)
                .run(tmdbData.year, existing.id);
              emitLog(`  [year] Filled year ${tmdbData.year} for "${existing.title}"`);
            }
          }
        }

        // Use the canonical movie ID (may differ from movieId if deduped)
        const effectiveMovieId = existing ? existing.id : movieId;

        // Prefer an explicit movie URL; otherwise use first screening ticket URL.
        const sourceUrl = entry.movie_url || entry.screenings.find(s => s.ticket_url)?.ticket_url || null;

        // Track cinema↔movie association (for upcoming movies without screenings)
        db.prepare(`
          INSERT OR IGNORE INTO movie_cinema_links (movie_id, cinema_id, source_url)
          VALUES (?, ?, ?)
        `).run(effectiveMovieId, cinemaId, sourceUrl);

        if (sourceUrl) {
          db.prepare(`
            UPDATE movie_cinema_links
            SET source_url = COALESCE(source_url, ?)
            WHERE movie_id = ? AND cinema_id = ?
          `).run(sourceUrl, effectiveMovieId, cinemaId);
        }

        // Insert screenings (avoid duplicates by checking date+time+cinema+venue)
        for (const s of entry.screenings) {
          const dup = db.prepare(`
            SELECT id FROM screenings
            WHERE movie_id = ? AND cinema_id = ? AND screen_date = ? AND screen_time = ? AND venue = ?
          `).get(effectiveMovieId, cinemaId, s.date, s.time || null, s.venue || entry.venue || null);

          if (!dup) {
            db.prepare(`
              INSERT INTO screenings (id, movie_id, cinema_id, venue, screen_date, screen_time, language, subtitles, format, ticket_url)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              uuidv4(),
              effectiveMovieId,
              cinemaId,
              s.venue || entry.venue || null,
              s.date,
              s.time || null,
              s.language || null,
              s.subtitles || null,
              s.format || null,
              s.ticket_url || null,
            );
            screeningsFound++;
          }
        }
      }

      db.prepare(`
        UPDATE scrape_log SET finished_at = datetime('now'), status = 'ok',
        movies_found = ?, screenings_found = ? WHERE id = ?
      `).run(moviesFound, screeningsFound, logId);

      const scraperElapsed = ((Date.now() - scraperStart) / 1000).toFixed(1);
      results[cinemaId] = { status: 'ok', movies: moviesFound, screenings: screeningsFound, elapsed: scraperElapsed };
      emitLog(`[scrape] ${cinemaId} done — ${moviesFound} movies, ${screeningsFound} new screenings (${scraperElapsed}s)`);
    } catch (err) {
      db.prepare(`
        UPDATE scrape_log SET finished_at = datetime('now'), status = 'error', detail = ? WHERE id = ?
      `).run(err.message, logId);
      const scraperElapsed = ((Date.now() - scraperStart) / 1000).toFixed(1);
      results[cinemaId] = { status: 'error', error: err.message, elapsed: scraperElapsed };
      emitLog(`[scrape] ${cinemaId} error (${scraperElapsed}s): ${err.message}`, 'error');
    }
  }

  // After all scrapers finish, recalculate is_upcoming:
  // A movie is "upcoming" only if it has zero screenings from any cinema
  db.prepare(`
    UPDATE movies SET is_upcoming = CASE
      WHEN (SELECT COUNT(*) FROM screenings WHERE movie_id = movies.id) = 0 THEN 1
      ELSE 0
    END
  `).run();

  // ─── Cleanup: remove past screenings and stale movies ───
  const today = new Date().toISOString().slice(0, 10);

  const pastDel = db.prepare(`DELETE FROM screenings WHERE screen_date < ?`).run(today);
  if (pastDel.changes) emitLog(`[cleanup] Removed ${pastDel.changes} past screenings`);

  // Remove movies that have no remaining screenings AND are not upcoming
  // First delete cinema links for stale movies (to avoid FK constraint)
  const staleIds = db.prepare(`
    SELECT id FROM movies WHERE is_upcoming = 0
      AND id NOT IN (SELECT DISTINCT movie_id FROM screenings)
  `).all().map(r => r.id);

  if (staleIds.length) {
    const ph = staleIds.map(() => '?').join(',');
    db.prepare(`DELETE FROM movie_cinema_links WHERE movie_id IN (${ph})`).run(...staleIds);
    const stale = db.prepare(`DELETE FROM movies WHERE id IN (${ph})`).run(...staleIds);
    emitLog(`[cleanup] Removed ${stale.changes} movies with no future screenings`);
  }

  const totalElapsed = ((Date.now() - totalStart) / 1000).toFixed(1);
  emitLog(`[scrape] ═══════════════════════════════════════════════════`);
  emitLog(`[scrape] All scrapers finished in ${totalElapsed}s`);
  for (const [id, r] of Object.entries(results)) {
    const icon = r.status === 'ok' ? '✓' : '✗';
    emitLog(`[scrape]   ${icon} ${id}: ${r.movies ?? 0} movies, ${r.screenings ?? 0} screenings (${r.elapsed}s)`);
  }
  emitLog(`[scrape] ═══════════════════════════════════════════════════`);
  scrapeState = { status: 'done', lastDone: { results, elapsed: totalElapsed } };
  scrapeEvents.emit('done', { results, elapsed: totalElapsed });
  _scrapeActive = false;

  return results;
}

module.exports = { runAllScrapers, scrapeEvents, logBuffer, scrapeState };
