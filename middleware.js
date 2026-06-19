import { rewrite, next } from '@vercel/edge';

export const config = {
  matcher: ['/', '/services/:slug*', '/areas/:slug*', '/guides/:slug*'],
};

export default function middleware(request) {
  const accept = (request.headers.get('accept') || '').toLowerCase();
  if (!accept.includes('text/markdown')) return next();

  const url = new URL(request.url);
  const p = url.pathname;

  if (p.endsWith('.md') || p.endsWith('.txt') || p.endsWith('.json') || p.endsWith('.xml')) {
    return next();
  }

  let mdPath;
  if (p === '/' || p === '') {
    mdPath = '/index.md';
  } else {
    mdPath = p.replace(/\/$/, '') + '.md';
  }

  const target = new URL(request.url);
  target.pathname = mdPath;
  return rewrite(target);
}
