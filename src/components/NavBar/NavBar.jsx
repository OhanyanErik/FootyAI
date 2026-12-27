import { useState } from 'react';
import './NavBar.css';
import logo from '../../assets/photo/footyai-logo-transparent.png';

const links = [['home','/'],['liveScores','/live'],['predictions','/predictions'],['news','/news'],['leagues','/leagues']];
export default function NavBar({ path, go, t, language, setLanguage }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const languages = [['hy', 'Հայերեն'], ['ru', 'Русский'], ['en', 'English']];
  const navigate = (to) => { go(to); setMenuOpen(false); };
  return <header className="site-header"><nav className="nav-wrap wrap" aria-label="Main navigation">
    <button className="brand" onClick={() => navigate('/')} aria-label="FootyAI home"><img src={logo} alt="FootyAI"/></button>
    <button className="menu-toggle" onClick={() => setMenuOpen(!menuOpen)} aria-label={t('toggleMenu')} aria-expanded={menuOpen}>{menuOpen?'✕':'☰'}</button>
    <div className={`nav-links ${menuOpen?'open':''}`}>{links.map(([label,to])=><button key={to} className={path===to?'active':''} onClick={()=>navigate(to)}>{t(label)}</button>)}</div>
    <div className="nav-actions"><div className="language-picker"><button className="language-trigger" type="button" aria-label={`${t('language')}: ${language.toUpperCase()}`} aria-expanded={languageOpen} onClick={()=>setLanguageOpen(!languageOpen)}><span className="language-symbol" aria-hidden="true">◎</span><span>{language.toUpperCase()}</span><span className="language-chevron" aria-hidden="true">⌄</span></button>{languageOpen&&<div className="language-menu" role="menu" aria-label={t('language')}>{languages.map(([code,name])=><button type="button" role="menuitemradio" aria-checked={language===code} className={language===code?'selected':''} key={code} onClick={()=>{setLanguage(code);setLanguageOpen(false)}}><span>{name}</span><small>{code.toUpperCase()}</small>{language===code&&<b aria-hidden="true">✓</b>}</button>)}</div>}</div><button className="nav-search" aria-label={t('predictions')} onClick={()=>navigate('/predictions')}>⌕</button><button className="sign-in" onClick={()=>navigate('/predictions')}>{t('getStarted')} <span>↗</span></button></div>
  </nav></header>;
}
