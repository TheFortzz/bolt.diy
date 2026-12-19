import { useStore } from '@nanostores/react';
import type { LinksFunction } from '@remix-run/cloudflare';
import { Links, Meta, Outlet, Scripts, ScrollRestoration } from '@remix-run/react';
import tailwindReset from '@unocss/reset/tailwind-compat.css?url';
import { kTheme, themeStore, type Theme } from './lib/stores/theme';
import { stripIndents } from './utils/stripIndent';
import { createHead } from 'remix-island';
import { useEffect } from 'react';

import reactToastifyStyles from 'react-toastify/dist/ReactToastify.css?url';
import globalStyles from './styles/index.scss?url';
import xtermStyles from '@xterm/xterm/css/xterm.css?url';

import 'virtual:uno.css';

export const links: LinksFunction = () => [
  {
    rel: 'icon',
    href: '/thefortzicon.png',
    type: 'image/png',
  },
  {
    rel: 'shortcut icon',
    href: '/thefortzicon.png',
    type: 'image/png',
  },
  {
    rel: 'apple-touch-icon',
    href: '/thefortzicon.png',
  },
  /* Start-hub art: tiny WebPs, fetched with the document instead of after
     hydration, which is when the hub cards render. */
  { rel: 'preload', as: 'image', href: '/studio-cards/upload-game.webp', type: 'image/webp' },
  { rel: 'preload', as: 'image', href: '/studio-cards/build-here.webp', type: 'image/webp' },
  { rel: 'preload', as: 'image', href: '/studio-cards/cli.webp', type: 'image/webp' },
  { rel: 'stylesheet', href: reactToastifyStyles },
  { rel: 'stylesheet', href: tailwindReset },
  { rel: 'stylesheet', href: globalStyles },
  { rel: 'stylesheet', href: xtermStyles },
  {
    rel: 'preconnect',
    href: 'https://fonts.googleapis.com',
  },
  {
    rel: 'preconnect',
    href: 'https://fonts.gstatic.com',
    crossOrigin: 'anonymous',
  },
  {
    rel: 'stylesheet',
    href: 'https://fonts.googleapis.com/css2?family=Anton&family=Bebas+Neue&family=Inter:wght@400;500;600;700&family=Lilita+One&family=Luckiest+Guy&family=Outfit:wght@400;500;600;700;800;900&family=Syne:wght@700;800;900&display=swap',
  },
];

const inlineThemeCode = stripIndents`
  try {
    if (typeof console !== 'undefined' && console.warn) {
      var _origWarn = console.warn;
      console.warn = function() {
        var msg = arguments[0] || '';
        if (typeof msg === 'string' && (
          msg.indexOf('Appwrite is using localStorage') !== -1 ||
          msg.indexOf('React Router Future Flag Warning') !== -1 ||
          msg.indexOf('was preloaded using link preload') !== -1 ||
          msg.indexOf('[Contextify]') !== -1
        )) return;
        return _origWarn.apply(console, arguments);
      };
    }
  } catch (e) {}

  setTutorialKitTheme();

  function setTutorialKitTheme() {
    let theme = localStorage.getItem('bolt_theme');

    if (!theme) {
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    document.querySelector('html')?.setAttribute('data-theme', theme);
  }
`;

export const Head = createHead(() => (
  <>
    <meta charSet="utf-8" />
    {/*
     * Keep browsers and translation tools from editing the server-rendered
     * DOM before React hydrates. Translated text nodes caused React #418/#425
     * hydration errors and forced a full client re-render on first load.
     */}
    <meta name="google" content="notranslate" />
    <meta name="robots" content="notranslate" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <Meta />
    <Links />
    <script dangerouslySetInnerHTML={{ __html: inlineThemeCode }} />
  </>
));

export function Layout({ children }: { children: React.ReactNode }) {
  const theme = useStore(themeStore);

  useEffect(() => {
    let nextTheme: Theme = theme;
    try {
      const savedTheme = localStorage.getItem(kTheme);
      const htmlTheme = document.documentElement.getAttribute('data-theme');
      if (savedTheme === 'dark' || savedTheme === 'light') nextTheme = savedTheme;
      else if (htmlTheme === 'dark' || htmlTheme === 'light') nextTheme = htmlTheme;
    } catch {
      /* retain the shared SSR default */
    }
    if (themeStore.get() !== nextTheme) themeStore.set(nextTheme);
    document.documentElement.setAttribute('data-theme', nextTheme);
  }, [theme]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.parent || window.parent === window) return;

    const requestParentSync = () => {
      if (document.visibilityState === 'hidden') return;
      try {
        window.parent.postMessage({ type: 'thefortz-studio-resume' }, '*');
        window.parent.postMessage({ type: 'thefortz-auth-request' }, '*');
        window.parent.postMessage(
          { type: 'thefortz-studio-ping', requestId: `resume-${Date.now()}` },
          '*',
        );
      } catch (error) {
        console.warn('[Studio bridge] Parent sync request failed:', error);
      }
    };

    window.parent.postMessage({ type: 'thefortz-studio-ready' }, '*');
    requestParentSync();
    const heartbeat = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      try {
        window.parent.postMessage(
          { type: 'thefortz-studio-ping', requestId: `heartbeat-${Date.now()}` },
          '*',
        );
      } catch {
        /* the next online/focus event retries the handshake */
      }
    }, 30_000);
    window.addEventListener('focus', requestParentSync);
    window.addEventListener('online', requestParentSync);
    window.addEventListener('pageshow', requestParentSync);
    document.addEventListener('visibilitychange', requestParentSync);

    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('focus', requestParentSync);
      window.removeEventListener('online', requestParentSync);
      window.removeEventListener('pageshow', requestParentSync);
      document.removeEventListener('visibilitychange', requestParentSync);
    };
  }, []);

  return (
    <>
      {children}
      <ScrollRestoration />
      <Scripts />
    </>
  );
}

export default function App() {
  return <Outlet />;
}
