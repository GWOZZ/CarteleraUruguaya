const LANGUAGE_NAMES_ES = {
  en: 'Ingles',
  es: 'Espanol',
  ja: 'Japones',
  ko: 'Coreano',
  fr: 'Frances',
  it: 'Italiano',
  de: 'Aleman',
  pt: 'Portugues',
  ru: 'Ruso',
  zh: 'Chino',
  cn: 'Chino',
  yue: 'Cantones',
  hi: 'Hindi',
  ar: 'Arabe',
  tr: 'Turco',
  pl: 'Polaco',
  sv: 'Sueco',
  da: 'Danes',
  no: 'Noruego',
  fi: 'Finlandes',
  nl: 'Neerlandes',
  cs: 'Checo',
  hu: 'Hungaro',
  uk: 'Ucraniano',
  th: 'Tailandes',
  vi: 'Vietnamita',
  el: 'Griego',
  he: 'Hebreo',
  fa: 'Persa',
  ro: 'Rumano',
  bg: 'Bulgaro',
  hr: 'Croata',
  sr: 'Serbio',
  sk: 'Eslovaco',
  sl: 'Esloveno',
  et: 'Estonio',
  lv: 'Leton',
  lt: 'Lituano',
  is: 'Islandes',
  id: 'Indonesio',
  ms: 'Malayo',
  tl: 'Tagalo',
};

function norm(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function hasAny(text, tokens) {
  return tokens.some(t => text.includes(t));
}

function originalLanguageName(code) {
  if (!code) return null;
  const key = String(code).toLowerCase();
  return LANGUAGE_NAMES_ES[key] || key.toUpperCase();
}

/**
 * Normalize heterogeneous cinema flags into a consistent tag set.
 * Output tags:
 * - Original language name + "Subtitulada" when subtitled
 * - "Doblada" when dubbed
 * - "3D" / "4D" / "VIP" when applicable
 */
function buildScreeningTags(row) {
  const raw = `${row.language || ''} ${row.subtitles || ''} ${row.format || ''}`;
  const t = norm(raw);
  const originalLang = String(row.original_language || '').toLowerCase();

  let isSub = hasAny(t, ['sub', 'subtitul', 'subtit']);
  let isDub = hasAny(t, ['dobl', 'doblada', 'doblaje', 'castellano dobl']);

  // Explicit subtitle field from scrapers should mark as subtitled.
  if (!isSub && row.subtitles && String(row.subtitles).trim()) {
    isSub = true;
  }

  // Common patterns from Life/Movie: "Esp", "Espanol", "Sub"
  if (!isSub && !isDub && hasAny(t, [' esp', 'espanol', 'castellano'])) {
    if (originalLang && originalLang !== 'es') {
      isDub = true;
    }
  }

  // Cinemateca / Cine Universitario are generally VO + subtitles for non-Spanish titles
  if (!isSub && !isDub && (row.cinema_id === 'cinemateca' || row.cinema_id === 'cineuniversitario')) {
    if (originalLang && originalLang !== 'es') isSub = true;
  }

  const is4D = hasAny(t, ['4d', '4dx']);
  const is3D = !is4D && hasAny(t, ['3d']);
  const isVip = hasAny(t, ['vip']);

  const tags = [];
  if (isSub) {
    const name = originalLanguageName(originalLang);
    if (name) tags.push(name);
    tags.push('Subtitulada');
  } else if (isDub) {
    tags.push('Doblada');
  }

  if (is4D) tags.push('4D');
  else if (is3D) tags.push('3D');

  if (isVip) tags.push('VIP');

  return [...new Set(tags)];
}

module.exports = { buildScreeningTags, originalLanguageName };
