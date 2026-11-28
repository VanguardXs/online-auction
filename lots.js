const pool = require('./db/pool');
const { requireUser } = require('./auth');

const MAX_BIGINT = 9223372036854775807n;
const LOT_FIELDS = `
  l.id, l.seller_id AS "sellerId", l.title, l.description,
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

function positiveBigint(value) {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) return null;
  const text = String(value);
  return /^[1-9]\d*$/.test(text) && BigInt(text) <= MAX_BIGINT ? text : null;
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
  return { title, description, startPrice, minIncrement, endsAt };
}

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function changeLot(request, response, action) {
  const id = positiveBigint(request.params.id);
  if (!id) return response.status(400).json({ error: 'Неверный ID лота' });
  const input = action === 'update' ? lotInput(request.body) : null;
  if (action === 'update' && !input) return response.status(400).json({ error: 'Проверьте данные лота' });

  let client;
  let started = false;
  try {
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
        'UPDATE lots SET title = $1, description = $2, start_price = $3, min_increment = $4, ends_at = $5 WHERE id = $6 AND ends_at > clock_timestamp() AND $5::timestamptz > clock_timestamp() RETURNING id',
        [input.title, input.description, input.startPrice, input.minIncrement, input.endsAt, id],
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
    try {
      const result = await pool.query(
        `SELECT ${LOT_FIELDS} FROM lots l ${LOT_JOINS}
         WHERE ($1::text = 'all' OR ($1 = 'open' AND l.ends_at > clock_timestamp()) OR ($1 = 'closed' AND l.ends_at <= clock_timestamp()))
         ORDER BY l.created_at DESC, l.id DESC`,
        [filter],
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

  app.post('/api/lots/:id/bids', requireUser, async (request, response) => {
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
      io.to(`lot:${id}`).emit('lotChanged', { id });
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

  app.post('/api/lots', requireUser, async (request, response) => {
    const input = lotInput(request.body);
    if (!input) return response.status(400).json({ error: 'Проверьте данные лота' });
    try {
      const result = await pool.query(
        `INSERT INTO lots (seller_id, title, description, start_price, min_increment, ends_at)
         SELECT $1, $2, $3, $4, $5, $6::timestamptz WHERE $6::timestamptz > clock_timestamp() RETURNING id`,
        [request.user.id, input.title, input.description, input.startPrice, input.minIncrement, input.endsAt],
      );
      if (!result.rows.length) return response.status(400).json({ error: 'Дата окончания должна быть в будущем' });
      response.status(201).json({ id: result.rows[0].id });
    } catch (_error) {
      response.status(503).json({ error: 'База данных недоступна' });
    }
  });

  app.put('/api/lots/:id', requireUser, (request, response) => changeLot(request, response, 'update'));
  app.delete('/api/lots/:id', requireUser, (request, response) => changeLot(request, response, 'delete'));
}

module.exports = { addLotRoutes };
