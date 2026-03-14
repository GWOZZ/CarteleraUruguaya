const CinematecaScraper = require('./cinemateca');
const CineUniversitarioScraper = require('./cineuniversitario');
const GrupoCineScraper = require('./grupocine');
const LifeScraper = require('./life');
const MovieScraper = require('./movie');

const scrapers = {
  movie: new MovieScraper(),
  life: new LifeScraper(),
  cinemateca: new CinematecaScraper(),
  grupocine: new GrupoCineScraper(),
  cineuniversitario: new CineUniversitarioScraper(),
};

module.exports = scrapers;
