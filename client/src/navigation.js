const protectedPath = /^\/(?:meetups(?:\/(?:new|[0-9]+))?|free-time|crew(?:\/[1-9][0-9]*)?|chat(?:\/dm\/[1-9][0-9]*)?|profile|setup|admin(?:\/(?:invites|members|users|changelog|developer))?)?\/?$/i;

function protectedDestination(next) {
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\x00-\x1f]/.test(next)) return null;

  const base = 'https://virtue-crew.invalid';
  const url = new URL(next, base);
  const destination = url.pathname + url.search + url.hash;
  return destination !== '/' && url.origin === base && protectedPath.test(url.pathname) ? destination : null;
}

export function signInDestination(params, member) {
  const destination = protectedDestination(params?.get('next'));
  if (member.setupRequired && !/^\/setup\/?(?:[?#]|$)/i.test(destination ?? '')) {
    return destination ? '/setup?' + new URLSearchParams({ next: destination }) : '/setup';
  }
  return destination ?? (member.hasEditedProfile ? '/' : '/profile');
}

export function setupDestination(params, member) {
  const destination = protectedDestination(params.get('next'));
  if (destination && !/^\/(?:setup|meetups)\/?(?:[?#]|$)/i.test(destination)) return destination;
  return member.setupSkippedFreeTime ? '/crew' : '/';
}
