/**
 * Cache Manager
 * Handles caching of API responses to reduce load on FPL API
 */
import NodeCache from 'node-cache';

/**
 * Cache TTL (Time To Live) in seconds for different data types
 */
const CACHE_TTL = {
  // Static data that rarely changes
  BOOTSTRAP: 86400,       // 24 hours - player/team info (rarely changes)
  GAMEWEEK_DATES: 86400,  // 24 hours - gameweek schedule (never changes)
  
  // League data
  LEAGUE_DETAILS: 3600,   // 1 hour - league standings (changes weekly)
  ELEMENT_STATUS: 900,    // 15 minutes - player ownership in league (changes on waivers)
  DRAFT_CHOICES: 86400,   // 24 hours - draft picks (immutable after draft day)
  DRAFT_RECAP: 3600,      // 1 hour - computed recap (season points move weekly)
  
  // Live/dynamic data
  LIVE_DATA: 30,          // 30 seconds - live scores during games (FPL updates every 30s)
  FIXTURE_STATS: 30,      // 30 seconds - individual fixture stats
  STALE_FALLBACK: 3600,   // 1 hour - last-good copy served when an upstream fetch fails
  FINISHED_GW: 86400,     // 24 hours - live/lineup data of past gameweeks (immutable)
  GAME_LAST_GOOD: 86400,  // 24 hours - last /game answer, used only while FPL refuses a new one
  
  // Player data
  PLAYER_DATA: 10800,     // 3 hours - player data with stats (updated weekly)
  ELEMENT_SUMMARY: 900,   // 15 minutes - one player's match log + upcoming fixtures
  
  // Entry data
  // These two decide how long the Cash table can be wrong after FPL finalizes
  // a gameweek: nobody knows whether FPL updates the points or the status first
  ENTRY_HISTORY: 300,     // 5 minutes - per-GW points history for an entry
  MONTHLY_STATS: 120,     // 2 minutes - monthly breakdown (cash)
  ENTRY_EVENT: 30,        // 30 seconds - lineup/picks (polled by the live tab)

  // Heavy computations
  BENCH_POINTS: 21600,    // 6 hours - bench analysis (expensive, changes weekly)
  PREDICTIONS: 10800,     // 3 hours - team predictions (based on weekly EP data)
  SEASON_STORY: 3600,     // 1 hour - race chart + season records
  TRANSACTIONS_RAW: 3600, // 1 hour - raw waiver/free-agent transaction log
  TRANSACTIONS: 21600,    // 6 hours - transaction analysis (expensive, like bench)
};

class CacheManager {
  constructor() {
    // Create cache instance with default TTL check period
    this.cache = new NodeCache({
      stdTTL: 300,           // Default TTL: 5 minutes
      checkperiod: 60,       // Check for expired keys every 60 seconds
      useClones: false,      // Don't clone data (faster, but be careful with mutations)
    });

    // Track cache stats
    this.stats = {
      hits: 0,
      misses: 0,
      sets: 0,
    };

    // In-flight upstream calls, keyed by cache key (see wrap)
    this.pending = new Map();
  }

  /**
   * Get a value from cache
   * @param {string} key - Cache key
   * @returns {any|undefined} Cached value or undefined if not found/expired
   */
  get(key) {
    const value = this.cache.get(key);
    if (value !== undefined) {
      this.stats.hits++;
    } else {
      this.stats.misses++;
    }
    return value;
  }

  /**
   * Set a value in cache
   * @param {string} key - Cache key
   * @param {any} value - Value to cache
   * @param {number} ttl - Time to live in seconds (optional)
   * @returns {boolean} Success status
   */
  set(key, value, ttl) {
    this.stats.sets++;
    return this.cache.set(key, value, ttl);
  }

  /**
   * Delete a specific key from cache
   * @param {string} key - Cache key to delete
   * @returns {number} Number of deleted entries
   */
  del(key) {
    return this.cache.del(key);
  }

  /**
   * Clear all cache
   */
  flush() {
    this.cache.flushAll();
  }

  /**
   * Get cache statistics
   * @returns {object} Cache stats
   */
  getStats() {
    const keys = this.cache.keys();
    const hitRate = this.stats.hits + this.stats.misses > 0
      ? (this.stats.hits / (this.stats.hits + this.stats.misses) * 100).toFixed(2)
      : 0;

    return {
      ...this.stats,
      hitRate: `${hitRate}%`,
      keys: keys.length,
      keyList: keys,
    };
  }

  /**
   * Wrap an async function with caching
   * @param {string} key - Cache key
   * @param {Function} fn - Async function to execute if cache miss
   * @param {number} ttl - Time to live in seconds
   * @param {object} [opts] - staleTtl: keep a last-good copy this many seconds
   *                          and serve it when fn() throws (main key expired).
   *                          cacheIf(result): return false to hand the result
   *                          out without keeping it
   * @returns {Promise<any>} Cached or fresh data
   */
  async wrap(key, fn, ttl, opts = {}) {
    // Check cache first
    const cached = this.get(key);
    if (cached !== undefined) {
      return cached;
    }

    // Concurrent misses on the same key share a single upstream call
    const inFlight = this.pending.get(key);
    if (inFlight) {
      return inFlight;
    }

    const promise = (async () => {
      try {
        const result = await fn();
        if (opts.cacheIf && !opts.cacheIf(result)) return result;
        this.set(key, result, ttl);
        if (opts.staleTtl) {
          this.cache.set(`stale:${key}`, result, opts.staleTtl);
        }
        return result;
      } catch (e) {
        if (opts.staleTtl) {
          const stale = this.cache.get(`stale:${key}`);
          if (stale !== undefined) {
            console.error(`Upstream failed for ${key}, serving stale copy:`, e.message);
            return stale;
          }
        }
        throw e;
      } finally {
        this.pending.delete(key);
      }
    })();

    this.pending.set(key, promise);
    return promise;
  }
}

// Export singleton instance
export const cache = new CacheManager();
export { CACHE_TTL };

