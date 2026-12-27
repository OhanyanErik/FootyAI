const http = require('http');
const fs = require('fs');
const path = require('path');

const envFile = path.join(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const item = line.match(/^\s*(GEMINI_API_KEY|GEMINI_MODEL|GEMINI_SEARCH_GROUNDING|AI_PROVIDER|OLLAMA_BASE_URL|OLLAMA_MODEL)\s*=\s*(.*?)\s*$/);
    if (item && !process.env[item[1]]) process.env[item[1]] = item[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const isProduction = process.env.NODE_ENV === 'production';
const port = Number(isProduction ? (process.env.PORT || 3001) : (process.env.FOOTYAI_API_PORT || 3001));
const host = isProduction ? '0.0.0.0' : '127.0.0.1';
const buildDir = path.join(__dirname, '..', 'build');
const model = process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
const searchGroundingEnabled = process.env.GEMINI_SEARCH_GROUNDING === 'true';
const aiProvider = (process.env.AI_PROVIDER || 'auto').toLowerCase();
const ollamaBaseUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const ollamaModel = process.env.OLLAMA_MODEL || 'llama3.2:3b';
const requestTimes = [];
const requestTimesByClient = new Map();
const aiCache = new Map();
const AI_CACHE_TTL_MS = 30 * 60_000;
const MAX_AI_CACHE_ENTRIES = 500;
const MAX_BODY_BYTES = 12_000;
const MAX_CONCURRENT_REQUESTS = 4;
const MAX_TOTAL_AI_REQUESTS_PER_MINUTE = 120;
const fixtureCache = new Map();
const teamFormCache = new Map();
const relatedNewsCache = new Map();
let newsCache = null;
const newsLeagues = [
  ['eng.1', 'Premier League'], ['esp.1', 'La Liga'], ['ger.1', 'Bundesliga'], ['ita.1', 'Serie A'],
  ['fra.1', 'Ligue 1'], ['uefa.champions', 'Champions League'], ['usa.1', 'MLS'], ['por.1', 'Portuguese Liga'],
];
const leagueIndex = JSON.parse(fs.readFileSync(path.join(__dirname, 'espn-leagues.json'), 'utf8'))
  .map((league) => ({ ...league, name: league.name.trim() }));
const leaguesById = new Map(leagueIndex.map((league) => [String(league.id), league]));
let activeRequests = 0;
const send = (res, status, body) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(JSON.stringify(body));
};

const allowClientRequest = (req, scope, limit) => {
  const forwarded = req.headers['x-forwarded-for'];
  const client = (typeof forwarded === 'string' ? forwarded.split(',').pop().trim() : req.socket.remoteAddress) || 'unknown';
  const now = Date.now();
  const key = `${scope}:${client}`;
  const recent = (requestTimesByClient.get(key) || []).filter((time) => time > now - 60_000);
  if (recent.length >= limit) return false;
  recent.push(now);
  requestTimesByClient.set(key, recent);
  if (requestTimesByClient.size > 5_000) {
    for (const [oldKey, times] of requestTimesByClient) if (!times.some((time) => time > now - 60_000)) requestTimesByClient.delete(oldKey);
  }
  return true;
};

const getRecentTeamForm = async (leagueSlug, teamId, teamName) => {
  if (!/^[a-z0-9.-]{2,40}$/i.test(leagueSlug || '') || !/^\d{1,12}$/.test(String(teamId || ''))) return null;
  const cacheKey = `${leagueSlug}:${teamId}`;
  const cached = teamFormCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  try {
    const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueSlug}/teams/${teamId}/schedule`, {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(9_000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const completed = (data.events || []).flatMap((event) => {
      const competition = event.competitions?.[0];
      const competitors = competition?.competitors || [];
      const team = competitors.find((item) => String(item.id || item.team?.id) === String(teamId));
      const opponent = competitors.find((item) => item !== team);
      const state = event.status?.type?.state || competition?.status?.type?.state;
      const scored = Number(team?.score?.value ?? team?.score?.displayValue ?? team?.score);
      const conceded = Number(opponent?.score?.value ?? opponent?.score?.displayValue ?? opponent?.score);
      if (state !== 'post' || !team || !opponent || !Number.isFinite(scored) || !Number.isFinite(conceded)) return [];
      const result = scored > conceded ? 'W' : scored < conceded ? 'L' : 'D';
      return [{ date: event.date, opponent: opponent.team?.displayName || opponent.team?.name || 'Opponent', venue: team.homeAway === 'home' ? 'home' : 'away', scored, conceded, result }];
    }).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 5);
    if (!completed.length) return null;
    const value = { team: teamName, matches: completed, record: `${completed.filter((item) => item.result === 'W').length}W ${completed.filter((item) => item.result === 'D').length}D ${completed.filter((item) => item.result === 'L').length}L`, goalsFor: completed.reduce((sum, item) => sum + item.scored, 0), goalsAgainst: completed.reduce((sum, item) => sum + item.conceded, 0) };
    teamFormCache.set(cacheKey, { value, expiresAt: Date.now() + 15 * 60_000 });
    if (teamFormCache.size > 500) for (const [key, entry] of teamFormCache) if (entry.expiresAt <= Date.now()) teamFormCache.delete(key);
    return value;
  } catch { return null; }
};

const getRelatedTeamNews = async (leagueSlug, teamNames) => {
  if (!newsLeagues.some(([slug]) => slug === leagueSlug)) return [];
  const cached = relatedNewsCache.get(leagueSlug);
  let articles = cached && cached.expiresAt > Date.now() ? cached.articles : null;
  if (!articles) {
    try {
      const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueSlug}/news?limit=35`, {
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) return [];
      const data = await response.json();
      articles = (data.articles || []).map((article) => ({ headline: article.headline || '', description: (article.description || article.summary || '').slice(0, 250), published: article.published || article.lastModified || '', url: article.links?.web?.href || '' }));
      relatedNewsCache.set(leagueSlug, { articles, expiresAt: Date.now() + 15 * 60_000 });
    } catch { return []; }
  }
  const names = teamNames.map((name) => name.toLowerCase().trim()).filter((name) => name.length > 3);
  const since = Date.now() - 14 * 24 * 60 * 60_000;
  return articles.filter((article) => Date.parse(article.published) >= since && Date.parse(article.published) <= Date.now() && names.some((name) => `${article.headline} ${article.description}`.toLowerCase().includes(name)) && /^https:\/\//i.test(article.url)).slice(0, 4);
};

const serveStatic = (req, res, pathname) => {
  let decodedPath;
  try { decodedPath = decodeURIComponent(pathname); } catch { return send(res, 400, { error: 'Invalid URL.' }); }
  const requested = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  let filePath = path.resolve(buildDir, requested);
  const relativePath = path.relative(buildDir, filePath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) return send(res, 403, { error: 'Forbidden.' });
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    if (path.extname(requested)) return send(res, 404, { error: 'Not found.' });
    filePath = path.join(buildDir, 'index.html');
  }
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
  const cache = requested.startsWith('static/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, {
    'Content-Type': types[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...(pathname === '/' ? { Link: '</hero-football.png>; rel=preload; as=image; fetchpriority=high' } : {}),
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
};

if (isProduction && !fs.existsSync(path.join(buildDir, 'index.html'))) {
  console.error('Production build is missing. Run npm run build before starting FootyAI.');
  process.exit(1);
}

const server = http.createServer(async (req, res) => {
  let requestUrl;
  try { requestUrl = new URL(req.url || '/', 'http://localhost'); } catch { return send(res, 400, { error: 'Invalid URL.' }); }
  const pathname = requestUrl.pathname;
  if (req.method === 'GET' && pathname === '/api/health') {
    return send(res, 200, { provider: aiProvider, model, localModel: ollamaModel, configured: Boolean(process.env.GEMINI_API_KEY) || aiProvider === 'ollama' });
  }
  if (req.method === 'GET' && pathname === '/api/news') {
    if (!allowClientRequest(req, 'news', 30)) return send(res, 429, { error: 'Too many news refreshes. Please try again in a minute.' });
    const forceRefresh = requestUrl.searchParams.get('refresh') === '1';
    if (newsCache && newsCache.expires > Date.now() && !forceRefresh) return send(res, 200, newsCache.body);
    try {
      const now = new Date();
      const weekStartDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      weekStartDate.setUTCDate(weekStartDate.getUTCDate() - ((weekStartDate.getUTCDay() + 6) % 7));
      const weekStart = weekStartDate.toISOString().slice(0, 10);
      const settled = await Promise.allSettled(newsLeagues.map(async ([code, league]) => {
        const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${code}/news?limit=35`, {
          headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12_000),
        });
        if (!response.ok) throw new Error(`News source returned ${response.status}`);
        const data = await response.json();
        return (data.articles || []).map((article) => ({
          id: String(article.id || article.nowId || article.headline),
          league,
          headline: article.headline || '',
          description: (article.description || article.summary || '').slice(0, 360),
          published: article.published || article.lastModified || '',
          image: article.images?.find((image) => image.type === 'header')?.url || article.images?.[0]?.url || '',
          url: article.links?.web?.href || '',
        }));
      }));
      if (settled.every((result) => result.status === 'rejected')) {
        return send(res, 502, { error: 'Could not load football news right now. Please try again.' });
      }
      const weekStartTime = weekStartDate.getTime();
      const articles = settled.flatMap((result) => result.status === 'fulfilled' ? result.value : [])
        .filter((article) => article.headline && Date.parse(article.published) >= weekStartTime && Date.parse(article.published) <= now.getTime())
        .filter((article) => /^https:\/\//.test(article.url))
        .sort((a, b) => Date.parse(b.published) - Date.parse(a.published))
        .filter((article, index, list) => list.findIndex((item) => item.id === article.id) === index)
        .slice(0, 60);
      const body = { articles, weekStart, updatedAt: now.toISOString(), source: 'ESPN' };
      newsCache = { body, expires: Date.now() + 15 * 60_000 };
      return send(res, 200, body);
    } catch {
      return send(res, 502, { error: 'Could not load football news right now. Please try again.' });
    }
  }
  if (req.method === 'GET' && pathname === '/api/fixtures') {
    if (!allowClientRequest(req, 'fixtures', 60)) return send(res, 429, { error: 'Too many fixture requests. Please try again in a minute.' });
    const date = requestUrl.searchParams.get('date');
    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      return send(res, 400, { error: 'Choose a valid date.' });
    }
    const cached = fixtureCache.get(date);
    if (cached && cached.expires > Date.now()) return send(res, 200, { date, matches: cached.matches, competitions: cached.competitions, source: 'ESPN', refreshedAt: cached.refreshedAt });
    try {
      const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard?dates=${date.replaceAll('-', '')}`, {
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return send(res, 502, { error: 'Could not load fixtures right now. Please try again.' });
      const data = await response.json();
      const matches = (data.events || []).map((event) => {
        const competition = event.competitions?.[0];
        const home = competition?.competitors?.find((team) => team.homeAway === 'home');
        const away = competition?.competitors?.find((team) => team.homeAway === 'away');
        if (!home || !away) return null;
        const leagueId = event.uid?.match(/~l:(\d+)/)?.[1];
        const leagueInfo = leaguesById.get(leagueId);
        const league = leagueInfo?.name || event.altGameNote || event.season?.slug?.replace(/^\d{4}-\d{2}-/, '').replaceAll('-', ' ') || 'Other football';
        const state = event.status?.type?.state || competition.status?.type?.state;
        return {
          id: event.id,
          home: home.team?.displayName || home.team?.name || 'Home team',
          away: away.team?.displayName || away.team?.name || 'Away team',
          homeLogo: home.team?.logo || home.team?.logos?.[0]?.href || '',
          awayLogo: away.team?.logo || away.team?.logos?.[0]?.href || '',
          homeTeamId: String(home.id || home.team?.id || ''),
          awayTeamId: String(away.id || away.team?.id || ''),
          league,
          leagueSlug: leagueInfo?.slug || '',
          leagueLogo: leagueInfo?.logo || '',
          kickoff: event.date,
          status: event.status?.type?.shortDetail || event.status?.type?.detail || 'Scheduled',
          completed: state === 'post',
          live: state === 'in',
          homeScore: home.score === undefined ? null : Number(home.score),
          awayScore: away.score === undefined ? null : Number(away.score),
        };
      }).filter(Boolean);
      matches.sort((a, b) => new Date(a.kickoff) - new Date(b.kickoff));
      const refreshedAt = new Date().toISOString();
      const competitions = leagueIndex.map(({ id, slug, name, country, logo }) => ({ id, slug, name, country, logo }));
      fixtureCache.set(date, { matches, competitions, refreshedAt, expires: Date.now() + 120_000 });
      return send(res, 200, { date, matches, competitions, source: 'ESPN', refreshedAt });
    } catch {
      return send(res, 502, { error: 'Could not load fixtures right now. Please try again.' });
    }
  }
  if (req.method !== 'POST' || pathname !== '/api/predict') {
    if (pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found.' });
    if (isProduction && (req.method === 'GET' || req.method === 'HEAD')) return serveStatic(req, res, pathname);
    return send(res, 404, { error: 'Not found.' });
  }
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    return send(res, 415, { error: 'Send the match details as JSON.' });
  }
  const now = Date.now();
  if (aiProvider !== 'ollama') {
    while (requestTimes.length && requestTimes[0] <= now - 60_000) requestTimes.shift();
    if (!allowClientRequest(req, 'ai', 20) || requestTimes.length >= MAX_TOTAL_AI_REQUESTS_PER_MINUTE) return send(res, 429, { error: 'Too many AI requests. Wait a minute and try again.' });
  }
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) return send(res, 503, { error: 'AI service is busy. Please try again shortly.' });
  if (aiProvider !== 'ollama') requestTimes.push(now);
  activeRequests += 1;

  let raw = '';
  let tooLarge = false;
  let finished = false;
  const finish = (status, body) => {
    if (finished) return;
    finished = true;
    activeRequests = Math.max(0, activeRequests - 1);
    send(res, status, body);
  };
  req.on('data', (chunk) => {
    if (tooLarge) return;
    if (Buffer.byteLength(raw) + chunk.length > MAX_BODY_BYTES) {
      tooLarge = true;
      raw = '';
      return finish(413, { error: 'The match request is too large.' });
    }
    raw += chunk.toString('utf8');
  });
  req.on('aborted', () => {
    if (!finished) {
      finished = true;
      activeRequests = Math.max(0, activeRequests - 1);
    }
  });
  req.on('end', async () => {
    try {
      if (tooLarge || finished) return;
      const fixture = JSON.parse(raw);
      if (!fixture || ![fixture.home, fixture.away, fixture.league].every((value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length < 100)) {
        return finish(400, { error: 'A home team, away team, and league are required.' });
      }
      const probabilities = Array.isArray(fixture.odds) && fixture.odds.length === 3 && fixture.odds.every((value) => Number.isFinite(value) && value >= 0 && value <= 100)
        ? fixture.odds
        : null;
      const responseLanguage = ({ hy: 'Armenian', ru: 'Russian', en: 'English' })[fixture.language] || 'Armenian';
      const leagueSlug = typeof fixture.leagueSlug === 'string' ? fixture.leagueSlug : '';
      const [homeForm, awayForm, relatedNews] = await Promise.all([
        getRecentTeamForm(leagueSlug, fixture.homeTeamId, fixture.home.trim()),
        getRecentTeamForm(leagueSlug, fixture.awayTeamId, fixture.away.trim()),
        getRelatedTeamNews(leagueSlug, [fixture.home.trim(), fixture.away.trim()]),
      ]);
      const formatForm = (form) => form
        ? `${form.team}: last ${form.matches.length} completed matches (${form.record}); goals ${form.goalsFor}-${form.goalsAgainst}. ` + form.matches.map((match) => `${match.date.slice(0, 10)} ${match.result} ${match.venue} vs ${match.opponent} ${match.scored}-${match.conceded}`).join('; ')
        : 'No recent completed match data found in ESPN schedule.';
      const scoreLabel = ({ Armenian: 'Կանխատեսվող հաշիվ', Russian: 'Прогнозируемый счёт', English: 'Predicted score' })[responseLanguage];
      const finalScoreLine = (homeGoals, awayGoals) => `${scoreLabel}: ${fixture.home.trim()} ${homeGoals}–${awayGoals} ${fixture.away.trim()}`;
      const validGoals = (value) => Number.isInteger(value) && value >= 0 && value <= 15;
      const parseModelObject = (value) => {
        if (typeof value !== 'string') return null;
        try { return JSON.parse(value); } catch {}
        const objectText = value.match(/\{[\s\S]*\}/)?.[0];
        if (!objectText) return null;
        try { return JSON.parse(objectText); } catch { return null; }
      };
      const baselineGoals = (attackingTeam, defendingTeam, homeAdvantage = 0) => {
        if (!attackingTeam?.matches.length || !defendingTeam?.matches.length) return 1;
        const expected = (attackingTeam.goalsFor / attackingTeam.matches.length + defendingTeam.goalsAgainst / defendingTeam.matches.length) / 2 + homeAdvantage;
        return Math.max(0, Math.min(5, Math.round(expected)));
      };
      const fallbackHomeGoals = baselineGoals(homeForm, awayForm, 0.15);
      const fallbackAwayGoals = baselineGoals(awayForm, homeForm, -0.1);
      const buildFallbackAnalysis = () => {
        const points = (form) => form ? form.matches.filter((match) => match.result === 'W').length * 3 + form.matches.filter((match) => match.result === 'D').length : null;
        const record = (form) => {
          if (!form) return responseLanguage === 'Russian' ? 'нет данных о последних матчах' : responseLanguage === 'English' ? 'recent results unavailable' : 'վերջին խաղերի տվյալներ չկան';
          const wins = form.matches.filter((match) => match.result === 'W').length;
          const draws = form.matches.filter((match) => match.result === 'D').length;
          const losses = form.matches.filter((match) => match.result === 'L').length;
          if (responseLanguage === 'Russian') return `${wins} побед, ${draws} ничьих, ${losses} поражений`;
          if (responseLanguage === 'English') return form.record;
          return `${wins} հաղթանակ, ${draws} ոչ ոքի, ${losses} պարտություն`;
        };
        const goals = (form) => {
          if (!form) return responseLanguage === 'Russian' ? 'голы неизвестны' : responseLanguage === 'English' ? 'goal totals unavailable' : 'գոլերի տվյալներ չկան';
          if (responseLanguage === 'Russian') return `${form.goalsFor} забито, ${form.goalsAgainst} пропущено`;
          if (responseLanguage === 'English') return `${form.goalsFor} scored, ${form.goalsAgainst} conceded`;
          return `խփած ${form.goalsFor}, բաց թողած ${form.goalsAgainst} գոլ`;
        };
        const homePoints = points(homeForm);
        const awayPoints = points(awayForm);
        const edge = homePoints === null || awayPoints === null ? 'unknown' : homePoints > awayPoints + 2 ? 'home' : awayPoints > homePoints + 2 ? 'away' : 'close';
        const comparison = responseLanguage === 'Russian'
          ? edge === 'home' ? `${fixture.home} набрал больше очков за последние матчи (${homePoints} против ${awayPoints}), что даёт небольшой перевес хозяевам.` : edge === 'away' ? `${fixture.away} набрал больше очков за последние матчи (${awayPoints} против ${homePoints}), что даёт небольшой перевес гостям.` : `По очкам за последние матчи команды близки (${homePoints ?? 'нет данных'} и ${awayPoints ?? 'нет данных'}); явного преимущества статистика не показывает.`
          : responseLanguage === 'English'
            ? edge === 'home' ? `${fixture.home} earned more points in the recent sample (${homePoints} vs ${awayPoints}), giving the home side a modest form edge.` : edge === 'away' ? `${fixture.away} earned more points in the recent sample (${awayPoints} vs ${homePoints}), giving the away side a modest form edge.` : `Recent points are close (${homePoints ?? 'unavailable'} vs ${awayPoints ?? 'unavailable'}), so the sample shows no clear form edge.`
            : edge === 'home' ? `Վերջին խաղերում ${fixture.home}-ը վաստակել է ավելի շատ միավոր (${homePoints}՝ ${awayPoints}-ի դիմաց), ինչը փոքր առավելություն է տալիս տանտերերին։` : edge === 'away' ? `Վերջին խաղերում ${fixture.away}-ը վաստակել է ավելի շատ միավոր (${awayPoints}՝ ${homePoints}-ի դիմաց), ինչը փոքր առավելություն է տալիս հյուրերին։` : `Վերջին խաղերի միավորներով թիմերը մոտ են (${homePoints ?? 'տվյալ չկա'}՝ ${awayPoints ?? 'տվյալ չկա'}), ու վիճակագրությունը հստակ առավելություն չի ցույց տալիս։`;
        const newsSummary = relatedNews.length
          ? relatedNews.map((item) => item.headline).join('; ')
          : responseLanguage === 'Russian' ? 'В доступных новостях ESPN не найдено упоминаний этих команд; это не подтверждает отсутствие новостей о составе или травмах.'
            : responseLanguage === 'English' ? 'No matching ESPN team news was found; this does not confirm there are no lineup or injury updates.'
              : 'ESPN-ի հասանելի լուրերում թիմերի մասին համապատասխան նյութ չի գտնվել․ սա չի հաստատում կազմի կամ վնասվածքների լուրերի բացակայությունը։';
        if (responseLanguage === 'Russian') return `Данные ESPN за последние завершённые матчи:\n• ${fixture.home}: ${record(homeForm)}; ${goals(homeForm)}.\n• ${fixture.away}: ${record(awayForm)}; ${goals(awayForm)}.\n\nСравнение формы: ${comparison} Последние результаты и голы помогают оценить форму, но не гарантируют исход. Подтверждённых составов и данных о травмах нет, поэтому прогноз менее надёжен. Новости ESPN: ${newsSummary}\n\nУверенность: низкая или средняя; результаты проверены, составы не подтверждены.`;
        if (responseLanguage === 'English') return `ESPN data from recent completed matches:\n• ${fixture.home}: ${record(homeForm)}; ${goals(homeForm)}.\n• ${fixture.away}: ${record(awayForm)}; ${goals(awayForm)}.\n\nForm comparison: ${comparison} Recent results and goals help describe current form but do not guarantee an outcome. Confirmed lineups and injury reports were unavailable, so the forecast is less reliable. ESPN news: ${newsSummary}\n\nConfidence: low to medium; recent results were checked, but lineups were not confirmed.`;
        return `ESPN-ի վերջին ավարտված խաղերի տվյալները՝\n• ${fixture.home}՝ ${record(homeForm)}; ${goals(homeForm)}։\n• ${fixture.away}՝ ${record(awayForm)}; ${goals(awayForm)}։\n\nՄարզավիճակի համեմատություն․ ${comparison} Վերջին արդյունքներն ու գոլերը ցույց են տալիս ընթացիկ միտումը, բայց չեն երաշխավորում խաղի ելքը։ Կազմերի ու վնասվածքների հաստատված տվյալներ չկան, ուստի կանխատեսման վստահելիությունը սահմանափակ է։ ESPN-ի լուրերը՝ ${newsSummary}\n\nՎստահություն՝ ցածրից միջին․ վերջին արդյունքներն ու հասանելի լուրերը ստուգված են, կազմերը՝ ոչ։`;
      };
      const isUsableAnalysis = (value) => {
        if (typeof value !== 'string' || value.trim().length < 80) return false;
        const words = value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
        if (words.length >= 35 && new Set(words).size / words.length < 0.55) return false;
        if (homeForm && !value.includes(homeForm.record)) return false;
        if (awayForm && !value.includes(awayForm.record)) return false;
        return true;
      };
      const dataContext = [
        'Recent results (ESPN team schedules; most recent first):',
        formatForm(homeForm),
        formatForm(awayForm),
        relatedNews.length ? `Recent ESPN news mentioning either team (published within 14 days): ${relatedNews.map((item) => `${item.published.slice(0, 10)}: ${item.headline} — ${item.description} (${item.url})`).join(' | ')}` : 'No recent ESPN news matched these team names. This does not prove that there are no injuries or lineup updates.',
      ].join('\n');
      const cacheKey = JSON.stringify({
        home: fixture.home.trim().toLowerCase(), away: fixture.away.trim().toLowerCase(), league: fixture.league.trim().toLowerCase(),
        status: typeof fixture.status === 'string' ? fixture.status.slice(0, 100) : '', score: typeof fixture.score === 'string' ? fixture.score.slice(0, 30) : '',
        language: responseLanguage, probabilities, insight: typeof fixture.insight === 'string' ? fixture.insight.slice(0, 500) : '', dataContext, searchGroundingEnabled, aiProvider, ollamaModel,
      });
      const cached = aiCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) return finish(200, { ...cached.body, cacheHit: true });
      if (cached) aiCache.delete(cacheKey);
      const prompt = [
        'You are FootyAI, a careful football match analyst.',
        `Write the full response in ${responseLanguage}.`,
        searchGroundingEnabled
          ? 'Use Google Search to research this specific upcoming or current fixture. Prefer official club, league, federation, and competition sources for schedules, lineups, injuries, and announcements; use reputable sports news sources for recent form and context. Check dates, prioritize current reports, and note disagreements between sources. Use only facts supported by search results or the ESPN data supplied below.'
          : 'Use the ESPN recent results and news supplied below as evidence. Do not invent standings, lineups, injuries, team form, news, statistics, or probabilities. State clearly when lineup or injury information was not available.',
        'Write a clear, match-specific analysis in the requested language, about 100–160 words. Use short paragraphs. Include the exact team names and exact recent records supplied below (for example 3W 1D 1L), and compare goals scored/conceded. Mention relevant news, whether lineups are confirmed, and confidence. Do not repeat phrases or claim equal chances without evidence.',
        'Choose an estimated final score for this match from 0 to 15 goals per team. If evidence is thin, still give a low-confidence estimate and say why; never present it as a fact. The server will append the score line, so do not repeat a score line in the analysis text.',
        'Return a JSON object with exactly these fields: analysis (a detailed, match-specific report in the requested language), homeGoals (integer), awayGoals (integer).',
        'This is for information and entertainment, not betting advice.',
        `League: ${fixture.league.trim()}`,
        `Home team: ${fixture.home.trim()}`,
        `Away team: ${fixture.away.trim()}`,
        `Supplied probabilities (home, draw, away): ${probabilities ? probabilities.join('%, ') + '%' : 'not supplied'}`,
        `Current match status and score, if available: ${typeof fixture.status === 'string' ? fixture.status.slice(0, 100) : 'not supplied'}; ${typeof fixture.score === 'string' ? fixture.score.slice(0, 30) : 'no score supplied'}`,
        `Additional verified data collected for this match:\n${dataContext}`,
      ].join('\n');

      if (!searchGroundingEnabled && ['auto', 'ollama'].includes(aiProvider)) {
        let localFailure = '';
        try {
          const localResponse = await fetch(`${ollamaBaseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(180_000),
            body: JSON.stringify({ model: ollamaModel, messages: [{ role: 'user', content: prompt }], stream: false, format: { type: 'object', properties: { analysis: { type: 'string' }, homeGoals: { type: 'integer' }, awayGoals: { type: 'integer' } }, required: ['analysis', 'homeGoals', 'awayGoals'] }, options: { temperature: 0.3, num_predict: 350 } }),
          });
          if (localResponse.ok) {
            const localData = await localResponse.json();
            const localText = localData.message?.content?.trim() || '';
            const localResult = parseModelObject(localText);
            const localAnalysis = isUsableAnalysis(localResult?.analysis) ? localResult.analysis.trim() : buildFallbackAnalysis();
            const localHomeGoals = validGoals(localResult?.homeGoals) ? localResult.homeGoals : fallbackHomeGoals;
            const localAwayGoals = validGoals(localResult?.awayGoals) ? localResult.awayGoals : fallbackAwayGoals;
            if (localAnalysis) {
              const result = { analysis: `${localAnalysis}\n\n${finalScoreLine(localHomeGoals, localAwayGoals)}`, provider: 'Ollama', model: ollamaModel, groundingUsed: false, sources: [], searchQueries: [] };
              aiCache.set(cacheKey, { body: result, expiresAt: Date.now() + AI_CACHE_TTL_MS });
              return finish(200, result);
            }
            localFailure = 'Ollama returned a response without a valid analysis and forecast score.';
          } else {
            localFailure = `Ollama returned HTTP ${localResponse.status}.`;
          }
        } catch (error) {
          localFailure = error.name === 'TimeoutError' ? 'The local model took too long to finish. Try again or use a smaller model.' : `Could not reach Ollama at ${ollamaBaseUrl}.`;
        }
        if (aiProvider === 'ollama') return finish(503, { errorCode: 'OLLAMA_REQUEST_FAILED', error: localFailure || `Could not complete the local ${ollamaModel} analysis.` });
      }

      if (!process.env.GEMINI_API_KEY) {
        return finish(503, { errorCode: 'GEMINI_API_KEY_MISSING', error: 'Gemini API key is missing. Add your Google AI Studio key to GEMINI_API_KEY in .env, then restart npm start.' });
      }

      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], ...(searchGroundingEnabled ? { tools: [{ google_search: {} }] } : {}), generationConfig: { temperature: 0.3, maxOutputTokens: 1200, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { analysis: { type: 'STRING' }, homeGoals: { type: 'INTEGER' }, awayGoals: { type: 'INTEGER' } }, required: ['analysis', 'homeGoals', 'awayGoals'] } } }),
      });
      if (!response.ok) {
        if ([400, 401, 403].includes(response.status)) {
          return finish(502, { error: 'Gemini rejected this key, model, or project access. Check the key and AI Studio project.' });
        }
        if (response.status === 429) {
          return finish(429, { errorCode: 'GEMINI_RATE_LIMIT', error: 'Gemini request limit reached. Check the model limits in Google AI Studio, then wait for the limit to reset or reduce request volume.' });
        }
        return finish(502, { error: `Gemini request failed (${response.status}). Please try again later.` });
      }
      const data = await response.json();
      const candidate = data.candidates?.[0];
      const modelResult = parseModelObject(candidate?.content?.parts?.map((part) => part.text || '').join('') || '');
      if (typeof modelResult?.analysis !== 'string' || !modelResult.analysis.trim() || !validGoals(modelResult.homeGoals) || !validGoals(modelResult.awayGoals)) return finish(502, { error: 'The AI returned an incomplete match analysis. Please try again.' });
      const analysis = `${modelResult.analysis.trim()}\n\n${finalScoreLine(modelResult.homeGoals, modelResult.awayGoals)}`;
      const grounding = candidate?.groundingMetadata || {};
      const sources = (grounding.groundingChunks || []).map((chunk) => chunk.web).filter((web) => web && typeof web.uri === 'string' && /^https:\/\//i.test(web.uri)).map((web) => ({ title: String(web.title || web.uri).slice(0, 180), url: web.uri }));
      const searchQueries = (grounding.webSearchQueries || []).filter((query) => typeof query === 'string' && query.trim()).slice(0, 8);
      const result = { analysis, provider: 'Gemini', model, groundingUsed: searchQueries.length > 0 || sources.length > 0, sources, searchQueries };
      aiCache.set(cacheKey, { body: result, expiresAt: Date.now() + AI_CACHE_TTL_MS });
      if (aiCache.size > MAX_AI_CACHE_ENTRIES) {
        const now = Date.now();
        for (const [key, entry] of aiCache) if (entry.expiresAt <= now || aiCache.size > MAX_AI_CACHE_ENTRIES) aiCache.delete(key);
      }
      return finish(200, result);
    } catch (error) {
      if (error instanceof SyntaxError) return finish(400, { error: 'Invalid request.' });
      return finish(502, { error: 'Could not reach Gemini. Check your internet connection and try again.' });
    }
  });
});

server.listen(port, host, () => console.log(`FootyAI ${isProduction ? 'production server' : 'local API bridge'} listening on http://${host}:${port} (model: ${model})`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
