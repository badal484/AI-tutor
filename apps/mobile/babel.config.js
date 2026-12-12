module.exports = {
  presets: ["module:@react-native/babel-preset"],
  plugins: [
    // Settings are read from the shell when Metro bundles: run `npm run start:fresh` after changing them.
    ["transform-inline-environment-variables", { include: ["API_URL", "SUPABASE_URL", "SUPABASE_ANON_KEY"] }],
  ],
};
