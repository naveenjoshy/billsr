import { HTTP_STATUS } from '../constants/httpConstants.js'

// Letters, digits, punctuation and line breaks of an English keyboard. Other scripts and emoji fall outside.
const ENGLISH = /^[\x20-\x7E\t\r\n]*$/

// Every text field of every request body. A password already set is left alone, so its owner can still sign in.
export function requireEnglishInput(req, res, next) {
  const isLogin = req.path === '/api/auth/login'
  const pending = [req.body]
  while (pending.length) {
    const value = pending.pop()
    if (!value || typeof value !== 'object') continue
    for (const [key, child] of Object.entries(value)) {
      if (key === 'currentPassword' || (isLogin && key === 'password')) continue
      if (typeof child !== 'string') pending.push(child)
      else if (!ENGLISH.test(child)) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({
          message: `Please type in English only. Remove other languages and emoji from "${key}".`,
        })
      }
    }
  }
  next()
}
