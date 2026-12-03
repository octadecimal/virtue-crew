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
