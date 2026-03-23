const Database = require('better-sqlite3');
const { DB_PATH } = require('./config');

let _db = null;

function getDb() {
  if (!_db) {
    _db = new Database(DB_PATH);
    _db.pragma('journal_mode = WAL');
    _db.pragma('foreign_keys = ON');
    migrate(_db);
  }
  return _db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS movies (
      id            TEXT PRIMARY KEY,          -- slug derived from title
      title         TEXT NOT NULL,
      original_title TEXT,
      original_language TEXT,
      year          INTEGER,
      release_date  TEXT,
      poster_url    TEXT,
      blurb         TEXT,
      trailer_url   TEXT,
      director      TEXT,
      cast_list     TEXT,
      tmdb_id       INTEGER,
      letterboxd_rating REAL,
      is_upcoming   INTEGER DEFAULT 0,
      created_at    TEXT DEFAULT (datetime('now')),
      updated_at    TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS screenings (
      id            TEXT PRIMARY KEY,
      movie_id      TEXT NOT NULL REFERENCES movies(id),
      cinema_id     TEXT NOT NULL,             -- e.g. 'cinemateca', 'life', etc.
      venue         TEXT,                      -- specific theater / sala
      screen_date   TEXT NOT NULL,             -- ISO date: 2026-03-08
      screen_time   TEXT,                      -- HH:MM (24h)
      language      TEXT,
      subtitles     TEXT,
      format        TEXT,                      -- e.g. '2D', '3D', 'IMAX'
      ticket_url    TEXT,
      created_at    TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_screenings_movie   ON screenings(movie_id);
    CREATE INDEX IF NOT EXISTS idx_screenings_cinema  ON screenings(cinema_id);
    CREATE INDEX IF NOT EXISTS idx_screenings_date    ON screenings(screen_date);

    CREATE TABLE IF NOT EXISTS movie_cinema_links (
      movie_id    TEXT NOT NULL REFERENCES movies(id),
      cinema_id   TEXT NOT NULL,
      source_url  TEXT,
      PRIMARY KEY (movie_id, cinema_id)
    );

    CREATE TABLE IF NOT EXISTS scrape_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      cinema_id   TEXT NOT NULL,
      started_at  TEXT DEFAULT (datetime('now')),
      finished_at TEXT,
      status      TEXT,  -- 'ok' | 'error'
      detail      TEXT,
      movies_found INTEGER DEFAULT 0,
      screenings_found INTEGER DEFAULT 0
    );
  `);

  // Migrations for existing databases
  const cols = db.prepare("PRAGMA table_info(movies)").all().map(c => c.name);
  if (!cols.includes('is_upcoming')) {
    db.exec("ALTER TABLE movies ADD COLUMN is_upcoming INTEGER DEFAULT 0");
  }
  if (!cols.includes('original_language')) {
    db.exec("ALTER TABLE movies ADD COLUMN original_language TEXT");
  }
  if (!cols.includes('release_date')) {
    db.exec("ALTER TABLE movies ADD COLUMN release_date TEXT");
  }
  if (!cols.includes('letterboxd_rating')) {
    db.exec("ALTER TABLE movies ADD COLUMN letterboxd_rating REAL");
  }

  const linkCols = db.prepare("PRAGMA table_info(movie_cinema_links)").all().map(c => c.name);
  if (!linkCols.includes('source_url')) {
    db.exec("ALTER TABLE movie_cinema_links ADD COLUMN source_url TEXT");
  }
}

module.exports = { getDb };
