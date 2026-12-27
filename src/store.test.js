import { initialState, reducer } from './store';
import { messages, localeNames } from './i18n';

describe('language support', () => {
  test('provides complete UI copy for Armenian, Russian, and English', () => {
    expect(Object.keys(messages.hy)).toEqual(Object.keys(messages.en));
    expect(Object.keys(messages.ru)).toEqual(Object.keys(messages.en));
    expect(localeNames).toEqual({ en: 'English', hy: 'Հայերեն', ru: 'Русский' });
  });

  test('switches language and clears analysis written in the previous language', () => {
    const state = { ...initialState, language: 'hy', ai: { status: 'success', text: 'Հայերեն' } };
    const next = reducer(state, { type: 'language', value: 'ru' });
    expect(next.language).toBe('ru');
    expect(next.ai).toBeNull();
  });

  test('captures the selected language when an AI analysis starts', () => {
    const state = { ...initialState, language: 'ru' };
    const next = reducer(state, { type: 'ai-start', match: { id: 'match-1' } });
    expect(next.ai.language).toBe('ru');
    expect(next.ai.status).toBe('loading');
  });

  test('stores grounded citations with the completed analysis', () => {
    const state = reducer({ ...initialState, language: 'hy' }, { type: 'ai-start', match: { id: 'match-1' } });
    const next = reducer(state, {
      type: 'ai-success', id: 'match-1', text: 'Վերլուծություն', groundingUsed: true,
      sources: [{ title: 'Official league', url: 'https://example.org/fixture' }],
    });
    expect(next.ai.groundingUsed).toBe(true);
    expect(next.ai.sources).toHaveLength(1);
  });
});
