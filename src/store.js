const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const savedLanguage = () => {
  try {
    const language = window.localStorage.getItem('footyai-language');
    return ['en', 'hy', 'ru'].includes(language) ? language : 'hy';
  } catch { return 'hy'; }
};

export const initialState = { path: window.location.pathname, language: savedLanguage(), league: 'All leagues', query: '', ai: null, matches: [], competitions: [], fixturesStatus: 'loading', fixturesError: '', selectedDate: localDate(), refreshToken: 0, news: [], newsStatus: 'idle', newsError: '', newsUpdatedAt: '', newsWeekStart: '', newsRefreshToken: 0 };

export function reducer(state, action) {
  switch (action.type) {
    case 'navigate': return { ...state, path: action.path };
    case 'language': return { ...state, language: action.value, ai: null };
    case 'league': return { ...state, league: action.value };
    case 'search': return { ...state, query: action.value };
    case 'date': return { ...state, selectedDate: action.value, league: 'All leagues', query: '', refreshToken: state.refreshToken + 1, fixturesStatus: 'loading', fixturesError: '', ai: null };
    case 'fixtures-loading': return { ...state, fixturesStatus: 'loading', fixturesError: '' };
    case 'fixtures-success': return { ...state, fixturesStatus: 'success', fixturesError: '', matches: action.matches, competitions: action.competitions || [] };
    case 'fixtures-error': return { ...state, fixturesStatus: 'error', fixturesError: action.error };
    case 'news-loading': return { ...state, newsStatus: 'loading', newsError: '' };
    case 'news-success': return { ...state, newsStatus: 'success', newsError: '', news: action.articles, newsUpdatedAt: action.updatedAt, newsWeekStart: action.weekStart };
    case 'news-error': return { ...state, newsStatus: 'error', newsError: action.error };
    case 'news-refresh': return { ...state, newsRefreshToken: state.newsRefreshToken + 1 };
    case 'ai-start': return { ...state, ai: { match: action.match, language: state.language, status: 'loading', text: '', sources: [], groundingUsed: false, provider: '' } };
    case 'ai-success': return state.ai?.match.id === action.id ? { ...state, ai: { ...state.ai, status: 'success', text: action.text, sources: action.sources || [], groundingUsed: Boolean(action.groundingUsed), provider: action.provider || 'Gemini', model: action.model || '' } } : state;
    case 'ai-error': return state.ai?.match.id === action.id ? { ...state, ai: { ...state.ai, status: 'error', text: action.text } } : state;
    default: return state;
  }
}
