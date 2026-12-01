const fs = require('node:fs/promises');
const path = require('node:path');
const pool = require('./pool');

async function main() {
  try {
    const files = ['schema.sql', 'migrations/001-lot-location-and-photo.sql', 'migrations/002-lot-category.sql'];
    for (const file of files) {
      const sql = await fs.readFile(path.join(__dirname, file), 'utf8');
      await pool.query(sql);
    }
    console.log('Схема базы данных применена.');
  } catch (_error) {
    console.error('Не удалось применить схему. Проверьте доступность PostgreSQL и DATABASE_URL.');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
