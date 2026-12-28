// Namen im Team der Software Factory. Ein Name gehört zur Phase, nicht zum Modell: Beim Modellwechsel bleibt er gleich.
// Nur für die Anzeige. In Config, Labels und Containern gelten weiter die Schlüssel (check, design ...).
// Der Projektleiter steht in lead.ts (LEAD_NAME), das reine Zusammenführen läuft ohne Agent und hat keinen Namen.

export const HEAD_NAME = "Scotty";
export const TEAM = { spec: "Uhura", check: "Spock", design: "Geordi", build: "O'Brien", accept: "Worf", improve: "Data" } as const;
