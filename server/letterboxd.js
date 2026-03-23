/**
 * Letterboxd rating scraping via TMDB shortcut URL.
 * Source URL format: https://letterboxd.com/tmdb/{tmdb_id}
 */
const https = require('https');

function httpsGetText(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CarteleraUruguayaBot/1.0)',
        'Accept': 'text/html,application/xhtml+xml',
      },
    }, (res) => {
      const status = Number(res.statusCode || 0);

      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        if (redirects >= 5) {
          resolve(null);
          return;
        }
        const next = new URL(res.headers.location, url).toString();
        res.resume();
        resolve(httpsGetText(next, redirects + 1));
        return;
      }

      if (status < 200 || status >= 300) {
        res.resume();
        resolve(null);
        return;
      }

      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => resolve(data));
    });

    req.setTimeout(12000, () => {
      req.destroy(new Error('Letterboxd request timeout'));
    });
    req.on('error', reject);
  });
}

function extractRatingFromHtml(html) {
  if (!html) return null;

  // Most reliable pattern on film pages:
  // <a class="... display-rating ..." data-original-title="Weighted average of 4.23 based on ...">4.2</a>
  const displayRatingTag = html.match(/<a[^>]*class="[^"]*display-rating[^"]*"[^>]*>/i);
  if (displayRatingTag) {
    const tag = displayRatingTag[0];
    const weightedFromTitle = tag.match(/data-original-title="[^"]*?Weighted average of\s+([0-9]+(?:\.[0-9]+)?)/i);
    if (weightedFromTitle) {
      const value = Number.parseFloat(weightedFromTitle[1]);
      if (Number.isFinite(value) && value >= 0 && value <= 5) {
        return Math.round(value * 100) / 100;
      }
    }

    const hrefMatch = tag.match(/href="([^"]*\/ratings\/?[^"]*)"/i);
    if (hrefMatch) {
      const href = hrefMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const textMatch = html.match(new RegExp(`<a[^>]*href=\"${href}\"[^>]*>\\s*([0-9]+(?:\\.[0-9]+)?)\\s*<\\/a>`, 'i'));
      if (textMatch) {
        const value = Number.parseFloat(textMatch[1]);
        if (Number.isFinite(value) && value >= 0 && value <= 5) {
          return Math.round(value * 100) / 100;
        }
      }
    }
  }

  const patterns = [
    /"ratingValue"\s*:\s*"?([0-9]+(?:\.[0-9]+)?)"?/i,
    /"averageRating"\s*:\s*"?([0-9]+(?:\.[0-9]+)?)"?/i,
    /Weighted average of\s+([0-9]+(?:\.[0-9]+)?)\s+based on\s+[0-9,]+\s+ratings/i,
    /data-average-rating\s*=\s*"([0-9]+(?:\.[0-9]+)?)"/i,
    /class="average-rating"[^>]*>\s*([0-9]+(?:\.[0-9]+)?)\s*</i,
    /class="[^"]*display-rating[^"]*"[^>]*>\s*([0-9]+(?:\.[0-9]+)?)\s*</i,
  ];

  for (const re of patterns) {
    const match = html.match(re);
    if (!match) continue;
    const value = Number.parseFloat(match[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 5) {
      return Math.round(value * 100) / 100;
    }
  }

  return null;
}

async function fetchLetterboxdRatingByTmdbId(tmdbId) {
  if (!tmdbId) return null;
  const safeId = String(tmdbId).trim();
  if (!/^\d+$/.test(safeId)) return null;

  const url = `https://letterboxd.com/tmdb/${safeId}/`;
  try {
    const html = await httpsGetText(url);
    return extractRatingFromHtml(html);
  } catch (err) {
    console.error(`  [letterboxd] Error fetching TMDB ${safeId}:`, err.message);
    return null;
  }
}

module.exports = { fetchLetterboxdRatingByTmdbId };
