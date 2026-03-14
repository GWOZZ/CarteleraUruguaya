/**
 * Shared HTTP client for scraping cinema websites.
 * Provides fetch + cheerio parsing utilities.
 */
const https = require('https');
const http = require('http');

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'Accept-Language': 'es-UY,es;q=0.9,en;q=0.5',
};

/**
 * Fetch a URL and return the response body as a string.
 * Follows redirects up to 5 hops.
 */
function fetchUrl(url, options = {}) {
  const { headers = {}, maxRedirects = 5, timeout = 30000 } = options;

  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, {
      headers: { ...DEFAULT_HEADERS, ...headers },
      timeout,
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (maxRedirects <= 0) return reject(new Error('Too many redirects'));
        const next = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, url).href;
        return fetchUrl(next, { ...options, maxRedirects: maxRedirects - 1 })
          .then(resolve).catch(reject);
      }

      if (res.statusCode !== 200) {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => reject(new Error(`HTTP ${res.statusCode}: ${body.substring(0, 200)}`)));
        return;
      }

      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });

    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
  });
}

/**
 * Fetch a URL and return parsed JSON.
 */
async function fetchJson(url, options = {}) {
  const body = await fetchUrl(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...options.headers,
    },
  });
  return JSON.parse(body);
}

/**
 * Fetch HTML and return a cheerio-loaded document.
 */
async function fetchHtml(url, options = {}) {
  const cheerio = require('cheerio');
  const body = await fetchUrl(url, options);
  return cheerio.load(body);
}

/**
 * Format a JS timestamp (ms) to ISO date string YYYY-MM-DD.
 */
function tsToDate(ms) {
  const d = new Date(ms);
  return d.toISOString().slice(0, 10);
}

/**
 * Format a JS timestamp (ms) to HH:MM string.
 */
function tsToTime(ms) {
  const d = new Date(ms);
  // Adjust to Uruguay timezone (UTC-3)
  const uy = new Date(d.getTime() - 3 * 60 * 60 * 1000);
  return uy.toISOString().slice(11, 16);
}

/**
 * Convert a JS Date or timestamp to Uruguay-local date YYYY-MM-DD.
 */
function toUruguayDate(dateOrMs) {
  const d = typeof dateOrMs === 'number' ? new Date(dateOrMs) : dateOrMs;
  return d.toLocaleDateString('sv-SE', { timeZone: 'America/Montevideo' });
}

/**
 * Convert a JS Date or timestamp to Uruguay-local time HH:MM.
 */
function toUruguayTime(dateOrMs) {
  const d = typeof dateOrMs === 'number' ? new Date(dateOrMs) : dateOrMs;
  return d.toLocaleTimeString('en-GB', { timeZone: 'America/Montevideo', hour: '2-digit', minute: '2-digit' });
}

/**
 * Sleep for ms milliseconds.
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
  fetchUrl,
  fetchJson,
  fetchHtml,
  tsToDate,
  tsToTime,
  toUruguayDate,
  toUruguayTime,
  sleep,
};
