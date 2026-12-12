module.exports = {
  preset: "@react-native/jest-preset",
  setupFiles: ["<rootDir>/jest.setup.js"],
  // packages/core lives outside this folder and has no node_modules of its own, so its
  // imports (and the Babel helpers they compile to) resolve from the app's node_modules.
  modulePaths: ["<rootDir>/node_modules"],
  testMatch: ["<rootDir>/src/**/*.test.{ts,tsx}"],
  transformIgnorePatterns: [
    "node_modules/(?!((jest-)?react-native|@react-native(-community)?|@react-navigation|react-native-screens|react-native-safe-area-context|react-native-svg)/)",
  ],
};
