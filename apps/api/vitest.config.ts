import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Full sessions run on PGlite in memory; under parallel files a busy CI box can pass 5 seconds.
    testTimeout: 30_000,
    // Tests never call real providers; make sure a stray key in a developer's shell can't change that.
    env: {
      DEEPGRAM_API_KEY: "",
      AZURE_SPEECH_KEY: "",
      GEMINI_API_KEY: "",
      OPENAI_API_KEY: "",
      IMAGEKIT_PRIVATE_KEY: "",
      OTLP_TRACES_URL: "",
      LANGFUSE_PUBLIC_KEY: "",
      LANGFUSE_SECRET_KEY: "",
      POSTHOG_API_KEY: "",
    },
  },
});
