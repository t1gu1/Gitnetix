// `bun run dev [dev|prod] [astro flags]`: astro dev with .env.<mode>.example copied to .env (dev by default).
import { spawn } from "node:child_process";
import { useEnv } from "../../scripts/env.mjs";

const args = process.argv.slice(2);
useEnv(args[0]?.startsWith("-") ? undefined : args.shift());
const astro = spawn(process.execPath, ["x", "--bun", "astro", "dev", "--force", ...args], { stdio: "inherit" });
astro.on("exit", (code) => process.exit(code ?? 1));
