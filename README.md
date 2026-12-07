# 🍕 jwt-pizza-service

![Coverage badge](https://pizza-factory.cs329.click/api/badge/cparise/jwtpizzaservicecoverage?t=1)

Backend service for making JWT pizzas. This service tracks users and franchises and orders pizzas. All order requests are passed to the JWT Pizza Factory where the pizzas are made.

JWTs are used for authentication objects.

## Deployment

In order for the server to work correctly it must be configured by providing a `config.js` file.

```js
module.exports =  {
    // Your JWT secret can be any random string you would like. It just needs to be secret.
   jwtSecret: 'yourjwtsecrethere',
   db: {
   connection: {
      host: '127.0.0.1',
      user: 'root',
      password: 'yourpasswordhere',
      database: 'pizza',
      connectTimeout: 60000,
   },
   listPerPage: 10,
   },
   factory: {
   url: 'https://pizza-factory.cs329.click',
   apiKey: 'yourapikeyhere',
   },
};
```

## Administrator setup and demo account passwords

New databases start without a default administrator. Set `JWT_PIZZA_ADMIN_PASSWORD` in your environment and run `node src/init.js "Pizza Admin" a@jwt.com` against the intended database.

To rotate existing demo accounts, set `JWT_PIZZA_ROTATION_PASSWORD` in the environment on the host with access to the intended database and run `npm run accounts:rotate -- a@jwt.com d@jwt.com f@jwt.com`. The command updates matching accounts and revokes their active sessions. Run it once per account with a separate password if the accounts should have different credentials. Clear the environment variable when finished.

The demo setup script reads `JWT_PIZZA_ADMIN_PASSWORD`, `JWT_PIZZA_DINER_PASSWORD`, and `JWT_PIZZA_FRANCHISEE_PASSWORD`. The traffic generator reads the diner and franchisee variables.

## Endpoints

You can get the documentation for all endpoints by making the following request.

```sh
curl localhost:3000/api/docs
```

## Development notes

Install the required packages.

```sh
npm install express jsonwebtoken mysql2 bcrypt
```

Nodemon is assumed to be installed globally so that you can have hot reloading when debugging.

```sh
npm -g install nodemon
```
