import { config, loadPluginCss } from '@grafana/runtime';
import { loadThemeCss } from './loadThemeCss';

jest.mock('@grafana/runtime', () => ({
  config: { theme2: { isLight: false }, bootData: { user: { theme: 'system' } } },
  loadPluginCss: jest.fn(),
}));

describe('loadThemeCss', () => {
  it.each([
    [true, 'light'],
    [false, 'dark'],
  ])('uses the displayed theme when the preference is system (isLight: %s)', (isLight, theme) => {
    config.theme2.isLight = isLight;

    loadThemeCss();

    const path = `plugins/alexanderzobnin-zabbix-app/styles/${theme}.css`;
    expect(loadPluginCss).toHaveBeenLastCalledWith({ dark: path, light: path });
  });
});
