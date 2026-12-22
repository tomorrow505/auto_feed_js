import { getUiText } from '../../ui/i18n';
import $ from 'jquery';
import { TorrentMeta } from '../../types/TorrentMeta';
import { AppSettings, SettingsService } from '../SettingsService';
import { SiteCatalogService } from '../SiteCatalogService';
import { ForwardLinkService } from '../ForwardLinkService';
import { QuickLinkService } from '../QuickLinkService';
import { StorageService } from '../StorageService';
import { extractDoubanId, extractImdbId } from '../../common/rules/links';
import { renderQuickSearchHtml, resolveQuickSearchSetting } from '../../common/quickSearch';
import { filterForwardTargets } from '../../common/rules/siteDomains';
import { SiteConfig } from '../../types/SiteConfig';
import {
    buildKgLegacyInfo,
    getExclusiveSourceWarnings,
    getForwardTargetBlockReason,
    getForwardWarnings,
    openSettingsPanel,
    resolveFaviconUrl
} from './shared';

    const withForwardTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T> => (
        new Promise<T>((resolve, reject) => {
            const timer = window.setTimeout(() => reject(new Error('forward timeout')), ms);
            promise
                .then((value) => {
                    window.clearTimeout(timer);
                    resolve(value);
                })
                .catch((error) => {
                    window.clearTimeout(timer);
                    reject(error);
                });
        })
    );

    export async function renderForwardRow(container: JQuery, meta: TorrentMeta, settings: AppSettings) {
        const text = getUiText(settings.uiLanguage);
        container.empty();

        // Keep forward bar in sync immediately when user changes enabled sites or smart-filter in Settings.
        const hostEl = container.get(0) as (HTMLElement & { __autofeedSettingsListener?: EventListener }) | undefined;
        if (hostEl) {
            if (hostEl.__autofeedSettingsListener) {
                window.removeEventListener('autofeed:settings-updated', hostEl.__autofeedSettingsListener);
            }
            const onSettingsUpdated: EventListener = () => {
                if (!document.contains(hostEl)) {
                    window.removeEventListener('autofeed:settings-updated', onSettingsUpdated);
                    return;
                }
                void SettingsService.load().then((next) => renderForwardRow(container, meta, next));
            };
            hostEl.__autofeedSettingsListener = onSettingsUpdated;
            window.addEventListener('autofeed:settings-updated', onSettingsUpdated);
        }

        const enabledSet = new Set(settings.enabledSites || []);
        const supported = SiteCatalogService.getSupportedSites().filter(
            (s) => enabledSet.has(s.name) && s.capabilities?.target !== false
        );
        const sourceSiteName = String(meta.sourceSite || meta.originSite || '').trim();
        const sourceSiteConfig = SiteCatalogService.getAllSites().find((s) => s.name === sourceSiteName) || null;
        const { visible, hidden } = filterForwardTargets(
            supported,
            meta,
            sourceSiteConfig,
            settings.filterForwardTargetsByType !== false
        );
        const exclusiveWarnings = getExclusiveSourceWarnings(meta, settings.uiLanguage);

        // --- Forward targets (one-line list with favicon, legacy-like) ---
        const forwardLine = document.createElement('div');
        forwardLine.style.whiteSpace = 'normal';
        forwardLine.style.lineHeight = '20px';

        const modeState = { searchMode: 1 }; // 1=upload (default), 0=search (查重)

        const refreshLinksHref = () => {
            const wantUpload = modeState.searchMode === 1;
            container.find('a.forward_a').each((_i, a) => {
                const el = a as HTMLAnchorElement;
                const upload = el.dataset.uploadHref || '#';
                const search = el.dataset.searchHref || '#';
                el.href = wantUpload ? upload : search;
            });
        };

        const createSiteAnchor = (site: SiteConfig) => {
            const a = document.createElement('a');
            a.className = 'forward_a';
            a.id = site.name;
            a.target = '_blank';

            const iconUrl = resolveFaviconUrl(site.name, settings);
            const icon = document.createElement('img');
            icon.className = 'round_icon';
            icon.src = iconUrl;
            icon.onerror = () => {
                // keep silent; some sites block favicon without cookies.
            };

            const wrap = document.createElement('div');
            wrap.style.display = 'inline-block';
            wrap.style.marginBottom = '2px';
            wrap.append(icon, document.createTextNode(site.name));

            const uploadUrl = ForwardLinkService.getUploadUrl(site, {
                chdBaseUrl: settings.chdBaseUrl,
                tlBaseUrl: settings.tlBaseUrl,
                lang: settings.uiLanguage
            }, meta);
            const searchUrl = ForwardLinkService.getSearchUrl(site, meta, {
                chdBaseUrl: settings.chdBaseUrl,
                tlBaseUrl: settings.tlBaseUrl,
                lang: settings.uiLanguage
            });
            a.dataset.uploadHref = uploadUrl;
            a.dataset.searchHref = searchUrl;
            a.href = uploadUrl;
            a.appendChild(wrap);

            // Upload mode: pre-download torrent base64 and save to storage before navigation (legacy-ish reliability).
            a.addEventListener('click', (e) => {
                const isUploadMode = modeState.searchMode === 1;
                if (!isUploadMode) return; // let browser open search link normally

                e.preventDefault();
                e.stopPropagation();

                const blockReason = getForwardTargetBlockReason(site.name, meta, settings.uiLanguage);
                if (blockReason) {
                    alert(blockReason);
                    return;
                }

                const warnings = Array.from(new Set([...exclusiveWarnings, ...getForwardWarnings(site.name, meta, settings.uiLanguage)]));
                if (warnings.length) {
                    const ok = window.confirm(`${text("转发到", "Forwarding to")} ${site.name}:\n${warnings.join('\n')}\n${text("是否仍继续发布？", "Continue to the upload form?")}`);
                    if (!ok) return;
                }

                const fallbackUploadUrl = a.dataset.uploadHref || a.href;
                let targetUrl = fallbackUploadUrl;
                const win = window.open('about:blank', '_blank');
                const go = () => {
                    try {
                        if (win) win.location.href = targetUrl;
                        else window.open(targetUrl, '_blank');
                    } catch {
                        window.open(targetUrl, '_blank');
                    }
                };

                (async () => {
                    try {
                        const baseUploadUrl = await ForwardLinkService.resolveUploadUrl(site, meta, {
                            chdBaseUrl: settings.chdBaseUrl,
                            tlBaseUrl: settings.tlBaseUrl,
                            lang: settings.uiLanguage
                        });
                        const metaToSave: any = { ...meta };
                        if (metaToSave.torrentUrl && !metaToSave.torrentBase64) {
                            const { TorrentService } = await import('../TorrentService');
                            try {
                                const base64 = await withForwardTimeout(TorrentService.download(metaToSave.torrentUrl), 7000);
                                metaToSave.torrentBase64 = base64;
                            } catch (err) {
                                console.warn('[Auto-Feed] Torrent predownload timed out; target page will retry.', err);
                            }
                        }
                        const token = StorageService.generateHandoffToken();
                        targetUrl = StorageService.attachHandoffToken(baseUploadUrl, token);
                        await StorageService.saveHandoff(metaToSave, token);
                        await StorageService.save(metaToSave);
                        await StorageService.savePendingForward(site.name);
                        try {
                            if (win) win.name = StorageService.buildWindowForwardMarker(site.name, token);
                        } catch {}
                        if (site.name === 'KG') {
                            const { GMAdapter } = await import('../GMAdapter');
                            await GMAdapter.setValue('kg_info', JSON.stringify(buildKgLegacyInfo(metaToSave)));
                        }
                    } catch {
                        // best-effort
                    } finally {
                        go();
                    }
                })();
            });

            return a;
        };

        visible.forEach((site, idx) => {
            if (idx > 0) forwardLine.appendChild(document.createTextNode(' | '));
            forwardLine.appendChild(createSiteAnchor(site));
        });

        let hiddenSpan: HTMLSpanElement | null = null;
        if (hidden.length > 0) {
            hiddenSpan = document.createElement('span');
            hiddenSpan.className = 'autofeed-hidden-targets';
            hiddenSpan.style.display = 'none';
            if (visible.length > 0) {
                hiddenSpan.appendChild(document.createTextNode(' | '));
            }
            hidden.forEach((site, idx) => {
                if (idx > 0) hiddenSpan!.appendChild(document.createTextNode(' | '));
                hiddenSpan!.appendChild(createSiteAnchor(site));
            });
            forwardLine.appendChild(hiddenSpan);
        }

        const modeWrap = document.createElement('label');
        modeWrap.style.marginLeft = '10px';

        const check = document.createElement('input');
        check.type = 'checkbox';
        check.id = 'search_type';
        const label = document.createTextNode(text("查重", "Search for duplicates"));
        check.addEventListener('change', () => {
            modeState.searchMode = check.checked ? 0 : 1;
            refreshLinksHref();
        });
        modeWrap.append(check, label);
        forwardLine.appendChild(modeWrap);

        if (hiddenSpan && hidden.length > 0) {
            let expanded = false;
            const toggleOther = document.createElement('a');
            toggleOther.href = '#';
            toggleOther.className = 'autofeed-toggle-other-sites';
            toggleOther.style.marginLeft = '10px';
            toggleOther.style.fontSize = '12px';
            toggleOther.style.opacity = '0.82';
            const updateLabel = () => {
                if (expanded) {
                    toggleOther.textContent = text('收起其他', 'Hide other');
                } else if (visible.length === 0) {
                    toggleOther.textContent = text(`无同类型站点，展开全部 (${hidden.length})`, `No matching sites, show all (${hidden.length})`);
                } else {
                    toggleOther.textContent = text(`+${hidden.length} 其他`, `+${hidden.length} other`);
                }
            };
            toggleOther.title = text(
                `已按站点内容类型隐藏：${hidden.map((s) => s.name).join(', ')}（点击一键展开）`,
                `Filtered by content type: ${hidden.map((s) => s.name).join(', ')} (click to expand)`
            );
            updateLabel();
            toggleOther.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                expanded = !expanded;
                hiddenSpan!.style.display = expanded ? 'inline' : 'none';
                updateLabel();
            });
            forwardLine.appendChild(toggleOther);
        }

        if (exclusiveWarnings.length) {
            const tip = document.createElement('div');
            tip.style.color = '#c0392b';
            tip.style.fontWeight = 'bold';
            tip.style.marginBottom = '6px';
            tip.textContent = text("[疑似禁转/禁止转载]", "[Possible exclusive / no re-upload restriction]");
            tip.title = exclusiveWarnings.join('\n');
            rootWrap(container).append(tip);
        }
        rootWrap(container).append(forwardLine);

        // --- Tools row (legacy-ish text) ---
        const tools = document.createElement('div');
        tools.style.marginTop = '10px';
        tools.innerHTML = `<font color="green">Tools →</font> `;

        const mkTool = (text: string, title: string, onClick?: () => void, color?: string) => {
            const a = document.createElement('a');
            a.href = '#';
            a.textContent = text;
            a.title = title;
            if (color) (a.style as any).color = color;
            a.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                onClick?.();
            });
            return a;
        };

        const appendTool = (node: HTMLElement) => {
            tools.appendChild(node);
            tools.appendChild(document.createTextNode(' | '));
        };

        // 教程: keep legacy link for now.
        const wiki = document.createElement('a');
        wiki.textContent = text("教程", "Help");
        wiki.title = text("Github/Gitee 教程", "Documentation (GitHub/Gitee)");
        wiki.href = settings.uiLanguage === 'en'
            ? 'https://github.com/Gawain12/auto_feed_js/blob/refactor-dev/docs/GreasyFork.en.md'
            : 'https://gitee.com/tomorrow505/auto_feed_js/wikis/pages';
        wiki.target = '_blank';
        wiki.style.color = 'red';
        appendTool(wiki);

        const imdbId = meta.imdbId || extractImdbId(meta.imdbUrl || '') || '';
        const ptgenLink = document.createElement('a');
        ptgenLink.textContent = 'PTgen';
        ptgenLink.title = text("打开 ptgen（IYUU）", "Open PTGen (IYUU)");
        ptgenLink.href = imdbId ? `https://api.iyuu.cn/ptgen/?imdb=${encodeURIComponent(imdbId)}` : 'https://api.iyuu.cn/ptgen/';
        ptgenLink.target = '_blank';
        appendTool(ptgenLink);

        appendTool(mkTool(text("提取图片", "Image tools"), text("打开图片处理弹窗", "Open image tools"), () => {
            QuickLinkService.openImageToolboxModal(meta, settings.uiLanguage || 'zh').catch((e) => {
                alert(`${text("打开图片处理失败", "Could not open image tools")}: ${String(e?.message || e)}`);
            });
        }));

        appendTool(mkTool(text("脚本设置", "Settings"), text("打开设置弹窗 (Alt+S)", "Open settings (Alt+S)"), () => openSettingsPanel()));

        // Trim last separator
        try {
            if (tools.lastChild && tools.lastChild.nodeType === Node.TEXT_NODE) {
                const t = tools.lastChild.textContent || '';
                if (t.trim() === '|') tools.removeChild(tools.lastChild);
            }
        } catch {}
        rootWrap(container).append(tools);

        // --- Quick Search URLs (legacy-like look) ---
        addSearchUrls(container, meta, settings);
    }

    export function addSearchUrls(container: JQuery, meta: TorrentMeta, settings: AppSettings) {
        const text = getUiText(settings.uiLanguage);
        const imdbId = meta.imdbId || extractImdbId(meta.imdbUrl || '') || '';
        const quickSearchSetting = resolveQuickSearchSetting(settings);
        const html = renderQuickSearchHtml(
            meta,
            quickSearchSetting.quickSearchList,
            quickSearchSetting.quickSearchPresets,
            {
                lang: quickSearchSetting.lang,
                className: 'autofeed-search-links',
                alignCenter: true,
                bordered: true,
                fontColor: 'red'
            }
        );
        if (!html) return;
        container.append('<br><br>');
        container.append(html);
        // Keep the legacy "no imdb" alert behavior: if none of the generated links has usable params, warn.
        if (!imdbId) {
            container.find('.autofeed-search-links a').on('click', (e) => {
                const href = (e.currentTarget as HTMLAnchorElement).href || '';
                // Best-effort heuristic: block obvious imdb-id searches when imdb is missing.
                if (href.match(/imdb/i) || extractImdbId(href)) {
                    e.preventDefault();
                    alert(text("当前影视没有IMDB信息！！", "No IMDb ID is available for this title."));
                }
            });
        }
    }

    export function initButtonsForTransfer(container: JQuery, site: string, mode: 0 | 1, meta: TorrentMeta, settings: AppSettings) {
        const text = getUiText(settings.uiLanguage);
        container.empty();

        // Root marker for cleanup/scoping.
        container.attr('data-autofeed-embed-root', '1');
        try {
            const host = container.get(0) as HTMLElement | undefined;
            if (host) {
                // Some sites style td as nowrap; allow our controls to wrap.
                host.style.whiteSpace = 'normal';
                (host.style as any).overflowWrap = 'anywhere';
                (host.style as any).wordBreak = 'break-word';
            }
        } catch {}

        // imdb/douban input
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'input';
        input.id = 'input_box';
        input.setAttribute('aria-label', text('IMDb / 豆瓣链接', 'IMDb / Douban URL'));
        input.value = meta.doubanUrl || meta.imdbUrl || '';

        // width rules (legacy)
        if (site === 'PTP') (input.style as any).width = '320px';
        else (input.style as any).width = '280px';
        // Prevent overflow on narrow containers (HDB/NP wrong insert point etc.).
        (input.style as any).maxWidth = '100%';
        (input.style as any).boxSizing = 'border-box';
        container.append(input);

        // The old title-search button had no handler. Keep the working Quick Search links below.

        // Show Douban/PTGen fetch controls on foreign video trackers (PTP/HDB/BTN/BLU/BHD/GPW/etc.)
        // as well as Chinese trackers when the release needs metadata; hide on pure music/book/game sites.
        const NO_DOUBAN_FETCH_SITES = new Set([
            'RED', 'OPS', 'DIC', 'OpenCD', 'lztr', 'jpop', 'SugoiMusic', 'bib', 'mam', 'GGPT', 'SportsCult'
        ]);
        const enableFetchButton = !NO_DOUBAN_FETCH_SITES.has(site);
        let apiCb: HTMLInputElement | null = null;
        if (enableFetchButton) {
            apiCb = document.createElement('input');
            apiCb.type = 'checkbox';
            apiCb.id = 'douban_api';
            container.append(apiCb);
            container.append(document.createTextNode('API'));
        }

        const ptgenBtn = document.createElement('input');
        ptgenBtn.type = 'button';
        ptgenBtn.id = 'ptgen_button';
        ptgenBtn.value = text("ptgen跳转", "Open PTGen");
        (ptgenBtn.style as any).marginLeft = '12px';
        container.append(ptgenBtn);

        let fetchBtn: HTMLInputElement | null = null;
        if (enableFetchButton) {
            fetchBtn = document.createElement('input');
            fetchBtn.type = 'button';
            fetchBtn.id = 'douban_button';
            fetchBtn.value = text("点击获取", "Fetch metadata");
            (fetchBtn.style as any).marginLeft = '12px';
            container.append(fetchBtn);
        }

        // Optional textarea (legacy toggled by API checkbox)
        const textarea = document.createElement('textarea');
        textarea.id = 'textarea';
        (textarea.style as any).marginTop = '12px';
        (textarea.style as any).height = '120px';
        (textarea.style as any).width = site === 'PTP' ? '675px' : '580px';
        (textarea.style as any).maxWidth = '100%';
        (textarea.style as any).boxSizing = 'border-box';
        (textarea.style as any).display = 'none';
        container.append(textarea);

        if (apiCb) {
            apiCb.addEventListener('click', () => {
                if (apiCb?.checked) $(textarea).slideDown();
                else $(textarea).slideUp();
            });
        }

        const imgBtn = document.createElement('input');
        imgBtn.type = 'button';
        imgBtn.id = 'download_pngs';
        imgBtn.value = text("转存截图", "Rehost images");
        (imgBtn.style as any).marginLeft = '0px';
        (imgBtn.style as any).paddingLeft = '2px';
        container.append(imgBtn);

        imgBtn.onclick = () => {
            QuickLinkService.openImageToolboxModal(meta, settings.uiLanguage || 'zh').catch((e) => {
                alert(`${text("打开图片处理失败", "Could not open image tools")}: ${String(e?.message || e)}`);
            });
        };

        // ptgen跳转: open IYUU ptgen with current imdb id if possible
        ptgenBtn.onclick = () => {
            const v = (input.value || '').trim();
            const imdb = extractImdbId(v) || (meta.imdbId || '');
            const url = imdb ? `https://api.iyuu.cn/ptgen/?imdb=${encodeURIComponent(imdb)}` : 'https://api.iyuu.cn/ptgen/';
            window.open(url, '_blank');
        };

        // 点击获取: apply ptgen/douban fetch to meta (best-effort) and persist
        if (fetchBtn) {
            fetchBtn.onclick = async () => {
                try {
                    fetchBtn!.value = text("获取中...", "Fetching...");
                    const { PtgenService } = await import('../PtgenService');
                    const { SettingsService } = await import('../SettingsService');

                    const cur = { ...meta };
                    const v = (input.value || '').trim();
                    const imdbId = extractImdbId(v);
                    const doubanId = extractDoubanId(v);
                    if (imdbId) {
                        cur.imdbId = imdbId;
                        cur.imdbUrl = `https://www.imdb.com/title/${imdbId}/`;
                    }
                    if (doubanId) {
                        cur.doubanId = doubanId;
                        cur.doubanUrl = `https://movie.douban.com/subject/${doubanId}/`;
                    }

                    // API checkbox only overrides method for this click (legacy-ish feel).
                    const s = await SettingsService.load();
                    const imdbToDoubanMethod = apiCb?.checked ? 0 : (s.imdbToDoubanMethod || 0);
                    const result = await PtgenService.fetchPtgen(cur as any, {
                        imdbToDoubanMethod,
                        ptgenApi: s.ptgenApi ?? 3,
                        doubanCookie: s.doubanCookie || undefined
                    });
                    if (!result || !result.format) {
                        throw new Error('No PTGen/Douban metadata returned');
                    }

                    const updated = PtgenService.applyPtgenResult(cur as any, result, {
                        mergeDescription: true,
                        updateSubtitle: true,
                        updateRegion: true,
                        updateIds: true
                    });

                    Object.assign(meta, updated);
                    if (updated.doubanUrl) input.value = updated.doubanUrl;
                    else if (updated.imdbUrl && !input.value.trim()) input.value = updated.imdbUrl;
                    textarea.value = result.format;
                    await StorageService.save(meta);
                    fetchBtn!.value = text("获取成功", "Metadata updated");
                    setTimeout(() => {
                        if (fetchBtn) fetchBtn.value = text("点击获取", "Fetch metadata");
                    }, 1200);
                } catch (e: any) {
                    console.warn('[Auto-Feed] Source PTGen fetch failed:', e);
                    fetchBtn!.value = text("获取失败", "Fetch failed");
                    setTimeout(() => {
                        if (fetchBtn) fetchBtn.value = text("点击获取", "Fetch metadata");
                    }, 1200);
                }
            };
        }

        // Styling parity (legacy)
        if (mode === 1) {
            // center align for the PTP-style header row
            (container.get(0) as any).align = 'center';
            $('#douban_button,#ptgen_button,#download_pngs').css({ border: '1px solid #2F3546', color: '#FFFFFF', backgroundColor: '#2F3546' });
        } else {
            // Unit3D/Nexus dark theme friendly
            $('#douban_button,#ptgen_button,#download_pngs').css({ border: '1px solid #0D8ED9', color: '#FFFFFF', backgroundColor: '#292929' });
        }

        // Dark input/textarea for these sites (legacy list subset)
        if (['PTP', 'BLU', 'Tik', 'Audiences', 'HDSky', 'PTer', 'CMCT', 'CHDBits', 'KG'].includes(site)) {
            textarea.style.backgroundColor = '#4d5656';
            textarea.style.color = 'white';
            input.style.backgroundColor = '#4d5656';
            input.style.color = 'white';
        }
    }
function rootWrap(container: JQuery) {
    const el = container.get(0) as HTMLElement | undefined;
    if (!el) return container;
    el.dataset.autofeedEmbedRoot = '1';
    return container;
}
