import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  base: "./", // marche à la racine d'un domaine comme dans un sous-dossier (GitHub Pages)
  plugins: [
    react(),
    tailwindcss(),
    mode === "demo" && {
      name: "fake-supabase",
      async configureServer(server) {
        const { fakeSupabase } = await import("./dev/fake-supabase.mjs");
        server.middlewares.use(fakeSupabase());
      },
    },
  ],
}));
