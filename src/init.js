const password = process.env.JWT_PIZZA_ADMIN_PASSWORD ?? process.argv[4];

if (!process.argv[2] || !process.argv[3] || !password?.trim() || Buffer.byteLength(password) > 72) {
  console.error('Set JWT_PIZZA_ADMIN_PASSWORD and run node src/init.js <name> <email>. The password must be at most 72 bytes.');
  process.exit(1);
}

const { Role, DB } = require('./database/database.js');
const name = process.argv[2];
const email = process.argv[3];
const user = { name, email, password, roles: [{ role: Role.Admin }] };
DB.addUser(user).then((r) => console.log('created user: ', r));
