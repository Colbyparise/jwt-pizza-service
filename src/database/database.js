const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const config = require('../config.js');
const { StatusCodeError } = require('../endpointHelper.js');
const { Role } = require('../model/model.js');
const dbModel = require('./dbModel.js');
const logger = require('../logger.js');
class DB {
  constructor() {
    this.initialized = this.initializeDatabase();
  }

  async getMenu() {
    const connection = await this.getConnection();
    try {
      const rows = await this.query(connection, `SELECT * FROM menu`);
      return rows;
    } finally {
      connection.end();
    }
  }

  async addMenuItem(item) {
    const connection = await this.getConnection();
    try {
      const addResult = await this.query(connection, `INSERT INTO menu (title, description, image, price) VALUES (?, ?, ?, ?)`, [item.title, item.description, item.image, item.price]);
      return { ...item, id: addResult.insertId };
    } finally {
      connection.end();
    }
  }

  async addUser(user) {
    const connection = await this.getConnection();
    try {
      const hashedPassword = await bcrypt.hash(user.password, 10);

      const userResult = await this.query(connection, `INSERT INTO user (name, email, password) VALUES (?, ?, ?)`, [user.name, user.email, hashedPassword]);
      const userId = userResult.insertId;
      for (const role of user.roles) {
        switch (role.role) {
          case Role.Franchisee: {
            const franchiseId = await this.getID(connection, 'name', role.object, 'franchise');
            await this.query(connection, `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`, [userId, role.role, franchiseId]);
            break;
          }
          default: {
            await this.query(connection, `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`, [userId, role.role, 0]);
            break;
          }
        }
      }
      return { ...user, id: userId, password: undefined };
    } finally {
      connection.end();
    }
  }

  async getUser(email, password) {
    const connection = await this.getConnection();
    try {
      const userResult = await this.query(connection, `SELECT * FROM user WHERE email=? ORDER BY id LIMIT 1`, [email]);
      const user = userResult[0];
      if (!user || typeof password !== 'string' || !password.trim() || !(await bcrypt.compare(password, user.password))) {
        throw new StatusCodeError('unknown user', 404);
      }

      return await this.getPublicUser(connection, user);
    } finally {
      connection.end();
    }
  }

  async getPublicUser(connection, { id, name, email }) {
    const rows = await this.query(connection, `SELECT role, objectId FROM userRole WHERE userId=?`, [id]);
    const roles = rows.map(({ role, objectId }) => ({ role, objectId: objectId || undefined }));
    return { id, name, email, roles };
  }

  //here is where i added the necessary backend logic for the new user listing feature
  async getUsers(page = 0, limit = 10, nameFilter = '*') {
    const connection = await this.getConnection();
    const offset = page * limit;
    const sqlNameFilter = nameFilter.replace(/\*/g, '%');
    try {
      let users = await this.query(
        connection,
        `SELECT id, name, email FROM user WHERE name LIKE ? ORDER BY name, id LIMIT ${limit + 1} OFFSET ${offset}`,
        [sqlNameFilter],
      );
      const more = users.length > limit;
      if (more) users = users.slice(0, limit);

      for (const user of users) {
        const roles = await this.query(connection, `SELECT role, objectId FROM userRole WHERE userId=?`, [user.id]);
        user.roles = roles.map((role) => ({ objectId: role.objectId || undefined, role: role.role }));
      }
      return { users, more };
    } finally {
      connection.end();
    }
  }

  //here is where i added the necessary backend logic for the new user deletion feature
  async deleteUser(userId) {
    const connection = await this.getConnection();
    try {
      await connection.beginTransaction();
      try {
        await this.query(connection, `DELETE FROM auth WHERE userId=?`, [userId]);
        await this.query(connection, `DELETE FROM userRole WHERE userId=?`, [userId]);
        const result = await this.query(connection, `DELETE FROM user WHERE id=?`, [userId]);
        if (result.affectedRows === 0) throw new StatusCodeError('user not found', 404);
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    } finally {
      connection.end();
    }
  }

  async updateUser(userId, name, email, password) {
    const changes = [];
    const values = [];
    if (password) {
      changes.push('password=?');
      values.push(await bcrypt.hash(password, 10));
    }
    if (email) {
      changes.push('email=?');
      values.push(email);
    }
    if (name) {
      changes.push('name=?');
      values.push(name);
    }

    const connection = await this.getConnection();
    try {
      await connection.beginTransaction();
      try {
        if (changes.length) {
          await this.query(connection, `UPDATE user SET ${changes.join(', ')} WHERE id=?`, [...values, userId]);
        }
        const [user] = await this.query(connection, `SELECT id, name, email FROM user WHERE id=?`, [userId]);
        if (!user) throw new StatusCodeError('unknown user', 404);
        if (password) await this.query(connection, `DELETE FROM auth WHERE userId=?`, [userId]);
        const updatedUser = await this.getPublicUser(connection, user);
        await connection.commit();
        return updatedUser;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    } finally {
      connection.end();
    }
  }

  async rotateAccountPasswords(emails, password) {
    const connection = await this.getConnection();
    try {
      await connection.beginTransaction();
      try {
        const placeholders = emails.map(() => '?').join(', ');
        const accounts = await this.query(connection, `SELECT id, email FROM user WHERE email IN (${placeholders}) FOR UPDATE`, emails);
        for (const { id } of accounts) {
          const hashedPassword = await bcrypt.hash(password, 10);
          await this.query(connection, `UPDATE user SET password=? WHERE id=?`, [hashedPassword, id]);
          await this.query(connection, `DELETE FROM auth WHERE userId=?`, [id]);
        }
        await connection.commit();
        return accounts;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    } finally {
      connection.end();
    }
  }

  async loginUser(userId, token) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      await this.query(connection, `INSERT INTO auth (token, userId) VALUES (?, ?) ON DUPLICATE KEY UPDATE token=token`, [token, userId]);
    } finally {
      connection.end();
    }
  }

  async getSessionUser(userId, token) {
    if (!Number.isSafeInteger(userId) || userId <= 0) return null;
    const connection = await this.getConnection();
    try {
      const [user] = await this.query(
        connection,
        `SELECT u.id, u.name, u.email FROM auth a JOIN user u ON u.id=a.userId WHERE a.token=? AND u.id=?`,
        [this.getTokenSignature(token), userId],
      );
      return user ? await this.getPublicUser(connection, user) : null;
    } finally {
      connection.end();
    }
  }

  async logoutUser(token) {
    token = this.getTokenSignature(token);
    const connection = await this.getConnection();
    try {
      await this.query(connection, `DELETE FROM auth WHERE token=?`, [token]);
    } finally {
      connection.end();
    }
  }

  async getOrders(user, page = 1) {
    const connection = await this.getConnection();
    try {
      const offset = this.getOffset(page, config.db.listPerPage);
      const orders = await this.query(connection, `SELECT id, franchiseId, storeId, date FROM dinerOrder WHERE dinerId=? LIMIT ${offset},${config.db.listPerPage}`, [user.id]);
      for (const order of orders) {
        let items = await this.query(connection, `SELECT id, menuId, description, price FROM orderItem WHERE orderId=?`, [order.id]);
        order.items = items;
      }
      return { dinerId: user.id, orders: orders, page };
    } finally {
      connection.end();
    }
  }

  async addDinerOrder(user, order) {
    const { items, franchiseId, storeId } = order;
    const isId = (id) => (typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id))) && Number.isSafeInteger(Number(id)) && Number(id) > 0;
    if (!Array.isArray(items) || !items.length || !items.every((item) => item && isId(item.menuId))) {
      throw new StatusCodeError('order must contain valid menu items', 400);
    }
    if (!isId(franchiseId) || !isId(storeId)) {
      throw new StatusCodeError('order must specify a valid franchise and store', 400);
    }

    const connection = await this.getConnection();
    try {
      await connection.beginTransaction();
      try {
        const [store] = await this.query(connection, `SELECT id FROM store WHERE id=? AND franchiseId=?`, [storeId, franchiseId]);
        if (!store) throw new StatusCodeError('store does not belong to the franchise', 400);

        const menuIds = [...new Set(items.map(({ menuId }) => Number(menuId)))];
        const placeholders = menuIds.map(() => '?').join(', ');
        const rows = await this.query(connection, `SELECT id, title, price FROM menu WHERE id IN (${placeholders})`, menuIds);
        const menuById = new Map(rows.map((item) => [item.id, item]));
        const pricedItems = items.map(({ menuId }) => {
          const item = menuById.get(Number(menuId));
          if (!item) throw new StatusCodeError('unknown menu item', 400);
          return { menuId: item.id, description: item.title, price: item.price };
        });

        const { insertId } = await this.query(connection, `INSERT INTO dinerOrder (dinerId, franchiseId, storeId, date) VALUES (?, ?, ?, now())`, [user.id, franchiseId, storeId]);
        for (const item of pricedItems) {
          await this.query(connection, `INSERT INTO orderItem (orderId, menuId, description, price) VALUES (?, ?, ?, ?)`, [insertId, item.menuId, item.description, item.price]);
        }
        await connection.commit();
        return { id: insertId, franchiseId, storeId, items: pricedItems };
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    } finally {
      connection.end();
    }
  }

  async createFranchise(franchise) {
    const connection = await this.getConnection();
    try {
      for (const admin of franchise.admins) {
        const adminUser = await this.query(connection, `SELECT id, name FROM user WHERE email=?`, [admin.email]);
        if (adminUser.length == 0) {
          throw new StatusCodeError(`unknown user for franchise admin ${admin.email} provided`, 404);
        }
        admin.id = adminUser[0].id;
        admin.name = adminUser[0].name;
      }

      const franchiseResult = await this.query(connection, `INSERT INTO franchise (name) VALUES (?)`, [franchise.name]);
      franchise.id = franchiseResult.insertId;

      for (const admin of franchise.admins) {
        await this.query(connection, `INSERT INTO userRole (userId, role, objectId) VALUES (?, ?, ?)`, [admin.id, Role.Franchisee, franchise.id]);
      }

      return franchise;
    } finally {
      connection.end();
    }
  }

  async deleteFranchise(franchiseId) {
    const connection = await this.getConnection();
    try {
      await connection.beginTransaction();
      try {
        await this.query(connection, `DELETE FROM store WHERE franchiseId=?`, [franchiseId]);
        await this.query(connection, `DELETE FROM userRole WHERE objectId=? AND role=?`, [franchiseId, Role.Franchisee]);
        await this.query(connection, `DELETE FROM franchise WHERE id=?`, [franchiseId]);
        await connection.commit();
      } catch {
        await connection.rollback();
        throw new StatusCodeError('unable to delete franchise', 500);
      }
    } finally {
      connection.end();
    }
  }

  async getFranchises(authUser, page = 0, limit = 10, nameFilter = '*') {
    const connection = await this.getConnection();

    const offset = page * limit;
    nameFilter = nameFilter.replace(/\*/g, '%');

    try {
      let franchises = await this.query(connection, `SELECT id, name FROM franchise WHERE name LIKE ? LIMIT ${limit + 1} OFFSET ${offset}`, [nameFilter]);

      const more = franchises.length > limit;
      if (more) {
        franchises = franchises.slice(0, limit);
      }

      for (const franchise of franchises) {
        if (authUser?.isRole(Role.Admin)) {
          await this.getFranchise(franchise);
        } else {
          franchise.stores = await this.query(connection, `SELECT id, name FROM store WHERE franchiseId=?`, [franchise.id]);
        }
      }
      return [franchises, more];
    } finally {
      connection.end();
    }
  }

  async getUserFranchises(userId) {
    const connection = await this.getConnection();
    try {
      let franchiseIds = await this.query(connection, `SELECT objectId FROM userRole WHERE role='franchisee' AND userId=?`, [userId]);
      if (franchiseIds.length === 0) {
        return [];
      }

      franchiseIds = franchiseIds.map((v) => v.objectId);
      const franchises = await this.query(connection, `SELECT id, name FROM franchise WHERE id in (${franchiseIds.join(',')})`);
      for (const franchise of franchises) {
        await this.getFranchise(franchise);
      }
      return franchises;
    } finally {
      connection.end();
    }
  }

  async getFranchise(franchise) {
    const connection = await this.getConnection();
    try {
      franchise.admins = await this.query(connection, `SELECT u.id, u.name, u.email FROM userRole AS ur JOIN user AS u ON u.id=ur.userId WHERE ur.objectId=? AND ur.role='franchisee'`, [franchise.id]);

      franchise.stores = await this.query(connection, `SELECT s.id, s.name, COALESCE(SUM(oi.price), 0) AS totalRevenue FROM dinerOrder AS do JOIN orderItem AS oi ON do.id=oi.orderId RIGHT JOIN store AS s ON s.id=do.storeId WHERE s.franchiseId=? GROUP BY s.id`, [franchise.id]);

      return franchise;
    } finally {
      connection.end();
    }
  }

  async createStore(franchiseId, store) {
    const connection = await this.getConnection();
    try {
      const insertResult = await this.query(connection, `INSERT INTO store (franchiseId, name) VALUES (?, ?)`, [franchiseId, store.name]);
      return { id: insertResult.insertId, franchiseId, name: store.name };
    } finally {
      connection.end();
    }
  }

  async deleteStore(franchiseId, storeId) {
    const connection = await this.getConnection();
    try {
      await this.query(connection, `DELETE FROM store WHERE franchiseId=? AND id=?`, [franchiseId, storeId]);
    } finally {
      connection.end();
    }
  }

  getOffset(currentPage = 1, listPerPage) {
    return (currentPage - 1) * [listPerPage];
  }

  getTokenSignature(token) {
    const parts = token.split('.');
    if (parts.length > 2) {
      return parts[2];
    }
    return '';
  }

  async query(connection, sql, params) {
    const [results] = await connection.execute(sql, params);
    return results;
  }

  async getID(connection, key, value, table) {
    const [rows] = await connection.execute(`SELECT id FROM ${table} WHERE ${key}=?`, [value]);
    if (rows.length > 0) {
      return rows[0].id;
    }
    throw new Error('No ID found');
  }

  async getConnection() {
    // Make sure the database is initialized before trying to get a connection.
    await this.initialized;
    return this._getConnection();
  }

  async _getConnection(setUse = true) {
    const connection = await mysql.createConnection({
      host: config.db.connection.host,
      user: config.db.connection.user,
      password: config.db.connection.password,
      connectTimeout: config.db.connection.connectTimeout,
      decimalNumbers: true,
    });
    for (const method of ['query', 'execute']) {
      const original = connection[method].bind(connection);
      connection[method] = (sql, ...args) => {
        logger.databaseQuery(sql);
        return original(sql, ...args);
      };
    }
    if (setUse) {
      await connection.query(`USE ${config.db.connection.database}`);
    }
    return connection;
  }

  async initializeDatabase() {
    try {
      const connection = await this._getConnection(false);
      try {
        const dbExists = await this.checkDatabaseExists(connection);
        console.log(dbExists ? 'Database exists' : 'Database does not exist, creating it');

        await connection.query(`CREATE DATABASE IF NOT EXISTS ${config.db.connection.database}`);
        await connection.query(`USE ${config.db.connection.database}`);

        if (!dbExists) {
          console.log('Successfully created database');
        }

        for (const statement of dbModel.tableCreateStatements) {
          await connection.query(statement);
        }
      } finally {
        connection.end();
      }
    } catch (err) {
      console.error(JSON.stringify({
        message: 'Error initializing database',
        exception: err.message,
        host: config.db.connection.host,
        database: config.db.connection.database,
      }));
    }
  }

  async checkDatabaseExists(connection) {
    const [rows] = await connection.execute(`SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?`, [config.db.connection.database]);
    return rows.length > 0;
  }
}

const db = new DB();
module.exports = { Role, DB: db };
