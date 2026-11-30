import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

function inlineBootSplashLogo(): Plugin {
  const logoPath = resolve(__dirname, "src/resources/Celemod.png");
  const getLogoDataUri = () =>
    `data:image/png;base64,${readFileSync(logoPath).toString("base64")}`;

  return {
    name: "inline-boot-splash-logo",
    transformIndexHtml(html) {
      return html.replace("__BOOT_SPLASH_LOGO__", getLogoDataUri());
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), inlineBootSplashLogo()],
  resolve: {
    alias: {
      locales: resolve(__dirname, "locales"),
      src: resolve(__dirname, "src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: ["es2021", "chrome100", "safari13"],
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
  },
});
