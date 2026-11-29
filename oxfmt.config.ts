import { defineConfig } from "oxfmt";

export default defineConfig({
  ignorePatterns: ["pnpm-lock.yaml", ".agent_sources/**", ".agents/skills/**"],
});
