import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import PasswordInput from './PasswordInput'

describe('PasswordInput', () => {
  it('starts hidden, keeps the field settings and offers a show button that does not submit', () => {
    const html = renderToStaticMarkup(<PasswordInput autoComplete="new-password" id="p" />)
    expect(html).toContain('type="password"')
    expect(html.toLowerCase()).toContain('autocomplete="new-password"')
    expect(html).toContain('aria-label="Show password"')
    expect(html).toContain('type="button"')
  })
})
