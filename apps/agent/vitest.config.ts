import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Tests never reach a real provider or LiveKit; a stray key in a shell can't change that.
    env: {
      DEEPGRAM_API_KEY: "",
      GOOGLE_API_KEY: "",
      GEMINI_API_KEY: "",
      OPENAI_API_KEY: "",
      LIVEKIT_API_KEY: "",
      LIVEKIT_API_SECRET: "",
    },
  },
});
