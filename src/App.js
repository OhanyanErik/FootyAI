import { useCallback, useEffect, useReducer, useState } from 'react';
import NavBar from './components/NavBar/NavBar';
import { initialState, reducer } from './store';
import { messages, leagueTranslations } from './i18n';
import './App.css';

function LogoMark({ src, name, className = 'team-logo' }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) return <img className={className} src={src} alt={`${name} logo`} loading="lazy" onError={() => setFailed(true)} />;
  return <span className={`${className} logo-fallback`} aria-label={`${name} initials`}>{name?.trim().slice(0, 1) || '?'}</span>;
}

function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const t = useCallback((key, values = {}) => {
    if (key === 'analysisTitle' && state.ai?.provider === 'Ollama') key = 'ollamaAnalysis';
    let value = messages[state.language]?.[key] || messages.en[key] || key;
    return value.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
  }, [state.ai?.provider, state.language]);
  const matches = state.matches;
  const leagues = ['All leagues', ...Array.from(new Set(matches.map((match) => match.league))).sort((a, b) => a.localeCompare(b))];
  const leagueCards = state.competitions.filter((competition) => competition.name?.toLowerCase().includes(state.query.toLowerCase()));
  useEffect(() => {
    const onPop = () => dispatch({ type: 'navigate', path: window.location.pathname });
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    try { window.localStorage.setItem('footyai-language', state.language); } catch {}
  }, [state.language]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      dispatch({ type: 'fixtures-loading' });
      try {
        const response = await fetch(`/api/fixtures?date=${encodeURIComponent(state.selectedDate)}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load fixtures.');
        if (!cancelled) dispatch({ type: 'fixtures-success', matches: data.matches || [], competitions: data.competitions || [] });
      } catch (error) {
        if (!cancelled) dispatch({ type: 'fixtures-error', error: error.message });
      }
    };
    load();
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const refresh = state.selectedDate === todayKey ? window.setInterval(load, 5 * 60 * 1000) : null;
    return () => { cancelled = true; if (refresh) window.clearInterval(refresh); };
  }, [state.selectedDate, state.refreshToken]);
  useEffect(() => {
    if (state.path !== '/' && state.path !== '/news') return undefined;
    let cancelled = false;
    const loadNews = async (force = false) => {
      dispatch({ type: 'news-loading' });
      try {
        const response = await fetch(`/api/news${force ? '?refresh=1' : ''}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load football news.');
        if (!cancelled) dispatch({ type: 'news-success', articles: data.articles || [], updatedAt: data.updatedAt, weekStart: data.weekStart });
      } catch (error) {
        if (!cancelled) dispatch({ type: 'news-error', error: error.message });
      }
    };
    loadNews(state.newsRefreshToken > 0);
    const refresh = window.setInterval(() => loadNews(), 30 * 60 * 1000);
    return () => { cancelled = true; window.clearInterval(refresh); };
  }, [state.path, state.newsRefreshToken]);
  useEffect(() => {
    const current = state.ai;
    if (!current || current.status !== 'loading') return undefined;
    const controller = new AbortController();
    async function analyze() {
      try {
        const response = await fetch('/api/predict', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ home: current.match.home, away: current.match.away, homeTeamId: current.match.homeTeamId, awayTeamId: current.match.awayTeamId, league: current.match.league, leagueSlug: current.match.leagueSlug, odds: current.match.odds, insight: current.match.insight, status: current.match.status, completed: current.match.completed, homeScore: current.match.homeScore, awayScore: current.match.awayScore, score: current.match.homeScore === null ? '' : `${current.match.homeScore} – ${current.match.awayScore}`, language: current.language }),
        });
        let data;
        try {
          data = await response.json();
        } catch {
          throw new Error('The AI service returned an unreadable response.');
        }
        if (!response.ok) throw new Error(data.errorCode === 'GEMINI_RATE_LIMIT' ? messages[current.language]?.geminiRateLimit || messages.en.geminiRateLimit : data.error || 'The AI request could not be completed.');
        dispatch({ type: 'ai-success', id: current.match.id, text: data.analysis, sources: data.sources, groundingUsed: data.groundingUsed, provider: data.provider, model: data.model });
      } catch (error) {
        if (error.name !== 'AbortError') dispatch({ type: 'ai-error', id: current.match.id, text: error.message });
      }
    }
    analyze();
    return () => controller.abort();
  }, [state.ai]);
  const go = (path) => {
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    dispatch({ type: 'navigate', path }); window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const selectedLeague = leagues.includes(state.league) ? state.league : 'All leagues';
  const filtered = matches.filter((m) => (selectedLeague === 'All leagues' || m.league === selectedLeague) && `${m.home} ${m.away} ${m.league}`.toLowerCase().includes(state.query.toLowerCase()));
  const today = new Date();
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  const locale = { en: 'en-US', hy: 'hy-AM', ru: 'ru-RU' }[state.language];
  const dateValue = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const timeLabel = (iso) => new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const dateLabel = state.selectedDate === dateValue(today) ? t('today') : state.selectedDate === dateValue(tomorrow) ? t('tomorrow') : new Date(`${state.selectedDate}T12:00:00`).toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' });
  const newsWeekLabel = state.newsWeekStart ? (() => {
    const start = new Date(`${state.newsWeekStart}T12:00:00`);
    const end = new Date(start); end.setDate(end.getDate() + 6);
    return `${start.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString(locale, { month: 'short', day: 'numeric' })}`;
  })() : t('thisWeek');
  const newsTime = (published) => new Date(published).toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const leagueLabel = (name) => leagueTranslations[state.language]?.[name] || name;
  const leagueLogo = (name) => state.competitions.find((competition) => competition.name === name || competition.league === name || competition.name?.toLowerCase().includes(name.toLowerCase()))?.logo;
  const statusLabel = (match) => match.live ? t('live') : match.completed ? t('finished') : /scheduled|upcoming/i.test(match.status) ? t('scheduled') : match.status;
  const page = state.path.replace(/\/$/, '') || '/';
  const title = { '/predictions': t('predictions'), '/live': t('liveScores'), '/news': t('weeklyNews'), '/leagues': t('exploreLeagues') }[page];
  useEffect(() => {
    const localeCode = { en: 'en', hy: 'hy-AM', ru: 'ru' }[state.language] || 'hy-AM';
    document.documentElement.lang = localeCode;
    document.title = `${title || 'FootyAI'} | FootyAI`;
    const description = document.querySelector('meta[name="description"]');
    if (description) description.content = state.language === 'hy'
      ? 'FootyAI-ի ֆուտբոլային խաղերի կանխատեսումներ, վերջին արդյունքների վերլուծություն և ուղիղ հաշիվներ։'
      : state.language === 'ru'
        ? 'Прогнозы футбольных матчей FootyAI, анализ последних результатов и счёт в реальном времени.'
        : 'FootyAI football match predictions, recent results analysis and live scores.';
  }, [state.language, state.path, t, title]);
  return <div className="app-shell">
    <NavBar path={page} go={go} t={t} language={state.language} setLanguage={(value) => dispatch({ type: 'language', value })} />
    <main>
      {page === '/' ? <>
        <section className="hero wrap">
          <div className="hero-copy"><div className="eyebrow"><span className="pulse" /> {t('eyebrow')}</div>
            <h1>{t('heroFirst')}<br /><span>{t('heroSecond')}</span></h1>
            <p>{t('heroCopy1')}<br className="desktop-break" /> {t('heroCopy2')}</p>
            <div className="hero-actions"><button className="button primary" onClick={() => go('/predictions')}>{t('explorePredictions')} <span>↗</span></button><button className="button secondary" onClick={() => go('/live')}>{t('todaysFixtures')} <span>→</span></button></div>
            <div className="hero-metrics"><div><b>1<span>X2</span></b><small>{t('matchForecasts')}</small></div><i /><div><b>AI</b><small>{t('aiMatchAnalysis')}</small></div><i /><div><b>Free</b><small>{t('tierLimits')}</small></div></div>
          </div>
          <div className="hero-art"><img className="hero-photo" src="/hero-football.png" alt="Footballer striking a ball on the pitch" fetchPriority="high"/><div className="hero-photo-shade"/><div className="match-chip"><span className="live-dot"/> {t('matchday')} <b>AI</b></div><div className="analysis-chip"><span>✳</span><div><b>{t('geminiAnalysis')}</b><small>{t('liveFixtureDetails')}</small></div></div></div>
        </section>
        <section className="wrap content-grid home-grid">
          <div className="section-heading"><div><div className="eyebrow">{t('liveSchedule')}</div><h2>{t('fixturesFor',{date:dateLabel.toLowerCase()})}</h2></div><button className="text-link" onClick={() => go('/live')}>{t('allMatches')} <span>↗</span></button></div>
          <div className="dashboard-grid">
            <article className="panel scores-panel"><div className="panel-head"><div><span className="panel-icon">◉</span><h3>{t('matches')}</h3></div><span className="subtle-label">{state.fixturesStatus === 'loading' ? t('updating') : t('espnFixtures')}</span></div><div className="score-list">{matches.slice(0, 3).map(m => <div className="score-row" key={m.id}><div className="score-teams"><span><LogoMark src={m.homeLogo} name={m.home}/>{m.home}</span><span><LogoMark src={m.awayLogo} name={m.away}/>{m.away}</span></div><div className="score-numbers"><b>{m.homeScore === null ? timeLabel(m.kickoff) : `${m.homeScore} – ${m.awayScore}`}</b><small>{statusLabel(m)}</small></div></div>)}{!matches.length && <p className="home-fixture-empty">{state.fixturesStatus === 'loading' ? t('loadingFixtures') : state.fixturesError || t('noFixturesToday')}</p>}</div><button className="panel-link" onClick={() => go('/live')}>{t('viewAllFixtures')} <span>→</span></button></article>
            <article className="panel prediction-panel"><div className="panel-head"><div><span className="panel-icon">✳</span><h3>{t('aiMatchAnalysis')}</h3></div><span className="subtle-label">{t('today')}</span></div><div className="featured-match"><div className="fixture"><span>{matches[0]?.home || t('chooseMatch')}</span><small>VS</small><span>{matches[0]?.away || t('fromFixtures')}</span></div><p>{matches[0] ? `${leagueLabel(matches[0].league)} · ${timeLabel(matches[0].kickoff)}` : t('liveMatchSchedule')}</p></div><div className="ai-note"><span>✳</span> {t('aiNote')}</div><button className="panel-link" onClick={() => go('/predictions')}>{t('viewTodaysMatches')} <span>→</span></button></article>
            <article className="panel leagues-panel"><div className="panel-head"><div><span className="panel-icon">⌘</span><h3>{t('topLeagues')}</h3></div><button className="dots" onClick={() => go('/leagues')} aria-label={t('exploreLeagues')}>···</button></div>{['Premier League','La Liga','Champions League'].map((name)=><button className="league-row" key={name} onClick={() => { dispatch({type:'league',value:name === 'Champions League' ? 'All leagues' : name}); go('/predictions'); }}><LogoMark className="league-logo" src={leagueLogo(name)} name={name}/><span><b>{leagueLabel(name)}</b><small>{t('currentFixtures')}</small></span><span className="chevron">↗</span></button>)}<button className="panel-link" onClick={() => go('/leagues')}>{t('viewAllLeagues')} <span>→</span></button></article>
            <article className="panel news-panel"><div className="panel-head"><div><span className="panel-icon">◷</span><h3>{t('latestNews')}</h3></div><span className="subtle-label">{t('thisWeek')}</span></div>{state.news.slice(0, 3).map((item)=><button className="news-row" key={item.id} onClick={() => go('/news')}><span className="news-thumb">{item.image?<img src={item.image} alt="" loading="lazy"/>:<span className="news-placeholder">⚽</span>}</span><span className="news-copy"><small>{leagueLabel(item.league)}</small><b>{item.headline}</b><i>{newsTime(item.published)}</i></span><span className="chevron">↗</span></button>)}{!state.news.length&&<p className="home-fixture-empty">{state.newsStatus==='loading'?t('loadingStories'):state.newsError||t('noNewsWeek')}</p>}<button className="panel-link" onClick={() => go('/news')}>{t('viewWeeksNews')} <span>→</span></button></article>
          </div>
          <div className="join-banner"><div><span className="join-mark">✳</span><span>{t('forLove')}<br/><b>{t('betterInsight')}</b></span></div><button className="button primary" onClick={() => go('/predictions')}>{t('explorePredictions')} <span>→</span></button></div>
        </section>
      </> : <section className="wrap inner-page"><div className="eyebrow">FOOTYAI · {t('matchCenter')}</div><div className="section-heading"><div><h1>{title || t('matchCenter')}</h1><p className="page-intro">{page === '/news' ? t('introNews',{week:newsWeekLabel}) : page === '/leagues' ? t('introLeagues') : t('introFixtures')}</p></div></div>
        {page === '/news' ? <><div className="news-week-bar"><div><span className="news-live-dot"/> {t('thisWeek')} <b>{newsWeekLabel}</b><small>{state.newsUpdatedAt?t('updated',{date:newsTime(state.newsUpdatedAt)}):t('checkingStories')}</small></div><button className="news-refresh" onClick={()=>dispatch({type:'news-refresh'})} disabled={state.newsStatus==='loading'}>{state.newsStatus==='loading'?t('updatingNews'):t('refreshNews')}</button></div>{state.newsError&&<div className="panel empty-state fixture-error">{state.newsError}<button onClick={()=>dispatch({type:'news-refresh'})}>{t('tryAgain')}</button></div>}{state.newsStatus==='loading'&&!state.news.length?<div className="panel empty-state">{t('loadingWeeklyNews')}</div>:<div className="news-feed">{state.news.map((item,index)=><article className={`news-story ${index===0?'featured':''}`} key={item.id}><a href={item.url} target="_blank" rel="noreferrer"><div className="news-photo">{item.image?<img src={item.image} alt="" loading="lazy"/>:<div className="news-placeholder">FOOTBALL<br/>NEWS</div>}<span>{leagueLabel(item.league)}</span></div><div className="news-story-copy"><div className="news-meta"><span>{leagueLabel(item.league)}</span><time dateTime={item.published}>{newsTime(item.published)}</time></div><h2>{item.headline}</h2>{item.description&&<p>{item.description}</p>}<b className="news-read">{t('readStory')} <span>↗</span></b></div></a></article>)}</div>}{state.newsStatus==='success'&&!state.news.length&&<div className="panel empty-state">{t('noStories')}</div>}</> : page === '/leagues' ? <><div className="league-directory-head"><label className="search-field"><span>⌕</span><input value={state.query} onChange={e=>dispatch({type:'search',value:e.target.value})} placeholder={t('searchLeagues')} /></label><small>{t('leaguesAvailable',{count:leagueCards.length})}</small></div>{state.fixturesStatus==='loading'&&!state.competitions.length?<div className="panel empty-state">{t('loadingLeagues')}</div>:<div className="league-cards">{leagueCards.map((competition)=><button className="panel league-card" key={competition.id} onClick={()=>{dispatch({type:'league',value:competition.name});go('/predictions')}}><LogoMark className="league-logo large" src={competition.logo} name={competition.name}/><b>{leagueLabel(competition.name)}</b><small>{competition.country || t('international')} · {t('viewMatches')} →</small></button>)}</div>}</> : <><div className="date-picker"><div><b>{dateLabel}</b><small>{state.fixturesStatus === 'loading' ? t('updatingNews') : t('selectDate')}</small></div><button className="date-shortcut" onClick={()=>dispatch({type:'date',value:dateValue(today)})}>{t('today')}</button><button className="date-shortcut" onClick={()=>dispatch({type:'date',value:dateValue(tomorrow)})}>{t('tomorrow')}</button><input aria-label={t('selectDate')} type="date" value={state.selectedDate} onChange={e=>e.target.value&&dispatch({type:'date',value:e.target.value})}/></div><div className="filters"><div className="league-tabs">{leagues.map(l=><button key={l} className={selectedLeague===l?'selected':''} onClick={()=>dispatch({type:'league',value:l})}>{l==='All leagues'?t('allLeagues'):leagueLabel(l)}</button>)}</div><label className="search-field"><span>⌕</span><input value={state.query} onChange={e=>dispatch({type:'search',value:e.target.value})} placeholder={t('searchTeams')} /></label></div>{state.fixturesError && <div className="panel empty-state fixture-error">{state.fixturesError} <button onClick={()=>dispatch({type:'date',value:state.selectedDate})}>{t('retry')}</button></div>}{state.fixturesStatus==='loading' && !matches.length ? <div className="panel empty-state">{t('loadingDay',{date:dateLabel.toLowerCase()})}</div> : <div className="match-grid">{filtered.map(m=><article className="panel match-card" key={m.id}><div className="match-top"><span className="match-league"><LogoMark className="match-league-logo" src={m.leagueLogo} name={m.league}/>{leagueLabel(m.league)}</span><span className={m.live?'live-match':''}>{m.live&&<i/>}{statusLabel(m)}</span></div><div className="match-clubs"><div><LogoMark src={m.homeLogo} name={m.home}/><b>{m.home}</b></div><strong>{m.homeScore === null ? <small>{timeLabel(m.kickoff)}</small> : `${m.homeScore} – ${m.awayScore}`}</strong><div><LogoMark src={m.awayLogo} name={m.away}/><b>{m.away}</b></div></div><div className="card-divider"/><p className="match-insight">{t('fixtureNote')}</p><small className="demo-label">{t('fixtureSource')}</small><button className="ai-button" disabled={state.ai?.match.id===m.id&&state.ai.status==='loading'} onClick={()=>dispatch({type:'ai-start',match:{...m,odds:null,insight:'Fixture details only. No team form, injury, or news data is supplied.'}})}>{state.ai?.match.id===m.id&&state.ai.status==='loading'?t('analyzing'):t('analyze')}</button>{state.ai?.match.id===m.id&&<div className={`ai-result ${state.ai.status}`} aria-live="polite">{state.ai.status==='loading'?<span className="ai-loading"><i/> {t('askingGemini')}</span>:<><b>{state.ai.status==='error'?t('analysisErrorTitle'):state.ai.provider==='Ollama'?t('ollamaAnalysis'):t('analysisTitle')}</b><p>{state.ai.text}</p>{state.ai.sources?.length > 0 && <div className="grounding-sources"><strong>{t("sources")}</strong><ul>{state.ai.sources.map((source, index) => <li key={index}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>)}</ul></div>}</>}</div>}</article>)}</div>}{!state.fixturesError&&state.fixturesStatus!=='loading'&&filtered.length===0&&<div className="panel empty-state">{t('noMatchesFor',{date:dateLabel.toLowerCase()})}</div>}</>}
      </section>}
    </main>
    <footer className="wrap footer"><img src={require('./assets/photo/footyai-logo-transparent.png')} alt="FootyAI"/><span>{t('footerTagline')}</span><small>© 2026 FootyAI · {t('footerNote')}</small></footer>
  </div>;
}
export default App;
