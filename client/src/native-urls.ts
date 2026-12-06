export const publicWebsite = 'https://www.virtue-crew.com';
export const debugBackend = 'http://localhost:38473';

export function appUrls(browserOrigin: string, android: boolean, backend = publicWebsite) {
  if (android) {
    let url: URL;
    try {
      url = new URL(backend);
    } catch {
      throw new Error('Invalid Android backend origin.');
    }
    if (backend !== url.origin || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && url.hostname === 'localhost' && browserOrigin === 'http://localhost'))) {
      throw new Error('Invalid Android backend origin.');
    }
  }
  const apiOrigin = android ? backend : undefined;
  return {
    apiOrigin,
    api: (path: string) => (apiOrigin ?? '') + path,
    photo: (path: string) => path.startsWith('/api/') ? (apiOrigin ?? '') + path : path,
    share: (path: string) => {
      if (!/^\/(?![\/\\])/.test(path) || /[\u0000-\u0020]/.test(path)) throw new Error('Invalid share path.');
      return new URL(path, android ? publicWebsite : browserOrigin).href;
    },
  };
}

export function androidBackAction(canGoBack: boolean, index: unknown) {
  return canGoBack && typeof index === 'number' && index > 0 ? 'back' : 'minimize';
}

export function chatMessageId(search: string) {
  const values = new URLSearchParams(search).getAll('message');
  if (values.length === 0) return null;
  if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0])) return undefined;
  const id = Number(values[0]);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function androidAppLink(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return undefined;
  }
  const path = url.pathname;
  const route = path + url.search;
  // Require the original path as well as the parsed origin, since URL normalizes dots, backslashes and whitespace.
  if (url.origin !== publicWebsite || (input !== `${publicWebsite}${route}` && input !== `${publicWebsite}:443${route}`)) return undefined;
  const peerId = /^\/chat\/dm\/([1-9][0-9]*)$/.exec(path)?.[1];
  if (path === '/chat' || path === '/chat/announcements' || Number.isSafeInteger(Number(peerId))) {
    const messageId = chatMessageId(url.search);
    return !url.search || (messageId != null && url.search === `?message=${messageId}`) ? route : undefined;
  }
  if (url.search) return undefined;
  if (/^\/(?:join|reset)\/[A-Za-z0-9_-]{43}$/.test(path)) return path;
  const id = /^\/meetups(?:\/anyone-free)?\/([1-9][0-9]*)$/.exec(path)?.[1];
  return Number.isSafeInteger(Number(id)) ? path : undefined;
}
