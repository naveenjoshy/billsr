import { useState } from 'react'
import eyeIcon from '../assets/eye-icon.svg'

// A password box with a button that shows or hides what was typed.
export default function PasswordInput({ disabled, ...props }) {
  const [visible, setVisible] = useState(false)
  return (
    <span className="password-input">
      <input {...props} disabled={disabled} type={visible ? 'text' : 'password'} />
      <button
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        className="visibility-toggle"
        disabled={disabled}
        onClick={() => setVisible((v) => !v)}
        type="button"
      >
        <img src={eyeIcon} alt="" />
      </button>
    </span>
  )
}
