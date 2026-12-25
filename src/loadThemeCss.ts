import { config, loadPluginCss } from '@grafana/runtime';

// loadPluginCss loads the dark file unless the user theme is exactly 'light', so 'system' always
// ends up dark. config.theme2 is the theme that Grafana really shows.
export function loadThemeCss() {
  const theme = config.theme2.isLight ? 'light' : 'dark';
  const path = `plugins/alexanderzobnin-zabbix-app/styles/${theme}.css`;

  return loadPluginCss({ dark: path, light: path });
}
