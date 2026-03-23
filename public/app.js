/* ═══════════════════════════════════════════════════════════════════
  Cartelera Uruguaya — Frontend Application
  ═══════════════════════════════════════════════════════════════════ */

const API = '/api';

/** Look up cinema color from the API-fetched cinemas array */
function cinemaColor(id) {
  const c = cinemas.find(c => c.id === id);
  return c?.color || '#666';
}

const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

// ─── State ──────────────────────────────────────────────────────────
let cinemas = [];
let activeFilters = new Set();       // explicit selected cinemas
let allScreenings = [];
let upcomingMovies = [];
let currentView = 'cartelera';       // 'cartelera' | 'calendario' | 'upcoming'
let currentSort = 'title';           // 'date' | 'title' | 'screenings' | 'year' | 'cinemas'
let sortAsc = true;                  // true = ascending (default), false = descending
let calendarWeekStart = null;        // Date object for the week's start (today)
let calendarMaxDate = null;          // Last date that still has screenings for active filters
let collapsedCalendarDays = new Set();
let debounceTimer = null;

// ─── DOM refs ───────────────────────────────────────────────────────
const cinemaFiltersEl = document.getElementById('cinemaFilters');
const gridEl = document.getElementById('screeningsGrid');
const upcomingGridEl = document.getElementById('upcomingGrid');
const calendarViewEl = document.getElementById('calendarView');
const calendarNavEl = document.getElementById('calendarNav');
const calendarDaysEl = document.getElementById('calendarDays');
const dateFromEl = document.getElementById('dateFrom');
const dateToEl = document.getElementById('dateTo');
const searchEl = document.getElementById('searchInput');
const modalOverlay = document.getElementById('modalOverlay');
const modalClose = document.getElementById('modalClose');
const viewToggle = document.getElementById('viewToggle');
const sortSelect = document.getElementById('sortSelect');
const sortGroup = document.getElementById('sortGroup');
const sortDirBtn = document.getElementById('sortDirBtn');
const filterOverlay = document.getElementById('filterOverlay');
const openFiltersBtn = document.getElementById('openFiltersBtn');
const closeFiltersBtn = document.getElementById('closeFiltersBtn');
const applyFiltersBtn = document.getElementById('applyFiltersBtn');
const resetFiltersBtn = document.getElementById('resetFiltersBtn');
const filterCountBadge = document.getElementById('filterCountBadge');
const filterDatesSection = document.getElementById('filterDatesSection');

// ─── Init ───────────────────────────────────────────────────────────
(async () => {
  cinemas = await fetchJSON(`${API}/cinemas`);
  renderCinemaFilters();
  // Set default range: today -> one year from now
  dateFromEl.value = todayISO();
  dateToEl.value = oneYearFromTodayISO();

  // Initialise calendar week to today
  calendarWeekStart = getToday();

  // Sync currentSort with the select's DOM value (browser may restore it on refresh)
  currentSort = sortSelect.value || currentSort;
  sortDirBtn.classList.toggle('desc', !sortAsc);
  await loadScreenings();

  // Deep-link: open movie modal if ?movie=id is present
  const urlParams = new URLSearchParams(window.location.search);
  const movieParam = urlParams.get('movie');
  if (movieParam) {
    openMovieById(movieParam);
  }
})();

// ─── Event listeners ────────────────────────────────────────────────
dateFromEl.addEventListener('change', loadScreenings);
dateToEl.addEventListener('change', loadScreenings);

searchEl.addEventListener('input', () => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    if (currentView === 'cartelera') loadScreenings();
    else if (currentView === 'calendario') loadCalendar();
    else if (currentView === 'upcoming') renderUpcoming();
  }, 300);
});

sortSelect.addEventListener('change', () => {
  currentSort = sortSelect.value;
  if (currentView === 'cartelera') renderGrid();
  else if (currentView === 'upcoming') renderUpcoming();
});

sortDirBtn.addEventListener('click', () => {
  sortAsc = !sortAsc;
  sortDirBtn.classList.toggle('desc', !sortAsc);
  if (currentView === 'cartelera') renderGrid();
  else if (currentView === 'upcoming') renderUpcoming();
});

// Filter modal events
openFiltersBtn.addEventListener('click', openFilterModal);
closeFiltersBtn.addEventListener('click', closeFilterModal);
filterOverlay.addEventListener('click', (e) => {
  if (e.target === filterOverlay) closeFilterModal();
});
applyFiltersBtn.addEventListener('click', () => {
  closeFilterModal();
  loadScreenings();
  if (currentView === 'upcoming') renderUpcoming();
  if (currentView === 'calendario') loadCalendar();
});
resetFiltersBtn.addEventListener('click', () => {
  activeFilters = new Set(cinemas.map(c => c.id));
  dateFromEl.value = todayISO();
  dateToEl.value = oneYearFromTodayISO();
  document.querySelectorAll('.cinema-chip').forEach(el => el.classList.add('active'));
  updateFilterBadge();
});

function allCinemasSelected() {
  return cinemas.length > 0 && activeFilters.size === cinemas.length;
}

function openFilterModal() {
  filterOverlay.classList.add('visible');
  // Show/hide date section based on view
  filterDatesSection.style.display = (currentView === 'cartelera') ? '' : 'none';
  document.body.style.overflow = 'hidden';
}

function closeFilterModal() {
  filterOverlay.classList.remove('visible');
  document.body.style.overflow = '';
}

function updateFilterBadge() {
  let count = 0;
  if (!allCinemasSelected()) count++;
  if (dateToEl.value && dateToEl.value !== oneYearFromTodayISO()) count++;
  if (count > 0) {
    filterCountBadge.textContent = count;
    filterCountBadge.style.display = '';
  } else {
    filterCountBadge.style.display = 'none';
  }
}

modalClose.addEventListener('click', closeModal);
modalOverlay.addEventListener('click', (e) => {
  if (e.target === modalOverlay) closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (filterOverlay.classList.contains('visible')) closeFilterModal();
    else closeModal();
  }
});

// View toggle
viewToggle.addEventListener('click', (e) => {
  const btn = e.target.closest('.view-btn');
  if (!btn || btn.dataset.view === currentView) return;
  currentView = btn.dataset.view;
  viewToggle.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b === btn));

  // Show/hide containers
  gridEl.style.display = currentView === 'cartelera' ? '' : 'none';
  calendarViewEl.style.display = currentView === 'calendario' ? '' : 'none';
  upcomingGridEl.style.display = currentView === 'upcoming' ? '' : 'none';

  // Sort options: show for cartelera & upcoming, hide for calendario
  sortGroup.style.display = currentView === 'calendario' ? 'none' : '';

  // Update sort options based on view
  updateSortOptions();

  if (currentView === 'upcoming') loadUpcoming();
  if (currentView === 'calendario') loadCalendar();
});

function updateSortOptions() {
  sortSelect.innerHTML = '';
  if (currentView === 'cartelera') {
    sortSelect.innerHTML = `
      <option value="date">Fecha</option>
      <option value="title">Título</option>
      <option value="screenings">Funciones</option>
      <option value="year">Año</option>
      <option value="cinemas">Cines</option>
    `;
  } else if (currentView === 'upcoming') {
    sortSelect.innerHTML = `
      <option value="title">Título</option>
      <option value="year">Año</option>
      <option value="cinemas">Cines</option>
    `;
  }
  // Try to restore current sort; if not available, pick the first one
  if (sortSelect.querySelector(`option[value="${currentSort}"]`)) {
    sortSelect.value = currentSort;
  } else {
    currentSort = sortSelect.options[0]?.value || 'title';
    sortSelect.value = currentSort;
  }
}

// ─── Data fetching ──────────────────────────────────────────────────
async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function loadScreenings() {
  const params = new URLSearchParams();

  if (activeFilters.size === 0) {
    params.set('cinema', '__none__');
  } else if (!allCinemasSelected()) {
    params.set('cinema', [...activeFilters].join(','));
  }
  if (dateFromEl.value) params.set('from', dateFromEl.value);
  if (dateToEl.value) params.set('to', dateToEl.value);
  if (searchEl.value.trim()) params.set('search', searchEl.value.trim());

  try {
    allScreenings = await fetchJSON(`${API}/screenings?${params}`);
    renderGrid();
  } catch (err) {
    gridEl.innerHTML = `<div class="empty-state"><p>Error cargando datos. Intentá de nuevo.</p></div>`;
  }
}

// ─── Render cinema filter chips ─────────────────────────────────────
function renderCinemaFilters() {
  activeFilters = new Set(cinemas.map(c => c.id));
  cinemaFiltersEl.innerHTML = '';
  cinemas.forEach((c) => {
    const chip = document.createElement('button');
    chip.className = 'cinema-chip active';
    chip.style.setProperty('--chip-color', c.color);
    chip.innerHTML = `<span class="chip-dot"></span>${c.name}`;
    chip.dataset.id = c.id;

    chip.addEventListener('click', () => {
      toggleCinemaFilter(c.id, chip);
    });

    cinemaFiltersEl.appendChild(chip);
  });
}

function toggleCinemaFilter(id, chip) {
  if (activeFilters.has(id)) {
    activeFilters.delete(id);
    chip.classList.remove('active');
  } else {
    activeFilters.add(id);
    chip.classList.add('active');
  }

  updateFilterBadge();
  loadScreenings();
  if (currentView === 'upcoming') renderUpcoming();
  if (currentView === 'calendario') loadCalendar();
}

// ─── Render screenings grid (grouped by movie) ─────────────────────
function renderGrid() {
  if (allScreenings.length === 0) {
    gridEl.innerHTML = `
      <div class="empty-state">
        <p>🎬</p>
        <p>No se encontraron funciones con esos filtros.</p>
      </div>`;
    return;
  }

  // Group screenings by movie
  const movieMap = new Map();
  allScreenings.forEach((s) => {
    if (!movieMap.has(s.movie_id)) {
      movieMap.set(s.movie_id, {
        movie_id: s.movie_id,
        title: s.title,
        original_title: s.original_title,
        year: s.year,
        tmdb_id: s.tmdb_id,
        letterboxd_rating: s.letterboxd_rating,
        poster_url: s.poster_url,
        blurb: s.blurb,
        trailer_url: s.trailer_url,
        director: s.director,
        cast_list: s.cast_list,
        cinemas: new Set(),
        screenings: [],
      });
    }
    const movie = movieMap.get(s.movie_id);
    movie.cinemas.add(s.cinema_id);
    movie.screenings.push(s);
  });

  // Sort movies based on current sort option
  let movies = [...movieMap.values()];
  const dir = sortAsc ? 1 : -1;
  if (currentSort === 'title') {
    movies.sort((a, b) => dir * a.title.localeCompare(b.title, 'es'));
  } else if (currentSort === 'screenings') {
    movies.sort((a, b) => dir * (a.screenings.length - b.screenings.length));
  } else if (currentSort === 'year') {
    movies.sort((a, b) => dir * ((a.year || 0) - (b.year || 0)));
  } else if (currentSort === 'cinemas') {
    movies.sort((a, b) => dir * (a.cinemas.size - b.cinemas.size));
  } else {
    // Default: soonest screening first
    movies.sort((a, b) => {
      const aNext = a.screenings[0].screen_date + (a.screenings[0].screen_time || '');
      const bNext = b.screenings[0].screen_date + (b.screenings[0].screen_time || '');
      return dir * aNext.localeCompare(bNext);
    });
  }

  gridEl.innerHTML = '';
  movies.forEach((movie) => {
    const card = document.createElement('div');
    card.className = 'movie-card';
    card.addEventListener('click', () => openModal(movie));

    const badgesHTML = [...movie.cinemas].map((cid) => {
      const name = cinemas.find((c) => c.id === cid)?.name || cid;
      const color = cinemaColor(cid);
      return `<span class="cinema-badge" style="background:${color}">${name}</span>`;
    }).join('');

    const nextScreening = movie.screenings[0];
    const dateStr = formatDateShort(nextScreening.screen_date);
    const timeStr = nextScreening.screen_time || '';

    card.innerHTML = `
      ${movie.poster_url
        ? `<img class="card-poster" src="${movie.poster_url}" alt="${escHTML(movie.title)}" loading="lazy" />`
        : `<div class="card-poster-placeholder">🎬</div>`
      }
      <div class="card-body">
        <div class="card-title">${escHTML(movie.title)}</div>
        ${movie.year ? `<div class="card-year">${movie.year}</div>` : ''}
        <div class="card-badges">${badgesHTML}</div>
        <div class="card-screenings-count">
          ${movie.screenings.length} función${movie.screenings.length > 1 ? 'es' : ''}
          &middot; Próxima: ${dateStr} ${timeStr}
        </div>
      </div>
    `;

    gridEl.appendChild(card);
  });
}

// ─── Upcoming Premieres ─────────────────────────────────────────────
async function loadUpcoming() {
  try {
    upcomingMovies = await fetchJSON(`${API}/upcoming`);
    renderUpcoming();
  } catch (err) {
    upcomingGridEl.innerHTML = `<div class="empty-state"><p>Error cargando próximos estrenos.</p></div>`;
  }
}

function renderUpcoming() {
  // Filter by active cinema filters
  let filtered = upcomingMovies;
  if (activeFilters.size === 0) {
    filtered = [];
  } else if (!allCinemasSelected()) {
    filtered = upcomingMovies.filter(m =>
      m.cinemas.some(cid => activeFilters.has(cid))
    );
  }

  // Filter by search
  const searchTerm = normalizeSearchText(searchEl.value);
  if (searchTerm) {
    filtered = filtered.filter(m =>
      normalizeSearchText(m.title).includes(searchTerm) ||
      normalizeSearchText(m.original_title).includes(searchTerm)
    );
  }

  // Sort
  const dir = sortAsc ? 1 : -1;
  if (currentSort === 'year') {
    filtered = [...filtered].sort((a, b) => dir * ((a.year || 0) - (b.year || 0)));
  } else if (currentSort === 'cinemas') {
    filtered = [...filtered].sort((a, b) => dir * ((a.cinemas?.length || 0) - (b.cinemas?.length || 0)));
  } else {
    filtered = [...filtered].sort((a, b) => dir * (a.title || '').localeCompare(b.title || '', 'es'));
  }

  if (filtered.length === 0) {
    upcomingGridEl.innerHTML = `
      <div class="empty-state">
        <p>🎬</p>
        <p>No hay próximos estrenos registrados.</p>
      </div>`;
    return;
  }

  upcomingGridEl.innerHTML = '';
  filtered.forEach((movie) => {
    const card = document.createElement('div');
    card.className = 'upcoming-card movie-card';
    card.addEventListener('click', () => openUpcomingModal(movie));

    const badgesHTML = (movie.cinemas || []).map((cid) => {
      const name = cinemas.find((c) => c.id === cid)?.name || cid;
      const color = cinemaColor(cid);
      return `<span class="cinema-badge" style="background:${color}">${name}</span>`;
    }).join('');

    card.innerHTML = `
      <span class="upcoming-badge">Próximamente</span>
      ${movie.poster_url
        ? `<img class="card-poster" src="${movie.poster_url}" alt="${escHTML(movie.title)}" loading="lazy" />`
        : `<div class="card-poster-placeholder">🎬</div>`
      }
      <div class="card-body">
        <div class="card-title">${escHTML(movie.title)}</div>
        ${movie.year ? `<div class="card-year">${movie.year}</div>` : ''}
        <div class="card-badges">${badgesHTML}</div>
      </div>
    `;

    upcomingGridEl.appendChild(card);
  });
}

function openUpcomingModal(movie) {
  document.getElementById('modalTitle').textContent = movie.title;
  document.getElementById('modalOriginalTitle').textContent =
    movie.original_title && movie.original_title !== movie.title ? movie.original_title : '';
  document.getElementById('modalYear').textContent = movie.year ? `${movie.year}` : '';
  setModalLetterboxdRating(movie.letterboxd_rating, movie.tmdb_id);

  const creditsEl = document.getElementById('modalCredits');
  const creditsParts = [];
  if (movie.director) creditsParts.push(`<span class="credit-label">Dir.</span> ${escHTML(movie.director)}`);
  if (movie.cast_list) creditsParts.push(`<span class="credit-label">Con</span> ${escHTML(movie.cast_list)}`);
  creditsEl.innerHTML = creditsParts.join('<span class="credit-sep">&middot;</span>');
  creditsEl.style.display = creditsParts.length ? 'block' : 'none';

  document.getElementById('modalBlurb').textContent = movie.blurb || 'Sin sinopsis disponible.';

  const trailerContainer = document.getElementById('modalTrailer');
  if (movie.trailer_url) {
    trailerContainer.innerHTML = `
      <a class="trailer-btn" href="${escHTML(movie.trailer_url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">
        ${playIcon()} Ver Trailer
      </a>`;
    trailerContainer.style.display = 'block';
  } else {
    trailerContainer.innerHTML = '';
    trailerContainer.style.display = 'none';
  }

  const posterEl = document.getElementById('modalPoster');
  if (movie.poster_url) {
    posterEl.src = movie.poster_url;
    posterEl.alt = movie.title;
    posterEl.style.display = 'block';
  } else {
    posterEl.style.display = 'none';
  }

  // No screenings — show "coming soon" message
  const container = document.getElementById('modalScreenings');
  const badgesHTML = (movie.cinemas || []).map((cid) => {
    const cin = cinemas.find((c) => c.id === cid);
    const name = cin?.name || cid;
    const color = cinemaColor(cid);
    const url = movie.cinema_links?.[cid] || cin?.url;
    if (url) {
      return `<a class="cinema-badge cinema-badge-link" style="background:${color}" href="${escHTML(url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${name}</a>`;
    }
    return `<span class="cinema-badge" style="background:${color}">${name}</span>`;
  }).join(' ');
  container.innerHTML = `
    <div class="upcoming-notice">
      <p>Aún no hay funciones programadas.</p>
      <div class="upcoming-announced-by">
        <span class="upcoming-announced-label">Anunciada por:</span>
        <div class="upcoming-announced-badges">${badgesHTML}</div>
      </div>
    </div>
  `;

  modalOverlay.classList.add('visible');
  document.getElementById('movieModal').scrollTop = 0;
  document.body.style.overflow = 'hidden';
}

// ─── Modal ──────────────────────────────────────────────────────────
function openModal(movie, opts = {}) {
  document.getElementById('modalTitle').textContent = movie.title;
  document.getElementById('modalOriginalTitle').textContent =
    movie.original_title && movie.original_title !== movie.title ? movie.original_title : '';
  document.getElementById('modalYear').textContent = movie.year ? `${movie.year}` : '';
  setModalLetterboxdRating(movie.letterboxd_rating, movie.tmdb_id);

  // Director & Cast
  const creditsEl = document.getElementById('modalCredits');
  const creditsParts = [];
  if (movie.director) creditsParts.push(`<span class="credit-label">Dir.</span> ${escHTML(movie.director)}`);
  if (movie.cast_list) creditsParts.push(`<span class="credit-label">Con</span> ${escHTML(movie.cast_list)}`);
  creditsEl.innerHTML = creditsParts.join('<span class="credit-sep">&middot;</span>');
  creditsEl.style.display = creditsParts.length ? 'block' : 'none';

  document.getElementById('modalBlurb').textContent = movie.blurb || 'Sin sinopsis disponible.';

  // Trailer button
  const trailerContainer = document.getElementById('modalTrailer');
  if (movie.trailer_url) {
    trailerContainer.innerHTML = `
      <a class="trailer-btn" href="${escHTML(movie.trailer_url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">
        ${playIcon()} Ver Trailer
      </a>`;
    trailerContainer.style.display = 'block';
  } else {
    trailerContainer.innerHTML = '';
    trailerContainer.style.display = 'none';
  }

  const posterEl = document.getElementById('modalPoster');
  if (movie.poster_url) {
    posterEl.src = movie.poster_url;
    posterEl.alt = movie.title;
    posterEl.style.display = 'block';
  } else {
    posterEl.style.display = 'none';
  }

  // Build per-cinema link map from ticket_url
  const cinemaLinks = {};
  (movie.screenings || []).forEach(s => {
    if (s.ticket_url && s.cinema_id && !cinemaLinks[s.cinema_id]) {
      cinemaLinks[s.cinema_id] = s.ticket_url;
    }
  });

  // Render cinema links section
  const cinemaLinksHTML = [...(movie.cinemas || [])].map(cid => {
    const name = cinemas.find(c => c.id === cid)?.name || cid;
    const color = cinemaColor(cid);
    const url = cinemaLinks[cid];
    if (url) {
      return `<a class="cinema-badge cinema-badge-link" style="background:${color}" href="${escHTML(url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${name}</a>`;
    }
    return `<span class="cinema-badge" style="background:${color}">${name}</span>`;
  }).join(' ');

  // Render screenings list
  const container = document.getElementById('modalScreenings');
  container.innerHTML = '';

  // Insert cinema links row before screenings
  if (cinemaLinksHTML) {
    const linksRow = document.createElement('div');
    linksRow.className = 'modal-cinema-links';
    linksRow.innerHTML = cinemaLinksHTML;
    container.appendChild(linksRow);
  }

  const sortedScreenings = [...(movie.screenings || [])].sort((a, b) => {
    const aKey = `${a.screen_date || ''} ${a.screen_time || ''}`;
    const bKey = `${b.screen_date || ''} ${b.screen_time || ''}`;
    return aKey.localeCompare(bKey);
  });

  const dayOptions = [...new Set(sortedScreenings.map(s => s.screen_date).filter(Boolean))];
  const initialDay = opts.day && dayOptions.includes(opts.day) ? opts.day : 'all';
  const filtersState = { day: initialDay, version: 'all', venue: 'all' };

  const filtersWrap = document.createElement('div');
  filtersWrap.className = 'modal-screening-filters';
  filtersWrap.innerHTML = `
    <div class="modal-filter-field">
      <label for="modalDayFilter">Día</label>
      <select id="modalDayFilter"></select>
    </div>
    <div class="modal-filter-field">
      <label for="modalVersionFilter">Versión</label>
      <select id="modalVersionFilter"></select>
    </div>
    <div class="modal-filter-field">
      <label for="modalVenueFilter">Ubicación</label>
      <select id="modalVenueFilter"></select>
    </div>
  `;
  container.appendChild(filtersWrap);

  const rowsWrap = document.createElement('div');
  rowsWrap.className = 'modal-screening-rows';
  container.appendChild(rowsWrap);

  const daySelect = filtersWrap.querySelector('#modalDayFilter');
  const versionSelect = filtersWrap.querySelector('#modalVersionFilter');
  const venueSelect = filtersWrap.querySelector('#modalVenueFilter');

  function getScreeningVersion(screening) {
    const tags = Array.isArray(screening.tags) ? screening.tags.map(normalizeSearchText) : [];
    if (tags.some(t => t.includes('doblada') || t.includes('dobl'))) return 'doblada';
    if (tags.some(t => t.includes('subtitulada') || t.includes('subtitul'))) return 'subtitulada';

    const raw = normalizeSearchText(`${screening.language || ''} ${screening.subtitles || ''}`);
    if (raw.includes('doblada') || raw.includes('dobl')) return 'doblada';
    if (raw.includes('subtitulada') || raw.includes('subtitul') || raw.includes(' sub')) return 'subtitulada';
    if (screening.subtitles && String(screening.subtitles).trim()) return 'subtitulada';
    return 'unknown';
  }

  daySelect.innerHTML = `<option value="all">Todos los días</option>${dayOptions.map(d => `<option value="${d}">${formatDateShort(d)}</option>`).join('')}`;
  versionSelect.innerHTML = `
    <option value="all">Todas</option>
    <option value="doblada">Doblada</option>
    <option value="subtitulada">Subtitulada</option>
  `;

  function updateVenueOptions() {
    const filteredByVersion = sortedScreenings.filter(s => {
      if (filtersState.version === 'all') return true;
      return getScreeningVersion(s) === filtersState.version;
    });
    const venueOptions = [...new Set(filteredByVersion.map(s => s.venue || '').filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'es'));

    venueSelect.innerHTML = `<option value="all">Todas las ubicaciones</option>${venueOptions.map(v => `<option value="${escHTML(v)}">${escHTML(v)}</option>`).join('')}`;

    if (filtersState.venue !== 'all' && !venueOptions.includes(filtersState.venue)) {
      filtersState.venue = 'all';
    }
    venueSelect.value = filtersState.venue;
  }

  daySelect.value = filtersState.day;
  updateVenueOptions();

  function renderFilteredRows() {
    const filtered = sortedScreenings.filter(s => {
      const byDay = filtersState.day === 'all' || s.screen_date === filtersState.day;
      const byVersion = filtersState.version === 'all' || getScreeningVersion(s) === filtersState.version;
      const byVenue = filtersState.venue === 'all' || (s.venue || '') === filtersState.venue;
      return byDay && byVersion && byVenue;
    });

    rowsWrap.innerHTML = '';
    if (filtered.length === 0) {
      rowsWrap.innerHTML = `<div class="modal-screenings-empty">No hay funciones para esos filtros.</div>`;
      return;
    }

    filtered.forEach((s) => {
      const cinemaName = cinemas.find((c) => c.id === s.cinema_id)?.name || s.cinema_id;
      const color = cinemaColor(s.cinema_id);

      const row = document.createElement('div');
      row.className = 'screening-row';

      const metaParts = (s.tags || []).map(tag => `<span>${escHTML(tag)}</span>`);

      const venueName = s.venue || cinemaName;
      const venueAddress = s.venue_address || null;
      const venueHTML = venueAddress
        ? `<a class="screening-venue venue-link" href="https://www.google.com/maps/search/${encodeURIComponent(venueName + ', ' + venueAddress)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="${escHTML(venueAddress)}">${escHTML(venueName)}</a>`
        : `<span class="screening-venue">${escHTML(venueName)}</span>`;

      row.innerHTML = `
        <span class="screening-cinema-dot" style="background:${color}" title="${cinemaName}"></span>
        <span class="screening-datetime">${formatDateShort(s.screen_date)} ${s.screen_time || ''}</span>
        ${venueHTML}
        <div class="screening-meta">${metaParts.join('')}</div>
        <div class="screening-actions">
          <a class="cal-btn" href="/api/calendar/google/${s.screening_id}" target="_blank" rel="noopener"
             title="Agregar a Google Calendar" onclick="event.stopPropagation()">
            ${googleIcon()} Google
          </a>
          <a class="cal-btn" href="/api/calendar/ics/${s.screening_id}" download
             title="Descargar .ics (Apple Calendar, Outlook…)" onclick="event.stopPropagation()">
            ${calIcon()} .ics
          </a>
        </div>
      `;

      rowsWrap.appendChild(row);
    });
  }

  daySelect.addEventListener('change', () => {
    filtersState.day = daySelect.value;
    renderFilteredRows();
  });
  versionSelect.addEventListener('change', () => {
    filtersState.version = versionSelect.value;
    updateVenueOptions();
    renderFilteredRows();
  });
  venueSelect.addEventListener('change', () => {
    filtersState.venue = venueSelect.value;
    renderFilteredRows();
  });

  renderFilteredRows();

  modalOverlay.classList.add('visible');
  document.getElementById('movieModal').scrollTop = 0;
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  modalOverlay.classList.remove('visible');
  document.body.style.overflow = '';
}

// ─── Deep-link: open modal for a movie by ID ───────────────────────
async function openMovieById(movieId) {
  try {
    // Try from current screenings first
    const fromScreenings = allScreenings.filter(s => s.movie_id === movieId);
    if (fromScreenings.length > 0) {
      const s = fromScreenings[0];
      const movieObj = {
        title: s.title,
        original_title: s.original_title,
        year: s.year,
        tmdb_id: s.tmdb_id,
        letterboxd_rating: s.letterboxd_rating,
        poster_url: s.poster_url,
        blurb: s.blurb,
        trailer_url: s.trailer_url,
        director: s.director,
        cast_list: s.cast_list,
        cinemas: new Set(fromScreenings.map(x => x.cinema_id)),
        screenings: fromScreenings,
      };
      openModal(movieObj);
      return;
    }

    // Fallback: fetch all screenings without date filter to find this movie
    const all = await fetchJSON(`${API}/screenings?search=`);
    const movieScreenings = all.filter(s => s.movie_id === movieId);
    if (movieScreenings.length > 0) {
      const s = movieScreenings[0];
      openModal({
        title: s.title,
        original_title: s.original_title,
        year: s.year,
        tmdb_id: s.tmdb_id,
        letterboxd_rating: s.letterboxd_rating,
        poster_url: s.poster_url,
        blurb: s.blurb,
        trailer_url: s.trailer_url,
        director: s.director,
        cast_list: s.cast_list,
        cinemas: new Set(movieScreenings.map(x => x.cinema_id)),
        screenings: movieScreenings,
      });
      return;
    }

    // Try upcoming
    const upcoming = await fetchJSON(`${API}/upcoming`);
    const upMovie = upcoming.find(m => m.id === movieId);
    if (upMovie) {
      openUpcomingModal(upMovie);
      return;
    }
  } catch (err) {
    console.error('Failed to open movie by ID:', err);
  }
}

// ─── Helpers ────────────────────────────────────────────────────────
function todayISO() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}

function oneYearFromTodayISO() {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}

function formatDateShort(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const day = DAY_NAMES[dt.getDay()];
  return `${day.substring(0, 3)} ${d}/${m}`;
}

function escHTML(str) {
  if (!str) return '';
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function normalizeSearchText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function setModalLetterboxdRating(rawRating, tmdbId) {
  const el = document.getElementById('modalLetterboxdRating');
  const value = Number(rawRating);
  if (!Number.isFinite(value) || value <= 0) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }

  const rating = Math.min(5, Math.max(0, value));
  const rounded = Math.round(rating);
  const stars = `${'★'.repeat(rounded)}${'☆'.repeat(Math.max(0, 5 - rounded))}`;
  const link = tmdbId ? `<a class="letterboxd-link" href="https://letterboxd.com/tmdb/${encodeURIComponent(String(tmdbId))}/" target="_blank" rel="noopener" onclick="event.stopPropagation()">Letterboxd</a>` : '';

  el.innerHTML = `
    <span class="letterboxd-stars">${stars}</span>
    <span class="letterboxd-value">${rating.toFixed(1)}/5</span>
    ${link}
  `;
  el.style.display = 'inline-flex';
}

// Mini SVG icons
function googleIcon() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`;
}

function calIcon() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
}

function playIcon() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>`;
}

// ─── Calendar helpers ───────────────────────────────────────────────
function getToday() {
  const dt = new Date();
  dt.setHours(0, 0, 0, 0);
  return dt;
}

function addDays(d, n) {
  const dt = new Date(d);
  dt.setDate(dt.getDate() + n);
  return dt;
}

function isoDate(d) {
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}

function formatDayHeader(d) {
  const name = DAY_NAMES[d.getDay()];
  return `${name} ${d.getDate()} de ${MONTH_NAMES[d.getMonth()]}`;
}

function isToday(d) {
  const t = new Date();
  return d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
}

// ─── Calendar View ──────────────────────────────────────────────────
async function loadCalendar() {
  const from = isoDate(calendarWeekStart);
  const to = isoDate(addDays(calendarWeekStart, 6));

  // Build params
  const params = new URLSearchParams();
  if (activeFilters.size === 0) params.set('cinema', '__none__');
  else if (!allCinemasSelected()) params.set('cinema', [...activeFilters].join(','));
  params.set('from', from);
  params.set('to', to);
  if (searchEl.value.trim()) params.set('search', searchEl.value.trim());

  try {
    const [screenings, maxDate] = await Promise.all([
      fetchJSON(`${API}/screenings?${params}`),
      fetchCalendarMaxDate(),
    ]);
    calendarMaxDate = maxDate;
    renderCalendarNav();
    renderCalendar(screenings);
  } catch (err) {
    calendarMaxDate = null;
    renderCalendarNav();
    calendarDaysEl.innerHTML = `<div class="empty-state"><p>Error cargando calendario.</p></div>`;
  }
}

async function fetchCalendarMaxDate() {
  const params = new URLSearchParams();
  if (activeFilters.size === 0) params.set('cinema', '__none__');
  else if (!allCinemasSelected()) params.set('cinema', [...activeFilters].join(','));
  params.set('from', todayISO());
  if (searchEl.value.trim()) params.set('search', searchEl.value.trim());

  const rows = await fetchJSON(`${API}/screenings?${params}`);
  if (!rows.length) return null;
  return rows[rows.length - 1]?.screen_date || null;
}

function renderCalendarNav() {
  const from = calendarWeekStart;
  const to = addDays(from, 6);
  const label = `${from.getDate()} ${MONTH_NAMES[from.getMonth()].substring(0, 3)} — ${to.getDate()} ${MONTH_NAMES[to.getMonth()].substring(0, 3)} ${to.getFullYear()}`;

  const minStart = getToday();
  const canGoPrev = from.getTime() > minStart.getTime();
  const maxDateObj = calendarMaxDate ? new Date(`${calendarMaxDate}T00:00:00`) : null;
  const canGoNext = !!maxDateObj && to.getTime() < maxDateObj.getTime();

  calendarNavEl.innerHTML = `
    <button class="cal-nav-btn" id="calPrev" title="Semana anterior" ${canGoPrev ? '' : 'disabled'}>◀</button>
    <span class="cal-nav-label">${label}</span>
    <button class="cal-nav-btn" id="calNext" title="Semana siguiente" ${canGoNext ? '' : 'disabled'}>▶</button>
    <button class="cal-nav-btn cal-nav-today" id="calToday">Hoy</button>
  `;

  if (canGoPrev) {
    document.getElementById('calPrev').addEventListener('click', () => {
      calendarWeekStart = addDays(calendarWeekStart, -7);
      loadCalendar();
    });
  }
  if (canGoNext) {
    document.getElementById('calNext').addEventListener('click', () => {
      calendarWeekStart = addDays(calendarWeekStart, 7);
      loadCalendar();
    });
  }
  document.getElementById('calToday').addEventListener('click', () => {
    calendarWeekStart = getToday();
    loadCalendar();
  });
}

function renderCalendar(screenings) {
  const now = new Date();
  const today = todayISO();
  const visibleScreenings = screenings.filter((s) => {
    if (!s?.screen_date || s.screen_date !== today || !s.screen_time) return true;
    const startsAt = new Date(`${s.screen_date}T${s.screen_time}:00`);
    if (Number.isNaN(startsAt.getTime())) return true;
    // Keep upcoming screenings and only those started in the last 10 minutes.
    return (now.getTime() - startsAt.getTime()) <= 10 * 60 * 1000;
  });

  // Group by date → movie
  const dayMap = new Map();
  for (let i = 0; i < 7; i++) {
    const d = isoDate(addDays(calendarWeekStart, i));
    dayMap.set(d, new Map());
  }

  visibleScreenings.forEach(s => {
    if (!dayMap.has(s.screen_date)) return;
    const moviesInDay = dayMap.get(s.screen_date);
    if (!moviesInDay.has(s.movie_id)) {
      moviesInDay.set(s.movie_id, {
        movie_id: s.movie_id,
        title: s.title,
        original_title: s.original_title,
        year: s.year,
        poster_url: s.poster_url,
        blurb: s.blurb,
        trailer_url: s.trailer_url,
        director: s.director,
        cast_list: s.cast_list,
        cinemas: new Set(),
        screenings: [],
      });
    }
    const movie = moviesInDay.get(s.movie_id);
    movie.cinemas.add(s.cinema_id);
    movie.screenings.push(s);
  });

  calendarDaysEl.innerHTML = '';

  for (const [dateStr, moviesMap] of dayMap) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    const today = isToday(dateObj);

    const daySection = document.createElement('div');
    daySection.className = `cal-day-section${today ? ' cal-today' : ''}`;

    const headerEl = document.createElement('div');
    headerEl.className = 'cal-day-header';
    const isCollapsed = collapsedCalendarDays.has(dateStr);
    if (isCollapsed) daySection.classList.add('cal-day-collapsed');

    headerEl.innerHTML = `
      <div class="cal-day-header-main">
        <h3>${formatDayHeader(dateObj)}</h3>
        ${today ? '<span class="cal-today-badge">Hoy</span>' : ''}
      </div>
      <button class="cal-day-toggle" type="button" aria-label="Minimizar día" aria-expanded="${!isCollapsed}" title="Minimizar/expandir día">
        <svg class="cal-day-toggle-arrow" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          <path d="M4 2.4L9 6L4 9.6Z"></path>
        </svg>
      </button>
    `;
    daySection.appendChild(headerEl);

    const contentEl = document.createElement('div');
    contentEl.className = 'cal-day-content';
    contentEl.hidden = isCollapsed;

    const toggleBtn = headerEl.querySelector('.cal-day-toggle');
    toggleBtn.addEventListener('click', () => {
      const willCollapse = !contentEl.hidden;
      contentEl.hidden = willCollapse;
      daySection.classList.toggle('cal-day-collapsed', willCollapse);
      toggleBtn.setAttribute('aria-expanded', String(!willCollapse));
      toggleBtn.setAttribute('aria-label', willCollapse ? 'Expandir día' : 'Minimizar día');
      if (willCollapse) collapsedCalendarDays.add(dateStr);
      else collapsedCalendarDays.delete(dateStr);
    });

    const movies = [...moviesMap.values()].sort((a, b) => {
      const aTime = a.screenings[0]?.screen_time || '';
      const bTime = b.screenings[0]?.screen_time || '';
      return aTime.localeCompare(bTime);
    });

    if (movies.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'cal-no-screenings';
      emptyEl.textContent = 'Sin funciones';
      contentEl.appendChild(emptyEl);
    } else {
      movies.forEach(movie => {
        const movieEl = document.createElement('div');
        movieEl.className = 'cal-movie-row';
        movieEl.addEventListener('click', () => openCalendarModal(movie, dateStr));

        const badgesHTML = [...movie.cinemas].map(cid => {
          const name = cinemas.find(c => c.id === cid)?.name || cid;
          const color = cinemaColor(cid);
          return `<span class="cinema-badge" style="background:${color}">${name}</span>`;
        }).join('');

        const grouped = new Map();
        [...movie.screenings]
          .sort((a, b) => `${a.screen_time || ''}`.localeCompare(`${b.screen_time || ''}`))
          .forEach((s) => {
            const time = s.screen_time || '??:??';
            const key = `${s.cinema_id}|${time}`;
            if (!grouped.has(key)) {
              grouped.set(key, {
                cinema_id: s.cinema_id,
                time,
                venues: new Set(),
              });
            }
            const group = grouped.get(key);
            if (s.venue) group.venues.add(s.venue);
          });

        const chips = [...grouped.values()].map((g) => {
          const color = cinemaColor(g.cinema_id);
          const cinemaName = cinemas.find(c => c.id === g.cinema_id)?.name || g.cinema_id;
          const venues = [...g.venues];
          const tooltip = venues.length
            ? `${cinemaName}: ${venues.join(' · ')}`
            : `${cinemaName}`;
          return `<span class="cal-time-chip" style="border-color:${color}" title="${escHTML(tooltip)}"><span class="cal-time-dot" style="background:${color}"></span>${g.time}</span>`;
        });

        const maxVisibleChips = 8;
        const hiddenCount = Math.max(0, chips.length - maxVisibleChips);
        const timesHTML = chips.slice(0, maxVisibleChips).join('') + (hiddenCount
          ? `<span class="cal-time-more" title="Abrí la película para ver todas las funciones">+${hiddenCount} más</span>`
          : '');

        movieEl.innerHTML = `
          ${movie.poster_url
            ? `<img class="cal-movie-poster" src="${movie.poster_url}" alt="${escHTML(movie.title)}" loading="lazy" />`
            : `<div class="cal-movie-poster-ph">🎬</div>`
          }
          <div class="cal-movie-info">
            <div class="cal-movie-title">${escHTML(movie.title)}</div>
            ${movie.director ? `<div class="cal-movie-director">Dir. ${escHTML(movie.director)}</div>` : ''}
            <div class="cal-movie-badges">${badgesHTML}</div>
            <div class="cal-movie-times">${timesHTML}</div>
          </div>
        `;

        contentEl.appendChild(movieEl);
      });
    }

    daySection.appendChild(contentEl);

    calendarDaysEl.appendChild(daySection);
  }
}

function openCalendarModal(movie, dateStr) {
  // Reuse the existing openModal but with the movie's screenings
  // filtered to show only the selected date first, then all
  const allMoiveScreenings = movie.screenings;
  openModal({
    ...movie,
    cinemas: movie.cinemas,
    screenings: allMoiveScreenings,
  }, { day: dateStr });
}
