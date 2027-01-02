// force timezone to UTC to allow tests to work regardless of local timezone
// generally used by snapshots, but can affect specific tests
process.env.TZ = 'UTC';

const { grafanaESModules, nodeModulesToTransform } = require('./.config/jest/utils');

const baseConfig = require('./.config/jest.config');

module.exports = {
  // Jest configuration provided by Grafana scaffolding
  ...baseConfig,
  transform: {
    ...baseConfig.transform,
    // Allowlisted dependencies such as D3 now ship .mjs entry points.
    '^.+\\.mjs$': baseConfig.transform['^.+\\.(t|j)sx?$'],
  },

  // Some dependencies (e.g. @tanstack/react-table, or @marcbachmann/cel-js pulled
  // in transitively by @grafana/plugin-ui) ship ESM-only builds that must be transformed by Jest.
  transformIgnorePatterns: [nodeModulesToTransform([...grafanaESModules, '@marcbachmann/cel-js', '@tanstack'])],
};
