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

function createPriceRenderer(element) {
  let timer;
  return (value, sameLot = true) => {
    const next = money(value);
    if (!sameLot) {
      clearTimeout(timer);
      element.classList.remove('price-changed');
    } else if (element.textContent === next) {
      return;
    } else if (element.textContent) {
      clearTimeout(timer);
      element.classList.add('price-changed');
      timer = setTimeout(() => element.classList.remove('price-changed'), 750);
    }
    element.textContent = next;
  };
}

function lotLocation(lot) {
  return [lot.country, lot.city].filter(Boolean).join(', ');
}

function categoryLabel(category) {
  return lotCategories[category] || lotCategories.other;
}

function fillCategories(select) {
  for (const [value, label] of Object.entries(lotCategories)) select.add(new Option(label, value));
}

function setPhotoSource(image, url) {
  if (url && image.getAttribute('src') !== url) image.src = url;
  else if (!url) image.removeAttribute('src');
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

function initSectionNavigation(page) {
  const nav = document.querySelector('.main-nav');
  let active = nav?.querySelector('[aria-current]');
  if (!active) return;

  const header = nav.closest('.site-header');
  const links = [...nav.querySelectorAll('.nav-link')];
  const root = document.documentElement;

  function positionIndicator() {
    const bounds = nav.getBoundingClientRect();
    const label = active.getBoundingClientRect();
    nav.style.setProperty('--nav-x', `${label.left - bounds.left}px`);
    nav.style.setProperty('--nav-y', `${label.bottom - bounds.top - 2}px`);
    nav.style.setProperty('--nav-width', `${label.width}px`);
  }

  function updateLayout() {
    if (page === 'home') root.style.setProperty('--header-height', `${header.offsetHeight}px`);
    positionIndicator();
  }

  updateLayout();
  requestAnimationFrame(() => nav.classList.add('indicator-ready'));
  const observer = new ResizeObserver(updateLayout);
  observer.observe(header);
  observer.observe(nav);
  links.forEach((link) => observer.observe(link));
  if (page !== 'home') return;

  const sections = links.map((link) => document.getElementById(link.hash.slice(1)));
  let navigating = false;
  let navigationTimer;
  let scrollFrame;

  function select(link) {
    if (active === link) return;
    active.removeAttribute('aria-current');
    link.setAttribute('aria-current', 'location');
    active = link;
    positionIndicator();
  }

  function selectFromScroll() {
    const scrollTop = window.scrollY;
    const end = root.scrollHeight - root.clientHeight;
    if (end > 1 && scrollTop > 1 && scrollTop >= end - 2) {
      select(links.at(-1));
      return;
    }
    const readingLine = header.offsetHeight + 24;
    const index = sections.findLastIndex((section) => section.getBoundingClientRect().top <= readingLine);
    select(links[Math.max(0, index)]);
  }

  function finishAfterScroll() {
    clearTimeout(navigationTimer);
    navigationTimer = setTimeout(() => { navigating = false; }, 180);
  }

  function selectTarget(link) {
    navigating = true;
    select(link);
    finishAfterScroll();
  }

  function onScroll() {
    if (navigating) {
      finishAfterScroll();
    } else if (!scrollFrame) {
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = undefined;
        if (!navigating) selectFromScroll();
      });
    }
  }

  function selectFromHash() {
    const link = links.find((candidate) => candidate.hash === window.location.hash);
    if (link) selectTarget(link);
    else {
      navigating = false;
      onScroll();
    }
  }

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const anchor = event.target.closest('a[href^="#"]');
    const link = anchor && links.find((candidate) => candidate.hash === anchor.hash);
    if (link) selectTarget(link);
  });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('hashchange', selectFromHash);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      navigating = false;
      onScroll();
    } else {
      selectFromHash();
    }
  });
  selectFromHash();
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

const brandLogo = document.querySelector('.brand-logo');
if (brandLogo) {
  const hideLogo = () => { brandLogo.hidden = true; };
  if (brandLogo.complete && !brandLogo.naturalWidth) hideLogo();
  else brandLogo.addEventListener('error', hideLogo, { once: true });
}

const page = document.body.dataset.page;
initSectionNavigation(page);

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
  const featuredPhoto = document.querySelector('#featured-photo');
  const renderFeaturedPrice = createPriceRenderer(document.querySelector('#featured-price'));
  const state = document.querySelector('#catalog-state');
  const message = document.querySelector('#page-message');
  const createLink = document.querySelector('#catalog-create');
  const retryButton = document.querySelector('#catalog-retry');
  const grid = document.querySelector('#lot-grid');
  const categoryFilter = document.querySelector('#category-filter');
  const popularSection = document.querySelector('#popular-lots');
  const popularGrid = document.querySelector('#popular-grid');
  const filters = [...document.querySelectorAll('[data-filter]')];
  fillCategories(categoryFilter);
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
    featuredPhoto.hidden = !nextLot.photoUrl;
    setPhotoSource(featuredPhoto, nextLot.photoUrl);
    renderFeaturedPrice(nextLot.currentPrice, featuredId === previousId);
    document.querySelector('#featured-link').href = `/lot.html?id=${encodeURIComponent(featuredId)}`;
    featuredCountdown.textContent = timeLeft(secondsUntil(featuredEnd, serverOffset));
  }

  function lotCard(lot, popular = false) {
    const card = document.createElement('a');
    card.className = 'lot-card';
    card.href = `/lot.html?id=${encodeURIComponent(lot.id)}`;
    if (lot.photoUrl) {
      const photo = document.createElement('img');
      photo.className = 'lot-image card-photo';
      photo.src = lot.photoUrl;
      photo.alt = '';
      photo.loading = 'lazy';
      card.append(photo);
    }
    const content = document.createElement('div');
    content.className = 'card-content';

    const top = document.createElement('div');
    top.className = 'card-top';
    const status = document.createElement('span');
    status.className = `status ${lot.status}`;
    status.textContent = lot.status === 'open' ? 'Идут торги' : 'Завершён';
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '↗';
    top.append(status, arrow);

    const caption = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = lot.title;
    const category = document.createElement('p');
    category.className = 'card-category';
    category.textContent = categoryLabel(lot.category);
    caption.append(title, category);
    const location = lotLocation(lot);
    if (location) {
      const place = document.createElement('p');
      place.className = 'card-location';
      place.textContent = location;
      caption.append(place);
    }
    if (popular) {
      const count = document.createElement('p');
      count.className = 'card-bid-count';
      count.textContent = `Ставок: ${lot.bidCount}`;
      caption.append(count);
    }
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

    content.append(top, caption, bottom);
    card.append(content);
    return card;
  }

  function renderPopular(lots) {
    const popular = lots.filter((lot) => lot.status === 'open' && lot.bidCount > 0)
      .sort((a, b) => b.bidCount - a.bidCount || Date.parse(a.endsAt) - Date.parse(b.endsAt))
      .slice(0, 3);
    popularSection.hidden = !popular.length;
    popularGrid.replaceChildren(...popular.map((lot) => lotCard(lot, true)));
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
      renderPopular(lots);
      const category = categoryFilter.value;
      const visible = lots.filter((lot) => (activeFilter === 'all' || lot.status === activeFilter) &&
        (category === 'all' || category === (lot.category || 'other')));
      const empty = category === 'all' ? emptyMessages[activeFilter] : 'В этой категории нет лотов по выбранному фильтру.';
      setCatalogState(visible.length ? '' : 'empty', visible.length ? '' : empty);
      grid.replaceChildren(...visible.map((lot) => lotCard(lot)));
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
  categoryFilter.addEventListener('change', () => loadLots());
  retryButton.addEventListener('click', () => loadLots());
  socket?.on('connect', () => socket.emit('joinCatalog', () => loadLots(true)));
  socket?.on('lotChanged', () => loadLots(true));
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
  const renderPrice = createPriceRenderer(document.querySelector('#lot-price'));
  const layout = document.querySelector('#lot-layout');
  const lotPhoto = document.querySelector('#lot-photo');
  const photoButton = document.querySelector('#lot-photo-button');
  const photoDialog = document.querySelector('#photo-dialog');
  const zoomedPhoto = document.querySelector('#zoomed-photo');
  const locationRow = document.querySelector('#lot-location-row');
  const locationLabel = document.querySelector('#lot-location');
  const history = document.querySelector('#bid-history');
  const winner = document.querySelector('#winner');
  const winnerMessage = document.querySelector('#winner-message');
  let lastBidKeys;
  let bidAmountEdited = false;
  let serverOffset = 0;
  let endsAt = 0;
  let closedLoaded = false;
  let loading = false;
  let refreshPending = false;

  photoButton.addEventListener('click', () => {
    zoomedPhoto.src = lotPhoto.src;
    photoDialog.showModal();
  });

  function countdown() {
    if (!endsAt) return;
    const seconds = secondsUntil(endsAt, serverOffset);
    document.querySelector('#lot-countdown').textContent = timeLeft(seconds);
    if (!seconds && !closedLoaded && !loading) loadLot();
  }

  function renderHistory(bids) {
    const keys = bids.map((bid) => JSON.stringify([bid.amount, bid.bidderName, bid.createdAt]));
    if (lastBidKeys && keys.length === lastBidKeys.length && keys.every((key, index) => key === lastBidKeys[index])) return;

    const previousBids = lastBidKeys ? new Set(lastBidKeys) : null;
    const rows = bids.map((bid, index) => {
      const item = document.createElement('li');
      item.className = 'bid-row';
      if (previousBids && !previousBids.has(keys[index])) item.classList.add('bid-row-new');
      const amount = document.createElement('strong');
      amount.textContent = money(bid.amount);
      const participant = document.createElement('span');
      participant.textContent = bid.bidderName;
      const time = document.createElement('time');
      time.dateTime = bid.createdAt;
      time.textContent = localDate(bid.createdAt);
      item.append(amount, participant, time);
      return item;
    });
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.className = 'history-empty';
      empty.textContent = 'Ставок не было';
      rows.push(empty);
    }
    history.replaceChildren(...rows);
    lastBidKeys = keys;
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
      photoButton.hidden = !lot.photoUrl;
      layout.classList.toggle('has-photo', Boolean(lot.photoUrl));
      setPhotoSource(lotPhoto, lot.photoUrl);
      document.querySelector('#lot-category-label').textContent = categoryLabel(lot.category);
      const location = lotLocation(lot);
      locationRow.hidden = !location;
      locationLabel.textContent = location;
      renderPrice(lot.currentPrice);
      document.querySelector('#lot-start-price').textContent = money(lot.startPrice);
      document.querySelector('#lot-increment').textContent = money(lot.minIncrement);
      document.querySelector('#lot-bids').textContent = String(lot.bidCount);
      document.querySelector('#lot-ends').textContent = localDate(lot.endsAt);
      document.querySelector('#lot-seller').textContent = lot.sellerName;
      renderHistory(bids);
      if (closedLoaded) {
        const result = lot.winnerName
          ? `Победитель: ${lot.winnerName}. Итоговая цена: ${money(lot.finalPrice)}.`
          : 'Ставок не было';
        if (winnerMessage.textContent !== result) winnerMessage.textContent = result;
      }
      winner.hidden = !closedLoaded;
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
  const category = form.elements.category;
  const photoInput = form.elements.photo;
  const preview = document.querySelector('#photo-preview');
  const photoMessage = document.querySelector('#photo-message');
  const photoSize = document.querySelector('#photo-size');
  const removeButton = document.querySelector('#photo-remove');
  const photoLimit = 2 * 1024 * 1024;
  const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
  let savedPhoto = null;
  let removePhoto = false;
  let previewUrl;
  let preparedPhoto;
  let photoSelection = 0;
  fillCategories(category);
  endsInput.min = localInputDate(Date.now() + 60 * 1000);

  function updatePreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = preparedPhoto ? URL.createObjectURL(preparedPhoto) : null;
    const source = previewUrl || (!removePhoto && savedPhoto);
    preview.hidden = !source;
    setPhotoSource(preview, source);
    removeButton.hidden = !photoInput.files.length && !source;
  }

  async function resizePhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
      let scale = Math.min(1, 2000 / Math.max(image.naturalWidth, image.naturalHeight));
      for (let attempt = 0; attempt < 8; attempt++) {
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const result = await new Promise((resolve) => canvas.toBlob(resolve, type, .86));
        if (result?.size && result.size <= photoLimit && photoTypes.includes(result.type)) return result;
        scale *= .75;
      }
      throw new Error('Не удалось уменьшить фото до 2 МБ');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function preparePhoto() {
    const selection = ++photoSelection;
    preparedPhoto = undefined;
    photoMessage.textContent = '';
    photoSize.textContent = '';
    photoInput.setCustomValidity('');
    updatePreview();
    const file = photoInput.files[0];
    if (!file) return;
    if (!file.size || !photoTypes.includes(file.type)) {
      const error = 'Выберите непустое фото в формате JPEG, PNG или WebP.';
      photoInput.setCustomValidity(error);
      photoMessage.textContent = error;
      return;
    }
    const oversized = file.size > photoLimit;
    if (oversized) {
      photoInput.setCustomValidity('Дождитесь обработки фото.');
      photoSize.textContent = 'Уменьшаем фото…';
    }
    try {
      const result = oversized ? await resizePhoto(file) : file;
      if (selection !== photoSelection) return;
      preparedPhoto = result;
      removePhoto = false;
      const size = Math.ceil(result.size / 1024).toLocaleString('ru-RU');
      photoSize.textContent = oversized ? `Фото уменьшено до ${size} КБ.` : `Размер фото — ${size} КБ.`;
      photoInput.setCustomValidity('');
      updatePreview();
    } catch (_error) {
      if (selection !== photoSelection) return;
      const error = 'Не удалось уменьшить фото. Выберите другой файл.';
      photoSize.textContent = '';
      photoInput.setCustomValidity(error);
      photoMessage.textContent = error;
    }
  }

  function readPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ type: file.type, base64: reader.result.split(',')[1] });
      reader.onerror = () => reject(new Error('Не удалось прочитать фото.'));
      reader.readAsDataURL(file);
    });
  }

  photoInput.addEventListener('change', preparePhoto);
  removeButton.addEventListener('click', () => {
    photoInput.value = '';
    removePhoto = Boolean(savedPhoto);
    preparePhoto();
  });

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
        category.value = lot.category || 'other';
        form.elements.country.value = lot.country || '';
        form.elements.city.value = lot.city || '';
        form.elements.startPrice.value = lot.startPrice;
        form.elements.minIncrement.value = lot.minIncrement;
        form.elements.endsAt.value = localInputDate(lot.endsAt);
        savedPhoto = lot.photoUrl;
        updatePreview();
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
    const button = form.querySelector('button[type="submit"]');
    feedback.textContent = '';
    button.disabled = true;
    const values = Object.fromEntries(new FormData(form));
    try {
      delete values.photo;
      if (preparedPhoto) values.photo = await readPhoto(preparedPhoto);
      else if (removePhoto) values.photo = null;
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
