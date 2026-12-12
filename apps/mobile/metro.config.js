const path = require("path");
const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");

const core = path.resolve(__dirname, "../../packages/core");

/**
 * The app lives in the monorepo but keeps its own node_modules, so Metro watches the shared
 * package and always resolves libraries (React above all) from this app's node_modules.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  watchFolders: [core],
  resolver: {
    nodeModulesPaths: [path.resolve(__dirname, "node_modules")],
    disableHierarchicalLookup: true,
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
