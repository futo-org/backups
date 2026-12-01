export const LOGIN_URL = '/api/auth/oidc/login';
export const LOGOUT_URL = '/api/auth/logout';

export const redirectToLogin = () => {
  globalThis.location.assign(LOGIN_URL);
};
