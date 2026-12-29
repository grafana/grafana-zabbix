import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { TimeZone } from '@grafana/schema';
import { useStyles2 } from '@grafana/ui';
import { ProblemDTO } from '../../../../datasource/types';
import { formatLastChange } from '../../../utils';
import { em } from './cellStyles';

const getStyles = (theme: GrafanaTheme2) => ({
  time: css({
    fontSize: em(theme, 12),
    color: theme.colors.text.secondary,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
});

export function LastChangeCell(props: { original: ProblemDTO; customFormat?: string; timeZone?: TimeZone }) {
  const { original, customFormat, timeZone } = props;
  const styles = useStyles2(getStyles);

  return (
    <span className={styles.time} title={formatLastChange(original.timestamp, undefined, timeZone)}>
      {formatLastChange(original.timestamp, customFormat, timeZone)}
    </span>
  );
}
