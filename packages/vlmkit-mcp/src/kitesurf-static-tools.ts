export const KITESURF_DEFAULT_GATES = [
  "check_integrity",
  "check_composition",
  "check_design",
  "check_color",
  "check_tokens",
  "check_a11y_contrast",
  "scan_scroll",
] as const;

export const KITESURF_STATIC_GATES = [...KITESURF_DEFAULT_GATES, "check_css", "check_motion"] as const;
export const KITESURF_STATIC_TOOLS = [...KITESURF_STATIC_GATES, "check_static", "check_reset", "scan_style"] as const;
export const KITESURF_WIDTH_TOOLS = ["scan_breakpoints", "check_breakpoints", "check_responsive"] as const;
export const KITESURF_INSPECTION_TOOLS = [
  "check_theme",
  "scan_a11y",
  "check_animation",
  "scan_handlers",
  "check_interactions",
  "check_mobile",
] as const;
export const KITESURF_ADDITIONAL_TOOLS = [
  "check_a11y_touch",
  "check_asset",
  "check_equivalence",
  "check_a11y_tree",
  "check_drift_component",
  "check_grounding",
  "stress_i18n",
] as const;
