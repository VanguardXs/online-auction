async function api(path, options = {}) {
  const { readResponse, ...requestOptions } = options;
  const response = await fetch(path, { credentials: 'same-origin', ...requestOptions });
  readResponse?.(response);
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

function secondsUntil(endsAt, serverOffset) {
  return Math.max(0, Math.ceil((endsAt - Date.now() - serverOffset) / 1000));
}

function timeLeft(seconds) {
  if (!seconds) return 'Торги завершены';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours} ч ${minutes} мин ${seconds % 60} с`;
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
  const publishAfterLogin = new URLSearchParams(window.location.search).get('next') === 'lot-form';
  if (publishAfterLogin) {
    const switchLink = document.querySelector('[data-auth-switch]');
    switchLink.href += '?next=lot-form';
    if (page === 'login') document.querySelector('#auth-intent').hidden = false;
  }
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
        window.location.assign(publishAfterLogin ? '/lot-form.html' : '/');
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
  initHeader().then(({ user }) => {
    if (user) {
      for (const link of document.querySelectorAll('[data-create-lot]')) link.href = '/lot-form.html';
    }
  });
  const hero = document.querySelector('#hero');
  const featuredPanel = document.querySelector('#featured-lot');
  const featuredCountdown = document.querySelector('#featured-countdown');
  const state = document.querySelector('#catalog-state');
  const message = document.querySelector('#page-message');
  const createLink = document.querySelector('#catalog-create');
  const retryButton = document.querySelector('#catalog-retry');
  const grid = document.querySelector('#lot-grid');
  const filters = [...document.querySelectorAll('[data-filter]')];
  const socket = window.io ? io() : null;
  const emptyMessages = {
    all: 'В каталоге пока нет лотов.',
    open: 'Сейчас нет активных лотов.',
    closed: 'Пока нет завершённых лотов.',
  };
  let activeFilter = 'all';
  let featuredId = null;
  let featuredEnd = 0;
  let serverOffset = 0;
  let requestId = 0;
  let loading = false;
  let refreshPending = false;

  function setCatalogState(mode, text = '') {
    state.hidden = !mode;
    state.dataset.state = mode;
    message.textContent = text;
    createLink.hidden = mode !== 'empty' || activeFilter === 'closed';
    retryButton.hidden = mode !== 'error';
  }

  function subscribeFeatured() {
    const id = featuredId;
    if (id && socket?.connected) {
      socket.emit('joinLot', id, () => {
        if (featuredId === id) loadLots(true);
      });
    }
  }

  function renderFeatured(lots) {
    let nextLot;
    for (const lot of lots) {
      if (lot.status === 'open' && (!nextLot || Date.parse(lot.endsAt) < Date.parse(nextLot.endsAt))) {
        nextLot = lot;
      }
    }

    const previousId = featuredId;
    featuredId = nextLot ? String(nextLot.id) : null;
    featuredPanel.hidden = !nextLot;
    hero.classList.toggle('has-featured', Boolean(nextLot));
    if (!nextLot) return;

    featuredEnd = Date.parse(nextLot.endsAt);
    document.querySelector('#featured-title').textContent = nextLot.title;
    document.querySelector('#featured-price').textContent = money(nextLot.currentPrice);
    document.querySelector('#featured-link').href = `/lot.html?id=${encodeURIComponent(featuredId)}`;
    featuredCountdown.textContent = timeLeft(secondsUntil(featuredEnd, serverOffset));
    if (featuredId !== previousId) subscribeFeatured();
  }

  function lotCard(lot) {
    const card = document.createElement('a');
    card.className = 'lot-card';
    card.href = `/lot.html?id=${encodeURIComponent(lot.id)}`;

    const top = document.createElement('div');
    top.className = 'card-top';
    const status = document.createElement('span');
    status.className = `status ${lot.status}`;
    status.textContent = lot.status === 'open' ? 'Идут торги' : 'Завершён';
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '↗';
    top.append(status, arrow);

    const title = document.createElement('h3');
    title.textContent = lot.title;
    const bottom = document.createElement('div');
    bottom.className = 'card-bottom';
    const price = document.createElement('span');
    price.className = 'card-price';
    price.textContent = money(lot.currentPrice);
    const deadline = document.createElement('span');
    const label = document.createElement('small');
    label.textContent = 'Окончание';
    const ends = document.createElement('time');
    ends.className = 'card-end';
    ends.dateTime = lot.endsAt;
    ends.textContent = localDate(lot.endsAt);
    deadline.append(label, ends);
    bottom.append(price, deadline);

    card.append(top, title, bottom);
    return card;
  }

  async function loadLots(quiet = false) {
    if (quiet && loading) {
      refreshPending = true;
      return;
    }
    const id = ++requestId;
    loading = true;
    if (!quiet) {
      setCatalogState('loading', 'Загружаем лоты…');
      grid.replaceChildren();
    }
    try {
      const started = Date.now();
      let serverDate;
      const { lots } = await api('/api/lots?filter=all', {
        readResponse(response) { serverDate = Date.parse(response.headers.get('date')); },
      });
      if (id !== requestId) return;
      if (Number.isFinite(serverDate)) serverOffset = serverDate - (started + Date.now()) / 2;
      renderFeatured(lots);
      const visible = activeFilter === 'all' ? lots : lots.filter((lot) => lot.status === activeFilter);
      setCatalogState(visible.length ? '' : 'empty', visible.length ? '' : emptyMessages[activeFilter]);
      grid.replaceChildren(...visible.map(lotCard));
    } catch (_error) {
      if (id === requestId && !quiet) setCatalogState('error', 'Не удалось загрузить лоты.');
    } finally {
      if (id === requestId) {
        loading = false;
        if (refreshPending) {
          refreshPending = false;
          loadLots(true);
        }
      }
    }
  }

  for (const button of filters) {
    button.addEventListener('click', () => {
      activeFilter = button.dataset.filter;
      filters.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
      loadLots();
    });
  }
  retryButton.addEventListener('click', () => loadLots());
  socket?.on('connect', subscribeFeatured);
  socket?.on('lotChanged', (change) => {
    if (String(change.id) === featuredId) loadLots(true);
  });
  setInterval(() => {
    if (!featuredId) return;
    const seconds = secondsUntil(featuredEnd, serverOffset);
    featuredCountdown.textContent = timeLeft(seconds);
    if (!seconds && !loading) loadLots(true);
  }, 1000);
  loadLots();
}

if (page === 'lot') {
  const message = document.querySelector('#page-message');
  const id = new URLSearchParams(window.location.search).get('id');
  const sessionPromise = initHeader();
  const bidForm = document.querySelector('#bid-form');
  const bidAmount = bidForm.elements.amount;
  const bidMessage = document.querySelector('#bid-message');
  const priceDisplay = document.querySelector('#lot-price');
  let priceHighlightTimer;
  let bidAmountEdited = false;
  let serverOffset = 0;
  let endsAt = 0;
  let closedLoaded = false;
  let loading = false;
  let refreshPending = false;

  function countdown() {
    if (!endsAt) return;
    const seconds = secondsUntil(endsAt, serverOffset);
    document.querySelector('#lot-countdown').textContent = timeLeft(seconds);
    if (!seconds && !closedLoaded && !loading) loadLot();
  }

  function renderPrice(value) {
    const nextPrice = money(value);
    if (priceDisplay.textContent === nextPrice) return;
    if (priceDisplay.textContent) {
      clearTimeout(priceHighlightTimer);
      priceDisplay.classList.add('price-changed');
      priceHighlightTimer = setTimeout(() => priceDisplay.classList.remove('price-changed'), 900);
    }
    priceDisplay.textContent = nextPrice;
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
      const status = document.querySelector('#lot-status');
      status.className = `status ${lot.status}`;
      status.textContent = lot.status === 'open' ? 'Идут торги' : 'Завершён';
      document.querySelector('#lot-title').textContent = lot.title;
      document.querySelector('#lot-description').textContent = lot.description;
      renderPrice(lot.currentPrice);
      document.querySelector('#lot-start-price').textContent = money(lot.startPrice);
      document.querySelector('#lot-increment').textContent = money(lot.minIncrement);
      document.querySelector('#lot-bids').textContent = String(lot.bidCount);
      document.querySelector('#lot-ends').textContent = localDate(lot.endsAt);
      document.querySelector('#lot-seller').textContent = lot.sellerName;
      const history = document.querySelector('#bid-history');
      history.replaceChildren();
      for (const bid of bids) {
        const item = document.createElement('li');
        item.className = 'bid-row';
        const amount = document.createElement('strong');
        amount.textContent = money(bid.amount);
        const participant = document.createElement('span');
        participant.textContent = bid.bidderName;
        const time = document.createElement('time');
        time.dateTime = bid.createdAt;
        time.textContent = localDate(bid.createdAt);
        item.append(amount, participant, time);
        history.append(item);
      }
      if (!bids.length) {
        const empty = document.createElement('li');
        empty.className = 'history-empty';
        empty.textContent = 'Ставок не было';
        history.append(empty);
      }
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
      document.querySelector('#form-login').hidden = error?.status !== 401;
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
