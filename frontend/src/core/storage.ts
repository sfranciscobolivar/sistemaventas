const LS_TOKEN = "token";
const LS_USER = "session_user";

export function saveToken(token: string) {
  localStorage.setItem(LS_TOKEN, token);
}
export function loadToken(): string | null {
  return localStorage.getItem(LS_TOKEN);
}
export function clearToken() {
  localStorage.removeItem(LS_TOKEN);
}

export function saveUser(user: unknown) {
  localStorage.setItem(LS_USER, JSON.stringify(user));
}
export function loadUser<T>(): T | null {
  const raw = localStorage.getItem(LS_USER);
  return raw ? (JSON.parse(raw) as T) : null;
}
export function clearUser() {
  localStorage.removeItem(LS_USER);
}