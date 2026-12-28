# AUTO_UPGRADE_PLAN — `quiz_app` (OmniQuiz PRO 2.5)

Branch: `agy-auto-upgrade`
Audit Date: 2026-12-28

## P0 — Critical Bugs & Asset/State Integrity
1. **Sound State Desync (`theme-manager.ts` vs `sound-engine.ts`)**:
   - `theme-manager.ts` read/wrote `localStorage` key `omniquiz_sound`, whereas `sound-engine.ts` uses `omniquiz_sound_enabled`. Opening Tools Modal reset button active states from the wrong key and clicking `.btn-sound-choice` conflicted with `main.ts`'s `soundEngine.setSoundEnabled()`.
   - **Fix**: Route Tools Modal sound sync & button handlers exclusively through `soundEngine` (single source of truth) and migrate legacy `omniquiz_sound` cleanly if present.
2. **Duplicate Manifest Tag & Dev-Mode 404 (`index.html` + `VitePWA`)**:
   - `index.html` manually declared `<link rel="manifest" href="manifest.json">`, causing a 404 console error under `vite dev` and a duplicate `<link rel="manifest">` in production `dist/index.html` alongside `VitePWA`'s auto-injected manifest link.
   - **Fix**: Remove the redundant hardcoded manifest link from `index.html` and rely on `VitePWA`'s single generated `/manifest.json` (plus `devOptions` or preview parity).
3. **Version-Mismatched External KaTeX CSS (`index.html` vs `package.json`)**:
   - `package.json` bundles `katex@^0.19.0`, while `index.html` fetched `katex@0.16.11` from jsDelivr CDN (breaking offline math styling & risking version mismatch).
   - **Fix**: Import `katex/dist/katex.min.css` directly in `src/app/main.ts` so Vite bundles version-matched KaTeX CSS and fonts for 100% offline PWA rendering; update print export fallback URL in `analytics-service.ts` to `0.19.0`.
4. **Invisible KaTeX Square-Root Radicals (`\sqrt{}`) Stripped by DOMPurify (`src/shared/security/sanitizer.ts`) — Caught During Real-Screen Verification**:
   - `DOMPurify`'s `ALLOWED_ATTR` omitted `preserveAspectRatio`, stripping `preserveAspectRatio="xMinYMin slice"` from KaTeX `<svg width="400em">` radical graphics and causing `\sqrt{41}` to render visually as plain `41` without the `√` sign.
   - **Fix**: Allow `preserveAspectRatio` and safe MathML presentation attributes in `SANITIZE_CONFIG.ALLOWED_ATTR` while preserving all XSS protections.
5. **Exam Sticky Topbar Overlap (`css/exam-mode.css`) — Caught During Real-Screen Verification**:
   - `.azota-exam-topbar` used `top: 8px`, sliding behind `.top-navbar` during scroll.
   - **Fix**: Offset `.azota-exam-topbar` to `top: 86px` so the exam progress/timer bar stays visible below the main navbar.

## P1 — UX, Reliability & Error Handling
1. **Non-Blocking Inline Validation on Lobby Room Join (`lobby-view.ts`, `main.ts`, `index.html`, `css/components.css`)**:
   - Submitting an empty/short PIN, missing student name, or unknown PIN popped blocking native `window.alert()` dialogs.
   - **Fix**: Add an accessible inline error banner (`#lobby-join-error`, `role="alert" aria-live="polite"`) with shake highlight and non-blocking toast feedback; auto-clear on user typing.
2. **Zero Console Errors on Offline/Standalone Room Lookup (`main.ts`)**:
   - Avoid unnecessary 500 proxy console errors when running standalone without a `/api/rooms` backend while preserving `429` rate-limit handling when the API responds.

## P2 — High-Impact Practical Upgrades
1. **Sample Gallery Live Search & Empty-State UX (`index.html`, `lobby-view.ts`, `css/components.css`)**:
   - Add an instant debounced search input + quick count badge + friendly empty state with reset button inside `#sample-gallery-modal` so users can filter the 9+ curated exams by subject, title, or PIN (`101201`–`109209`).
2. **Interactive Keyboard Shortcuts Cheat-Sheet Modal (`?` key + Tools Trigger) (`index.html`, `main.ts`, `css/components.css`)**:
   - Surface OmniQuiz's rich keyboard navigation (`←/→/J/K`, `1-4/A-D`, `F` flag, `E` eliminate, `Esc` close modals, `?` toggle shortcuts overlay) with a clean accessible modal (`#shortcuts-modal`) so power users and CBT test-takers can discover shortcuts instantly.
3. **Automated Regression Tests (`tests/unit/auto-upgrade-2026.test.ts`)**:
   - Cover unified sound state sync, inline lobby validation (empty PIN / empty name / auto-clear), sample gallery live search & empty state, and shortcuts overlay toggling.
