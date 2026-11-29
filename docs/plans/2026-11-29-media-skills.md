# Media skills implementation plan

Goal: expose discoverable media skills backed by a reusable extension pipeline.
Architecture: immutable bundled site registry; locate → resolve → mandatory policy → select → save. Existing site parsers retain their availability checks and provenance, while common blocks own downloads and page lifetimes. User adapters remain an explicit phase 2 extension point.

1. Add tests for variant selection, adapter matching, denial without fallback, metadata discovery and scaffolding. Run the focused new tests before implementation.
2. Extract shared blocks and existing site data parsers; introduce thin adapters and pipeline. Route old APIs through the same pipeline.
3. Extract common button mechanics; preserve site-specific target identification.
4. Add daemon registry, cua aliases, fixed MCP meta tools and local scaffold command.
5. Document policies, extension points and independent public references. Run `node --test tests/*.test.mjs` once and `npm test` once; do not touch live services. Inspect diff and commit without pushing.
