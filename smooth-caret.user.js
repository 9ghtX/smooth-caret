// ==UserScript==
// @name         Smooth Caret Hybrid Lite Editor
// @namespace    https://github.com/9ghtX/smooth-caret
// @version      3.5.6
// @description  Adds a smooth decorative caret overlay for standard text fields and rich text editors without interfering with native input behavior.
// @author       9ghtX
// @license      MIT
//
// @match        *://*/*
// @exclude      *://*.stripe.com/*
// @exclude      *://stripe.com/*
// @exclude      *://*.stripe.network/*
// @exclude      *://m.stripe.network/*
// @exclude      *://js.stripe.com/*
// @exclude      *://q.stripe.com/*
// @icon         https://raw.githubusercontent.com/9ghtX/smooth-caret/main/assets/icon-64.png
//
// @homepageURL  https://github.com/9ghtX/smooth-caret
// @supportURL   https://github.com/9ghtX/smooth-caret/issues
//
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @downloadURL https://update.greasyfork.org/scripts/572862/Smooth%20Caret%20Hybrid%20Lite%20Editor.user.js
// @updateURL https://update.greasyfork.org/scripts/572862/Smooth%20Caret%20Hybrid%20Lite%20Editor.meta.js
// ==/UserScript==

(() => {
    'use strict';

    function shouldAbortFrame() {
        try {
            const host = String(location.hostname || '').toLowerCase();
            if (/(^|\.)stripe\.(com|network)$/.test(host)) return true;
            if (/(^|\.)checkout\.stripe\.com$/.test(host)) return true;

            if (window.top !== window) {
                try {
                    void window.top.location.href;
                } catch {
                    return true;
                }
            }
        } catch {
            return true;
        }
        return false;
    }

    if (shouldAbortFrame()) return;

    const STORAGE_KEY = 'smoothCaretConfigV353fix1';

    const DEFAULT_CONFIG = {
        enabled: true,

        style: 'line',              // line | block | underline
        colorMode: 'text',          // text | custom
        color: '#ffffff',

        caretAnimationMode: 'pulse', // none | blink | pulse
        blinkPeriodMs: 900,          // для blink, 0 = no blink
        pulsePeriodMs: 1200,         // для pulse, 0 = no pulse
        pulseMinOpacity: 0.35,
        pulseMaxOpacity: 1.0,
        moveAnimationMs: 60,         // 0 = no move animation
        blinkPauseOnMove: true,
        blinkIdleDelayMs: 350,
        blinkInfinity: true,
        blinkCount: 10,

        plainMeasurementMode: 'mirror', // mirror | canvas
        plainProxyMode: 'auto',      // auto | off

        lineWidthPx: 1,
        underlineHeightPx: 2,
        blockWidthEm: 0.62,
        heightScale: 1.0,

        offsetX: 0,
        offsetY: 0,
        offsetXEm: 0,
        offsetYEm: 0,
        // optical gap so block caret is not flush against the previous glyph
        blockPadEm: 0.08,
        blockWidthByGlyph: false,
        lineAlignEm: 0.08,

        enablePlainInputs: true,
        enableEditors: true,

        // hide-native | ghost-native
        nativeCaretMode: 'ghost-native',
        nativeCaretGhostAlpha: 0.08,

        // editor safety / performance
        editorSafeMode: true,
        editorUseMarkerFallback: false,
        editorReuseLastGoodGeometry: true,
        editorReuseLastGoodGeometryMs: 90,
        editorMinUpdateIntervalMs: 32,
        editorRecoveryRetryMs: 40,

        blacklist: [
            'docs.google.com',
            'mail.google.com',
            'stripe.com',
            'm.stripe.network',
            'js.stripe.com',
            'checkout.stripe.com',
            'q.stripe.com'
        ],

        disableOnCurrentDomain: false,

        siteProfiles: {}
    };

    const REAL_CARET_ID = 'tm-smooth-caret-real';
    const CONFIG_ROOT_ID = 'tm-smooth-caret-config-root';
    const PREVIEW_ATTR = 'data-tm-smooth-caret-preview';
    const DYNAMIC_STYLE_ID = 'tm-smooth-caret-dynamic-style';
    const DRAW_EPSILON_PX = 0.5;

    const STATE = {
        activeEl: null,
        activeMode: null, // plain | editor | null
        realCaretEl: null,
        styleEl: null,
        scheduled: false,
        composing: false,
        mouseSelecting: false,
        configModalEl: null,
        configOpen: false,
        lastEditorSelectionSig: '',
        lastPlainSelectionSig: '',
        lastEditorUpdateTs: 0,
        lastDrawnX: null,
        lastDrawnY: null,
        lastDrawnH: null,
        editorRetryTimer: null,
        lastEditorGeometry: null,
        lastEditorGeometryTs: 0,
        plainMirrorEl: null,
        lastVisualSig: '',
        caretMoving: false,
        idleBlinkTimer: null
    };

    const NODE_IDS = new WeakMap();
    let NEXT_NODE_ID = 1;

    const measureCanvas = document.createElement('canvas');
    const measureCtx = measureCanvas.getContext('2d');

    function getStableNodeId(node) {
        if (!node) return 'null';
        if (!NODE_IDS.has(node)) NODE_IDS.set(node, NEXT_NODE_ID++);
        return NODE_IDS.get(node);
    }

    function loadConfig() {
        const saved = GM_getValue(STORAGE_KEY, null);
        if (!saved || typeof saved !== 'object') return { ...DEFAULT_CONFIG };
        return { ...DEFAULT_CONFIG, ...saved };
    }

    let CONFIG = loadConfig();

    function saveConfig() {
        GM_setValue(STORAGE_KEY, CONFIG);
    }

    function getSiteProfileKey(hostname) {
        const host = String(hostname || location.hostname || '').toLowerCase();
        const profiles = CONFIG.siteProfiles && typeof CONFIG.siteProfiles === 'object'
            ? CONFIG.siteProfiles
            : {};
        if (profiles[host]) return host;
        for (const rule of Object.keys(profiles)) {
            if (hostnameMatchesRule(host, rule)) return rule;
        }
        return null;
    }

    function getEffectiveConfig() {
        const key = getSiteProfileKey(location.hostname);
        if (!key) return CONFIG;
        const over = CONFIG.siteProfiles[key];
        if (!over || typeof over !== 'object') return CONFIG;
        return {
            ...CONFIG,
            ...over,
            siteProfiles: CONFIG.siteProfiles || {},
            blacklist: Array.isArray(CONFIG.blacklist) ? CONFIG.blacklist : []
        };
    }

    function pickSiteProfile(cfg) {
        const skip = new Set(['siteProfiles', 'blacklist', 'disableOnCurrentDomain']);
        const out = {};
        for (const [k, v] of Object.entries(cfg || {})) {
            if (skip.has(k)) continue;
            if (k in DEFAULT_CONFIG) out[k] = v;
        }
        return out;
    }

    function getEditorMinUpdateIntervalMs() {
        return Math.max(0, Number(CONFIG.editorMinUpdateIntervalMs) || 0);
    }

    function getEditorRecoveryRetryMs() {
        return Math.max(0, Number(CONFIG.editorRecoveryRetryMs) || 0);
    }

    function hostnameMatchesRule(hostname, rule) {
        const normalized = String(rule || '').trim().toLowerCase();
        if (!normalized) return false;
        return hostname === normalized || hostname.endsWith('.' + normalized);
    }

    function isBlacklistedHost() {
        const host = location.hostname.toLowerCase();
        if (CONFIG.disableOnCurrentDomain) return true;
        for (const rule of CONFIG.blacklist) {
            if (hostnameMatchesRule(host, rule)) return true;
        }
        return false;
    }

    function cleanupOwnDom() {
        document.querySelectorAll(`#${CONFIG_ROOT_ID}`).forEach(el => el.remove());
        document.querySelectorAll(`[${PREVIEW_ATTR}]`).forEach(el => el.remove());
        const duplicates = document.querySelectorAll(`#${REAL_CARET_ID}`);
        duplicates.forEach((el, index) => {
            if (index > 0) el.remove();
        });
    }

    function injectCss(css, id) {
        try {
            if (id) {
                const existing = document.getElementById(id);
                if (existing) {
                    try {
                        existing.textContent = css;
                    } catch {}
                    return existing;
                }
            }

            if (typeof GM_addStyle === 'function') {
                try {
                    const el = GM_addStyle(css);
                    if (el && id) el.id = id;
                    return el || null;
                } catch {}
            }

            const style = document.createElement('style');
            if (id) style.id = id;
            style.textContent = css;
            (document.head || document.documentElement).appendChild(style);
            return style;
        } catch {
            return null;
        }
    }

    function injectBaseStyles() {
        if (STATE.styleEl) return;

        STATE.styleEl = injectCss(`
            .tm-smooth-caret-target {}

            .tm-smooth-caret-real {
                position: fixed;
                left: 0;
                top: 0;
                opacity: 0;
                pointer-events: none;
                z-index: 2147483647;
                border-radius: 1px;
                will-change: transform, width, height, opacity;
            }

            .tm-smooth-caret-real.tm-visible {
                opacity: 1;
            }

            .tm-smooth-caret-modal-backdrop {
                position: fixed;
                inset: 0;
                background: rgba(0, 0, 0, 0.45);
                z-index: 2147483646;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 24px;
            }

            .tm-smooth-caret-modal {
                width: min(820px, 100%);
                max-height: min(90vh, 920px);
                overflow: auto;
                background: #1f1f1f;
                color: #f2f2f2;
                border: 1px solid #444;
                border-radius: 14px;
                box-shadow: 0 20px 60px rgba(0,0,0,0.45);
                padding: 18px;
                font: 14px/1.4 system-ui, sans-serif;
            }

            .tm-smooth-caret-modal h2 {
                margin: 0 0 14px 0;
                font-size: 18px;
            }

            .tm-smooth-caret-grid {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 14px;
            }

            .tm-smooth-caret-panel {
                border: 1px solid #3d3d3d;
                border-radius: 10px;
                padding: 12px;
                background: #262626;
            }

            .tm-smooth-caret-panel h3 {
                margin: 0 0 10px 0;
                font-size: 14px;
            }

            .tm-smooth-caret-row {
                display: grid;
                grid-template-columns: 260px 1fr;
                gap: 10px;
                align-items: center;
                margin-bottom: 10px;
            }

            .tm-smooth-caret-row input[type="number"],
            .tm-smooth-caret-row input[type="text"],
            .tm-smooth-caret-row input[type="color"],
            .tm-smooth-caret-row select,
            .tm-smooth-caret-row textarea {
                width: 100%;
                box-sizing: border-box;
                background: #181818;
                color: #f2f2f2;
                border: 1px solid #555;
                border-radius: 8px;
                padding: 8px 10px;
            }

            .tm-smooth-caret-row textarea {
                min-height: 110px;
                resize: vertical;
                font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
            }

            .tm-smooth-caret-actions {
                display: flex;
                gap: 10px;
                justify-content: flex-end;
                margin-top: 14px;
            }

            .tm-smooth-caret-actions button,
            .tm-smooth-caret-inline-btn {
                border: 1px solid #666;
                background: #2d2d2d;
                color: #f2f2f2;
                border-radius: 8px;
                padding: 8px 12px;
                cursor: pointer;
            }

            .tm-smooth-caret-inline-btn {
                padding: 6px 10px;
            }

            .tm-smooth-caret-preview-wrap {
                border: 1px solid #555;
                background: #101010;
                border-radius: 8px;
                padding: 16px;
                height: 90px;
                position: relative;
                overflow: hidden;
            }

            .tm-smooth-caret-preview-line {
                position: absolute;
                left: 16px;
                top: 50%;
                transform: translateY(-50%);
                font: 20px/1.2 system-ui, sans-serif;
                color: #f2f2f2;
                white-space: nowrap;
            }

            .tm-smooth-caret-preview-caret,
            .tm-smooth-caret-preview-native {
                position: absolute;
                pointer-events: none;
                border-radius: 1px;
            }

            .tm-smooth-caret-hint {
                color: #bcbcbc;
                font-size: 12px;
                margin-top: 6px;
            }

            @media (max-width: 760px) {
                .tm-smooth-caret-grid {
                    grid-template-columns: 1fr;
                }

                .tm-smooth-caret-row {
                    grid-template-columns: 1fr;
                }
            }
        `);
    }

    function ensureBlinkKeyframes() {
        injectCss(`
            @keyframes tmBlink {
                0%, 49% { opacity: 1; }
                50%, 99% { opacity: 0; }
                100% { opacity: 1; }
            }

            @keyframes tmPulse {
                0% { opacity: var(--tm-pulse-max-opacity, 1); }
                50% { opacity: var(--tm-pulse-min-opacity, 0.35); }
                100% { opacity: var(--tm-pulse-max-opacity, 1); }
            }
        `, 'tm-smooth-caret-blink-style');
    }

    function updateDynamicCaretStyle() {
        let caretColorCss = 'transparent';
        const cfg = getEffectiveConfig();
        if (cfg.nativeCaretMode === 'ghost-native') {
            const alpha = Math.max(0, Math.min(1, Number(cfg.nativeCaretGhostAlpha) || 0));
            caretColorCss = `rgba(255,255,255,${alpha})`;
        }

        injectCss(`
            .tm-smooth-caret-target {
                caret-color: ${caretColorCss} !important;
            }
        `, DYNAMIC_STYLE_ID);
    }

    function ensureRealCaret() {
        let el = document.getElementById(REAL_CARET_ID);
        if (el && document.body.contains(el)) {
            STATE.realCaretEl = el;
            return el;
        }

        el = document.createElement('div');
        el.id = REAL_CARET_ID;
        el.className = 'tm-smooth-caret-real';
        document.body.appendChild(el);
        STATE.realCaretEl = el;
        return el;
    }

    function hideOverlayCaret() {
        if (STATE.idleBlinkTimer) {
            clearTimeout(STATE.idleBlinkTimer);
            STATE.idleBlinkTimer = null;
        }
        STATE.caretMoving = false;
        if (STATE.realCaretEl) {
            STATE.realCaretEl.classList.remove('tm-visible');
            STATE.realCaretEl.style.opacity = '0';
            STATE.realCaretEl.style.animation = 'none';
        }
        STATE.lastDrawnX = null;
        STATE.lastDrawnY = null;
        STATE.lastDrawnH = null;
        STATE.lastVisualSig = '';
    }

    function releaseActiveTarget() {
        if (STATE.activeEl) STATE.activeEl.classList.remove('tm-smooth-caret-target');
    }

    function clearEditorGeometryCache() {
        STATE.lastEditorGeometry = null;
        STATE.lastEditorGeometryTs = 0;
    }

    function cacheEditorGeometry(geometry) {
        STATE.lastEditorGeometry = geometry ? {
            x: geometry.x,
            y: geometry.y,
            lineHeight: geometry.lineHeight
        } : null;
        STATE.lastEditorGeometryTs = geometry ? performance.now() : 0;
    }

    function getReusableEditorGeometry() {
        if (!CONFIG.editorReuseLastGoodGeometry || !STATE.lastEditorGeometry) return null;

        const maxAge = Math.max(0, Number(CONFIG.editorReuseLastGoodGeometryMs) || 0);
        if (maxAge <= 0) return null;
        if ((performance.now() - STATE.lastEditorGeometryTs) > maxAge) return null;

        return {
            x: STATE.lastEditorGeometry.x,
            y: STATE.lastEditorGeometry.y,
            lineHeight: STATE.lastEditorGeometry.lineHeight
        };
    }

    function getColorForElement(el) {
        const cfg = getEffectiveConfig();
        if (cfg.colorMode === 'custom') return cfg.color;
        const cs = getComputedStyle(el);
        return cs.color || '#ffffff';
    }

    function getLineHeight(el) {
        const cs = getComputedStyle(el);
        const parsed = parseFloat(cs.lineHeight);
        if (Number.isFinite(parsed)) return parsed;

        const fontSize = parseFloat(cs.fontSize);
        if (Number.isFinite(fontSize)) return fontSize * 1.2;

        return 16;
    }

    function getFontString(cs) {
        return [
            cs.fontStyle || 'normal',
            cs.fontVariant || 'normal',
            cs.fontWeight || '400',
            cs.fontSize || '16px',
            cs.fontFamily || 'sans-serif'
        ].join(' ');
    }

    function measureTextWidth(text, cs) {
        measureCtx.font = getFontString(cs);
        let width = measureCtx.measureText(text).width;

        const letterSpacing = parseFloat(cs.letterSpacing);
        if (Number.isFinite(letterSpacing) && text.length > 1) {
            width += letterSpacing * (text.length - 1);
        }

        return width;
    }

    function isSurfaceEmpty(el, mode) {
        if (!el) return false;

        if (mode === 'plain') {
            try {
                return !(getPlainControlState(el).value || '').length;
            } catch {
                return false;
            }
        }

        try {
            const state = getEditorSelectionState(el);
            if (state.ok && state.range) {
                const container = state.range.startContainer;
                const raw = container.nodeType === Node.TEXT_NODE
                    ? (container.textContent || '')
                    : (container.textContent || '');
                if (!String(raw).replace(/[\u200b\u200c\u200d\ufeff\s]/g, '')) return true;
            }
        } catch {}

        return false;
    }

    function measureEmptyCaretLineHeight(el) {
        const cs = getComputedStyle(el);
        const fontSize = parseFloat(cs.fontSize);
        const fs = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 16;
        return fs * 1.2;
    }

    function findEmptyPlaceholderRect(root) {
        if (!(root instanceof HTMLElement)) return null;

        const nodes = root.querySelectorAll('[data-placeholder], [aria-placeholder], .placeholder, [class*="placeholder" i], [class*="Placeholder"]');
        for (const node of nodes) {
            if (!(node instanceof HTMLElement)) continue;
            const cs = getComputedStyle(node);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
            const rect = node.getBoundingClientRect();
            if (rect.width < 2 || rect.height < 8) continue;
            return rect;
        }

        return null;
    }

    function emptyCaretGeometry(el, fallback) {
        const cs = getComputedStyle(el);
        const fontSize = parseFloat(cs.fontSize);
        const fs = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 16;
        const lineHeight = measureEmptyCaretLineHeight(el);
        const rect = el.getBoundingClientRect();
        const borderTop = parseFloat(cs.borderTopWidth) || 0;
        const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
        const paddingTop = parseFloat(cs.paddingTop) || 0;
        const paddingLeft = parseFloat(cs.paddingLeft) || 0;
        const borderBottom = parseFloat(cs.borderBottomWidth) || 0;
        const paddingBottom = parseFloat(cs.paddingBottom) || 0;

        const placeholder = findEmptyPlaceholderRect(el) || findEmptyPlaceholderRect(el.parentElement);
        if (placeholder) {
            return {
                x: placeholder.left,
                y: placeholder.top,
                lineHeight: (placeholder.height >= fs * 0.9 && placeholder.height <= fs * 1.7)
                    ? placeholder.height
                    : lineHeight
            };
        }

        const contentLeft = rect.left + borderLeft + paddingLeft;
        const contentTop = rect.top + borderTop + paddingTop;
        const innerHeight = Math.max(0, rect.height - borderTop - borderBottom - paddingTop - paddingBottom);
        const band = Math.min(innerHeight, Math.max(lineHeight * 1.35, fs * 2));
        const y = contentTop + Math.max(0, (band - lineHeight) / 2);

        return {
            x: Number.isFinite(fallback?.x) ? fallback.x : contentLeft,
            y,
            lineHeight
        };
    }

    function probeEditorFirstGlyph(editorRoot) {
        if (!(editorRoot instanceof HTMLElement)) return null;

        const probe = document.createElement('span');
        probe.textContent = 'А';
        probe.setAttribute('data-tm-temp-probe', '1');
        probe.style.font = 'inherit';
        probe.style.lineHeight = 'inherit';
        probe.style.padding = '0';
        probe.style.margin = '0';
        probe.style.border = '0';
        probe.style.display = 'inline';

        let originalRange = null;
        try {
            const sel = window.getSelection();
            if (sel && sel.rangeCount) originalRange = sel.getRangeAt(0).cloneRange();

            const insertRange = originalRange ? originalRange.cloneRange() : document.createRange();
            insertRange.collapse(true);
            insertRange.insertNode(probe);

            const measure = document.createRange();
            measure.selectNodeContents(probe);
            const rect = measure.getBoundingClientRect();
            if (!rect || (!rect.width && !rect.height)) return null;

            const fs = getFontSizePx(editorRoot);
            const height = (rect.height >= fs * 0.85 && rect.height <= fs * 1.8)
                ? rect.height
                : fs * 1.2;

            return {
                x: rect.left,
                y: rect.top,
                lineHeight: height
            };
        } catch {
            return null;
        } finally {
            if (probe.parentNode) probe.remove();
            if (originalRange) restoreOriginalSelection(originalRange);
        }
    }

    function resolveEmptyGeometry(el, mode, fallback) {
        if (mode === 'editor') {
            const probe = probeEditorFirstGlyph(el);
            if (probe) return probe;
        }

        if (mode === 'plain') {
            const metrics = getPlainSingleLineMetrics(el);
            const fs = getFontSizePx(el);
            const lineHeight = (metrics.lineHeight >= fs * 0.85 && metrics.lineHeight <= fs * 1.8)
                ? metrics.lineHeight
                : fs * 1.2;
            return {
                x: Number.isFinite(fallback?.x) ? fallback.x : metrics.rect.left + metrics.borderLeft + metrics.paddingLeft,
                y: metrics.y,
                lineHeight
            };
        }

        return emptyCaretGeometry(el, fallback);
    }

    function ensurePlainMirror() {
        if (STATE.plainMirrorEl && document.body.contains(STATE.plainMirrorEl)) return STATE.plainMirrorEl;

        const el = document.createElement('div');
        el.setAttribute('aria-hidden', 'true');
        el.style.position = 'fixed';
        el.style.left = '0';
        el.style.top = '0';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        el.style.visibility = 'hidden';
        el.style.whiteSpace = 'pre';
        el.style.overflow = 'hidden';
        el.style.zIndex = '-1';
        document.body.appendChild(el);
        STATE.plainMirrorEl = el;
        return el;
    }

    function copyPlainMirrorStyles(el, mirror, isTextarea) {
        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();

        const props = [
            'boxSizing', 'width', 'height',
            'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
            'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
            'borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle',
            'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'fontFamily',
            'lineHeight', 'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent',
            'textAlign', 'direction', 'tabSize', 'MozTabSize',
            'writingMode', 'textRendering'
        ];

        for (const prop of props) mirror.style[prop] = cs[prop];

        mirror.style.width = `${Math.max(0, rect.width)}px`;
        mirror.style.height = `${Math.max(0, rect.height)}px`;
        mirror.style.minHeight = `${Math.max(0, rect.height)}px`;
        mirror.style.maxHeight = 'none';
        mirror.style.background = 'transparent';
        mirror.style.borderColor = 'transparent';
        mirror.style.color = 'transparent';
        mirror.style.caretColor = 'transparent';
        mirror.style.overflow = 'hidden';

        if (isTextarea) {
            mirror.style.whiteSpace = 'pre-wrap';
            mirror.style.wordWrap = 'break-word';
            mirror.style.overflowWrap = 'break-word';
        } else {
            mirror.style.whiteSpace = 'pre';
            mirror.style.wordWrap = 'normal';
            mirror.style.overflowWrap = 'normal';
        }
    }

    function buildPlainMirrorContent(value, pos) {
        const before = value.slice(0, pos);
        const after = value.slice(pos);

        const beforeSpan = document.createElement('span');
        beforeSpan.textContent = before;

        const markerSpan = document.createElement('span');
        markerSpan.textContent = '​';
        markerSpan.style.display = 'inline-block';
        markerSpan.style.width = '0';
        markerSpan.style.overflow = 'hidden';
        markerSpan.style.padding = '0';
        markerSpan.style.margin = '0';
        markerSpan.style.border = '0';
        markerSpan.style.verticalAlign = 'top';

        const afterSpan = document.createElement('span');
        afterSpan.textContent = after || ' ';

        return { beforeSpan, markerSpan, afterSpan };
    }

    function resolvePlainProxyContext(el) {
        const ctx = {
            ownerEl: el,
            valueEl: el,
            selectionEl: el,
            measureEl: el,
            externalMirrorEl: null,
            proxyKind: 'self'
        };

        if (CONFIG.plainProxyMode === 'off') return ctx;

        const parent = el.parentElement;
        if (!parent) return ctx;

        if (el instanceof HTMLTextAreaElement) {
            const mirror = parent.querySelector('.mini-suggest__input-mirror');
            const proxyInput = parent.querySelector('input.mini-suggest__control, input[aria-hidden="true"], input[tabindex="-1"]');
            if (mirror || proxyInput) {
                ctx.externalMirrorEl = mirror instanceof HTMLElement ? mirror : null;
                ctx.measureEl = el;
                if (proxyInput instanceof HTMLInputElement) {
                    ctx.valueEl = proxyInput;
                    ctx.selectionEl = proxyInput;
                }
                ctx.proxyKind = 'textarea+mirror';
                return ctx;
            }
        }

        if (el instanceof HTMLInputElement) {
            const helper = parent.querySelector('.mail-operands_dynamic-input__helper--qzmTZ, .mail-operands_dynamic-input__helper');
            if (helper instanceof HTMLElement) {
                ctx.externalMirrorEl = helper;
                ctx.proxyKind = 'input+helper';
                return ctx;
            }
        }

        return ctx;
    }

    function getPlainSelectionNumbers(selectionEl) {
        if (!(selectionEl instanceof HTMLInputElement || selectionEl instanceof HTMLTextAreaElement)) {
            return { start: 0, end: 0 };
        }

        try {
            return {
                start: Number(selectionEl.selectionStart) || 0,
                end: Number(selectionEl.selectionEnd) || 0
            };
        } catch {
            return { start: 0, end: 0 };
        }
    }

    function getPlainControlState(el) {
        const ctx = resolvePlainProxyContext(el);
        const ownerValue = el.value ?? '';
        const proxyValue = ctx.valueEl && ctx.valueEl !== el && 'value' in ctx.valueEl
            ? (ctx.valueEl.value ?? '')
            : ownerValue;

        const selOwner = getPlainSelectionNumbers(el);
        const selProxy = getPlainSelectionNumbers(ctx.selectionEl);

        let value = ownerValue;
        let start = selOwner.start;
        let end = selOwner.end;

        if (proxyValue.length > ownerValue.length) {
            value = proxyValue;
            start = selProxy.start;
            end = selProxy.end;
        }

        start = Math.max(0, Math.min(start, value.length));
        end = Math.max(0, Math.min(end, value.length));

        return {
            ...ctx,
            value,
            start,
            end,
            scrollLeft: el.scrollLeft || 0,
            scrollTop: el.scrollTop || 0,
            rect: el.getBoundingClientRect()
        };
    }

    function getPlainSingleLineMetrics(el) {
        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const borderTop = parseFloat(cs.borderTopWidth) || 0;
        const borderBottom = parseFloat(cs.borderBottomWidth) || 0;
        const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
        const paddingTop = parseFloat(cs.paddingTop) || 0;
        const paddingLeft = parseFloat(cs.paddingLeft) || 0;
        const textIndent = parseFloat(cs.textIndent) || 0;
        let lineHeight = getLineHeight(el);
        if (!lineHeight || lineHeight < 8) lineHeight = 16;
        const innerHeight = Math.max(0, rect.height - borderTop - borderBottom);
        const centeredOffset = Math.max(0, (innerHeight - lineHeight) / 2);
        const y = rect.top + borderTop + Math.max(paddingTop, centeredOffset);
        return { cs, rect, borderLeft, paddingLeft, textIndent, lineHeight, y };
    }

    function getCaretGeometryForPlainViaMirror(el) {
        const state = getPlainControlState(el);
        const rect = state.rect;
        if (!rect.width || !rect.height) return null;

        const value = state.value;
        const pos = state.start ?? value.length;
        const mirror = ensurePlainMirror();
        const isTextarea = el instanceof HTMLTextAreaElement;

        copyPlainMirrorStyles(state.measureEl, mirror, isTextarea);
        mirror.textContent = '';

        const { beforeSpan, markerSpan, afterSpan } = buildPlainMirrorContent(value, pos);
        mirror.appendChild(beforeSpan);
        mirror.appendChild(markerSpan);
        mirror.appendChild(afterSpan);

        const mirrorRect = mirror.getBoundingClientRect();
        const markerRect = markerSpan.getBoundingClientRect();

        if (!markerRect || (!markerRect.width && !markerRect.height)) return null;

        if (!isTextarea) {
            const metrics = getPlainSingleLineMetrics(state.measureEl);
            return {
                x: rect.left + (markerRect.left - mirrorRect.left) - state.scrollLeft,
                y: metrics.y,
                lineHeight: metrics.lineHeight
            };
        }

        let lineHeight = markerRect.height || getLineHeight(state.measureEl);
        if (!lineHeight || lineHeight < 8) lineHeight = getLineHeight(state.measureEl);

        return {
            x: rect.left + (markerRect.left - mirrorRect.left) - state.scrollLeft,
            y: rect.top + (markerRect.top - mirrorRect.top) - state.scrollTop,
            lineHeight
        };
    }

    function isSupportedPlainInput(el) {
        if (!(el instanceof HTMLInputElement)) return false;
        if (el.disabled || el.readOnly) return false;
        const type = (el.type || 'text').toLowerCase();
        return ['text', 'search', 'email', 'url', 'tel'].includes(type);
    }

    function isSupportedTextArea(el) {
        return el instanceof HTMLTextAreaElement && !el.disabled && !el.readOnly;
    }

    function isEditableRoot(el) {
        if (!(el instanceof HTMLElement)) return false;
        if (el.closest(`#${CONFIG_ROOT_ID}`)) return false;
        const cfg = getEffectiveConfig();
        if (!cfg.enabled || isBlacklistedHost()) return false;

        if (cfg.enablePlainInputs) {
            if (isSupportedPlainInput(el) || isSupportedTextArea(el)) return true;
        }

        if (cfg.enableEditors) {
            const contenteditable = (el.getAttribute('contenteditable') || '').toLowerCase();
            if (contenteditable === 'true' || contenteditable === 'plaintext-only') return true;
            if (el.getAttribute('role') === 'textbox') return true;
            if (el.classList.contains('ProseMirror')) return true;
        }

        return false;
    }

    function findEditableRoot(startEl) {
        if (!(startEl instanceof HTMLElement)) return null;
        if (isEditableRoot(startEl)) return startEl;

        const root = startEl.closest(`
            textarea,
            input,
            [contenteditable="true"],
            [contenteditable="plaintext-only"],
            [role="textbox"],
            .ProseMirror
        `);

        if (root instanceof HTMLElement && isEditableRoot(root)) return root;
        return null;
    }

    function detectModeFromRoot(root) {
        if (!root) return null;
        if (root instanceof HTMLInputElement || root instanceof HTMLTextAreaElement) return 'plain';
        return 'editor';
    }

    function activateTarget(el, mode) {
        if (STATE.activeEl && STATE.activeEl !== el) STATE.activeEl.classList.remove('tm-smooth-caret-target');
        STATE.activeEl = el;
        STATE.activeMode = mode;
        if (STATE.activeEl && mode) STATE.activeEl.classList.add('tm-smooth-caret-target');
    }

    function clearEditorRetry() {
        if (STATE.editorRetryTimer) {
            clearTimeout(STATE.editorRetryTimer);
            STATE.editorRetryTimer = null;
        }
    }

    function deactivateTarget() {
        releaseActiveTarget();
        STATE.activeEl = null;
        STATE.activeMode = null;
        STATE.lastEditorSelectionSig = '';
        STATE.lastPlainSelectionSig = '';
        STATE.lastEditorUpdateTs = 0;
        STATE.lastDrawnX = null;
        STATE.lastDrawnY = null;
        STATE.lastDrawnH = null;
        STATE.lastVisualSig = '';
        clearEditorRetry();
        clearEditorGeometryCache();
        hideOverlayCaret();
    }

    function getPlainCollapsedSelection(el) {
        try {
            const state = getPlainControlState(el);
            return state.start === state.end;
        } catch {
            return false;
        }
    }

    function getPlainSelectionSignature(el) {
        try {
            const state = getPlainControlState(el);
            return `${state.start}|${state.end}|${state.value.length}|${state.scrollLeft}|${state.scrollTop}|${state.proxyKind}`;
        } catch {
            return '';
        }
    }

    function getEditorSelectionState(el) {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return { ok: false, collapsed: false, range: null, sig: '' };

        const range = sel.getRangeAt(0);
        const container = range.startContainer;
        if (!container) return { ok: false, collapsed: false, range: null, sig: '' };
        if (!el.contains(container)) return { ok: false, collapsed: false, range: null, sig: '' };

        const sig = [
            getStableNodeId(range.startContainer),
            range.startOffset,
            getStableNodeId(range.endContainer),
            range.endOffset,
            range.collapsed ? 1 : 0
        ].join('|');

        return {
            ok: true,
            collapsed: range.collapsed,
            range,
            sig
        };
    }

    function resolveActiveEditableFromEventTarget(target) {
        if (!(target instanceof HTMLElement)) return null;
        const root = findEditableRoot(target);
        if (!root) return null;
        const mode = detectModeFromRoot(root);
        if (!mode) return null;
        return { el: root, mode };
    }

    function resolveActiveEditableFromSelection() {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return null;

        const range = sel.getRangeAt(0);
        let node = range.startContainer;
        if (!node) return null;

        if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
        if (!(node instanceof HTMLElement)) return null;

        const root = findEditableRoot(node);
        if (!root) return null;

        const mode = detectModeFromRoot(root);
        if (!mode) return null;

        return { el: root, mode };
    }

    function isEditorStillActive(el) {
        if (!(el instanceof HTMLElement)) return false;

        const active = document.activeElement;
        if (active === el) return true;

        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return false;

        const range = sel.getRangeAt(0);
        const container = range.startContainer;
        return !!container && el.contains(container);
    }

    function isElementActuallyRenderable(el) {
        if (!(el instanceof HTMLElement)) return false;
        if (!el.isConnected) return false;

        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;

        const rect = el.getBoundingClientRect();
        if (!rect.width && !rect.height) return false;

        return true;
    }


    function shouldHideForCurrentState() {
        const el = STATE.activeEl;
        const mode = STATE.activeMode;

        if (!el || !mode) return true;
        if (!isElementActuallyRenderable(el)) return true;
        if (STATE.configOpen) return true;
        if (STATE.composing) return true;
        if (STATE.mouseSelecting) return true;

        if (mode === 'plain') {
            if (document.activeElement !== el) return true;
            return !getPlainCollapsedSelection(el);
        }

        if (mode === 'editor') {
            if (!isEditorStillActive(el)) return true;
            const state = getEditorSelectionState(el);
            return !state.ok || !state.collapsed;
        }

        return true;
    }

    function getCaretGeometryForPlainInput(el) {
        const geometry = CONFIG.plainMeasurementMode === 'mirror' ? getCaretGeometryForPlainViaMirror(el) : null;
        if (geometry) return geometry;

        const state = getPlainControlState(el);
        const metrics = getPlainSingleLineMetrics(el);
        const before = state.value.slice(0, state.start);
        const x = metrics.rect.left + metrics.borderLeft + metrics.paddingLeft + metrics.textIndent + measureTextWidth(before, metrics.cs) - state.scrollLeft;
        const y = metrics.y;

        return { x, y, lineHeight: metrics.lineHeight };
    }

    function getCaretGeometryForTextArea(el) {
        const geometry = CONFIG.plainMeasurementMode === 'mirror' ? getCaretGeometryForPlainViaMirror(el) : null;
        if (geometry) return geometry;

        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();

        const value = el.value ?? '';
        const pos = el.selectionStart ?? value.length;
        const before = value.slice(0, pos);

        const parts = before.split('\n');
        const currentLine = parts[parts.length - 1] ?? '';
        const row = parts.length - 1;

        const lineHeight = getLineHeight(el);
        const paddingLeft = parseFloat(cs.paddingLeft) || 0;
        const paddingTop = parseFloat(cs.paddingTop) || 0;
        const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
        const borderTop = parseFloat(cs.borderTopWidth) || 0;
        const textIndent = parseFloat(cs.textIndent) || 0;

        const x = rect.left + borderLeft + paddingLeft + textIndent + measureTextWidth(currentLine, cs) - (el.scrollLeft || 0);
        const y = rect.top + borderTop + paddingTop + row * lineHeight - (el.scrollTop || 0);

        return { x, y, lineHeight };
    }

    function getCaretGeometryForPlain(el) {
        if (el instanceof HTMLTextAreaElement) return getCaretGeometryForTextArea(el);
        return getCaretGeometryForPlainInput(el);
    }

    function rangeFirstRect(range) {
        const rects = range.getClientRects();
        if (rects && rects.length) return rects[0];
        const rect = range.getBoundingClientRect();
        if (rect && (rect.width || rect.height)) return rect;
        return null;
    }

    function rangeLastRect(range) {
        const rects = range.getClientRects();
        if (rects && rects.length) return rects[rects.length - 1];
        const rect = range.getBoundingClientRect();
        if (rect && (rect.width || rect.height)) return rect;
        return null;
    }

    function restoreOriginalSelection(range) {
        const sel = window.getSelection();
        if (!sel) return;
        sel.removeAllRanges();
        sel.addRange(range);
    }

    function markerGeometryForEditor(selectionRange, editorRoot) {
        if (!CONFIG.editorUseMarkerFallback) return null;

        const originalRange = selectionRange.cloneRange();
        const workRange = selectionRange.cloneRange();
        workRange.collapse(true);

        const marker = document.createElement('span');
        marker.textContent = '\u200b';
        marker.setAttribute('data-tm-temp-marker', '1');
        marker.style.display = 'inline-block';
        marker.style.width = '0';
        marker.style.overflow = 'hidden';
        marker.style.lineHeight = 'inherit';
        marker.style.padding = '0';
        marker.style.margin = '0';
        marker.style.border = '0';

        try {
            workRange.insertNode(marker);
            const rect = marker.getBoundingClientRect();
            if (!rect || (!rect.width && !rect.height)) return null;

            let lineHeight = rect.height;
            if (!lineHeight || lineHeight < 8) lineHeight = getLineHeight(editorRoot);

            return {
                x: rect.left,
                y: rect.top,
                lineHeight
            };
        } catch {
            return null;
        } finally {
            if (marker.parentNode) marker.remove();
            restoreOriginalSelection(originalRange);
        }
    }

    function isLikelyBlockElement(el) {
        if (!(el instanceof HTMLElement)) return false;

        const tag = el.tagName;
        if (['P', 'DIV', 'LI', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(tag)) {
            return true;
        }

        const display = getComputedStyle(el).display;
        return display === 'block' || display === 'list-item' || display === 'table-cell';
    }

    function getElementContentLeft(el) {
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const paddingLeft = parseFloat(cs.paddingLeft) || 0;
        const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
        return rect.left + borderLeft + paddingLeft;
    }

    function getElementContentTop(el) {
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const paddingTop = parseFloat(cs.paddingTop) || 0;
        const borderTop = parseFloat(cs.borderTopWidth) || 0;
        return rect.top + borderTop + paddingTop;
    }

    function isTriviallyEmptyEditorNode(node) {
        if (!node) return true;

        if (node.nodeType === Node.TEXT_NODE) {
            return !(node.textContent || '').replace(/[​‌‍﻿\s]/g, '');
        }

        if (node.nodeType !== Node.ELEMENT_NODE) return true;

        const el = node;
        if (el.tagName === 'BR') return true;

        for (const child of el.childNodes) {
            if (!isTriviallyEmptyEditorNode(child)) return false;
        }

        return true;
    }

    function emptyBlockGeometryForElement(blockEl) {
        if (!(blockEl instanceof HTMLElement)) return null;

        const rect = blockEl.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) return null;

        return {
            x: getElementContentLeft(blockEl),
            y: getElementContentTop(blockEl),
            lineHeight: Math.max(8, getLineHeight(blockEl))
        };
    }

    function getNearestBlockFromContainer(container, editorRoot, offset) {
        if (container instanceof HTMLElement && container !== editorRoot && isLikelyBlockElement(container)) {
            return container;
        }

        if (!(container instanceof HTMLElement)) return null;

        const childNodes = container.childNodes;
        const candidateNodes = [];

        if (offset < childNodes.length) candidateNodes.push(childNodes[offset]);
        if (offset > 0 && offset - 1 < childNodes.length) candidateNodes.push(childNodes[offset - 1]);

        for (const node of candidateNodes) {
            let el = node instanceof HTMLElement ? node : (node && node.parentElement ? node.parentElement : null);

            while (el && el !== editorRoot && !isLikelyBlockElement(el)) {
                el = el.parentElement;
            }

            if (el && el !== editorRoot && isLikelyBlockElement(el)) return el;
        }

        return null;
    }

    function emptyBlockGeometryForEditor(range, editorRoot) {
        const container = range.startContainer;
        const offset = range.startOffset;

        if (container.nodeType === Node.ELEMENT_NODE) {
            const blockEl = getNearestBlockFromContainer(container, editorRoot, offset);
            if (blockEl && isTriviallyEmptyEditorNode(blockEl)) return emptyBlockGeometryForElement(blockEl);
        }

        if (container.nodeType === Node.TEXT_NODE) {
            let el = container.parentElement;
            while (el && el !== editorRoot && !isLikelyBlockElement(el)) {
                el = el.parentElement;
            }
            if (el && el !== editorRoot && isTriviallyEmptyEditorNode(el)) return emptyBlockGeometryForElement(el);
        }

        return null;
    }

    function blockGeometryForEditor(range, editorRoot) {
        const emptyGeometry = emptyBlockGeometryForEditor(range, editorRoot);
        if (emptyGeometry) return emptyGeometry;

        let el = range.startContainer.nodeType === Node.TEXT_NODE
            ? range.startContainer.parentElement
            : (range.startContainer instanceof HTMLElement ? range.startContainer : null);

        while (el && el !== editorRoot && !isLikelyBlockElement(el)) {
            el = el.parentElement;
        }

        if (!(el instanceof HTMLElement)) {
            el = getNearestBlockFromContainer(
                range.startContainer instanceof HTMLElement ? range.startContainer : null,
                editorRoot,
                range.startOffset
            ) || editorRoot;
        }

        const rect = el.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) return null;

        const lineHeight = Math.max(8, Math.min(rect.height || getLineHeight(el), getLineHeight(el)));
        return {
            x: getElementContentLeft(el),
            y: rect.top,
            lineHeight
        };
    }

    function textNodeGeometryForEditor(textNode, offset, editorRoot) {
        const text = textNode.textContent || '';

        if (offset < text.length) {
            const nextRange = document.createRange();
            nextRange.setStart(textNode, offset);
            nextRange.setEnd(textNode, offset + 1);

            const rect = rangeFirstRect(nextRange);
            if (rect) {
                return {
                    x: rect.left,
                    y: rect.top,
                    lineHeight: Math.max(8, rect.height || getLineHeight(editorRoot))
                };
            }
        }

        if (offset > 0) {
            const prevRange = document.createRange();
            prevRange.setStart(textNode, offset - 1);
            prevRange.setEnd(textNode, offset);

            const rect = rangeLastRect(prevRange);
            if (rect) {
                return {
                    x: rect.right,
                    y: rect.top,
                    lineHeight: Math.max(8, rect.height || getLineHeight(editorRoot))
                };
            }
        }

        return null;
    }

    function nodeBoundaryGeometryForEditor(container, offset, editorRoot) {
        const childNodes = container.childNodes;

        if (offset < childNodes.length) {
            const nextNode = childNodes[offset];
            if (nextNode) {
                const probeRange = document.createRange();
                try {
                    probeRange.selectNode(nextNode);
                    const rect = rangeFirstRect(probeRange);
                    if (rect) {
                        return {
                            x: rect.left,
                            y: rect.top,
                            lineHeight: Math.max(8, rect.height || getLineHeight(editorRoot))
                        };
                    }
                } catch {}
            }
        }

        if (offset > 0 && offset - 1 < childNodes.length) {
            const prevNode = childNodes[offset - 1];
            if (prevNode) {
                const probeRange = document.createRange();
                try {
                    probeRange.selectNode(prevNode);
                    const rect = rangeLastRect(probeRange);
                    if (rect) {
                        return {
                            x: rect.right,
                            y: rect.top,
                            lineHeight: Math.max(8, rect.height || getLineHeight(editorRoot))
                        };
                    }
                } catch {}
            }
        }

        return null;
    }

    function getCaretGeometryForEditor(editorRoot) {
        const selectionState = getEditorSelectionState(editorRoot);
        if (!selectionState.ok || !selectionState.range) return null;

        const range = selectionState.range;
        const container = range.startContainer;
        const offset = range.startOffset;

        const emptyGeometry = emptyBlockGeometryForEditor(range, editorRoot);
        if (emptyGeometry) return emptyGeometry;

        if (container.nodeType === Node.TEXT_NODE) {
            const geometry = textNodeGeometryForEditor(container, offset, editorRoot);
            if (geometry) return geometry;
        }

        if (container.nodeType === Node.ELEMENT_NODE) {
            const geometry = nodeBoundaryGeometryForEditor(container, offset, editorRoot);
            if (geometry) return geometry;

            const blockGeometry = blockGeometryForEditor(range, editorRoot);
            if (blockGeometry) return blockGeometry;
        }

        const fallbackBlockGeometry = blockGeometryForEditor(range, editorRoot);
        if (fallbackBlockGeometry) return fallbackBlockGeometry;

        return markerGeometryForEditor(range, editorRoot);
    }

    function getCaretGeometry(el, mode) {
        if (mode === 'plain') return getCaretGeometryForPlain(el);
        if (mode === 'editor') return getCaretGeometryForEditor(el);
        return null;
    }

    function getFontSizePx(el) {
        if (!(el instanceof Element)) return 16;
        const parsed = parseFloat(getComputedStyle(el).fontSize);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
    }

    function emToPx(em, fontSizePx) {
        return (Number(em) || 0) * (fontSizePx || 16);
    }

    function getPlainGlyphWidthPx(el) {
        try {
            const state = getPlainControlState(el);
            const value = state.value || '';
            const pos = Math.max(0, Math.min(state.start ?? 0, value.length));
            let ch = value.slice(pos, pos + 1);
            if (!ch || ch === '\n' || ch === '\r') ch = value.slice(Math.max(0, pos - 1), pos);
            if (!ch || ch === '\n' || ch === '\r') ch = ' ';
            const measureEl = state.measureEl || el;
            const width = measureTextWidth(ch, getComputedStyle(measureEl));
            return width > 0.5 ? width : null;
        } catch {
            return null;
        }
    }

    function getEditorGlyphWidthPx(editorRoot) {
        try {
            const selectionState = getEditorSelectionState(editorRoot);
            if (!selectionState.ok || !selectionState.range) return null;

            const range = selectionState.range;
            const container = range.startContainer;
            const offset = range.startOffset;

            if (container.nodeType === Node.TEXT_NODE) {
                const text = container.textContent || '';
                if (offset < text.length) {
                    const probe = document.createRange();
                    probe.setStart(container, offset);
                    probe.setEnd(container, offset + 1);
                    const rect = rangeFirstRect(probe);
                    if (rect && rect.width > 0.5) return rect.width;
                }
                if (offset > 0) {
                    const probe = document.createRange();
                    probe.setStart(container, offset - 1);
                    probe.setEnd(container, offset);
                    const rect = rangeLastRect(probe);
                    if (rect && rect.width > 0.5) return rect.width;
                }
            }

            return null;
        } catch {
            return null;
        }
    }

    function getGlyphWidthPx(el, mode, fontSizePx, config) {
        const fallback = Math.max(4, emToPx(config.blockWidthEm || 0.62, fontSizePx));
        if (!config.blockWidthByGlyph) return fallback;

        let measured = null;
        if (mode === 'plain') measured = getPlainGlyphWidthPx(el);
        else if (mode === 'editor') measured = getEditorGlyphWidthPx(el);

        if (!measured || measured < 2) return fallback;
        return Math.min(Math.max(measured, 2), fontSizePx * 3);
    }

    function applyCaretVisual(caretEl, lineHeight, color, config, fontSizePx, glyphWidthPx) {
        const height = Math.max(8, lineHeight * config.heightScale);
        const fontPx = fontSizePx || 16;

        const mode = config.caretAnimationMode || 'blink';
        const pulseMin = Math.max(0, Math.min(1, Number(config.pulseMinOpacity) || 0));
        const pulseMax = Math.max(0, Math.min(1, Number(config.pulseMaxOpacity) || 1));
        const pulseFrom = Math.min(pulseMin, pulseMax);
        const pulseTo = Math.max(pulseMin, pulseMax);
        const moving = !!STATE.caretMoving && config.blinkPauseOnMove !== false;

        let animation = 'none';
        let baseOpacity = '1';

        if (!moving && mode === 'blink') {
            const period = Number(config.blinkPeriodMs) || 0;
            if (period > 0) {
                const infinite = config.blinkInfinity !== false;
                const count = Math.max(0, Number(config.blinkCount) || 0);
                const iters = infinite || count <= 0 ? 'infinite' : String(count);
                animation = `tmBlink ${period}ms steps(1, end) ${iters}`;
            }
        } else if (!moving && mode === 'pulse') {
            const period = Number(config.pulsePeriodMs) || 0;
            if (period > 0) {
                const infinite = config.blinkInfinity !== false;
                const count = Math.max(0, Number(config.blinkCount) || 0);
                const iters = infinite || count <= 0 ? 'infinite' : String(count);
                animation = `tmPulse ${period}ms ease-in-out ${iters}`;
                baseOpacity = String(pulseTo);
            } else {
                baseOpacity = String(pulseTo);
            }
        } else if (moving) {
            baseOpacity = String(pulseTo);
        }

        const transition = config.moveAnimationMs > 0
        ? `transform ${config.moveAnimationMs}ms ease, width ${config.moveAnimationMs}ms ease, height ${config.moveAnimationMs}ms ease`
        : 'none';

        const visualSig = JSON.stringify({
            color,
            style: config.style,
            lineWidthPx: config.lineWidthPx,
            underlineHeightPx: config.underlineHeightPx,
            blockWidthEm: config.blockWidthEm,
            blockWidthByGlyph: !!config.blockWidthByGlyph,
            glyphWidthPx: glyphWidthPx || 0,
            fontPx,
            height,
            animation,
            baseOpacity,
            pulseFrom,
            pulseTo,
            transition,
            moving
        });

        const visualChanged = STATE.lastVisualSig !== visualSig;

        if (visualChanged) {
            caretEl.style.background = color;
            caretEl.style.boxShadow = 'none';
            caretEl.style.setProperty('--tm-pulse-min-opacity', String(pulseFrom));
            caretEl.style.setProperty('--tm-pulse-max-opacity', String(pulseTo));
            caretEl.style.opacity = baseOpacity;
            caretEl.style.transition = transition;
            caretEl.style.fontSize = `${fontPx}px`;
            if (caretEl.style.animation !== animation) {
                caretEl.style.animation = 'none';
                void caretEl.offsetWidth;
                caretEl.style.animation = animation;
            }

            if (config.style === 'line') {
                caretEl.style.width = `${config.lineWidthPx}px`;
                caretEl.style.height = `${height}px`;
            } else if (config.style === 'underline') {
                caretEl.style.width = `${0.75 * fontPx}px`;
                caretEl.style.height = `${config.underlineHeightPx}px`;
            } else {
                const blockW = glyphWidthPx > 0
                    ? glyphWidthPx
                    : emToPx(config.blockWidthEm, fontPx);
                caretEl.style.width = `${blockW}px`;
                caretEl.style.height = `${height}px`;
            }

            STATE.lastVisualSig = visualSig;
        }
    }

    function shouldRedrawCaret(x, y, h) {
        if (STATE.lastDrawnX === null || STATE.lastDrawnY === null || STATE.lastDrawnH === null) return true;

        return (
            Math.abs(STATE.lastDrawnX - x) > DRAW_EPSILON_PX ||
            Math.abs(STATE.lastDrawnY - y) > DRAW_EPSILON_PX ||
            Math.abs(STATE.lastDrawnH - h) > DRAW_EPSILON_PX
        );
    }

    function scheduleEditorRecoveryRetry() {
        if (STATE.activeMode !== 'editor' || !STATE.activeEl) return;
        if (STATE.editorRetryTimer) return;

        const retryMs = getEditorRecoveryRetryMs();
        if (retryMs <= 0) return;

        STATE.editorRetryTimer = setTimeout(() => {
            STATE.editorRetryTimer = null;
            if (STATE.activeMode === 'editor' && STATE.activeEl && !STATE.configOpen) {
                scheduleUpdate();
            }
        }, retryMs);
    }

    function updateCaretNow() {
        STATE.scheduled = false;

        if (STATE.configOpen) {
            hideOverlayCaret();
            return;
        }

        const el = STATE.activeEl;
        const mode = STATE.activeMode;

        if (!el || !mode) {
            hideOverlayCaret();
            return;
        }

        if (!isElementActuallyRenderable(el)) {
            deactivateTarget();
            return;
        }

        if (shouldHideForCurrentState()) {
            hideOverlayCaret();
            return;
        }

        let geometry;
        try {
            geometry = getCaretGeometry(el, mode);
        } catch {
            geometry = null;
        }

        if (!geometry && mode === 'editor') geometry = getReusableEditorGeometry();

        if (!geometry) {
            hideOverlayCaret();
            if (mode === 'editor' && !getEffectiveConfig().editorSafeMode) scheduleEditorRecoveryRetry();
            return;
        }

        if (isSurfaceEmpty(el, mode)) {
            geometry = resolveEmptyGeometry(el, mode, geometry);
        }

        clearEditorRetry();

        if (mode === 'editor') {
            STATE.lastEditorUpdateTs = performance.now();
            cacheEditorGeometry(geometry);
        }

        const caret = ensureRealCaret();
        const color = getColorForElement(el);

        const cfg = getEffectiveConfig();
        const fontSizePx = getFontSizePx(el);
        const glyphWidthPx = cfg.style === 'block'
            ? getGlyphWidthPx(el, mode, fontSizePx, cfg)
            : 0;
        let x = geometry.x + cfg.offsetX + emToPx(cfg.offsetXEm, fontSizePx);
        let y = geometry.y + cfg.offsetY + emToPx(cfg.offsetYEm, fontSizePx);

        if (cfg.style === 'block') {
            x += emToPx(cfg.blockPadEm, fontSizePx);
            const caretHeight = Math.max(8, geometry.lineHeight * (Number(cfg.heightScale) || 1));
            y += Math.max(0, geometry.lineHeight - caretHeight);
        } else if (cfg.style === 'line') {
            y += emToPx(cfg.lineAlignEm ?? 0.08, fontSizePx);
        } else if (cfg.style === 'underline') {
            y += geometry.lineHeight - cfg.underlineHeightPx;
        }

        const moved = shouldRedrawCaret(x, y, geometry.lineHeight);
        if (moved && cfg.blinkPauseOnMove !== false) {
            noteCaretMoved(cfg);
        }

        applyCaretVisual(caret, geometry.lineHeight, color, cfg, fontSizePx, glyphWidthPx);

        if (!moved) {
            caret.classList.add('tm-visible');
            el.classList.add('tm-smooth-caret-target');
            return;
        }

        caret.style.transform = `translate(${x}px, ${y}px)`;
        caret.classList.add('tm-visible');
        el.classList.add('tm-smooth-caret-target');

        STATE.lastDrawnX = x;
        STATE.lastDrawnY = y;
        STATE.lastDrawnH = geometry.lineHeight;
    }

    function noteCaretMoved(cfg) {
        STATE.caretMoving = true;
        STATE.lastVisualSig = '';
        if (STATE.idleBlinkTimer) {
            clearTimeout(STATE.idleBlinkTimer);
            STATE.idleBlinkTimer = null;
        }
        const delay = Math.max(0, Number(cfg.blinkIdleDelayMs) || 0);
        STATE.idleBlinkTimer = setTimeout(() => {
            STATE.idleBlinkTimer = null;
            STATE.caretMoving = false;
            STATE.lastVisualSig = '';
            if (STATE.activeEl && !STATE.configOpen) scheduleUpdate();
        }, delay);
    }

    function scheduleUpdate() {
        if (STATE.configOpen) return;
        if (STATE.scheduled) return;
        STATE.scheduled = true;
        requestAnimationFrame(updateCaretNow);
    }

    function scheduleUpdatePlainLite() {
        scheduleUpdate();
    }

    function scheduleUpdateEditorLite() {
        const minInterval = getEditorMinUpdateIntervalMs();
        const now = performance.now();
        const dt = now - STATE.lastEditorUpdateTs;

        if (dt >= minInterval) {
            scheduleUpdate();
            return;
        }

        if (STATE.scheduled) return;

        STATE.scheduled = true;
        setTimeout(() => {
            STATE.scheduled = false;
            requestAnimationFrame(updateCaretNow);
        }, Math.max(0, minInterval - dt));
    }

    function onFocusIn(e) {
        const found = resolveActiveEditableFromEventTarget(e.target);
        if (!found) return;

        activateTarget(found.el, found.mode);
        if (found.mode === 'editor') scheduleUpdateEditorLite();
        else scheduleUpdatePlainLite();
    }

    function onFocusOut() {
        setTimeout(() => {
            if (STATE.activeMode === 'plain' && STATE.activeEl && document.activeElement !== STATE.activeEl) {
                deactivateTarget();
                return;
            }

            const found = resolveActiveEditableFromSelection()
                || (document.activeElement instanceof HTMLElement
                    ? resolveActiveEditableFromEventTarget(document.activeElement)
                    : null);

            if (found) {
                activateTarget(found.el, found.mode);
                if (found.mode === 'editor') scheduleUpdateEditorLite();
                else scheduleUpdatePlainLite();
                return;
            }

            deactivateTarget();
        }, 0);
    }

    function onInput(e) {
        if (!(e.target instanceof HTMLElement)) return;

        const found = resolveActiveEditableFromEventTarget(e.target)
            || resolveActiveEditableFromSelection();

        if (!found) return;

        activateTarget(found.el, found.mode);
        if (found.mode === 'editor') scheduleUpdateEditorLite();
        else scheduleUpdatePlainLite();
    }

    function onKeyDown(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) {
            hideOverlayCaret();
            return;
        }

        if (!STATE.activeEl) return;

        if (STATE.activeMode === 'plain') {
            if (document.activeElement !== STATE.activeEl) {
                deactivateTarget();
                return;
            }

            const interesting = new Set([
                'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
                'Backspace', 'Delete', 'Home', 'End', 'Enter'
            ]);

            if (interesting.has(e.key) || e.key.length === 1) {
                scheduleUpdatePlainLite();
            }
        }
    }

    function onKeyUp() {
        if (!STATE.activeEl) return;

        if (STATE.activeMode === 'plain') {
            if (document.activeElement !== STATE.activeEl) {
                deactivateTarget();
                return;
            }

            scheduleUpdatePlainLite();
            return;
        }

        if (STATE.activeMode === 'editor' && !isEditorStillActive(STATE.activeEl)) {
            deactivateTarget();
        }
    }

    function onSelectionChange() {
        const found = resolveActiveEditableFromSelection();

        if (!found) {
            if (STATE.activeMode === 'editor') {
                deactivateTarget();
                return;
            }

            if (STATE.activeMode === 'plain') {
                if (STATE.activeEl && document.activeElement === STATE.activeEl) {
                    const plainSig = getPlainSelectionSignature(STATE.activeEl);
                    if (plainSig !== STATE.lastPlainSelectionSig) {
                        STATE.lastPlainSelectionSig = plainSig;
                        scheduleUpdatePlainLite();
                    }
                    return;
                }

                if (STATE.activeEl && document.activeElement !== STATE.activeEl) {
                    deactivateTarget();
                    return;
                }
            }

            hideOverlayCaret();
            return;
        }

        if (STATE.activeEl !== found.el || STATE.activeMode !== found.mode) {
            activateTarget(found.el, found.mode);
        }

        if (found.mode === 'editor') {
            const state = getEditorSelectionState(found.el);
            if (!state.ok) {
                hideOverlayCaret();
                return;
            }

            if (state.sig === STATE.lastEditorSelectionSig) return;
            STATE.lastEditorSelectionSig = state.sig;
            scheduleUpdateEditorLite();
            return;
        }

        const plainSig = getPlainSelectionSignature(found.el);
        if (plainSig === STATE.lastPlainSelectionSig) return;
        STATE.lastPlainSelectionSig = plainSig;
        scheduleUpdatePlainLite();
    }

    function onMouseDown(e) {
        if (e.button !== 0) return;
        STATE.mouseSelecting = true;
        hideOverlayCaret();
    }

    function onMouseUp() {
        if (STATE.mouseSelecting) STATE.mouseSelecting = false;

        const found = resolveActiveEditableFromSelection()
            || (document.activeElement instanceof HTMLElement
                ? resolveActiveEditableFromEventTarget(document.activeElement)
                : null);

        if (!found) {
            if (STATE.activeEl) deactivateTarget();
            return;
        }

        activateTarget(found.el, found.mode);
        if (found.mode === 'editor') scheduleUpdateEditorLite();
        else scheduleUpdatePlainLite();
    }

    function onScrollOrResize() {
        if (!STATE.activeEl) return;
        if (STATE.activeMode === 'editor') scheduleUpdateEditorLite();
        else scheduleUpdatePlainLite();
    }

    function forceHideEverywhere() {
        clearEditorRetry();
        releaseActiveTarget();
        clearEditorGeometryCache();
        hideOverlayCaret();
    }

    function bindEvents() {
        document.addEventListener('focusin', onFocusIn, true);
        document.addEventListener('focusout', onFocusOut, true);
        document.addEventListener('input', onInput, true);
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('keyup', onKeyUp, true);
        document.addEventListener('selectionchange', onSelectionChange, true);
        document.addEventListener('mousedown', onMouseDown, true);
        document.addEventListener('mouseup', onMouseUp, true);

        document.addEventListener('compositionstart', () => {
            STATE.composing = true;
            hideOverlayCaret();
        }, true);

        document.addEventListener('compositionend', () => {
            STATE.composing = false;
            if (STATE.activeMode === 'editor') scheduleUpdateEditorLite();
            else if (STATE.activeMode === 'plain') scheduleUpdatePlainLite();
        }, true);

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) forceHideEverywhere();
        }, true);

        window.addEventListener('pagehide', forceHideEverywhere, true);
        window.addEventListener('beforeunload', forceHideEverywhere, true);
        window.addEventListener('resize', onScrollOrResize, true);
        window.addEventListener('scroll', onScrollOrResize, true);
    }

    function createLabeledRow(labelText, inputEl) {
        const row = document.createElement('div');
        row.className = 'tm-smooth-caret-row';

        const label = document.createElement('label');
        label.textContent = labelText;

        row.appendChild(label);
        row.appendChild(inputEl);
        return row;
    }

    function numberInput(value, min, max, step = 1) {
        const input = document.createElement('input');
        input.type = 'number';
        input.value = String(value);
        if (min !== undefined) input.min = String(min);
        if (max !== undefined) input.max = String(max);
        input.step = String(step);
        return input;
    }

    function selectInput(options, selected) {
        const select = document.createElement('select');
        for (const [value, title] of options) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = title;
            if (value === selected) option.selected = true;
            select.appendChild(option);
        }
        return select;
    }

    function checkboxInput(checked) {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!checked;
        return input;
    }

    function colorInput(value) {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff';
        return input;
    }

    function textArea(value) {
        const input = document.createElement('textarea');
        input.value = value;
        return input;
    }

    function closeConfigModal() {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.closest(`#${CONFIG_ROOT_ID}`)) active.blur();

        if (STATE.configModalEl) {
            STATE.configModalEl.remove();
            STATE.configModalEl = null;
        }

        STATE.configOpen = false;
        STATE.scheduled = false;
        STATE.mouseSelecting = false;
        STATE.composing = false;

        deactivateTarget();
        hideOverlayCaret();
        cleanupOwnDom();
        ensureRealCaret();
        updateDynamicCaretStyle();
    }

    function previewApply(previewBox, previewNative, previewCaret, localCfg) {
        const line = previewBox.querySelector('.tm-smooth-caret-preview-line');
        const text = line.textContent;
        const before = text.slice(0, 7);

        const fakeLineHeight = 24;
        const x = 16 + measureTextWidth(before, getComputedStyle(line));
        const y = 50 - fakeLineHeight / 2;
        const color = localCfg.colorMode === 'custom' ? localCfg.color : '#f2f2f2';

        previewNative.style.background = '#ffffff';
        previewNative.style.width = '2px';
        previewNative.style.height = `${Math.max(8, fakeLineHeight)}px`;

        const alpha = localCfg.nativeCaretMode === 'hide-native'
            ? 0
            : Math.max(0, Math.min(1, Number(localCfg.nativeCaretGhostAlpha) || 0));

        previewNative.style.opacity = String(alpha);
        previewNative.style.transform = `translate(${x}px, ${y}px)`;

        const previewGlyph = localCfg.blockWidthByGlyph
            ? measureTextWidth('t', getComputedStyle(line))
            : emToPx(localCfg.blockWidthEm, 20);
        applyCaretVisual(previewCaret, fakeLineHeight, color, localCfg, 20, previewGlyph);

        let px = x + localCfg.offsetX + emToPx(localCfg.offsetXEm, 20);
        let py = y + localCfg.offsetY + emToPx(localCfg.offsetYEm, 20);

        if (localCfg.style === 'block') {
            px += emToPx(localCfg.blockPadEm, 20);
        }

        if (localCfg.style === 'underline') py += fakeLineHeight - localCfg.underlineHeightPx;

        previewCaret.style.transform = `translate(${px}px, ${py}px)`;
        previewCaret.style.opacity = '1';
    }

    function openConfigModal() {
        closeConfigModal();

        STATE.configOpen = true;
        deactivateTarget();
        hideOverlayCaret();
        cleanupOwnDom();

        const localCfg = JSON.parse(JSON.stringify(getEffectiveConfig()));
        if (!localCfg.siteProfiles || typeof localCfg.siteProfiles !== 'object') {
            localCfg.siteProfiles = { ...(CONFIG.siteProfiles || {}) };
        }

        const backdrop = document.createElement('div');
        backdrop.id = CONFIG_ROOT_ID;
        backdrop.className = 'tm-smooth-caret-modal-backdrop';

        const modal = document.createElement('div');
        modal.className = 'tm-smooth-caret-modal';

        const title = document.createElement('h2');
        title.textContent = 'Smooth Caret — настройки';

        const grid = document.createElement('div');
        grid.className = 'tm-smooth-caret-grid';

        const left = document.createElement('div');
        left.className = 'tm-smooth-caret-panel';

        const right = document.createElement('div');
        right.className = 'tm-smooth-caret-panel';

        const leftTitle = document.createElement('h3');
        leftTitle.textContent = 'Параметры';

        const rightTitle = document.createElement('h3');
        rightTitle.textContent = 'Превью и домены';

        left.appendChild(leftTitle);
        right.appendChild(rightTitle);

        const enabledInput = checkboxInput(localCfg.enabled);
        left.appendChild(createLabeledRow('Включено', enabledInput));

        const plainModeInput = checkboxInput(localCfg.enablePlainInputs);
        left.appendChild(createLabeledRow('Обычные input/textarea', plainModeInput));

        const plainMeasurementModeInput = selectInput([
            ['mirror', 'Plain: mirror measurement'],
            ['canvas', 'Plain: быстрый canvas fallback']
        ], localCfg.plainMeasurementMode);
        left.appendChild(createLabeledRow('Режим измерения plain', plainMeasurementModeInput));

        const plainProxyModeInput = selectInput([
            ['auto', 'Plain: auto proxy'],
            ['off', 'Plain: proxy off']
        ], localCfg.plainProxyMode);
        left.appendChild(createLabeledRow('Режим proxy для plain', plainProxyModeInput));

        const editorModeInput = checkboxInput(localCfg.enableEditors);
        left.appendChild(createLabeledRow('Редакторы contenteditable', editorModeInput));

        const nativeModeInput = selectInput([
            ['ghost-native', 'B: призрачная нативная'],
            ['hide-native', 'A: скрыть нативную']
        ], localCfg.nativeCaretMode);
        left.appendChild(createLabeledRow('Режим нативной каретки', nativeModeInput));

        const nativeGhostAlphaInput = numberInput(localCfg.nativeCaretGhostAlpha, 0, 1, 0.01);
        left.appendChild(createLabeledRow('Прозрачность ghost-native', nativeGhostAlphaInput));

        const styleInput = selectInput([
            ['line', 'Линия'],
            ['block', 'Блок'],
            ['underline', 'Подчеркивание']
        ], localCfg.style);
        left.appendChild(createLabeledRow('Вид overlay-каретки', styleInput));

        const colorModeInputEl = selectInput([
            ['text', 'Цвет текста поля'],
            ['custom', 'Свой цвет']
        ], localCfg.colorMode);
        left.appendChild(createLabeledRow('Режим цвета', colorModeInputEl));

        const colorInputEl = colorInput(localCfg.color);
        left.appendChild(createLabeledRow('Цвет overlay', colorInputEl));

        const caretAnimationModeInput = selectInput([
            ['none', 'Без анимации яркости'],
            ['blink', 'Резкое мигание'],
            ['pulse', 'Плавная пульсация']
        ], localCfg.caretAnimationMode);
        left.appendChild(createLabeledRow('Анимация яркости', caretAnimationModeInput));

        const blinkInput = numberInput(localCfg.blinkPeriodMs, 0, 10000, 50);
        left.appendChild(createLabeledRow('Период blink, мс', blinkInput));

        const pulsePeriodInput = numberInput(localCfg.pulsePeriodMs, 0, 10000, 50);
        left.appendChild(createLabeledRow('Период pulse, мс', pulsePeriodInput));

        const pulseMinOpacityInput = numberInput(localCfg.pulseMinOpacity, 0, 1, 0.01);
        left.appendChild(createLabeledRow('Мин. яркость pulse', pulseMinOpacityInput));

        const pulseMaxOpacityInput = numberInput(localCfg.pulseMaxOpacity, 0, 1, 0.01);
        left.appendChild(createLabeledRow('Макс. яркость pulse', pulseMaxOpacityInput));

        const blinkPauseOnMoveInput = checkboxInput(localCfg.blinkPauseOnMove !== false);
        left.appendChild(createLabeledRow('Не мигать во время движения', blinkPauseOnMoveInput));

        const blinkIdleDelayInput = numberInput(localCfg.blinkIdleDelayMs ?? 350, 0, 2000, 10);
        left.appendChild(createLabeledRow('Пауза перед миганием, мс', blinkIdleDelayInput));

        const blinkInfinityInput = checkboxInput(localCfg.blinkInfinity !== false);
        left.appendChild(createLabeledRow('Мигать бесконечно', blinkInfinityInput));

        const blinkCountInput = numberInput(localCfg.blinkCount ?? 10, 0, 100, 1);
        left.appendChild(createLabeledRow('Число циклов мигания', blinkCountInput));

        const moveInput = numberInput(localCfg.moveAnimationMs, 0, 2000, 10);
        left.appendChild(createLabeledRow('Анимация движения, мс', moveInput));

        const lineWidthInput = numberInput(localCfg.lineWidthPx, 1, 20, 1);
        left.appendChild(createLabeledRow('Толщина line, px', lineWidthInput));

        const underlineHeightInput = numberInput(localCfg.underlineHeightPx, 1, 20, 1);
        left.appendChild(createLabeledRow('Высота underline, px', underlineHeightInput));

        const blockWidthInput = numberInput(localCfg.blockWidthEm, 0.1, 3, 0.01);
        left.appendChild(createLabeledRow('Ширина block, em', blockWidthInput));

        const heightScaleInput = numberInput(localCfg.heightScale, 0.2, 3, 0.05);
        left.appendChild(createLabeledRow('Масштаб высоты', heightScaleInput));

        const offsetXInput = numberInput(localCfg.offsetX, -50, 50, 1);
        left.appendChild(createLabeledRow('Смещение X, px', offsetXInput));

        const offsetYInput = numberInput(localCfg.offsetY, -50, 50, 1);
        left.appendChild(createLabeledRow('Смещение Y, px', offsetYInput));

        const offsetXEmInput = numberInput(localCfg.offsetXEm ?? 0, -2, 2, 0.01);
        left.appendChild(createLabeledRow('Смещение X, em', offsetXEmInput));

        const offsetYEmInput = numberInput(localCfg.offsetYEm ?? 0, -2, 2, 0.01);
        left.appendChild(createLabeledRow('Смещение Y, em', offsetYEmInput));

        const blockPadEmInput = numberInput(localCfg.blockPadEm ?? 0, -1, 1, 0.01);
        left.appendChild(createLabeledRow('Отступ block от буквы, em', blockPadEmInput));

        const blockWidthByGlyphInput = checkboxInput(!!localCfg.blockWidthByGlyph);
        left.appendChild(createLabeledRow('Ширина блока по символу', blockWidthByGlyphInput));

        const editorSafeModeInput = checkboxInput(localCfg.editorSafeMode);
        left.appendChild(createLabeledRow('Editor safe mode', editorSafeModeInput));

        const editorMarkerFallbackInput = checkboxInput(localCfg.editorUseMarkerFallback);
        left.appendChild(createLabeledRow('Marker fallback в editor', editorMarkerFallbackInput));

        const editorReuseGeomInput = checkboxInput(localCfg.editorReuseLastGoodGeometry);
        left.appendChild(createLabeledRow('Переиспользовать прошлую геометрию', editorReuseGeomInput));

        const editorReuseGeomMsInput = numberInput(localCfg.editorReuseLastGoodGeometryMs, 0, 1000, 5);
        left.appendChild(createLabeledRow('Окно reuse геометрии, мс', editorReuseGeomMsInput));

        const editorMinUpdateInput = numberInput(localCfg.editorMinUpdateIntervalMs, 0, 1000, 1);
        left.appendChild(createLabeledRow('Мин. интервал editor update, мс', editorMinUpdateInput));

        const editorRetryInput = numberInput(localCfg.editorRecoveryRetryMs, 0, 1000, 1);
        left.appendChild(createLabeledRow('Recovery retry editor, мс', editorRetryInput));

        const disableCurrentDomainInput = checkboxInput(localCfg.disableOnCurrentDomain);
        left.appendChild(createLabeledRow('Выключить на этом домене', disableCurrentDomainInput));

        const previewWrap = document.createElement('div');
        previewWrap.className = 'tm-smooth-caret-preview-wrap';

        const previewLine = document.createElement('div');
        previewLine.className = 'tm-smooth-caret-preview-line';
        previewLine.textContent = 'Preview caret text';

        const previewNative = document.createElement('div');
        previewNative.className = 'tm-smooth-caret-preview-native';
        previewNative.setAttribute(PREVIEW_ATTR, '1');

        const previewCaret = document.createElement('div');
        previewCaret.className = 'tm-smooth-caret-preview-caret';
        previewCaret.setAttribute(PREVIEW_ATTR, '1');

        previewWrap.appendChild(previewLine);
        previewWrap.appendChild(previewNative);
        previewWrap.appendChild(previewCaret);

        const previewHint = document.createElement('div');
        previewHint.className = 'tm-smooth-caret-hint';
        previewHint.textContent = 'По умолчанию включена плавная пульсация яркости overlay-каретки. Editor safe mode остается включенным, marker fallback выключен, а последняя валидная геометрия коротко переиспользуется.';

        right.appendChild(previewWrap);
        right.appendChild(previewHint);

        const blacklistInput = textArea(localCfg.blacklist.join('\n'));
        right.appendChild(createLabeledRow('Черный список доменов', blacklistInput));

        const currentHostPanel = document.createElement('div');
        currentHostPanel.style.marginTop = '10px';

        const addCurrentBtn = document.createElement('button');
        addCurrentBtn.className = 'tm-smooth-caret-inline-btn';
        addCurrentBtn.textContent = `Добавить текущий домен: ${location.hostname}`;

        addCurrentBtn.addEventListener('click', () => {
            const lines = blacklistInput.value
                .split('\n')
                .map(x => x.trim())
                .filter(Boolean);

            if (!lines.includes(location.hostname)) {
                lines.push(location.hostname);
                blacklistInput.value = lines.join('\n');
                syncLocalConfig();
            }
        });

        currentHostPanel.appendChild(addCurrentBtn);

        const profileHint = document.createElement('div');
        profileHint.className = 'tm-smooth-caret-hint';
        const currentProfileKey = getSiteProfileKey(location.hostname);
        profileHint.textContent = currentProfileKey
            ? `Сейчас открыт профиль сайта: ${currentProfileKey}`
            : `Для ${location.hostname} отдельного профиля нет — используются глобальные настройки.`;

        const saveSiteBtn = document.createElement('button');
        saveSiteBtn.className = 'tm-smooth-caret-inline-btn';
        saveSiteBtn.textContent = `Сохранить как профиль: ${location.hostname}`;

        const deleteSiteBtn = document.createElement('button');
        deleteSiteBtn.className = 'tm-smooth-caret-inline-btn';
        deleteSiteBtn.textContent = 'Удалить профиль этого домена';
        deleteSiteBtn.style.marginLeft = '8px';

        const profileList = document.createElement('div');
        profileList.className = 'tm-smooth-caret-hint';
        function refreshProfileList() {
            const keys = Object.keys(localCfg.siteProfiles || {});
            profileList.textContent = keys.length
                ? `Профили: ${keys.join(', ')}`
                : 'Профили сайтов пока не созданы.';
        }
        refreshProfileList();

        currentHostPanel.appendChild(profileHint);
        currentHostPanel.appendChild(saveSiteBtn);
        currentHostPanel.appendChild(deleteSiteBtn);
        currentHostPanel.appendChild(profileList);
        right.appendChild(currentHostPanel);

        grid.appendChild(left);
        grid.appendChild(right);

        const actions = document.createElement('div');
        actions.className = 'tm-smooth-caret-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = 'Отмена';

        const resetBtn = document.createElement('button');
        resetBtn.textContent = 'Сброс';

        const saveBtn = document.createElement('button');
        saveBtn.textContent = 'Сохранить глобально';

        actions.appendChild(cancelBtn);
        actions.appendChild(resetBtn);
        actions.appendChild(saveBtn);

        modal.appendChild(title);
        modal.appendChild(grid);
        modal.appendChild(actions);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);

        STATE.configModalEl = backdrop;

        function syncLocalConfig() {
            localCfg.enabled = enabledInput.checked;
            localCfg.enablePlainInputs = plainModeInput.checked;
            localCfg.plainMeasurementMode = plainMeasurementModeInput.value;
            localCfg.plainProxyMode = plainProxyModeInput.value;
            localCfg.enableEditors = editorModeInput.checked;
            localCfg.nativeCaretMode = nativeModeInput.value;
            localCfg.nativeCaretGhostAlpha = Math.max(0, Math.min(1, Number(nativeGhostAlphaInput.value) || 0));
            localCfg.style = styleInput.value;
            localCfg.colorMode = colorModeInputEl.value;
            localCfg.color = colorInputEl.value || '#ffffff';
            localCfg.caretAnimationMode = caretAnimationModeInput.value;
            localCfg.blinkPeriodMs = Number(blinkInput.value) || 0;
            localCfg.pulsePeriodMs = Number(pulsePeriodInput.value) || 0;
            localCfg.pulseMinOpacity = Math.max(0, Math.min(1, Number(pulseMinOpacityInput.value) || 0));
            localCfg.pulseMaxOpacity = Math.max(0, Math.min(1, Number(pulseMaxOpacityInput.value) || 0));
            localCfg.blinkPauseOnMove = blinkPauseOnMoveInput.checked;
            localCfg.blinkIdleDelayMs = Number(blinkIdleDelayInput.value) || 0;
            localCfg.blinkInfinity = blinkInfinityInput.checked;
            localCfg.blinkCount = Number(blinkCountInput.value) || 0;
            localCfg.moveAnimationMs = Number(moveInput.value) || 0;
            localCfg.lineWidthPx = Number(lineWidthInput.value) || 1;
            localCfg.underlineHeightPx = Number(underlineHeightInput.value) || 1;
            localCfg.blockWidthEm = Number(blockWidthInput.value) || 0.62;
            localCfg.heightScale = Number(heightScaleInput.value) || 1;
            localCfg.offsetX = Number(offsetXInput.value) || 0;
            localCfg.offsetY = Number(offsetYInput.value) || 0;
            localCfg.offsetXEm = Number(offsetXEmInput.value) || 0;
            localCfg.offsetYEm = Number(offsetYEmInput.value) || 0;
            localCfg.blockPadEm = Number(blockPadEmInput.value) || 0;
            localCfg.blockWidthByGlyph = blockWidthByGlyphInput.checked;
            localCfg.editorSafeMode = editorSafeModeInput.checked;
            localCfg.editorUseMarkerFallback = editorMarkerFallbackInput.checked;
            localCfg.editorReuseLastGoodGeometry = editorReuseGeomInput.checked;
            localCfg.editorReuseLastGoodGeometryMs = Number(editorReuseGeomMsInput.value) || 0;
            localCfg.editorMinUpdateIntervalMs = Number(editorMinUpdateInput.value) || 0;
            localCfg.editorRecoveryRetryMs = Number(editorRetryInput.value) || 0;
            localCfg.disableOnCurrentDomain = disableCurrentDomainInput.checked;
            localCfg.blacklist = blacklistInput.value
                .split('\n')
                .map(x => x.trim())
                .filter(Boolean);

            previewApply(previewWrap, previewNative, previewCaret, localCfg);
        }

        [
            enabledInput,
            plainModeInput,
            plainMeasurementModeInput,
            plainProxyModeInput,
            editorModeInput,
            nativeModeInput,
            nativeGhostAlphaInput,
            styleInput,
            colorModeInputEl,
            colorInputEl,
            caretAnimationModeInput,
            blinkInput,
            pulsePeriodInput,
            pulseMinOpacityInput,
            pulseMaxOpacityInput,
            blinkPauseOnMoveInput,
            blinkIdleDelayInput,
            blinkInfinityInput,
            blinkCountInput,
            moveInput,
            lineWidthInput,
            underlineHeightInput,
            blockWidthInput,
            heightScaleInput,
            offsetXInput,
            offsetYInput,
            offsetXEmInput,
            offsetYEmInput,
            blockPadEmInput,
            blockWidthByGlyphInput,
            editorSafeModeInput,
            editorMarkerFallbackInput,
            editorReuseGeomInput,
            editorReuseGeomMsInput,
            editorMinUpdateInput,
            editorRetryInput,
            disableCurrentDomainInput,
            blacklistInput
        ].forEach(el => {
            el.addEventListener('input', syncLocalConfig);
            el.addEventListener('change', syncLocalConfig);
        });

        cancelBtn.addEventListener('click', closeConfigModal);

        resetBtn.addEventListener('click', () => {
            CONFIG = { ...DEFAULT_CONFIG };
            saveConfig();
            closeConfigModal();
            location.reload();
        });

        saveSiteBtn.addEventListener('click', () => {
            syncLocalConfig();
            const host = location.hostname.toLowerCase();
            const profiles = { ...(CONFIG.siteProfiles || {}), ...(localCfg.siteProfiles || {}) };
            profiles[host] = pickSiteProfile(localCfg);
            localCfg.siteProfiles = profiles;
            CONFIG.siteProfiles = profiles;
            CONFIG.blacklist = localCfg.blacklist;
            saveConfig();
            refreshProfileList();
            profileHint.textContent = `Сейчас открыт профиль сайта: ${host}`;
        });

        deleteSiteBtn.addEventListener('click', () => {
            const host = location.hostname.toLowerCase();
            const profiles = { ...(CONFIG.siteProfiles || {}), ...(localCfg.siteProfiles || {}) };
            delete profiles[host];
            const matched = getSiteProfileKey(host);
            if (matched && matched !== host) delete profiles[matched];
            localCfg.siteProfiles = profiles;
            CONFIG.siteProfiles = profiles;
            saveConfig();
            refreshProfileList();
            profileHint.textContent = `Для ${host} отдельного профиля нет — используются глобальные настройки.`;
        });

        saveBtn.addEventListener('click', () => {
            const profiles = CONFIG.siteProfiles || {};
            CONFIG = { ...localCfg, siteProfiles: profiles };
            saveConfig();
            updateDynamicCaretStyle();
            closeConfigModal();

            const found = resolveActiveEditableFromSelection()
                || (document.activeElement instanceof HTMLElement
                    ? resolveActiveEditableFromEventTarget(document.activeElement)
                    : null);

            if (found) {
                activateTarget(found.el, found.mode);
                scheduleUpdate();
            }
        });

        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeConfigModal();
        });

        previewApply(previewWrap, previewNative, previewCaret, localCfg);
    }

    function registerMenu() {
        GM_registerMenuCommand('Open Smooth Caret Settings', openConfigModal);

        GM_registerMenuCommand('Disable on current domain', () => {
            const host = location.hostname;
            if (!CONFIG.blacklist.includes(host)) {
                CONFIG.blacklist = [...CONFIG.blacklist, host];
                saveConfig();
            }
            deactivateTarget();
        });

        GM_registerMenuCommand('Enable / Disable globally', () => {
            CONFIG.enabled = !CONFIG.enabled;
            saveConfig();

            if (!CONFIG.enabled) {
                deactivateTarget();
                return;
            }

            const found = resolveActiveEditableFromSelection()
                || (document.activeElement instanceof HTMLElement
                    ? resolveActiveEditableFromEventTarget(document.activeElement)
                    : null);

            if (found) {
                activateTarget(found.el, found.mode);
                scheduleUpdate();
            }
        });
    }

    function buildCaretVisualSignature(lineHeight, color, config) {
        return JSON.stringify({
            color,
            style: config.style,
            lineWidthPx: config.lineWidthPx,
            underlineHeightPx: config.underlineHeightPx,
            blockWidthEm: config.blockWidthEm,
            heightScale: config.heightScale,
            caretAnimationMode: config.caretAnimationMode,
            blinkPeriodMs: config.blinkPeriodMs,
            pulsePeriodMs: config.pulsePeriodMs,
            pulseMinOpacity: config.pulseMinOpacity,
            pulseMaxOpacity: config.pulseMaxOpacity,
            moveAnimationMs: config.moveAnimationMs,
            effectiveHeight: Math.max(8, lineHeight * config.heightScale)
        });
    }

    function init() {
        cleanupOwnDom();
        injectBaseStyles();
        ensureBlinkKeyframes();
        updateDynamicCaretStyle();
        registerMenu();
        ensureRealCaret();
        hideOverlayCaret();
        bindEvents();

        const found = resolveActiveEditableFromSelection()
            || (document.activeElement instanceof HTMLElement
                ? resolveActiveEditableFromEventTarget(document.activeElement)
                : null);

        if (found) {
            activateTarget(found.el, found.mode);
            scheduleUpdate();
        }
    }

    init();
})();
