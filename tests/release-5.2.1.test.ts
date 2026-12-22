import test from 'node:test';
import assert from 'node:assert/strict';
import { SettingsService } from '../src/services/SettingsService';
import { DEFAULT_QUICK_SEARCH_TEMPLATES } from '../src/common/quickSearch';
import { hrefHasTorrentId } from '../src/common/rules/pages';
import { isSeasonPackTitle, isSeriesRelease } from '../src/common/rules/season';
import { resolveNexusProfileValues } from '../src/common/rules/nexusProfile';
import { NEXUS_FILL_PROFILES } from '../src/config/nexus_profiles';
import { ForwardLinkService } from '../src/services/ForwardLinkService';
import { SiteCatalogService } from '../src/services/SiteCatalogService';
import { SiteRegistry } from '../src/core/SiteRegistry';

const g = globalThis as any;
const FNP = '<a href="https://fearnopeer.com/torrents?imdbId={imdbid}#page/1" target="_blank">FNP</a>';
const RF_OLD = '<a href="https://reelflix.xyz/torrents?imdbId={imdbid}#page/1" target="_blank">ReelFliX</a>';
const RF_NEW = RF_OLD.replace('.xyz', '.cc');

test('saving settings never exposes them to the host page', async () => {
    const store = new Map<string, string>();
    const events: any[] = [];
    g.window = { location: { host: 'example.org', protocol: 'https:', href: 'https://example.org/' }, dispatchEvent: (e: any) => events.push(e) };
    // Not a global in Node 18, which CI uses.
    g.CustomEvent ??= class { detail: unknown; constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail ?? null; } };
    g.GM_setValue = (k: string, v: string) => { store.set(k, v); };
    g.GM_getValue = (k: string, d: unknown) => store.get(k) ?? d;
    const settings = await SettingsService.load();
    await SettingsService.save({ ...settings, doubanCookie: 'SECRET-COOKIE', ptpImgApiKey: 'SECRET-KEY' });
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'autofeed:settings-updated');
    assert.equal(events[0].detail, null);
    assert.equal((await SettingsService.load()).doubanCookie, 'SECRET-COOKIE');
});

test('saved quick-search lists drop closed sites once and keep user lines in order', () => {
    const mine = 'My FNP|https://fearnopeer.com/custom?q={name}';
    const base = { enabledSites: [], favoriteSites: [], schemaVersion: 2 } as any;
    const migrated = SettingsService.migrate({ ...base, quickSearchList: [mine, FNP, RF_OLD, 'x|https://x.org/{name}'], quickSearchPresets: [RF_OLD] });
    assert.deepEqual(migrated.quickSearchList, [mine, RF_NEW, 'x|https://x.org/{name}']);
    assert.deepEqual(migrated.quickSearchPresets, [RF_NEW]);
    // One-time: a line the user adds back afterwards stays.
    assert.deepEqual(SettingsService.migrate({ ...migrated, quickSearchList: [FNP] }).quickSearchList, [FNP]);
    assert.ok(DEFAULT_QUICK_SEARCH_TEMPLATES.includes(RF_NEW), 'migration target must match the shipped template');
});

test('TV releases open the TV upload form on the AvistaZ network', async () => {
    g.window = { location: { host: 'example.org', protocol: 'https:', href: 'https://example.org/' } };
    const tv = { type: '剧集', title: 'Show.S02E03.1080p' } as any;
    const movie = { type: '电影', title: 'Movie.2020.1080p.BluRay.DTS5.1.x264-GRP' } as any;
    for (const name of ['AvistaZ', 'CinemaZ', 'PrivateHD']) {
        const site = SiteCatalogService.getAllSites().find((s) => s.name === name)!;
        assert.match(ForwardLinkService.getUploadUrl(site, undefined, tv), /\/upload\/tv$/);
        assert.match(await ForwardLinkService.resolveUploadUrl(site, tv), /\/upload\/tv$/);
        assert.match(await ForwardLinkService.resolveUploadUrl(site, movie), /\/upload\/movie$/);
    }
    const blu = SiteCatalogService.getAllSites().find((s) => s.name === 'BLU')!;
    assert.equal(await ForwardLinkService.resolveUploadUrl(blu, tv), await ForwardLinkService.resolveUploadUrl(blu, movie));
});

test('season packs, single episodes and audio tags are told apart', () => {
    for (const t of ['Show.S02.1080p', 'Show S02', 'Show.S01-S03.COMPLETE', 'S01.Show']) assert.equal(isSeasonPackTitle(t), true, t);
    for (const t of ['Show.S02E03.1080p', 'Show S12E101', 'Show.S02.E03', 'Movie.DTS5.1.x264', 'Movie.2020', '']) assert.equal(isSeasonPackTitle(t), false, t);
    for (const t of ['Show.S02E03.1080p', 'Show.S02.1080p', 'Anime - EP05']) assert.equal(isSeriesRelease({ title: t }), true, t);
    for (const t of ['Movie.2020.DTS5.1', 'Se7en.1995', 'WALL-E.2008', 'Movie.HEVC.E-AC-3']) assert.equal(isSeriesRelease({ title: t, type: '电影' }), false, t);

    const pick = (site: string, field: string, meta: any) =>
        resolveNexusProfileValues({ mediumSel: 'WEB-DL', codecSel: 'H264', standardSel: '1080p', ...meta }, (NEXUS_FILL_PROFILES as any)[site])
            .find((a) => a.field === field)?.value;
    assert.equal(pick('WT-Sakura', 'type', { type: '剧集', title: 'Show.S02E03.1080p' }), '402');
    assert.equal(pick('WT-Sakura', 'type', { type: '剧集', title: 'Show.S02.1080p' }), '414');
    assert.equal(pick('PTsbao', 'sourceByType', { type: '动漫', title: 'Show.S02E03.1080p' }), '45');
    assert.equal(pick('PTsbao', 'sourceByType', { type: '动漫', title: 'Show.S02.1080p' }), '66');
});

test('a torrent id only matches its own download link', () => {
    for (const h of ['torrents.php?action=download&id=123&authkey=a', 'torrents.php?id=9&torrentid=123', 'download.php?id=123', '/download/123/x'])
        assert.equal(hrefHasTorrentId(h, '123'), true, h);
    for (const h of ['torrents.php?action=download&id=1234&authkey=a', 'download.php?id=9123', 'download.php?id=9&authkey=123abc', '', null])
        assert.equal(hrefHasTorrentId(h, '123'), false, String(h));
    assert.equal(hrefHasTorrentId('download.php?id=123', ''), false);
});

test('SPA upload forms count as filled, so retries do not overwrite user edits', () => {
    const cases: Array<[string, string]> = [
        ['https://zhuque.in/torrent/upload', '#form_item_title'],
        ['https://rousi.pro/upload', '#torrent-title'],
        ['https://hdcity.city/upload', '#bigname']
    ];
    for (const [url, selector] of cases) {
        const engine = SiteRegistry.getEngine(url);
        assert.ok(engine, url);
        const el = { value: '' };
        g.document = {
            querySelector: (s: string) => (s === selector ? el : null),
            getElementById: (id: string) => (`#${id}` === selector ? el : null)
        };
        assert.equal(engine.isFillComplete(), false, `${url} empty`);
        el.value = 'Edited by user';
        assert.equal(engine.isFillComplete(), true, `${url} filled`);
    }
    delete g.document;
});
