/**
 * Orchestrator: runs scrapers, upserts movies + screenings, fetches metadata.
 */
const { v4: uuidv4 } = require('uuid');
const EventEmitter = require('events');
const { getDb } = require('./db');
const scrapers = require('./scrapers');
const { fetchMovieMeta, fetchTrailerUrl, fetchCredits, fetchById } = require('./tmdb');
const { fetchLetterboxdRatingByTmdbId } = require('./letterboxd');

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
let _activeRunPromise = null;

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

function todayInTimezone(timeZone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date());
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

function tmdbMovieId(tmdbId) {
  if (!tmdbId) return null;
  return `tmdb-${tmdbId}`;
}

function normalizeTitleForMatch(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function titlesLookSimilar(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const short = a.length <= b.length ? a : b;
  const long = a.length > b.length ? a : b;
  if (short.length < 6) return false;
  return long.includes(short);
}

function findExistingTmdbMovieByTitle(db, entryTitle, entryOriginalTitle) {
  const wanted = [normalizeTitleForMatch(entryTitle), normalizeTitleForMatch(entryOriginalTitle)].filter(Boolean);
  if (!wanted.length) return null;

  const rows = db.prepare(`
    SELECT id, title, original_title, year, tmdb_id, poster_url, original_language
    FROM movies
    WHERE tmdb_id IS NOT NULL
  `).all();

  for (const row of rows) {
    const candidates = [normalizeTitleForMatch(row.title), normalizeTitleForMatch(row.original_title)].filter(Boolean);
    const titleMatches = wanted.some(w => candidates.some(c => c === w || titlesLookSimilar(c, w)));
    if (titleMatches) return row;
  }
  return null;
}

function migrateOrMergeMovieId(db, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return fromId;

  const fromRow = db.prepare('SELECT id, title FROM movies WHERE id = ?').get(fromId);
  if (!fromRow) return toId;

  const targetRow = db.prepare('SELECT id, title FROM movies WHERE id = ?').get(toId);

  if (targetRow) {
    db.prepare(`
      INSERT OR IGNORE INTO movie_cinema_links (movie_id, cinema_id, source_url)
      SELECT ?, cinema_id, source_url
      FROM movie_cinema_links
      WHERE movie_id = ?
    `).run(toId, fromId);

    db.prepare('UPDATE screenings SET movie_id = ? WHERE movie_id = ?').run(toId, fromId);
    db.prepare('DELETE FROM movie_cinema_links WHERE movie_id = ?').run(fromId);
    db.prepare('DELETE FROM movies WHERE id = ?').run(fromId);
    emitLog(`  [merge] "${fromRow.title}" (${fromId}) → "${targetRow.title}" (${toId})`);
    return toId;
  }

  db.pragma('foreign_keys = OFF');
  db.prepare('UPDATE movies SET id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(toId, fromId);
  db.prepare('UPDATE screenings SET movie_id = ? WHERE movie_id = ?').run(toId, fromId);
  db.prepare('UPDATE movie_cinema_links SET movie_id = ? WHERE movie_id = ?').run(toId, fromId);
  db.pragma('foreign_keys = ON');
  emitLog(`  [id] Canonicalized movie id ${fromId} → ${toId}`);
  return toId;
}

function consolidateTmdbDuplicates(db) {
  const groups = db.prepare(`
    SELECT tmdb_id, group_concat(id) AS ids
    FROM movies
    WHERE tmdb_id IS NOT NULL
    GROUP BY tmdb_id
    HAVING COUNT(*) > 1
  `).all();

  for (const group of groups) {
    const expectedId = tmdbMovieId(group.tmdb_id);
    let ids = String(group.ids || '').split(',').filter(Boolean);
    if (!ids.length) continue;

    let canonicalId = ids.includes(expectedId) ? expectedId : ids[0];
    if (canonicalId !== expectedId) {
      canonicalId = migrateOrMergeMovieId(db, canonicalId, expectedId);
    }

    for (const id of ids) {
      if (id === canonicalId) continue;
      migrateOrMergeMovieId(db, id, canonicalId);
    }
  }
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

async function syncLetterboxdRatings(db) {
  const candidates = db.prepare(`
    SELECT id, title, tmdb_id, year, release_date, letterboxd_rating
    FROM movies
    WHERE tmdb_id IS NOT NULL
      AND (
        letterboxd_rating IS NULL
        OR (
          letterboxd_rating IS NOT NULL
          AND (
            (release_date IS NOT NULL AND release_date >= date('now', '-1 year'))
            OR (release_date IS NULL AND year = CAST(strftime('%Y', 'now') AS INTEGER))
          )
        )
      )
    ORDER BY title ASC
  `).all();

  if (!candidates.length) {
    emitLog('[letterboxd] No movies require rating refresh');
    return { checked: 0, updated: 0 };
  }

  emitLog(`[letterboxd] Refreshing ratings for ${candidates.length} movie(s)…`);
  let updated = 0;

  for (const movie of candidates) {
    const rating = await fetchLetterboxdRatingByTmdbId(movie.tmdb_id);
    if (rating == null) continue;

    db.prepare(`
      UPDATE movies
      SET letterboxd_rating = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(rating, movie.id);

    if (movie.letterboxd_rating !== rating) {
      updated += 1;
      emitLog(`  [letterboxd] ${movie.title}: ${movie.letterboxd_rating ?? 'none'} -> ${rating}`);
    }
  }

  emitLog(`[letterboxd] Done — checked ${candidates.length}, updated ${updated}`);
  return { checked: candidates.length, updated };
}

async function runAllScrapers() {
  if (_activeRunPromise) {
    emitLog('[scrape] Run requested while another scrape is active; joining current run.', 'warn');
    return _activeRunPromise;
  }

  _activeRunPromise = (async () => {
    const db = getDb();
    consolidateTmdbDuplicates(db);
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
        const slugMovieId = entry.year ? `${baseSlug}-${entry.year}` : baseSlug;
        let effectiveMovieId = slugMovieId;
        moviesFound++;

        // Upsert movie row
        let existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(slugMovieId);

        // Also check for a legacy slug without year that should be migrated
        if (!existing && entry.year) {
          const legacyRow = db.prepare('SELECT id, year, poster_url FROM movies WHERE id = ?').get(baseSlug);
          if (legacyRow) {
            // Legacy entry exists without year in slug
            if (!legacyRow.year || legacyRow.year === entry.year) {
              // Same movie, migrate it to the new slug
              // Temporarily disable FK checks — we're updating PK + all child references atomically
              db.pragma('foreign_keys = OFF');
              db.prepare('UPDATE movies SET id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(slugMovieId, baseSlug);
              db.prepare('UPDATE screenings SET movie_id = ? WHERE movie_id = ?').run(slugMovieId, baseSlug);
              db.prepare('UPDATE movie_cinema_links SET movie_id = ? WHERE movie_id = ?').run(slugMovieId, baseSlug);
              db.pragma('foreign_keys = ON');
              emitLog(`  [migrate] "${baseSlug}" → "${slugMovieId}"`);
              existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(slugMovieId);
            }
            // If legacyRow.year differs, it's a different movie — leave it and create the new one
          }
        }

        if (existing?.tmdb_id) {
          const canonicalId = tmdbMovieId(existing.tmdb_id);
          if (canonicalId && existing.id !== canonicalId) {
            const finalId = migrateOrMergeMovieId(db, existing.id, canonicalId);
            existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(finalId);
          }
        }

        if (!existing) {
          const byTitle = findExistingTmdbMovieByTitle(db, entry.title, entry.original_title);
          if (byTitle) {
            existing = {
              id: byTitle.id,
              poster_url: byTitle.poster_url,
              year: byTitle.year,
              tmdb_id: byTitle.tmdb_id,
              title: byTitle.title,
              original_language: byTitle.original_language,
            };
            emitLog(`  [title-match] "${entry.title}" → existing "${byTitle.title}" (${byTitle.id})`);
          }
        }

        if (!existing) {
          // New movie — fetch metadata, passing year + original title for best TMDB match
          const lookupYear = (cinemaId === 'movie' && entry.is_upcoming) ? null : entry.year;
          const meta = await fetchMovieMeta(entry.title, lookupYear, entry.original_title);
          const resolvedYear = cinemaId === 'movie'
            ? (meta?.year || (entry.is_upcoming ? null : entry.year) || null)
            : (entry.year || meta?.year || null);
          const canonicalId = tmdbMovieId(meta?.tmdb_id) || slugMovieId;

          // TMDB-based dedup: if another movie already has this TMDB ID, reuse it
          if (meta?.tmdb_id) {
            const tmdbDup = db.prepare('SELECT id, title FROM movies WHERE tmdb_id = ? AND id != ?').get(meta.tmdb_id, canonicalId);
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
            displayTitle = disambiguateTitle(db, displayTitle, resolvedYear, canonicalId);

            const originalTitle = meta?.display_title && meta.display_title !== entry.title
              ? entry.title : (entry.original_title || null);

            db.prepare(`
              INSERT INTO movies (id, title, original_title, original_language, year, release_date, poster_url, blurb, trailer_url, director, cast_list, tmdb_id, is_upcoming)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              canonicalId,
              displayTitle,
              originalTitle,
              meta?.original_language || null,
              resolvedYear,
              meta?.release_date || null,
              meta?.poster_url || null,
              meta?.blurb || null,
              trailerUrl || null,
              credits?.director || null,
              credits?.cast || null,
              meta?.tmdb_id || null,
              entry.is_upcoming ? 1 : 0,
            );
            effectiveMovieId = canonicalId;
            emitLog(`  [+] New movie: ${displayTitle}`);
          }
        } else {
          // Update is_upcoming flag
          db.prepare(`UPDATE movies SET is_upcoming = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(entry.is_upcoming ? 1 : 0, existing.id);

          if (!existing.tmdb_id || !String(existing.id).startsWith('tmdb-')) {
            const lookupYear = (cinemaId === 'movie' && entry.is_upcoming) ? null : entry.year;
            const metaForId = await fetchMovieMeta(entry.title, lookupYear, entry.original_title);
            if (metaForId?.tmdb_id) {
              db.prepare(`UPDATE movies SET tmdb_id = COALESCE(tmdb_id, ?), updated_at = datetime('now') WHERE id = ?`)
                .run(metaForId.tmdb_id, existing.id);
              const canonicalId = tmdbMovieId(metaForId.tmdb_id);
              if (canonicalId && existing.id !== canonicalId) {
                const finalId = migrateOrMergeMovieId(db, existing.id, canonicalId);
                existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(finalId);
              } else {
                existing = db.prepare('SELECT id, poster_url, year, tmdb_id, title, original_language FROM movies WHERE id = ?').get(existing.id);
              }
            }
          }

          if (!existing.poster_url) {
            // Existing but missing poster — try fetching
            const lookupYear = (cinemaId === 'movie' && entry.is_upcoming) ? null : entry.year;
            const meta = await fetchMovieMeta(entry.title, lookupYear, entry.original_title);
            const bestPoster = meta?.poster_url || null;
            if (bestPoster) {
              const resolvedYear = cinemaId === 'movie'
                ? (meta?.year || (entry.is_upcoming ? null : entry.year) || null)
                : (entry.year || meta?.year || null);
              const trailerUrl = await fetchTrailerUrl(meta?.tmdb_id);
              const credits = await fetchCredits(meta?.tmdb_id);

              const displayTitle = meta?.display_title || entry.title;
              const originalTitle = meta?.display_title && meta.display_title !== entry.title
                ? entry.title : null;

              db.prepare(`UPDATE movies SET title = ?, original_title = COALESCE(original_title, ?), original_language = COALESCE(original_language, ?), year = COALESCE(year, ?), release_date = COALESCE(release_date, ?), poster_url = ?, blurb = ?, trailer_url = ?, director = ?, cast_list = ?, tmdb_id = ?, is_upcoming = ?, updated_at = datetime('now') WHERE id = ?`)
                .run(displayTitle, originalTitle, meta?.original_language || null, resolvedYear, meta?.release_date || null, bestPoster, meta?.blurb || null, trailerUrl, credits?.director || null, credits?.cast || null, meta?.tmdb_id || null, entry.is_upcoming ? 1 : 0, existing.id);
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

          if (existing.tmdb_id) {
            const releaseDateRow = db.prepare('SELECT release_date FROM movies WHERE id = ?').get(existing.id);
            if (!releaseDateRow?.release_date) {
              const tmdbData = await fetchById(existing.tmdb_id);
              if (tmdbData?.release_date) {
                db.prepare(`UPDATE movies SET release_date = ?, updated_at = datetime('now') WHERE id = ? AND release_date IS NULL`)
                  .run(tmdbData.release_date, existing.id);
              }
            }
          }

          // For Movie.com.uy, prefer TMDB year over provider year when they differ.
          if (cinemaId === 'movie' && existing.year && existing.tmdb_id) {
            const tmdbData = await fetchById(existing.tmdb_id);
            if (tmdbData?.year && tmdbData.year !== existing.year) {
              db.prepare(`UPDATE movies SET year = ?, updated_at = datetime('now') WHERE id = ?`)
                .run(tmdbData.year, existing.id);
              emitLog(`  [year] Corrected year ${existing.year} → ${tmdbData.year} for "${existing.title}"`);
            }
          }
        }

        // Use the canonical movie ID (TMDB ID when available)
        effectiveMovieId = existing ? existing.id : effectiveMovieId;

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
    // Use Montevideo local date; UTC rolls over earlier and can delete
    // same-day late-night screenings before local midnight.
    const today = todayInTimezone('America/Montevideo');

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

    // Final routine task: refresh Letterboxd stars for popup display.
    await syncLetterboxdRatings(db);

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

    return results;
  })();

  try {
    return await _activeRunPromise;
  } finally {
    _scrapeActive = false;
    _activeRunPromise = null;
  }
}

module.exports = { runAllScrapers, scrapeEvents, logBuffer, scrapeState };
