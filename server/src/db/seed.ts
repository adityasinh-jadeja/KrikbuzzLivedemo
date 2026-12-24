import type { Config } from '../config.js';
import { hashPassword } from '../auth/tokens.js';
import type { Db } from './pool.js';

// Fictional teams and players for the always-live demo match.
export const DEMO_MATCH = {
  id: 'demo',
  teamA: 'Bengaluru Blasters',
  teamB: 'Kolkata Comets',
  squadA: [
    'Arjun Rao', 'Vikram Shetty', 'Karan Malhotra', 'Siddharth Iyer', 'Rohan Desai', 'Aditya Kulkarni',
    'Nikhil Hegde', 'Pranav Menon', 'Harsh Gowda', 'Varun Nair', 'Manish Reddy',
  ],
  squadB: [
    'Sourav Banerjee', 'Abhishek Das', 'Rahul Ghosh', 'Ankit Mukherjee', 'Debashish Sen', 'Ritwik Paul',
    'Sayan Chatterjee', 'Arnab Dutta', 'Kunal Bose', 'Tanmay Saha', 'Indranil Roy',
  ],
};

/** A public login for trying the site, listed in the README. It is an ordinary fan with no special rights. */
export const DEMO_FAN = { email: 'fan@krikbuzz.test', password: 'howzat-demo-2026', name: 'Demo Fan' };

export async function seed(db: Db, config: Config): Promise<void> {
  await db.query(
    `INSERT INTO matches (id, team_a, team_b, overs_per_innings) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_MATCH.id, DEMO_MATCH.teamA, DEMO_MATCH.teamB, config.SIM_OVERS],
  );
  const squads: [string, string[]][] = [['A', DEMO_MATCH.squadA], ['B', DEMO_MATCH.squadB]];
  for (const [team, names] of squads) {
    for (const [i, name] of names.entries()) {
      await db.query(
        `INSERT INTO players (match_id, team, name, batting_order) VALUES ($1, $2, $3, $4)
         ON CONFLICT (match_id, team, batting_order) DO NOTHING`,
        [DEMO_MATCH.id, team, name, i + 1],
      );
    }
  }

  await db.query(
    `INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`,
    [DEMO_FAN.email, await hashPassword(DEMO_FAN.password), DEMO_FAN.name],
  );

  if (config.ADMIN_EMAIL && config.ADMIN_PASSWORD) {
    const hash = await hashPassword(config.ADMIN_PASSWORD);
    // Keeps the admin's password and role in step with the environment on every start.
    await db.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, 'Admin', 'admin')
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin'`,
      [config.ADMIN_EMAIL.toLowerCase(), hash],
    );
  }
}
