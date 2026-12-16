import type { Citation } from '../types.ts';

export interface LiveWebSearchResult {
  executed: boolean;
  query: string;
  contextBlock: string;
  citations: Citation[];
  providersUsed: string[];
}

interface SearchSnippetItem {
  title: string;
  url: string;
  sourceName: string;
  snippet: string;
  publishedAt?: string;
  isOfficialSa: boolean;
  priority: number;
}

const STOP_WORDS = new Set([
  'what',
  'is',
  'the',
  'are',
  'was',
  'were',
  'who',
  'when',
  'where',
  'why',
  'how',
  'current',
  'currently',
  'latest',
  'today',
  'todays',
  'right',
  'now',
  'please',
  'tell',
  'me',
  'give',
  'check',
  'search',
  'find',
  'can',
  'you',
  'about',
  'in',
  'for',
  'of',
  'on',
  'to',
  'a',
  'an',
]);

function isOfficialSouthAfricanUrl(rawUrl: string, title = '', sourceName = ''): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (/\.(gov\.za|co\.za|org\.za|ac\.za|net\.za)$/i.test(host)) return true;
  } catch {
    // ignore malformed URL check
  }
  return /\b[a-z0-9-]+\.(gov\.za|co\.za|org\.za|ac\.za)\b/i.test(`${title} ${sourceName}`);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildCompactQuery(rawQuery: string): string {
  const cleaned = rawQuery
    .replace(/[^\p{L}\p{N}\s.\-\/]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= 80) return cleaned;
  const keywords = cleaned
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w.toLowerCase()));
  const chosen = keywords.length >= 3 ? keywords.slice(0, 10) : cleaned.split(/\s+/).slice(0, 10);
  return chosen.join(' ');
}

function detectWeatherCity(query: string): string | null {
  const lower = query.toLowerCase();
  if (!/\b(weather|forecast|temperature|rain|rainy|humidity|celsius|degrees|wind)\b/i.test(lower)) {
    return null;
  }
  const knownCities = [
    'Johannesburg',
    'Cape Town',
    'Durban',
    'Pretoria',
    'Gqeberha',
    'Port Elizabeth',
    'Bloemfontein',
    'Polokwane',
    'Nelspruit',
    'Mbombela',
    'Kimberley',
    'Pietermaritzburg',
    'Sandton',
    'Soweto',
    'London',
    'New York',
    'Nairobi',
    'Lagos',
    'Gaborone',
    'Windhoek',
    'Harare',
    'Dubai',
    'Tokyo',
    'Paris',
  ];
  for (const city of knownCities) {
    if (lower.includes(city.toLowerCase())) return city;
  }
  const inMatch = query.match(/\b(?:in|for|at)\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)/);
  if (inMatch?.[1]) return inMatch[1].trim();
  return 'Johannesburg';
}

function describeWmoWeatherCode(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code <= 3) return 'Partly cloudy';
  if (code <= 48) return 'Foggy';
  if (code <= 57) return 'Drizzle';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Rain showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Mixed conditions';
}

async function fetchTavilyIfConfigured(query: string, signal: AbortSignal): Promise<SearchSnippetItem[]> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey || apiKey.startsWith('MY_')) return [];
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: 'basic',
      max_results: 5,
      include_answer: true,
    }),
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    answer?: string;
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  const items: SearchSnippetItem[] = [];
  for (const r of data.results || []) {
    if (!r.url || !r.title) continue;
    let host = 'Web';
    try {
      host = new URL(r.url).hostname.replace(/^www\./i, '');
    } catch {
      continue;
    }
    items.push({
      title: r.title,
      url: r.url,
      sourceName: host,
      snippet: String(r.content || data.answer || '').slice(0, 420),
      isOfficialSa: isOfficialSouthAfricanUrl(r.url, r.title, host),
      priority: 100,
    });
  }
  return items;
}

async function fetchSerperIfConfigured(query: string, signal: AbortSignal): Promise<SearchSnippetItem[]> {
  const apiKey = process.env.SERPER_API_KEY?.trim();
  if (!apiKey || apiKey.startsWith('MY_')) return [];
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({ q: query, gl: 'za', num: 6 }),
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string; date?: string }>;
  };
  const items: SearchSnippetItem[] = [];
  for (const r of data.organic || []) {
    if (!r.link || !r.title) continue;
    let host = 'Web';
    try {
      host = new URL(r.link).hostname.replace(/^www\./i, '');
    } catch {
      continue;
    }
    items.push({
      title: r.title,
      url: r.link,
      sourceName: host,
      snippet: String(r.snippet || '').slice(0, 400),
      publishedAt: r.date,
      isOfficialSa: isOfficialSouthAfricanUrl(r.link, r.title, host),
      priority: 95,
    });
  }
  return items;
}

async function fetchFxRatesIfRelevant(query: string, signal: AbortSignal): Promise<SearchSnippetItem[]> {
  const lower = query.toLowerCase();
  if (!/\b(exchange rate|forex|currency|usd|zar|rand|dollar|euro|eur|gbp|pound|btc|convert)\b/i.test(lower)) {
    return [];
  }
  const res = await fetch('https://open.er-api.com/v6/latest/USD', {
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    result?: string;
    time_last_update_utc?: string;
    rates?: Record<string, number>;
  };
  if (data.result !== 'success' || !data.rates?.ZAR) return [];
  const usdToZar = data.rates.ZAR;
  const eurToZar = data.rates.EUR ? usdToZar / data.rates.EUR : null;
  const gbpToZar = data.rates.GBP ? usdToZar / data.rates.GBP : null;
  const parts = [`1 USD = R${usdToZar.toFixed(4)} ZAR`];
  if (eurToZar) parts.push(`1 EUR = R${eurToZar.toFixed(4)} ZAR`);
  if (gbpToZar) parts.push(`1 GBP = R${gbpToZar.toFixed(4)} ZAR`);
  return [
    {
      title: 'Live Exchange Rates (USD / EUR / GBP to ZAR)',
      url: 'https://www.exchangerate-api.com',
      sourceName: 'ExchangeRate-API',
      snippet: `${parts.join(' · ')}. Last updated: ${data.time_last_update_utc || new Date().toUTCString()}.`,
      publishedAt: data.time_last_update_utc,
      isOfficialSa: false,
      priority: 98,
    },
  ];
}

async function fetchLiveWeatherIfRelevant(query: string, signal: AbortSignal): Promise<SearchSnippetItem[]> {
  const city = detectWeatherCity(query);
  if (!city) return [];
  const geoRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`,
    { headers: { Accept: 'application/json' }, signal }
  );
  if (!geoRes.ok) return [];
  const geoData = (await geoRes.json()) as {
    results?: Array<{ name: string; country?: string; latitude: number; longitude: number; timezone?: string }>;
  };
  const place = geoData.results?.[0];
  if (!place) return [];

  const wxRes = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3`,
    { headers: { Accept: 'application/json' }, signal }
  );
  if (!wxRes.ok) return [];
  const wx = (await wxRes.json()) as {
    current?: {
      time?: string;
      temperature_2m?: number;
      apparent_temperature?: number;
      relative_humidity_2m?: number;
      wind_speed_10m?: number;
      weather_code?: number;
    };
    daily?: {
      time?: string[];
      temperature_2m_max?: number[];
      temperature_2m_min?: number[];
      precipitation_probability_max?: number[];
    };
  };
  if (!wx.current) return [];
  const cond = describeWmoWeatherCode(Number(wx.current.weather_code ?? 0));
  const todayMax = wx.daily?.temperature_2m_max?.[0];
  const todayMin = wx.daily?.temperature_2m_min?.[0];
  const rainProb = wx.daily?.precipitation_probability_max?.[0];
  return [
    {
      title: `Live Weather for ${place.name}${place.country ? `, ${place.country}` : ''}`,
      url: 'https://open-meteo.com',
      sourceName: 'Open-Meteo Live Forecast',
      snippet: `Current (${wx.current.time || 'now'}): ${cond}, ${wx.current.temperature_2m}°C (feels like ${wx.current.apparent_temperature}°C), humidity ${wx.current.relative_humidity_2m}%, wind ${wx.current.wind_speed_10m} km/h. Today range: ${todayMin ?? '?'}°C to ${todayMax ?? '?'}°C${rainProb !== undefined ? `, max precipitation chance ${rainProb}%` : ''}.`,
      publishedAt: wx.current.time,
      isOfficialSa: place.country?.toLowerCase() === 'south africa',
      priority: 98,
    },
  ];
}

async function fetchGoogleNewsRss(
  query: string,
  edition: 'ZA' | 'US',
  signal: AbortSignal
): Promise<SearchSnippetItem[]> {
  const params =
    edition === 'ZA' ? 'hl=en-ZA&gl=ZA&ceid=ZA:en' : 'hl=en-US&gl=US&ceid=US:en';
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${params}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ZappAI/1.0)' },
    signal,
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const matches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 6);
  const items: SearchSnippetItem[] = [];

  for (const m of matches) {
    const block = m[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
    const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/)?.[1]?.trim() || '';
    const pubDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim() || '';
    const sourceTag = block.match(/<source([^>]*)>([\s\S]*?)<\/source>/);
    const sourceUrl = sourceTag?.[1]?.match(/url="([^"]+)"/)?.[1] || '';
    const sourceName = decodeHtmlEntities(sourceTag?.[2] || '') || 'Google News';
    const title = decodeHtmlEntities(titleRaw);
    const targetUrl = /^https?:\/\//i.test(linkRaw) ? linkRaw : sourceUrl;

    if (!title || !targetUrl) continue;
    const saOfficial = isOfficialSouthAfricanUrl(sourceUrl || targetUrl, title, sourceName);
    items.push({
      title,
      url: targetUrl,
      sourceName,
      snippet: pubDate ? `Published ${pubDate} via ${sourceName}. Headline: ${title}` : `${sourceName}: ${title}`,
      publishedAt: pubDate || undefined,
      isOfficialSa: saOfficial,
      priority: saOfficial ? 88 : edition === 'ZA' ? 76 : 68,
    });
  }
  return items;
}

async function fetchWikipediaAndDuckDuckGo(query: string, signal: AbortSignal): Promise<SearchSnippetItem[]> {
  const items: SearchSnippetItem[] = [];
  const wikiPromise = fetch(
    `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=3&prop=extracts|info&inprop=url&exintro=1&explaintext=1&exchars=420&format=json`,
    { headers: { Accept: 'application/json', 'User-Agent': 'ZappAI/1.0' }, signal }
  )
    .then(async (res) => {
      if (!res.ok) return;
      const data = (await res.json()) as {
        query?: { pages?: Record<string, { title?: string; fullurl?: string; extract?: string; index?: number }> };
      };
      const pages = Object.values(data.query?.pages || {}).sort((a, b) => (a.index || 9) - (b.index || 9));
      for (const p of pages) {
        if (!p.title || !p.fullurl || !p.extract) continue;
        items.push({
          title: `${p.title} — Wikipedia`,
          url: p.fullurl,
          sourceName: 'Wikipedia',
          snippet: p.extract.replace(/\s+/g, ' ').trim().slice(0, 420),
          isOfficialSa: false,
          priority: 60,
        });
      }
    })
    .catch(() => {});

  const ddgPromise = fetch(
    `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
    { headers: { Accept: 'application/json', 'User-Agent': 'ZappAI/1.0' }, signal }
  )
    .then(async (res) => {
      if (!res.ok) return;
      const data = (await res.json()) as {
        Heading?: string;
        AbstractText?: string;
        AbstractURL?: string;
        AbstractSource?: string;
      };
      if (data.AbstractText && data.AbstractURL) {
        items.push({
          title: data.Heading || data.AbstractSource || 'Reference Summary',
          url: data.AbstractURL,
          sourceName: data.AbstractSource || 'DuckDuckGo Reference',
          snippet: data.AbstractText.slice(0, 420),
          isOfficialSa: isOfficialSouthAfricanUrl(data.AbstractURL, data.Heading || '', data.AbstractSource || ''),
          priority: 66,
        });
      }
    })
    .catch(() => {});

  await Promise.all([wikiPromise, ddgPromise]);
  return items;
}

export async function performLiveWebSearch(
  rawQuery: string,
  callerSignal?: AbortSignal
): Promise<LiveWebSearchResult> {
  const query = buildCompactQuery(rawQuery);
  if (!query || query.length < 2) {
    return { executed: false, query: rawQuery, contextBlock: '', citations: [], providersUsed: [] };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);
  const onCallerAbort = () => controller.abort();
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    const providersUsed: string[] = [];
    const results: SearchSnippetItem[] = [];

    // Try paid search APIs first if configured
    const [tavilyItems, serperItems] = await Promise.all([
      fetchTavilyIfConfigured(query, controller.signal).catch(() => []),
      fetchSerperIfConfigured(query, controller.signal).catch(() => []),
    ]);

    if (tavilyItems.length > 0) {
      providersUsed.push('tavily');
      results.push(...tavilyItems);
    }
    if (serperItems.length > 0) {
      providersUsed.push('serper');
      results.push(...serperItems);
    }

    // Run live specialized + news + reference web lookups in parallel when no paid search API returned rich hits
    if (results.length < 3) {
      const [fxItems, wxItems, zaNews, refItems] = await Promise.all([
        fetchFxRatesIfRelevant(rawQuery, controller.signal).catch(() => []),
        fetchLiveWeatherIfRelevant(rawQuery, controller.signal).catch(() => []),
        fetchGoogleNewsRss(query, 'ZA', controller.signal).catch(() => []),
        fetchWikipediaAndDuckDuckGo(query, controller.signal).catch(() => []),
      ]);

      if (fxItems.length > 0) {
        providersUsed.push('live-fx');
        results.push(...fxItems);
      }
      if (wxItems.length > 0) {
        providersUsed.push('open-meteo');
        results.push(...wxItems);
      }
      if (zaNews.length > 0) {
        providersUsed.push('google-news-za');
        results.push(...zaNews);
      }
      if (refItems.length > 0) {
        providersUsed.push('reference-web');
        results.push(...refItems);
      }

      if (zaNews.length < 2 && fxItems.length === 0 && wxItems.length === 0) {
        const globalNews = await fetchGoogleNewsRss(query, 'US', controller.signal).catch(() => []);
        if (globalNews.length > 0) {
          providersUsed.push('google-news-global');
          results.push(...globalNews);
        }
      }
    }

    const deduped: SearchSnippetItem[] = [];
    const seenUrls = new Set<string>();
    const seenTitles = new Set<string>();
    for (const item of results.sort((a, b) => b.priority - a.priority)) {
      const normTitle = item.title.toLowerCase().slice(0, 72);
      if (seenUrls.has(item.url) || seenTitles.has(normTitle)) continue;
      seenUrls.add(item.url);
      seenTitles.add(normTitle);
      deduped.push(item);
      if (deduped.length >= 6) break;
    }

    if (deduped.length === 0) {
      return { executed: false, query, contextBlock: '', citations: [], providersUsed };
    }

    const accessedAt = new Date().toISOString();
    const citations: Citation[] = deduped.map((item) => ({
      title: item.title,
      url: item.url,
      sourceName: item.sourceName,
      accessedAt,
      isOfficialSa: item.isOfficialSa,
      snippet: item.snippet,
      publishedAt: item.publishedAt,
    }));

    const lines = deduped.map(
      (item, idx) =>
        `[${idx + 1}] ${item.title} (${item.sourceName}${item.publishedAt ? ` · ${item.publishedAt}` : ''})\nURL: ${item.url}\nSummary: ${item.snippet}`
    );

    const contextBlock = `--- LIVE WEB SEARCH RESULTS (ACCESSED ${accessedAt}) ---
The following live web search results were retrieved right now for the user's query ("${query}").
Use these verified live facts, numbers, and dates directly in your answer, and mention relevant dates/sources clearly. Do NOT claim that web search is unavailable, and do NOT invent URLs beyond these sources:

${lines.join('\n\n')}
--- END LIVE WEB SEARCH RESULTS ---`;

    return {
      executed: true,
      query,
      contextBlock,
      citations,
      providersUsed,
    };
  } finally {
    clearTimeout(timeoutId);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}
