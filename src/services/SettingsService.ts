import { SiteCatalogService } from './SiteCatalogService';
import { GMAdapter } from './GMAdapter';
import { DEFAULT_QUICK_SEARCH_TEMPLATES, migrateDeadQuickSearchTemplates } from '../common/quickSearch';

export interface AppSettings {
    ptpImgApiKey: string;
    freeimageApiKey: string;
    imgbbApiKey: string;
    doubanCookie: string;
    tmdbApiKey: string;
    chdBaseUrl: string;
    tlBaseUrl: string;
    ptpShowDouban: boolean;
    ptpShowGroupName: boolean;
    ptpNameLocation: number;
    hdbShowDouban: boolean;
    hdbHideDouban: boolean;
    showQuickSearchOnDouban: boolean;
    showQuickSearchOnImdb: boolean;
    defaultAnonymous: boolean;
    autoDownloadAfterUpload: boolean;
    filterForwardTargetsByType: boolean;
    remoteSidebarOpacity: number; // 0.3 - 1.0
    settingsPanelOpacity: number; // 0.3 - 1.0
    popupOpacity: number; // 0.3 - 1.0 (forward popup, toolbox panel, dialogs)
    maskOpacity: number; // 0.1 - 0.8 (modal backdrops)
    toastOpacity: number; // 0.3 - 1.0 (toasts)
    enableRemoteSidebar: boolean;
    remoteSkipCheckingDefault: boolean;
    remoteAskSkipConfirm: boolean;
    remoteServer: RemoteServerConfig | null;
    imdbToDoubanMethod: number; // 0: Douban API, 1: Douban scrape
    ptgenApi: number; // 0: api.iyuu.cn, 1: ptgen, 3: Douban page scrape
    quickSearchList: string[];
    quickSearchPresets: string[];
    enabledSites: string[];
    favoriteSites: string[];
    showSearchOnList: {
        PTP: boolean;
        HDB: boolean;
        HDT: boolean;
    };
    uiLanguage: 'zh' | 'en';
    schemaVersion?: number;
}

// Built-in default (from v3 `used_tmdb_key`), used when user didn't configure one.
export const FALLBACK_TMDB_API_KEY = '0f79586eb9d92afa2b7266f7928b055c';

export function getEffectiveTmdbApiKey(settings?: Pick<AppSettings, 'tmdbApiKey'> | null): string {
    const k = (settings?.tmdbApiKey || '').trim();
    return k || FALLBACK_TMDB_API_KEY;
}

export interface RemoteServerConfig {
    qbittorrent?: Record<string, {
        url: string;
        username: string;
        password: string;
        path: Record<string, string>;
    }>;
    transmission?: Record<string, {
        url: string;
        username: string;
        password: string;
        path: Record<string, string>;
    }>;
    deluge?: Record<string, {
        url: string;
        password: string;
        path: Record<string, string>;
    }>;
}

const DEFAULT_SETTINGS: AppSettings = {
    ptpImgApiKey: '',
    freeimageApiKey: '',
    imgbbApiKey: '',
    doubanCookie: '',
    tmdbApiKey: '',
    chdBaseUrl: 'https://chdbits.co/',
    tlBaseUrl: 'https://www.torrentleech.org/',
    ptpShowDouban: true,
    ptpShowGroupName: true,
    ptpNameLocation: 1,
    hdbShowDouban: true,
    hdbHideDouban: false,
    showQuickSearchOnDouban: true,
    showQuickSearchOnImdb: true,
    defaultAnonymous: false,
    autoDownloadAfterUpload: true,
    filterForwardTargetsByType: true,
    remoteSidebarOpacity: 0.92,
    settingsPanelOpacity: 0.95,
    popupOpacity: 0.96,
    maskOpacity: 0.25,
    toastOpacity: 0.95,
    enableRemoteSidebar: false,
    remoteSkipCheckingDefault: false,
    remoteAskSkipConfirm: false,
    remoteServer: null,
    imdbToDoubanMethod: 0,
    ptgenApi: 3,
    quickSearchList: DEFAULT_QUICK_SEARCH_TEMPLATES.slice(),
    quickSearchPresets: [],
    enabledSites: SiteCatalogService.getDefaultEnabledSiteNames(),
    favoriteSites: ['PTer', 'CHDBits', 'HDSky', 'CMCT', 'Audiences', 'BLU', 'Tik', 'KG', 'SC', 'TJUPT', 'HDT']
        .filter((name) => SiteCatalogService.getSupportedSiteNames().includes(name)),
    showSearchOnList: {
        PTP: true,
        HDB: false,
        HDT: false
    },
    uiLanguage: 'zh',
    schemaVersion: 3
};

export class SettingsService {
    private static KEY = 'auto_feed_settings';

    static migrate(settings: AppSettings): AppSettings {
        const migrated = settings as AppSettings & { gifyuApiKey?: string };
        if (!migrated.imgbbApiKey && migrated.gifyuApiKey) {
            migrated.imgbbApiKey = migrated.gifyuApiKey;
        }
        delete migrated.gifyuApiKey;
        // Rename site key: `pterclub` -> `PTer` (legacy parity + torrent `source` field correctness).
        const rename = (v: string) => (v === 'pterclub' ? 'PTer' : v);
        const targetCapable = new Set(
            SiteCatalogService.getSupportedSites()
                .filter((s) => s.capabilities?.target !== false)
                .map((s) => s.name)
        );
        const enabledSet = new Set((settings.enabledSites || []).map(rename).filter((x) => targetCapable.has(x)));
        const favoriteSet = new Set((settings.favoriteSites || []).map(rename).filter((x) => enabledSet.has(x)));

        // One-time migration for pre-v5.2 saved configs: enable KG/SC/TJUPT/HDT once,
        // without overriding subsequent user unchecks or "Clear All".
        const prevSchema = Number(migrated.schemaVersion || 0);
        if (prevSchema < 2) {
            ['KG', 'SC', 'TJUPT', 'HDT'].forEach((name) => {
                if (targetCapable.has(name)) {
                    enabledSet.add(name);
                    favoriteSet.add(name);
                }
            });
        }

        // Saved lists are full copies of the built-in templates, so fixes to the defaults never reach them.
        if (prevSchema < 3) {
            migrated.quickSearchList = migrateDeadQuickSearchTemplates(migrated.quickSearchList);
            migrated.quickSearchPresets = migrateDeadQuickSearchTemplates(migrated.quickSearchPresets);
        }

        const enabledSites = Array.from(enabledSet);
        const favoriteSites = Array.from(favoriteSet);
        const listQuickSearch = settings.showSearchOnList as any;
        const showSearchOnList = {
            PTP: listQuickSearch?.PTP === undefined ? DEFAULT_SETTINGS.showSearchOnList.PTP : !!listQuickSearch.PTP,
            HDB: listQuickSearch?.HDB === undefined ? DEFAULT_SETTINGS.showSearchOnList.HDB : !!listQuickSearch.HDB,
            HDT: listQuickSearch?.HDT === undefined ? DEFAULT_SETTINGS.showSearchOnList.HDT : !!listQuickSearch.HDT
        };
        const filterForwardTargetsByType =
            settings.filterForwardTargetsByType === undefined
                ? DEFAULT_SETTINGS.filterForwardTargetsByType
                : !!settings.filterForwardTargetsByType;
        return { ...migrated, enabledSites, favoriteSites, showSearchOnList, filterForwardTargetsByType, schemaVersion: 3 };
    }

    static async load(): Promise<AppSettings> {
        return new Promise((resolve) => {
            try {
                GMAdapter.getValue<string | null>(this.KEY, null).then((stored) => {
                    if (stored) {
                        const raw = JSON.parse(stored) as Partial<AppSettings>;
                        const merged = {
                            ...DEFAULT_SETTINGS,
                            ...raw,
                            // Preserve missing schemaVersion from older configs so one-time migration runs once.
                            schemaVersion: raw.schemaVersion ?? 1
                        } as AppSettings;
                        resolve(this.migrate(merged));
                        return;
                    }
                    resolve(this.migrate({ ...DEFAULT_SETTINGS }));
                });
                return;
            } catch (e) {
                console.error('Error loading settings', e);
            }
            resolve(this.migrate({ ...DEFAULT_SETTINGS }));
        });
    }

    static async save(settings: AppSettings): Promise<void> {
        const normalized = this.migrate(settings);
        const data = JSON.stringify(normalized);
        await GMAdapter.setValue(this.KEY, data);
        try {
            if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
                // The host page can listen to this event too: never attach settings (passwords, cookies, API keys).
                window.dispatchEvent(new CustomEvent('autofeed:settings-updated'));
            }
        } catch {}
    }
}
