import { TorrentMeta } from '../../types/TorrentMeta';

/**
 * Whether a release title names a whole season (`S02`, `S01-S03`) rather than one episode (`S02E03`).
 * The leading boundary keeps audio tags such as `DTS5.1` from counting as a season.
 */
export const isSeasonPackTitle = (title: string): boolean =>
    /(?:^|[^A-Za-z0-9])S\d{1,4}(?!\d|[ ._-]?E\d)/i.test(title || '');

/** Whether the release belongs on a TV upload form instead of a movie one. */
export const isSeriesRelease = (meta: Partial<TorrentMeta>): boolean =>
    meta.type === '剧集' ||
    meta.type === '综艺' ||
    /(?:^|[^A-Za-z0-9])(?:S\d{1,4}(?:[ ._-]?E\d{1,4})?|EP?\d{1,4})(?![A-Za-z0-9])/i.test(meta.title || '');
