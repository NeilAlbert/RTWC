/**
 * admin/js/pages/login.js: the login form, and the Google and Apple buttons.
 *
 * adminAuth.js has already run in the <head>: with a live token it has sent the
 * browser to the dashboard, and it never redirects this page to itself.
 * A Google or Apple sign-in comes back to this page; finishOAuth() checks the
 * account is an admin before going on to the dashboard.
 */
import { api } from '../adminApi.js';

const auth = window.AdminAuth;

const NOTICES = {
  expired: 'Your session expired. Please log in again.',
  idle: 'You were logged out after 30 minutes without activity.',
  'logged-out': 'You have logged out.',
};

const form = document.getElementById('login-form');
const email = document.getElementById('login-email');
const password = document.getElementById('login-password');
const submit = document.getElementById('login-submit');
const notice = document.getElementById('login-notice');
const error = document.getElementById('login-error');

function showBanner(node, message) {
  node.textContent = message;
  node.hidden = !message;
}

function setFieldError(input, message) {
  const node = document.getElementById(`${input.id}-error`);
  node.textContent = message;
  node.hidden = !message;
  if (message) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', node.id);
  } else {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
}

/** The message for a failed sign-in, by what the server answered. */
function failureMessage(result) {
  if (result.status === 0) return 'Cannot reach the server. Please try again.';
  if (result.status === 401) return 'Invalid email or password';
  if (result.status === 429) return 'Too many attempts. Please try again in a few minutes.';
  if (result.status === 403) return 'This account is not an admin of this website.';
  return 'The server has a problem and could not log you in. Please try again later.';
}

showBanner(notice, NOTICES[auth.takeNotice()] || '');

// ---------------------------------------------------------------------------
// Google and Apple
// ---------------------------------------------------------------------------
const oauthBox = document.getElementById('login-oauth');
const oauthButtons = Array.from(document.querySelectorAll('.oauth-button'));

function goToDashboard() {
  if (auth.startSession()) {
    window.location.replace(auth.homeUrl);
    return true;
  }
  showBanner(error, 'This browser is blocking the storage the admin needs to keep you logged in. Allow site data for this address and try again.');
  return false;
}

async function setUpOAuth() {
  const returned = await api.finishOAuth();
  if (returned) {
    if (returned.ok && goToDashboard()) return;
    if (!returned.ok) {
      showBanner(notice, '');
      showBanner(error, returned.message);
    }
  }

  const enabled = await api.oauthProviders();
  oauthButtons.forEach((button) => { button.hidden = !enabled.includes(button.dataset.provider); });
  oauthBox.hidden = enabled.length === 0;
}

oauthButtons.forEach((button) => {
  button.addEventListener('click', async () => {
    showBanner(error, '');
    oauthButtons.forEach((other) => { other.disabled = true; });
    const result = await api.startOAuth(button.dataset.provider);
    // On success the browser is already leaving for Google or Apple.
    if (!result.ok) {
      showBanner(error, result.message);
      oauthButtons.forEach((other) => { other.disabled = false; });
    }
  });
});

setUpOAuth();

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showBanner(error, '');
  showBanner(notice, '');

  // The password is sent exactly as typed. Only the email is trimmed.
  const emailValue = email.value.trim();
  const passwordValue = password.value;
  setFieldError(email, emailValue ? '' : 'Enter your email address.');
  setFieldError(password, passwordValue ? '' : 'Enter your password.');
  if (!emailValue) {
    email.focus();
    return;
  }
  if (!passwordValue) {
    password.focus();
    return;
  }

  submit.disabled = true;
  submit.textContent = 'Logging in';
  const result = await api.login(emailValue, passwordValue);

  if (result.ok && result.data && result.data.token) {
    if (auth.startSession(result.data.token)) {
      window.location.replace(auth.homeUrl);
      return;
    }
    showBanner(error, 'This browser is blocking the storage the admin needs to keep you logged in. Allow site data for this address and try again.');
  } else {
    showBanner(error, failureMessage(result));
    password.value = '';
    password.focus();
  }
  submit.disabled = false;
  submit.textContent = 'Log in';
});
