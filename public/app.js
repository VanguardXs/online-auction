async function api(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'Не удалось выполнить запрос');
    error.status = response.status;
    throw error;
  }
  return data;
}

function money(value) {
  return `${new Intl.NumberFormat('ru-RU').format(BigInt(value))} ₸`;
}

function localDate(value) {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function localInputDate(value) {
  const date = new Date(value);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function initHeader() {
  const guests = document.querySelector('#guest-actions');
  if (!guests) return { user: null, error: null };
  try {
    const { user } = await api('/api/auth/me');
    document.querySelector('#user-name').textContent = user.name;
    document.querySelector('#user-actions').hidden = false;
    document.querySelector('#logout-button').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api('/api/auth/logout', { method: 'POST' });
        window.location.assign('/');
      } catch (error) {
        button.disabled = false;
        window.alert(error.message);
      }
    });
    return { user, error: null };
  } catch (error) {
    if (error.status === 401) guests.hidden = false;
    return { user: null, error };
  }
}

const page = document.body.dataset.page;

if (page === 'register' || page === 'login') {
  const form = document.querySelector('#auth-form');
  const message = document.querySelector('#form-message');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.textContent = '';
    message.classList.remove('success');
    const button = form.querySelector('button');
    button.disabled = true;
    const values = Object.fromEntries(new FormData(form));
    try {
      await api(`/api/auth/${page}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      if (page === 'login') {
        window.location.assign('/');
      } else {
        form.reset();
        message.textContent = 'Аккаунт создан. Теперь войдите.';
        message.classList.add('success');
      }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

if (page === 'home') {
  initHeader();
  const message = document.querySelector('#page-message');
  const grid = document.querySelector('#lot-grid');
  const filters = [...document.querySelectorAll('[data-filter]')];

  async function loadLots(filter) {
    message.textContent = 'Загружаем лоты…';
    grid.replaceChildren();
    try {
      const { lots } = await api(`/api/lots?filter=${filter}`);
      message.textContent = lots.length ? '' : 'Пока нет лотов.';
      for (const lot of lots) {
        const card = document.createElement('a');
        card.className = 'lot-card';
        card.href = `/lot.html?id=${encodeURIComponent(lot.id)}`;
        const status = document.createElement('span');
        status.className = `status ${lot.status}`;
        status.textContent = lot.status === 'open' ? 'Идут торги' : 'Завершён';
        const title = document.createElement('h2');
        title.textContent = lot.title;
        const price = document.createElement('p');
        price.className = 'card-price';
        price.textContent = money(lot.currentPrice);
        const ends = document.createElement('p');
        ends.className = 'muted';
        ends.textContent = `Окончание: ${localDate(lot.endsAt)}`;
        card.append(status, title, price, ends);
        grid.append(card);
      }
    } catch (error) {
      message.textContent = error.message;
    }
  }

  for (const button of filters) {
    button.addEventListener('click', () => {
      filters.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
      loadLots(button.dataset.filter);
    });
  }
  loadLots('all');
}

if (page === 'lot') {
  const message = document.querySelector('#page-message');
  const id = new URLSearchParams(window.location.search).get('id');
  const sessionPromise = initHeader();
  const bidForm = document.querySelector('#bid-form');
  const bidAmount = bidForm.elements.amount;
  const bidMessage = document.querySelector('#bid-message');
  let bidAmountEdited = false;
  let serverOffset = 0;
  let endsAt = 0;
  let closedLoaded = false;
  let loading = false;
  let refreshPending = false;

  function countdown() {
    if (!endsAt) return;
    const seconds = Math.max(0, Math.ceil((endsAt - Date.now() - serverOffset) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    document.querySelector('#lot-countdown').textContent = seconds
      ? `${hours} ч ${minutes} мин ${seconds % 60} с` : 'Торги завершены';
    if (!seconds && !closedLoaded && !loading) loadLot();
  }

  async function loadLot() {
    if (!id) {
      message.textContent = 'Лот не найден.';
      return;
    }
    if (loading) { refreshPending = true; return; }
    loading = true;
    try {
      const started = Date.now();
      const [{ lot }, { bids }] = await Promise.all([
        api(`/api/lots/${encodeURIComponent(id)}`),
        api(`/api/lots/${encodeURIComponent(id)}/bids`),
      ]);
      serverOffset = new Date(lot.serverTime).getTime() - (started + Date.now()) / 2;
      endsAt = new Date(lot.endsAt).getTime();
      closedLoaded = lot.status === 'closed';
      const { user } = await sessionPromise;
      message.textContent = '';
      document.querySelector('#lot-detail').hidden = false;
      document.querySelector('#lot-status').textContent = lot.status === 'open' ? 'Идут торги' : 'Завершён';
      document.querySelector('#lot-title').textContent = lot.title;
      document.querySelector('#lot-description').textContent = lot.description;
      document.querySelector('#lot-price').textContent = money(lot.currentPrice);
      document.querySelector('#lot-start-price').textContent = money(lot.startPrice);
      document.querySelector('#lot-increment').textContent = money(lot.minIncrement);
      document.querySelector('#lot-bids').textContent = String(lot.bidCount);
      document.querySelector('#lot-ends').textContent = localDate(lot.endsAt);
      document.querySelector('#lot-seller').textContent = lot.sellerName;
      const history = document.querySelector('#bid-history');
      history.replaceChildren();
      for (const bid of bids) {
        const item = document.createElement('li');
        item.textContent = `${bid.bidderName} — ${money(bid.amount)} — ${localDate(bid.createdAt)}`;
        history.append(item);
      }
      if (!bids.length) history.textContent = 'Ставок не было';
      const winner = document.querySelector('#winner');
      winner.hidden = lot.status !== 'closed';
      winner.textContent = lot.winnerName
        ? `Победитель: ${lot.winnerName}. Итоговая цена: ${money(lot.finalPrice)}.`
        : 'Ставок не было';
      const minimum = BigInt(lot.bidCount) ? BigInt(lot.currentPrice) + BigInt(lot.minIncrement) : BigInt(lot.startPrice);
      bidForm.hidden = !user || String(user.id) === String(lot.sellerId) || lot.status !== 'open' || minimum > 9223372036854775807n;
      document.querySelector('#bid-minimum').textContent = money(minimum);
      bidAmount.min = String(minimum);
      if (!bidAmountEdited) bidAmount.value = bidAmount.min;
      countdown();
      document.querySelector('#owner-actions').hidden = true;
      if (user && String(user.id) === String(lot.sellerId) && lot.status === 'open' && Number(lot.bidCount) === 0) {
        document.querySelector('#owner-actions').hidden = false;
        document.querySelector('#edit-link').href = `/lot-form.html?id=${encodeURIComponent(id)}`;
        document.querySelector('#delete-button').onclick = async (event) => {
          if (!window.confirm('Удалить лот?')) return;
          const button = event.currentTarget;
          button.disabled = true;
          try {
            await api(`/api/lots/${encodeURIComponent(id)}`, { method: 'DELETE' });
            window.location.assign('/');
          } catch (error) {
            document.querySelector('#action-message').textContent = error.message;
            button.disabled = false;
          }
        };
      }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      loading = false;
      if (refreshPending) {
        refreshPending = false;
        loadLot();
      }
    }
  }
  bidAmount.addEventListener('input', () => { bidAmountEdited = true; });
  bidForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    bidMessage.textContent = '';
    const button = bidForm.querySelector('button');
    const amount = bidAmount.value;
    button.disabled = true;
    try {
      await api(`/api/lots/${encodeURIComponent(id)}/bids`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount }),
      });
      if (bidAmount.value === amount) bidAmountEdited = false;
      await loadLot();
    } catch (error) {
      bidMessage.textContent = error.message;
      await loadLot();
    } finally {
      button.disabled = false;
    }
  });
  if (id && window.io) {
    const socket = io({ transports: ['polling', 'websocket'] });
    socket.on('connect', () => { socket.emit('joinLot', id, loadLot); });
    socket.on('lotChanged', (change) => { if (String(change.id) === id) loadLot(); });
  }
  setInterval(countdown, 1000);
  loadLot();
}

if (page === 'lot-form') {
  const message = document.querySelector('#page-message');
  const form = document.querySelector('#lot-form');
  const id = new URLSearchParams(window.location.search).get('id');
  const endsInput = form.elements.endsAt;
  endsInput.min = localInputDate(Date.now() + 60 * 1000);

  async function prepareForm() {
    const { user, error } = await initHeader();
    if (!user) {
      message.textContent = error && error.status !== 401 ? error.message : 'Чтобы выставить лот, войдите в аккаунт.';
      return;
    }
    if (id) {
      message.textContent = 'Загружаем лот…';
      try {
        const { lot } = await api(`/api/lots/${encodeURIComponent(id)}`);
        if (String(lot.sellerId) !== String(user.id) || lot.status !== 'open' || Number(lot.bidCount) !== 0) {
          message.textContent = 'Этот лот нельзя изменить.';
          return;
        }
        document.querySelector('#form-title').textContent = 'Изменить лот';
        form.elements.title.value = lot.title;
        form.elements.description.value = lot.description;
        form.elements.startPrice.value = lot.startPrice;
        form.elements.minIncrement.value = lot.minIncrement;
        form.elements.endsAt.value = localInputDate(lot.endsAt);
        message.textContent = '';
      } catch (loadError) {
        message.textContent = loadError.message;
        return;
      }
    }
    form.hidden = false;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.querySelector('#form-message');
    const button = form.querySelector('button');
    feedback.textContent = '';
    button.disabled = true;
    const values = Object.fromEntries(new FormData(form));
    try {
      values.endsAt = new Date(values.endsAt).toISOString();
      const result = await api(id ? `/api/lots/${encodeURIComponent(id)}` : '/api/lots', {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      window.location.assign(`/lot.html?id=${encodeURIComponent(result.id)}`);
    } catch (error) {
      feedback.textContent = error.message;
      button.disabled = false;
    }
  });
  prepareForm();
}
