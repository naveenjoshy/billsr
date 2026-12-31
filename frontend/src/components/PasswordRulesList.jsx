import { PASSWORD_RULES } from '../utils/passwordRules'

export default function PasswordRulesList({ password, confirm }) {
  const same = Boolean(confirm) && password === confirm
  return (
    <ul className="password-rules" aria-label="Password requirements">
      {PASSWORD_RULES.map((rule) => {
        const met = rule.test(password)
        return (
          <li className={met ? 'is-met' : ''} key={rule.label}>
            {met ? '✓' : '•'} {rule.label}
          </li>
        )
      })}
      {confirm !== undefined && <li className={same ? 'is-met' : ''}>{same ? '✓' : '•'} Both passwords match</li>}
    </ul>
  )
}
