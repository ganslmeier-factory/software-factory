/**
 * Ordner für Specs und Steering im Projekt-Repo. Neue Projekte nutzen `.DTG-Factory/`,
 * Projekte mit vorhandenem `.kiro/` behalten ihren Ordner.
 */
export const SPEC_DIRS = [".DTG-Factory", ".kiro"] as const;
/** Für reguläre Ausdrücke: einer der Ordner, ohne Schrägstrich */
export const SPEC_DIR_RE = `(?:${SPEC_DIRS.map((d) => d.replaceAll(".", "\\.")).join("|")})`;
