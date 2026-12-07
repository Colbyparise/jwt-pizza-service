async function main() {
  const emails = [...new Set(process.argv.slice(2).map((email) => email.trim().toLowerCase()))];
  const password = process.env.JWT_PIZZA_ROTATION_PASSWORD;

  if (!emails.length || emails.some((email) => !/^[^\s@]+@[^\s@]+$/.test(email)) || !password?.trim() || Buffer.byteLength(password) > 72) {
    console.error('Set JWT_PIZZA_ROTATION_PASSWORD and run npm run accounts:rotate -- <email> [<email> ...]. The password must be at most 72 bytes.');
    process.exitCode = 1;
    return;
  }

  const { DB } = require('./database/database.js');
  const accounts = await DB.rotateAccountPasswords(emails, password);
  for (const email of emails) {
    const count = accounts.filter((account) => account.email.toLowerCase() === email).length;
    if (count) {
      console.log(`${email}: rotated ${count} account(s) and revoked existing sessions`);
    } else {
      console.error(`${email}: no matching account`);
      process.exitCode = 1;
    }
  }
}

main().catch(() => {
  console.error('Password rotation failed. Check the database connection and permissions.');
  process.exitCode = 1;
});
