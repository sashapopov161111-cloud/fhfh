const authForm = document.getElementById('authForm');
const loginTab = document.getElementById('loginTab');
const registerTab = document.getElementById('registerTab');
const formTitle = document.getElementById('formTitle');
const formSubtitle = document.getElementById('formSubtitle');
const submitText = document.getElementById('submitText');
const message = document.getElementById('message');
const passwordInput = document.getElementById('password');
const togglePassword = document.getElementById('togglePassword');

let mode = 'login';

function setMessage(text, type = '') {
  message.textContent = text;
  message.className = `message ${type}`;
}

function setMode(nextMode) {
  mode = nextMode;
  const isRegister = mode === 'register';

  loginTab.classList.toggle('active', !isRegister);
  registerTab.classList.toggle('active', isRegister);
  formTitle.textContent = isRegister ? 'Создайте аккаунт' : 'С возвращением';
  formSubtitle.textContent = isRegister
    ? 'Зарегистрируйтесь, чтобы начать.'
    : 'Войдите, чтобы продолжить работу.';
  submitText.textContent = isRegister ? 'Создать аккаунт' : 'Войти';
  passwordInput.autocomplete = isRegister ? 'new-password' : 'current-password';
  setMessage('');
}

loginTab.addEventListener('click', () => setMode('login'));
registerTab.addEventListener('click', () => setMode('register'));

togglePassword.addEventListener('click', () => {
  const isPassword = passwordInput.type === 'password';
  passwordInput.type = isPassword ? 'text' : 'password';
  togglePassword.textContent = isPassword ? 'Скрыть' : 'Показать';
});

authForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  const email = document.getElementById('email').value.trim();
  const password = passwordInput.value;
  const button = document.getElementById('submitButton');

  button.disabled = true;
  submitText.textContent = 'Подождите...';
  setMessage('');

  try {
    const endpoint = mode === 'register' ? '/api/register' : '/api/login';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Не удалось выполнить запрос');
    }

    if (!data.token) {
      throw new Error('Сервер не вернул токен авторизации');
    }

    localStorage.setItem('authToken', data.token);
    location.replace('/shop.html');
    return;
  } catch (error) {
    setMessage(error.message || 'Не удалось связаться с сервером', 'error');
  } finally {
    button.disabled = false;
    submitText.textContent = mode === 'register' ? 'Создать аккаунт' : 'Войти';
  }
});

async function restoreSession() {
  const token = localStorage.getItem('authToken');
  if (!token) return;

  try {
    const response = await fetch('/api/me', {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await response.json();

    if (!response.ok) throw new Error(data.error || 'Сессия завершена');
    location.replace('/shop.html');
  } catch {
    localStorage.removeItem('authToken');
  }
}

restoreSession();
