import { AssemblyHelper } from "../../engine/AssemblyHelper";
import { System } from "../../engine/System";
import { RouteSection } from "../../sonolus/wrappers/routing/RouteSection";
import { Logger } from "../../utils/Logger";
import { VideoBackgroundData, type VideoBgItemKind, type VideoItemMetadata } from "../data/VideoBackgroundData";
import { buildItemVideoBgSection } from "../ui/fields/VideoBackgroundField";

interface ExtractedDetailsItem {
    name: string;
    metadata: VideoItemMetadata;
}

/**
 * Attaches the inline "Video Background" management section and metadata sync hooks
 * to Level, Playlist, and Background details routes (including async `Layout.UpdateSections` updates).
 */
export class VideoBackgroundDetails {
    private static _initialized = false;
    private static _classesReady = false;
    private static _routeSection: Il2Cpp.Class;
    private static _levelDetailsRoute: Il2Cpp.Class;
    private static _playlistDetailsRoute: Il2Cpp.Class;
    private static _backgroundDetailsRoute: Il2Cpp.Class;
    private static _customServerClient: Il2Cpp.Class;

    private static _inHook = false;
    private static _injectedSectionHandles = new Set<string>();
    private static _routeInjectedSectionHandles = new Map<string, Set<string>>();
    private static _metadataHookedRoutes = new Map<string, () => void>();

    private static ensureClasses(): boolean {
        if (this._classesReady) return true;
        try {
            this._routeSection = AssemblyHelper.AssemblyCSharp.class("Sonolus.Routing.RouteSection");
            this._levelDetailsRoute = AssemblyHelper.AssemblyCSharp.class("Sonolus.Routes.Server.Details.LevelDetailsRoute");
            this._playlistDetailsRoute = AssemblyHelper.AssemblyCSharp.class("Sonolus.Routes.Server.Details.PlaylistDetailsRoute");
            this._backgroundDetailsRoute = AssemblyHelper.AssemblyCSharp.class("Sonolus.Routes.Server.Details.BackgroundDetailsRoute");
            this._customServerClient = AssemblyHelper.AssemblyCSharp.class("Sonolus.Clients.Servers.CustomServer.CustomServerClient");
            this._classesReady = true;
            return true;
        } catch (error) {
            Logger.warn(`[VideoBackgroundDetails::ensureClasses] Failed to resolve classes: ${error}`);
            return false;
        }
    }

    static init(): void {
        if (this._initialized) return;
        this._initialized = true;

        if (!this.ensureClasses()) return;

        try {
            const Layout = AssemblyHelper.AssemblyCSharp.class("Sonolus.Routing.Layout");

            // @ts-ignore
            // void Layout.UpdateSections(CancellationToken token, RouteSection[] sections);
            Layout.method<void>("UpdateSections", 2).implementation = this.updateSectionsHook;

            Logger.debug("[VideoBackgroundDetails::init] Details section hooks ready");
        } catch (error) {
            Logger.error(`[VideoBackgroundDetails::init] Failed to hook Layout.UpdateSections: ${error}`);
        }
    }

    private static updateSectionsHook(this: Il2Cpp.Object, token: Il2Cpp.ValueType, sections: Il2Cpp.Array<RouteSection>): void {
        if (VideoBackgroundDetails._inHook) {
            this.method<void>("UpdateSections", 2).invoke(token, sections);
            return;
        }

        let modified = sections;
        try {
            const routeRef = this.field<Il2Cpp.Object>("_route").value;
            if (!routeRef.isNull()) {
                const route = routeRef.method<Il2Cpp.Object>("get_Value", 0).invoke();
                if (!route.isNull() && VideoBackgroundDetails.resolveDetailsKind(route) !== null) {
                    const router = route.method<Il2Cpp.Object>("get_Router", 0).invoke();
                    const updated = VideoBackgroundDetails.transformDetailsSections(route, sections, router, VideoBackgroundDetails._routeSection);
                    if (updated) {
                        modified = updated;
                    }
                }
            }
        } catch {
            // Layout._route may be unset during teardown
        }

        VideoBackgroundDetails._inHook = true;
        try {
            this.method<void>("UpdateSections", 2).invoke(token, modified);
        } finally {
            VideoBackgroundDetails._inHook = false;
        }
    }

    static transformDetailsSections(
        route: Il2Cpp.Object,
        sections: Il2Cpp.Array<RouteSection>,
        router: Il2Cpp.Object,
        routeSectionClass: Il2Cpp.Class
    ): Il2Cpp.Array<RouteSection> | null {
        if (this._inHook || !this.ensureClasses()) return null;

        const kind = this.resolveDetailsKind(route);
        if (!kind) return null;
        if (this.hasInjectedSection(sections)) return null;

        this._inHook = true;
        try {
            const extracted = this.extractDetailsItem(route, kind);
            if (!extracted) return null;

            Logger.debug(
                `[VideoBackgroundDetails] Attached video background section to ${kind} "${extracted.name}" (server="${extracted.metadata.server ?? "-"}")`
            );
            VideoBackgroundData.syncItemMetadata(kind, extracted.name, extracted.metadata);
            this.watchRouteItemMetadata(route, kind, extracted.name);

            const getLatestMetadata = (): VideoItemMetadata => {
                const latest = this.extractDetailsItem(route, kind);
                return latest?.metadata ?? extracted.metadata;
            };

            const videoSection = buildItemVideoBgSection(kind, extracted.name, getLatestMetadata, router, route);
            this.trackInjectedSection(route, videoSection);
            const insertAt = sections.length > 0 ? 1 : 0;
            const newSectionsArray = Il2Cpp.array<RouteSection>(routeSectionClass, sections.length + 1);

            for (let i = 0; i < insertAt; i++) {
                newSectionsArray.set(i, sections.get(i));
            }
            newSectionsArray.set(insertAt, videoSection);
            for (let i = insertAt; i < sections.length; i++) {
                newSectionsArray.set(i + 1, sections.get(i));
            }

            return newSectionsArray;
        } catch (error) {
            Logger.warn(`[VideoBackgroundDetails] Failed to attach video background section to ${kind} details route: ${error}`);
            return null;
        } finally {
            this._inHook = false;
        }
    }

    private static hasInjectedSection(sections: Il2Cpp.Array<RouteSection>): boolean {
        if (this._injectedSectionHandles.size === 0) return false;
        for (let i = 0; i < sections.length; i++) {
            const item = sections.get(i);
            if (item && !item.isNull() && this._injectedSectionHandles.has(item.handle.toString())) {
                return true;
            }
        }
        return false;
    }

    private static clearRouteInjectedSections(routeKey: string, deleteRouteEntry: boolean, expectedHandles?: Set<string>): void {
        const handles = this._routeInjectedSectionHandles.get(routeKey);
        if (handles && (!expectedHandles || handles === expectedHandles)) {
            for (const h of handles) {
                this._injectedSectionHandles.delete(h);
            }
            handles.clear();
            if (deleteRouteEntry) {
                this._routeInjectedSectionHandles.delete(routeKey);
            }
        }
    }

    private static trackInjectedSection(route: Il2Cpp.Object, section: RouteSection): void {
        const routeKey = route.handle.toString();
        const sectionKey = section.handle.toString();

        let routeHandles = this._routeInjectedSectionHandles.get(routeKey);
        if (routeHandles) {
            // Re-injecting on the same route (e.g. UpdateSections rebuild): drop superseded handles immediately
            for (const oldHandle of routeHandles) {
                this._injectedSectionHandles.delete(oldHandle);
            }
            routeHandles.clear();
        } else {
            if (this._routeInjectedSectionHandles.size >= 64) {
                const oldestRouteKey = this._routeInjectedSectionHandles.keys().next().value;
                if (oldestRouteKey !== undefined) {
                    this.clearRouteInjectedSections(oldestRouteKey, true);
                }
            }
            routeHandles = new Set<string>();
            this._routeInjectedSectionHandles.set(routeKey, routeHandles);

            const capturedHandles = routeHandles;
            try {
                const onUnmount = Il2Cpp.delegate(System.Action, () => {
                    VideoBackgroundDetails.clearRouteInjectedSections(routeKey, true, capturedHandles);
                });
                route.method<void>("OnUnmount", 1).overload("System.Action").invoke(onUnmount);
            } catch {
                // Bounded by 64-route cap above
            }
        }

        if (this._injectedSectionHandles.size >= 64) {
            const oldest = this._injectedSectionHandles.values().next().value;
            if (oldest !== undefined) this._injectedSectionHandles.delete(oldest);
        }
        routeHandles.add(sectionKey);
        this._injectedSectionHandles.add(sectionKey);
    }

    /** Re-syncs metadata (such as playlist child levels or cover hash) once async LoadDetails() populates CurrentItem */
    private static watchRouteItemMetadata(route: Il2Cpp.Object, kind: VideoBgItemKind, itemName: string): void {
        const routeKey = route.handle.toString();
        if (this._metadataHookedRoutes.has(routeKey)) return;

        let unhookRef: Il2Cpp.GCHandle | null = null;
        const releaseUnhook = (): void => {
            if (!unhookRef) return;
            const handle = unhookRef;
            unhookRef = null;
            try {
                const target = handle.target;
                if (target && !target.isNull()) {
                    target.method<void>("Invoke", 0).invoke();
                }
            } catch {
                // ignore
            } finally {
                handle.free();
            }
        };

        try {
            const currentItemDep = route.method<Il2Cpp.Object>("get_CurrentItem", 0).invoke();
            if (currentItemDep.isNull()) return;

            if (this._metadataHookedRoutes.size >= 64) {
                const oldestKey = this._metadataHookedRoutes.keys().next().value;
                if (oldestKey !== undefined) {
                    const oldestRelease = this._metadataHookedRoutes.get(oldestKey);
                    this._metadataHookedRoutes.delete(oldestKey);
                    oldestRelease?.();
                }
            }
            this._metadataHookedRoutes.set(routeKey, releaseUnhook);

            const onChange = Il2Cpp.delegate(System.Action, () => {
                const latest = VideoBackgroundDetails.extractDetailsItem(route, kind);
                if (latest) {
                    VideoBackgroundData.syncItemMetadata(kind, latest.name || itemName, latest.metadata);
                }
            });
            const unhook = currentItemDep.method<Il2Cpp.Object>("Hook", 1).overload("System.Action").invoke(onChange);
            if (!unhook.isNull()) {
                unhookRef = unhook.ref(false);
            }

            const onUnmount = Il2Cpp.delegate(System.Action, () => {
                if (VideoBackgroundDetails._metadataHookedRoutes.get(routeKey) === releaseUnhook) {
                    VideoBackgroundDetails._metadataHookedRoutes.delete(routeKey);
                }
                releaseUnhook();
            });
            route.method<void>("OnUnmount", 1).overload("System.Action").invoke(onUnmount);
        } catch {
            if (this._metadataHookedRoutes.get(routeKey) === releaseUnhook) {
                this._metadataHookedRoutes.delete(routeKey);
            }
            releaseUnhook();
        }
    }

    private static resolveDetailsKind(route: Il2Cpp.Object): VideoBgItemKind | null {
        if (!this._classesReady) return null;
        if (route.class.equals(this._levelDetailsRoute)) return "level";
        if (route.class.equals(this._playlistDetailsRoute)) return "playlist";
        if (route.class.equals(this._backgroundDetailsRoute)) return "background";
        return null;
    }

    private static extractDetailsItem(route: Il2Cpp.Object, kind: VideoBgItemKind): ExtractedDetailsItem | null {
        let item: Il2Cpp.Object | null = null;
        let name: string | null = null;

        try {
            const currentItemDep = route.method<Il2Cpp.Object>("get_CurrentItem", 0).invoke();
            if (!currentItemDep.isNull()) {
                const candidate = currentItemDep.method<Il2Cpp.Object>("get_Value", 0).invoke();
                if (!candidate.isNull()) {
                    item = candidate;
                    const n = candidate.method<Il2Cpp.String>("get_Name", 0).invoke().content;
                    if (n) name = n;
                }
            }
        } catch {
            // fallback to _name below
        }

        if (!name) {
            try {
                const rawName = route.field<Il2Cpp.String>("_name").value;
                if (!rawName.isNull() && rawName.content) name = rawName.content;
            } catch {
                // ignore
            }
        }

        if (!name) return null;

        const metadata: VideoItemMetadata = {};

        // Server address: prefer CustomServerClient.Address -> item.Source -> client.Title
        metadata.server = this.extractServerAddress(route, item);

        if (item) {
            try {
                const title = item.method<Il2Cpp.String>("get_Title", 0).invoke().content;
                if (title) metadata.title = title;
            } catch {
                // ignore
            }

            try {
                const sub = item.method<Il2Cpp.String>("get_Subtitle", 0).invoke().content;
                if (sub && sub.trim().length > 0) {
                    metadata.subtitle = sub.trim();
                } else {
                    const author = item.method<Il2Cpp.String>("get_Author", 0).invoke().content;
                    if (author && author.trim().length > 0) {
                        metadata.subtitle = author.trim();
                    }
                }
            } catch {
                // ignore
            }

            let playlistLevelsArr: Il2Cpp.Array<Il2Cpp.Object> | null = null;
            if (kind === "playlist") {
                try {
                    const arr = item.method<Il2Cpp.Array<Il2Cpp.Object>>("get_Levels", 0).invoke();
                    if (!arr.isNull() && arr.length > 0) {
                        playlistLevelsArr = arr;
                        const levelNames: string[] = [];
                        for (let i = 0; i < arr.length; i++) {
                            const lv = arr.get(i);
                            if (lv && !lv.isNull()) {
                                const lvName = lv.method<Il2Cpp.String>("get_Name", 0).invoke().content;
                                if (lvName) levelNames.push(lvName);
                            }
                        }
                        if (levelNames.length > 0) {
                            metadata.levels = levelNames;
                        }
                    }
                } catch {
                    // ignore
                }
            }

            const thumb = this.extractThumbnailSrl(item, kind, metadata.server, playlistLevelsArr);
            if (thumb.hash) metadata.thumbnailHash = thumb.hash;
            if (thumb.url) metadata.thumbnailUrl = thumb.url;
        }

        return { name, metadata };
    }

    private static readSrl(srl: Il2Cpp.Object | null, serverBase?: string): { hash?: string; url?: string } {
        if (!srl || srl.isNull()) return {};
        let hash: string | undefined;
        let url: string | undefined;
        try {
            const h = srl.method<Il2Cpp.String>("get_Hash", 0).invoke().content;
            if (h && h.trim().length > 0) hash = h.trim();
        } catch {
            // ignore
        }
        try {
            const u = srl.method<Il2Cpp.String>("get_Url", 0).invoke().content;
            if (u && u.trim().length > 0) {
                const trimmed = u.trim();
                if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
                    url = trimmed;
                } else if (trimmed.startsWith("/") && serverBase && /^https?:\/\//i.test(serverBase)) {
                    url = serverBase.replace(/\/+$/, "") + trimmed;
                } else {
                    url = trimmed;
                }
            }
        } catch {
            // ignore
        }
        return { hash, url };
    }

    private static extractThumbnailSrl(
        item: Il2Cpp.Object,
        kind: VideoBgItemKind,
        serverBase?: string,
        playlistLevelsArr?: Il2Cpp.Array<Il2Cpp.Object> | null
    ): { hash?: string; url?: string } {
        try {
            const primary = item.method<Il2Cpp.Object>("get_Thumbnail", 0).invoke();
            const parsed = this.readSrl(primary, serverBase);
            if (parsed.hash || parsed.url) return parsed;
        } catch {
            // ignore
        }

        // Playlists on custom servers (e.g. sonolus.sekai.best) often omit PlaylistItem.Thumbnail
        // and display the first child level's thumbnail/cover image instead.
        if (kind === "playlist" && playlistLevelsArr && playlistLevelsArr.length > 0) {
            try {
                const first = playlistLevelsArr.get(0);
                if (first && !first.isNull()) {
                    const thumb = first.method<Il2Cpp.Object>("get_Thumbnail", 0).invoke();
                    const parsed = this.readSrl(thumb, serverBase);
                    if (parsed.hash || parsed.url) return parsed;
                }
            } catch {
                // ignore
            }
        }

        return {};
    }

    private static extractServerAddress(route: Il2Cpp.Object, item: Il2Cpp.Object | null): string | undefined {
        let client: Il2Cpp.Object | null = null;
        try {
            const c = route.field<Il2Cpp.Object>("_client").value;
            if (!c.isNull()) client = c;
        } catch {
            // ignore
        }

        // 1. CustomServerClient.Address (exact server URL when browsing a custom server)
        if (client && client.class.equals(this._customServerClient)) {
            try {
                const address = client.method<Il2Cpp.String>("get_Address", 0).invoke().content;
                if (address && address.trim().length > 0) return address.trim();
            } catch {
                // ignore
            }
        }

        // 2. Item.Source (preserves original server URL even when viewed inside a local Collection)
        if (item) {
            try {
                const source = item.method<Il2Cpp.String>("get_Source", 0).invoke().content;
                if (source && source.trim().length > 0) return source.trim();
            } catch {
                // ignore
            }
        }

        // 3. Fallback to ServerClient.Title (e.g., Collection name)
        if (client) {
            try {
                const title = client.method<Il2Cpp.String>("get_Title", 0).invoke().content;
                if (title && title.trim().length > 0) return title.trim();
            } catch {
                // ignore
            }
        }

        return undefined;
    }
}
