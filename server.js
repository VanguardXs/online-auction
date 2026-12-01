const express = require('express');
const http = require('node:http');
const { Server } = require('socket.io');
const path = require('node:path');
const pool = require('./db/pool');
const { addAuthRoutes, checkOrigin } = require('./auth');
const { addLotRoutes } = require('./lots');

const onRender = process.env.RENDER === 'true';
if (onRender && !process.env.APP_ORIGIN && process.env.RENDER_EXTERNAL_URL) {
  process.env.APP_ORIGIN = process.env.RENDER_EXTERNAL_URL;
}
if (!process.env.APP_ORIGIN) {
  console.error('Не задан APP_ORIGIN. Укажите адрес приложения в .env.');
  process.exit(1);
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.APP_ORIGIN },
  allowRequest: (request, callback) => {
    let allowed = request.headers.origin === process.env.APP_ORIGIN;
    // Same-origin polling GET может не иметь Origin; браузер передаёт Referer.
    if (!request.headers.origin && request.headers.referer && request._query.transport === 'polling') {
      try { allowed = new URL(request.headers.referer).origin === process.env.APP_ORIGIN; } catch (_error) { /* неверный Referer */ }
    }
    callback(null, allowed);
  },
});
io.on('connection', (socket) => {
  socket.on('joinCatalog', async (confirmJoin) => {
    await socket.join('catalog');
    if (typeof confirmJoin === 'function') confirmJoin();
  });
  socket.on('joinLot', async (id, confirmJoin) => {
    if (typeof id !== 'string' || !/^[1-9]\d*$/.test(id) || BigInt(id) > 9223372036854775807n) return;
    for (const room of socket.rooms) if (room.startsWith('lot:')) socket.leave(room);
    await socket.join(`lot:${id}`);
    if (typeof confirmJoin === 'function') confirmJoin();
  });
});
app.use('/api/auth', (request, response, next) => {
  if (request.method === 'POST') return checkOrigin(request, response, next);
  next();
});
app.use('/api/lots', (request, response, next) => {
  if (['POST', 'PUT', 'DELETE'].includes(request.method)) return checkOrigin(request, response, next);
  next();
});
app.use('/api/auth', express.json({ limit: '10kb' }));

app.get('/api/health', async (_request, response) => {
  try {
    await pool.query('SELECT 1');
    response.status(200).json({ status: 'ok', database: 'connected' });
  } catch (_error) {
    response.status(503).json({ status: 'error', message: 'База данных недоступна' });
  }
});

addAuthRoutes(app);
addLotRoutes(app, io);
app.use(express.static(path.join(__dirname, 'public')));

app.use((error, _request, response, next) => {
  if (error instanceof SyntaxError && error.status === 400) {
    return response.status(400).json({ error: 'Некорректный JSON' });
  }
  if (error.type === 'entity.too.large') {
    return response.status(413).json({ error: 'Слишком большой запрос' });
  }
  next(error);
});

const port = Number(process.env.PORT || 3000);
server.listen({ port, host: onRender ? '0.0.0.0' : undefined }, () => {
  console.log(`Сервер запущен на порту ${port}`);
});
