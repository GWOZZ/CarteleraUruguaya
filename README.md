# 🎬 Cinema2Calendar — Cine en Uruguay

Unified movie screening aggregator for Uruguayan cinemas with calendar export.

## Cinemas tracked

| Cinema | Status |
|--------|--------|
| **Cinemateca Uruguaya** | Placeholder scraper |
| **Cine Universitario** | Placeholder scraper |
| **Life Cinemas** | Placeholder scraper |
| **Movie** | Placeholder scraper |

## Features

- **Unified listings** — browse screenings from all major Uruguayan cinema chains in one place
- **Filter by franchise** — toggle cinema chips to show/hide specific chains
- **Date & search filters** — narrow down by date range or movie title
- **Movie posters & blurbs** — auto-fetched from TMDB when a new movie is first seen
- **Calendar export** — add any screening to Google Calendar or download an .ics file (Apple Calendar, Outlook, etc.)
- **Scheduled scraping** — runs every 8 hours (configurable) via node-cron

## Quick start

```bash
npm install
npm start          # starts server on http://localhost:3000
```

For development with auto-reload:
```bash
npm run dev
```

## Configuration

Copy `.env.example` to `.env` and fill in:

```
TMDB_API_KEY=your_key_here   # free at themoviedb.org
PORT=3000
SCRAPE_INTERVAL_HOURS=8
```

Without a TMDB key the app works fine — movies just won't have posters or blurbs.

## Project structure

```
├── public/                  # Frontend (static)
│   ├── index.html
│   ├── style.css
│   └── app.js
├── server/
│   ├── index.js             # Express server + cron scheduler
│   ├── config.js            # Centralized configuration
│   ├── db.js                # SQLite database (auto-created in data/)
│   ├── routes.js            # REST API routes
│   ├── calendar.js          # ICS + Google Calendar URL generation
│   ├── tmdb.js              # TMDB metadata fetcher
│   ├── scrape-orchestrator.js
│   ├── scrape-now.js        # Manual scrape: npm run scrape
│   └── scrapers/
│       ├── base.js          # Base scraper class
│       ├── cinemateca.js    # Placeholder
│       ├── cineuniversitario.js
│       ├── life.js
│       ├── movie.js
│       └── index.js
├── data/                    # Auto-created. SQLite DB lives here
├── package.json
└── .env.example
```

## API endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/cinemas` | List all cinema franchises |
| GET | `/api/screenings?cinema=life,movie&from=...&to=...&search=...` | Query screenings |
| GET | `/api/movies` | List all movies with screening counts |
| GET | `/api/calendar/ics/:screeningId` | Download .ics file |
| GET | `/api/calendar/google/:screeningId` | Redirect to Google Calendar |
| POST | `/api/scrape` | Trigger manual scrape |
| GET | `/api/status` | Scrape status + data counts |

## Implementing real scrapers

Each scraper in `server/scrapers/` extends `BaseScraper` and must implement `async scrape()` returning:

```js
[
  {
    title: 'Movie Name',
    original_title: 'Título Original',
    year: 2026,
    venue: 'Sala Name',
    screenings: [
      { date: '2026-03-08', time: '19:00', language: 'English', subtitles: 'Español', format: '2D', ticket_url: '...' }
    ]
  }
]
```

The orchestrator handles deduplication, TMDB metadata fetching, and storage.

## License

MIT
