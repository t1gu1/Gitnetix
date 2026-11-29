// `bun app [dev|prod|local]` and the website's `bun run dev [dev|prod]`: copies .env.<mode>.example to .env and loads it.
// Variables already set (the shell, .env.local) win, like everywhere else in these scripts.
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

export function useEnv(mode = "dev", dir = ".") {
  if (!existsSync(join(dir, `.env.${mode}.example`))) {
    console.error(`Unknown environment "${mode}": no .env.${mode}.example in ${dir}`);
    process.exit(1);
  }
  const file = join(dir, ".env");
  // Bun loaded the last run's .env before this script started: drop those values, or prod would keep dev's.
  if (existsSync(file)) for (const [k, v] of Object.entries(parseEnv(readFileSync(file, "utf8")))) if (process.env[k] === v) delete process.env[k];
  copyFileSync(join(dir, `.env.${mode}.example`), file);
  process.loadEnvFile(file);
  console.log(`[env] ${mode}: ${join(dir, `.env.${mode}.example`)} copied to ${file}`);
}
