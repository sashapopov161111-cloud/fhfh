const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => `${n} $`;

const STATUS_META = {
  all: 'Все',
  new: 'Новые',
  processing: 'В работе',
  shipped: 'Отправлены',
  completed: 'Выполнены',
  cancelled: 'Отменены'
};

const ORDER_STATUS_LABELS = {
  new: 'Новая',
  processing: 'В работе',
  shipped: 'Отправлена',
  completed: 'Выполнена',
  cancelled: 'Отменена'
};

const PAYMENT_LABELS = {
  cash: 'Наличными при получении',
  card_on_delivery: 'Картой при получении',
  card_online: 'Картой онлайн'
};

let activeStatus = 'all';
let searchQuery = '';
let allOrders = [];
let knownOrderIds = new Set();
let pollTimer = null;

function setAdminMessage(text, type = '') {
  const el = $('adminMessage');
  el.textContent = text;
  el.className = `message ${type}`;
}

let toastTimer;
function toast(text) {
  const el = $('adminToast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

async function adminApi(path, options = {}) {
  const token = localStorage.getItem('adminToken');
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || 'Ошибка запроса'), { status: res.status });
  }
  return data;
}

$('toggleAdminPassword').addEventListener('click', () => {
  const input = $('adminPassword');
  const isPassword = input.type === 'password';
  input.type = isPassword ? 'text' : 'password';
  $('toggleAdminPassword').textContent = isPassword ? 'Скрыть' : 'Показать';
});

$('adminLoginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const username = $('adminUsername').value.trim();
  const password = $('adminPassword').value;
  const btn = $('adminSubmitBtn');

  btn.disabled = true;
  $('adminSubmitText').textContent = 'Проверка...';
  setAdminMessage('');

  try {
    const data = await adminApi('/api/admin/login', {
      method: 'POST',
      body: { username, password }
    });
    localStorage.setItem('adminToken', data.token);
    await openDashboard();
  } catch (error) {
    setAdminMessage(error.message || 'Не удалось войти', 'error');
  } finally {
    btn.disabled = false;
    $('adminSubmitText').textContent = 'Войти в панель';
  }
});

$('adminLogoutBtn').addEventListener('click', () => {
  stopPolling();
  localStorage.removeItem('adminToken');
  knownOrderIds = new Set();
  allOrders = [];
  $('adminDashboardView').hidden = true;
  $('adminAuthView').hidden = false;
  $('adminLoginForm').reset();
  setAdminMessage('');
});

$('refreshOrdersBtn').addEventListener('click', () => {
  loadOrders(true).catch(err => toast(err.message));
});

$('searchInput').addEventListener('input', (event) => {
  searchQuery = event.target.value.trim().toLowerCase();
  renderOrders();
});

function renderStatusFilters() {
  $('statusFilters').innerHTML = Object.entries(STATUS_META)
    .map(([key, label]) => `<button class="filter ${key === activeStatus ? 'active' : ''}" data-status="${key}" type="button">${label}</button>`)
    .join('');
}

$('statusFilters').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-status]');
  if (!btn) return;
  activeStatus = btn.dataset.status;
  renderStatusFilters();
  renderOrders();
});

function renderStats(stats) {
  $('statTotal').textContent = stats.totalOrders ?? 0;
  $('statNew').textContent = stats.newOrders ?? 0;
  $('statActive').textContent = stats.activeOrders ?? 0;
  $('statRevenue').textContent = money(stats.totalRevenue ?? 0);
}

function matchesSearch(order) {
  if (!searchQuery) return true;
  const c = order.customer || {};
  const haystack = [
    order.id,
    order.userEmail,
    c.name,
    c.phone,
    c.address,
    c.comment
  ].filter(Boolean).join(' ').toLowerCase();
  return haystack.includes(searchQuery);
}

function renderOrders() {
  const filtered = allOrders
    .filter(o => activeStatus === 'all' || (o.status || 'new') === activeStatus)
    .filter(matchesSearch);

  $('adminOrdersList').innerHTML = filtered.length
    ? filtered.map(o => {
      const status = ORDER_STATUS_LABELS[o.status] ? o.status : 'new';
      const c = o.customer || {};
      const statusOptions = Object.entries(ORDER_STATUS_LABELS)
        .map(([key, label]) => `<option value="${key}" ${key === status ? 'selected' : ''}>${label}</option>`)
        .join('');

      return `
        <article class="order" data-order-id="${esc(o.id)}">
          <div class="order-head">
            <div class="order-meta">
              <b>Заявка #${esc(o.id)}</b>
              <span class="status-badge status-${status}">${esc(ORDER_STATUS_LABELS[status])}</span>
            </div>
            <span>${new Date(o.createdAt).toLocaleString('ru-RU')}</span>
            <b>${money(o.total)}</b>
          </div>

          <div class="admin-order-grid">
            <div class="admin-customer-box">
              <div><b>Имя:</b> ${esc(c.name || '—')}</div>
              <div><b>Телефон:</b> ${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : '—'}</div>
              <div><b>Получение:</b> ${c.deliveryType === 'pickup' ? 'Пункт выдачи (ПВЗ)' : 'Курьером до двери'}</div>
              <div><b>Оплата:</b> ${esc(PAYMENT_LABELS[c.paymentMethod] || PAYMENT_LABELS.cash)}</div>
              <div><b>Адрес:</b> ${esc(c.address || '—')}</div>
              <div><b>Аккаунт:</b> ${esc(o.userEmail || '—')}</div>
              ${c.comment ? `<div><b>Комментарий:</b> ${esc(c.comment)}</div>` : ''}
            </div>

            <div class="admin-items-box">
              <ul>
                ${(o.items || []).map(i => `<li>${esc(i.name)} × ${i.qty}<span>${money(i.price * i.qty)}</span></li>`).join('')}
              </ul>
            </div>
          </div>

          <div class="admin-order-actions">
            <label class="status-control">
              <span>Статус заявки:</span>
              <select class="status-select" data-status-select="${esc(o.id)}">
                ${statusOptions}
              </select>
            </label>
            <button class="chip ghost delete-btn" data-delete-order="${esc(o.id)}" type="button">Удалить заявку</button>
          </div>
        </article>`;
    }).join('')
    : '<p class="empty">Заявок по выбранному фильтру пока нет.</p>';
}

$('adminOrdersList').addEventListener('change', async (event) => {
  const select = event.target.closest('[data-status-select]');
  if (!select) return;
  const orderId = select.dataset.statusSelect;
  const nextStatus = select.value;

  select.disabled = true;
  try {
    await adminApi(`/api/admin/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      body: { status: nextStatus }
    });
    toast(`Статус заявки #${orderId} обновлён`);
    await loadOrders(false);
  } catch (error) {
    toast(error.message);
    await loadOrders(false);
  }
});

$('adminOrdersList').addEventListener('click', async (event) => {
  const btn = event.target.closest('[data-delete-order]');
  if (!btn) return;
  const orderId = btn.dataset.deleteOrder;
  if (!confirm(`Удалить заявку #${orderId}?`)) return;

  btn.disabled = true;
  try {
    await adminApi(`/api/admin/orders/${encodeURIComponent(orderId)}`, { method: 'DELETE' });
    knownOrderIds.delete(orderId);
    toast(`Заявка #${orderId} удалена`);
    await loadOrders(false);
  } catch (error) {
    toast(error.message);
    btn.disabled = false;
  }
});

async function loadOrders(notifyOnNew = false) {
  try {
    const data = await adminApi('/api/admin/orders');
    const incoming = data.orders || [];

    if (notifyOnNew && knownOrderIds.size > 0) {
      const fresh = incoming.filter(o => !knownOrderIds.has(o.id));
      if (fresh.length > 0) {
        toast(`Поступила новая заявка (#${fresh[0].id})`);
      }
    }

    knownOrderIds = new Set(incoming.map(o => o.id));
    allOrders = incoming;
    renderStats(data.stats || {});
    renderOrders();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      $('adminLogoutBtn').click();
      return;
    }
    throw error;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    loadOrders(true).catch(() => {});
  }, 10000);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function openDashboard() {
  $('adminAuthView').hidden = true;
  $('adminDashboardView').hidden = false;
  renderStatusFilters();
  await loadOrders(false);
  startPolling();
}

(async function initAdmin() {
  const token = localStorage.getItem('adminToken');
  if (!token) return;
  try {
    await adminApi('/api/admin/me');
    await openDashboard();
  } catch {
    localStorage.removeItem('adminToken');
  }
})();
