import { createAuthClient } from '@neon/auth';

const url = import.meta.env.VITE_NEON_AUTH_URL;
const form = document.querySelector('#reset-form');
const message = document.querySelector('#reset-message');
const submit = document.querySelector('#reset-submit');
const password = document.querySelector('#new-password');
const confirmation = document.querySelector('#confirm-password');
const returnLink = document.querySelector('#reset-return');
const params = new URLSearchParams(window.location.search);
const token = params.get('token');
const resetError = params.get('error');

let auth = null;
try {
  if (!url || !url.startsWith('https://') || url.includes('=')) throw new Error('Invalid auth URL');
  auth = createAuthClient(url);
} catch (error) {
  console.error('Neon Auth reset client initialization failed', { message: String(error?.message || error).slice(0, 180) });
}

if (resetError || !token) {
  message.textContent = 'This reset link is missing, invalid, or expired. Return to the login page and request a new one.';
  form.hidden = true;
} else if (!auth) {
  message.textContent = 'Password reset is temporarily unavailable. Please try again shortly.';
  form.hidden = true;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!form.reportValidity() || !auth || !token) return;
  if (password.value !== confirmation.value) {
    message.textContent = 'Those passwords do not match. Please check them and try again.';
    confirmation.focus();
    return;
  }

  submit.disabled = true;
  message.textContent = 'Updating your password…';
  try {
    const result = await auth.resetPassword({ newPassword: password.value, token });
    if (result.error) {
      console.error('Neon Auth password reset failed', { code: result.error.code, status: result.error.status });
      message.textContent = 'This reset link could not be used. It may have expired; request a fresh link and try again.';
      return;
    }
    password.value = '';
    confirmation.value = '';
    form.hidden = true;
    message.textContent = 'Your password has been updated. You can now log in with your new password.';
    returnLink.hidden = false;
  } catch (error) {
    console.error('Neon Auth password reset request failed', { name: error?.name, status: error?.status, code: error?.code });
    message.textContent = 'We couldn’t update your password right now. Please try again.';
  } finally {
    submit.disabled = false;
  }
});
