const path = require('path');
const fs = require('fs');

// Ensure data directory exists
const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'cinema.db');

module.exports = {
  PORT: process.env.PORT || 2026,
  DB_PATH,
  DATA_DIR,
  TMDB_API_KEY: process.env.TMDB_API_KEY || '',
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'cinema2cal',
  SCRAPE_INTERVAL_HOURS: parseInt(process.env.SCRAPE_INTERVAL_HOURS || '8', 10),

  // Venue addresses (keyed by venue name as stored in DB)
  VENUE_ADDRESSES: {
    'Cinemateca':           'Bartolomé Mitre 1236, 11000 Montevideo',
    'Sala Chaplin':         'Canelones 1280, 11100 Montevideo',
    'Sala Lumière':         'Canelones 1280, 11100 Montevideo',
    'Movie Montevideo':     'Montevideo Shopping, Av. Luis Alberto de Herrera 1290, 11300 Montevideo',
    'Movie Punta Carretas':  'Punta Carretas Shopping, F. García Cortinas 2484, 11300 Montevideo',
    'Movie Portones':       'Portones Shopping, Av. Italia 5775, 11500 Montevideo',
    'Movie Nuevocentro':    'Nuevocentro Shopping, Av. Luis Alberto de Herrera 3969, 11600 Montevideo',
    'Life Cultural Alfabeta': 'Miguel Barreiro 3231, 11300 Montevideo',
    'Life Tres Cruces':     'Tres Cruces, Bv. Gral. Artigas 1825, 11800 Montevideo',
    'Life Punta del Este':  'Pascual Gattas, 20100 Punta del Este',
    'Life Costa Urbana':    'Costa Urbana Shopping, Av. Giannattasio Km 21, 15000 Ciudad de la Costa',
    'Life 21':              '21 de Setiembre 2838, 11300 Montevideo',
    'GrupoCine Torre de los Profesionales': 'Colonia 1297, 11100 Montevideo',
    'GrupoCine Punta Carretas Shopping':    'Punta Carretas Shopping, José Ellauri 350, Solano García Esq, 11300 Montevideo',
    'GrupoCine Ejido':                      'Ejido 1377, 11100 Montevideo',
    'GrupoCine Las Piedras Shopping':       'Blvr. del Bicentenario 318, Local 112, 12400 Las Piedras',
    'GrupoCine Punta del Este':             'Calle 27, Los Muergos esquina, 20000 Punta del Este',
    'GrupoCine Siñeriz Rivera':             'Av. Sepé 51, 40000 Rivera',
  },

  // Cinema franchise definitions
  CINEMAS: {
    cinemateca: {
      id: 'cinemateca',
      name: 'Cinemateca',
      color: '#009691',
      url: 'https://www.cinemateca.org.uy',
    },
    cineuniversitario: {
      id: 'cineuniversitario',
      name: 'Cine Universitario',
      color: '#4141d8',
      url: 'https://www.cineuniversitario.com.uy',
    },
    life: {
      id: 'life',
      name: 'Life',
      color: '#f2a70e',
      url: 'https://www.lifecinemas.com.uy',
    },
    movie: {
      id: 'movie',
      name: 'Movie',
      color: '#ff006c',
      url: 'https://www.movie.com.uy',
    },
    grupocine: {
      id: 'grupocine',
      name: 'GrupoCine',
      color: '#d9042b',
      url: 'https://grupocine.com.uy',
    },
  },
};
