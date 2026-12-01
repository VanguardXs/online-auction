const { json } = require('express');
const pool = require('./db/pool');
const { requireUser } = require('./auth');
const lotCategories = require('./public/lot-categories');

const MAX_BIGINT = 9223372036854775807n;
const PHOTO_LIMIT = 2 * 1024 * 1024;
const PHOTO_BASE64_LIMIT = 4 * Math.ceil(PHOTO_LIMIT / 3);
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');
const parseLotJson = json({ limit: PHOTO_BASE64_LIMIT + 32 * 1024 });
const bidJson = json({ limit: '10kb' });
const LOT_FIELDS = `
  l.id, l.seller_id AS "sellerId", l.title, l.description,
  l.country, l.city, l.category,
  CASE WHEN l.photo_type IS NOT NULL THEN '/api/lots/' || l.id || '/photo' END AS "photoUrl",
  l.start_price AS "startPrice", l.min_increment AS "minIncrement",
  l.ends_at AS "endsAt", l.created_at AS "createdAt",
  COALESCE(top_bid.amount, l.start_price) AS "currentPrice",
  COALESCE(bid_count.count, 0)::integer AS "bidCount",
  CASE WHEN l.ends_at > clock_timestamp() THEN 'open' ELSE 'closed' END AS status
`;
const LOT_JOINS = `
  LEFT JOIN LATERAL (
    SELECT b.amount, b.bidder_id
    FROM bids b WHERE b.lot_id = l.id
    ORDER BY b.amount DESC, b.created_at ASC, b.id ASC LIMIT 1
  ) top_bid ON TRUE
  LEFT JOIN LATERAL (
    SELECT COUNT(*) AS count FROM bids b WHERE b.lot_id = l.id
  ) bid_count ON TRUE
`;

function lotJson(request, response, next) {
  parseLotJson(request, response, (error) => {
    if (error?.type === 'entity.too.large') {
      return response.status(413).json({ error: 'Данные лота слишком большие. Итоговое фото должно быть до 2 МБ.' });
    }
    next(error);
  });
}

function positiveBigint(value) {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) return null;
  const text = String(value);
  return /^[1-9]\d*$/.test(text) && BigInt(text) <= MAX_BIGINT ? text : null;
}

function placeInput(value) {
  if (value === undefined) return undefined;
  const text = value === null ? '' : typeof value === 'string' ? value.trim() : null;
  if (text === null || text.length > 80 || text.includes('\0')) {
    throw failure(400, 'Страна и город должны содержать не более 80 символов');
  }
  return text;
}

function imageType(data) {
  if (data.length >= 8 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff &&
      data.at(-2) === 0xff && data.at(-1) === 0xd9) {
    return 'image/jpeg';
  }
  if (data.length >= 45 && data.subarray(0, 8).equals(PNG_SIGNATURE) && data.readUInt32BE(8) === 13 &&
      data.toString('ascii', 12, 16) === 'IHDR' && data.subarray(-PNG_END.length).equals(PNG_END)) {
    return 'image/png';
  }
  if (data.length >= 20 && data.toString('latin1', 0, 4) === 'RIFF' &&
      data.readUInt32LE(4) === data.length - 8 && data.toString('latin1', 8, 12) === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(data.toString('latin1', 12, 16))) {
    return 'image/webp';
  }
  return null;
}

function photoInput(photo) {
  if (photo === undefined || photo === null) return photo;
  if (typeof photo !== 'object' || typeof photo.base64 !== 'string') {
    throw failure(400, 'Некорректные данные фото');
  }
  const tooLarge = () => failure(413, 'Фото должно быть не больше 2 МБ');
  if (photo.base64.length > PHOTO_BASE64_LIMIT) throw tooLarge();
  const data = Buffer.from(photo.base64, 'base64');
  if (data.length > PHOTO_LIMIT) throw tooLarge();
  const type = imageType(data);
  if (!type || type !== photo.type || data.toString('base64') !== photo.base64) {
    throw failure(400, 'Загрузите фото в формате JPEG, PNG или WebP');
  }
  return { type, data };
}

function lotInput(body) {
  if (!body || typeof body !== 'object') return null;
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const startPrice = positiveBigint(body.startPrice);
  const minIncrement = positiveBigint(body.minIncrement);
  const endsAt = body.endsAt;
  if (title.length < 3 || title.length > 120 || description.length < 1 || description.length > 2000 ||
      !startPrice || !minIncrement || typeof endsAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(endsAt) ||
      !Number.isFinite(Date.parse(endsAt)) || Date.parse(endsAt) <= Date.now()) return null;
  const category = body.category;
  if (category !== undefined && (typeof category !== 'string' || !Object.hasOwn(lotCategories, category))) {
    throw failure(400, 'Выберите допустимую категорию');
  }
  return {
    title, description, startPrice, minIncrement, endsAt, category,
    country: placeInput(body.country), city: placeInput(body.city), photo: photoInput(body.photo),
  };
}

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function changeLot(request, response, action) {
  const id = positiveBigint(request.params.id);
  if (!id) return response.status(400).json({ error: 'Неверный ID лота' });
  let client;
  let started = false;
  try {
    const input = action === 'update' ? lotInput(request.body) : null;
    if (action === 'update' && !input) return response.status(400).json({ error: 'Проверьте данные лота' });
    client = await pool.connect();
    await client.query('BEGIN');
    started = true;
    const locked = await client.query('SELECT seller_id FROM lots WHERE id = $1 FOR UPDATE', [id]);
    if (!locked.rows.length) throw failure(404, 'Лот не найден');
    if (locked.rows[0].seller_id !== request.user.id) throw failure(403, 'Это чужой лот');

    // Проверка времени выполняется после блокировки, по часам PostgreSQL.
    const state = await client.query(
      'SELECT ends_at <= clock_timestamp() AS expired, EXISTS (SELECT 1 FROM bids WHERE lot_id = $1) AS has_bids FROM lots WHERE id = $1',
      [id],
    );
    if (state.rows[0].has_bids || state.rows[0].expired) {
      throw failure(409, 'Лот со ставками или завершённый изменить нельзя');
    }

    let result;
    if (action === 'update') {
      result = await client.query(
        `UPDATE lots SET title = $1, description = $2, start_price = $3, min_increment = $4, ends_at = $5,
           country = NULLIF(COALESCE($7, country), ''), city = NULLIF(COALESCE($8, city), ''),
           photo_type = CASE WHEN $9 THEN $10 ELSE photo_type END,
           photo_data = CASE WHEN $9 THEN $11 ELSE photo_data END,
           category = COALESCE($12, category)
         WHERE id = $6 AND ends_at > clock_timestamp() AND $5::timestamptz > clock_timestamp() RETURNING id`,
        [input.title, input.description, input.startPrice, input.minIncrement, input.endsAt, id,
          input.country, input.city, input.photo !== undefined, input.photo?.type, input.photo?.data, input.category],
      );
      if (!result.rows.length) throw failure(409, 'Срок лота истёк');
    } else {
      result = await client.query('DELETE FROM lots WHERE id = $1 AND ends_at > clock_timestamp() RETURNING id', [id]);
      if (!result.rows.length) throw failure(409, 'Срок лота истёк');
    }
    await client.query('COMMIT');
    started = false;
    if (action === 'update') response.json({ id: result.rows[0].id });
    else response.status(204).end();
  } catch (error) {
    if (started) {
      try { await client.query('ROLLBACK'); } catch (_rollbackError) { /* соединение уже могло закрыться */ }
    }
    if (error.status) response.status(error.status).json({ error: error.message });
    else if (error.code === '23503') response.status(409).json({ error: 'У лота уже есть ставки' });
    else response.status(503).json({ error: 'База данных недоступна' });
  } finally {
    if (client) client.release();
  }
}

function addLotRoutes(app, io) {
  app.get('/api/lots', async (request, response) => {
    const filter = request.query.filter || 'all';
    if (!['all', 'open', 'closed'].includes(filter)) return response.status(400).json({ error: 'Неверный фильтр' });
    const category = request.query.category ?? 'all';
    if (typeof category !== 'string' || (category !== 'all' && !Object.hasOwn(lotCategories, category))) {
      return response.status(400).json({ error: 'Неверная категория' });
    }
    try {
      const result = await pool.query(
        `SELECT ${LOT_FIELDS} FROM lots l ${LOT_JOINS}
         WHERE ($1::text = 'all' OR ($1 = 'open' AND l.ends_at > clock_timestamp()) OR ($1 = 'closed' AND l.ends_at <= clock_timestamp()))
           AND ($2::text = 'all' OR l.category = $2)
         ORDER BY l.created_at DESC, l.id DESC`,
        [filter, category],
      );
      const lots = result.rows.map(({ description, sellerId, createdAt, ...lot }) => lot);
      response.json({ lots });
    } catch (_error) {
      response.status(503).json({ error: 'База данных недоступна' });
    }
  });

  app.get('/api/lots/:id', async (request, response) => {
    const id = positiveBigint(request.params.id);
    if (!id) return response.status(400).json({ error: 'Неверный ID лота' });
    try {
      const result = await pool.query(
        `SELECT ${LOT_FIELDS}, clock_timestamp() AS "serverTime", seller.name AS "sellerName",
          CASE WHEN l.ends_at <= clock_timestamp() THEN winner.name ELSE NULL END AS "winnerName",
          CASE WHEN l.ends_at <= clock_timestamp() AND top_bid.amount IS NOT NULL THEN top_bid.amount ELSE NULL END AS "finalPrice"
         FROM lots l JOIN users seller ON seller.id = l.seller_id
         ${LOT_JOINS} LEFT JOIN users winner ON winner.id = top_bid.bidder_id
         WHERE l.id = $1`,
        [id],
      );
      if (!result.rows.length) return response.status(404).json({ error: 'Лот не найден' });
      response.json({ lot: result.rows[0] });
    } catch (_error) {
      response.status(503).json({ error: 'База данных недоступна' });
    }
  });

  app.get('/api/lots/:id/bids', async (request, response) => {
    const id = positiveBigint(request.params.id);
    if (!id) return response.status(400).json({ error: 'Неверный ID лота' });
    try {
      const result = await pool.query(
        `SELECT b.amount, b.created_at AS "createdAt", u.name AS "bidderName"
         FROM bids b JOIN users u ON u.id = b.bidder_id
         WHERE b.lot_id = $1 ORDER BY b.created_at DESC, b.id DESC`, [id],
      );
      response.json({ bids: result.rows });
    } catch (_error) {
      response.status(503).json({ error: 'База данных недоступна' });
    }
  });

  app.get('/api/lots/:id/photo', async (request, response) => {
    const id = positiveBigint(request.params.id);
    if (!id) return response.status(400).json({ error: 'Неверный ID лота' });
    try {
      const { rows } = await pool.query(
        'SELECT photo_type, photo_data FROM lots WHERE id = $1 AND photo_type IS NOT NULL', [id],
      );
      if (!rows.length) return response.status(404).json({ error: 'Фото не найдено' });
      response.set({
        'Content-Type': rows[0].photo_type,
        'Cache-Control': 'public, no-cache',
        'X-Content-Type-Options': 'nosniff',
      }).send(rows[0].photo_data);
    } catch (_error) {
      response.status(503).json({ error: 'База данных недоступна' });
    }
  });

  app.post('/api/lots/:id/bids', requireUser, bidJson, async (request, response) => {
    const id = positiveBigint(request.params.id);
    if (!id) return response.status(400).json({ error: 'Неверный ID лота' });
    const amount = positiveBigint(request.body && request.body.amount);
    if (!amount) return response.status(400).json({ error: 'Укажите положительную целую сумму в тенге' });
    let client;
    let started = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      started = true;
      // Блокировка лота сериализует ставки: второй запрос увидит первую ставку после её COMMIT.
      const locked = await client.query('SELECT seller_id, start_price, min_increment FROM lots WHERE id = $1 FOR UPDATE', [id]);
      if (!locked.rows.length) throw failure(404, 'Лот не найден');
      if (String(locked.rows[0].seller_id) === String(request.user.id)) throw failure(403, 'Нельзя ставить на свой лот');
      const time = await client.query('SELECT ends_at <= clock_timestamp() AS expired FROM lots WHERE id = $1', [id]);
      if (time.rows[0].expired) throw failure(409, 'Торги завершены');
      const top = await client.query('SELECT amount FROM bids WHERE lot_id = $1 ORDER BY amount DESC, created_at ASC, id ASC LIMIT 1', [id]);
      const minimum = top.rows.length
        ? BigInt(top.rows[0].amount) + BigInt(locked.rows[0].min_increment)
        : BigInt(locked.rows[0].start_price);
      if (BigInt(amount) < minimum || minimum > MAX_BIGINT) {
        const error = failure(409, `Минимальная ставка: ${minimum} ₸`);
        error.minimum = String(minimum);
        throw error;
      }
      const inserted = await client.query(
        `INSERT INTO bids (lot_id, bidder_id, amount)
         SELECT id, $2, $3 FROM lots WHERE id = $1 AND ends_at > clock_timestamp()
         RETURNING id`,
        [id, request.user.id, amount],
      );
      if (!inserted.rows.length) throw failure(409, 'Торги завершены');
      await client.query('COMMIT');
      started = false;
      // Событие идёт только после COMMIT: клиенты сразу могут перечитать новую ставку через API.
      io.to(`lot:${id}`).to('catalog').emit('lotChanged', { id });
      response.status(201).json({ id: inserted.rows[0].id });
    } catch (error) {
      if (started) {
        try { await client.query('ROLLBACK'); } catch (_rollbackError) { /* соединение могло закрыться */ }
      }
      if (error.status) response.status(error.status).json({ error: error.message, ...(error.minimum && { minimum: error.minimum }) });
      else response.status(503).json({ error: 'База данных недоступна' });
    } finally {
      if (client) client.release();
    }
  });

  app.post('/api/lots', requireUser, lotJson, async (request, response) => {
    try {
      const input = lotInput(request.body);
      if (!input) return response.status(400).json({ error: 'Проверьте данные лота' });
      const result = await pool.query(
        `INSERT INTO lots (seller_id, title, description, start_price, min_increment, ends_at, country, city, photo_type, photo_data, category)
         SELECT $1, $2, $3, $4, $5, $6::timestamptz, NULLIF($7, ''), NULLIF($8, ''), $9, $10, COALESCE($11, 'other')
         WHERE $6::timestamptz > clock_timestamp() RETURNING id`,
        [request.user.id, input.title, input.description, input.startPrice, input.minIncrement, input.endsAt,
          input.country, input.city, input.photo?.type, input.photo?.data, input.category],
      );
      if (!result.rows.length) return response.status(400).json({ error: 'Дата окончания должна быть в будущем' });
      response.status(201).json({ id: result.rows[0].id });
    } catch (error) {
      if (error.status) response.status(error.status).json({ error: error.message });
      else response.status(503).json({ error: 'База данных недоступна' });
    }
  });

  app.put('/api/lots/:id', requireUser, lotJson, (request, response) => changeLot(request, response, 'update'));
  app.delete('/api/lots/:id', requireUser, (request, response) => changeLot(request, response, 'delete'));
}

module.exports = { addLotRoutes };
