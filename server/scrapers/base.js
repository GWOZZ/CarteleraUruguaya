/**
 * Scraper base class — each cinema franchise extends this.
 * For now these return placeholder / demo data.
 * Replace the scrape() method with real logic when ready.
 */
class BaseScraper {
  constructor(cinemaId) {
    this.cinemaId = cinemaId;
  }

  /**
   * Must return an array of objects:
   * {
   *   title: string,
   *   original_title?: string,
   *   year?: number,
   *   venue?: string,
   *   screenings: [{ date: 'YYYY-MM-DD', time: 'HH:MM', language?, subtitles?, format?, ticket_url? }]
   * }
   */
  async scrape() {
    throw new Error(`scrape() not implemented for ${this.cinemaId}`);
  }
}

module.exports = BaseScraper;
