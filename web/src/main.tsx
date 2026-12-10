import { StrictMode, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import 'leaflet/dist/leaflet.css';
import './styles.css';
import { App } from './App.tsx';

// Apply the saved theme before the first paint so dark mode does not flash light.
const savedTheme = localStorage.getItem('recordsift.theme') ?? 'system';
document.documentElement.dataset.theme = savedTheme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : savedTheme;

// Browser and demo builds (see docs/BROWSER.md) add a bar that says where the data is and offers to keep it.
// The condition is spelled out so the server build drops this branch and everything it imports.
declare const __RECORDSIFT_MODE__: 'server' | 'browser' | 'demo' | undefined;
let LocalBar: ComponentType | null = null;
if (typeof __RECORDSIFT_MODE__ !== 'undefined' && __RECORDSIFT_MODE__ !== 'server') {
  document.documentElement.dataset.local = __RECORDSIFT_MODE__;
  // The demo opens on a person, so the first thing on screen is a family rather than an empty state.
  if (__RECORDSIFT_MODE__ === 'demo' && !window.location.search) window.history.replaceState(null, '', `${window.location.pathname}?ds=demo&p=${encodeURIComponent('demo:I9')}&tab=checkup`);
  // Loaded before the first render so the app does not jump down when the bar arrives.
  LocalBar = (await import('./local/LocalBar.tsx')).default;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* First in the page, ahead of the bar that browser builds add, so it is the first thing Tab reaches. */}
    <a className="skip" href="#main">Skip to main view</a>
    {LocalBar && <LocalBar />}
    <App />
  </StrictMode>,
);
