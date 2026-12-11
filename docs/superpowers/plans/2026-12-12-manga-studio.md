# Manga Studio Implementation Plan

> **For agentic workers:** Use subagent-driven-development or executing-plans. No commit or push.

**Goal:** Can create projects/episodes, edit shots, import and audition assets and persist them without legacy rendering.

**Architecture:** Studio stores an IndexedDB snapshot with stable project/episode IDs and a storyboard for each episode; in the editor, metadata and audio live with their shot. Reuse App's editing primitives as an episode editor and mount it under Studio, preserving the canvas mode. A one-time copy of the legacy snapshot seeds new storage where present.

**Tech Stack:** React 19, Vite, TypeScript, React Flow, idb, Vitest, Playwright.

- [x] Data and home: implement `src/studioDb.ts` and tests; `src/Studio.tsx` plus `src/studio.css` handle project/episode state and saved status; replace entry with Studio.
- [x] Episode editor: refactor `src/App.tsx` to receive `project: Project` and `onChange: (project: Project) => void`; migrate former storage calls to Studio only; add list view, native audio chooser/player and keep canvas toggle, ensuring keyboard focus and async uploads respect episode changes.
- [x] Browser acceptance: `e2e/studio.spec.ts` proves multiple projects/episodes, image selection, local Blob audio preview, canvas switching and reload. Adapt legacy `e2e/canvas.spec.ts` to enter Studio first. Run `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e`; update `README.md`.
