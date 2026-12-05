const protectedPath = /^\/(?:meetups(?:\/(?:new|[0-9]+))?|free-time|crew(?:\/(?:[1-9][0-9]*|about|code|feedback))?|chat(?:\/(?:announcements|dm\/[1-9][0-9]*))?|profile|privacy|terms|setup|admin(?:\/(?:invites|actions|members|users|activity|reports|changelog|developer))?)?\/?$/i;

function protectedDestination(next: string | null | undefined) {
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\x00-\x1f]/.test(next)) return null;

  const base = 'https://virtue-crew.invalid';
  const url = new URL(next, base);
  const destination = url.pathname + url.search + url.hash;
  return destination !== '/' && url.origin === base && protectedPath.test(url.pathname) ? destination : null;
}

export function setupRedirect(next: string | null | undefined) {
  const destination = protectedDestination(next);
  if (/^\/setup\/?(?:[?#]|$)/i.test(destination ?? '')) return null;
  return destination ? '/setup?' + new URLSearchParams({ next: destination }) : '/setup';
}

interface SignInMember {
  setupRequired?: boolean;
  setupOnNextOpen?: boolean;
  hasEditedProfile?: boolean;
}

export function signInDestination(params: URLSearchParams | null | undefined, member: SignInMember) {
  const next = params?.get('next');
  const startSetup = (member.setupRequired || member.setupOnNextOpen) && setupRedirect(next);
  if (startSetup) return startSetup;
  const destination = protectedDestination(next);
  return destination ?? (member.hasEditedProfile ? '/' : '/profile');
}

export function setupDestination(params: URLSearchParams) {
  const to = protectedDestination(params.get('next'));
  if (!to || /^\/(?:setup|meetups)\/?(?:[?#]|$)/i.test(to) || /^\/meetups\/0+\/?(?:[?#]|$)/i.test(to)) return null;
  return {
    to,
    isMeetup: /^\/meetups\/[0-9]+\/?(?:[?#]|$)/i.test(to),
  };
}

export function revealNavigationLink(link: HTMLElement) {
  const nav = link.parentElement;
  if (!nav) return;
  const left = link.offsetLeft;
  const right = left + link.offsetWidth;
  if (left < nav.scrollLeft) nav.scrollLeft = left;
  else if (right > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right - nav.clientWidth;
}
