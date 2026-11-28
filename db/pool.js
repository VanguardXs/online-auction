require('dotenv').config({ quiet: true });

const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.error('Не задан DATABASE_URL. Создайте .env на основе .env.example.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
  enableChannelBinding: true,
});

pool.on('error', () => {
  console.error('Потеряно неактивное соединение с PostgreSQL.');
});

module.exports = pool;
