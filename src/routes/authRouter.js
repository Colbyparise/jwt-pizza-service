const express = require('express');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const config = require('../config.js');
const { asyncHandler } = require('../endpointHelper.js');
const { DB, Role } = require('../database/database.js');
const metrics = require('../metrics.js');

const authRouter = express.Router();

authRouter.docs = [
  {
    method: 'POST',
    path: '/api/auth',
    description: 'Register a new user',
    example: `curl -X POST localhost:3000/api/auth -d '{"name":"Example diner", "email":"diner@example.com", "password":"YOUR_PASSWORD"}' -H 'Content-Type: application/json'`,
    response: { user: { id: 2, name: 'pizza diner', email: 'd@jwt.com', roles: [{ role: 'diner' }] }, token: 'tttttt' },
  },
  {
    method: 'PUT',
    path: '/api/auth',
    description: 'Login existing user',
    example: `curl -X PUT localhost:3000/api/auth -d '{"email":"user@example.com", "password":"YOUR_PASSWORD"}' -H 'Content-Type: application/json'`,
    response: { user: { id: 1, name: '常用名字', email: 'a@jwt.com', roles: [{ role: 'admin' }] }, token: 'tttttt' },
  },
  {
    method: 'DELETE',
    path: '/api/auth',
    requiresAuth: true,
    description: 'Logout a user',
    example: `curl -X DELETE localhost:3000/api/auth -H 'Authorization: Bearer tttttt'`,
    response: { message: 'logout successful' },
  },
];

async function setAuthUser(req, res, next) {
  const token = readAuthToken(req);
  if (token) {
    try {
      const claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
      req.user = await DB.getSessionUser(claims.id, token);
      if (req.user) {
        req.user.isRole = (role) => !!req.user.roles.find((r) => r.role === role);
        metrics.userSessionActivity(req.user.id, token);
      }
    } catch {
      req.user = null;
    }
  }
  next();
}

// Authenticate token
authRouter.authenticateToken = (req, res, next) => {
  if (!req.user) {
    return res.status(401).send({ message: 'unauthorized' });
  }
  next();
};

// register
authRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const { name, email, password } = req.body;
    if (![name, email, password].every((value) => typeof value === 'string' && value.trim())) {
      return res.status(400).json({ message: 'name, email, and password are required' });
    }
    const user = await DB.addUser({ name, email, password, roles: [{ role: Role.Diner }] });
    const auth = await setAuth(user);
    res.json({ user: user, token: auth });
  })
);

// login
authRouter.put(
  '/',
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password.trim()) {
      metrics.authAttempt(false);
      return res.status(400).json({ message: 'email and password are required' });
    }
    try {
      const user = await DB.getUser(email, password);
      const auth = await setAuth(user);
      metrics.authAttempt(true);
      res.json({ user: user, token: auth });
    } catch (error) {
      metrics.authAttempt(false);
      throw error;
    }
  })
);

// logout
authRouter.delete(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    await clearAuth(req);
    res.json({ message: 'logout successful' });
  })
);

async function setAuth(user) {
  const token = jwt.sign(user, config.jwtSecret, { jwtid: randomUUID() });
  await DB.loginUser(user.id, token);
  metrics.userSessionActivity(user.id, token);
  return token;
}

async function clearAuth(req) {
  const token = readAuthToken(req);
  if (token) {
    await DB.logoutUser(token);
    metrics.userSessionEnded(token);
  }
}

function readAuthToken(req) {
  return /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1] ?? null;
}

module.exports = { authRouter, setAuthUser, setAuth };
