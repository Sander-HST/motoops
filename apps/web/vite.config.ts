import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/graphql": process.env.GRAPHQL_API_PROXY ?? "http://127.0.0.1:3000",
    },
  },
  test: {
    setupFiles: ["./src/vitest.setup.ts"],
  },
});
