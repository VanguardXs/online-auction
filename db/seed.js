if (process.env.NODE_ENV === 'production') {
  console.error('Тестовые данные нельзя добавлять в production.');
  process.exit(1);
}

const bcrypt = require('bcrypt');
const pool = require('./pool');

const users = [
  { name: 'Алия', email: 'aliya@auction.example.test' },
  { name: 'Бекзат', email: 'bekzat@auction.example.test' },
  { name: 'Вера', email: 'vera@auction.example.test' },
  { name: 'Данияр', email: 'daniyar@auction.example.test' },
  { name: 'Елена', email: 'elena@auction.example.test' },
];

const lots = [
  { seller: 0, title: 'Тестовый фотоаппарат', description: 'Плёночный фотоаппарат в рабочем состоянии', startPrice: 20000, increment: 1000, daysFromNow: 14 },
  { seller: 1, title: 'Тестовая гитара', description: 'Акустическая гитара', startPrice: 30000, increment: 2000, daysFromNow: 7 },
  { seller: 2, title: 'Тестовая книга', description: 'Книга в твёрдом переплёте', startPrice: 3000, increment: 500, daysFromNow: -7 },
  { seller: 3, title: 'Тестовые часы', description: 'Настольные часы', startPrice: 10000, increment: 1000, daysFromNow: -2 },
  { seller: 4, title: 'Тестовая лампа', description: 'Настольная лампа без ставок', startPrice: 5000, increment: 500, daysFromNow: 21 },
];

const bids = [
  { lot: 0, bidder: 1, amount: 21000 },
  { lot: 0, bidder: 2, amount: 22000 },
  { lot: 1, bidder: 0, amount: 32000 },
  { lot: 2, bidder: 3, amount: 3500 },
  { lot: 3, bidder: 4, amount: 11000 },
];

async function main() {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const passwordHash = await bcrypt.hash('DemoAuction91!', 10);
    const userIds = [];
    const lotIds = [];

    for (const user of users) {
      await client.query(
        'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING',
        [user.name, user.email, passwordHash],
      );
      const result = await client.query('SELECT id FROM users WHERE email = $1', [user.email]);
      userIds.push(result.rows[0].id);
    }

    for (const lot of lots) {
      const sellerId = userIds[lot.seller];
      const existing = await client.query(
        'SELECT id FROM lots WHERE seller_id = $1 AND title = $2 ORDER BY id LIMIT 1',
        [sellerId, lot.title],
      );
      if (existing.rows.length) {
        lotIds.push(existing.rows[0].id);
        continue;
      }

      const endsAt = new Date(Date.now() + lot.daysFromNow * 24 * 60 * 60 * 1000);
      const inserted = await client.query(
        'INSERT INTO lots (seller_id, title, description, start_price, min_increment, ends_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [sellerId, lot.title, lot.description, lot.startPrice, lot.increment, endsAt],
      );
      lotIds.push(inserted.rows[0].id);
    }

    for (const bid of bids) {
      const lotId = lotIds[bid.lot];
      const bidderId = userIds[bid.bidder];
      const existing = await client.query(
        'SELECT id FROM bids WHERE lot_id = $1 AND bidder_id = $2 AND amount = $3 LIMIT 1',
        [lotId, bidderId, bid.amount],
      );
      if (existing.rows.length) continue;

      await client.query(
        'INSERT INTO bids (lot_id, bidder_id, amount) VALUES ($1, $2, $3)',
        [lotId, bidderId, bid.amount],
      );
    }

    await client.query('COMMIT');
    console.log('Тестовые данные добавлены (повторный запуск не создаёт дубликаты).');
  } catch (_error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (_rollbackError) {
        // The original error is enough for the user; do not reveal connection details.
      }
    }
    console.error('Не удалось добавить тестовые данные. Проверьте схему и доступность PostgreSQL.');
    process.exitCode = 1;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

main();
