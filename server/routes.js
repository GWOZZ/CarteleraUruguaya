const express = require('express');
const { getDb } = require('./db');
const { CINEMAS, ADMIN_PASSWORD, VENUE_ADDRESSES } = require('./config');
const { generateICS, googleCalendarUrl } = require('./calendar');
const { runAllScrapers, scrapeEvents, logBuffer, scrapeState } = require('./scrape-orchestrator');
const { fetchById, fetchCredits, fetchTrailerUrl, searchTmdbMulti, translateToEnglish } = require('./tmdb');
const { buildScreeningTags } = require('./screening-tags');

const router = express.Router();

function normalizeSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

// ─── GET /api/cinemas ────────────────────────────────────────────────────────
router.get('/cinemas', (req, res) => {
  res.json(Object.values(CINEMAS));
});

// ─── GET /api/venues ─────────────────────────────────────────────────────────
router.get('/venues', (req, res) => {
  res.json(VENUE_ADDRESSES);
});

// ─── GET /api/screenings ────────────────────────────────────────────────────
// Query params: ?cinema=life,movie  &from=2026-03-08  &to=2026-03-15
router.get('/screenings', (req, res) => {
  const db = getDb();
  const { cinema, from, to, search } = req.query;

  let where = ['1=1'];
  const params = {};

  if (cinema) {
    const ids = cinema.split(',').map(c => c.trim());
    where.push(`s.cinema_id IN (${ids.map((_, i) => `@c${i}`).join(',')})`);
    ids.forEach((id, i) => { params[`c${i}`] = id; });
  }

  if (from) {
    where.push('s.screen_date >= @from');
    params.from = from;
  }

  if (to) {
    where.push('s.screen_date <= @to');
    params.to = to;
  }

  const sql = `
    SELECT
      s.id AS screening_id,
      s.cinema_id,
      s.venue,
      s.screen_date,
      s.screen_time,
      s.language,
      s.subtitles,
      s.format,
      s.ticket_url,
      m.id AS movie_id,
      m.title,
      m.original_title,
      m.original_language,
      m.year,
      m.tmdb_id,
      m.poster_url,
      m.blurb,
      m.trailer_url,
      m.director,
      m.cast_list,
      m.letterboxd_rating
    FROM screenings s
    JOIN movies m ON m.id = s.movie_id
    WHERE ${where.join(' AND ')}
    ORDER BY s.screen_date ASC, s.screen_time ASC
  `;

  try {
    let rows = db.prepare(sql).all(params);
    const normalizedSearch = normalizeSearchText(search);
    if (normalizedSearch) {
      rows = rows.filter((row) => {
        const title = normalizeSearchText(row.title);
        const originalTitle = normalizeSearchText(row.original_title);
        return title.includes(normalizedSearch) || originalTitle.includes(normalizedSearch);
      });
    }
    // Enrich with venue addresses
    for (const row of rows) {
      row.venue_address = VENUE_ADDRESSES[row.venue] || null;
      row.tags = buildScreeningTags(row);
    }
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/movies ────────────────────────────────────────────────────────
router.get('/movies', (req, res) => {
  const db = getDb();
  const rows = db.prepare(`
    SELECT m.*, COUNT(s.id) AS screening_count
    FROM movies m
    LEFT JOIN screenings s ON s.movie_id = m.id
    GROUP BY m.id
    ORDER BY m.title ASC
  `).all();
  res.json(rows);
});

// ─── GET /api/upcoming ──────────────────────────────────────────────────────
// Returns movies marked as upcoming (no screenings yet), with cinema associations
router.get('/upcoming', (req, res) => {
  const db = getDb();
  try {
    const movies = db.prepare(`
      SELECT m.*
      FROM movies m
      WHERE m.is_upcoming = 1
      ORDER BY m.title ASC
    `).all();

    // Attach cinema IDs to each movie
    const links = db.prepare(`
      SELECT movie_id, cinema_id, source_url FROM movie_cinema_links
      WHERE movie_id IN (${movies.map(() => '?').join(',')})
    `).all(...movies.map(m => m.id));

    const linkMap = {};
    const cinemaUrlMap = {};
    links.forEach(l => {
      if (!linkMap[l.movie_id]) linkMap[l.movie_id] = [];
      linkMap[l.movie_id].push(l.cinema_id);

      if (!cinemaUrlMap[l.movie_id]) cinemaUrlMap[l.movie_id] = {};
      cinemaUrlMap[l.movie_id][l.cinema_id] = l.source_url || CINEMAS[l.cinema_id]?.url || null;
    });

    const result = movies.map(m => ({
      ...m,
      cinemas: linkMap[m.id] || [],
      cinema_links: cinemaUrlMap[m.id] || {},
    }));

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/calendar/ics/:screeningId ──────────────────────────────────────
router.get('/calendar/ics/:screeningId', (req, res) => {
  const db = getDb();
  const row = db.prepare(`
    SELECT s.*, m.title, m.blurb
    FROM screenings s JOIN movies m ON m.id = s.movie_id
    WHERE s.id = ?
  `).get(req.params.screeningId);

  if (!row) return res.status(404).json({ error: 'Screening not found' });

  const cinemaName = CINEMAS[row.cinema_id]?.name || row.cinema_id;
  const ics = generateICS({
    title: row.title,
    venue: row.venue,
    cinema: cinemaName,
    date: row.screen_date,
    time: row.screen_time,
    blurb: row.blurb,
  });

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${row.title.replace(/[^a-zA-Z0-9]/g, '_')}.ics"`);
  res.send(ics);
});

// ─── GET /api/calendar/google/:screeningId ───────────────────────────────────
router.get('/calendar/google/:screeningId', (req, res) => {
  const db = getDb();
  const row = db.prepare(`
    SELECT s.*, m.title, m.blurb
    FROM screenings s JOIN movies m ON m.id = s.movie_id
    WHERE s.id = ?
  `).get(req.params.screeningId);

  if (!row) return res.status(404).json({ error: 'Screening not found' });

  const cinemaName = CINEMAS[row.cinema_id]?.name || row.cinema_id;
  const url = googleCalendarUrl({
    title: row.title,
    venue: row.venue,
    cinema: cinemaName,
    date: row.screen_date,
    time: row.screen_time,
    blurb: row.blurb,
  });

  res.redirect(url);
});

// ─── POST /api/scrape ────────────────────────────────────────────────────────
router.post('/scrape', adminAuth, async (req, res) => {
  try {
    const results = await runAllScrapers();
    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/admin/clear-db ───────────────────────────────────────────────
router.post('/admin/clear-db', adminAuth, (req, res) => {
  const db = getDb();
  try {
    db.exec(`
      DELETE FROM screenings;
      DELETE FROM movie_cinema_links;
      DELETE FROM scrape_log;
      DELETE FROM movies;
    `);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/admin/scrape-log (SSE) ─────────────────────────────────────────
// Streams real-time scrape logs to the admin console via Server-Sent Events
router.get('/admin/scrape-log', adminAuth, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  // Replay buffered log entries so the client sees past output
  for (const entry of logBuffer) {
    res.write(`data: ${JSON.stringify(entry)}\n\n`);
  }

  // Send current scrape state
  const state = scrapeState;
  if (state.status === 'done' && state.lastDone) {
    res.write(`event: done\ndata: ${JSON.stringify(state.lastDone)}\n\n`);
  } else if (state.status === 'running') {
    res.write('data: {"level":"info","message":"Scrape in progress — streaming live…"}\n\n');
  }

  const onLog = (entry) => {
    res.write(`data: ${JSON.stringify(entry)}\n\n`);
  };
  const onDone = (summary) => {
    res.write(`event: done\ndata: ${JSON.stringify(summary)}\n\n`);
  };

  scrapeEvents.on('log', onLog);
  scrapeEvents.on('done', onDone);

  req.on('close', () => {
    scrapeEvents.off('log', onLog);
    scrapeEvents.off('done', onDone);
  });
});

// ─── POST /api/retry-meta ────────────────────────────────────────────────────
// (Removed — use Admin Panel instead)

// ─── Admin authentication middleware ───────────────────────────────
function adminAuth(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '') || req.query.token;
  if (!ADMIN_PASSWORD || token !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// ─── POST /api/admin/login ──────────────────────────────────────────
router.post('/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    res.json({ ok: true });
  } else {
    res.status(401).json({ error: 'Invalid password' });
  }
});

// ─── GET /api/admin/movies ──────────────────────────────────────────
router.get('/admin/movies', adminAuth, (req, res) => {
  const db = getDb();
  const movies = db.prepare(`
    SELECT m.*, COUNT(s.id) AS screening_count
    FROM movies m
    LEFT JOIN screenings s ON s.movie_id = m.id
    GROUP BY m.id
    ORDER BY m.title ASC
  `).all();
  res.json(movies);
});

// ─── GET /api/admin/translate ────────────────────────────────────────
router.get('/admin/translate', adminAuth, async (req, res) => {
  const { text } = req.query;
  if (!text) return res.status(400).json({ error: 'text is required' });
  try {
    const translated = await translateToEnglish(text);
    res.json({ original: text, translated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/admin/search-tmdb ──────────────────────────────────────
router.get('/admin/search-tmdb', adminAuth, async (req, res) => {
  const { query, year } = req.query;
  if (!query) return res.status(400).json({ error: 'query is required' });
  try {
    // Allow direct TMDB URL or numeric ID in the search field.
    const raw = String(query).trim();
    const idMatch = raw.match(/(?:themoviedb\.org\/movie\/|^)(\d+)(?:\b|$)/i);
    if (idMatch) {
      const tmdbId = parseInt(idMatch[1], 10);
      const meta = await fetchById(tmdbId);
      if (meta) {
        return res.json([{
          tmdb_id: meta.tmdb_id,
          title: meta.display_title,
          original_title: meta.display_title,
          year: meta.year || null,
          poster_url: meta.poster_url ? meta.poster_url.replace('/w500', '/w92') : null,
          overview: meta.blurb ? meta.blurb.substring(0, 150) + (meta.blurb.length > 150 ? '…' : '') : '',
          url: `https://www.themoviedb.org/movie/${meta.tmdb_id}`,
        }]);
      }
      return res.json([]);
    }

    const results = await searchTmdbMulti(query, year || null);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/admin/match ──────────────────────────────────────────
// Manually match a movie to a TMDB entry by URL
router.post('/admin/match', adminAuth, async (req, res) => {
  const { movieId, tmdbUrl } = req.body;
  if (!movieId || !tmdbUrl) {
    return res.status(400).json({ error: 'movieId and tmdbUrl are required' });
  }

  // Extract TMDB ID from URL like https://www.themoviedb.org/movie/404-the-straight-story
  const match = tmdbUrl.match(/(?:movie\/)(\d+)/);
  if (!match) {
    return res.status(400).json({ error: 'Could not extract TMDB ID from URL' });
  }

  const tmdbId = parseInt(match[1]);

  try {
    const meta = await fetchById(tmdbId);
    if (!meta) {
      return res.status(404).json({ error: `TMDB movie ${tmdbId} not found` });
    }

    const credits = await fetchCredits(tmdbId);
    const trailerUrl = await fetchTrailerUrl(tmdbId);

    const db = getDb();
    const existing = db.prepare('SELECT title, original_title FROM movies WHERE id = ?').get(movieId);
    if (!existing) {
      return res.status(404).json({ error: 'Movie not found in database' });
    }

    // Keep current title as original_title if switching
    const originalTitle = existing.original_title || existing.title;
    const displayTitle = meta.display_title || existing.title;

    db.prepare(`
      UPDATE movies SET
        title = ?, original_title = ?, release_date = COALESCE(release_date, ?), poster_url = ?, blurb = ?,
        trailer_url = ?, director = ?, cast_list = ?, tmdb_id = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      displayTitle, originalTitle,
      meta.release_date || null,
      meta.poster_url, meta.blurb,
      trailerUrl, credits?.director || null, credits?.cast || null,
      meta.tmdb_id, movieId
    );

    // Return updated movie
    const updated = db.prepare('SELECT * FROM movies WHERE id = ?').get(movieId);
    res.json({ ok: true, movie: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/admin/unmatch ────────────────────────────────────────
router.post('/admin/unmatch', adminAuth, async (req, res) => {
  const { movieId } = req.body;
  if (!movieId) return res.status(400).json({ error: 'movieId is required' });

  const db = getDb();
  const existing = db.prepare('SELECT original_title FROM movies WHERE id = ?').get(movieId);
  if (!existing) return res.status(404).json({ error: 'Movie not found' });

  // Restore original title if we have one
  const restoreTitle = existing.original_title || null;

  db.prepare(`
    UPDATE movies SET
      title = COALESCE(?, title), original_title = NULL,
      poster_url = NULL, blurb = NULL, trailer_url = NULL,
      director = NULL, cast_list = NULL, tmdb_id = NULL,
      updated_at = datetime('now')
    WHERE id = ?
  `).run(restoreTitle, movieId);

  const updated = db.prepare('SELECT * FROM movies WHERE id = ?').get(movieId);
  res.json({ ok: true, movie: updated });
});

// ─── GET /api/status ─────────────────────────────────────────────────────────
router.get('/status', (req, res) => {
  const db = getDb();
  const lastScrapes = db.prepare(`
    SELECT cinema_id, started_at, finished_at, status, movies_found, screenings_found
    FROM scrape_log
    WHERE id IN (SELECT MAX(id) FROM scrape_log GROUP BY cinema_id)
    ORDER BY cinema_id
  `).all();

  const counts = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM movies) AS total_movies,
      (SELECT COUNT(*) FROM screenings) AS total_screenings
  `).get();

  res.json({ ...counts, lastScrapes });
});

module.exports = router;
