const bcrypt = require('bcrypt');
const crypto = require('node:crypto');
const { isIP } = require('node:net');
const pool = require('./db/pool');

const COOKIE_NAME = 'auction_session';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const loginAttempts = new Map();
const dummyPasswordHash = bcrypt.hashSync('unused-login-password', 10);

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function validEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validPassword(password) {
  return typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password, 'utf8') <= 72;
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function sessionToken(request) {
  const cookies = request.headers.cookie || '';
  const part = cookies.split(';').map((value) => value.trim()).find((value) => value.startsWith(`${COOKIE_NAME}=`));
  if (!part) return null;
  const token = part.slice(COOKIE_NAME.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };
}

function checkOrigin(request, response, next) {
  if (request.get('Origin') !== process.env.APP_ORIGIN) {
    return response.status(403).json({ error: 'Запрос с этого адреса запрещён' });
  }
  next();
}

function limitLogin(request, response, next) {
  const now = Date.now();
  for (const [key, entry] of loginAttempts) {
    if (entry.expiresAt <= now) loginAttempts.delete(key);
  }
  // Публичный Render передаёт адрес посетителя от Cloudflare.
  const visitorIp = process.env.RENDER === 'true' ? request.get('CF-Connecting-IP') : '';
  const key = isIP(visitorIp || '') ? visitorIp : request.ip;
  const entry = loginAttempts.get(key);
  if (entry && entry.count >= MAX_LOGIN_ATTEMPTS) {
    response.set('Retry-After', String(Math.ceil((entry.expiresAt - now) / 1000)));
    return response.status(429).json({ error: 'Слишком много попыток. Попробуйте позже' });
  }
  if (entry) {
    entry.count += 1;
  } else {
    loginAttempts.set(key, { count: 1, expiresAt: now + LOGIN_WINDOW_MS });
  }
  request.loginLimitKey = key;
  next();
}

function handleDatabaseError(response) {
  response.status(503).json({ error: 'База данных недоступна' });
}

async function requireUser(request, response, next) {
  const token = sessionToken(request);
  if (!token) return response.status(401).json({ error: 'Войдите в аккаунт' });
  try {
    const result = await pool.query(
      'SELECT id, name, email FROM users WHERE session_token_hash = $1 AND session_expires_at > NOW()',
      [tokenHash(token)],
    );
    if (!result.rows.length) return response.status(401).json({ error: 'Войдите в аккаунт' });
    request.user = result.rows[0];
    next();
  } catch (_error) {
    handleDatabaseError(response);
  }
}

function addAuthRoutes(app) {
  app.post('/api/auth/register', async (request, response) => {
    const { name, email, password } = request.body || {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanEmail = normalizeEmail(email);

    if (cleanName.length < 2 || cleanName.length > 100 || !validEmail(cleanEmail) || !validPassword(password)) {
      return response.status(400).json({ error: 'Проверьте имя, email и пароль (8–72 байта)' });
    }

    try {
      const passwordHash = await bcrypt.hash(password, 10);
      const result = await pool.query(
        'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email',
        [cleanName, cleanEmail, passwordHash],
      );
      response.status(201).json({ user: result.rows[0] });
    } catch (error) {
      if (error.code === '23505') return response.status(409).json({ error: 'Этот email уже зарегистрирован' });
      handleDatabaseError(response);
    }
  });

  app.post('/api/auth/login', limitLogin, async (request, response) => {
    const { email, password } = request.body || {};
    const cleanEmail = normalizeEmail(email);
    if (!validEmail(cleanEmail) || !validPassword(password)) {
      return response.status(401).json({ error: 'Неверный email или пароль' });
    }

    try {
      const result = await pool.query(
        'SELECT id, name, email, password_hash FROM users WHERE LOWER(email) = $1',
        [cleanEmail],
      );
      const user = result.rows[0];
      const matches = await bcrypt.compare(password, user ? user.password_hash : dummyPasswordHash);
      if (!user || !matches) {
        return response.status(401).json({ error: 'Неверный email или пароль' });
      }

      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + SESSION_MS);
      // В БД остаётся лишь хеш: утечка таблицы users не раскрывает действующие cookie.
      await pool.query(
        'UPDATE users SET session_token_hash = $1, session_expires_at = $2 WHERE id = $3',
        [tokenHash(token), expiresAt, user.id],
      );
      loginAttempts.delete(request.loginLimitKey);
      response.cookie(COOKIE_NAME, token, { ...cookieOptions(), maxAge: SESSION_MS });
      response.json({ user: { id: user.id, name: user.name, email: user.email } });
    } catch (_error) {
      handleDatabaseError(response);
    }
  });

  app.get('/api/auth/me', requireUser, (request, response) => {
    response.json({ user: request.user });
  });

  app.post('/api/auth/logout', async (request, response) => {
    const token = sessionToken(request);
    try {
      if (token) {
        // Условие по хешу не даёт старой cookie завершить более новую сессию.
        await pool.query(
          'UPDATE users SET session_token_hash = NULL, session_expires_at = NULL WHERE session_token_hash = $1',
          [tokenHash(token)],
        );
      }
      response.clearCookie(COOKIE_NAME, cookieOptions());
      response.status(204).end();
    } catch (_error) {
      handleDatabaseError(response);
    }
  });
}

module.exports = { addAuthRoutes, checkOrigin, requireUser };
