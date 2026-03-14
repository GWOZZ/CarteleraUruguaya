const db = require('better-sqlite3')('./data/cinema.db');

console.log('=== DUPLICATE TITLE CHECK ===');
const dupes = db.prepare(`SELECT title, COUNT(*) as c, GROUP_CONCAT(id, ' | ') as ids FROM movies GROUP BY LOWER(title) HAVING c > 1 ORDER BY c DESC`).all();
console.log('Duplicate titles: ' + dupes.length);
dupes.forEach(d => console.log(`  [${d.c}x] "${d.title}" -> ${d.ids}`));

console.log('\n=== SAME TMDB_ID CHECK ===');
const tmdbDupes = db.prepare(`SELECT tmdb_id, COUNT(*) as c, GROUP_CONCAT(title, ' | ') as titles FROM movies WHERE tmdb_id IS NOT NULL GROUP BY tmdb_id HAVING c > 1`).all();
console.log('Duplicate TMDB IDs: ' + tmdbDupes.length);
tmdbDupes.forEach(d => console.log(`  tmdb=${d.tmdb_id} [${d.c}x]: ${d.titles}`));

console.log('\n=== SIMILAR TITLES ===');
const allMovies = db.prepare('SELECT id, title, year, tmdb_id FROM movies ORDER BY title').all();
for (let i = 0; i < allMovies.length; i++) {
  for (let j = i + 1; j < allMovies.length; j++) {
    const a = allMovies[i].title.toLowerCase().replace(/[^a-z0-9áéíóúñü]/g, '');
    const b = allMovies[j].title.toLowerCase().replace(/[^a-z0-9áéíóúñü]/g, '');
    if (a === b || (a.length > 6 && b.length > 6 && (a.includes(b) || b.includes(a)))) {
      console.log(`  ~~ "${allMovies[i].title}" (id=${allMovies[i].id}, tmdb=${allMovies[i].tmdb_id}) vs "${allMovies[j].title}" (id=${allMovies[j].id}, tmdb=${allMovies[j].tmdb_id})`);
    }
  }
}

console.log('\n=== SCREENING DATA QUALITY ===');
const nullDates = db.prepare('SELECT COUNT(*) as c FROM screenings WHERE screen_date IS NULL').get().c;
console.log('Screenings with NULL date: ' + nullDates);

const pastScreenings = db.prepare(`SELECT COUNT(*) as c FROM screenings WHERE screen_date < date('now')`).get().c;
console.log('Past screenings still in DB: ' + pastScreenings);

const nullTime = db.prepare("SELECT COUNT(*) as c FROM screenings WHERE screen_time IS NULL OR screen_time = ''").get().c;
console.log('Screenings with no time: ' + nullTime);

const nullVenue = db.prepare("SELECT COUNT(*) as c FROM screenings WHERE venue IS NULL OR venue = ''").get().c;
console.log('Screenings with no venue: ' + nullVenue);

const dupScreenings = db.prepare(`SELECT movie_id, cinema_id, venue, screen_date, screen_time, COUNT(*) as c 
  FROM screenings 
  GROUP BY movie_id, cinema_id, venue, screen_date, screen_time 
  HAVING c > 1`).all();
console.log('Duplicate screenings (same movie+cinema+venue+date+time): ' + dupScreenings.length);
dupScreenings.slice(0, 10).forEach(d => {
  const movie = db.prepare('SELECT title FROM movies WHERE id = ?').get(d.movie_id);
  console.log(`  "${movie?.title}" at ${d.venue} on ${d.screen_date} ${d.screen_time} (${d.c}x)`);
});

console.log('\n=== TMDB METADATA GAPS ===');
const noTmdb = db.prepare('SELECT COUNT(*) as c FROM movies WHERE tmdb_id IS NULL').get().c;
const noPoster = db.prepare("SELECT COUNT(*) as c FROM movies WHERE poster_url IS NULL OR poster_url = ''").get().c;
const noBlurb = db.prepare("SELECT COUNT(*) as c FROM movies WHERE blurb IS NULL OR blurb = ''").get().c;
const noYear = db.prepare('SELECT COUNT(*) as c FROM movies WHERE year IS NULL').get().c;
const noTrailer = db.prepare("SELECT COUNT(*) as c FROM movies WHERE trailer_url IS NULL OR trailer_url = ''").get().c;
const noDirector = db.prepare("SELECT COUNT(*) as c FROM movies WHERE director IS NULL OR director = ''").get().c;
const total = db.prepare('SELECT COUNT(*) as c FROM movies').get().c;
console.log(`No TMDB ID: ${noTmdb}/${total}`);
console.log(`No poster: ${noPoster}/${total}`);
console.log(`No blurb: ${noBlurb}/${total}`);
console.log(`No year: ${noYear}/${total}`);
console.log(`No trailer: ${noTrailer}/${total}`);
console.log(`No director: ${noDirector}/${total}`);

// List movies missing poster
const missingPoster = db.prepare("SELECT id, title, year, tmdb_id, is_upcoming FROM movies WHERE poster_url IS NULL OR poster_url = '' ORDER BY is_upcoming, title").all();
if (missingPoster.length) {
  console.log('\nMovies missing poster:');
  missingPoster.forEach(m => console.log(`  ${m.is_upcoming ? '[upcoming]' : '[cartelera]'} "${m.title}" (${m.year || 'no year'}) tmdb=${m.tmdb_id || 'none'}`));
}

// List movies missing TMDB
const missingTmdb = db.prepare('SELECT id, title, year, is_upcoming FROM movies WHERE tmdb_id IS NULL ORDER BY is_upcoming, title').all();
if (missingTmdb.length) {
  console.log('\nMovies missing TMDB match:');
  missingTmdb.forEach(m => console.log(`  ${m.is_upcoming ? '[upcoming]' : '[cartelera]'} "${m.title}" (${m.year || 'no year'})`));
}

console.log('\n=== CINEMA DISTRIBUTION ===');
const cinemaDist = db.prepare(`SELECT cinema_id, COUNT(*) as c FROM screenings GROUP BY cinema_id ORDER BY c DESC`).all();
cinemaDist.forEach(d => console.log(`  ${d.cinema_id}: ${d.c} screenings`));

const upcomingDist = db.prepare(`SELECT mcl.cinema_id, COUNT(*) as c FROM movie_cinema_links mcl JOIN movies m ON m.id = mcl.movie_id WHERE m.is_upcoming = 1 GROUP BY mcl.cinema_id ORDER BY c DESC`).all();
console.log('\nUpcoming movies by cinema:');
upcomingDist.forEach(d => console.log(`  ${d.cinema_id}: ${d.c}`));

console.log('\n=== DATE RANGE ===');
const dateRange = db.prepare('SELECT MIN(screen_date) as earliest, MAX(screen_date) as latest FROM screenings').get();
console.log(`Screenings range: ${dateRange.earliest} to ${dateRange.latest}`);

console.log('\n=== SCRAPE LOG ===');
const lastScrapes = db.prepare('SELECT cinema_id, status, movie_count, screening_count, started_at, finished_at FROM scrape_log ORDER BY id DESC LIMIT 10').all();
lastScrapes.forEach(s => console.log(`  ${s.cinema_id}: ${s.status || 'running'} | ${s.movie_count ?? '?'} movies, ${s.screening_count ?? '?'} screenings | ${s.started_at}`));

db.close();
