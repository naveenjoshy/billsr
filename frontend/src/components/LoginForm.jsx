// src/components/LoginForm.jsx
import emailIcon from '../assets/email-icon.svg';
import loginIcon from '../assets/login-icon.svg';
import passwordIcon from '../assets/password-icon.svg';
import BrandHeader from './BrandHeader';
import FormField from './FormField';
import PasswordInput from './PasswordInput';

export default function LoginForm({
  onSubmit,
  onForgotPassword,
  statusMessage,
  isSubmitting,
}) {
  const handleSubmit = (e) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const email = formData.get('email');
    const password = formData.get('password');

    onSubmit({ email, password });
  };

  return (
    <section className="login-card" aria-labelledby="portal-title">
      <BrandHeader />

      <form className="login-form" onSubmit={handleSubmit}>
        <FormField htmlFor="email" icon={emailIcon} label="Email or Agent ID">
          <input
            autoComplete="username"
            id="email"
            name="email"
            placeholder="admin@abcbank.in or AGT-1008"
            required
            type="text"
            disabled={isSubmitting}
          />
        </FormField>

        <FormField htmlFor="password" icon={passwordIcon} label="Password">
          <PasswordInput
            autoComplete="current-password"
            id="password"
            name="password"
            placeholder="••••••••••••"
            required
            disabled={isSubmitting}
          />
        </FormField>

        <button className="submit-button" type="submit" disabled={isSubmitting}>
          <img src={loginIcon} alt="" />
          <span>{isSubmitting ? 'Verifying...' : 'Login'}</span>
        </button>

        <button
          className="login-link-button"
          onClick={onForgotPassword}
          type="button"
        >
          Forgot password?
        </button>


        {statusMessage && (
          <p aria-live="polite" className="form-status">
            {statusMessage}
          </p>
        )}
      </form>
    </section>
  );
}
