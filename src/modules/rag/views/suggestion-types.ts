/**
 * The shape of a suggestion as the panel needs it. Matches the 4.4 contract
 * (`Suggestion` in ../generate.ts); kept here so the panel has no runtime dependency on it.
 */
export interface PanelCitedDocument {
  id: string;
  title: string;
}

export interface PanelSuggestion {
  id: string;
  caseId: string;
  body: string;
  cited: PanelCitedDocument[];
  noGoodMatch: boolean;
  model: string | null;
  createdAt: Date;
}
