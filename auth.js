import { createAuthClient } from '@neon/auth';
import { getNeonAuthToken } from './auth-token.mjs';

const controls = document.querySelector('#account-controls');
const url = import.meta.env.VITE_NEON_AUTH_URL;
const dialog = document.createElement('dialog');
dialog.id = 'account-dialog';
dialog.setAttribute('aria-labelledby', 'account-title');
dialog.innerHTML = `
  <button type="button" class="close" aria-label="Close account window">×</button>
  <p class="eyebrow">YOUR EVERYDAY KITCHEN</p>
  <h2 id="account-title">Welcome back.</h2>
  <p id="account-intro">Log in to your Planted & Plated account.</p>
  <form id="account-form">
    <div id="name-field" hidden><label for="account-name">Your name</label><input id="account-name" name="name" autocomplete="name" maxlength="100"></div>
    <div id="email-field"><label for="account-email">Email address</label><input id="account-email" name="email" type="email" autocomplete="email" required maxlength="254"></div>
    <div id="password-field"><label id="password-label" for="account-password">Password</label><input id="account-password" name="password" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></div>
    <div id="confirm-password-field" hidden><label for="account-confirm-password">Confirm new password</label><input id="account-confirm-password" name="confirmPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128"></div>
    <p id="account-message" role="status" aria-live="polite"></p>
    <button class="btn" id="account-submit" type="submit">Log in →</button>
  </form>
  <button type="button" class="account-link" id="forgot-password">Forgot password?</button>
  <button type="button" class="account-link" id="switch-account">New here? Create an account</button>`;
document.body.append(dialog);

const form = dialog.querySelector('form');
const message = dialog.querySelector('#account-message');
const submit = dialog.querySelector('#account-submit');
const email = dialog.querySelector('#account-email');
const password = dialog.querySelector('#account-password');
const confirmPassword = dialog.querySelector('#account-confirm-password');
const emailField = dialog.querySelector('#email-field');
const passwordField = dialog.querySelector('#password-field');
const confirmPasswordField = dialog.querySelector('#confirm-password-field');
const passwordLabel = dialog.querySelector('#password-label');
const forgotLink = dialog.querySelector('#forgot-password');
const name = dialog.querySelector('#account-name');
let mode = 'login';
let busy = false;
export let auth;
let signedUser = null;
export function getUser() { return signedUser; }
export function openAuth(next = 'login') { open(next); }
export async function getToken() {
  if (!auth) throw new Error('Account service is temporarily unavailable.');
  const result = typeof auth.token === 'function' ? await auth.token() : await auth.getSession();
  const token = getNeonAuthToken(result);
  if (!token) { open('login'); throw new Error('Please log in to use your kitchen.'); }
  return token;
}

try {
  if (!url || !url.startsWith('https://') || url.includes('=')) throw new Error('Invalid auth URL');
  auth = createAuthClient(url);
} catch (error) {
  // The public homepage remains usable if deployment configuration is missing.
  console.error('Neon Auth client initialization failed', { message: String(error?.message || error).slice(0, 180) });
}

function setMode(next) {
  mode = next;
  const signup = mode === 'signup';
  const forgot = mode === 'forgot';
  const reset = mode === 'reset';
  dialog.querySelector('#account-title').textContent = signup ? 'A place at the table.' : forgot ? 'Reset your password.' : reset ? 'Choose a new password.' : 'Welcome back.';
  dialog.querySelector('#account-intro').textContent = signup ? 'Create your Planted & Plated account.' : forgot ? 'We’ll email you a secure link to choose a new password.' : reset ? 'Choose a new password for your account.' : 'Log in to your Planted & Plated account.';
  dialog.querySelector('#name-field').hidden = !signup;
  emailField.hidden = reset;
  email.required = !reset;
  passwordField.hidden = forgot;
  password.required = !forgot;
  confirmPasswordField.hidden = !reset;
  confirmPassword.required = reset;
  name.required = signup;
  passwordLabel.textContent = reset ? 'New password' : 'Password';
  password.autocomplete = signup || reset ? 'new-password' : 'current-password';
  submit.textContent = signup ? 'Create account →' : forgot ? 'Send reset link →' : reset ? 'Save new password →' : 'Log in →';
  forgotLink.hidden = mode !== 'login';
  dialog.querySelector('#switch-account').textContent = signup ? 'Already a member? Log in' : forgot || reset ? 'Back to log in' : 'New here? Create an account';
  password.value = '';
  confirmPassword.value = '';
  message.textContent = '';
}

function open(next) {
  if (busy) return;
  setMode(next);
  dialog.showModal();
  (next === 'signup' ? name : next === 'reset' ? password : email).focus();
}

function showUser(user) {
  signedUser = user;
  window.dispatchEvent(new CustomEvent('kitchen-auth', { detail: user }));
  controls.replaceChildren();
  if (!user) {
    for (const [label, next, style] of [['Log in', 'login', 'account-link'], ['Join the kitchen →', 'signup', 'btn']]) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = style; button.textContent = label;
      button.addEventListener('click', () => open(next)); controls.append(button);
    }
    return;
  }
  const greeting = document.createElement('span');
  greeting.className = 'account-greeting';
  greeting.textContent = `Hello, ${user.name || user.email}`;
  const kitchen = document.createElement('a');
  kitchen.href = '/kitchen.html'; kitchen.className = 'account-link'; kitchen.textContent = 'My kitchen';
  const logout = document.createElement('button');
  logout.type = 'button'; logout.className = 'account-link'; logout.textContent = 'Log out';
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try {
      const result = await auth.signOut();
      if (result.error) throw new Error('Sign-out failed');
      showUser(null);
    } catch {
      logout.disabled = false;
      logout.textContent = 'Couldn’t log out. Try again';
    }
  });
  controls.append(greeting, kitchen, logout);
}

async function refreshSession() {
  if (!auth || busy) return;
  try {
    const result = await auth.getSession();
    if (result.error) return;
    showUser(result.data?.user || result.data?.session?.user || null);
  } catch {
    // Do not invent a signed-in state when the service is unreachable.
  }
}

function explain(error) {
  const code = String(error?.code || '');
  if (/INVALID_ORIGIN|ORIGIN|DOMAIN/.test(code)) return 'Neon Auth rejected this website domain. In Neon Console → Auth → Configuration → Domains, add the exact site origin: https://plantedandplates.vercel.app. Then try again.';
  if (/VERIF/.test(code)) return 'Please verify your email using the link in your inbox, then log in.';
  if (/EXIST|TAKEN/.test(code)) return 'An account with this email may already exist. Try logging in.';
  if (/INVALID_EMAIL_OR_PASSWORD|INVALID_PASSWORD|USER_NOT_FOUND/.test(code)) return 'Check your email and password and try again.';
  if (/RATE|TOO_MANY/.test(code)) return 'Too many attempts. Please wait a moment and try again.';
  return 'We couldn’t complete that request. Check your connection and try again.';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !form.reportValidity()) return;
  if (!auth) { message.textContent = 'Login is being set up. Please try again later.'; return; }
  if (mode === 'signup' && !name.value.trim()) { name.focus(); return; }
  busy = true;
  for (const field of form.elements) field.disabled = true;
  dialog.querySelector('#switch-account').disabled = true;
  message.textContent = mode === 'signup' ? 'Creating your account…' : 'Logging in…';
  try {
    if (mode === 'forgot') {
      const result = await auth.requestPasswordReset({
        email: email.value.trim(),
        redirectTo: window.location.origin + '/'
      });
      if (result.error) throw result.error;
      message.textContent = 'If an account exists for that email, a reset link is on its way. Check your inbox and spam folder.';
      submit.textContent = 'Email requested';
      return;
    }
    if (mode === 'reset') {
      const token = new URLSearchParams(window.location.search).get('token');
      if (!token) { message.textContent = 'This reset link is missing its token. Request a new one.'; return; }
      if (password.value !== confirmPassword.value) { message.textContent = 'Those passwords do not match. Please try again.'; confirmPassword.focus(); return; }
      const result = await auth.resetPassword({ newPassword: password.value, token });
      if (result.error) throw result.error;
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('token');
      history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
      setMode('login');
      message.textContent = 'Password updated. Log in with your new password.';
      return;
    }
    const credentials = { email: email.value.trim(), password: password.value };
    const result = mode === 'signup'
      ? await auth.signUp.email({ ...credentials, name: name.value.trim(), callbackURL: window.location.origin + '/' })
      : await auth.signIn.email(credentials);
    if (result.error) {
      console.error('Neon Auth rejected login request', { code: result.error.code, status: result.error.status, name: result.error.name });
      message.textContent = explain(result.error);
      return;
    }
    const session = await auth.getSession();
    password.value = '';
    if (session.error) { message.textContent = 'Your request was accepted, but we couldn’t check your session. Please try logging in.'; return; }
    if (session.data?.user || session.data?.session?.user) {
      showUser(session.data.user || session.data.session.user);
      dialog.close();
      if (!window.location.pathname.endsWith('/kitchen.html')) window.location.href = '/kitchen.html';
    } else {
      message.textContent = mode === 'signup'
        ? 'Your account was created. Check your inbox for a verification email, then log in.'
        : 'Please check your inbox for a verification email, then try logging in.';
    }
  } catch (error) {
    // Neon Auth SDK network and HTTP failures reject the promise. Surface the
    // returned diagnostic so a CORS/trusted-domain/configuration error is not
    // disguised as a generic login failure. Never log credentials or tokens.
    const detail = String(error?.message || error || 'Unknown authentication error').slice(0, 240);
    const status = Number.isFinite(error?.status) ? ` (HTTP ${error.status})` : '';
    const code = error?.code ? ` [${String(error.code).slice(0, 60)}]` : '';
    console.error('Neon Auth login request failed', { name: error?.name, status: error?.status, code: error?.code, message: detail });
    message.textContent = `Neon Auth error${status}${code}: ${detail}`;
  } finally {
    busy = false;
    for (const field of form.elements) field.disabled = false;
    dialog.querySelector('#switch-account').disabled = false;
  }
});

dialog.querySelector('.close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => { password.value = ''; confirmPassword.value = ''; });
dialog.addEventListener('click', event => { if (event.target === dialog) { const r = dialog.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close(); } });
forgotLink.addEventListener('click', () => setMode('forgot'));
dialog.querySelector('#switch-account').addEventListener('click', () => {
  if (mode === 'forgot' || mode === 'reset') setMode('login');
  else setMode(mode === 'login' ? 'signup' : 'login');
});
window.addEventListener('focus', refreshSession);
showUser(null);
export const authReady = refreshSession();
if (new URLSearchParams(window.location.search).has('token')) open('reset');
document.querySelectorAll('[data-auth]').forEach(button => button.addEventListener('click', () => {
  if (signedUser) { window.location.href = '/kitchen.html'; return; }
  open(button.dataset.auth === 'signup' ? 'signup' : 'login');
  if (button.dataset.auth === 'demo') { email.value = 'demo@demo.com'; password.value = 'password123!'; }
}));
