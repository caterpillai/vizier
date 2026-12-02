// Barrel: the rules engine lives in ./rules/ (scoring, defaults,
// extract, matching, engine). This file only re-exports, so existing
// imports of "./rules.js" / "../src/rules.js" keep working unchanged.
export * from "./rules/scoring.js";
export * from "./rules/defaults.js";
export * from "./rules/extract.js";
export * from "./rules/matching.js";
export * from "./rules/engine.js";
export * from "./rules/versions.js";
