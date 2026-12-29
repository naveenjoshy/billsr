// src/pages/LoginPage.jsx
import { useState } from 'react';
import { useToast } from '../context/ToastContext';
import LoginForm from '../components/LoginForm';
import LegalNotice from '../components/LegalNotice';
import PasswordResetForm from '../components/PasswordResetForm';
import SetPasswordForm from '../components/SetPasswordForm';
import {
  loginUser,
  logoutUser,
  setFirstPassword,
  resetPassword,
  sendPasswordResetOtp,
} from '../services/authService';

export default function LoginPage({
  onAuthenticated,
  accessMessage = '',
  pendingUser = null,
}) {
  const [firstLoginUser, setFirstLoginUser] = useState(pendingUser);
  const [statusMessage, setStatusMessage] = useState(accessMessage);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);

  const { toast } = useToast();

  const handleLoginSubmit = async ({ email, password }) => {
    setIsSubmitting(true);
    setStatusMessage('Connecting...');

    try {
      const { notice, ...user } = await loginUser(email, password);
      if (user.mustChangePassword) {
        setStatusMessage('');
        setFirstLoginUser(user);
        return;
      }
      if (!['Superadmin', 'Bank', 'Agent'].includes(user.role)) {
        setStatusMessage('This account role cannot sign in here.');
        return;
      }
      onAuthenticated(user);
      if (notice) toast.warning(notice, 'Licence Expiring', 12000);
    } catch (error) {
      setStatusMessage(
        error instanceof Error
          ? error.message
          : 'Unable to authenticate. Please check your credentials.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const completeFirstLogin = async (newPassword, confirmPassword) => {
    const user = await setFirstPassword(newPassword, confirmPassword);
    setFirstLoginUser(null);
    if (!['Superadmin', 'Bank', 'Agent'].includes(user.role)) {
      setStatusMessage('Password updated. This account role cannot sign in here.');
      return;
    }
    onAuthenticated(user);
  };

  const cancelFirstLogin = async () => {
    await logoutUser().catch(() => {});
    setFirstLoginUser(null);
    setStatusMessage('');
  };

  return (
    <main className="login-page">
      <div className="login-content">
        {firstLoginUser ? (
          <SetPasswordForm
            onCancel={cancelFirstLogin}
            onSubmit={completeFirstLogin}
            user={firstLoginUser}
          />
        ) : isResettingPassword ? (
          <PasswordResetForm
            onBack={() => setIsResettingPassword(false)}
            onReset={resetPassword}
            onVerify={sendPasswordResetOtp}
          />
        ) : (
          <LoginForm
            onSubmit={handleLoginSubmit}
            onForgotPassword={() => setIsResettingPassword(true)}
            statusMessage={statusMessage}
            isSubmitting={isSubmitting}
          />
        )}
        <LegalNotice />
      </div>
    </main>
  );
}
