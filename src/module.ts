import { AppPlugin } from '@grafana/data';
import { loadThemeCss } from './loadThemeCss';

loadThemeCss();

export const plugin = new AppPlugin<{}>();
