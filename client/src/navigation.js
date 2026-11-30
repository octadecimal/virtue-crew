const protectedPath = /^\/(?:meetups(?:\/(?:new|[0-9]+))?|free-time|crew(?:\/[1-9][0-9]*)?|chat(?:\/dm\/[1-9][0-9]*)?|profile|admin(?:\/(?:invites|members|users|changelog|developer))?)?\/?$/i;

export function signInDestination(params, member) {
  const landing = member.hasEditedProfile ? '/' : '/profile';
  const next = params?.get('next');
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\x00-\x1f]/.test(next)) return landing;

  const base = 'https://virtue-crew.invalid';
  const url = new URL(next, base);
  const destination = url.pathname + url.search + url.hash;
  return destination !== '/' && url.origin === base && protectedPath.test(url.pathname) ? destination : landing;
}
