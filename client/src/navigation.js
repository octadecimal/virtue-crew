const protectedPath = /^\/(?:meetups(?:\/(?:new|[0-9]+))?|free-time|crew|profile|admin(?:\/(?:invites|members|users|developer))?)?\/?$/i;

export function signInDestination(params) {
  const next = params.get('next');
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\x00-\x1f]/.test(next)) return '/';

  const base = 'https://virtue-crew.invalid';
  const url = new URL(next, base);
  return url.origin === base && protectedPath.test(url.pathname)
    ? url.pathname + url.search + url.hash
    : '/';
}
