// Calls onIdle once nobody has used the app for limitMs. The last use is kept in storage, so all open tabs share it.
export const IDLE_LIMIT_MS = 10 * 60 * 1000
// Agents work where the signal drops, and cannot sign in again without it, so theirs covers a working day.
export const AGENT_IDLE_LIMIT_MS = 8 * 60 * 60 * 1000
const KEY = 'billsr:lastActivity'
const CHECK_MS = 30 * 1000
const EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll']

export function startIdleWatch(onIdle, { target = window, storage = window.localStorage, limitMs = IDLE_LIMIT_MS } = {}) {
  const touch = () => storage.setItem(KEY, String(Date.now()))
  const isIdle = () => Date.now() - Number(storage.getItem(KEY)) >= limitMs
  const check = () => {
    if (isIdle()) onIdle()
  }
  // A tap after a long sleep must not count as activity before the check has seen the gap.
  const use = () => (isIdle() ? onIdle() : touch())

  touch()
  EVENTS.forEach((name) => target.addEventListener(name, use, { capture: true, passive: true }))
  const timer = setInterval(check, CHECK_MS)
  return () => {
    clearInterval(timer)
    EVENTS.forEach((name) => target.removeEventListener(name, use, { capture: true }))
  }
}
