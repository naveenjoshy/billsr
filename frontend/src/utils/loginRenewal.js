// True only when the server says the login is gone (401). A network drop is not a logout.
export function isSessionGone(err) {
  return err?.response?.status === 401
}
