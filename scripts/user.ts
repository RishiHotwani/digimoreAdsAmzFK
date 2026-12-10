/**
 * Account admin CLI. The app has exactly two logins (one Director, one Ads Manager) and no self-signup; this CLI (run on the server, with database
 * access) is the only way to create, unlock or reset it.
 *   npm run user -- create --email a@b.com --name "Name" --role director|ads_manager
 *   npm run user -- unlock --email a@b.com           clear a lockout after 5 failed sign-ins
 *   npm run user -- reset-password --email a@b.com   new random password; also unlocks and signs out everywhere
 *   npm run user -- deactivate --email a@b.com
 * A random password is generated and printed once; it is never stored in plain text.
 */
import { randomBytes } from 'node:crypto';
import { getPool } from '../src/db/database';
import { unlockUser } from '../src/modules/auth/account';
import { hashPassword } from '../src/modules/auth/password';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };

(async () => {
  const db = getPool();
  const email = opt('email')?.trim().toLowerCase();
  if (!email) throw new Error('--email is required');
  const newPassword = () => randomBytes(18).toString('base64url'); // 24 chars, 144 bits

  if (args[0] === 'create') {
    const role = opt('role'), name = opt('name');
    if (role !== 'director' && role !== 'ads_manager') throw new Error('--role must be director or ads_manager');
    if (!name) throw new Error('--name is required');
    const existing = (await db.query('SELECT email FROM users WHERE is_active AND role=$1', [role])).rows[0];
    if (existing) throw new Error(`This app allows one ${role} account and ${existing.email} is active. Deactivate it first.`);
    const pw = newPassword();
    await db.query('INSERT INTO users (email, display_name, role, password_hash) VALUES ($1,$2,$3,$4)', [email, name, role, await hashPassword(pw)]);
    await db.query(`INSERT INTO audit_log (action, target, details) VALUES ('user_created',$1,$2::jsonb)`, [email, JSON.stringify({ role, via: 'cli' })]);
    console.log(`Created ${role} ${email}. Temporary password (shown once): ${pw}`);
  } else if (args[0] === 'unlock') {
    if (!(await unlockUser(db, email))) throw new Error('No such user');
    console.log(`Unlocked ${email}. Failed-attempt count reset to 0.`);
  } else if (args[0] === 'reset-password') {
    const pw = newPassword();
    const r = await db.query('UPDATE users SET password_hash=$2, failed_login_count=0, locked_at=NULL WHERE email=$1 RETURNING id', [email, await hashPassword(pw)]);
    if (!r.rowCount) throw new Error('No such user');
    await db.query('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]); // sign out everywhere
    await db.query(`INSERT INTO audit_log (user_id, action, details) VALUES ($1,'password_reset',$2::jsonb)`, [r.rows[0].id, JSON.stringify({ via: 'cli' })]);
    console.log(`Password reset for ${email} (unlocked, all sessions signed out). New password (shown once): ${pw}`);
  } else if (args[0] === 'deactivate') {
    const r = await db.query('UPDATE users SET is_active=FALSE WHERE email=$1 RETURNING id', [email]);
    if (!r.rowCount) throw new Error('No such user');
    await db.query('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]);
    await db.query(`INSERT INTO audit_log (user_id, action, details) VALUES ($1,'user_deactivated',$2::jsonb)`, [r.rows[0].id, JSON.stringify({ via: 'cli' })]);
    console.log(`Deactivated ${email}`);
  } else throw new Error('Command must be create | unlock | reset-password | deactivate');
  await db.end();
})().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
