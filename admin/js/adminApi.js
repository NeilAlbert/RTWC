/**
 * admin/js/adminApi.js: the only place the admin pages ask for data.
 *
 * Every call resolves to { ok, status, data, message, errors } and never throws.
 * - The requests are answered from Supabase by supabaseBackend.js, which keeps
 *   the paths and answers the Node server used, so the pages did not change.
 * - An expired session ends the session and opens the login page. The sign-in
 *   itself is the one exception: there a refusal means a wrong email or password.
 * - status is 0 when Supabase could not be reached.
 * - errors is the list of { field, message } for a rejected form.
 */
import { handle, enabledProviders, startOAuth, finishOAuth } from './supabaseBackend.js';

/** Builds "?a=1&b=2" from an object, leaving out empty values. */
export function query(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  });
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const api = {
  get: (path) => handle('GET', path),
  post: (path, body) => handle('POST', path, body),
  put: (path, body) => handle('PUT', path, body),
  patch: (path, body) => handle('PATCH', path, body),
  delete: (path) => handle('DELETE', path),
  /** Sends one file. formData is a FormData holding it in the field "image". */
  upload: (path, formData) => handle('POST', path, formData),
  /** The password is sent exactly as typed. */
  login: (email, password) => handle('POST', '/auth/login', { email, password }),
  /** Google and Apple sign-in: which are switched on, start one, finish one on the way back. */
  oauthProviders: () => enabledProviders(),
  startOAuth: (provider) => startOAuth(provider),
  finishOAuth: () => finishOAuth(),
};
