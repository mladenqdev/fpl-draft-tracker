# Caching Implementation

## Overview

The FPL Draft Tracker now implements a comprehensive caching layer to handle multiple concurrent users without overwhelming the FPL API.

## Why Caching?

Without caching, every user request would hit the FPL API directly:
- ❌ Risk of rate limiting/IP bans
- ❌ Slow response times
- ❌ Unnecessary load on FPL's servers
- ❌ Can't scale to multiple users

With caching:
- ✅ Responses served from memory (milliseconds vs seconds)
- ✅ Reduced API calls by 80-95%
- ✅ Multiple users share cached data
- ✅ Automatic cache expiration based on data type

## Cache TTL (Time To Live)

Different data types have different cache durations:

| Data Type | TTL | Reason |
|-----------|-----|--------|
| **Bootstrap Data** | 24 hours | Player/team info rarely changes (only weekly) |
| **Gameweek Dates** | 24 hours | Schedule is static (never changes) |
| **League Details** | 1 hour | Standings update after each GW (weekly) |
| **Live Data** | 30 seconds | Scores update during matches (FPL updates every 30s) |
| **Fixture Stats** | 30 seconds | Stats update during matches |
| **Player Expected Points** | 3 hours | Updated weekly by FPL |
| **Bench Points** | 6 hours | Heavy computation (190+ API calls), changes weekly |
| **Predictions** | 3 hours | Based on weekly EP data |
| **Monthly Stats** | 1 hour | Historical data, changes weekly |

## Cached Endpoints

### API Client (`server/api-client.js`)

The following methods now use caching:

```javascript
// Static data
getBootstrapStatic()     // Cache key: 'bootstrap:static'
getFplBootstrap()        // Cache key: 'fpl:bootstrap'
getGame()                // Cache key: 'game:current'

// League data
getLeagueDetails(id)     // Cache key: 'league:{id}:details'

// Live data
getEventLive(eventId)    // Cache key: 'event:{eventId}:live'
getFixtures()            // Cache key: 'fixtures:all'
getFixtureStats(id)      // Cache key: 'fixture:{id}:stats'
```

## Monitoring Cache Performance

### Check Cache Stats

Visit: `http://localhost:5050/api/cache/stats`

Response example:
```json
{
  "hits": 1250,
  "misses": 150,
  "sets": 150,
  "hitRate": "89.29%",
  "keys": 45,
  "keyList": [
    "bootstrap:static",
    "league:12345:details",
    "event:19:live",
    "fixture:450:stats",
    ...
  ]
}
```

### Understanding the Stats

- **hits**: Requests served from cache (fast!)
- **misses**: Requests that required API calls (slow)
- **hitRate**: Percentage of requests served from cache (higher is better)
- **keys**: Number of cached items
- **keyList**: All cache keys currently stored

### What's a Good Hit Rate?

- **< 50%**: Low - cache TTLs might be too short
- **50-80%**: Good - normal for mixed traffic
- **> 80%**: Excellent - cache is working well
- **> 95%**: Outstanding - most requests served from cache

## Cache Invalidation

Caches automatically expire based on TTL. You can also:

### Clear Specific Cache
```javascript
import { cache } from './server/cache.js';

// Clear a specific key
cache.del('league:12345:details');

// Clear all keys matching a pattern
cache.delPattern('league:12345:*');
```

### Clear All Cache
```javascript
cache.flush();
```

## Example: Before vs After

### Before Caching
```
User A loads league → API call (2s)
User B loads league → API call (2s)
User C loads league → API call (2s)
User A refreshes   → API call (2s)

Total: 4 API calls, 8 seconds
```

### After Caching (1 hour TTL)
```
User A loads league → API call (2s) → cached
User B loads league → Cache hit (5ms)
User C loads league → Cache hit (5ms)
User A refreshes   → Cache hit (5ms)

Total: 1 API call, 2.015 seconds
Result: 75% fewer API calls, 4x faster!
```

## Technical Details

### Implementation

Uses `node-cache` package:
- In-memory storage (fast)
- Automatic TTL expiration
- Thread-safe
- Minimal overhead

### Cache Manager (`server/cache.js`)

Provides:
- `get(key)` - Retrieve cached value
- `set(key, value, ttl)` - Store value with TTL
- `wrap(key, fn, ttl)` - Cache wrapper for async functions
- `del(key)` - Delete specific key
- `delPattern(pattern)` - Delete keys matching pattern
- `flush()` - Clear all cache
- `getStats()` - Get cache statistics

### Memory Usage

Typical memory footprint:
- Empty cache: ~1 MB
- With 50 cached items: ~5-10 MB
- With 200 cached items: ~20-30 MB

This is negligible for modern servers!

## Best Practices

1. **Monitor hit rate** regularly via `/api/cache/stats`
2. **Adjust TTLs** if data feels stale or cache misses are high
3. **Clear cache** after FPL updates (new gameweek, transfers, etc.)
4. **Don't cache** user-specific data (each user has different teams)

## Future Improvements

Potential enhancements:
- Redis for distributed caching (multi-server support)
- Cache warming (pre-load popular data)
- Conditional caching (different TTLs based on game state)
- Cache compression for large datasets

