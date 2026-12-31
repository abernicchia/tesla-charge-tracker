import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: mode === "test" ? [] : [cloudflare()],
  // Vite 6 calls the default client build before plugin post-buildApp hooks.
  // This Worker-only app has no index.html, so build only the Worker environment.
  builder: {
    async buildApp(builder) {
      const workerEnv = builder.environments.ssr;
      if (workerEnv) {
        await builder.build(workerEnv);
      }
    },
  },
}));
