import type {
  CrokinoleDefinition,
  CrokinoleScoringMode,
} from "../domain/crokinole";

export const SCORING_LABELS: Record<CrokinoleScoringMode, string> = {
  net_winner_only: "Net score — winner only",
  cumulative_round_totals: "Cumulative Round Totals",
  traditional_differential: "Traditional Difference",
  nca_match_points: "NCA-style Match Points",
};

export const FORMAT_LABELS: Record<CrokinoleDefinition["format"], string> = {
  singles: "Singles",
  doubles: "Doubles",
  free_for_all: "Family Free-for-All",
};
