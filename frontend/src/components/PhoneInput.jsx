import { PHONE_DIGITS, PHONE_PREFIX, normalizePhoneDigits } from '../utils/validators'
import './PhoneInput.css'

// Fixed +91 prefix and a digits-only input. `value` and `onChange` use the 10 local digits.
export default function PhoneInput({ id, value, onChange, onBlur, invalid = false, disabled = false }) {
  return (
    <div className="phone-input" data-invalid={invalid || undefined}>
      <span className="phone-input-prefix" aria-hidden="true">{PHONE_PREFIX}</span>
      <input
        id={id}
        className="phone-input-field"
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        placeholder="XXXXX XXXXX"
        aria-label={`Mobile number, ${PHONE_DIGITS} digits`}
        aria-invalid={invalid}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(normalizePhoneDigits(event.target.value))}
        onBlur={onBlur}
      />
    </div>
  )
}
