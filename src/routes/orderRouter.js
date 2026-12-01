const express = require('express');
const config = require('../config.js');
const { Role, DB } = require('../database/database.js');
const { authRouter } = require('./authRouter.js');
const { asyncHandler, StatusCodeError } = require('../endpointHelper.js');
const metrics = require('../metrics.js');
const logger = require('../logger.js');

const orderRouter = express.Router();
const FACTORY_REQUEST_TIMEOUT_MS = 9000;
// Chaos injection is opt-in outside production and requires an explicit opt-in
// in production. The state is process-local and resets when the service restarts.
const chaosAllowed = process.env.NODE_ENV !== 'production' || process.env.ALLOW_PRODUCTION_CHAOS === 'true';
let enableChaos = false;

orderRouter.docs = [
  {
    method: 'PUT',
    path: '/api/order/chaos/:state',
    requiresAuth: true,
    description: 'Enable or disable 50% random order failures (admin only; requires chaos testing to be enabled)',
    example: `curl -X PUT localhost:3000/api/order/chaos/true -H 'Authorization: Bearer tttttt'`,
    response: { chaos: true },
  },
  {
    method: 'GET',
    path: '/api/order/menu',
    description: 'Get the pizza menu',
    example: `curl localhost:3000/api/order/menu`,
    response: [{ id: 1, title: 'Veggie', image: 'pizza1.png', price: 0.0038, description: 'A garden of delight' }],
  },
  {
    method: 'PUT',
    path: '/api/order/menu',
    requiresAuth: true,
    description: 'Add an item to the menu',
    example: `curl -X PUT localhost:3000/api/order/menu -H 'Content-Type: application/json' -d '{ "title":"Student", "description": "No topping, no sauce, just carbs", "image":"pizza9.png", "price": 0.0001 }'  -H 'Authorization: Bearer tttttt'`,
    response: [{ id: 1, title: 'Student', description: 'No topping, no sauce, just carbs', image: 'pizza9.png', price: 0.0001 }],
  },
  {
    method: 'GET',
    path: '/api/order',
    requiresAuth: true,
    description: 'Get the orders for the authenticated user',
    example: `curl -X GET localhost:3000/api/order  -H 'Authorization: Bearer tttttt'`,
    response: { dinerId: 4, orders: [{ id: 1, franchiseId: 1, storeId: 1, date: '2024-06-05T05:14:40.000Z', items: [{ id: 1, menuId: 1, description: 'Veggie', price: 0.05 }] }], page: 1 },
  },
  {
    method: 'POST',
    path: '/api/order',
    requiresAuth: true,
    description: 'Create a order for the authenticated user',
    example: `curl -X POST localhost:3000/api/order -H 'Content-Type: application/json' -d '{"franchiseId": 1, "storeId":1, "items":[{ "menuId": 1, "description": "Veggie", "price": 0.05 }]}'  -H 'Authorization: Bearer tttttt'`,
    response: { order: { franchiseId: 1, storeId: 1, items: [{ menuId: 1, description: 'Veggie', price: 0.05 }], id: 1 }, jwt: '1111111111' },
  },
];

// setChaos
orderRouter.put(
  '/chaos/:state',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unable to change chaos state', 403);
    }
    if (!chaosAllowed) {
      throw new StatusCodeError('chaos testing is disabled in this environment', 403);
    }
    if (req.params.state !== 'true' && req.params.state !== 'false') {
      throw new StatusCodeError('state must be true or false', 400);
    }

    enableChaos = req.params.state === 'true';
    res.json({ chaos: enableChaos });
  })
);

// getMenu
orderRouter.get(
  '/menu',
  asyncHandler(async (req, res) => {
    res.send(await DB.getMenu());
  })
);

// addMenuItem
orderRouter.put(
  '/menu',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (!req.user.isRole(Role.Admin)) {
      throw new StatusCodeError('unable to add menu item', 403);
    }

    const addMenuItemReq = req.body;
    await DB.addMenuItem(addMenuItemReq);
    res.send(await DB.getMenu());
  })
);

// getOrders
orderRouter.get(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    res.json(await DB.getOrders(req.user, req.query.page));
  })
);

// createOrder
orderRouter.post(
  '/',
  authRouter.authenticateToken,
  asyncHandler(async (req, res) => {
    if (enableChaos && Math.random() < 0.5) {
      const pizzaCount = Array.isArray(req.body.items) ? req.body.items.length : 0;
      metrics.pizzaPurchase(false, 0, 0, pizzaCount);
      throw new StatusCodeError('Chaos monkey: injected order failure', 500);
    }

    const orderReq = req.body;
    const order = await DB.addDinerOrder(req.user, orderReq);
    const items = Array.isArray(order.items) ? order.items : orderReq.items || [];
    const pizzaCount = items.length;
    const revenue = items.reduce((total, item) => total + Number(item.price || 0), 0);
    const factoryStartedAt = process.hrtime.bigint();
    let r;
    let j;
    const factoryBody = { diner: { id: req.user.id, name: req.user.name, email: req.user.email }, order };

    try {
      r = await fetch(`${config.factory.url}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: `Bearer ${config.factory.apiKey}` },
        body: JSON.stringify(factoryBody),
        signal: AbortSignal.timeout(FACTORY_REQUEST_TIMEOUT_MS),
      });
      j = await r.json();
      logger.factoryRequest(factoryBody, j, r.status || (r.ok ? 200 : 500));
    } catch (error) {
      logger.factoryRequest(factoryBody, { error: error.message }, 503);
      const latencyMs = Number(process.hrtime.bigint() - factoryStartedAt) / 1_000_000;
      metrics.pizzaPurchase(false, latencyMs, 0, pizzaCount);
      throw error;
    }

    const latencyMs = Number(process.hrtime.bigint() - factoryStartedAt) / 1_000_000;
    metrics.pizzaPurchase(r.ok, latencyMs, r.ok ? revenue : 0, r.ok ? pizzaCount : 0);

    if (r.ok) {
      res.send({ order, followLinkToEndChaos: j.reportUrl, jwt: j.jwt });
    } else {
      res.status(500).send({ message: 'Failed to fulfill order at factory', followLinkToEndChaos: j.reportUrl });
    }
  })
);

module.exports = orderRouter;
