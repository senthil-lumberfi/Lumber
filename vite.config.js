import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Never expose server-side variables: only VITE_* reach the browser.
  envPrefix: "VITE_",
  // Project files (server/, .env, .dev-outbox/, app/ …) are blocked in server/app.mjs before Vite.
  build: { outDir: "dist", emptyOutDir: true },
});
