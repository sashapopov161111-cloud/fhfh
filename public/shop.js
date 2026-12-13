const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => `${n} $`;
const PAYMENT_LABELS = {
  cash: 'Наличными при получении',
  card_on_delivery: 'Картой при получении',
  card_online: 'Картой онлайн'
};
const STATUS_LABELS = {
  new: 'Новая',
  processing: 'В работе',
  shipped: 'Отправлена',
  completed: 'Выполнена',
  cancelled: 'Отменена'
};

let products = [];
let user = null;
let activeTag = 'Все';
let searchQuery = '';
let sortMode = 'default';
let onlyDeals = false;
let currentModalProductId = null;
let cart = {};
try { cart = JSON.parse(localStorage.getItem('cart') || '{}'); } catch { cart = {}; }
let favorites = [];
try {
  const parsedFavs = JSON.parse(localStorage.getItem('favorites') || '[]');
  favorites = Array.isArray(parsedFavs) ? parsedFavs.map(Number) : [];
} catch {
  favorites = [];
}

function loadSavedCustomer() {
  try {
    const saved = JSON.parse(localStorage.getItem('customerInfo') || '{}');
    if (saved.deliveryType === 'pickup' || saved.deliveryType === 'courier') {
      $('deliveryType').value = saved.deliveryType;
    }
    if (PAYMENT_LABELS[saved.paymentMethod]) {
      $('paymentMethod').value = saved.paymentMethod;
    }
    if (saved.name) $('customerName').value = saved.name;
    if (saved.phone) $('customerPhone').value = saved.phone;
    if (saved.address) $('customerAddress').value = saved.address;
  } catch {
    // Игнорируем некорректный кэш формы
  }
}

function saveCustomerInfo(customer) {
  localStorage.setItem('customerInfo', JSON.stringify({
    deliveryType: customer.deliveryType,
    paymentMethod: customer.paymentMethod,
    name: customer.name,
    phone: customer.phone,
    address: customer.address
  }));
}

/* ---------- API ---------- */
async function api(path, options = {}) {
  const token = localStorage.getItem('authToken');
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
  if (!res.ok) throw Object.assign(new Error(data.error || 'Ошибка запроса'), { status: res.status });
  return data;
}

let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ---------- Магазин ---------- */
async function openShop(u) {
  user = u;
  $('userEmailChip').textContent = u.email || '';
  products = (await api('/api/products')).products;
  loadSavedCustomer();
  renderFavCount();
  renderFilters();
  renderGrid();
  renderCart();
  showTab('catalog');
}

function saveFavorites() {
  localStorage.setItem('favorites', JSON.stringify(favorites));
  renderFavCount();
}

function renderFavCount() {
  $('favCount').textContent = favorites.length;
}

function toggleFavorite(id) {
  if (favorites.includes(id)) {
    favorites = favorites.filter(f => f !== id);
    toast('Удалено из избранного');
  } else {
    favorites = [...favorites, id];
    toast('Добавлено в избранное');
  }
  saveFavorites();
  renderGrid();
  renderFavoritesGrid();
  if (currentModalProductId === id) {
    $('modalFavBtn').textContent = favorites.includes(id) ? '♥ В избранном' : '♡ В избранное';
  }
}

function renderFilters() {
  const tags = ['Все', ...new Set(products.map(p => p.tag))];
  $('filters').innerHTML = tags
    .map(t => `<button class="filter ${t === activeTag ? 'active' : ''}" data-tag="${esc(t)}" type="button">${esc(t)}</button>`)
    .join('');
}
$('filters').onclick = e => {
  const tag = e.target.dataset.tag;
  if (!tag) return;
  activeTag = tag;
  onlyDeals = false;
  renderFilters();
  renderGrid();
};

$('searchInput').oninput = e => {
  searchQuery = e.target.value.trim().toLowerCase();
  if ($('catalogView').hidden) showTab('catalog');
  renderGrid();
};

$('sortSelect').onchange = e => {
  sortMode = e.target.value;
  renderGrid();
};

$('heroDealsBtn').onclick = () => {
  onlyDeals = true;
  activeTag = 'Все';
  renderFilters();
  renderGrid();
  $('grid').scrollIntoView({ behavior: 'smooth', block: 'start' });
};

$('heroAllBtn').onclick = () => {
  onlyDeals = false;
  activeTag = 'Все';
  searchQuery = '';
  $('searchInput').value = '';
  sortMode = 'default';
  $('sortSelect').value = 'default';
  renderFilters();
  renderGrid();
};

function productImageHtml(p, className, fallbackClass) {
  if (!p.image) return `<span class="${fallbackClass}">${p.icon}</span>`;
  return `<img class="${className}" src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.hidden=false;"><span class="${fallbackClass}" hidden>${p.icon}</span>`;
}

function productCardHtml(p) {
  const isFav = favorites.includes(p.id);
  const monthly = Math.max(1, Math.ceil(p.price / 12));
  return `
    <article class="product">
      <div class="product-pic" data-open="${p.id}">
        ${p.badge ? `<span class="product-badge">${esc(p.badge)}</span>` : ''}
        <button class="fav-btn ${isFav ? 'active' : ''}" data-fav="${p.id}" type="button" aria-label="В избранное">${isFav ? '♥' : '♡'}</button>
        ${productImageHtml(p, 'product-img', 'product-fallback-icon')}
      </div>
      <div class="product-body">
        <div class="product-top-row">
          <span class="product-tag">${esc(p.tag)}</span>
          ${p.delivery ? `<span class="delivery-tag">🚚 ${esc(p.delivery)}</span>` : ''}
        </div>
        <h3 data-open="${p.id}">${esc(p.name)}</h3>
        ${p.rating ? `<div class="product-rating"><span class="star">★</span><b>${p.rating}</b><span>(${p.reviews || 0} отзывов)</span></div>` : ''}
        <p>${esc(p.desc)}</p>
        <span class="installment-pill">от ${money(monthly)}/мес · 0%</span>
        <div class="product-foot">
          <div class="price-wrap">
            ${p.oldPrice ? `<span class="old-price">${money(p.oldPrice)}</span>` : ''}
            <b>${money(p.price)}</b>
          </div>
          <button class="chip accent" data-add="${p.id}" type="button">В корзину</button>
        </div>
      </div>
    </article>`;
}

function getFilteredProducts() {
  let list = products.filter(p => activeTag === 'Все' || p.tag === activeTag);
  if (onlyDeals) {
    list = list.filter(p => Boolean(p.badge) || Boolean(p.oldPrice));
  }
  if (searchQuery) {
    list = list.filter(p =>
      p.name.toLowerCase().includes(searchQuery) ||
      p.desc.toLowerCase().includes(searchQuery) ||
      p.tag.toLowerCase().includes(searchQuery)
    );
  }
  if (sortMode === 'price-asc') list = [...list].sort((a, b) => a.price - b.price);
  if (sortMode === 'price-desc') list = [...list].sort((a, b) => b.price - a.price);
  if (sortMode === 'rating') list = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0));
  return list;
}

function renderGrid() {
  const list = getFilteredProducts();
  $('grid').innerHTML = list.length
    ? list.map(productCardHtml).join('')
    : '<p class="empty">По вашему запросу товары не найдены.</p>';
}

function renderFavoritesGrid() {
  const list = products.filter(p => favorites.includes(p.id));
  $('favoritesGrid').innerHTML = list.length
    ? list.map(productCardHtml).join('')
    : '<p class="empty">В избранном пока пусто. Нажмите ♡ на понравившемся товаре.</p>';
}

function pulseCard(target) {
  const card = target.closest('.product');
  if (!card) return;
  card.classList.remove('is-pressed');
  void card.offsetWidth;
  card.classList.add('is-pressed');
}

function pulseCartBtn() {
  const btn = $('cartBtn');
  btn.classList.remove('is-pop');
  void btn.offsetWidth;
  btn.classList.add('is-pop');
}

function handleGridClick(e) {
  pulseCard(e.target);
  const favBtn = e.target.closest('[data-fav]');
  if (favBtn) {
    toggleFavorite(Number(favBtn.dataset.fav));
    return;
  }
  const addBtn = e.target.closest('[data-add]');
  if (addBtn) {
    changeQty(Number(addBtn.dataset.add), 1);
    pulseCartBtn();
    toast('Добавлено в корзину');
    return;
  }
  const openEl = e.target.closest('[data-open]') || e.target.closest('.product');
  if (openEl) {
    const id = Number(openEl.dataset.open || openEl.querySelector('[data-open]')?.dataset.open);
    if (id) openProductModal(id);
  }
}

$('grid').onclick = handleGridClick;
$('favoritesGrid').onclick = handleGridClick;

function openProductModal(id) {
  const p = products.find(item => item.id === id);
  if (!p) return;
  currentModalProductId = id;
  const monthly = Math.max(1, Math.ceil(p.price / 12));
  $('modalPic').innerHTML = productImageHtml(p, 'modal-img', 'product-fallback-icon');
  $('modalTags').innerHTML = `
    <span class="product-tag">${esc(p.tag)}</span>
    ${p.badge ? `<span class="status-badge status-new">${esc(p.badge)}</span>` : ''}
  `;
  $('modalTitle').textContent = p.name;
  $('modalRating').innerHTML = p.rating
    ? `<span class="star">★</span><b>${p.rating}</b><span>(${p.reviews || 0} отзывов)</span>`
    : '';
  $('modalDesc').textContent = p.desc;
  $('modalDelivery').textContent = `🚚 Доставка: ${p.delivery || '1–2 дня'} (ПВЗ или курьером до двери)`;
  $('modalPriceBox').innerHTML = `
    <b>${money(p.price)}</b>
    ${p.oldPrice ? `<span class="old-price">${money(p.oldPrice)}</span>` : ''}
    <span class="installment-pill">Рассрочка от ${money(monthly)}/мес</span>
  `;
  $('modalFavBtn').textContent = favorites.includes(id) ? '♥ В избранном' : '♡ В избранное';
  $('productModal').hidden = false;
}

function closeProductModal() {
  $('productModal').hidden = true;
  currentModalProductId = null;
}

$('closeProductModal').onclick = closeProductModal;
$('productModal').onclick = e => {
  if (e.target === $('productModal')) closeProductModal();
};
$('modalFavBtn').onclick = () => {
  if (currentModalProductId) toggleFavorite(currentModalProductId);
};
$('modalAddBtn').onclick = () => {
  if (!currentModalProductId) return;
  changeQty(currentModalProductId, 1);
  toast('Добавлено в корзину');
  closeProductModal();
};

/* ---------- Корзина ---------- */
function saveCart() { localStorage.setItem('cart', JSON.stringify(cart)); }

function changeQty(id, delta) {
  const qty = Math.min(10, (cart[id] || 0) + delta);
  if (qty <= 0) delete cart[id]; else cart[id] = qty;
  saveCart();
  renderCart();
}

function cartLines() {
  return Object.entries(cart)
    .map(([id, qty]) => ({ product: products.find(p => p.id === Number(id)), qty }))
    .filter(l => l.product);
}

function renderCart() {
  const lines = cartLines();
  const total = lines.reduce((s, l) => s + l.product.price * l.qty, 0);
  $('cartCount').textContent = lines.reduce((s, l) => s + l.qty, 0);
  $('cartTotal').textContent = money(total);
  $('checkoutBtn').disabled = lines.length === 0;
  $('cartItems').innerHTML = lines.length
    ? lines.map(({ product: p, qty }) => `
      <div class="cart-line">
        ${productImageHtml(p, 'cart-thumb', 'cart-icon')}
        <div><b>${esc(p.name)}</b><small>${money(p.price)}</small></div>
        <div class="qty">
          <button data-dec="${p.id}" type="button" aria-label="Меньше">−</button>
          <span>${qty}</span>
          <button data-inc="${p.id}" type="button" aria-label="Больше">+</button>
        </div>
      </div>`).join('')
    : '<p class="empty">Корзина пуста. Добавьте что-нибудь из каталога.</p>';
}
$('cartItems').onclick = e => {
  if (e.target.dataset.inc) changeQty(Number(e.target.dataset.inc), 1);
  if (e.target.dataset.dec) changeQty(Number(e.target.dataset.dec), -1);
};

function openCart() { $('drawer').hidden = false; $('scrim').hidden = false; }
function closeCart() { $('drawer').hidden = true; $('scrim').hidden = true; }
$('cartBtn').onclick = openCart;
$('closeCart').onclick = closeCart;
$('scrim').onclick = closeCart;

$('checkoutForm').onsubmit = async (event) => {
  event.preventDefault();
  const items = cartLines().map(l => ({ id: l.product.id, qty: l.qty }));
  if (!items.length) {
    toast('Корзина пуста');
    return;
  }

  const customer = {
    deliveryType: $('deliveryType').value,
    paymentMethod: $('paymentMethod').value,
    name: $('customerName').value.trim(),
    phone: $('customerPhone').value.trim(),
    address: $('customerAddress').value.trim(),
    comment: $('customerComment').value.trim()
  };

  $('checkoutBtn').disabled = true;
  try {
    const data = await api('/api/orders', { method: 'POST', body: { items, customer } });
    saveCustomerInfo(customer);
    $('customerComment').value = '';
    user = data.user;
    cart = {};
    saveCart();
    renderCart();
    closeCart();
    toast(`Заявка #${data.order.id} оформлена на ${money(data.order.total)}`);
    showTab('orders');
  } catch (err) {
    toast(err.message);
    renderCart();
  }
};

/* ---------- Заказы ---------- */
async function renderOrders() {
  const { orders } = await api('/api/orders');
  $('ordersList').innerHTML = orders.length
    ? orders.map(o => {
      const statusKey = STATUS_LABELS[o.status] ? o.status : 'new';
      const customer = o.customer || {};
      return `
      <article class="order">
        <div class="order-head">
          <div class="order-meta">
            <b>Заявка #${esc(o.id)}</b>
            <span class="status-badge status-${statusKey}">${esc(STATUS_LABELS[statusKey])}</span>
          </div>
          <span>${new Date(o.createdAt).toLocaleString('ru-RU')}</span>
          <b>${money(o.total)}</b>
        </div>
        ${customer.name ? `
        <div class="order-customer">
          <div><b>Получатель:</b> ${esc(customer.name)} · <b>Тел:</b> ${esc(customer.phone || '—')}</div>
          <div><b>Доставка:</b> ${customer.deliveryType === 'pickup' ? 'Пункт выдачи (ПВЗ)' : 'Курьером до двери'} · <b>Оплата:</b> ${esc(PAYMENT_LABELS[customer.paymentMethod] || PAYMENT_LABELS.cash)}</div>
          <div><b>Адрес:</b> ${esc(customer.address || '—')}</div>
          ${customer.comment ? `<div><b>Комментарий:</b> ${esc(customer.comment)}</div>` : ''}
        </div>` : ''}
        <ul>${o.items.map(i => `<li>${esc(i.name)} × ${i.qty}<span>${money(i.price * i.qty)}</span></li>`).join('')}</ul>
      </article>`;
    }).join('')
    : '<p class="empty">Заказов пока нет. Загляните в каталог.</p>';
}

function showTab(tab) {
  const isOrders = tab === 'orders';
  const isFavs = tab === 'favorites';
  const isCatalog = !isOrders && !isFavs;
  $('catalogView').hidden = !isCatalog;
  $('favoritesView').hidden = !isFavs;
  $('ordersView').hidden = !isOrders;
  $('navShop').classList.toggle('active', isCatalog);
  $('navFavorites').classList.toggle('active', isFavs);
  $('navOrders').classList.toggle('active', isOrders);
  if (isFavs) renderFavoritesGrid();
  if (isOrders) renderOrders().catch(err => toast(err.message));
}
$('navShop').onclick = () => showTab('catalog');
$('navFavorites').onclick = () => showTab('favorites');
$('navOrders').onclick = () => showTab('orders');


$('logoutButton').onclick = () => {
  localStorage.removeItem('authToken');
  location.href = '/';
};

(async function init() {
  if (!localStorage.getItem('authToken')) { location.href = '/'; return; }
  try {
    const { user: u } = await api('/api/me');
    await openShop(u);
  } catch {
    localStorage.removeItem('authToken');
    location.href = '/';
  }
})();
