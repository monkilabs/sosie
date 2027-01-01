/** A path on this site, from its root: url('docs/') is /docs/. */
export function url(path = ''): string {
  return import.meta.env.BASE_URL.replace(/\/?$/, '/') + path.replace(/^\//, '');
}

export const REPO = 'https://github.com/monkilabs/sosie';
export const NPM = 'https://www.npmjs.com/package/@sosie/cli';
